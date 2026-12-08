// 環境変数の取得と検証
import { HttpError } from './http.mjs';

/** P3 完成時の既定（P1 は Netlify の環境変数で FEATURES=heartbeat を設定する） */
export const DEFAULT_FEATURES = 'heartbeat,scan_cleanup,sale_notify';

function val(env, name) {
  const v = env?.[name];
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * 必須の環境変数を取得する。不足時は 500 SERVER_MISCONFIG（不足した変数名はログにのみ出す）
 */
export function requireEnv(env, names, { log = console } = {}) {
  const out = {};
  const missing = [];
  for (const n of names) {
    const v = val(env, n);
    if (!v) missing.push(n);
    out[n] = v;
  }
  if (missing.length) {
    log.error?.(`SERVER_MISCONFIG: missing ${missing.join(',')}`);
    throw new HttpError(500, 'SERVER_MISCONFIG');
  }
  return out;
}

/** 任意の環境変数（未設定なら既定値） */
export function optionalEnv(env, name, def) {
  const v = val(env, name);
  return v || def;
}

/** 'heartbeat, scan_cleanup' → Set */
export function parseFeatures(raw, def = DEFAULT_FEATURES) {
  const s = typeof raw === 'string' && raw.trim() ? raw : def;
  return new Set(s.split(',').map((x) => x.trim()).filter(Boolean));
}

/** SUPABASE_URL の末尾スラッシュ除去と形式確認 */
export function normalizeSupabaseUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+$/.test(u) ? u : '';
}
