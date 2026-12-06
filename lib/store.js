'use strict';

const { Pool } = require('pg');

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

let pool = null;
let dbEnabled = false;
let qual = '"public"';
let allowUnref = false;

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function table(name) {
  return `${qual}.${name}`;
}

function chooseSchema() {
  const explicit = typeof process.env.STORE_SCHEMA === 'string' ? process.env.STORE_SCHEMA.trim() : '';
  if (explicit) {
    if (!SCHEMA_RE.test(explicit)) throw new Error('bad schema');
    return explicit;
  }
  if (process.env.NODE_TEST_CONTEXT) return `t_${process.pid}`;
  return 'public';
}

function sslModeOf(connectionString) {
  try {
    return (new URL(connectionString).searchParams.get('sslmode') || '').toLowerCase();
  } catch (_) {
    const match = /(?:\?|&)sslmode=([^&]*)/i.exec(connectionString);
    return match ? decodeURIComponent(match[1]).toLowerCase() : '';
  }
}

function connectionConfig(connectionString) {
  const mode = sslModeOf(connectionString);
  let stripped = connectionString;
  try {
    const url = new URL(connectionString);
    url.searchParams.delete('sslmode');
    url.searchParams.delete('uselibpqcompat');
    stripped = url.toString();
  } catch (_) { /* исходную строку в лог не пишем */ }
  const cfg = {
    connectionString: stripped,
    max: 3,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    keepAlive: true,
  };
  if (mode === 'disable') cfg.ssl = false;
  else if (mode === 'verify-full' || mode === 'verify-ca') cfg.ssl = { rejectUnauthorized: true };
  else if (mode) cfg.ssl = { rejectUnauthorized: false };
  return cfg;
}

function unrefClient(client) {
  const stream = client && client.connection && client.connection.stream;
  if (stream && typeof stream.unref === 'function') stream.unref();
}

function unrefIdle() {
  allowUnref = true;
  if (!pool) return;
  for (const client of pool._clients || []) unrefClient(client);
}

function toIso(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return String(value);
  return new Date(parsed).toISOString();
}

function readerStamp() {
  return new Date().toISOString();
}

async function migrate(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS ${table('reader_answers')} (
    request_id text PRIMARY KEY,
    command text NOT NULL,
    answer text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    picked_up_at timestamptz
  )`);
  await client.query(
    `CREATE INDEX IF NOT EXISTS reader_answers_pending_idx ON ${table('reader_answers')} (updated_at) WHERE picked_up_at IS NULL`,
  );
}

async function connect(connectionString) {
  if (!connectionString || !String(connectionString).trim()) {
    dbEnabled = false;
    return false;
  }
  const schema = chooseSchema();
  qual = quoteIdent(schema);
  pool = new Pool(connectionConfig(connectionString));
  pool.on('error', () => {
    if (!dbEnabled) return;
    console.log('Хранилище: ошибка соединения Postgres');
  });
  pool.on('connect', (client) => {
    if (allowUnref) unrefClient(client);
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (schema !== 'public') await client.query(`CREATE SCHEMA IF NOT EXISTS ${qual}`);
    await migrate(client);
    await client.query(
      `DELETE FROM ${table('reader_answers')} WHERE updated_at < now() - interval '7 days'`,
    );
    await client.query('COMMIT');
    dbEnabled = true;
    return true;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* уже закрыто */ }
    dbEnabled = false;
    console.error('Хранилище: не удалось подключиться');
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  dbEnabled = false;
  const current = pool;
  pool = null;
  if (current) await current.end().catch(() => {});
}

async function withReader(fn) {
  if (!dbEnabled || !pool) return { unavailable: true };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM ${table('reader_answers')} WHERE updated_at < now() - interval '7 days'`,
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (_) {
    try { await client.query('ROLLBACK'); } catch (_) { /* транзакция уже закрыта */ }
    console.error('Ящик ответов: операция не выполнена');
    return { unavailable: true };
  } finally {
    client.release();
  }
}

function publicReaderAnswer(row) {
  return {
    request_id: row.request_id,
    command: row.command,
    answer: row.answer,
    updated_at: toIso(row.updated_at),
  };
}

async function saveReaderAnswer({ requestId, command, answer }) {
  return withReader(async (client) => {
    const found = await client.query(
      `SELECT 1 FROM ${table('reader_answers')} WHERE request_id = $1 FOR UPDATE`,
      [requestId],
    );
    const stamp = readerStamp();
    if (found.rowCount === 0) {
      await client.query(
        `INSERT INTO ${table('reader_answers')} (request_id, command, answer, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $4)`,
        [requestId, command, answer, stamp],
      );
      return { inserted: true };
    }
    await client.query(
      `UPDATE ${table('reader_answers')}
       SET command = $2, answer = $3, updated_at = $4, picked_up_at = NULL
       WHERE request_id = $1`,
      [requestId, command, answer, stamp],
    );
    return { inserted: false };
  });
}

async function listReaderAnswers(since) {
  return withReader(async (client) => {
    const params = [];
    let newer = '';
    if (since) {
      params.push(since);
      newer = 'AND updated_at > $1::timestamptz';
    }
    const found = await client.query(
      `SELECT request_id, command, answer, updated_at
       FROM ${table('reader_answers')}
       WHERE picked_up_at IS NULL ${newer}
       ORDER BY updated_at ASC, request_id ASC`,
      params,
    );
    return { answers: found.rows.map(publicReaderAnswer) };
  });
}

async function ackReaderAnswers(ids) {
  return withReader(async (client) => {
    if (!ids.length) return { acked: 0 };
    const updated = await client.query(
      `UPDATE ${table('reader_answers')}
       SET picked_up_at = $2
       WHERE request_id = ANY($1::text[])
         AND picked_up_at IS NULL`,
      [ids, readerStamp()],
    );
    return { acked: updated.rowCount || 0 };
  });
}

module.exports = {
  connect,
  close,
  unrefIdle,
  saveReaderAnswer,
  listReaderAnswers,
  ackReaderAnswers,
};
