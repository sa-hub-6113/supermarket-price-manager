// デモ版の読み取りアダプタ: Claude の artifact で使える sample 機能（window.claude）で画像を読む。
// 本番（Gemini）と同じプロンプト・同じ JSON スキーマを指示し、同じ parseScanResult で検証する。
// 使えない環境では「デモでは読み取り不可」とし、サンプルの読み取り結果で確認画面を試せるようにする。
import { SYSTEM_PROMPT, buildUserPrompt, schemaInstruction } from '../lib/scan-prompt.js';
import { parseScanResult } from '../lib/scan-parse.js';
import { ScanError, SCAN_MESSAGES } from '../lib/scan-errors.js';

/** sample 機能の失敗コード → ScanError のコード */
export function sampleErrorCode(e) {
  const c = e?.code;
  if (c === 'not_granted') return 'SAMPLE_NOT_GRANTED';
  if (c === 'rate_limited') return 'SAMPLE_RATE_LIMITED';
  return 'SAMPLE_FAILED';
}

/** デモ用の読み取りプロンプト（本番のシステム指示＋ユーザー指示＋スキーマの説明） */
export function buildSamplePrompt(mode, today) {
  return `${SYSTEM_PROMPT}\n\n${buildUserPrompt(mode, today)}\n\n${schemaInstruction()}`;
}

/** sample が使えないときに確認画面を試すための読み取り結果（Gemini が返す形の JSON） */
export function sampleRawResult(today) {
  return {
    image_kind: 'price_tag',
    store_name: 'Aスーパー 駅前店',
    period_start: null,
    period_end: null,
    items: [
      { name: '明治おいしい牛乳', brand: '明治', price_incl_tax: 246, price_excl_tax: 228, tax_rate: 8, quantity: 1, unit: 'L', is_per_100g: false, pack_weight_g: null, pack_price_incl_tax: null, is_sale: false, sale_start: null, sale_end: null, conditions: null, confidence: 0.95 },
      { name: '新鮮たまご', brand: null, price_incl_tax: 198, price_excl_tax: null, tax_rate: null, quantity: 10, unit: '個入', is_per_100g: false, pack_weight_g: null, pack_price_incl_tax: null, is_sale: true, sale_start: today, sale_end: today, conditions: 'お一人様1パック限り', confidence: 0.9 },
      { name: '国産若鶏むね肉', brand: null, price_incl_tax: null, price_excl_tax: null, tax_rate: null, quantity: null, unit: null, is_per_100g: false, pack_weight_g: 312, pack_price_incl_tax: 468, is_sale: false, sale_start: null, sale_end: null, conditions: null, confidence: 0.85 },
      { name: '豚バラ薄切り', brand: null, price_incl_tax: null, price_excl_tax: 198, tax_rate: null, quantity: null, unit: null, is_per_100g: true, pack_weight_g: null, pack_price_incl_tax: null, is_sale: false, sale_start: null, sale_end: null, conditions: null, confidence: 0.8 },
      { name: '明治おいしい牛乳', brand: '明治', price_incl_tax: 158, price_excl_tax: null, tax_rate: null, quantity: 450, unit: 'ml', is_per_100g: false, pack_weight_g: null, pack_price_incl_tax: null, is_sale: false, sale_start: null, sale_end: null, conditions: null, confidence: 0.5 },
      { name: 'よりどり野菜', brand: null, price_incl_tax: null, price_excl_tax: null, tax_rate: null, quantity: null, unit: null, is_per_100g: false, pack_weight_g: null, pack_price_incl_tax: null, is_sale: true, sale_start: null, sale_end: null, conditions: 'よりどり3点300円', confidence: 0.7 },
    ],
  };
}

/**
 * @param {{getClaude?:()=>any}} [deps] getClaude はテスト用（既定は window.claude）
 */
export function createSampleScanner(deps = {}) {
  const getClaude = deps.getClaude ?? (() => globalThis.window?.claude ?? null);
  let cached = null; // Promise<{available, sample?, code?, message?}>
  let denied = null;

  async function resolve() {
    if (denied) return denied;
    const claude = getClaude();
    let sample = null;
    try {
      sample = claude ? await claude.use('sample') : null;
    } catch (e) {
      const code = sampleErrorCode(e);
      return { available: false, code: code === 'SAMPLE_FAILED' ? 'SAMPLE_UNAVAILABLE' : code };
    }
    if (!sample) return { available: false, code: 'SAMPLE_UNAVAILABLE' };
    let limits;
    try {
      limits = await sample.limits();
    } catch (e) {
      // 理由のわからない失敗は「画像不可」ではなく「使えない」とする（レビュー P2 L-6）
      return { available: false, code: e?.code === 'not_granted' ? 'SAMPLE_NOT_GRANTED' : 'SAMPLE_UNAVAILABLE' };
    }
    if (!limits?.images) return { available: false, code: 'SAMPLE_NO_IMAGES' };
    return { available: true, sample };
  }

  function state() {
    if (!cached) cached = resolve().catch(() => ({ available: false, code: 'SAMPLE_UNAVAILABLE' }));
    return cached;
  }

  return {
    kind: 'sample',
    /** artifact ではカメラを直接起動できないので「写真を選ぶ」だけにする */
    camera: false,
    async status() {
      const s = await state();
      return s.available ? { available: true } : { available: false, code: s.code, message: SCAN_MESSAGES[s.code] };
    },
    async scan({ mode, image, today }) {
      const s = await state();
      if (!s.available) throw new ScanError(s.code);
      let value;
      try {
        value = await s.sample.json(buildSamplePrompt(mode, today), { images: [image.blob], modelTier: 'quick' });
      } catch (e) {
        const code = sampleErrorCode(e);
        if (code === 'SAMPLE_NOT_GRANTED') {
          denied = { available: false, code };
          cached = Promise.resolve(denied);
        }
        throw new ScanError(code);
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
      const p = parseScanResult(text, { mode, today });
      if (!p.ok) throw new ScanError(p.code);
      return { result: p.result, usage: null, model: 'claude-sample' };
    },
    /** サンプルの読み取り結果（本番と同じ parseScanResult を通す） */
    sampleResult(mode, today) {
      const p = parseScanResult(JSON.stringify(sampleRawResult(today)), { mode, today });
      return p.result;
    },
  };
}
