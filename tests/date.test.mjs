import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayJst, jstMidnightIso, isIsoDate, addDays, diffDays, inferYear, formatMd } from '../public/js/lib/date.js';

test('todayJst: UTC 14:59 / 15:00 の JST 日付境界', () => {
  assert.equal(todayJst(new Date('2026-12-07T14:59:59.999Z')), '2026-12-07');
  assert.equal(todayJst(new Date('2026-12-07T15:00:00.000Z')), '2026-12-08');
  assert.equal(todayJst(new Date('2026-12-31T15:00:00Z')), '2027-01-01');
  assert.equal(todayJst('2026-12-07T22:00:00Z'), '2026-12-08'); // daily-job 起動時刻（07:00 JST）
});

test('jstMidnightIso: Z で終わる UTC 形式（+09:00 を含まない）', () => {
  const s = jstMidnightIso(new Date('2026-12-08T03:00:00Z'));
  assert.equal(s, '2026-12-07T15:00:00.000Z');
  assert.ok(s.endsWith('Z'));
  assert.ok(!s.includes('+'));
  assert.equal(jstMidnightIso(new Date('2026-12-07T15:00:00Z')), '2026-12-07T15:00:00.000Z');
  assert.equal(jstMidnightIso(new Date('2026-12-07T14:59:59Z')), '2026-12-06T15:00:00.000Z');
});

test('isIsoDate', () => {
  assert.equal(isIsoDate('2026-12-08'), true);
  assert.equal(isIsoDate('2028-02-29'), true);
  assert.equal(isIsoDate('2026-02-29'), false);
  assert.equal(isIsoDate('2026-13-01'), false);
  assert.equal(isIsoDate('2026-1-01'), false);
  assert.equal(isIsoDate(''), false);
  assert.equal(isIsoDate(null), false);
  assert.equal(isIsoDate('2026-12-08T00:00:00Z'), false);
});

test('addDays / diffDays', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(diffDays('2026-12-01', '2026-12-08'), 7);
  assert.equal(diffDays('2026-12-08', '2026-12-01'), -7);
  assert.equal(diffDays('2026-12-10', '2027-02-10'), 62);
  assert.throws(() => addDays('bad', 1));
});

test('inferYear: 12 月に 1/5 → 翌年、1 月に 12/28 → 前年', () => {
  assert.equal(inferYear(1, 5, '2026-12-20'), '2027-01-05');
  assert.equal(inferYear(12, 28, '2027-01-03'), '2026-12-28');
  assert.equal(inferYear(9, 1, '2026-12-08'), '2026-09-01');
  assert.equal(inferYear(6, 1, '2026-12-08'), '2027-06-01'); // 190 日前より 175 日後が近い
  assert.equal(inferYear(12, 10, '2026-12-08'), '2026-12-10');
  assert.equal(inferYear(2, 30, '2026-12-08'), null);
  assert.equal(inferYear(2, 29, '2027-12-01'), '2028-02-29');
});

test('formatMd', () => {
  assert.equal(formatMd('2026-12-12'), '12/12(土)');
  assert.equal(formatMd('2026-12-11'), '12/11(金)');
  assert.equal(formatMd('bad'), '');
});
