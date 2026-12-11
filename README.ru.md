[English](README.md) · **Русский**

# tg2max-channel

[![CI](https://github.com/web-frank/tg2max-channel/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/tg2max-channel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Зеркало Telegram-канала в канал MAX: пересылка новых постов в реальном времени (`watch`) и перенос архива из экспорта Telegram Desktop (`result.json`). Ноль runtime-зависимостей и нативных модулей.

<!-- GIF: docs/demo.gif -->

## Установка

```sh
npm install -g tg2max-channel
```

Или через Docker:

```sh
cp .env.example .env
docker compose up -d
```

## Пример

Режим отслеживания новых постов (бот должен быть администратором Telegram-канала):

```sh
export TG_BOT_TOKEN="..."
export TG_CHANNEL="@my_channel"
export MAX_BOT_TOKEN="..."
export MAX_CHAT_ID="-100123456"
tg2max-channel watch
```

Перенос архива из Telegram Desktop:

```sh
tg2max-channel import --export ./export/result.json --from-date 2026-01-01 --rate 20/min
```

## Переменные окружения и флаги

| Переменная / флаг | По умолчанию | Описание |
| --- | --- | --- |
| `TG_BOT_TOKEN` | — | Токен Telegram-бота (администратор исходного канала) |
| `TG_CHANNEL` | *(любой)* | Опциональный фильтр по `@username` или числовому ID канала |
| `MAX_BOT_TOKEN` | — | Токен бота MAX (заголовок `Authorization`) |
| `MAX_CHAT_ID` | — | ID целевого канала/чата в MAX |
| `STATE_FILE` | `state.json` | JSON-файл состояния (`tg_message_id` → `max_message_id`, идемпотентность) |
| `HEALTH_PORT` | `8080` | Порт HTTP-проверки `GET /healthz` в режиме `watch` |
| `--export` | — | Путь к `result.json` из Telegram Desktop (`import`) |
| `--from-date` | — | Переносить посты не старше указанной ISO-даты (`import`) |
| `--rate` | `20/min` | Скорость импорта архива (`import`) |

## Чего это не делает (ограничения)

- **Bot API Telegram не отдаёт историю канала**, поэтому старые посты переносятся только через экспорт `result.json` из Telegram Desktop.
- **Лимиты MAX не опубликованы цифрами** (API возвращает `429`), поэтому перенос идёт медленно с паузами и экспоненциальным повтором.
- **Авторские права:** перепост чужого контента — на совести пользователя; зеркальте только свои каналы.
- **Форматирование и правки:** вложенные перекрывающиеся сущности Telegram упрощаются до верхнего уровня Markdown; правки постов, которых нет в `state.json`, пропускаются с записью в лог.

## Источники

- [Telegram Bot API](https://core.telegram.org/bots/api)
- [Документация разработчиков MAX](https://dev.max.ru)

## Разработка

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Лицензия

MIT © 2026 Daniel Raskopin.

---

> **Тестовый проект.** Проверен только на тестовом сервере MAX, не на живом боте. Возможны расхождения с настоящим API, о них можно писать в issues.
