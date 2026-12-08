// PostgREST 汎用クライアント（設計書 8.2）
import { buildRestUrl, withIdOrder } from '../lib/rest-url.js';
import { restErrorMessage, parseContentRangeTotal } from '../lib/rest-errors.js';

export const PAGE_SIZE = 1000;

export class RestError extends Error {
  constructor({ status, code, message, details, hint }) {
    super(message || `HTTP ${status}`);
    this.name = 'RestError';
    this.status = status;
    this.code = code ?? null;
    this.details = details ?? null;
    this.hint = hint ?? null;
    this.userMessage = restErrorMessage({ status, code, message, details });
  }
}

/**
 * @param {{baseUrl:string, apiKey:string, getAccessToken:(o?:{force?:boolean})=>Promise<string|null>, fetch?:Function}} deps
 */
export function createRestClient(deps) {
  const doFetch = (...a) => (deps.fetch ?? globalThis.fetch.bind(globalThis))(...a);

  async function send(url, init, token) {
    const headers = { apikey: deps.apiKey, ...init.headers };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      return await doFetch(url, { ...init, headers });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new RestError({ status: 0, code: 'NETWORK', message: 'network error' });
    }
  }

  /**
   * @returns {Promise<{data:any, status:number, headers:Headers, total:number|null}>}
   */
  async function request(table, { method = 'GET', params, body, prefer, signal, headers } = {}) {
    const url = buildRestUrl(deps.baseUrl, table, params);
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (prefer) h.Prefer = prefer;
    const init = { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal };
    let token = await deps.getAccessToken();
    let res = await send(url, init, token);
    if (res.status === 401) {
      token = await deps.getAccessToken({ force: true });
      if (token) res = await send(url, init, token);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const e = data && typeof data === 'object' ? data : {};
      throw new RestError({ status: res.status, code: e.code, message: e.message, details: e.details, hint: e.hint });
    }
    return { data, status: res.status, headers: res.headers, total: parseContentRangeTotal(res.headers.get('content-range')) };
  }

  /** limit/offset で全件取得（order の末尾に id を補う。レビュー M-6） */
  async function fetchAll(table, params = {}, { pageSize = PAGE_SIZE, idCol = 'id', signal } = {}) {
    const base = { ...params, order: withIdOrder(params.order, idCol) };
    const out = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data } = await request(table, { params: { ...base, limit: pageSize, offset }, signal });
      const rows = Array.isArray(data) ? data : [];
      out.push(...rows);
      if (rows.length < pageSize) break;
    }
    return out;
  }

  async function rpc(name, args = {}, opts = {}) {
    const { data } = await request(`rpc/${name}`, { method: 'POST', body: args, ...opts });
    return data;
  }

  return { request, fetchAll, rpc };
}
