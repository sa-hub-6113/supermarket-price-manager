// ドメイン単位のデータアクセス。PostgREST のテーブル名・パラメータはここに集約する。
import { inList } from '../lib/rest-url.js';

const PRODUCT_COLUMNS = 'id,name,name_key,quantity,unit,is_per_100g,brand,category,note,updated_at,updated_by';
const PRODUCT_WRITABLE = ['name', 'name_key', 'quantity', 'unit', 'is_per_100g', 'brand', 'category', 'note'];
const PRICE_WRITABLE = ['kind', 'price_incl_tax', 'price_excl_tax', 'tax_rate', 'sale_start', 'sale_end', 'observed_on', 'note'];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** @param {ReturnType<import('./rest.js').createRestClient>} rest */
export function createRepo(rest) {
  return {
    // --- 所属 ---
    async getMembership(userId) {
      const { data } = await rest.request('family_members', {
        params: { select: 'user_id,family_id,email,role,display_name', user_id: `eq.${userId}`, limit: 1 },
      });
      return Array.isArray(data) && data[0] ? data[0] : null;
    },
    joinFamily(displayName) {
      return rest.rpc('join_family', { p_display_name: displayName });
    },
    updateDisplayName(displayName) {
      return rest.rpc('update_my_display_name', { p_display_name: displayName });
    },
    listMembers() {
      return rest.fetchAll('family_members', {
        select: 'user_id,email,display_name,role,last_seen_sales_at,created_at',
        order: 'created_at,user_id',
      }, { idCol: 'user_id' });
    },
    listAllowedEmails() {
      return rest.fetchAll('allowed_emails', { select: 'email,role,created_at', order: 'created_at,email' }, { idCol: 'email' });
    },
    async addAllowedEmail(email) {
      await rest.request('allowed_emails', { method: 'POST', body: { email, role: 'member' }, prefer: 'return=minimal' });
    },
    async deleteAllowedEmail(email) {
      await rest.request('allowed_emails', { method: 'DELETE', params: { email: `eq.${email}` }, prefer: 'return=minimal' });
    },

    // --- 店舗 ---
    listStores() {
      return rest.fetchAll('stores', { select: '*', order: 'sort_order,name,id' });
    },
    async createStore(v) {
      const { data } = await rest.request('stores', {
        method: 'POST', body: pick(v, ['name', 'note', 'sort_order']), prefer: 'return=representation',
      });
      return data[0];
    },
    async updateStore(id, v) {
      await rest.request('stores', {
        method: 'PATCH', params: { id: `eq.${id}` }, body: pick(v, ['name', 'note', 'sort_order']), prefer: 'return=minimal',
      });
    },
    async deleteStore(id) {
      await rest.request('stores', { method: 'DELETE', params: { id: `eq.${id}` }, prefer: 'return=minimal' });
    },

    // --- 商品 ---
    listProducts() {
      return rest.fetchAll('products', { select: PRODUCT_COLUMNS, order: 'name_key,quantity,id' });
    },
    listAliases() {
      return rest.fetchAll('product_aliases', { select: 'id,product_id,alias_key', order: 'id' });
    },
    async updateProduct(id, v) {
      await rest.request('products', {
        method: 'PATCH', params: { id: `eq.${id}` }, body: pick(v, PRODUCT_WRITABLE), prefer: 'return=minimal',
      });
    },
    async deleteProduct(id) {
      await rest.request('products', { method: 'DELETE', params: { id: `eq.${id}` }, prefer: 'return=minimal' });
    },
    async deleteAlias(id) {
      await rest.request('product_aliases', { method: 'DELETE', params: { id: `eq.${id}` }, prefer: 'return=minimal' });
    },
    mergeProducts(sourceId, targetId) {
      return rest.rpc('merge_products', { p_source: sourceId, p_target: targetId });
    },

    // --- 価格 ---
    /** 通常価格すべて＋終了していないセール（today は JST の YYYY-MM-DD） */
    listPrices(today) {
      return rest.fetchAll('prices', { select: '*', or: `(kind.eq.regular,sale_end.gte.${today})`, order: 'id' });
    },
    /** 指定商品の価格（終了済みセールを含む） */
    listPricesForProducts(productIds) {
      return rest.fetchAll('prices', { select: '*', product_id: inList(productIds), order: 'id' });
    },
    async getPrice(id) {
      const { data } = await rest.request('prices', { params: { select: '*', id: `eq.${id}`, limit: 1 } });
      return Array.isArray(data) && data[0] ? data[0] : null;
    },
    /** 商品の価格件数（終了済みセールを含む） */
    async countPricesForProduct(productId) {
      const { total } = await rest.request('prices', {
        params: { select: 'id', product_id: `eq.${productId}`, limit: 1 }, prefer: 'count=exact',
      });
      return total ?? 0;
    },
    savePrices(payload) {
      return rest.rpc('save_prices', { p: payload });
    },
    async updatePrice(id, v) {
      await rest.request('prices', {
        method: 'PATCH', params: { id: `eq.${id}` }, body: pick(v, PRICE_WRITABLE), prefer: 'return=minimal',
      });
    },
    async deletePrice(id) {
      await rest.request('prices', { method: 'DELETE', params: { id: `eq.${id}` }, prefer: 'return=minimal' });
    },

    // --- セール・通知・稼働状況（P3） ---
    /**
     * セール一覧を見たことを記録（未読バッジを消す）。seenAt = 一覧に読み込んだ時点（それ以降の登録は未読のまま。レビュー P3 L-7）
     * @param {string} [seenAt] ISO（Z 形式）。未指定ならサーバーの now()
     */
    markSalesSeen(seenAt) {
      return rest.rpc('mark_sales_seen', seenAt ? { p_seen_at: seenAt } : {});
    },
    /** 毎日のジョブの最終実行記録（0003 未実行・権限なしは呼び出し側で null 扱い） */
    async getHeartbeat() {
      const { data } = await rest.request('system_heartbeat', { params: { select: 'last_run_at,last_result', id: 'eq.1', limit: 1 } });
      return Array.isArray(data) && data[0] ? data[0] : null;
    },
    /** @param {{p_endpoint:string, p_p256dh:string, p_auth:string, p_user_agent:string|null}} args */
    registerPushSubscription(args) {
      return rest.rpc('register_push_subscription', args);
    },
    /** 自分の購読を endpoint で削除（RLS で本人の行のみ。endpoint は URLSearchParams でエンコードされる。レビュー M-4） */
    async deletePushSubscription(endpoint) {
      await rest.request('push_subscriptions', { method: 'DELETE', params: { endpoint: `eq.${endpoint}` }, prefer: 'return=minimal' });
    },
  };
}
