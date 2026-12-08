# 設計書レビュー（対象: docs/design.md v1.1）

- レビュー日: 2026-12-08
- 立場: 独立レビュー。0章の方針と13章の確定事項は前提とし、その範囲内で指摘する
- 重大度: **重大**（このまま実装すると動かない、または重大なセキュリティ／運用リスクがある）／**中**（実装時に詰まる、要件の一部が満たせない、運用で高確率に問題になる）／**軽微**（品質改善・明確化）

## 総評

設計の完成度は高いと評価する。特に次の点は良い。

- RLS は家族境界が一貫している
- 複合 FK で子テーブルの家族一致を DB が保証している
- 監査列とトリガの扱いが整理されている
- `push_notified_at` を条件付き PATCH で先に確保し、通知の重複を防いでいる
- Web Push を RFC テストベクタで検証できる

SQL を全文読んだが、構文誤り・循環参照・家族境界を越えて読み書きできる RLS の抜け穴は見つからなかった。主な確認結果は次のとおり。

- **security definer**: `current_family_id` / `is_family_owner` は security definer なので、`family_members` の RLS が再帰しない
- **ON CONFLICT**: `save_prices` の `ON CONFLICT ... WHERE kind='regular' DO UPDATE` は、部分一意インデックスの推論として正しい。RLS 下でも select/update ポリシーがあるため動く
- **トリガ**:
  - トリガ関数は `revoke ... from public` の後も発火する
  - BEFORE トリガは名前順に発火する（`prices_audit` → `prices_guard`）。この順で問題ない
  - 商品削除のカスケード時は履歴を記録せずにスキップする判定になっており、正しい
- **cron**: `0 22 * * *` は UTC 22:00 で、JST 07:00 に正しく対応している。`todayJst` も起動時刻（JST 07:00）から当日の日付を出せる

以下の指摘に **重大はない**。中が 8 件、軽微が 18 件ある。

外部仕様の確認結果（2026-12 時点で Web 上の公式ドキュメント等で確認）:

| 項目 | 確認結果 | 設計書との整合 |
|---|---|---|
| Netlify 同期 Function の実行上限 | 60 秒、Scheduled は 30 秒、バッファ型ペイロードは 6MB。base64 化を考えるとバイナリの実効上限は 4.5MB（[Netlify Functions configuration](https://docs.netlify.com/build/functions/configuration/)） | 整合 |
| Scheduled Function の動作 | cron は UTC。ブランチデプロイや Deploy Preview では自動実行されないが、「Run now」で手動実行できる（[Scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/)） | 整合 |
| Netlify クレジット単価 | 本番デプロイ 15、ブランチデプロイ・Deploy Preview 0、計算 10/GB 時、リクエスト 2/1 万件、帯域 20/GB。Free プランは使い切るとアカウント内の全サイトが停止（[How credits work](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/)） | 整合（停止の連鎖は M-8 と L-17 で補足） |
| Supabase Before User Created Hook | `event.user.email` を参照する。拒否するときは `{"error":{"http_code":4xx,"message":...}}` を返す（[Before User Created Hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook)） | 整合 |
| Gemini 無料枠 | 2025-12 に大幅に縮小された（2.5 Flash は約 20 RPD との報道）。RPD は太平洋時間 0 時にリセット（[Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)、[報道](https://www.technobezz.com/news/google-slashes-free-gemini-api-requests-to-20-per-day-2025-12-20-gl06)、[開発者フォーラム](https://discuss.ai.google.dev/t/gemini-rate-limit-20-rpd/111274)） | **不整合（M-1）** |

---

## 中

### M-1. Gemini 無料枠の日次上限と `SCAN_DAILY_LIMIT=50` が合っていない（5.1, 5.8, 4.4）
- **問題**
  - 2025-12 の無料枠縮小後、`gemini-2.5-flash` の無料 RPD は 20 前後と報じられている。既定の 50/家族/日 は Google 側の上限を超える。
  - さらに 5xx 時のリトライとスキーマなしでの再試行も RPD を消費する。チラシを半分ずつ撮る運用（S08 の案内）では、1 枚で 2〜4 回消費する。
  - Google の RPD は太平洋時間 0 時（JST 16 時または 17 時）にリセットされる。アプリ側の JST 0 時集計とずれるため、「残り回数」の表示と実際の 429 が一致しない。
- **修正案**
  1. `SCAN_DAILY_LIMIT` の既定値を、AI Studio のレート制限ページで確認した RPD より 2〜3 少ない値（例: 15）にする。12.4 の表に「AI Studio の値に合わせて設定」と明記する。
  2. `GEMINI_MODEL` の既定値は、実装時点の AI Studio で無料 RPD が最大の Flash / Flash-Lite 系にする。12.4 に確認手順を書く。`gemini-2.5-flash` は将来廃止される可能性もある。
  3. S08 の残り回数表示には「目安」と書き添える。`GEMINI_RATE_LIMITED` 時の文言は「今日の無料枠を使い切りました。夕方（JST 17 時頃）以降に再試行できます」とする。
  4. 5xx のリトライとスキーマなし再試行は RPD を消費する旨を 5.5 に注記する（M-7 と合わせて、スキーマなし再試行の削除も推奨）。

### M-2. `maxOutputTokens: 8192` だと thinking トークンで出力が途中で切れやすい（5.2）
- **問題**: 2.5 系の Flash は既定で thinking が有効で、thinking トークンも出力上限を消費する。`GEMINI_THINKING_BUDGET` が既定で未設定のため、品目の多いチラシでは JSON の途中で `MAX_TOKENS` になる。その結果 `GEMINI_TRUNCATED` が頻発し、応答時間も長くなって 60 秒の上限に近づく。
- **修正案**
  - 既定を「thinking を最小にする」に変える。thinkingBudget に対応するモデルなら `0`、または `thinkingLevel: "low"` 等。モデル名から判定するか、env の既定値を `0` にして、非対応エラー（400）なら外して再試行する。
  - `maxOutputTokens` を 16384 以上にする。
  - `gemini.test.mjs` に「既定で thinking 抑制パラメータが入る」テストを追加する。

### M-3. 家族管理（S12）の「参加済みか」を表示できない。メンバー除外がメールアドレス変更に弱い（2.4 S12, 3.3 §7）
- **問題**
  - `family_members` にメール列がなく、クライアントは RLS により `auth.users` を読めない。そのため `allowed_emails` の各メールが参加済みかを判定できない。
  - 除外トリガは `auth.users.email` の現在値で照合している。ユーザーが Auth API でメールを変更すると、許可メールを削除しても所属が残る。
- **修正案**
  - `family_members` に `email text not null` を追加し、`join_family` で `v_email` を保存する。
  - 除外トリガは `delete from family_members where family_id = old.family_id and email = old.email` に変える。購読も同じユーザーの分を削除する。
  - S12 は `allowed_emails` と `family_members.email` を突き合わせて「参加済み」を出す。
  - あわせて Supabase の Auth 設定で、メールアドレス変更を不可にするか Secure email change を有効にする。手順を 12.1 に追記する。

### M-4. PostgREST のクエリに入れる ISO 日時の書式が未定義で、`+09:00` がそのまま入ると壊れる（4.4 手順3, 4.6 手順7, 8.2 `jstMidnightIso`）
- **問題**: `created_at=gte.<JST当日0時のISO>` に `2026-12-08T00:00:00+09:00` を入れると、クエリ文字列中の `+` が空白として解釈され、PostgREST が 400 を返す。日次上限チェックが毎回失敗する。
- **修正案**
  - `jstMidnightIso(now)` は UTC の `Z` 形式（例 `2026-12-07T15:00:00.000Z`）を返すと定義する。
  - クエリの組み立ては `URLSearchParams` か `encodeURIComponent` を必ず通すと 8.2 / 8.4 に明記する。
  - `date.test.mjs` に「戻り値が `Z` で終わる」ことを追加する。
  - 購読解除の `endpoint=eq.<endpoint>`（6.6）も同様にエンコードが必要なので明記する。

### M-5. 重さが毎回違う商品（精肉・鮮魚・青果）で商品が増え続ける（7.1, 7.3）
- **問題**: 「サイズごとに別商品」（確定事項3）をそのまま適用すると、「鶏むね肉 312g 468円」「鶏むね肉 287g 431円」が読み取りのたびに別商品になる。S03 が同名商品で埋まり、店舗間比較（同一商品）も成り立たない。精肉の値札はほぼ毎回重さが違うので、高頻度で起きる。
- **修正案**（確定事項の範囲内。「100g あたりの商品」も 1 つのサイズとして扱う）
  - S05 と S09 の品目に「100g あたりに換算して登録」の選択肢を設ける。名前一致かつ unit=g の既存商品に quantity=100 のものがある場合は、これを既定にする。
  - 換算は `price × 100 / quantity`（四捨五入）で行い、`鶏むね肉 100g` 商品の価格として登録する。元の表示（312g 468円）はメモに残す。
  - 純粋関数 `toPer100(price, quantity)` と、そのテストを追加する。

### M-6. `fetchAll` のページングで並び順が一意でなく、行の欠落や重複が起きる（8.2 rest.js, 8.3）
- **問題**: `limit/offset` で全件を取得するが、`prices?select=*` には `order` がなく、products も `name_key,quantity` だけでは一意にならない。1000 件を超えると、ページの境界で行が黙って欠落する。価格は 1 年程度で 1000 件を超えうる。
- **修正案**
  - `fetchAll` は呼び出し側の order の末尾に必ず `id` を付ける（例 `order=name_key,quantity,id`、prices は `order=id`）と規定する。
  - `rest` のテスト（URL の組み立て）を追加する。

### M-7. 実装量が多い。削れる箇所と段階リリースの提案（全体）
13 画面、約 15 の lib、3 つの Function、16 のテストファイルと量が多い。要件を満たしたまま削れる候補を挙げる（効果の大きい順）。

| 削減候補 | 理由 | 影響 |
|---|---|---|
| `flyer_imports` テーブルと関連 FK・RPC 処理 | UI で一切参照されないメタ情報 | なし（必要ならメモで足りる） |
| S10 の `単位価格最安` バッジと `isLowestUnitInCategory` | S13 と重複し、S10 の表示ごとに `compareProducts` を回すことになる | 小 |
| S04 下段「他サイズ・同カテゴリ比較」を S13 へのリンクだけにする | `compareProducts` の filter と次元選択のロジックが S13 と二重になる | 小（S13 で同じ情報が見られる） |
| Gemini のスキーマなし再試行（5.4 の末尾） | モデルの差し替え時にしか効かず、RPD を余計に消費する（M-1） | なし（モデル変更時にテストで確認） |
| `navigator.setAppBadge`、`beforeinstallprompt` ボタン、SW のオフラインキャッシュ | 要件外。Chrome のメニューからインストールできる | 小 |
| price_history の UI（S04 の折りたたみ） | テーブルとトリガは残し、UI は後回しにする | 小 |

あわせて、開発・テストエージェント向けにフェーズ分けを明記することを推奨する。

- **P1**: 認証・家族・CRUD・店舗間比較・単位価格
- **P2**: 画像読み取り
- **P3**: Push とセール通知

フェーズごとに `node --test` と手動確認項目（10.3）の対応範囲を決めておくと、手戻りが小さくなる。

### M-8. sale-notify の失敗や停止に気づく手段がない（4.6, 6.4）
- **問題**: heartbeat が Supabase の停止を防ぐ唯一の手段だが、気づけない停止要因がある。
  - 環境変数の不足（`SERVER_MISCONFIG`）
  - service role キーのローテーション
  - Netlify クレジットの枯渇（Free プランは全サイトが停止する）
  - 本番デプロイの失敗
  
  これらで止まると、7 日後に Supabase も停止する。
- **修正案**
  - S11 に「最終通知処理: M/D HH:mm（成功/失敗）」を表示する。`system_heartbeat` を authenticated に select のみ許可するポリシーを追加する（中身は件数だけなので公開してよい）。
  - `last_run_at` が 2 日以上前なら、S03 に警告バナーを出す。
  - heartbeat の PATCH は、env 検証で失敗した場合も可能な範囲で実行する（`SUPABASE_URL` と service role キーがあれば最初に送る）と手順 1 に明記する。

---

## 軽微

### SQL・RLS

- **L-1. `allowed_emails.family_id` に既定値がない**
  - 3.1 の方針「クライアントは family_id を送らない」と矛盾し、S12 の実装で NOT NULL 違反になる。
  - 修正案: `default public.current_family_id()` を付ける。`invited_by` は `created_by` と同様にトリガで `auth.uid()` を強制する（現状はクライアントが偽装できる）。
- **L-2. `save_prices` の新商品検索で数量を丸めていない**
  - 列は `numeric(10,3)` で丸められるが、検索は丸める前の `v_qty` で行う。そのため小数 4 桁目のある入力では既存商品を見つけられず、INSERT が一意制約違反（23505）になり、一括登録全体が失敗する。
  - 修正案: `v_qty := round((v_np ->> 'quantity')::numeric, 3)` にする。
- **L-3. JSON の数値が `198.0` のような形だと `::integer` で 22P02 になる**
  - 修正案: クライアントの `validateSavePricesPayload` で整数を保証すると明記し、`rest-errors.js` に `22P02`・`23503`・`23502`・`P0001` の対応を追加する（23503 は「他の家族のデータ／削除済みのデータです」）。
- **L-4. `prices.flyer_import_id` が単一列の FK**
  - 他家族の flyer_import の ID を参照できてしまう（UUID を推測する必要があり、実害はほぼない）。
  - 修正案: M-7 でテーブルごと削除するか、複合 FK `(flyer_import_id, family_id)` にする。
- **L-5. 購読の endpoint を https なら何でも登録できる**
  - sale-notify と push-test が任意の URL に POST する（家族内に限られた SSRF）。Android Chrome のみが対象なので、制限しても問題ない。
  - 修正案: `endpoint ~ '^https://fcm\.googleapis\.com/'` の CHECK、またはサーバー側でホストの許可リストを持つ。
- **L-6. 10.2 の SQL 確認スクリプトが途中で止まる**
  - 「失敗すること」を確かめる INSERT がエラーになるとトランザクションが abort し、以降の文がすべて実行されない。
  - 修正案: 各確認を `savepoint s1; ... ; rollback to s1;` で囲むか、`do $$ begin ... exception when others then raise notice ...; end $$` にする。
- **L-7. `merge_products` が重複を除いた価格を price_history に 'delete' として記録する**
  - 統合後の履歴に、統合で消えた行が「削除」として残る。
  - 修正案: 許容するなら S06 の確認文に一言書く。記録しない場合は `set local app.merging = 'on'` を履歴トリガで見てスキップする。
- **L-8. 同じ店舗・同じ期間のセールを価格だけ修正して再登録すると別行になる**
  - `prices_sale_uq` が価格を含むため。S10 に同一セールが 2 行並ぶ。
  - 修正案: S09 の登録前に、既存セールで価格だけ違うものがあれば「既存を更新しますか」と警告する。最低限、10.3 の項目に追記する。

### Functions・認証

- **L-9. 405 応答とルーティング設定が合わない**
  - `config = { path, method: 'POST' }` では POST 以外が Function に届かず、Netlify が 404 を返す。そのため 4.3 の 405 は返らない。
  - 修正案: `method` 指定を外してハンドラで 405 を返すか、405 はハンドラ単体テストのみの仕様だと明記する。
- **L-10. `scan_logs` に何を記録するかが曖昧**
  - `DAILY_LIMIT` や `INVALID_INPUT` などの Gemini 未呼び出し失敗も記録・カウントするのか、`usage.todayCount` が今回の分を含むのかが決まっていない。
  - 修正案: 「Gemini を呼んだ場合のみ記録（成否問わず）。todayCount は今回の分を含む」と定義する。
- **L-11. セッションの `user:{id,email}` の取得元が書かれていない**
  - リダイレクト後のハッシュにはユーザー情報が含まれない。
  - 修正案: 「access_token の JWT ペイロード（`sub`, `email`）を base64url デコードして得る（検証はしない。表示・キャッシュ用）」と `auth-session.js` の仕様に追記し、テストも追加する。
- **L-12. 初回ログイン時に届くメールのテンプレートが違う**
  - 新規ユーザーへの `/otp` では、Magic Link テンプレートではなく **Confirm signup** テンプレートのメールが送られる。
  - 修正案: 12.1 の手順 6 に Confirm signup テンプレートの日本語化も追加する。
- **L-13. `/otp` のエラー対応が 403 だけ**
  - 60 秒以内の再送（429、"only request this after N seconds"）や、メール送信数の上限（429）の文言がない。
  - 修正案: `sendLoginEmail` の仕様に 429 →「しばらく待ってから再送してください」を追加する。
- **L-14. `/api/push-test` に回数制限がない**
  - 家族内の利用なので実害は小さいが、Function の計算クレジットを消費する。
  - 修正案: クライアント側で 30 秒のクールダウンを入れれば十分。
- **L-15. リクエストサイズ上限 4,500,000 文字に余裕がない**
  - クライアントの目標 2.5MB の JPEG は base64 で約 3.33MB になるので、通常は問題ない。ただし Netlify の 6MB 上限に近い。
  - 修正案: 上限を 3,500,000 文字に下げ、クライアントの縮小ループの終了条件と一致させる。

### 通知・運用

- **L-16. `sale-notify` のテスト対象から `push-test-handler` と `supabase.mjs` が漏れている**
  - 修正案: `tests/push-test-handler.test.mjs` を追加する（購読 0 件、410 の削除、本人分のみの GET）。`tests/supabase.test.mjs` も追加する（`requireMember` の各分岐、`adminHeaders` の `eyJ` / `sb_secret_` の判定）。`http.mjs` の `readJson` のサイズ超過も対象にする。
- **L-17. Netlify クレジットが枯渇すると Supabase も停止する**
  - Free プランでは全サイトが停止し、それに伴って heartbeat も止まる。
  - 修正案: 6.4 に「枯渇時は Supabase も 7 日後に停止しうる。月 1 回の使用量確認時に `system_heartbeat` も見る」と追記する（M-8 の表示で代替可能）。
- **L-18. 正規化の正規表現に語境界がない**
  - 7.2 の内容量除去の正規表現は、「1ケース」の「1ケ」を内容量として除去し「ース」を残すなど、過剰に除去する。
  - 修正案: 後ろに `(?![ァ-ヶー])` を付ける。`normalize.test.mjs` に「1ケース」「3個パック」のケースを追加する。

---

## 観点別チェック結果（指摘以外の確認事項）

| 観点 | 結果 |
|---|---|
| 1. 要件充足 | 手入力 CRUD、税込・単位価格の比較、値札/POP・チラシの読み取り、アプリ内表示＋毎朝 7 時の Push をすべて網羅。チラシ以外のセールも通知対象にした判断は 6.1 に明記され、確定事項4と矛盾しない |
| 2. SQL・RLS | 構文・依存順序は問題なし。家族境界は `current_family_id()`、複合 FK、`tg_audit` の family_id 固定の三重で守られている。招待は Hook と `join_family` の二重防御。service_role を使うのは sale-notify のみ。改善点は L-1〜L-8 と M-3 |
| 3. Functions | 認証は `/auth/v1/user` による検証と所属確認で妥当。API キーはヘッダ渡しでログにも出さない。XSS は `h()` の限定、CSP `script-src 'self'`、静的検査テストで十分 |
| 4. Web Push | RFC 8291/8292 の手順・ヘッダ形式は正しい。VAPID の exp 12h も適切。at-most-once の確保方式は妥当。cron は UTC 22:00 で JST 07:00 になっている |
| 5. 無料枠 | Netlify は見積りの単価が公式と一致し、デプロイ回数の管理で収まる。Supabase は容量・MAU とも余裕がある。**Gemini のみ M-1 の再設定が必要** |
| 6. 実装可能性 | ファイル責務・入出力 JSON は概ね明確。曖昧な点は M-4、L-9〜L-11 |
| 7. 実装量 | M-7 を参照 |
