// POST /api/scan の本体（設計書 4.4）
import { postOnly, readJson, json, errorResponse, HttpError } from './http.mjs';
import { requireMember, userRest } from './supabase.mjs';
import { normalizeSupabaseUrl, optionalEnv } from './env.mjs';
import { callGemini, normalizeModel, DEFAULT_TIMEOUT_MS } from './gemini.mjs';
import { validateScanRequest } from '../../public/js/lib/validate.js';
import { parseScanResult } from '../../public/js/lib/scan-parse.js';
import { quotaWindow, parseDailyLimit } from '../../public/js/lib/quota.js';
import { parseContentRangeTotal } from '../../public/js/lib/rest-errors.js';
import { todayJst } from '../../public/js/lib/date.js';
import { SCAN_MESSAGES } from '../../public/js/lib/scan-errors.js';

/** 本文の上限（画像 3,500,000 文字＋JSON の余白） */
export const MAX_BODY_BYTES = 3_600_000;

function usageOf(count, limit, resetsAt) {
  return { count, limit, remaining: Math.max(0, limit - count), resetsAt: resetsAt.toISOString() };
}

function timeoutMs(env) {
  const n = Number(optionalEnv(env, 'GEMINI_TIMEOUT_MS', ''));
  return Number.isInteger(n) && n >= 5000 && n <= 58000 ? n : DEFAULT_TIMEOUT_MS;
}

/**
 * @param {{env:object, fetch:Function, now:()=>Date, sleep?:(ms:number)=>Promise<void>, log?:Console}} deps
 */
export function createScanHandler(deps) {
  const log = deps.log ?? console;
  return postOnly(async (req) => {
    const started = deps.now().getTime();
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
    const now = deps.now();
    const win = quotaWindow(now);
    const rest = userRest(member.token, {
      supabaseUrl: normalizeSupabaseUrl(deps.env.SUPABASE_URL),
      anonKey: optionalEnv(deps.env, 'SUPABASE_ANON_KEY', ''),
      fetch: deps.fetch,
    });

    // 日次上限（家族合計。集計期間は太平洋時間の 1 日）
    let n;
    try {
      const r = await rest('scan_logs', {
        params: { select: 'id', created_at: `gte.${win.start.toISOString()}`, limit: 1 },
        prefer: 'count=exact',
      });
      if (r.status === 401) throw new HttpError(401, 'UNAUTHENTICATED');
      n = r.ok ? parseContentRangeTotal(r.headers.get('content-range')) : null;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      n = null;
    }
    if (n === null) throw new HttpError(502, 'UPSTREAM_ERROR', SCAN_MESSAGES.UPSTREAM_ERROR);
    if (n >= limit) {
      return errorResponse(429, 'DAILY_LIMIT', SCAN_MESSAGES.DAILY_LIMIT, { usage: usageOf(n, limit, win.resetsAt) });
    }

    // Gemini
    const today = todayJst(now);
    const g = await callGemini({
      apiKey,
      model,
      thinking: optionalEnv(deps.env, 'GEMINI_THINKING', 'low'),
      timeoutMs: timeoutMs(deps.env),
      mode, mimeType, data, today,
      fetch: deps.fetch,
      now: () => deps.now().getTime(),
      sleep: deps.sleep,
      log,
    });
    let outcome;
    if (g.ok) {
      const p = parseScanResult(g.text, { mode, today });
      outcome = p.ok ? { ok: true, result: p.result } : { ok: false, status: p.code === 'IMAGE_UNREADABLE' ? 422 : 502, code: p.code };
    } else {
      outcome = g;
    }

    // Gemini を呼んだ場合のみ、成否を問わず記録する（レビュー L-10）。記録に失敗しても応答は返す
    try {
      const r = await rest('scan_logs', {
        method: 'POST',
        body: { mode, ok: outcome.ok, error_code: outcome.ok ? null : outcome.code },
        prefer: 'return=minimal',
      });
      if (!r.ok) log.error?.(`scan: scan_logs HTTP_${r.status}`);
    } catch {
      log.error?.('scan: scan_logs NETWORK');
    }

    const usage = usageOf(n + 1, limit, win.resetsAt);
    const ms = deps.now().getTime() - started;
    if (!outcome.ok) {
      log.log?.(`scan: ${outcome.code} ${ms}ms attempts=${g.attempts ?? 0}`);
      const headers = outcome.retryAfter ? { 'Retry-After': String(outcome.retryAfter) } : {};
      return errorResponse(outcome.status, outcome.code, SCAN_MESSAGES[outcome.code], { usage }, headers);
    }
    log.log?.(`scan: ok ${ms}ms items=${outcome.result.items.length} attempts=${g.attempts}`);
    return json(200, { ok: true, result: outcome.result, usage, model });
  }, { log });
}
