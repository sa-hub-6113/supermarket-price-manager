// POST /api/push-test（自分の端末へのテスト通知。P3）
import { createPushTestHandler } from '../lib/push-test-handler.mjs';

const handler = createPushTestHandler({ env: process.env, fetch: globalThis.fetch, now: () => new Date() });

export default (req) => handler(req);

// method は指定しない（指定すると POST 以外が 404 になり 405 を返せない。レビュー L-9）
export const config = { path: '/api/push-test' };
