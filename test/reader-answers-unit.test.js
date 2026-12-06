'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const ra = require('../lib/reader-answers');

test('пустой токен — 503, чужой — 401, свой — ok', () => {
  assert.equal(ra.authorize('Bearer x', '').status, 503);
  assert.equal(ra.authorize('Bearer x', 'secret').status, 401);
  assert.equal(ra.authorize('', 'secret').status, 401);
  assert.equal(ra.authorize('Bearer secret', 'secret').ok, true);
});

test('validateWrite проверяет поля и лимит 20 КБ', () => {
  const ok = ra.validateWrite({ request_id: 'abc', command: 'c', answer: 'текст' });
  assert.equal(ok.ok, true);
  assert.equal(ra.validateWrite({ request_id: '', command: 'c', answer: 't' }).status, 400);
  assert.equal(ra.validateWrite({ request_id: 'a'.repeat(65), command: 'c', answer: 't' }).status, 400);
  assert.equal(ra.validateWrite({ request_id: 'a', command: '', answer: 't' }).status, 400);
  assert.equal(ra.validateWrite({ request_id: 'a', command: 'c', answer: 1 }).status, 400);
  assert.equal(ra.validateWrite({ request_id: 'a', command: 'c', answer: 'x'.repeat(20481) }).status, 413);
});

test('validateAck и parseSince', () => {
  assert.equal(ra.validateAck({ ids: ['a', 'b'] }).ok, true);
  assert.equal(ra.validateAck({ ids: ['a'.repeat(65)] }).status, 400);
  assert.equal(ra.validateAck({ ids: new Array(101).fill('a') }).status, 400);
  assert.equal(ra.parseSince('').ok, true);
  assert.equal(ra.parseSince('не-дата').status, 400);
  assert.equal(ra.parseSince('2026-12-04T20:00:00.000Z').ok, true);
});
