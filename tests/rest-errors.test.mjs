import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restErrorMessage, parseContentRangeTotal } from '../public/js/lib/rest-errors.js';

test('restErrorMessage: コード → 文言', () => {
  const m = (code, extra = {}) => restErrorMessage({ status: 400, code, ...extra });
  assert.equal(m('23505'), '既に登録されています');
  assert.equal(m('23505', { message: 'duplicate key value violates unique constraint "products_identity_uq"' }), '同じ名前・内容量の商品が既にあります');
  assert.equal(m('23505', { details: 'Key ... stores_family_name_uq' }), '同じ名前の店舗が既にあります');
  for (const c of ['23514', '22023', '22P02', '23502']) assert.equal(m(c), '入力内容を確認してください', c);
  assert.equal(m('23503'), '他の家族のデータか、削除済みのデータです');
  assert.equal(m('42501'), '権限がありません');
  assert.equal(m('P0002'), '対象が見つかりません');
  assert.equal(m('P0001'), '処理できませんでした');
  assert.equal(m('PGRST301'), '再ログインしてください');
  assert.equal(restErrorMessage({ status: 401 }), '再ログインしてください');
  assert.equal(restErrorMessage({ status: 403 }), '権限がありません');
  assert.equal(restErrorMessage({ status: 0, code: 'NETWORK' }), '通信できませんでした。電波の良い場所で再試行してください');
  assert.equal(restErrorMessage({ status: 503 }), 'サーバーでエラーが発生しました。しばらくしてから再試行してください');
  assert.equal(restErrorMessage({ status: 400, code: 'XXX' }), 'エラーが発生しました');
  assert.equal(restErrorMessage(undefined), 'エラーが発生しました');
});

test('parseContentRangeTotal', () => {
  assert.equal(parseContentRangeTotal('0-0/12'), 12);
  assert.equal(parseContentRangeTotal('*/0'), 0);
  assert.equal(parseContentRangeTotal('0-999/2345'), 2345);
  assert.equal(parseContentRangeTotal('0-9/*'), null);
  assert.equal(parseContentRangeTotal(''), null);
  assert.equal(parseContentRangeTotal(null), null);
  assert.equal(parseContentRangeTotal('bytes 0-1/2x'), null);
});
