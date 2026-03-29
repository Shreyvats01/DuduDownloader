import { Telegraf } from "telegraf";
import type { InlineKeyboardMarkup } from "telegraf/types";
import { loadConfig } from "./config";
import { parseCallbackData } from "./callbacks";
import {
  cleanupPaths,
  createJobDir,
  downloadAudio,
  downloadVideo,
  fetchMetadata,
  getVideoQualityOptions,
} from "./downloader";
import { JobScheduler } from "./rateLimiter";
import { SessionStore } from "./sessionStore";
import {
  buildAudioPickKeyboard,
  buildChoiceMap,
  buildModeKeyboard,
  buildVideoPickKeyboard,
  renderJobStatus,
  renderModePrompt,
  renderPickPrompt,
} from "./ui";
import { BotSession, ChoiceOption, RejectionReason } from "./types";

const config = loadConfig();
const bot = new Telegraf(config.telegramBotToken);

const sessions = new SessionStore(config.sessionTtlMs, config.maxSessions);
const scheduler = new JobScheduler({
  cooldownSeconds: config.cooldownSeconds,
  globalWorkers: config.globalWorkers,
  perUserQueueCap: config.perUserQueueCap,
  exemptUsernames: config.exemptUsernames,
});

function isYouTubeUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    const host = url.hostname.toLowerCase();
    return (
      host === "youtu.be" ||
      host.endsWith(".youtu.be") ||
      host === "youtube.com" ||
      host.endsWith(".youtube.com")
    );
  } catch {
    return false;
  }
}

function extractYouTubeUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s]+/i);
  if (!match) {
    return null;
  }

  const cleaned = match[0].replace(/[)>.,]+$/, "");
  return isYouTubeUrl(cleaned) ? cleaned : null;
}

function rejectionMessage(reason: RejectionReason, retryAfterSeconds?: number): string {
  if (reason === "invalid-url") {
    return "Invalid URL. Send a valid YouTube link.";
  }

  if (reason === "expired-selection") {
    return "Selection expired. Please resend the YouTube URL.";
  }

  if (reason === "active-limit") {
    return "You already have an active download.";
  }

  if (reason === "queue-full") {
    return "Queue full for your account (1 active + 1 queued max). Please wait.";
  }

  const wait = retryAfterSeconds ?? config.cooldownSeconds;
  return `Cooldown active. Try again in about ${wait}s.`;
}

function buildHelpText(): string {
  const mention = config.botUsername ? `@${config.botUsername}` : "this bot";
  return [
    `Send a YouTube URL to ${mention}.`,
    "",
    "Flow:",
    "1. Step 1/2: choose Video or Audio (m4a)",
    "2. Step 2/2: pick quality (or confirm audio)",
    "3. Bot queues/downloads/sends result",
    "",
    "Limits for public users: 1 active + 1 queued, 15s cooldown.",
  ].join("\n");
}

function normalizeUsername(username: string | undefined): string {
  return (username ?? "").trim().replace(/^@/, "").toLowerCase();
}

function isTooLargeTelegramError(error: unknown): boolean {
  const raw =
    error && typeof error === "object"
      ? JSON.stringify(error, Object.getOwnPropertyNames(error))
      : String(error ?? "");
  const text = raw.toLowerCase();
  return (
    text.includes("request entity too large") ||
    text.includes("file is too big") ||
    text.includes("too large") ||
    text.includes("\"error_code\":413")
  );
}

async function editFlowMessage(
  chatId: number,
  messageId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<void> {
  try {
    await bot.telegram.editMessageText(chatId, messageId, undefined, text, {
      reply_markup: replyMarkup,
    });
  } catch (error) {
    const message = String(error);
    if (!message.toLowerCase().includes("message is not modified")) {
      throw error;
    }
  }
}

function resolveChoice(session: BotSession, key: string): ChoiceOption | undefined {
  return session.choices.get(key);
}

async function startJobFromChoice(session: BotSession, choice: ChoiceOption): Promise<void> {
  const chatId = session.chatId;
  const messageId = session.messageId;
  const username = normalizeUsername(session.username);

  const updateStatus = async (
    state: "queued" | "downloading" | "sending" | "completed" | "failed",
    queuePosition?: number,
  ) => {
    await editFlowMessage(
      chatId,
      messageId,
      renderJobStatus(session.title, choice.type, state, queuePosition),
    );
  };

  const decision = scheduler.enqueue({
    userId: session.userId,
    username,
    onQueuePosition: async (position: number) => {
      await updateStatus("queued", position);
    },
    run: async () => {
      let workDir: string | null = null;
      let filePath: string | null = null;

      try {
        await updateStatus("downloading");
        workDir = await createJobDir(config.tmpRoot);

        const result =
          choice.type === "audio"
            ? await downloadAudio({
                ytdlpBin: config.ytdlpBin,
                url: session.url,
                workDir,
                title: session.title,
              })
            : await downloadVideo({
                ytdlpBin: config.ytdlpBin,
                url: session.url,
                selector: choice.selector ?? "",
                workDir,
                title: session.title,
              });

        filePath = result.filePath;

        await updateStatus("sending");

        if (choice.type === "audio") {
          await bot.telegram.sendAudio(
            chatId,
            { source: filePath, filename: result.fileName },
            { caption: session.title },
          );
        } else {
          await bot.telegram.sendVideo(
            chatId,
            { source: filePath, filename: result.fileName },
            { caption: session.title, supports_streaming: true },
          );
        }

        await updateStatus("completed");
      } catch (error) {
        if (isTooLargeTelegramError(error)) {
          await bot.telegram.sendMessage(
            chatId,
            `Telegram rejected the file size. Direct source URL:\n${session.url}`,
          );
        } else {
          await bot.telegram.sendMessage(
            chatId,
            "Download failed. Try another quality option or try again later.",
          );
          console.error("Job failed:", error);
        }

        await updateStatus("failed");
      } finally {
        await cleanupPaths([filePath, workDir]);
      }
    },
  });

  if (!decision.accepted || !decision.status) {
    await editFlowMessage(
      chatId,
      messageId,
      `${renderPickPrompt(session, choice.type)}\n\n${rejectionMessage(
        decision.reason ?? "queue-full",
        decision.retryAfterSeconds,
      )}`,
      choice.type === "video"
        ? buildVideoPickKeyboard(session.id, session.videoOptions).reply_markup
        : buildAudioPickKeyboard(session.id).reply_markup,
    );
    return;
  }

  session.locked = true;
  sessions.delete(session.id);

  if (decision.status === "queued") {
    await updateStatus("queued", decision.queuePosition);
  }
}

bot.start(async (ctx) => {
  await ctx.reply("Send a YouTube link and follow the 2-step inline flow.");
});

bot.help(async (ctx) => {
  await ctx.reply(buildHelpText());
});

bot.on("text", async (ctx) => {
  const text = ctx.message.text;
  if (text.startsWith("/start") || text.startsWith("/help")) {
    return;
  }

  const url = extractYouTubeUrl(text);
  if (!url) {
    await ctx.reply(rejectionMessage("invalid-url"));
    return;
  }

  const pending = await ctx.reply("Fetching available quality options...");
  const chatId = ctx.chat.id;
  const userId = ctx.from.id;
  const username = ctx.from.username;

  try {
    const metadata = await fetchMetadata(url, config.ytdlpBin);
    const videoOptions = getVideoQualityOptions(metadata);
    const title = metadata.title ?? "Untitled";
    const session = sessions.create({
      chatId,
      userId,
      username,
      messageId: pending.message_id,
      url,
      title,
      videoOptions,
    });
    session.choices = buildChoiceMap(videoOptions);

    await editFlowMessage(
      session.chatId,
      session.messageId,
      renderModePrompt(session.title),
      buildModeKeyboard(session.id).reply_markup,
    );
  } catch (error) {
    console.error("Metadata fetch failed:", error);
    await editFlowMessage(
      chatId,
      pending.message_id,
      "Could not fetch video formats. Verify the URL and try again.",
    );
  }
});

bot.on("callback_query", async (ctx) => {
  const callback =
    "data" in ctx.callbackQuery ? parseCallbackData(ctx.callbackQuery.data) : null;
  if (!callback) {
    await ctx.answerCbQuery("Unsupported action.");
    return;
  }

  const session = sessions.get(callback.sessionId);
  if (!session) {
    await ctx.answerCbQuery("Expired selection.");
    await ctx.reply(rejectionMessage("expired-selection"));
    return;
  }

  if (ctx.from.id !== session.userId) {
    await ctx.answerCbQuery("This menu belongs to another user.");
    return;
  }

  if (session.locked) {
    await ctx.answerCbQuery("Request already submitted.");
    return;
  }

  if (callback.action === "nav") {
    if (callback.value === "cancel") {
      sessions.delete(session.id);
      await editFlowMessage(session.chatId, session.messageId, "Cancelled.");
      await ctx.answerCbQuery("Cancelled.");
      return;
    }

    if (callback.value === "back") {
      session.step = "mode";
      await editFlowMessage(
        session.chatId,
        session.messageId,
        renderModePrompt(session.title),
        buildModeKeyboard(session.id).reply_markup,
      );
      await ctx.answerCbQuery("Back.");
      return;
    }
  }

  if (callback.action === "mode") {
    if (callback.value === "video") {
      session.step = "pick-video";
      await editFlowMessage(
        session.chatId,
        session.messageId,
        renderPickPrompt(session, "video"),
        buildVideoPickKeyboard(session.id, session.videoOptions).reply_markup,
      );
      await ctx.answerCbQuery("Pick a video quality.");
      return;
    }

    if (callback.value === "audio") {
      session.step = "pick-audio";
      await editFlowMessage(
        session.chatId,
        session.messageId,
        renderPickPrompt(session, "audio"),
        buildAudioPickKeyboard(session.id).reply_markup,
      );
      await ctx.answerCbQuery("Confirm audio download.");
      return;
    }
  }

  if (callback.action === "pick") {
    const choice = resolveChoice(session, callback.value);
    if (!choice) {
      await ctx.answerCbQuery("Invalid option.");
      await ctx.reply(rejectionMessage("expired-selection"));
      return;
    }

    await ctx.answerCbQuery("Request accepted.");
    await startJobFromChoice(session, choice);
    return;
  }

  await ctx.answerCbQuery("Unknown action.");
});

bot.catch(async (error, ctx) => {
  console.error("Unhandled bot error:", error);
  try {
    await ctx.reply("Unexpected error occurred. Please try again.");
  } catch {
    // Ignore chat send failures.
  }
});

const pruneTimer = setInterval(() => sessions.prune(), 60_000);
pruneTimer.unref();

bot
  .launch()
  .then(() => {
    console.log("Telegram downloader bot v2 is running.");
  })
  .catch((error) => {
    console.error("Failed to start bot:", error);
    process.exitCode = 1;
  });

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));

