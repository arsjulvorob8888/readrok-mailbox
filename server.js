'use strict';

const express = require('express');
const readerAnswers = require('./lib/reader-answers');
const store = require('./lib/store');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '30kb' }));

function readerFail(res, result) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(result.status).json({ error: result.error });
}

app.get('/healthz', (_req, res) => {
  res.status(200).type('text/plain').send('ok');
});

app.post('/api/reader/answers/ack', async (req, res) => {
  const auth = readerAnswers.authorize(req.get('authorization'), process.env.READER_ANSWERS_READ_TOKEN);
  if (!auth.ok) return readerFail(res, auth);
  const parsed = readerAnswers.validateAck(req.body);
  if (!parsed.ok) return readerFail(res, parsed);
  const saved = await store.ackReaderAnswers(parsed.ids);
  if (!saved || saved.unavailable) return readerFail(res, { status: 503, error: 'Хранилище недоступно' });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ ok: true, acked: saved.acked });
});

app.post('/api/reader/answers', async (req, res) => {
  const auth = readerAnswers.authorize(req.get('authorization'), process.env.READER_ANSWERS_WRITE_TOKEN);
  if (!auth.ok) return readerFail(res, auth);
  const parsed = readerAnswers.validateWrite(req.body);
  if (!parsed.ok) return readerFail(res, parsed);
  const saved = await store.saveReaderAnswer(parsed);
  if (!saved || saved.unavailable) return readerFail(res, { status: 503, error: 'Хранилище недоступно' });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(saved.inserted ? 201 : 200).json({ ok: true, request_id: parsed.requestId });
});

app.get('/api/reader/answers', async (req, res) => {
  const auth = readerAnswers.authorize(req.get('authorization'), process.env.READER_ANSWERS_READ_TOKEN);
  if (!auth.ok) return readerFail(res, auth);
  const since = readerAnswers.parseSince(req.query ? req.query.since : undefined);
  if (!since.ok) return readerFail(res, since);
  const listed = await store.listReaderAnswers(since.since);
  if (!listed || listed.unavailable) return readerFail(res, { status: 503, error: 'Хранилище недоступно' });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ answers: listed.answers });
});

async function main() {
  const port = Number(process.env.PORT) || 10000;
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`readrok-mailbox слушает ${port}`);
  });
  const url = process.env.DATABASE_URL || '';
  if (url) {
    try {
      await store.connect(url);
    } catch (_) {
      // healthz уже жив; ручки ящика ответят 503, пока хранилище недоступно.
    }
  }
  store.unrefIdle();
  const shutdown = () => {
    server.close(() => {
      store.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Не удалось запустить сервер');
    console.error(err && err.message ? err.message : 'unknown');
    process.exit(1);
  });
}

module.exports = { app };
