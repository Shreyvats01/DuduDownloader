import { Markup } from "telegraf";
import {
  encodeModeCallback,
  encodeNavCallback,
  encodePickCallback,
} from "./callbacks";
import { BotSession, ChoiceOption, DownloadMode, JobState, VideoQualityOption } from "./types";

function chunkButtons<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function shortTitle(value: string): string {
  return value.length > 120 ? `${value.slice(0, 117)}...` : value;
}

export function buildModeKeyboard(sessionId: string) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback("Video", encodeModeCallback(sessionId, "video")),
      Markup.button.callback("Audio (m4a)", encodeModeCallback(sessionId, "audio")),
    ],
    [Markup.button.callback("Cancel", encodeNavCallback(sessionId, "cancel"))],
  ]);
}

export function buildVideoPickKeyboard(sessionId: string, options: VideoQualityOption[]) {
  const qualityButtons = options.map((option, index) =>
    Markup.button.callback(option.label, encodePickCallback(sessionId, `v${index}`)),
  );
  const rows = chunkButtons(qualityButtons, 2);
  rows.push([
    Markup.button.callback("Back", encodeNavCallback(sessionId, "back")),
    Markup.button.callback("Cancel", encodeNavCallback(sessionId, "cancel")),
  ]);

  return Markup.inlineKeyboard(rows);
}

export function buildAudioPickKeyboard(sessionId: string) {
  return Markup.inlineKeyboard([
    [Markup.button.callback("Audio (m4a)", encodePickCallback(sessionId, "a0"))],
    [
      Markup.button.callback("Back", encodeNavCallback(sessionId, "back")),
      Markup.button.callback("Cancel", encodeNavCallback(sessionId, "cancel")),
    ],
  ]);
}

export function buildChoiceMap(videoOptions: VideoQualityOption[]): Map<string, ChoiceOption> {
  const map = new Map<string, ChoiceOption>();

  videoOptions.forEach((option, index) => {
    const key = `v${index}`;
    map.set(key, {
      key,
      type: "video",
      label: option.label,
      selector: option.selector,
    });
  });

  map.set("a0", {
    key: "a0",
    type: "audio",
    label: "Audio (m4a)",
  });

  return map;
}

export function renderModePrompt(title: string): string {
  return [
    `Title: ${shortTitle(title)}`,
    "",
    "Step 1/2: Choose download type.",
  ].join("\n");
}

export function renderPickPrompt(session: BotSession, mode: DownloadMode): string {
  if (mode === "video") {
    return [
      `Title: ${shortTitle(session.title)}`,
      "",
      "Step 2/2: Pick video quality.",
    ].join("\n");
  }

  return [
    `Title: ${shortTitle(session.title)}`,
    "",
    "Step 2/2: Confirm audio download.",
  ].join("\n");
}

export function renderJobStatus(
  title: string,
  mode: DownloadMode,
  state: JobState,
  queuePosition?: number,
): string {
  const modeLabel = mode === "audio" ? "Audio (m4a)" : "Video";

  if (state === "queued") {
    return [
      `Title: ${shortTitle(title)}`,
      `Mode: ${modeLabel}`,
      "",
      `Queued (#${queuePosition ?? "?"})`,
    ].join("\n");
  }

  if (state === "downloading") {
    return [
      `Title: ${shortTitle(title)}`,
      `Mode: ${modeLabel}`,
      "",
      "Downloading...",
    ].join("\n");
  }

  if (state === "sending") {
    return [
      `Title: ${shortTitle(title)}`,
      `Mode: ${modeLabel}`,
      "",
      "Sending to Telegram...",
    ].join("\n");
  }

  if (state === "completed") {
    return [
      `Title: ${shortTitle(title)}`,
      `Mode: ${modeLabel}`,
      "",
      "Completed.",
    ].join("\n");
  }

  return [
    `Title: ${shortTitle(title)}`,
    `Mode: ${modeLabel}`,
    "",
    "Failed.",
  ].join("\n");
}
