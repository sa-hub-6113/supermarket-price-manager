// デモ版のデータアクセス層: api/repo.js と同じ関数をブラウザ内（localStorage、使えなければメモリ）で実装する。
// Supabase の SQL（0001_init.sql の制約・save_prices・merge_products）と同じ結果になるようにしている。
import { restErrorMessage } from '../lib/rest-errors.js';
import { round3 } from '../lib/units.js';
import { isUuid } from '../lib/validate.js';

export const DB_KEY = 'db';
/** 2: P3 でサンプルのセールを追加（古い保存データは作り直す） */
export const DB_VERSION = 2;

const PRODUCT_WRITABLE = ['name', 'name_key', 'quantity', 'unit', 'is_per_100g', 'brand', 'category', 'note'];
const PRICE_WRITABLE = ['kind', 'price_incl_tax', 'price_excl_tax', 'tax_rate', 'sale_start', 'sale_end', 'observed_on', 'note'];
const BASE_UNITS = ['g', 'ml', '個', '枚', '本', '袋', 'パック'];

/** PostgREST の RestError と同じ形（userMessage を持つ） */
export class DemoRepoError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'RestError';
    this.code = code;
    this.status = status;
    this.userMessage = restErrorMessage({ status, code, message });
  }
}

const fail = (code, message, status) => {
  throw new DemoRepoError(code, message, status);
};

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/** PostgreSQL の昇順（NULL は最後）に近い比較 */
function cmp(a, b) {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an || bn) return an === bn ? 0 : an ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
const orderBy = (rows, cols) => [...rows].sort((r, s) => {
  for (const c of cols) {
    const d = cmp(r[c], s[c]);
    if (d) return d;
  }
  return 0;
});

function randomUuid() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function jstToday(d) {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function isIsoDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/**
 * @param {{storage:{get:Function,set:Function,remove:Function}, seed:(o:{now:Date, uuid:Function})=>object,
 *          now?:()=>Date, uuid?:()=>string}} deps
 */
export function createLocalRepo(deps) {
  const now = deps.now ?? (() => new Date());
  const uuid = deps.uuid ?? randomUuid;
  let db = null;

  function load() {
    if (db) return db;
    const saved = deps.storage.get(DB_KEY);
    if (saved && saved.version === DB_VERSION && saved.me) {
      db = saved;
    } else {
      db = deps.seed({ now: now(), uuid });
      save();
    }
    return db;
  }
  function save() {
    deps.storage.set(DB_KEY, db);
  }
  const me = () => load().me;
  const ts = () => now().toISOString();
  function audit(row, isInsert) {
    const t = ts();
    if (isInsert) {
      row.created_at = t;
      row.created_by = me();
    }
    row.updated_at = t;
    row.updated_by = me();
    return row;
  }

  // ---------- 制約（0001_init.sql） ----------
  function checkStore(s, selfId) {
    const name = String(s.name ?? '').trim();
    if (name.length < 1 || Array.from(name).length > 40) fail('23514', 'stores name check');
    if (s.note && Array.from(String(s.note)).length > 200) fail('23514', 'stores note check');
    if (load().stores.some((x) => x.id !== selfId && x.name === s.name)) fail('23505', 'duplicate key value violates unique constraint "stores_family_name_uq"', 409);
  }

  function identity(p) {
    return JSON.stringify([p.name_key, p.quantity === null || p.quantity === undefined ? 0 : Number(p.quantity), p.unit ?? '', Boolean(p.is_per_100g)]);
  }

  function checkProduct(p, selfId) {
    const name = String(p.name ?? '').trim();
    if (name.length < 1 || Array.from(name).length > 80) fail('23514', 'products name check');
    if (!p.name_key || Array.from(String(p.name_key)).length > 80) fail('23514', 'products name_key check');
    const hasQ = p.quantity !== null && p.quantity !== undefined;
    const hasU = p.unit !== null && p.unit !== undefined;
    if (hasQ !== hasU) fail('23514', 'products_qty_unit_ck');
    if (p.is_per_100g && hasQ) fail('23514', 'products_per100_ck');
    if (hasQ && (!(Number(p.quantity) > 0) || Number(p.quantity) > 100000)) fail('23514', 'products quantity check');
    if (hasU && !BASE_UNITS.includes(p.unit)) fail('23514', 'products unit check');
    if (p.brand && Array.from(String(p.brand)).length > 40) fail('23514', 'products brand check');
    if (p.category && Array.from(String(p.category)).length > 20) fail('23514', 'products category check');
    const key = identity(p);
    if (load().products.some((x) => x.id !== selfId && identity(x) === key)) {
      fail('23505', 'duplicate key value violates unique constraint "products_identity_uq"', 409);
    }
  }

  function checkPrice(r, selfId) {
    if (r.kind !== 'regular' && r.kind !== 'sale') fail('23514', 'prices kind check');
    if (!Number.isInteger(r.price_incl_tax) || r.price_incl_tax < 1 || r.price_incl_tax > 999999) fail('22P02', 'invalid input syntax for type integer');
    if (r.price_excl_tax !== null && r.price_excl_tax !== undefined && (!Number.isInteger(r.price_excl_tax) || r.price_excl_tax < 1 || r.price_excl_tax > 999999)) fail('23514', 'prices excl check');
    if (r.tax_rate !== null && r.tax_rate !== undefined && r.tax_rate !== 8 && r.tax_rate !== 10) fail('23514', 'prices tax_rate check');
    if (r.kind === 'regular' && (r.sale_start || r.sale_end)) fail('23514', 'prices_kind_period_ck');
    if (r.kind === 'sale') {
      if (!isIsoDateStr(r.sale_start) || !isIsoDateStr(r.sale_end)) fail('23514', 'prices_kind_period_ck');
      const d = daysBetween(r.sale_start, r.sale_end);
      if (d < 0 || d > 62) fail('23514', 'prices_kind_period_ck');
    }
    if (r.note && Array.from(String(r.note)).length > 200) fail('23514', 'prices note check');
    const others = load().prices.filter((x) => x.id !== selfId && x.product_id === r.product_id && x.store_id === r.store_id && x.kind === r.kind);
    if (r.kind === 'regular' && others.length) fail('23505', 'duplicate key value violates unique constraint "prices_regular_uq"', 409);
    if (r.kind === 'sale' && others.some((x) => x.sale_start === r.sale_start && x.sale_end === r.sale_end && x.price_incl_tax === r.price_incl_tax)) {
      fail('23505', 'duplicate key value violates unique constraint "prices_sale_uq"', 409);
    }
  }

  const productExists = (id) => load().products.some((p) => p.id === id);
  const storeExists = (id) => load().stores.some((s) => s.id === id);

  function insertAlias(productId, aliasKey) {
    if (!aliasKey) return;
    if (load().aliases.some((a) => a.product_id === productId && a.alias_key === aliasKey)) return;
    load().aliases.push({ id: uuid(), product_id: productId, alias_key: aliasKey, created_at: ts(), created_by: me() });
  }

  const repo = {
    // --- デモ専用 ---
    /** デモデータを初期状態に戻す */
    reset() {
      db = deps.seed({ now: now(), uuid });
      save();
    },
    /** 現在のデータ（テスト・デバッグ用のコピー） */
    dump() {
      return clone(load());
    },

    // --- 所属 ---
    async getMembership(userId) {
      const m = load().members.find((x) => x.user_id === userId);
      return m ? clone({ user_id: m.user_id, family_id: load().family.id, email: m.email, role: m.role, display_name: m.display_name }) : null;
    },
    async joinFamily() {
      return repo.getMembership(me());
    },
    async updateDisplayName(displayName) {
      const n = String(displayName ?? '').trim();
      if (n.length < 1 || Array.from(n).length > 30) fail('22023', 'display_name must be 1..30 chars');
      const m = load().members.find((x) => x.user_id === me());
      if (m) m.display_name = n;
      save();
    },
    async listMembers() {
      return clone(orderBy(load().members, ['created_at', 'user_id']));
    },
    async listAllowedEmails() {
      return clone(orderBy(load().allowed, ['created_at', 'email']).map((a) => ({ email: a.email, role: a.role, created_at: a.created_at })));
    },
    async addAllowedEmail(email) {
      const mine = load().members.find((x) => x.user_id === me());
      if (mine?.role !== 'owner') fail('42501', 'permission denied', 403);
      const e = String(email ?? '').trim().toLowerCase();
      if (load().allowed.some((a) => a.email === e)) fail('23505', 'duplicate key value violates unique constraint "allowed_emails_pkey"', 409);
      load().allowed.push({ email: e, role: 'member', created_at: ts(), invited_by: me() });
      save();
    },
    async deleteAllowedEmail(email) {
      const mine = load().members.find((x) => x.user_id === me());
      if (mine?.role !== 'owner') return; // RLS で 0 件
      const d = load();
      const row = d.allowed.find((a) => a.email === email && a.role === 'member');
      if (!row) return;
      d.allowed = d.allowed.filter((a) => a !== row);
      d.members = d.members.filter((m) => m.email !== email); // tg_allowed_emails_after_delete
      save();
    },

    // --- 店舗 ---
    async listStores() {
      return clone(orderBy(load().stores, ['sort_order', 'name', 'id']));
    },
    async createStore(v) {
      const row = audit({ id: uuid(), note: null, sort_order: 0, ...pick(v, ['name', 'note', 'sort_order']) }, true);
      checkStore(row, null);
      load().stores.push(row);
      save();
      return clone(row);
    },
    async updateStore(id, v) {
      const s = load().stores.find((x) => x.id === id);
      if (!s) return;
      const next = { ...s, ...pick(v, ['name', 'note', 'sort_order']) };
      checkStore(next, id);
      Object.assign(s, audit(next, false));
      save();
    },
    async deleteStore(id) {
      const d = load();
      d.stores = d.stores.filter((s) => s.id !== id);
      d.prices = d.prices.filter((p) => p.store_id !== id);
      save();
    },

    // --- 商品 ---
    async listProducts() {
      return clone(orderBy(load().products, ['name_key', 'quantity', 'id']).map((p) => pick(p,
        ['id', 'name', 'name_key', 'quantity', 'unit', 'is_per_100g', 'brand', 'category', 'note', 'updated_at', 'updated_by'])));
    },
    async listAliases() {
      return clone(orderBy(load().aliases, ['id']).map((a) => pick(a, ['id', 'product_id', 'alias_key'])));
    },
    async updateProduct(id, v) {
      const p = load().products.find((x) => x.id === id);
      if (!p) return;
      const next = { ...p, ...pick(v, PRODUCT_WRITABLE) };
      if (next.quantity !== null && next.quantity !== undefined) next.quantity = round3(Number(next.quantity));
      checkProduct(next, id);
      Object.assign(p, audit(next, false));
      save();
    },
    async deleteProduct(id) {
      const d = load();
      d.products = d.products.filter((p) => p.id !== id);
      d.prices = d.prices.filter((p) => p.product_id !== id);
      d.aliases = d.aliases.filter((a) => a.product_id !== id);
      save();
    },
    async deleteAlias(id) {
      const d = load();
      d.aliases = d.aliases.filter((a) => a.id !== id);
      save();
    },
    /** merge_products と同じ: 衝突する通常価格は updated_at が新しい方、同一セールは source 側を削除 */
    async mergeProducts(sourceId, targetId) {
      if (sourceId === targetId) fail('22023', 'source and target are the same');
      const d = load();
      const src = d.products.find((p) => p.id === sourceId);
      const tgt = d.products.find((p) => p.id === targetId);
      if (!src || !tgt) fail('P0002', 'product not found', 404);
      const drop = new Set();
      for (const s of d.prices.filter((p) => p.product_id === sourceId)) {
        for (const t of d.prices.filter((p) => p.product_id === targetId && p.store_id === s.store_id && p.kind === s.kind)) {
          if (s.kind === 'regular') {
            if (String(s.updated_at) <= String(t.updated_at)) drop.add(s.id);
            else drop.add(t.id);
          } else if (s.sale_start === t.sale_start && s.sale_end === t.sale_end && s.price_incl_tax === t.price_incl_tax) {
            drop.add(s.id);
          }
        }
      }
      d.prices = d.prices.filter((p) => !drop.has(p.id));
      for (const p of d.prices) if (p.product_id === sourceId) p.product_id = targetId;
      const tKeys = new Set(d.aliases.filter((a) => a.product_id === targetId).map((a) => a.alias_key));
      d.aliases = d.aliases.filter((a) => !(a.product_id === sourceId && tKeys.has(a.alias_key)));
      for (const a of d.aliases) if (a.product_id === sourceId) a.product_id = targetId;
      if (src.name_key !== tgt.name_key) insertAlias(targetId, src.name_key);
      d.products = d.products.filter((p) => p.id !== sourceId);
      save();
    },

    // --- 価格 ---
    async listPrices(today) {
      return clone(orderBy(load().prices.filter((p) => p.kind === 'regular' || String(p.sale_end) >= today), ['id']));
    },
    async listPricesForProducts(productIds) {
      const set = new Set(productIds);
      return clone(orderBy(load().prices.filter((p) => set.has(p.product_id)), ['id']));
    },
    async getPrice(id) {
      return clone(load().prices.find((p) => p.id === id) ?? null);
    },
    async countPricesForProduct(productId) {
      return load().prices.filter((p) => p.product_id === productId).length;
    },
    /** rpc/save_prices と同じ（全件成功か全件失敗） */
    async savePrices(p) {
      const before = JSON.stringify(load());
      try {
        return savePricesTx(p);
      } catch (e) {
        db = JSON.parse(before);
        throw e;
      }
    },
    async updatePrice(id, v) {
      const r = load().prices.find((x) => x.id === id);
      if (!r) return;
      const next = { ...r, ...pick(v, PRICE_WRITABLE) };
      checkPrice(next, id);
      Object.assign(r, audit(next, false));
      save();
    },
    async deletePrice(id) {
      const d = load();
      d.prices = d.prices.filter((x) => x.id !== id);
      save();
    },

    // --- セール・稼働状況（P3） ---
    /** rpc/mark_sales_seen と同じ（seenAt まで既読。未来は今に切り詰め、時刻は戻さない） */
    async markSalesSeen(seenAt) {
      const m = load().members.find((x) => x.user_id === me());
      if (m) {
        const t = now().getTime();
        const want = Number.isFinite(Date.parse(seenAt ?? '')) ? Math.min(t, Date.parse(seenAt)) : t;
        const cur = Date.parse(m.last_seen_sales_at ?? '');
        if (!Number.isFinite(cur) || want > cur) m.last_seen_sales_at = new Date(want).toISOString();
      }
      save();
    },
    /** 稼働状況（デモ用の値: 直近の 07:00 JST に成功した扱い） */
    async getHeartbeat() {
      const t = now().getTime();
      const DAY = 86400000;
      // 07:00 JST = 22:00 UTC
      let run = Math.floor((t - 22 * 3600000) / DAY) * DAY + 22 * 3600000;
      if (run > t) run -= DAY;
      return {
        last_run_at: new Date(run).toISOString(),
        last_result: {
          ok: true, features: ['heartbeat', 'sale_notify', 'scan_cleanup'], skipped: [],
          claimed: 3, families: 1, sent: 2, gone: 0, failed: 0, scanLogsDeleted: 0, ms: 870, error: null,
        },
      };
    },
  };

  function savePricesTx(p) {
    const source = p?.source ?? 'manual';
    if (!['manual', 'tag', 'flyer'].includes(source)) fail('22023', 'invalid source');
    if (!Array.isArray(p?.items) || p.items.length < 1 || p.items.length > 200) fail('22023', 'items must be an array of 1..200');
    if (!isUuid(p.store_id) || !storeExists(p.store_id)) fail('P0002', 'store not found', 404);
    const today = jstToday(now());
    let saved = 0;
    let created = 0;
    let skipped = 0;
    const d = load();
    for (const it of p.items) {
      let productId = it.product_id || null;
      if (productId) {
        if (!productExists(productId)) fail('23503', 'insert or update on table "prices" violates foreign key constraint', 409);
      } else {
        const np = it.new_product;
        if (!np || typeof np !== 'object') fail('22023', 'new_product required when product_id is null');
        const per100 = np.is_per_100g === true;
        const q = per100 || np.quantity === null || np.quantity === undefined ? null : round3(Number(np.quantity));
        const u = per100 ? null : (np.unit || null);
        const found = d.products.find((x) => x.name_key === np.name_key && (x.quantity ?? null) === q && (x.unit ?? null) === u && Boolean(x.is_per_100g) === per100);
        if (found) productId = found.id;
        else {
          const row = audit({
            id: uuid(), name: String(np.name ?? '').trim(), name_key: np.name_key, quantity: q, unit: u, is_per_100g: per100,
            brand: String(np.brand ?? '').trim() || null, category: String(np.category ?? '').trim() || null, note: null,
          }, true);
          checkProduct(row, null);
          d.products.push(row);
          productId = row.id;
          created++;
        }
      }
      insertAlias(productId, it.alias_key || null);
      const base = {
        product_id: productId,
        store_id: p.store_id,
        kind: it.kind,
        price_incl_tax: it.price_incl_tax,
        price_excl_tax: it.price_excl_tax ?? null,
        tax_rate: it.tax_rate ?? null,
        source,
        observed_on: it.observed_on || today,
        note: String(it.note ?? '').trim() || null,
        push_notified_at: null,
      };
      if (it.kind === 'regular') {
        const ex = d.prices.find((x) => x.product_id === productId && x.store_id === p.store_id && x.kind === 'regular');
        const row = { ...base, sale_start: null, sale_end: null };
        if (ex) {
          checkPrice({ ...ex, ...row }, ex.id);
          Object.assign(ex, audit({ ...ex, ...row }, false));
        } else {
          const ins = audit({ id: uuid(), ...row }, true);
          checkPrice(ins, null);
          d.prices.push(ins);
        }
        saved++;
      } else if (it.kind === 'sale') {
        const row = { ...base, sale_start: it.sale_start, sale_end: it.sale_end };
        const dup = d.prices.some((x) => x.product_id === productId && x.store_id === p.store_id && x.kind === 'sale'
          && x.sale_start === row.sale_start && x.sale_end === row.sale_end && x.price_incl_tax === row.price_incl_tax);
        if (dup) skipped++;
        else {
          const ins = audit({ id: uuid(), ...row }, true);
          checkPrice(ins, null);
          d.prices.push(ins);
          saved++;
        }
      } else {
        fail('22023', 'invalid kind');
      }
    }
    save();
    return { saved, products_created: created, skipped_duplicates: skipped };
  }

  return repo;
}
