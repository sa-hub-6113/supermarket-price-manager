// 本番のエントリ: Supabase（Auth・PostgREST）と /api/scan のアダプタでアプリを起動する
import { CONFIG } from './config.js';
import { createAuthClient } from './api/auth.js';
import { createRestClient } from './api/rest.js';
import { createRepo } from './api/repo.js';
import { createServerScanner } from './api/functions.js';
import { blobToBase64 } from './image.js';
import { registerServiceWorker } from './push.js';
import { startApp } from './app.js';

const auth = createAuthClient({ config: CONFIG });
const rest = createRestClient({
  baseUrl: CONFIG.SUPABASE_URL,
  apiKey: CONFIG.SUPABASE_ANON_KEY,
  getAccessToken: (o) => auth.getAccessToken(o),
});

startApp({
  config: CONFIG,
  auth,
  repo: createRepo(rest),
  scanner: createServerScanner({ getAccessToken: (o) => auth.getAccessToken(o), toBase64: blobToBase64 }),
  onMember: registerServiceWorker,
});
