import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampConfidence, DEFAULT_CONFIDENCE, LOW_CONFIDENCE } from '../public/js/lib/scan-parse.js';

test('confidence: 欠落・不正値は既定値で低信頼にしない', () => {
  for (const v of [undefined, null, '', 'abc', NaN]) {
    assert.equal(clampConfidence(v), DEFAULT_CONFIDENCE);
  }
  assert.ok(DEFAULT_CONFIDENCE >= LOW_CONFIDENCE);
});
test('confidence: 語・百分率・数値文字列を受け付ける', () => {
  assert.equal(clampConfidence('high'), 0.9);
  assert.equal(clampConfidence('低'), 0.4);
  assert.equal(clampConfidence(95), 0.95);
  assert.equal(clampConfidence('80%'), 0.8);
  assert.equal(clampConfidence('0.3'), 0.3);
  assert.equal(clampConfidence(0.85), 0.85);
  assert.equal(clampConfidence(250), 1);
  assert.equal(clampConfidence(-1), 0);
});
