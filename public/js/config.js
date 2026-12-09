// 公開して問題ない設定値のみ（秘密値を書かないこと）。
// セットアップ時に SUPABASE_URL と SUPABASE_ANON_KEY（publishable キー）、VAPID_PUBLIC_KEY（公開鍵）を書き換える。
export const CONFIG = {
  SUPABASE_URL: 'https://nrrqxlmxlybeqcvzqfoz.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_TWqXGpIP0NmSGXLrzFOGDg_KoetSnSn',
  // node scripts/gen-vapid.mjs の VAPID_PUBLIC_KEY（公開鍵。秘密鍵は Netlify の環境変数だけに置く）。空の間は通知を有効にできない
  VAPID_PUBLIC_KEY: '',
  APP_VERSION: '1.2.0-p3',
  // P1: [] / P2: ['scan'] / P3: ['scan', 'flyer', 'sales']
  FEATURES: ['scan', 'flyer', 'sales'],
};
