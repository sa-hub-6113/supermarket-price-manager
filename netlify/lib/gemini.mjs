// Gemini 呼び出し（設計書 5 章）。fetch・sleep・now は注入（node --test でモック）。
import { SYSTEM_PROMPT, buildUserPrompt, RESPONSE_SCHEMA, schemaWithoutOrdering } from '../../public/js/lib/scan-prompt.js';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
/**
 * 既定モデル: Gemini 3.5 Flash Lite（2026-12-09 ユーザー決定。無料枠 RPM 15・RPD 500）。
 * API 上の正式なモデル ID はこの開発環境から確認できないため、AI Studio の「Get code」で確認し、
 * 異なる場合は Netlify の環境変数 GEMINI_MODEL で上書きする（README 参照）。
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_TIMEOUT_MS = 45000;
/**
 * 出力トークン上限（thinking を含むため下げない。レビュー M-2）。
 * チラシで上限に達した場合は、切れた JSON から読めた品目だけを救済する（P3。scan-parse.js / flyer.js）。
 */
export const MAX_OUTPUT_TOKENS = 16384;
/** 5xx のリトライは残り時間がこれ以上あるときだけ */
export const RETRY_MIN_REMAINING_MS = 15000;
export const RETRY_DELAY_MS = 1000;

const BLOCK_REASONS = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY']);
const MODEL_RE = /^[a-z0-9][a-z0-9.\-_]{0,99}$/i;

/** GEMINI_MODEL の正規化（'models/' 接頭辞を外す）。不正なら null */
export function normalizeModel(raw) {
  const s = String(raw ?? '').trim().replace(/^models\//, '');
  if (!s) return DEFAULT_GEMINI_MODEL;
  return MODEL_RE.test(s) ? s : null;
}

/**
 * GEMINI_THINKING → thinkingConfig（レビュー M-2）
 * - off: 送らない
 * - low（既定）: 2.5 系は thinkingBudget: 0、それ以外は thinkingLevel: 'low'
 * - 数値: thinkingBudget: 数値
 */
export function thinkingConfigFor(model, setting, mode = 'tag') {
  const s = String(setting ?? '').trim().toLowerCase() || 'low';
  if (s === 'off') return null;
  if (/^\d+$/.test(s)) return { thinkingBudget: Number(s) };
  if (String(model).startsWith('gemini-2.5-')) return { thinkingBudget: 0 };
  // チラシは出力が長いので、既定（low）では thinking を最小にして出力と時間に回す（レビュー P3 L-13）。
  // モデルが minimal に未対応なら 400（thinking）→ thinkingConfig を外して 1 回再試行する
  if (mode === 'flyer') return { thinkingLevel: 'minimal' };
  return { thinkingLevel: 'low' };
}

/**
 * generateContent のリクエスト本文
 * @param {{mode:'tag'|'flyer', mimeType:string, data:string, today:string, model?:string, thinking?:string|null,
 *          withThinking?:boolean, withOrdering?:boolean}} o
 */
export function buildGeminiRequest({ mode, mimeType, data, today, model = DEFAULT_GEMINI_MODEL, thinking = 'low', withThinking = true, withOrdering = true }) {
  const generationConfig = {
    temperature: 0,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    responseMimeType: 'application/json',
    responseSchema: withOrdering ? RESPONSE_SCHEMA : schemaWithoutOrdering(),
  };
  const tc = withThinking ? thinkingConfigFor(model, thinking, mode) : null;
  if (tc) generationConfig.thinkingConfig = tc;
  return {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{
      role: 'user',
      parts: [
        { inline_data: { mime_type: mimeType, data } },
        { text: buildUserPrompt(mode, today) },
      ],
    }],
    generationConfig,
  };
}

export function geminiUrl(model) {
  return `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`;
}

/**
 * 応答 JSON から本文テキストを取り出す。
 * 出力上限（MAX_TOKENS）で止まった場合も、テキストがあれば truncated: true で返す（読めた品目を救済する。P3）。
 * @returns {{ok:true, text:string, truncated:boolean} | {ok:false, code:'GEMINI_BLOCKED'|'GEMINI_TRUNCATED'}}
 */
export function extractGeminiText(json) {
  if (json?.promptFeedback?.blockReason) return { ok: false, code: 'GEMINI_BLOCKED' };
  const c = Array.isArray(json?.candidates) ? json.candidates[0] : null;
  if (!c) return { ok: false, code: 'GEMINI_BLOCKED' };
  if (BLOCK_REASONS.has(c.finishReason)) return { ok: false, code: 'GEMINI_BLOCKED' };
  const truncated = c.finishReason === 'MAX_TOKENS';
  const parts = Array.isArray(c.content?.parts) ? c.content.parts : [];
  const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  if (!text.trim()) return { ok: false, code: truncated ? 'GEMINI_TRUNCATED' : 'GEMINI_BLOCKED' };
  return { ok: true, text, truncated };
}

/** 429 の本文 → 日次枠（PerDay）か分間上限か */
export function classifyGemini429(body) {
  const err = body?.error ?? {};
  const ids = [];
  for (const d of Array.isArray(err.details) ? err.details : []) {
    for (const v of Array.isArray(d?.violations) ? d.violations : []) {
      if (v?.quotaId) ids.push(String(v.quotaId));
      if (v?.quotaMetric) ids.push(String(v.quotaMetric));
    }
  }
  const text = `${ids.join(' ')} ${err.message ?? ''}`;
  return /PerDay/i.test(text) ? 'GEMINI_QUOTA_EXHAUSTED' : 'GEMINI_RATE_LIMITED';
}

function isThinkingError(body, text) {
  const msg = `${body?.error?.message ?? ''} ${text ?? ''}`;
  return /thinking/i.test(msg);
}

/** スキーマの propertyOrdering に未対応のモデル（P3 で追加した項目） */
function isOrderingError(body, text) {
  const msg = `${body?.error?.message ?? ''} ${text ?? ''}`;
  return /property_?ordering/i.test(msg);
}

/**
 * Gemini を呼ぶ（5xx の 1 回リトライ、thinking 非対応 400 の 1 回再試行、タイムアウト）
 * @param {{apiKey:string, model:string, thinking?:string, timeoutMs?:number, mode:string, mimeType:string, data:string, today:string,
 *          fetch:Function, now?:()=>number, sleep?:(ms:number)=>Promise<void>, log?:Console}} o
 * @returns {Promise<{ok:true, text:string, truncated:boolean, attempts:number} | {ok:false, status:number, code:string, retryAfter?:string|null, attempts:number}>}
 */
export async function callGemini(o) {
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o.log ?? console;
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = now() + timeoutMs;
  let withThinking = true;
  let withOrdering = true;
  let retried5xx = false;
  let retriedThinking = false;
  let attempts = 0;

  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) return { ok: false, status: 504, code: 'GEMINI_TIMEOUT', attempts };
    const body = buildGeminiRequest({
      mode: o.mode, mimeType: o.mimeType, data: o.data, today: o.today, model: o.model, thinking: o.thinking, withThinking, withOrdering,
    });
    attempts++;
    let res;
    try {
      res = await o.fetch(geminiUrl(o.model), {
        method: 'POST',
        headers: { 'x-goog-api-key': o.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(remaining),
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { ok: false, status: 504, code: 'GEMINI_TIMEOUT', attempts };
      log.error?.('gemini: network');
      return { ok: false, status: 502, code: 'GEMINI_UNAVAILABLE', attempts };
    }
    let text = '';
    try {
      text = await res.text();
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { ok: false, status: 504, code: 'GEMINI_TIMEOUT', attempts };
      return { ok: false, status: 502, code: 'GEMINI_UNAVAILABLE', attempts };
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (res.status === 200) {
      const r = extractGeminiText(json);
      if (!r.ok) return { ok: false, status: 502, code: r.code, attempts };
      return { ok: true, text: r.text, truncated: r.truncated, attempts };
    }
    if (res.status === 400) {
      if (withThinking && !retriedThinking && isThinkingError(json, text) && thinkingConfigFor(o.model, o.thinking, o.mode)) {
        retriedThinking = true;
        withThinking = false;
        log.log?.('gemini: retry without thinkingConfig');
        continue;
      }
      if (withOrdering && isOrderingError(json, text)) {
        withOrdering = false;
        log.log?.('gemini: retry without propertyOrdering');
        continue;
      }
      return { ok: false, status: 422, code: 'IMAGE_UNREADABLE', attempts };
    }
    if (res.status === 401 || res.status === 403) {
      log.error?.('gemini auth');
      return { ok: false, status: 500, code: 'SERVER_MISCONFIG', attempts };
    }
    if (res.status === 404) {
      // モデル ID の誤り（GEMINI_MODEL の設定ミス）
      log.error?.('gemini model not found');
      return { ok: false, status: 500, code: 'SERVER_MISCONFIG', attempts };
    }
    if (res.status === 429) {
      return { ok: false, status: 429, code: classifyGemini429(json), retryAfter: res.headers.get('retry-after'), attempts };
    }
    if (res.status >= 500) {
      if (!retried5xx && deadline - now() >= RETRY_MIN_REMAINING_MS) {
        retried5xx = true;
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      return { ok: false, status: 502, code: 'GEMINI_UNAVAILABLE', attempts };
    }
    return { ok: false, status: 502, code: 'GEMINI_UNAVAILABLE', attempts };
  }
}
