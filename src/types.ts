export type DownloadMode = "video" | "audio";
export type SessionStep = "mode" | "pick-video" | "pick-audio";
export type NavAction = "back" | "cancel";
export type JobState = "queued" | "downloading" | "sending" | "completed" | "failed";

export type RejectionReason =
  | "active-limit"
  | "queue-full"
  | "cooldown"
  | "invalid-url"
  | "expired-selection";

export type DownloaderErrorCode =
  | "YTDLP_EXEC_ERROR"
  | "YTDLP_COMMAND_FAILED"
  | "METADATA_PARSE_FAILED"
  | "OUTPUT_FILE_MISSING"
  | "DOWNLOADER_ERROR";

export interface VideoQualityOption {
  formatId: string;
  height: number;
  ext: string;
  label: string;
  selector: string;
}

export interface ChoiceOption {
  key: string;
  type: DownloadMode;
  label: string;
  selector?: string;
}

export interface BotSession {
  id: string;
  createdAt: number;
  chatId: number;
  userId: number;
  username?: string;
  messageId: number;
  url: string;
  title: string;
  step: SessionStep;
  videoOptions: VideoQualityOption[];
  choices: Map<string, ChoiceOption>;
  locked: boolean;
}

export interface RateLimitDecision {
  accepted: boolean;
  status?: "started" | "queued";
  reason?: RejectionReason;
  queuePosition?: number;
  retryAfterSeconds?: number;
}

export interface QueueJob {
  id: string;
  userId: number;
  username?: string;
  exempt: boolean;
  run: () => Promise<void>;
  onQueuePosition?: (position: number) => Promise<void> | void;
}

export interface SchedulerConfig {
  globalWorkers: number;
  cooldownSeconds: number;
  perUserQueueCap: number;
  exemptUsernames: Set<string>;
}
