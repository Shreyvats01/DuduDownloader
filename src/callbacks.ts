import { DownloadMode, NavAction } from "./types";

export type CallbackAction = "mode" | "pick" | "nav";

export interface ParsedCallback {
  sessionId: string;
  action: CallbackAction;
  value: string;
}

export function encodeModeCallback(sessionId: string, mode: DownloadMode): string {
  return `s:${sessionId}:mode:${mode}`;
}

export function encodePickCallback(sessionId: string, key: string): string {
  return `s:${sessionId}:pick:${key}`;
}

export function encodeNavCallback(sessionId: string, action: NavAction): string {
  return `s:${sessionId}:nav:${action}`;
}

export function parseCallbackData(data: string | undefined): ParsedCallback | null {
  if (!data) {
    return null;
  }

  const parts = data.split(":");
  if (parts.length !== 4 || parts[0] !== "s") {
    return null;
  }

  const [, sessionId, action, value] = parts;
  if (!sessionId || !value) {
    return null;
  }

  if (action !== "mode" && action !== "pick" && action !== "nav") {
    return null;
  }

  return { sessionId, action, value };
}
