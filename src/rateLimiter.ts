import { randomUUID } from "node:crypto";
import { QueueJob, RateLimitDecision, SchedulerConfig } from "./types";

function normalizedUsername(username: string | undefined): string {
  return (username ?? "").trim().replace(/^@/, "").toLowerCase();
}

export class JobScheduler {
  private readonly config: SchedulerConfig;
  private readonly queue: QueueJob[] = [];
  private runningNonExempt = 0;
  private readonly activeByUser = new Map<number, number>();
  private readonly queuedByUser = new Map<number, number>();
  private readonly cooldownUntilByUser = new Map<number, number>();

  constructor(config: SchedulerConfig) {
    this.config = config;
  }

  enqueue(input: Omit<QueueJob, "id" | "exempt">): RateLimitDecision {
    const exempt = this.isExempt(input.username);
    const job: QueueJob = {
      ...input,
      id: randomUUID(),
      exempt,
    };

    if (exempt) {
      this.startExempt(job);
      return { accepted: true, status: "started" };
    }

    const decision = this.evaluateNonExemptJob(job.userId);
    if (!decision.accepted) {
      return decision;
    }

    if (decision.status === "started") {
      this.startNonExempt(job);
      return decision;
    }

    this.queue.push(job);
    this.incrementMap(this.queuedByUser, job.userId, 1);
    this.notifyQueuePositions();
    return {
      accepted: true,
      status: "queued",
      queuePosition: this.queue.length,
    };
  }

  private evaluateNonExemptJob(userId: number): RateLimitDecision {
    const now = Date.now();
    const cooldownUntil = this.cooldownUntilByUser.get(userId) ?? 0;
    if (cooldownUntil > now) {
      return {
        accepted: false,
        reason: "cooldown",
        retryAfterSeconds: Math.max(1, Math.ceil((cooldownUntil - now) / 1000)),
      };
    }

    const active = this.activeByUser.get(userId) ?? 0;
    const queued = this.queuedByUser.get(userId) ?? 0;

    if (active >= 1 && this.config.perUserQueueCap <= 0) {
      return { accepted: false, reason: "active-limit" };
    }

    if (active >= 1 || this.runningNonExempt >= this.config.globalWorkers) {
      if (queued >= this.config.perUserQueueCap) {
        return { accepted: false, reason: "queue-full" };
      }

      return { accepted: true, status: "queued" };
    }

    return { accepted: true, status: "started" };
  }

  private startExempt(job: QueueJob): void {
    void this.runJob(job, false);
  }

  private startNonExempt(job: QueueJob): void {
    this.runningNonExempt += 1;
    this.incrementMap(this.activeByUser, job.userId, 1);
    void this.runJob(job, true);
  }

  private async runJob(job: QueueJob, countsAgainstWorkers: boolean): Promise<void> {
    try {
      await job.run();
    } catch (error) {
      console.error("Job execution failed:", error);
    } finally {
      if (countsAgainstWorkers) {
        this.runningNonExempt = Math.max(0, this.runningNonExempt - 1);
        this.incrementMap(this.activeByUser, job.userId, -1);
        this.cooldownUntilByUser.set(
          job.userId,
          Date.now() + this.config.cooldownSeconds * 1000,
        );
        this.processQueue();
      }
    }
  }

  private processQueue(): void {
    while (this.runningNonExempt < this.config.globalWorkers && this.queue.length > 0) {
      const nextJob = this.queue.shift();
      if (!nextJob) {
        break;
      }

      this.incrementMap(this.queuedByUser, nextJob.userId, -1);
      this.startNonExempt(nextJob);
    }

    this.notifyQueuePositions();
  }

  private notifyQueuePositions(): void {
    this.queue.forEach((job, index) => {
      if (!job.onQueuePosition) {
        return;
      }
      void Promise.resolve(job.onQueuePosition(index + 1)).catch((error) => {
        console.error("Queue position update failed:", error);
      });
    });
  }

  private isExempt(username: string | undefined): boolean {
    const normalized = normalizedUsername(username);
    if (!normalized) {
      return false;
    }

    return this.config.exemptUsernames.has(normalized);
  }

  private incrementMap(map: Map<number, number>, key: number, delta: number): void {
    const current = map.get(key) ?? 0;
    const next = current + delta;
    if (next <= 0) {
      map.delete(key);
      return;
    }
    map.set(key, next);
  }
}

