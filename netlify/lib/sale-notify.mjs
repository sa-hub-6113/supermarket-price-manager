// daily-job の sale_notify（設計書 4.6 手順 3〜6・6.2）:
// 当日開催中で未通知のセールを「先に確保」（push_notified_at を条件付き PATCH）してから、家族ごとに 1 通のダイジェストを全購読へ送る。
// 送信の失敗は再送しない（at-most-once。翌日の重複通知より取りこぼしを許容。アプリ内一覧には常に出る）。
import { vapidFromEnv, sendWebPush, mapLimit } from './webpush.mjs';
import { inList } from '../../public/js/lib/rest-url.js';
import { todayJst } from '../../public/js/lib/date.js';
import { buildSaleDigest, discountRate } from '../../public/js/lib/sale.js';

export const IN_CHUNK = 100;
export const PUSH_CONCURRENCY = 6;
/** 通知は当日中に読まれればよい（端末がオフラインでも 12 時間は FCM が保持） */
export const DIGEST_TTL_SEC = 43200;
export const DIGEST_TOPIC = 'sale-digest';

function chunks(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

class StepError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function getAll(rest, table, params, ids, key) {
  const rows = [];
  for (const part of chunks([...new Set(ids)], IN_CHUNK)) {
    const r = await rest(table, { params: { ...params, [key]: inList(part) } });
    if (!r.ok || !Array.isArray(r.data)) throw new StepError(`${table}:HTTP_${r.status}`);
    rows.push(...r.data);
  }
  return rows;
}

/**
 * 家族ごとのダイジェストの材料（純粋関数。テスト用に公開）
 * @returns {Map<string, {items:object[]}>} family_id → items
 */
export function groupDigestItems(claimed, { products, stores, regulars }) {
  const productById = new Map(products.map((p) => [p.id, p]));
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const byFamily = new Map();
  for (const s of claimed) {
    const product = productById.get(s.product_id);
    if (!product) continue; // 確保の直後に商品が削除された
    const regular = regulars.find((r) => r.product_id === s.product_id && r.store_id === s.store_id) || null;
    if (!byFamily.has(s.family_id)) byFamily.set(s.family_id, []);
    byFamily.get(s.family_id).push({
      product,
      storeName: storeById.get(s.store_id)?.name ?? '',
      price: s.price_incl_tax,
      discountRate: discountRate(s, regular),
    });
  }
  return byFamily;
}

/**
 * @param {{rest:Function, env:object, fetch:Function, now:()=>Date, deadline:number, log?:Console}} o
 *   rest: service role の PostgREST クライアント（supabase.mjs の adminRest）
 *   deadline: これを過ぎたら新しい送信を始めない（epoch ms）
 * @returns {Promise<{claimed:number, families:number, sent:number, gone:number, failed:number, rejected:number, unsent:number, error:string|null}>}
 *   rejected: Push サービスが 401/403 を返した数（VAPID の鍵の不一致など）。送信の半数以上なら error=VAPID_REJECTED（レビュー P3 M-1）
 *   unsent: 時間切れで送らなかった数（1 件以上なら error=BUDGET＝部分実施。レビュー P3 M-3）
 */
export async function runSaleNotify({ rest, env, fetch, now, deadline, log = console }) {
  const out = { claimed: 0, families: 0, sent: 0, gone: 0, failed: 0, rejected: 0, unsent: 0, error: null };
  const errs = [];
  // VAPID の不備は確保より前に検出する（確保してから送れないと、その日の通知が失われる）
  let vapid;
  try {
    vapid = await vapidFromEnv(env);
  } catch {
    out.error = 'SERVER_MISCONFIG';
    return out;
  }
  const started = now();
  const today = todayJst(started);

  // 3. 確保: 1 文の条件付き UPDATE なので、同時に 2 回動いても同じ行は片方にしか返らない（6.2）
  let claimed;
  try {
    const r = await rest('prices', {
      method: 'PATCH',
      params: {
        kind: 'eq.sale',
        push_notified_at: 'is.null',
        sale_start: `lte.${today}`,
        sale_end: `gte.${today}`,
        select: 'id,family_id,product_id,store_id,price_incl_tax,sale_start,sale_end,created_at',
      },
      body: { push_notified_at: started.toISOString() },
      prefer: 'return=representation',
    });
    if (!r.ok || !Array.isArray(r.data)) throw new StepError(`claim:HTTP_${r.status}`);
    claimed = r.data;
  } catch (e) {
    out.error = e instanceof StepError ? e.code : `claim:${e?.code === 'BUDGET' ? 'BUDGET' : 'NETWORK'}`;
    return out;
  }
  out.claimed = claimed.length;
  if (!claimed.length) return out;

  // 5. 文面の材料と購読
  let byFamily;
  let subs;
  try {
    const productIds = claimed.map((c) => c.product_id);
    const [products, stores, regulars, subscriptions] = await Promise.all([
      getAll(rest, 'products', { select: 'id,name,quantity,unit,is_per_100g,category' }, productIds, 'id'),
      getAll(rest, 'stores', { select: 'id,name' }, claimed.map((c) => c.store_id), 'id'),
      getAll(rest, 'prices', { select: 'id,product_id,store_id,price_incl_tax', kind: 'eq.regular' }, productIds, 'product_id'),
      getAll(rest, 'push_subscriptions', { select: 'id,family_id,endpoint,p256dh,auth' }, claimed.map((c) => c.family_id), 'family_id'),
    ]);
    byFamily = groupDigestItems(claimed, { products, stores, regulars });
    subs = subscriptions;
  } catch (e) {
    out.error = e instanceof StepError ? e.code : `lookup:${e?.code === 'BUDGET' ? 'BUDGET' : 'NETWORK'}`;
    return out;
  }

  // 6. 家族ごとに 1 通（家族全員・登録者本人を含む全端末へ）
  const jobs = [];
  for (const [familyId, items] of byFamily) {
    const digest = buildSaleDigest(items);
    const targets = subs.filter((s) => s.family_id === familyId);
    if (!digest || !targets.length) continue;
    out.families++;
    for (const sub of targets) jobs.push({ sub, digest });
  }
  const nowSec = now().getTime() / 1000;
  const results = await mapLimit(jobs, PUSH_CONCURRENCY, async ({ sub, digest }) => {
    if (now().getTime() > deadline) return { ok: false, gone: false, unsent: true };
    try {
      return await sendWebPush({
        subscription: sub, payload: digest, vapid, fetchImpl: fetch, nowSec, ttl: DIGEST_TTL_SEC, topic: DIGEST_TOPIC,
      });
    } catch {
      return { ok: false, gone: false, error: 'ENCRYPT' };
    }
  });
  const goneIds = [];
  results.forEach((x, i) => {
    if (x.ok) out.sent++;
    else if (x.gone) goneIds.push(jobs[i].sub.id);
    else if (x.unsent) out.unsent++;
    else if (x.authError) out.rejected++;
    else if (!x.skipped) out.failed++; // FCM 以外（DB の CHECK で本来は存在しない）は送らず数えない
  });
  const attempted = out.sent + out.rejected + out.failed + goneIds.length;
  if (out.rejected > 0 && out.rejected * 2 >= attempted) errs.push('VAPID_REJECTED');
  if (out.unsent > 0) errs.push('BUDGET');

  // 無効になった購読（404/410・壊れた鍵）の削除
  if (goneIds.length) {
    try {
      for (const part of chunks(goneIds, IN_CHUNK)) {
        const r = await rest('push_subscriptions', { method: 'DELETE', params: { id: inList(part) }, prefer: 'return=minimal' });
        if (!r.ok) throw new StepError(`unsubscribe:HTTP_${r.status}`);
      }
      out.gone = goneIds.length;
    } catch (e) {
      errs.push(e instanceof StepError ? e.code : `unsubscribe:${e?.code === 'BUDGET' ? 'BUDGET' : 'NETWORK'}`);
    }
  }
  if (out.failed || out.rejected || out.unsent) log.log?.(`sale_notify: failed=${out.failed} rejected=${out.rejected} unsent=${out.unsent}`);
  out.error = errs.length ? errs.join(',') : null;
  return out;
}
