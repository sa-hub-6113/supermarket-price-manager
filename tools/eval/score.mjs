// 使い方: tools/eval/out/<画像名>.json に読み取り結果(JSON)を置いて `node tools/eval/score.mjs`
// 読み取り結果をアプリ本体の parseScanResult に通し、正解と突き合わせて採点する
import fs from 'node:fs';
import { parseScanResult } from '../../public/js/lib/scan-parse.js';
import { nameKey, similarity } from '../../public/js/lib/normalize.js';

const TODAY = '2026-12-09';
const cases = [
  ['A_full', 'A', null], ['A_small600', 'A', null], ['A_top', 'A', 8],
  ['B_full', 'B', null], ['B_small600', 'B', null], ['B_top', 'B', 4],
];
const rows = [];
const misses = [];
for (const [img, key, firstN] of cases) {
  const truth = JSON.parse(fs.readFileSync(new URL(`./truth/${key}_truth.json`, import.meta.url), 'utf8'));
  const expected = firstN ? truth.items.slice(0, firstN) : truth.items;
  const text = fs.readFileSync(new URL(`./out/${img}.json`, import.meta.url), 'utf8');
  const r = parseScanResult(text, { mode: 'flyer', today: TODAY });
  if (!r.ok) { rows.push({ img, error: r.code }); continue; }
  const got = r.result.items;
  const used = new Set();
  let found = 0, price = 0, priceN = 0, per100 = 0, per100N = 0, qty = 0, qtyN = 0, cond = 0, condN = 0;
  for (const t of expected) {
    let best = -1, bs = 0;
    got.forEach((g, i) => {
      if (used.has(i)) return;
      const s = similarity(nameKey(t.name), nameKey(g.name));
      if (s > bs) { bs = s; best = i; }
    });
    if (best < 0 || bs < 0.5) { misses.push(`${img}: 見落とし「${t.name}」`); continue; }
    used.add(best); found++;
    const g = got[best];
    if (t.price_incl_tax !== undefined) {
      priceN++;
      if (g.priceInclTax === t.price_incl_tax) price++;
      else misses.push(`${img}: 「${t.name}」税込 正解${t.price_incl_tax} → 読取${g.priceInclTax}`);
    }
    if (t.is_per_100g) { per100N++; if (g.isPer100g) per100++; else misses.push(`${img}: 「${t.name}」100g単価の判定漏れ`); }
    if (t.quantity != null) {
      qtyN++;
      if (Number(g.quantity) === t.quantity && g.unit === t.unit) qty++;
      else misses.push(`${img}: 「${t.name}」内容量 正解${t.quantity}${t.unit} → 読取${g.quantity}${g.unit}`);
    }
    if (t.conditions) { condN++; if (g.conditions && g.conditions.replace(/\s/g, '').includes(t.conditions.slice(0, 4))) cond++; else misses.push(`${img}: 「${t.name}」条件 正解「${t.conditions}」→ 読取「${g.conditions}」`); }
  }
  const extra = got.length - used.size;
  rows.push({
    img, 期待品目: expected.length, 検出: found, 余分: extra,
    税込価格: `${price}/${priceN}`, 量り売り: `${per100}/${per100N}`, 内容量: `${qty}/${qtyN}`, 条件: `${cond}/${condN}`,
    期間: `${r.result.period?.start ?? '-'}〜${r.result.period?.end ?? '-'}` + ((r.result.period?.start === truth.period_start && r.result.period?.end === truth.period_end) ? ' ✓' : ' ✗'),
    店名: (r.result.storeNameHint === truth.store_name ? '✓' : `✗(${r.result.storeNameHint})`),
    自信なし: got.filter((g) => g.flags.includes('low_confidence')).length,
    警告: (r.result.warnings || []).length,
  });
}
console.table(rows);
console.log(misses.join('\n'));
