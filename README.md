# Telegram YouTube Downloader Bot (V2)

TypeScript Telegram bot that downloads YouTube video/audio using `yt-dlp` and `ffmpeg`.

## Features

- `/start` and `/help` commands
- Two-step inline UX:
  - Step 1: choose `Video` or `Audio (m4a)`
  - Step 2: choose quality or confirm audio, with `Back`/`Cancel`
- Queue/progress states on the same message: `Queued`, `Downloading`, `Sending`, `Completed`, `Failed`
- Rate limiting for public users: `1 active + 1 queued` and `15s` cooldown
- Exempt usernames via `EXEMPT_TELEGRAM_USERNAMES` (default includes `Shreyvats01`)
- Oversize upload fallback sends direct source URL

## Requirements

- Node.js 18+
- `yt-dlp` available in `PATH`
- `ffmpeg` available in `PATH`

## Setup

```bash
npm install
cp .env.example .env
```

Set in `.env`:

```bash
TELEGRAM_BOT_TOKEN=your_bot_token
BOT_USERNAME=optional_bot_username_without_at
EXEMPT_TELEGRAM_USERNAMES=Shreyvats01
RATE_LIMIT_COOLDOWN_SEC=15
GLOBAL_WORKERS=2
PER_USER_QUEUE_CAP=1
```

## Run

```bash
npm run build
npm start
```

## Dev

```bash
npm run dev
```

## Check

```bash
npm test
```
