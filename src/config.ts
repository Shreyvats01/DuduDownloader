import path from "node:path";
import dotenv from "dotenv";

dotenv.config();

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function parseExemptUsernames(value: string | undefined): Set<string> {
  const raw = value ?? "Shreyvats01";
  const usernames = raw
    .split(",")
    .map((entry) => entry.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);

  return new Set(usernames);
}

export interface AppConfig {
  telegramBotToken: string;
  botUsername: string;
  ytdlpBin: string;
  tmpRoot: string;
  sessionTtlMs: number;
  maxSessions: number;
  exemptUsernames: Set<string>;
  cooldownSeconds: number;
  globalWorkers: number;
  perUserQueueCap: number;
}

export function loadConfig(): AppConfig {
  const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!telegramBotToken) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN in environment variables.");
  }

  return {
    telegramBotToken,
    botUsername: process.env.BOT_USERNAME ?? "",
    ytdlpBin: process.env.YTDLP_BIN ?? "yt-dlp",
    tmpRoot: path.join(process.cwd(), "tmp"),
    sessionTtlMs: parsePositiveInt(process.env.SESSION_TTL_SECONDS, 600) * 1000,
    maxSessions: parsePositiveInt(process.env.MAX_SESSIONS, 300),
    exemptUsernames: parseExemptUsernames(process.env.EXEMPT_TELEGRAM_USERNAMES),
    cooldownSeconds: parsePositiveInt(process.env.RATE_LIMIT_COOLDOWN_SEC, 15),
    globalWorkers: parsePositiveInt(process.env.GLOBAL_WORKERS, 2),
    perUserQueueCap: parsePositiveInt(process.env.PER_USER_QUEUE_CAP, 1),
  };
}
