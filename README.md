# スーパー価格メモ（家族共有のスーパー価格管理アプリ）

スーパーごとの商品価格を家族で記録・比較する PWA です。Netlify（静的配信＋Functions）と Supabase（Postgres＋Auth）の無料枠で動きます。ビルド工程も外部 npm 依存もありません。

- 設計書: [docs/design.md](docs/design.md)（v1.5）／ レビュー: [docs/review.md](docs/review.md)、[docs/review-p2.md](docs/review-p2.md)
- 現在のフェーズ: **P3（セール通知）**。P1（ログイン・家族管理、店舗・商品・価格の手入力、比較、PWA、毎日のジョブ）、P2（値札・POP の読み取り）に、チラシ取込（上下半分ずつ 2 回撮ってまとめて登録）、セール一覧・新着バッジ、毎朝 7:00 の Web Push、毎日のジョブの停止監視を追加

## 開発

```sh
node --version          # v22 以上
npm test                # = node --test（外部ネットワーク不要）
npm run check           # public/ netlify/ scripts/ の JS を node --check
node scripts/gen-icons.mjs   # アイコン PNG の再生成（生成済みのものをコミット済み）
```

## セットアップ

手順の詳細は設計書 12 章にあります。1〜5 が P1、6 が P2、7 が P3 で追加する設定です。

### 1. Supabase

1. 新規プロジェクトを作る（リージョン: Northeast Asia (Tokyo)）。
2. Project Settings > API Keys で、**Project URL**、**publishable キー**（旧 anon）、**secret キー**（旧 service_role）を控える。
3. SQL Editor で次の順に実行する。
   1. `supabase/migrations/0001_init.sql`（1 回だけ。再実行はできない）
   2. `supabase/seed_family.sql`（`owner@example.com` を自分のメールに書き換えてから）
4. Authentication > URL Configuration
   - Site URL: `https://<サイト名>.netlify.app`
   - Redirect URLs: `https://<サイト名>.netlify.app/**` と `https://dev--<サイト名>.netlify.app/**`
5. Authentication > Emails > SMTP Settings: 下の「Gmail SMTP」の手順で設定する（既定のメール送信では家族に届かない）。
6. Authentication > Emails > Templates: 次の 2 つを日本語化する。初めてログインする人には Confirm signup が届くので、両方とも設定する。
   - **Confirm signup**: 件名「スーパー価格メモ 初回ログイン」
   - **Magic Link**: 件名「スーパー価格メモ ログイン」
   - 本文はどちらも、リンク `{{ .ConfirmationURL }}` と「このスマホの Chrome で開いてください」の一文
7. Authentication > Hooks: **Before User Created** に Postgres 関数 `public.hook_before_user_created` を設定する（招待されていないメールを拒否する）。
8. Authentication > Sign In / Providers: Email を有効、匿名サインインは無効のまま。Email の **Secure email change** は有効のまま。
9. 任意: `supabase/checks/rls_check.sql` の `<…>` を実際の ID に置き換えて実行し、RLS を確認する（最後に rollback するのでデータは残らない）。

### 2. Gmail SMTP（アプリパスワード）

1. 送信用の Gmail アカウントを用意する（アプリ専用の新規アカウントを推奨）。
2. そのアカウントで **2 段階認証プロセス**を有効にする。
3. https://myaccount.google.com/apppasswords でアプリパスワードを作り、16 文字を控える（空白は除く）。
4. Supabase の SMTP Settings で Enable Custom SMTP をオンにして入力する。

| 項目 | 値 |
|---|---|
| Sender email | 送信用 Gmail アドレス（Username と同じ） |
| Sender name | スーパー価格メモ |
| Host | smtp.gmail.com |
| Port | 587（だめなら 465） |
| Username | 送信用 Gmail アドレス |
| Password | アプリパスワード |

5. アプリのログイン画面から自分宛てに送り、届くこと・迷惑メールに入らないことを確認する。

### 3. アプリの設定

`public/js/config.js` を書き換えてコミットする（公開して問題ない値だけを書く。secret キーは書かない）。

```js
SUPABASE_URL: 'https://<ref>.supabase.co',
SUPABASE_ANON_KEY: '<publishable キー>',
VAPID_PUBLIC_KEY: '<VAPID 公開鍵>',   // P3（下の 7）
FEATURES: ['scan', 'flyer', 'sales'],  // P1 は []、P2 は ['scan']、P3 は ['scan', 'flyer', 'sales']
```

### 4. Netlify

1. Add new site > Import from Git で、この GitHub リポジトリを選ぶ（ビルドコマンドは空、公開ディレクトリは `public`。`netlify.toml` の設定が使われる）。
2. Site configuration > Environment variables（スコープ: Functions。キーは "Contains secret values" をオン。デプロイコンテキストは All）:

| 変数 | 値 |
|---|---|
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | publishable キー |
| `SUPABASE_SERVICE_ROLE_KEY` | secret キー（daily-job だけが使う） |
| `FEATURES` | `heartbeat`（P1）。P2 からは `heartbeat,scan_cleanup` |

3. 本番デプロイ後、Functions 画面で `daily-job` が Scheduled（毎日 07:00 JST）と表示されることを確認し、「Run now」で手動実行する。SQL Editor で `select * from system_heartbeat;` の `last_run_at` が更新されていれば OK（Supabase の 1 週間非アクティブ停止を防ぐ処理）。

### 5. dev ブランチ運用

- 普段の push は `dev` ブランチへ。リリースのときだけ `dev` → `main` を PR でマージする（本番デプロイは月 12 回以内が目安。Netlify の無料クレジットはほぼ本番デプロイで消費される）。
- Netlify: Build & deploy > Branches and deploy contexts で Production branch = `main`、Branch deploys に `dev` を追加。`dev` は `https://dev--<サイト名>.netlify.app` で確認できる。
- daily-job は本番（`main`）でしか自動実行されない。
- `public/`・`netlify/`・`netlify.toml` に変更がない push（docs・テスト・SQL のみ）はビルドされない。
- 月に 1 回、Netlify の使用量と `system_heartbeat` を確認する。

### 6. P2（画像読み取り）の追加設定

P2 をデプロイする前に、次の順に設定する（**SQL を先に実行**。順番が逆だと読み取りが「一時的に処理できません」になる）。

1. **Supabase**: SQL Editor で `supabase/migrations/0002_scan.sql` を 1 回だけ実行する（読み取り回数の記録テーブル `scan_logs` と、上限の確認・予約を行う関数 `scan_reserve` / `scan_finish`）。任意で `supabase/checks/scan_logs_check.sql` の `<…>` を置き換えて実行し、RLS を確認する。
2. **Gemini API キー**: https://aistudio.google.com/ に Google アカウントでログイン → 「Get API key」→「API キーを作成」。表示されたキーを控える（**`config.js` やリポジトリには絶対に書かない**）。無料枠（Free tier）のままでよい。無料枠では送った画像が Google のサービス改善に使われることがあるため、値札・POP 以外（人の顔・個人情報）を写さない。
3. **モデル ID の確認**: 既定のモデルは **Gemini 3.5 Flash Lite**（2026-12-09 時点で無料枠 RPM 15・RPD 500）で、アプリの既定値は `gemini-3.5-flash-lite`。API 上の正式なモデル ID は開発環境から確認できなかったため、次の手順で確認する。
   1. AI Studio の画面右上のモデル選択で「Gemini 3.5 Flash Lite」を選ぶ。
   2. 「Get code」（`</>`）を開き、コード中の `models/<モデル ID>:generateContent` の `<モデル ID>` を見る。
   3. それが `gemini-3.5-flash-lite` と**違う場合だけ**、下の `GEMINI_MODEL` にその値を設定する（`models/` は付けない）。
   4. 「Rate limit」画面でそのモデルの RPD（1 日あたりの回数）を確認しておく。
4. **Netlify の環境変数**（Site configuration > Environment variables。スコープ Functions、デプロイコンテキスト All。キーは "Contains secret values" をオン）:

| 変数 | 必須 | 値 |
|---|---|---|
| `GEMINI_API_KEY` | ○ | 手順 2 のキー |
| `GEMINI_MODEL` | | 既定 `gemini-3.5-flash-lite`。手順 3 で違っていたときだけ設定 |
| `SCAN_DAILY_LIMIT` | | 既定 `100`（家族全員の合計・1 日あたり。太平洋時間 0 時＝日本時間 17:00（夏時間中は 16:00）にリセット）。テストでは `2` などに下げて上限の動きを確かめられる |
| `GEMINI_TIMEOUT_MS` | | 既定 `45000` |
| `GEMINI_THINKING` | | 既定 `low`（`off` / `low` / 数値） |
| `FEATURES` | | `heartbeat,scan_cleanup` に変更（毎日のジョブで 30 日より古い `scan_logs` を削除する） |

5. `public/js/config.js` の `FEATURES` は `['scan']`（コミット済み）。これで下部タブに「読取」が出る。
6. デプロイ後、実際の値札で「読取」→ 読み取り → 確認画面 → 登録まで試す（設計書 10.3 の P2 項目）。キーやモデル ID の誤りは「設定に問題があります」と表示される（キーは画面にもログにも出ない）。

Netlify のクレジット: 読み取り 1 回あたり Function が十数秒動くため、毎日上限（100 回）まで使い切ると読み取りだけで月 約 120 クレジットになる（無料枠 300）。その月は本番デプロイを 11 回以内にする。通常の使い方（月 150 回程度）なら約 6 クレジット。

### 7. P3（チラシ取込・セール通知・停止監視）の追加設定

P3 をデプロイする前に、次の順に設定する（**SQL を先に実行**）。

1. **Supabase**: SQL Editor で `supabase/migrations/0003_push.sql` を 1 回だけ実行する（通知の購読テーブル `push_subscriptions`、登録用の関数 `register_push_subscription`、稼働状況 `system_heartbeat` を家族が閲覧できる設定）。任意で `supabase/checks/push_check.sql` の `<…>` を置き換えて実行し、権限を確認する（最後に rollback するのでデータは残らない）。
2. **VAPID 鍵の生成**（通知の送信元を証明する鍵。Node だけで作れる）:
   ```sh
   node scripts/gen-vapid.mjs
   # VAPID_PUBLIC_KEY=B....（公開鍵）
   # VAPID_PRIVATE_KEY=....（秘密鍵）
   ```
   - 公開鍵は `public/js/config.js` の `VAPID_PUBLIC_KEY` と Netlify の環境変数の両方に設定する。
   - **秘密鍵は Netlify の環境変数だけ**に設定する（`config.js`・リポジトリ・チャットに貼らない）。
   - 鍵を作り直したら（または config.js と Netlify の公開鍵が違っていたら）、各端末でアプリを開き直す（古い鍵の登録を自動で作り直す）。それでも届かなければ 設定 >「通知を止める」→「通知を有効にする」。鍵が合っていないと、毎朝の処理が 設定 > 稼働状況 に「VAPID の鍵が合っていません」と表示する。
3. **Netlify の環境変数**（スコープ Functions、デプロイコンテキスト All。秘密鍵は "Contains secret values" をオン）:

| 変数 | 必須 | 値 |
|---|---|---|
| `VAPID_PUBLIC_KEY` | ○ | 手順 2 の公開鍵 |
| `VAPID_PRIVATE_KEY` | ○ | 手順 2 の秘密鍵 |
| `VAPID_SUBJECT` | ○ | `mailto:<連絡先のメールアドレス>` |
| `FEATURES` | | **削除する**（未設定 = `heartbeat,scan_cleanup,sale_notify`。毎朝のセール通知が加わる） |
| `FLYER_DAILY_LIMIT` | | 既定 `20`（チラシの読み取りの 1 日あたりの上限。家族合計 100 回の内数。上下 2 回撮影でチラシ 10 枚分）。チラシは 1 回 40 秒前後かかり Netlify のクレジットを多く使うため別枠にしている |

4. `public/js/config.js` の `FEATURES` を `['scan', 'flyer', 'sales']`、`APP_VERSION` を `1.2.0-p3` にする（コミット済み。`VAPID_PUBLIC_KEY` だけ手順 2 の値に書き換えてコミットする）。下部タブに「セール」が、読取画面に「チラシ」が出る。
5. **通知の許可（家族それぞれの端末で）**: Android の Chrome（またはインストールしたアプリ）で 設定 > 通知 の「通知を有効にする」を押し、Chrome の確認で「許可」を選ぶ。表示が「許可済み・この端末に毎朝 7:00 のセール情報が届きます」になれば登録済み。「拒否」してしまった場合は Chrome の サイトの設定 > 通知 で許可に戻してからやり直す。
6. **push-test での確認**: 同じ画面の「テスト通知を送る」で、この人の登録済みの全端末に「テスト通知」が届くことを確認する（押した後 30 秒は押せない）。「成功 n台」と出ても届かない場合は、端末の通知設定（Chrome の通知・おやすみモード）を確認する。無効になった登録はこのとき自動で削除される。
7. **毎朝の通知の確認**: Netlify の Functions 画面で `daily-job` を「Run now」→ その日に開催中のセールが 1 通にまとまって届く。同じ日にもう一度実行しても 2 通目は来ない（通知済みの印を先に付けるため）。結果は アプリの 設定 > 稼働状況 に「最終実行 12/9 07:00（成功）」のように出る。
8. **停止監視**: 毎日の自動処理が 2 日以上動いていない、または前回失敗した場合は、商品一覧の上部に赤い警告が出る。設定 > 稼働状況 で内容を確認する（VAPID の設定漏れは「失敗: sale_notify:SERVER_MISCONFIG」）。

ログアウトすると、その端末の通知は自動で止まる（ログインし直したら「通知を有効にする」をやり直す）。

Netlify のクレジット（P3）: 読み取りを毎日上限まで使い切る（チラシ 20 回＋値札 80 回）と読み取りだけで月 約 175 クレジットになる。その月は本番デプロイを 7 回以内にする。月 1 回、Netlify の使用量画面で Functions の実行時間も確認する。

チラシの読み取りのコツ: チラシは「読取」で「チラシ」を選び、上半分・下半分のように 2 回に分けて、文字が読める大きさで撮る。1 枚目の後に「2枚目を読み取る」で続けると、重なった品目を 1 つにまとめた 1 つの確認画面になる。店舗とチラシ期間は確認画面の上部でまとめて指定・修正できる。品目が多すぎて読み取りが途中で切れた場合は、読めた分だけが表示される（警告あり）。チラシ 1 枚は読み取り 2 回分を使う（チラシは 1 日 20 回まで＝約 10 枚。読取画面の「うちチラシの残り」で確認できる）。

### 8. 家族の追加

管理者（owner）が アプリの 設定 > 家族管理 でメールアドレスを追加する。追加された人はログイン画面から自分のメールでログインし、表示名を入れて参加する。

> 開発状況と残課題は [docs/HANDOVER.md](docs/HANDOVER.md) を参照。

## デモ版（ログインなし・サーバーなし）

`public/demo.html` は、Supabase や Netlify を設定する前でも画面を試せるデモ版です（設計書 8.6）。

- ログイン不要。家族「デモ家族」の管理者としてログインしている扱いで、初回にサンプルデータ（店舗 3・商品 10・開催中／開催予定のセール・量り売りの精肉）が入ります。起動直後から「セール」タブに新着バッジが出ます。
- チラシ取込: 「読取」→「チラシ」。Claude の読み取り機能が使えないときは「サンプルのチラシ（上半分）で試す」→「（下半分）を追加」で、2 枚のマージ → 確認 → 登録 → セール一覧への反映まで試せます。
- 通知（Web Push）は artifact では使えないため、設定画面には「デモ版では通知は試せません（本番で利用可）」とだけ表示します。稼働状況はデモ用の値です。
- データはこのブラウザ（localStorage）だけに保存されます。設定 > 「デモデータをリセット」で最初の状態に戻せます。
- 画像読み取りは、Claude の artifact で開いたときだけ Claude の読み取り機能を使います（本番の Gemini と同じ指示・同じ検証）。使えないときは「サンプルの読み取り結果で試す」で確認画面を試せます。
- **artifact として公開するときは、公開後にページの capability として `{"sample":{"images":true}}` を宣言してください。** 宣言がないと Claude の読み取り機能（`claude.use("sample")`）が使えず、「サンプルの読み取り結果で試す」だけになります（`demo-files.mjs` の出力にも表示されます）。
- 本番サイトでは `/demo.html` はトップへ転送され、`/js/demo/*` は 404 になります（`netlify.toml`）。

```sh
node scripts/demo-files.mjs                    # 公開に必要なファイル（public/ からの相対パス）
node scripts/demo-files.mjs --out /tmp/demo    # demo.html を index.html としてコピー
# ブラウザでの確認（Playwright が入っている環境のみ。依存には追加しない）
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright CHROME=/usr/bin/google-chrome node scripts/demo-screenshots.mjs /tmp/demo-shots
```

手元で開く場合は `public/` を静的サーバーで配信して `demo.html` を開く（`file://` では ES Modules が読み込めない）。

## ディレクトリ

```
public/            静的配信（index.html, sw.js, manifest, css, icons, js/）
  js/lib/          純粋ロジック（ブラウザと Node 共用。node --test の主対象）
  js/api/          Supabase Auth / PostgREST の薄いクライアント（fetch のみ）
  js/views/        各画面
  js/demo/         デモ版のアダプタ（ブラウザ内保存の repo・デモ用 auth・Claude で読む scanner）
netlify/functions  daily-job（Scheduled。P3 でセール通知）、scan（POST /api/scan。P2）、push-test（POST /api/push-test。P3）
netlify/lib        Functions 共通処理
supabase/          マイグレーション（0001〜0003）・初期データ・RLS 確認スクリプト
scripts/           gen-vapid（VAPID 鍵）・gen-icons・demo-files・demo-screenshots・check-syntax
tests/             node --test
```
