// PostgREST の URL 組み立て（必ず URLSearchParams でエンコードする。レビュー M-4）

/**
 * @param {string} base 例 'https://xxxx.supabase.co'
 * @param {string} table 例 'prices' / 'rpc/save_prices'
 * @param {Record<string, string|number|boolean|Array<string|number>|null|undefined>} params
 *   値が配列なら同じキーを複数付ける（例: 同じ列への gte と lte）。null/undefined は無視。
 */
export function buildRestUrl(base, table, params = {}) {
  const b = String(base).replace(/\/+$/, '');
  const path = String(table).split('/').map(encodeURIComponent).join('/');
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      for (const x of v) if (x !== null && x !== undefined) sp.append(k, String(x));
    } else {
      sp.append(k, String(v));
    }
  }
  const qs = sp.toString();
  return `${b}/rest/v1/${path}${qs ? `?${qs}` : ''}`;
}

/**
 * order の末尾に一意列を補う（ページング時の欠落・重複防止。レビュー M-6）
 * 'name_key,quantity' → 'name_key,quantity,id'。既に含まれていれば変えない。
 */
export function withIdOrder(order, idCol = 'id') {
  const s = String(order ?? '').trim();
  if (!s) return idCol;
  const cols = s.split(',').map((c) => c.trim().split('.')[0]);
  if (cols.includes(idCol)) return s;
  return `${s},${idCol}`;
}

/** in.(...) フィルタの値を作る（値にカンマ・括弧が入る場合は二重引用符で囲む） */
export function inList(values) {
  const items = values.map((v) => {
    const s = String(v);
    return /[,()"\\\s]/.test(s) ? `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : s;
  });
  return `in.(${items.join(',')})`;
}
