// URL・メソッドでルーティングし、呼び出し履歴を記録する簡易 fetch モック
//
// const f = createMockFetch([
//   { method: 'GET', url: /\/auth\/v1\/user$/, respond: () => ({ status: 200, body: { id: 'u1' } }) },
// ]);
// await f('https://x/auth/v1/user', { method: 'GET' });
// f.calls → [{ url, method, headers, body, json }]

function toHeaders(h) {
  const out = {};
  if (!h) return out;
  if (h instanceof Headers) {
    h.forEach((v, k) => { out[k.toLowerCase()] = v; });
    return out;
  }
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  return out;
}

function matches(route, url, method) {
  if (route.method && route.method !== method) return false;
  if (route.url instanceof RegExp) return route.url.test(url);
  if (typeof route.url === 'function') return route.url(url);
  if (typeof route.url === 'string') return url.startsWith(route.url);
  return true;
}

export function createMockFetch(routes = []) {
  const calls = [];
  const fn = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    const headers = toHeaders(init.headers);
    let json;
    if (typeof init.body === 'string') {
      try { json = JSON.parse(init.body); } catch { json = undefined; }
    }
    const call = { url, method, headers, body: init.body, json, signal: init.signal };
    calls.push(call);
    const route = routes.find((r) => matches(r, url, method));
    if (!route) throw new Error(`mock-fetch: no route for ${method} ${url}`);
    const r = await route.respond(call, calls);
    if (r instanceof Error) throw r;
    if (r instanceof Response) return r;
    const body = r.body === undefined ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(r.status === 204 ? null : body, { status: r.status ?? 200, headers: r.headers || {} });
  };
  fn.calls = calls;
  return fn;
}

/** テスト用の JWT（署名はダミー） */
export function fakeJwt(payload) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`;
}

/** console 互換の記録用ロガー */
export function createLog() {
  const lines = [];
  return {
    lines,
    log: (...a) => lines.push(['log', a.join(' ')]),
    error: (...a) => lines.push(['error', a.join(' ')]),
    warn: (...a) => lines.push(['warn', a.join(' ')]),
  };
}
