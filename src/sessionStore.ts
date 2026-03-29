import { randomUUID } from "node:crypto";
import { BotSession, VideoQualityOption } from "./types";

export interface CreateSessionInput {
  chatId: number;
  userId: number;
  username?: string;
  messageId: number;
  url: string;
  title: string;
  videoOptions: VideoQualityOption[];
}

export class SessionStore {
  private readonly sessions = new Map<string, BotSession>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;

  constructor(ttlMs: number, maxSessions: number) {
    this.ttlMs = ttlMs;
    this.maxSessions = maxSessions;
  }

  create(input: CreateSessionInput): BotSession {
    let id = this.generateId();
    while (this.sessions.has(id)) {
      id = this.generateId();
    }

    const session: BotSession = {
      id,
      createdAt: Date.now(),
      chatId: input.chatId,
      userId: input.userId,
      username: input.username,
      messageId: input.messageId,
      url: input.url,
      title: input.title,
      step: "mode",
      videoOptions: input.videoOptions,
      choices: new Map(),
      locked: false,
    };

    this.sessions.set(id, session);
    this.prune();
    return session;
  }

  get(sessionId: string): BotSession | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }

    if (Date.now() - session.createdAt > this.ttlMs) {
      this.sessions.delete(sessionId);
      return undefined;
    }

    return session;
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  prune(): void {
    const now = Date.now();

    for (const [id, session] of this.sessions.entries()) {
      if (now - session.createdAt > this.ttlMs) {
        this.sessions.delete(id);
      }
    }

    if (this.sessions.size <= this.maxSessions) {
      return;
    }

    const sorted = Array.from(this.sessions.values()).sort(
      (a, b) => a.createdAt - b.createdAt,
    );
    const deleteCount = this.sessions.size - this.maxSessions;

    for (let i = 0; i < deleteCount; i += 1) {
      this.sessions.delete(sorted[i].id);
    }
  }

  private generateId(): string {
    return randomUUID().replace(/-/g, "").slice(0, 10);
  }
}
