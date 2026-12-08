import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errorResponse, readJson, HttpError, postOnly } from '../netlify/lib/http.mjs';
import { createLog } from './helpers/mock-fetch.mjs';

const req = (body, init = {}) => new Request('https://x.netlify.app/api/test', { method: 'POST', body, ...init });

test('json / errorResponse の形式とヘッダ', async () => {
  const r = json(200, { ok: true, a: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('access-control-allow-origin'), null); // CORS ヘッダなし
  assert.deepEqual(await r.json(), { ok: true, a: 1 });
  const e = errorResponse(401, 'UNAUTHENTICATED');
  assert.equal(e.status, 401);
  assert.deepEqual(await e.json(), { ok: false, error: { code: 'UNAUTHENTICATED', message: '再ログインしてください' } });
  const e2 = errorResponse(429, 'DAILY_LIMIT', '上限です', { usage: { remaining: 0 } });
  assert.deepEqual(await e2.json(), { ok: false, error: { code: 'DAILY_LIMIT', message: '上限です' }, usage: { remaining: 0 } });
});

test('readJson: 正常・サイズ超過・不正 JSON・不正 UTF-8', async () => {
  assert.deepEqual(await readJson(req('{"a":"あ"}'), 100), { a: 'あ' });
  await assert.rejects(readJson(req('{"a":"' + 'x'.repeat(200) + '"}'), 100), (e) => e instanceof HttpError && e.status === 400 && e.code === 'INVALID_INPUT');
  // content-length を偽っても実サイズで判定
  await assert.rejects(readJson(req('x'.repeat(200), { headers: { 'content-length': '10' } }), 100), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(readJson(req('{bad'), 100), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(readJson(req(''), 100), (e) => e.code === 'INVALID_INPUT');
  await assert.rejects(readJson(req(new Uint8Array([0x7b, 0xff, 0x7d])), 100), (e) => e.code === 'INVALID_INPUT');
  // マルチバイトはバイト数で数える
  await assert.rejects(readJson(req(JSON.stringify({ a: 'あ'.repeat(40) })), 100), (e) => e.code === 'INVALID_INPUT');
});

test('postOnly: POST 以外は 405、HttpError は所定形式、想定外の例外は 500（詳細を出さない）', async () => {
  const log = createLog();
  const h = postOnly(async (r) => {
    const b = await readJson(r, 1000);
    if (b.fail === 'http') throw new HttpError(403, 'NOT_MEMBER');
    if (b.fail === 'boom') throw new Error('secret token abc');
    return json(200, { ok: true, echo: b.v });
  }, { log });
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
    const r = await h(new Request('https://x/api/t', { method }));
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.get('allow'), 'POST');
    assert.equal((await r.json()).error.code, 'METHOD_NOT_ALLOWED');
  }
  const ok = await h(req('{"v":1}'));
  assert.deepEqual(await ok.json(), { ok: true, echo: 1 });
  const f = await h(req('{"fail":"http"}'));
  assert.equal(f.status, 403);
  assert.equal((await f.json()).error.code, 'NOT_MEMBER');
  const b = await h(req('{"fail":"boom"}'));
  assert.equal(b.status, 500);
  const text = await b.text();
  assert.ok(!text.includes('secret'));
  assert.ok(!log.lines.some(([, l]) => l.includes('secret')));
  const bad = await h(req('nope'));
  assert.equal(bad.status, 400);
});
