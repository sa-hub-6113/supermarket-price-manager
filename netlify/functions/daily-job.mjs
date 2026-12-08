// Scheduled Function: 毎日 22:00 UTC（= 07:00 JST）
import { createDailyJobHandler } from '../lib/daily-job-handler.mjs';

const handler = createDailyJobHandler({ env: process.env, fetch: globalThis.fetch, now: () => new Date() });

export default () => handler();

export const config = { schedule: '0 22 * * *' };
