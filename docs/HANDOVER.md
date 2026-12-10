# 引き継ぎメモ（2026-12-11 時点）

スーパー価格管理アプリ（家族共有・Android 向け PWA）の開発状況と残課題です。
次に作業する人（または次の Claude との会話）は、まずこのファイルを読んでください。
詳しい仕様は `docs/design.md`（v1.5、16〜17 章が設計との差分）、セットアップ手順は `README.md` にあります。

---

## 1. いまの状態（ひとことで）

- **コードは第 3 段階まで完成済み**。GitHub の `dev` ブランチにあり、自動テストは 321 件すべて合格。
- **本番はまだ動いていない**。Supabase で SQL を実行できておらず（スマホからの貼り付けで失敗）、Netlify も未接続。
- **Gemini での読み取り精度は未検証**。開発環境から Gemini API を呼べなかったため。

## 2. 場所・アカウント

| もの | 場所 | 備考 |
|---|---|---|
| ソースコード | GitHub `sa-hub-6113/supermarket-price-manager` | 作業は `dev`。`main` は初期コミットのみ |
| Supabase | プロジェクト URL `https://nrrqxlmxlybeqcvzqfoz.supabase.co` | publishable キーは `public/js/config.js` に設定済み。**SQL は未実行（テーブルは何もない）** |
| Netlify | 未作成 | |
| Gemini | AI Studio のプロジェクト（無料枠） | 3.5 Flash Lite: 1 分 15 回・1 日 500 回。3.8/3.6/3 Flash: 1 分 5 回・1 日 20 回（2026-12-09 確認） |
| デモ版 | Claude 上のページ「スーパー価格メモ（デモ版）」 | ログイン不要。データは端末内だけ。読み取りは Claude（Gemini ではない） |

秘密の値（Supabase の secret / service_role キー、Gemini API キー、VAPID 秘密鍵、Gmail アプリパスワード）は
**どこにも書かない**。Netlify の環境変数と Supabase の設定画面にだけ入れる。

## 3. 実装済みの機能

| 段階 | 内容 | 状態 |
|---|---|---|
| 第 1 段階 | メールリンクでのログイン、家族の招待（許可メール）、店舗・商品・価格の登録／更新／削除、価格比較、100g などの単位価格比較、量り売り（100g 単価）、PWA、毎日の自動処理（Supabase 停止防止） | 実装・テスト済み |
| 第 2 段階 | 値札・POP の写真読み取り（Gemini 3.5 Flash Lite 既定）→ 確認・修正画面 → 登録。家族合計 1 日 100 回まで | 実装・テスト済み、**Gemini 実呼び出しは未確認** |
| 第 3 段階 | チラシ取込（上下 2 枚に分けて読む、最大 4 枚）、セール一覧と新着バッジ、毎朝 7:00 のプッシュ通知、自動処理の停止監視。チラシは 1 日 20 回まで（100 回の内数） | 実装・テスト済み、**実機・実通知は未確認** |

## 4. 決定事項（ユーザー合意済み）

- 利用者は家族数人、**Android のみ**。iPhone 対応なし。
- 構成: Netlify（画面と関数）＋ Supabase（DB・認証）＋ Gemini API（画像読み取り）。すべて無料枠。
- ログインは各自のメールアドレス（マジックリンク）。送信は Gmail のアプリパスワードを使う SMTP。
- 価格は税込で記録・比較。**サイズ違いは別商品**。精肉など量り売りは 100g 単価で記録。
- チラシ画像は保存しない（読み取った商品・価格・期間だけ保存）。
- セール通知は毎朝 7:00 に家族全員へ 1 通。対象はチラシ掲載品すべて。
- 開発は段階的に（第 1→2→3）。普段は `dev` で作業し、リリースのときだけ `main` に反映（Netlify の本番デプロイは 1 回 15 クレジット、無料枠は月 300）。

## 5. 残課題（優先順）

### A. 本番を動かすためのセットアップ（ユーザー作業・PC 推奨）

1. **Supabase で SQL を 3 本実行**（PC で。スマホの貼り付けは自動インデントで壊れる）
   1. 何も作られていないことを確認: `select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r';` → 0 行
   2. `supabase/migrations/0001_init.sql` → `0002_scan.sql` → `0003_push.sql` の順に実行。
      「RLS を有効にするか」のダイアログは **Run without RLS**（RLS はファイル内で有効化済み。誤検知）
   3. 家族とオーナーの登録: `supabase/seed_family.sql`（`owner@example.com` を自分のメールに書き換えてから実行）
   4. 確認用 SQL: `supabase/checks/rls_check.sql`、`scan_logs_check.sql`、`push_check.sql`
2. **Gmail のアプリパスワードを作成**し、Supabase の SMTP 設定に入れる（`README.md` 2 章）
3. **Supabase の認証設定**: Site URL・Redirect URLs（Netlify のサイト名が決まってから）、メール文面、Before User Created Hook（`README.md` 1 章）
4. **Netlify にサイトを作成**して GitHub の `dev` を接続し、環境変数を設定（`README.md` 4・6・7 章）
   - `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` / `GEMINI_API_KEY` / `GEMINI_MODEL` / `SCAN_DAILY_LIMIT`=100 / `FLYER_DAILY_LIMIT`=20 / `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`。`FEATURES` は設定しない（未設定で全機能）
5. **VAPID 鍵を生成**（`node scripts/gen-vapid.mjs`）。公開鍵を `public/js/config.js` の `VAPID_PUBLIC_KEY` と Netlify の環境変数に、秘密鍵は Netlify の環境変数だけに入れる
6. dev の URL で動作確認 → 問題なければ `dev` を `main` にマージして本番リリース

### B. 未検証のこと（セットアップ後に確認）

1. **Gemini の読み取り精度**（最重要・未着手）
   - 方法 1（すぐできる）: AI Studio で Gemini 3.5 Flash Lite を選び、`tools/eval/PROMPT_flyer.txt` を指示文として貼り、チラシの写真を添付して実行。出た JSON を `tools/eval/out/<名前>.json` に保存し、正解ファイルを作って `node tools/eval/score.mjs` で採点
   - 方法 2: 本番（または dev）で実際に読み取る
   - 実物のチラシ（上下 2 枚に分けて撮影）で試すこと
2. **Gemini のモデル ID**: 既定値 `gemini-3.5-flash-lite` が正しいか。AI Studio の「Get code」で確認し、違えば `GEMINI_MODEL` を設定
3. 品数の多いチラシが時間内（約 50 秒）に読めるか。時間切れが多ければストリーミング方式を検討（設計書 17 章）
4. Android 実機での通知の受信・タップでの画面遷移（`/api/push-test` と設定画面の「テスト送信」で確認）
5. ログインメールの受信、ホーム画面への追加、Supabase の RLS が意図どおり効いているか（確認用 SQL）

### C. 改善候補（任意）

1. 単位「切・玉・箱・食」を受け付けて、個／袋に換算する（いまは内容量が空欄になる）
2. 確認画面の一括登録の RPC 化（設計書 15 章の L-4。いまは品目ごとに登録）
3. 実際に使ってからの UI の手直し

## 6. 精度テストの結果（参考・2026-12-09）

`tools/eval/` に、架空のチラシ画像（2 種類 × 元サイズ／幅 600px／上半分）と正解、採点スクリプトがある。
**読み取りは Claude で行ったもので、Gemini の結果ではない**。

- 商品の検出 68/68、税込価格 68/68、量り売りの判定 13/13、条件 8/8、店名・期間は全画像で正解
- 弱点: 「1 切」「1 玉」「5 箱」「5 食入」の内容量が空欄（5-C-1）
- 架空のチラシは実物より読みやすいので、実際の精度はこれより下がる見込み

## 7. 開発の進め方（次の担当へ）

- 依存パッケージなし（Node 22 の標準機能のみ）。テスト: `npm test`、構文チェック: `npm run check`
- デモ版の作り直し: `node scripts/demo-files.mjs --out <dir>`（`demo.html` を `index.html` として公開。Claude の読み取りを使うには公開ページに `{"sample":{"images":true}}` の宣言が必要）
- 設計の変更は `docs/design.md` に、レビュー結果は `docs/review*.md` に残している
- 無料版の Claude のチャットでは、GitHub への直接 push やコードの実行ができない可能性が高い。
  その場合は、このファイルと関係するファイルの中身をチャットに貼って相談し、変更は GitHub の画面か PC で反映する
