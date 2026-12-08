// 公開して問題ない設定値のみ（秘密値を書かないこと）。
// セットアップ時に SUPABASE_URL と SUPABASE_ANON_KEY（publishable キー）を書き換える。
export const CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-PUBLISHABLE-KEY',
  VAPID_PUBLIC_KEY: '', // P3 で設定
  APP_VERSION: '1.0.0-p1',
  // P1: [] / P2: ['scan'] / P3: ['scan', 'flyer', 'sales']
  FEATURES: [],
};
