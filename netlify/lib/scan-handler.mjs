// POST /api/scan の本体（設計書 4.4）
import { postOnly, readJson, json, errorResponse, HttpError } from './http.mjs';
import { requireMember, userRest, bearerToken } from './supabase.mjs';
import { normalizeSupabaseUrl, optionalEnv } from './env.mjs';
import { callGemini, normalizeModel, DEFAULT_TIMEOUT_MS } from './gemini.mjs';
import { validateScanRequest } from '../../public/js/lib/validate.js';
import { parseScanResult } from '../../public/js/lib/scan-parse.js';
import { quotaWindow, parseDailyLimit, DEFAULT_FLYER_DAILY_LIMIT } from '../../public/js/lib/quota.js';
import { todayJst } from '../../public/js/lib/date.js';
import { SCAN_MESSAGES } from '../../public/js/lib/scan-errors.js';

/** 本文の上限（画像 3,500,000 文字＋JSON の余白） */
export const MAX_BODY_BYTES = 3_600_000;
/**
 * 時間予算（レビュー P2 L-1）: Netlify の同期 Function は 60 秒で強制終了されるため、
 * Gemini の待ち時間はリクエスト開始から 50 秒までに収め、結果の記録（最大 5 秒）の時間を残す。
 */
export const REQUEST_BUDGET_MS = 50_000;
/** Gemini に渡す最低限の時間（これ未満なら呼ばずに GEMINI_TIMEOUT） */
export const MIN_GEMINI_MS = 3_000;

function usageOf(count, limit, resetsAt, flyer = null) {
  const u = { count, limit, remaining: Math.max(0, limit - count), resetsAt: resetsAt.toISOString() };
  if (flyer) u.flyer = { count: flyer.count, limit: flyer.limit, remaining: Math.max(0, flyer.limit - flyer.count) };
  return u;
}

function configuredTimeout(env) {
  const n = Number(optionalEnv(env, 'GEMINI_TIMEOUT_MS', ''));
  return Number.isInteger(n) && n >= 5000 && n <= 58000 ? n : DEFAULT_TIMEOUT_MS;
}

/** Gemini に使える時間: min(GEMINI_TIMEOUT_MS, リクエスト開始から REQUEST_BUDGET_MS までの残り) */
export function geminiBudgetMs(startedMs, nowMs, configuredMs) {
  return Math.max(0, Math.min(configuredMs, startedMs + REQUEST_BUDGET_MS - nowMs));
}

/**
 * @param {{env:object, fetch:Function, now:()=>Date, sleep?:(ms:number)=>Promise<void>, log?:Console}} deps
 */
export function createScanHandler(deps) {
  const log = deps.log ?? console;
  return postOnly(async (req) => {
    const started = deps.now().getTime();
    // 未認証のリクエストには本文（最大 3.6MB）を読ませない（レビュー P2 L-3。トークンの検証は入力検証の後）
    if (!bearerToken(req)) throw new HttpError(401, 'UNAUTHENTICATED');
    let body;
    try {
      body = await readJson(req, MAX_BODY_BYTES);
    } catch {
      throw new HttpError(400, 'INVALID_INPUT', SCAN_MESSAGES.INVALID_INPUT);
    }
    const v = validateScanRequest(body);
    if (!v.ok) throw new HttpError(400, 'INVALID_INPUT', SCAN_MESSAGES.INVALID_INPUT);
    const { mode, mimeType, data } = v.value;

    const member = await requireMember(req, { ...deps, log });
    const apiKey = optionalEnv(deps.env, 'GEMINI_API_KEY', '');
    const model = normalizeModel(deps.env?.GEMINI_MODEL);
    if (!apiKey || !model) {
      log.error?.(`SERVER_MISCONFIG: ${!apiKey ? 'GEMINI_API_KEY' : 'GEMINI_MODEL'}`);
      throw new HttpError(500, 'SERVER_MISCONFIG', SCAN_MESSAGES.SERVER_MISCONFIG);
    }
    const limit = parseDailyLimit(deps.env?.SCAN_DAILY_LIMIT);
    // チラシは別枠の上限も確認する（家族合計の内数。レビュー P3 M-4）
    const flyerLimit = mode === 'flyer' ? parseDailyLimit(deps.env?.FLYER_DAILY_LIMIT, DEFAULT_FLYER_DAILY_LIMIT) : null;
    const now = deps.now();
    const win = quotaWindow(now);
    const rest = userRest(member.token, {
      supabaseUrl: normalizeSupabaseUrl(deps.env.SUPABASE_URL),
      anonKey: optionalEnv(deps.env, 'SUPABASE_ANON_KEY', ''),
      fetch: deps.fetch,
    });

    // 日次上限の確認と予約を 1 回の RPC で（家族ごとに直列化。レビュー P2 M-1・M-2）
    let reserved;
    try {
      const body = { p_mode: mode, p_limit: limit, p_since: win.start.toISOString(), p_until: win.resetsAt.toISOString() };
      if (flyerLimit) body.p_flyer_limit = flyerLimit; // 0003 の 5 引数版
      const r = await rest('rpc/scan_reserve', { method: 'POST', body });
      if (r.status === 401) throw new HttpError(401, 'UNAUTHENTICATED');
      reserved = r.ok && r.data && typeof r.data === 'object' && Number.isInteger(r.data.count)
        && (!flyerLimit || Number.isInteger(r.data.flyer_count)) ? r.data : null;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      reserved = null;
    }
    if (!reserved) throw new HttpError(502, 'UPSTREAM_ERROR', SCAN_MESSAGES.UPSTREAM_ERROR);
    const flyerOf = () => (flyerLimit ? { count: reserved.flyer_count, limit: flyerLimit } : null);
    if (!reserved.ok) {
      const code = reserved.reason === 'flyer' ? 'FLYER_DAILY_LIMIT' : 'DAILY_LIMIT';
      return errorResponse(429, code, SCAN_MESSAGES[code], { usage: usageOf(reserved.count, limit, win.resetsAt, flyerOf()) });
    }

    // Gemini（リクエスト開始からの時間予算内）
    const today = todayJst(now);
    const budget = geminiBudgetMs(started, deps.now().getTime(), configuredTimeout(deps.env));
    const g = budget < MIN_GEMINI_MS
      ? { ok: false, status: 504, code: 'GEMINI_TIMEOUT', attempts: 0 }
      : await callGemini({
        apiKey,
        model,
        thinking: optionalEnv(deps.env, 'GEMINI_THINKING', 'low'),
        timeoutMs: budget,
        mode, mimeType, data, today,
        fetch: deps.fetch,
        now: () => deps.now().getTime(),
        sleep: deps.sleep,
        log,
      });
    let outcome;
    if (g.ok) {
      // 出力上限で切れていても、読めた品目だけを返す（P3。0 件なら GEMINI_TRUNCATED）
      const p = parseScanResult(g.text, { mode, today, truncated: g.truncated });
      outcome = p.ok
        ? { ok: true, result: p.result }
        : { ok: false, status: p.code === 'IMAGE_UNREADABLE' || p.code === 'FLYER_IN_TAG_MODE' ? 422 : 502, code: p.code };
    } else {
      outcome = g;
    }

    // 予約した行に結果を記録する（記録に失敗しても応答は返す。予約行は ok=null のまま 1 回として数えられる）
    try {
      const r = await rest('rpc/scan_finish', {
        method: 'POST',
        body: { p_id: reserved.id, p_ok: outcome.ok, p_error_code: outcome.ok ? null : outcome.code },
      });
      if (!r.ok) log.error?.(`scan: scan_finish HTTP_${r.status}`);
    } catch {
      log.error?.('scan: scan_finish NETWORK');
    }

    const usage = usageOf(reserved.count, limit, win.resetsAt, flyerOf());
    const ms = deps.now().getTime() - started;
    if (!outcome.ok) {
      log.log?.(`scan: ${outcome.code} ${ms}ms attempts=${g.attempts ?? 0}`);
      const headers = outcome.retryAfter ? { 'Retry-After': String(outcome.retryAfter) } : {};
      return errorResponse(outcome.status, outcome.code, SCAN_MESSAGES[outcome.code], { usage }, headers);
    }
    log.log?.(`scan: ok ${ms}ms items=${outcome.result.items.length}${outcome.result.truncated ? ' truncated' : ''} attempts=${g.attempts}`);
    return json(200, { ok: true, result: outcome.result, usage, model });
  }, { log });
}
