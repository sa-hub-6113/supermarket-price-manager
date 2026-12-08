// PostgREST / Postgres エラーの利用者向け文言変換

const INPUT_CODES = new Set(['23514', '22023', '22P02', '23502']);

/**
 * @param {{status?:number, code?:string, message?:string, details?:string, hint?:string}} err
 * @returns {string}
 */
export function restErrorMessage(err) {
  const status = err?.status;
  const code = err?.code ? String(err.code) : '';
  const text = `${err?.message ?? ''} ${err?.details ?? ''}`;
  if (status === 0 || code === 'NETWORK') return '通信できませんでした。電波の良い場所で再試行してください';
  if (code === 'PGRST301' || code === 'PGRST303' || status === 401) return '再ログインしてください';
  if (code === '23505') {
    if (text.includes('products_identity_uq')) return '同じ名前・内容量の商品が既にあります';
    if (text.includes('stores_family_name_uq')) return '同じ名前の店舗が既にあります';
    if (text.includes('allowed_emails_pkey')) return 'このメールアドレスは既に登録されています';
    return '既に登録されています';
  }
  if (INPUT_CODES.has(code)) return '入力内容を確認してください';
  if (code === '23503') return '他の家族のデータか、削除済みのデータです';
  if (code === '42501' || status === 403) return '権限がありません';
  if (code === 'P0002' || code === 'PGRST116' || status === 404) return '対象が見つかりません';
  if (code === 'P0001') return '処理できませんでした';
  if (status === 429) return '混み合っています。しばらく待ってから再試行してください';
  if (typeof status === 'number' && status >= 500) return 'サーバーでエラーが発生しました。しばらくしてから再試行してください';
  return 'エラーが発生しました';
}

/** 'Content-Range: 0-0/12' → 12、'*\/0' → 0、総数不明（'0-9/*'）・不正は null */
export function parseContentRangeTotal(header) {
  if (typeof header !== 'string') return null;
  const m = /^\s*(?:\*|\d+-\d+)\/(\d+|\*)\s*$/.exec(header);
  if (!m || m[1] === '*') return null;
  return Number(m[1]);
}
