// Netlify Functions の呼び出し（設計書 8.2）。P2: /api/scan、P3: /api/push-test。
// 読み取りは「scanner アダプタ」として提供する（デモ版は js/demo/sample-scanner.js で差し替える）。
import { ScanError } from '../lib/scan-errors.js';

export const FUNCTION_TIMEOUT_MS = 70000;

/**
 * 本番の読み取り（POST /api/scan）
 * @param {{getAccessToken:(o?:{force?:boolean})=>Promise<string|null>, fetch?:Function,
 *          toBase64?:(blob:Blob)=>Promise<string>, endpoint?:string, timeoutMs?:number}} deps
 */
export function createServerScanner(deps) {
  const doFetch = (...a) => (deps.fetch ?? globalThis.fetch.bind(globalThis))(...a);
  const endpoint = deps.endpoint ?? '/api/scan';

  async function post(body, token) {
    return doFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
      signal: AbortSignal.timeout(deps.timeoutMs ?? FUNCTION_TIMEOUT_MS),
    });
  }

  return {
    kind: 'server',
    /** 利用可否（本番は常に利用可。回数は応答の usage で分かる） */
    async status() {
      return { available: true };
    },
    /**
     * @param {{mode:'tag'|'flyer', image:{blob:Blob, mimeType:string, base64?:string}}} o
     * @returns {Promise<{result:object, usage:object|null, model:string|null}>}
     */
    async scan({ mode, image }) {
      let token = await deps.getAccessToken();
      if (!token) throw new ScanError('UNAUTHENTICATED');
      const data = image.base64 ?? await deps.toBase64(image.blob);
      const body = JSON.stringify({ mode, image: { mimeType: image.mimeType, data } });
      let res;
      try {
        res = await post(body, token);
        if (res.status === 401) {
          token = await deps.getAccessToken({ force: true });
          if (!token) throw new ScanError('UNAUTHENTICATED');
          res = await post(body, token);
        }
      } catch (e) {
        if (e instanceof ScanError) throw e;
        if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new ScanError('GEMINI_TIMEOUT');
        throw new ScanError('NETWORK');
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.ok && json?.ok) return { result: json.result, usage: json.usage ?? null, model: json.model ?? null };
      const code = json?.error?.code || (res.status >= 500 ? 'GEMINI_UNAVAILABLE' : 'INTERNAL');
      const ra = Number(res.headers.get('retry-after'));
      throw new ScanError(code, {
        message: json?.error?.message,
        status: res.status,
        usage: json?.usage ?? null,
        retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null,
      });
    },
  };
}

/**
 * テスト通知（POST /api/push-test。P3）
 * @param {{getAccessToken:(o?:{force?:boolean})=>Promise<string|null>, fetch?:Function, endpoint?:string, timeoutMs?:number}} deps
 */
export function createPushTester(deps) {
  const doFetch = (...a) => (deps.fetch ?? globalThis.fetch.bind(globalThis))(...a);
  const endpoint = deps.endpoint ?? '/api/push-test';
  const post = (token) => doFetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: '{}',
    signal: AbortSignal.timeout(deps.timeoutMs ?? 30000),
  });
  const fail = (message, code) => Object.assign(new Error(message), { userMessage: message, code });
  return {
    /** @returns {Promise<{endpointHost:string, status:number, ok:boolean, removed?:boolean}[]>} */
    async send() {
      let token = await deps.getAccessToken();
      if (!token) throw fail('再ログインしてください', 'UNAUTHENTICATED');
      let res;
      try {
        res = await post(token);
        if (res.status === 401) {
          token = await deps.getAccessToken({ force: true });
          if (!token) throw fail('再ログインしてください', 'UNAUTHENTICATED');
          res = await post(token);
        }
      } catch (e) {
        if (e?.userMessage) throw e;
        throw fail('通信できませんでした。電波の良い場所で再試行してください', 'NETWORK');
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.ok && json?.ok && Array.isArray(json.results)) return json.results;
      throw fail(json?.error?.message || 'テスト通知を送れませんでした', json?.error?.code || 'INTERNAL');
    },
  };
}
