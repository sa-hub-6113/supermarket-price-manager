// デモ版のエントリ（demo.html）: ログインなし・サーバーなしで UI を試す。
// 本番と同じ app.js を、ブラウザ内保存の repo・常にログイン済みの auth・Claude の sample で読む scanner で起動する。
// Service Worker は登録しない（Web Push は使えないので push は渡さない＝設定画面に「デモ版では通知は試せません」）。外部への通信はしない。
import { startApp } from '../app.js';
import { createStore } from '../storage.js';
import { createLocalRepo } from './local-repo.js';
import { createFakeAuth } from './fake-auth.js';
import { createSampleScanner } from './sample-scanner.js';
import { createSeed, DEMO_USER, DEMO_FAMILY_NAME } from './sample-data.js';

export const DEMO_PREFIX = 'spm-demo:';

const DEMO_CONFIG = {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  VAPID_PUBLIC_KEY: '',
  APP_VERSION: '1.2.0-p3（デモ版）',
  FEATURES: ['scan', 'flyer', 'sales'],
};

const storage = createStore('local', { prefix: DEMO_PREFIX });
const repo = createLocalRepo({ storage, seed: createSeed });

startApp({
  config: DEMO_CONFIG,
  auth: createFakeAuth({ user: DEMO_USER }),
  repo,
  scanner: createSampleScanner(),
  push: null,
  storagePrefix: DEMO_PREFIX,
  demo: {
    persistent: storage.persistent,
    familyName: DEMO_FAMILY_NAME,
    reset() {
      repo.reset();
    },
  },
});
