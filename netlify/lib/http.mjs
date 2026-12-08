// Functions 共通: 応答形式・エラー・JSON 読み込み（設計書 4.3）

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export const MESSAGES = {
  INVALID_INPUT: '入力内容を確認してください',
  UNAUTHENTICATED: '再ログインしてください',
  NOT_MEMBER: '権限がありません',
  METHOD_NOT_ALLOWED: 'このメソッドは使えません',
  SERVER_MISCONFIG: '設定に問題があります。管理者に連絡してください',
  INTERNAL: 'サーバーでエラーが発生しました',
};

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} [message] 利用者向け文言
   * @param {object} [extra] 応答本文に追加するフィールド
   */
  constructor(status, code, message, extra) {
    super(message ?? MESSAGES[code] ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function errorResponse(status, code, message, extra = {}, headers = {}) {
  return json(status, { ok: false, error: { code, message: message ?? MESSAGES[code] ?? code }, ...extra }, headers);
}

/**
 * リクエスト本文を JSON として読む。maxBytes 超過・不正 JSON は 400 INVALID_INPUT。
 */
export async function readJson(req, maxBytes) {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(400, 'INVALID_INPUT', 'データが大きすぎます');
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new HttpError(400, 'INVALID_INPUT', 'データが大きすぎます');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new HttpError(400, 'INVALID_INPUT');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_INPUT');
  }
}

/**
 * POST 専用ハンドラの共通処理: POST 以外は 405、HttpError は所定の形式、その他は 500。
 * （config に method を書かずにハンドラで 405 を返す。レビュー L-9）
 */
export function postOnly(handler, { log = console } = {}) {
  return async (req, ...rest) => {
    try {
      if (req.method !== 'POST') {
        return errorResponse(405, 'METHOD_NOT_ALLOWED', undefined, {}, { Allow: 'POST' });
      }
      return await handler(req, ...rest);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.code, e.message, e.extra || {});
      log.error?.(`function error: ${e?.name ?? 'Error'}`);
      return errorResponse(500, 'INTERNAL');
    }
  };
}
