// POST /api/scan（値札・POP の画像読み取り。P2）
import { createScanHandler } from '../lib/scan-handler.mjs';

const handler = createScanHandler({ env: process.env, fetch: globalThis.fetch, now: () => new Date() });

export default (req) => handler(req);

// method は指定しない（指定すると POST 以外が 404 になり 405 を返せない。レビュー L-9）
export const config = { path: '/api/scan' };
