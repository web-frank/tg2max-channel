**English** · [Русский](README.ru.md)

# tg2max-channel

[![CI](https://github.com/web-frank/tg2max-channel/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/tg2max-channel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Mirror a Telegram channel to a MAX channel in real time (`watch`) and migrate historical posts from a Telegram Desktop `result.json` export (`import`). Zero runtime dependencies, no native modules.

<!-- GIF: docs/demo.gif -->

## Install

```sh
npm install -g tg2max-channel
```

Or run with Docker:

```sh
cp .env.example .env
docker compose up -d
```

## Example

Watch new posts (add the Telegram bot as channel admin first):

```sh
export TG_BOT_TOKEN="..."
export TG_CHANNEL="@my_channel"
export MAX_BOT_TOKEN="..."
export MAX_CHAT_ID="-100123456"
tg2max-channel watch
```

Import archive from Telegram Desktop export:

```sh
tg2max-channel import --export ./export/result.json --from-date 2026-01-01 --rate 20/min
```

## CLI & Environment Options

| Variable / Flag | Default | Description |
| --- | --- | --- |
| `TG_BOT_TOKEN` | — | Telegram bot token (bot must be an admin of the source channel) |
| `TG_CHANNEL` | *(any)* | Optional `@username` or numeric chat ID filter |
| `MAX_BOT_TOKEN` | — | MAX bot token (`Authorization` header) |
| `MAX_CHAT_ID` | — | Destination MAX channel/chat ID |
| `STATE_FILE` | `state.json` | Atomic JSON state mapping `tg_message_id` → `max_message_id` |
| `HEALTH_PORT` | `8080` | Local HTTP healthcheck endpoint (`GET /healthz`) in `watch` mode |
| `--export` | — | Path to Telegram Desktop `result.json` (`import` mode) |
| `--from-date` | — | ISO date cutoff; older posts are skipped (`import` mode) |
| `--rate` | `20/min` | Pacing rate for archive import (`import` mode) |

## What it doesn't do (Limitations)

- **No Telegram history API:** Telegram Bot API does not expose historical channel posts, so archive migration relies on Telegram Desktop's JSON export (`result.json`).
- **Conservative pacing:** MAX Bot API does not publish numeric rate limits (only HTTP `429`), so `import` runs slowly by default and backs off on `429`.
- **Copyright:** reposting third-party content is your responsibility; mirror only channels you own or have permission to republish.
- **Formatting & edits:** nested overlapping Telegram entities are simplified to top-level Markdown; edits to posts not present in `state.json` are skipped and logged.

## Sources

- [Telegram Bot API — Channel posts & getUpdates](https://core.telegram.org/bots/api)
- [MAX Developer Documentation](https://dev.max.ru)

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## License

MIT © 2026 Daniel Raskopin.

---

> **Test project.** Verified only against a mock MAX server, not yet against a live MAX bot. Expect API differences and please report them in issues.
