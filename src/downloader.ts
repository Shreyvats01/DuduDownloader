import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { DownloaderErrorCode, VideoQualityOption } from "./types";

export class DownloaderError extends Error {
  public readonly code: DownloaderErrorCode;
  public readonly details: unknown;

  constructor(message: string, code: DownloaderErrorCode, details?: unknown) {
    super(message);
    this.name = "DownloaderError";
    this.code = code;
    this.details = details ?? null;
  }
}

interface YtDlpResponse {
  stdout: string;
  stderr: string;
}

const YTDLP_BASE_ARGS = ["--extractor-args", "youtube:player_client=android,web"];

interface YtDlpMetadataFormat {
  format_id?: string;
  ext?: string;
  height?: number;
  vcodec?: string;
  acodec?: string;
  tbr?: number;
  vbr?: number;
  fps?: number;
  protocol?: string;
}

interface YtDlpMetadata {
  id?: string;
  title?: string;
  formats?: YtDlpMetadataFormat[];
}

export interface DownloadOutput {
  filePath: string;
  fileName: string;
}

function runYtDlp(
  ytdlpBin: string,
  args: string[],
  options: { useClientWorkaround?: boolean } = {},
): Promise<YtDlpResponse> {
  return new Promise((resolve, reject) => {
    const finalArgs = options.useClientWorkaround
      ? [...YTDLP_BASE_ARGS, ...args]
      : [...args];
    const child = spawn(ytdlpBin, finalArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      reject(new DownloaderError("Failed to start yt-dlp process.", "YTDLP_EXEC_ERROR", error));
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }

      reject(
        new DownloaderError("yt-dlp command failed.", "YTDLP_COMMAND_FAILED", {
          code,
          stdout,
          stderr,
          args: finalArgs,
        }),
      );
    });
  });
}

function is403CommandFailure(error: unknown): boolean {
  if (!(error instanceof DownloaderError)) {
    return false;
  }
  if (error.code !== "YTDLP_COMMAND_FAILED") {
    return false;
  }
  const details = (error.details ?? {}) as { stderr?: string };
  return String(details.stderr ?? "").toLowerCase().includes("403");
}

function sanitizeStem(value: string): string {
  const fallback = "media";
  const base = (value || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (base || fallback).slice(0, 80);
}

function formatScore(format: YtDlpMetadataFormat): number {
  const hasAudio = format.acodec && format.acodec !== "none" ? 10000 : 0;
  const tbr = Number.isFinite(format.tbr) ? (format.tbr as number) : 0;
  const vbr = Number.isFinite(format.vbr) ? (format.vbr as number) : 0;
  const fps = Number.isFinite(format.fps) ? (format.fps as number) : 0;
  return hasAudio + tbr + vbr + fps / 10;
}

export function getVideoQualityOptions(metadata: YtDlpMetadata): VideoQualityOption[] {
  const formats = Array.isArray(metadata.formats) ? metadata.formats : [];
  const bestByQuality = new Map<string, YtDlpMetadataFormat>();

  for (const format of formats) {
    if (!format?.format_id) {
      continue;
    }

    if (!format.vcodec || format.vcodec === "none") {
      continue;
    }

    if (!Number.isFinite(format.height)) {
      continue;
    }

    const protocol = (format.protocol || "").toLowerCase();
    if (protocol.includes("m3u8")) {
      continue;
    }

    const ext = (format.ext || "mp4").toLowerCase();
    if (ext !== "mp4" && ext !== "webm") {
      continue;
    }

    const key = `${format.height}p_${ext}`;
    const existing = bestByQuality.get(key);

    if (!existing || formatScore(format) > formatScore(existing)) {
      bestByQuality.set(key, format);
    }
  }

  return Array.from(bestByQuality.values())
    .sort((a, b) => {
      const aHeight = a.height as number;
      const bHeight = b.height as number;
      if (bHeight !== aHeight) {
        return bHeight - aHeight;
      }

      const aExt = (a.ext || "").toLowerCase();
      const bExt = (b.ext || "").toLowerCase();
      if (aExt === bExt) {
        return 0;
      }
      if (aExt === "mp4") {
        return -1;
      }
      if (bExt === "mp4") {
        return 1;
      }
      return aExt.localeCompare(bExt);
    })
    .slice(0, 10)
    .map((format) => {
      const ext = (format.ext || "video").toLowerCase();
      const formatId = format.format_id as string;
      const height = format.height as number;
      const hasAudio = Boolean(format.acodec && format.acodec !== "none");
      const selector = hasAudio
        ? `best[height<=${height}][ext=mp4]/best[height<=${height}]/${formatId}`
        : `bestvideo[height<=${height}][ext=mp4]+bestaudio/bestvideo[height<=${height}]+bestaudio/${formatId}+bestaudio/${formatId}/best[height<=${height}]`;

      return {
        formatId,
        height,
        ext,
        label: `${height}p ${ext}`,
        selector,
      };
    });
}

export async function fetchMetadata(
  url: string,
  ytdlpBin: string,
): Promise<Required<Pick<YtDlpMetadata, "id">> & YtDlpMetadata> {
  const args = ["--no-playlist", "--dump-single-json", "--no-warnings", url];
  const { stdout } = await runYtDlp(ytdlpBin, args);

  try {
    const parsed = JSON.parse(stdout) as YtDlpMetadata;
    if (!parsed?.id) {
      throw new Error("Missing video identifier.");
    }
    return parsed as Required<Pick<YtDlpMetadata, "id">> & YtDlpMetadata;
  } catch (error) {
    throw new DownloaderError("Unable to parse yt-dlp metadata response.", "METADATA_PARSE_FAILED", {
      error: String(error),
      stdout,
    });
  }
}

export async function createJobDir(tmpRootPath: string): Promise<string> {
  const root = path.resolve(tmpRootPath);
  await fs.mkdir(root, { recursive: true });
  return fs.mkdtemp(path.join(root, "job-"));
}

function getPrintedPath(stdout: string): string | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (fsSync.existsSync(lines[i])) {
      return lines[i];
    }
  }
  return null;
}

async function getNewestFileFromDir(directory: string): Promise<string | null> {
  const items = await fs.readdir(directory);
  let newestPath: string | null = null;
  let newestMtime = 0;

  for (const item of items) {
    const fullPath = path.join(directory, item);
    const stats = await fs.stat(fullPath);
    if (!stats.isFile()) {
      continue;
    }

    if (stats.mtimeMs > newestMtime) {
      newestMtime = stats.mtimeMs;
      newestPath = fullPath;
    }
  }

  return newestPath;
}

async function resolveOutputFile(workDir: string, stdout: string): Promise<string> {
  const printedPath = getPrintedPath(stdout);
  if (printedPath) {
    return printedPath;
  }

  const newest = await getNewestFileFromDir(workDir);
  if (newest) {
    return newest;
  }

  throw new DownloaderError("Download finished but no output file was found.", "OUTPUT_FILE_MISSING", {
    workDir,
    stdout,
  });
}

export async function downloadVideo(input: {
  ytdlpBin: string;
  url: string;
  selector: string;
  workDir: string;
  title: string;
}): Promise<DownloadOutput> {
  const outputTemplate = path.join(input.workDir, `${sanitizeStem(input.title)}.%(ext)s`);
  const args = [
    "--no-playlist",
    "--no-warnings",
    "-f",
    input.selector,
    "--merge-output-format",
    "mp4",
    "-o",
    outputTemplate,
    "--print",
    "after_move:filepath",
    input.url,
  ];

  try {
    const { stdout } = await runYtDlp(input.ytdlpBin, args, {
      useClientWorkaround: true,
    });
    const filePath = await resolveOutputFile(input.workDir, stdout);
    return { filePath, fileName: path.basename(filePath) };
  } catch (error) {
    if (!is403CommandFailure(error)) {
      throw error;
    }

    const retryArgs = [
      "--no-playlist",
      "--no-warnings",
      "-f",
      "bestvideo[ext=mp4]+bestaudio/bestvideo+bestaudio/best",
      "--merge-output-format",
      "mp4",
      "-o",
      outputTemplate,
      "--print",
      "after_move:filepath",
      input.url,
    ];

    try {
      const { stdout } = await runYtDlp(input.ytdlpBin, retryArgs, {
        useClientWorkaround: true,
      });
      const filePath = await resolveOutputFile(input.workDir, stdout);
      return { filePath, fileName: path.basename(filePath) };
    } catch (retryError) {
      const { stdout } = await runYtDlp(input.ytdlpBin, retryArgs);
      const filePath = await resolveOutputFile(input.workDir, stdout);
      return { filePath, fileName: path.basename(filePath) };
    }
  }
}

export async function downloadAudio(input: {
  ytdlpBin: string;
  url: string;
  workDir: string;
  title: string;
}): Promise<DownloadOutput> {
  const outputTemplate = path.join(input.workDir, `${sanitizeStem(input.title)}.%(ext)s`);
  const args = [
    "--no-playlist",
    "--no-warnings",
    "-f",
    "bestaudio[ext=m4a]/bestaudio",
    "-x",
    "--audio-format",
    "m4a",
    "--audio-quality",
    "0",
    "-o",
    outputTemplate,
    "--print",
    "after_move:filepath",
    input.url,
  ];

  const { stdout } = await runYtDlp(input.ytdlpBin, args, {
    useClientWorkaround: true,
  });
  const filePath = await resolveOutputFile(input.workDir, stdout);
  return { filePath, fileName: path.basename(filePath) };
}

export async function cleanupPaths(paths: Array<string | null | undefined>): Promise<void> {
  for (const item of paths) {
    if (!item) {
      continue;
    }
    await fs.rm(item, { recursive: true, force: true });
  }
}
