# Ящик ответов Readrok

Отдельный маленький сервер для ответов наставника в читалке Readrok. Контракт тот же, что был на сайте «Кремль»: рутина кладёт ответ, локальное реле забирает его и подтверждает забор.

Старый эндпоинт на `grok-agent-office.onrender.com` этим репозиторием не трогается.

## Ручки

| Метод | Путь | Токен |
|---|---|---|
| `POST` | `/api/reader/answers` | `READER_ANSWERS_WRITE_TOKEN` |
| `GET` | `/api/reader/answers` | `READER_ANSWERS_READ_TOKEN` |
| `POST` | `/api/reader/answers/ack` | `READER_ANSWERS_READ_TOKEN` |
| `GET` | `/healthz` | нет |

Тело записи: `{ "request_id", "command", "answer" }`. Повторный `request_id` обновляет строку и снова делает её незабранной. Подтверждение: `{ "ids": ["..."] }`. Подробности — в спеке ящика сайта «Кремль» (`docs/specs/reader-answers.md` в репозитории `grok-agent-office`).

Текст ответа в лог не пишется. Токены и строка базы в репозиторий не кладутся: их задают в переменных окружения сервиса.

## Запуск

Нужны Node 18+ и Postgres (Neon). Переменные:

```
DATABASE_URL=
READER_ANSWERS_WRITE_TOKEN=
READER_ANSWERS_READ_TOKEN=
PORT=10000
```

```
npm ci
npm test
npm start
```

Без `DATABASE_URL` или если база недоступна, авторизованный запрос отвечает `503` «Хранилище недоступно». Без токена для этой ручки — `503` «Ящик ответов не настроен». Чужой токен — `401`.

Хранилище: таблица `reader_answers` в Neon-проекте `readrok` (eu-central-1). Записи старше 7 дней удаляются при старте и при каждом запросе к ящику.
