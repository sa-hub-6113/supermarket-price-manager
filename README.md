# スーパー価格メモ（家族共有のスーパー価格管理アプリ）

スーパーごとの商品価格を家族で記録・比較する PWA です。Netlify（静的配信＋Functions）と Supabase（Postgres＋Auth）の無料枠で動きます。ビルド工程も外部 npm 依存もありません。

- 設計書: [docs/design.md](docs/design.md)（v1.2）／ レビュー: [docs/review.md](docs/review.md)
- 現在のフェーズ: **P1（手入力版）**。ログイン・家族管理、店舗・商品・価格の手入力、店舗間比較・単位価格比較、PWA、毎日のジョブ（heartbeat）

## 開発

```sh
node --version          # v22 以上
npm test                # = node --test（外部ネットワーク不要）
npm run check           # public/ netlify/ scripts/ の JS を node --check
node scripts/gen-icons.mjs   # アイコン PNG の再生成（生成済みのものをコミット済み）
```

## セットアップ（P1）

手順の詳細は設計書 12 章にあります。ここでは P1 で必要なものだけを書きます。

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
FEATURES: [],            // P1 は空
```

### 4. Netlify

1. Add new site > Import from Git で、この GitHub リポジトリを選ぶ（ビルドコマンドは空、公開ディレクトリは `public`。`netlify.toml` の設定が使われる）。
2. Site configuration > Environment variables（スコープ: Functions。キーは "Contains secret values" をオン。デプロイコンテキストは All）:

| 変数 | 値 |
|---|---|
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | publishable キー |
| `SUPABASE_SERVICE_ROLE_KEY` | secret キー（daily-job だけが使う） |
| `FEATURES` | `heartbeat`（P1） |

3. 本番デプロイ後、Functions 画面で `daily-job` が Scheduled（毎日 07:00 JST）と表示されることを確認し、「Run now」で手動実行する。SQL Editor で `select * from system_heartbeat;` の `last_run_at` が更新されていれば OK（Supabase の 1 週間非アクティブ停止を防ぐ処理）。

### 5. dev ブランチ運用

- 普段の push は `dev` ブランチへ。リリースのときだけ `dev` → `main` を PR でマージする（本番デプロイは月 12 回以内が目安。Netlify の無料クレジットはほぼ本番デプロイで消費される）。
- Netlify: Build & deploy > Branches and deploy contexts で Production branch = `main`、Branch deploys に `dev` を追加。`dev` は `https://dev--<サイト名>.netlify.app` で確認できる。
- daily-job は本番（`main`）でしか自動実行されない。
- `public/`・`netlify/`・`netlify.toml` に変更がない push（docs・テスト・SQL のみ）はビルドされない。
- 月に 1 回、Netlify の使用量と `system_heartbeat` を確認する。

### 6. 家族の追加

管理者（owner）が アプリの 設定 > 家族管理 でメールアドレスを追加する。追加された人はログイン画面から自分のメールでログインし、表示名を入れて参加する。

## ディレクトリ

```
public/            静的配信（index.html, sw.js, manifest, css, icons, js/）
  js/lib/          純粋ロジック（ブラウザと Node 共用。node --test の主対象）
  js/api/          Supabase Auth / PostgREST の薄いクライアント（fetch のみ）
  js/views/        各画面
netlify/functions  daily-job（Scheduled）
netlify/lib        Functions 共通処理
supabase/          マイグレーション・初期データ・RLS 確認スクリプト
tests/             node --test
```
