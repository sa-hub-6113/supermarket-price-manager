// 公開して問題ない設定値のみ（秘密値を書かないこと）。
// セットアップ時に SUPABASE_URL と SUPABASE_ANON_KEY（publishable キー）を書き換える。
export const CONFIG = {
  SUPABASE_URL: 'https://nrrqxlmxlybeqcvzqfoz.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_TWqXGpIP0NmSGXLrzFOGDg_KoetSnSn',
  VAPID_PUBLIC_KEY: '', // P3 で設定
  APP_VERSION: '1.1.0-p2',
  // P1: [] / P2: ['scan'] / P3: ['scan', 'flyer', 'sales']
  FEATURES: ['scan'],
};
