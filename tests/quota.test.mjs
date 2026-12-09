import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quotaWindow, formatResetTimeJst, parseDailyLimit, currentUsage, DEFAULT_SCAN_DAILY_LIMIT } from '../public/js/lib/quota.js';

const jst = (s) => new Date(`${s}+09:00`);

test('冬（PST）: 太平洋時間 0 時 = JST 17:00 にリセット', () => {
  const w = quotaWindow(jst('2026-12-09T12:00:00'));
  assert.equal(w.start.toISOString(), '2026-12-08T08:00:00.000Z'); // 12/8 17:00 JST
  assert.equal(w.resetsAt.toISOString(), '2026-12-09T08:00:00.000Z'); // 12/9 17:00 JST
  assert.equal(formatResetTimeJst(w.resetsAt), '17:00');
});

test('夏（PDT）: JST 16:00 にリセット', () => {
  const w = quotaWindow(jst('2026-07-15T10:00:00'));
  assert.equal(w.start.toISOString(), '2026-07-14T07:00:00.000Z');
  assert.equal(w.resetsAt.toISOString(), '2026-07-15T07:00:00.000Z');
  assert.equal(formatResetTimeJst(w.resetsAt), '16:00');
});

test('JST 16:59 / 17:00 の境界（冬）', () => {
  const a = quotaWindow(jst('2026-12-09T16:59:59'));
  const b = quotaWindow(jst('2026-12-09T17:00:00'));
  assert.equal(a.resetsAt.toISOString(), '2026-12-09T08:00:00.000Z');
  assert.equal(b.start.toISOString(), '2026-12-09T08:00:00.000Z');
  assert.equal(b.resetsAt.toISOString(), '2026-12-10T08:00:00.000Z');
});

test('夏時間の開始日（2026-03-08）前後: 1 日が 23 時間', () => {
  // 3/8 0:00 PST = 08:00Z、3/9 0:00 PDT = 07:00Z
  const w = quotaWindow(new Date('2026-03-08T12:00:00Z'));
  assert.equal(w.start.toISOString(), '2026-03-08T08:00:00.000Z');
  assert.equal(w.resetsAt.toISOString(), '2026-03-09T07:00:00.000Z');
  const prev = quotaWindow(new Date('2026-03-08T07:59:59Z'));
  assert.equal(prev.resetsAt.toISOString(), '2026-03-08T08:00:00.000Z');
  const next = quotaWindow(new Date('2026-03-09T07:00:00Z'));
  assert.equal(next.start.toISOString(), '2026-03-09T07:00:00.000Z');
});

test('夏時間の終了日（2026-11-01）: 1 日が 25 時間', () => {
  const w = quotaWindow(new Date('2026-11-01T12:00:00Z'));
  assert.equal(w.start.toISOString(), '2026-11-01T07:00:00.000Z');
  assert.equal(w.resetsAt.toISOString(), '2026-11-02T08:00:00.000Z');
});

test('月末・年末をまたぐ', () => {
  const w = quotaWindow(jst('2027-01-01T09:00:00')); // PT 12/31 16:00
  assert.equal(w.start.toISOString(), '2026-12-31T08:00:00.000Z');
  assert.equal(w.resetsAt.toISOString(), '2027-01-01T08:00:00.000Z');
});

test('戻り値は Z 形式で PostgREST に渡せる', () => {
  const w = quotaWindow(Date.parse('2026-12-09T03:00:00Z'));
  assert.match(w.start.toISOString(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(w.start < new Date('2026-12-09T03:00:00Z'));
  assert.ok(w.resetsAt > new Date('2026-12-09T03:00:00Z'));
});

test('parseDailyLimit: 既定 100、不正値は既定', () => {
  assert.equal(DEFAULT_SCAN_DAILY_LIMIT, 100);
  assert.equal(parseDailyLimit(undefined), 100);
  assert.equal(parseDailyLimit(''), 100);
  assert.equal(parseDailyLimit(' 50 '), 50);
  assert.equal(parseDailyLimit('2'), 2);
  assert.equal(parseDailyLimit('0'), 100);
  assert.equal(parseDailyLimit('abc'), 100);
  assert.equal(parseDailyLimit('1.5'), 100);
});

test('currentUsage: リセット前は残りを返し、過ぎたら null', () => {
  const u = { remaining: 0, limit: 100, resetsAt: '2026-12-09T08:00:00.000Z' };
  assert.deepEqual(currentUsage(u, new Date('2026-12-09T07:59:00Z')), { remaining: 0, limit: 100, resetsAt: u.resetsAt, exhausted: true });
  assert.equal(currentUsage(u, new Date('2026-12-09T08:00:00Z')), null);
  assert.equal(currentUsage({ ...u, remaining: 5 }, new Date('2026-12-09T00:00:00Z')).exhausted, false);
  assert.equal(currentUsage(null, new Date()), null);
  assert.equal(currentUsage({ remaining: 'x', limit: 1, resetsAt: u.resetsAt }, new Date('2026-12-09T00:00:00Z')), null);
});
