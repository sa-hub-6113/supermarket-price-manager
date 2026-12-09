// 本番のエントリ: Supabase（Auth・PostgREST）と /api/scan・/api/push-test のアダプタでアプリを起動する
import { CONFIG } from './config.js';
import { createAuthClient } from './api/auth.js';
import { createRestClient } from './api/rest.js';
import { createRepo } from './api/repo.js';
import { createServerScanner, createPushTester } from './api/functions.js';
import { blobToBase64 } from './image.js';
import { registerServiceWorker, createPushClient } from './push.js';
import { startApp } from './app.js';

const auth = createAuthClient({ config: CONFIG });
const rest = createRestClient({
  baseUrl: CONFIG.SUPABASE_URL,
  apiKey: CONFIG.SUPABASE_ANON_KEY,
  getAccessToken: (o) => auth.getAccessToken(o),
});
const repo = createRepo(rest);
const getAccessToken = (o) => auth.getAccessToken(o);
const push = CONFIG.FEATURES.includes('sales')
  ? createPushClient({ config: CONFIG, repo, tester: createPushTester({ getAccessToken }) })
  : null;

startApp({
  config: CONFIG,
  auth,
  repo,
  scanner: createServerScanner({ getAccessToken, toBase64: blobToBase64 }),
  push,
  onMember: async () => {
    await registerServiceWorker();
    push?.resync();
  },
});
