# P3（チラシ取込・セール一覧・Web Push・停止監視）・デモ拡張 コードレビュー

- 対象: `/home/claude/supermarket-price-manager` の dev ブランチ（`git diff cff2d16..HEAD`）
  - 7c3cd48 P3: チラシ取込・セール一覧・毎朝 7:00 Web Push・停止監視
  - 3b486f3 デモ版: チラシ取込・セール一覧を試せるように拡張（P3）
- 基準: docs/design.md v1.5（[P3] の各節、3.5、4.5、4.6、6 章、16 章「設計と異なる判断」）
- 実施日: 2026-12-09。コードは編集していない。

## 0. 結論

- **重大: 0 件 / 中: 4 件 / 軽微: 13 件**
- `npm test`: **290 件すべて成功**（fail 0、約 2.7 秒）。
- 問題がなかった点（確認した内容）
  - RFC 8291: `encryptAes128gcm` は付録 A のテストベクタと完全に一致し、往復の復号テストもある。鍵長の確認（ua 公開鍵 65 バイト・`0x04` 始まり、auth 16 バイト、salt 16 バイト）、送信側の鍵ペアと salt を毎回作り直すこと、`rs=4096`・`idlen=65`、区切りの `0x02`、平文の上限 3000 バイト（暗号文 3017 バイトで 1 レコードに収まる。本文全体は約 3.1KB で FCM の 4KB 上限より小さい）。
  - VAPID: `aud` は endpoint の origin、`exp` は 12 時間後（24 時間を超えると例外）、`sub` は mailto または https を検証している。ES256 の署名（r||s の 64 バイト）、`Authorization: vapid t=…, k=…` の形式、鍵の組が合っているかを起動時に署名して検証、`ext:false` で取り込み、秘密鍵をログや応答に出さない（テストあり）。
  - 二重送信の防止: 1 回の条件付き PATCH（`push_notified_at=is.null`）で先に確保し、`return=representation` で受け取る。`tg_audit` は service role の更新では `updated_at`・`updated_by` を変えず、`tg_prices_history` も価格・期間が変わらないので履歴を作らない。`tg_prices_guard` で利用者は `push_notified_at` を変更できない。VAPID 設定の不備を確保より前に検出している。
  - 404/410 と壊れた鍵（gone）の購読を削除する。5xx と通信エラーは `failed` に数え、再送しない（6.2 の at-most-once のとおり）。
  - cron は `0 22 * * *`（UTC）＝07:00 JST。`todayJst` を使い、22:00Z を JST の翌日として扱う（テストあり）。
  - `0003_push.sql` は設計書 3.5 の SQL と完全に一致する。RLS は本人だけ select/delete でき、insert/update の権限はない（登録は RPC だけ）。`security definer` の関数はすべて `set search_path = ''` で、名前をスキーマ付きで書いている。RPC は anon/public から実行権限を外している。endpoint は CHECK と RPC の両方で FCM に限っている（さらに送信前に `isFcmEndpoint` で URL として解析してホストを確認するので、SSRF の余地はない）。1 人 10 端末までに制限し、招待メールの削除でその人の購読も消える。
  - XSS: 通知は `showNotification` のテキストとして出し、画面は `h()` で必ず TextNode にしている。チラシ由来の文字列（品名・条件・店名・警告文）も同様に TextNode で出る。`innerHTML` 等は使っていない（静的テストあり）。
  - `sw.js` の `notificationclick`: 開く URL は `/` か `/#/…` の文字種に限定する（`//evil` や `https:` は `/#/sales` に置き換わる）。`navigate`・`openWindow` は SW と同じ origin の相対 URL として解決されるので、オープンリダイレクトはない。
  - `salvageJson`: 引用符のエスケープ、文字列中の `}` `]`、フェンス・前置きの文、末尾で切れた数値・リテラル、配列の末尾カンマ、`items` 以外のキーでの切れを、追加で実行して確認した（壊れず、閉じた品目だけを返す）。
  - セールの判定（JST の `YYYY-MM-DD` 文字列で比較、開始日・終了日の当日は開催中）、新着の判定（自分の登録・終了したセールを除外、`last_seen_sales_at` はサーバー時刻どうしで比較）、停止監視（48 時間以上なら stale、`unknown` では警告しない）。
  - デモ: `push: null`・SW を登録しない・`js/push.js` を読み込まない（静的テストあり）。`window.claude` が無い場合、`use("sample")` が null を返す・`{code}` で reject する場合、`sample(...)` が文字列・`{text,truncated}`・それ以外を返す場合（それ以外は `SAMPLE_FAILED` になり壊れない）を確認した。localStorage の例外はメモリへ退避する。`alert/confirm/prompt` は使っていない（`ctx.confirm` は自前のダイアログ）。`public/index.html`・`demo.html` は変更されていない。
- 指摘の中心は次の 4 つ。(1) VAPID 鍵を作り直したときや設定が合わないときに、通知が全端末で止まっても誰も気づかない。(2) ログアウトしても端末に家族のセール通知が届き続ける。(3) daily-job が 30 秒で打ち切られると、停止監視が「成功」と表示してしまう。(4) チラシ（1 回 40 秒前後）を含めると Netlify のクレジット見積りが無料枠を超えうる。

---

## 1. 中

### M-1 VAPID 鍵を作り直したとき（または config.js と環境変数の公開鍵が違うとき）に、古い購読を使い続けて通知が全滅し、停止監視にも出ない
- 場所: `public/js/push.js` の `enable()`（138〜141 行）と `resync()`（156〜164 行）、`netlify/lib/sale-notify.mjs` 199〜204 行、README の P3 手順 2（「鍵を作り直すと、各端末で『通知を有効にする』をやり直す」）
- 内容:
  - `enable()` は `getSubscription()` で既存の購読があればそれを再利用する。`resync()` も既存の購読をそのまま登録し直す。購読は作成時の `applicationServerKey`（古い公開鍵）に結び付いているので、鍵を作り直したり、`config.js` と Netlify の `VAPID_PUBLIC_KEY` が食い違っていたりすると、FCM は 403（鍵の不一致）を返す。
  - しかも状態は `subscribed` と表示されるので「通知を有効にする」ボタン自体が出ない。README の手順どおりにしても直らない（「通知を止める」→「有効にする」の順にしないと直らない）。
  - サーバー側では 401/403 を 5xx と同じ `failed` に数えるだけなので、`last_result.ok` は true のままになる。全員の通知が止まっても S03 の警告も S11 の失敗表示も出ない（S11 に「失敗 n件」が小さく出るだけ）。
- 修正案:
  1. `enable()`・`resync()` で `sub.options.applicationServerKey` を `b64urlToBytes(CONFIG.VAPID_PUBLIC_KEY)` とバイト単位で比べる。違えば `unsubscribe()` →（`enable` では）`subscribe()` し直して登録する。`resync` では許可済みなら作り直して登録する（`subscribe` に利用者の操作は要らない）。
  2. `sendWebPush` の 401/403 を `authError: true` として返す。`runSaleNotify` では送信の半数以上（または全件）が 401/403 なら `error = 'VAPID_REJECTED'` にして停止監視に出す。S11 の文言に「VAPID の鍵が合っていません」を追加する。
  3. README の手順 2 の注意書きを「鍵を作り直したら、各端末でアプリを開き直す（自動で再登録）／それでも届かなければ『通知を止める』→『通知を有効にする』」に直す。
  4. テスト: 鍵が違う既存の購読を作り直すこと（push-client）、全件 403 で `sale_notify:VAPID_REJECTED` になること（daily-job）。

### M-2 ログアウトしても端末の購読が残り、家族のセール通知（商品名・価格・店名）が届き続ける
- 場所: `public/js/views/settings.js` 193 行（`ctx.auth.signOut()` だけを呼ぶ）、`public/js/api/auth.js` の `signOut`、設計書 2.4 S11・6.6（ログアウト時の扱いが書かれていない）
- 内容: `push_subscriptions` の行も端末の `PushSubscription` もそのまま残るので、ログアウト後もロック画面に毎朝の通知（家族の買い物情報）が出る。端末を家族以外に譲ったり、共用のタブレットでログアウトしたりした場合に情報が漏れる。行が消えるのは、招待メールを削除して家族から外したときだけ。
- 修正案: ログアウトの前に `ctx.push?.disable()` を呼ぶ（端末の購読解除と `DELETE push_subscriptions?endpoint=eq.…`。トークンが有効なうちに行う。失敗してもログアウトは続ける）。`auth.onSignedOut`（トークン失効による強制ログアウト）では DELETE ができないので、端末の `unsubscribe()` だけを行う（サーバーの行は次の送信で 404/410 になって消える）。設計書 6.6 に「ログアウト時は購読を解除する」と追記する。テストを追加する。

### M-3 daily-job が 30 秒の上限を超えうる。打ち切られると `last_result` が前日の「成功」のままになり、停止監視が「成功」と表示する
- 場所: `netlify/lib/daily-job-handler.mjs`（`NOTIFY_DEADLINE_MS = 20_000` は新しい送信を始めないだけ）、`netlify/lib/supabase.mjs`（REST は 1 回 5 秒のタイムアウトで固定）、`public/js/lib/heartbeat.js` の `heartbeatStatus`
- 内容: 最悪の場合の内訳は、heartbeat 5 秒＋確保 5 秒＋参照（chunk ごとに直列）5 秒以上＋送信の開始期限 20 秒＋最後の Push 5 秒（ここで約 25 秒）＋購読削除 5 秒＋掃除 5 秒＋`last_result` 5 秒で、30 秒を超えうる。Supabase か FCM が遅いだけで起きる。打ち切られると、`last_run_at` はその日の時刻に更新済みで、`last_result` は前日の値（`ok: true`）のまま残る。そのため S11 は「最終実行 今日 07:00（成功）」と表示し、S03 にも警告が出ない。停止監視（M-8）のいちばん大事な場面で誤って安心させる表示になる。
- 修正案:
  1. 起動時刻から残り時間を計算し、各 REST 呼び出しの `timeoutMs` を `min(5000, 残り − 予備 3 秒)` にする。購読の削除と掃除も予算 25 秒を超えるなら行わず、`error` に `budget` を記録する。送信の開始期限は 15 秒程度に下げる。
  2. `last_result` に `startedAt`（＝`last_run_at` と同じ値）を入れる。`heartbeatStatus` で `last_result.startedAt !== last_run_at` なら（今回の実行が最後まで終わらなかったので）`'failed'` とし、文言を「最後の実行が途中で止まりました」にする。
  3. テスト: 遅い fetch で、予算内に `last_result` を書くこと。`startedAt` の食い違いを failed と判定すること。

### M-4 Netlify のクレジット見積り（6.4）がチラシの読み取り時間を反映しておらず、上限まで使うと無料枠（300/月）を超える
- 場所: 設計書 6.4 の表（scan は 1 回約 15 秒で計算）、16 章 #1（チラシは 16384 トークンで 40 秒前後）、`SCAN_DAILY_LIMIT`（100）
- 内容: チラシは 1 枚につき 2 回読み、1 回あたり 30〜45 秒かかる（Gemini を待つ時間も課金対象）。家族の上限 100 回/日をチラシで使い切ると、3,000 回 × 約 40 秒 × 1GB ≒ 120,000 GB 秒 ≒ 33 GB 時 ≒ **約 330 クレジット/月**になる。これはデプロイなしでも無料枠を超える。超えると Free プランではアカウント内の全サイトが止まり、daily-job も止まるので、7 日後には Supabase も停止しうる。通常の利用では起きないが、6.4 の「最大 約 120〜125」という前提はもう成り立たない。
- 修正案: (a) 6.4 を「scan はチラシ 40 秒・値札 15 秒」で計算し直す。(b) 上限の数え方を時間ベースに近づける。例: `scan_reserve` でチラシを 2 回分と数える、またはチラシ用の上限を別に設ける（例: チラシ 30 回/日）。もしくは `SCAN_DAILY_LIMIT` の既定を 60 程度に下げる。(c) scan のログに `ms` が出ているので、月 1 回の使用量確認の手順（README）に「Functions の実行時間」を加える。

---

## 2. 軽微

### L-1 同じ tag（`sale-digest`）で前日の通知を置き換えると、今日の通知が音も振動もなく届く
- 場所: `public/sw.js` 27〜33 行
- 内容: Chrome では、同じ tag の通知を置き換えると `renotify: true` がない限り知らせない。前日の通知を消さずに残している人には、毎朝の通知が鳴らない。
- 修正案: tag が `sale-digest` のときは `renotify: true` を付ける（テスト通知の `test` も同様にしてよい）。

### L-2 `register_push_subscription` は endpoint が分かれば他人・他家族の購読を自分の家族に付け替えられる
- 場所: `0003_push.sql` 49〜54 行（`on conflict (endpoint) do update set user_id = excluded.user_id, family_id = excluded.family_id, p256dh…`）
- 内容: 「同じ端末を別ユーザーが使った場合の付け替え」のための処理だが、endpoint（推測できない URL）を知っている人なら誰でも、他人の購読の宛先家族や鍵を書き換えられる。endpoint が秘密である前提なので実害は小さい。
- 修正案: 既存の行の `user_id` が違う場合は、`p256dh` と `auth` の両方が一致したときだけ付け替える（同じ端末なら購読の鍵は同じ。鍵を持っていることが端末を持っている証明になる）。一致しなければ 42501 にする。`push_check.sql` に「B が A の endpoint を別の鍵で登録しようとすると拒否される」ケースを追加する。

### L-3 救済が成功すると、JSON が完結していても「出力が切れた」扱いになる
- 場所: `public/js/lib/scan-parse.js` 195〜198 行（`cut = true`）
- 内容: `JSON.parse` が失敗する原因は、出力が切れた場合だけではない。モデルが JSON の後に説明文を付けた場合や、前置きの文がある場合（デモの `sample` では起こりうる）にも失敗する。その場合 `salvageJson` は `complete: true` を返すが、「出力が長すぎて途中で切れた」という誤った警告が出て、`truncated: true` になる。
- 修正案: `cut = Boolean(truncated) || !s.complete` にする。テストを追加する。

### L-4 逆方向の image_kind のずれ（チラシモードで値札を読んだ場合）を扱っていない
- 場所: `scan-parse.js`（チラシモードでは `isSale` を常に true にする）、`views/scan.js`
- 内容: チラシモードで値札の写真を読むと、通常価格の値札も期間が空のセールとして並ぶ。確認画面では「チラシ期間を入力してください」で止まり、理由が分かりにくい。
- 修正案: `mode === 'flyer' && imageKind === 'price_tag'` のときは、warnings に「値札・POP の画像のようです。通常価格は『値札・POP』で読み取ってください」を入れる。または値札モードと対称に [値札で読み直す] の案内を出す。

### L-5 ブランドがある・ないの違いで、上下の重なりがまとめられず、`duplicate_suspect` も付かない
- 場所: `public/js/lib/flyer.js` `itemIdentity`（`nameKey(name, brand)`）
- 内容: 上半分では「明治 おいしい牛乳」（brand=明治）、下半分では「おいしい牛乳」（brand=null）と読まれると、キーが違うので別の品目として両方が「登録する」のまま残る（保存時は `prices_sale_uq` の `on conflict` で 1 件になるが、商品がブランドの有無で 2 つ作られうる）。
- 修正案: `duplicate_suspect` の判定（`similar`）には、ブランドを除いた `nameKey(name)`＋内容量も使う。統合は今のまま（同じ価格かつ完全一致のときだけ）でよい。

### L-6 確認画面のチラシ期間（ヘッダ）は、開始 > 終了や 62 日超をその場で検証しない
- 場所: `views/scan-review.js` の `onPeriod`
- 内容: 誤った期間が連動している全品目に反映され、登録時に品目ごとのエラーとして大量に出る。
- 修正案: `onPeriod` で `start > end` と `diffDays > 62` をチェックし、`periodError` に出して品目には反映しない。

### L-7 `mark_sales_seen` はサーバーの `now()` で既読にするので、一覧を読み込んだ後に登録されたセールを見ないまま既読になる
- 場所: `views/sales.js` 110〜115 行、`0001_init.sql` の `mark_sales_seen`
- 内容: 起動時（または 5 分ごとの再読み込み）の後に家族が登録したセールは、S10 を開いた時点の一覧には無いが、`now()` で既読になるのでバッジが出ないまま終わる。
- 修正案: クライアントが表示したセールの `created_at` の最大値を渡し、`last_seen_sales_at = greatest(last_seen_sales_at, least(now(), p_seen_at))` にする（引数ありの RPC を 0003 に追加。互換のため引数なし版も残す）。あるいは S10 を開いたときに `prices` を読み直してから既読にする。

### L-8 push-test にサーバー側の回数制限がない
- 場所: `netlify/lib/push-test-handler.mjs`、設計書 4.5（「クライアント側の 30 秒クールダウンのみ」）
- 内容: 家族内の利用なので設計どおりだが、スクリプトで連打すると 1 回 1〜2 GB 秒ずつクレジットを消費し、FCM 側でも送信を絞られうる。
- 修正案: 費用はほぼ 0 なので、ユーザーごとに直近の実行時刻を記録して 30 秒以内は 429 を返すようにするとよい（`push_subscriptions` に `last_test_at` を置き、RPC で更新する等）。対応しない場合は現状のままでもよい。

### L-9 デモ: 4 枚に達した後も「サンプルのチラシ（下半分）を追加」が押せ、読み取り済みの結果が 1 枚目で上書きされる
- 場所: `views/scan.js` の `renderUnavailable`（`parts >= MAX_FLYER_PARTS` の場合を考慮していない）と `acceptFlyer`（上限に達していると `saveReview` で上書きする）
- 内容: 本番の [読み取る] は `updateButton` で無効になるが、サンプルのボタンは無効にならない。`acceptFlyer` 自体にも、上限に達しているときに既存のドラフトを捨ててしまう処理が残っている。
- 修正案: `acceptFlyer` では、ドラフトがあり上限に達している場合は何もせず「写真は 4 枚までです」と知らせる。サンプルのボタンも上限で無効にする。

### L-10 `notificationclick` で `focus()` が例外を出すと、どの画面も開かない
- 場所: `public/sw.js` 41〜53 行
- 内容: `c.focus()` が `InvalidAccessError` 等で reject すると、`waitUntil` の Promise 全体が失敗し、`openWindow` まで進まない。
- 修正案: `focus()` を try/catch で囲み、失敗したら次のクライアントを試すか `openWindow(url)` に進む。

### L-11 `sendWebPush` は暗号化の予期しない例外もすべて「gone」（購読を削除）にしている
- 場所: `netlify/lib/webpush.mjs` 160〜164 行
- 内容: 鍵が壊れている場合を想定しているが、WebCrypto の一時的な不具合やコードの不具合でも、家族全員の購読が削除されてしまう。
- 修正案: `b64urlToBytes` と ua 公開鍵の `importKey` の失敗（＝鍵が不正）だけを gone にし、それ以外の例外は `failed`（`error: 'ENCRYPT'`）にする。

### L-12 `FEATURES` に `flyer` が無い構成でも、値札モードの警告やエラーで「『チラシ』を選んで」と案内する
- 場所: `scan-parse.js` の `FLYER_IN_TAG_WARNING`、`scan-errors.js` の `FLYER_IN_TAG_MODE`
- 内容: P2 の構成（`['scan']`）に戻したときや、`flyer` を外したときに、存在しないボタンを案内することになる。`showError` 側では `flyerEnabled` を見ているが、文言そのものは出てしまう。
- 修正案: ビュー側で `flyerEnabled` が false なら、警告を「チラシは品目が多いため値札・POP では読み切れません。手入力してください」に差し替える。

### L-13 チラシの読み取りが `GEMINI_TIMEOUT` になると救済できない（16 章の未確認事項）
- 場所: `netlify/lib/gemini.mjs`（`DEFAULT_TIMEOUT_MS` 45 秒、`MAX_OUTPUT_TOKENS` 16384）
- 内容: 16 章で認識済み。Flash Lite で 16384 トークンを出すと 40 秒前後かかり、thinking の分を足すとタイムアウトに近い。タイムアウトすると 1 回分を消費して 0 件になる。
- 修正案（実機確認の後）: チラシモードだけ thinking を `minimal`（またはなし）にして出力にトークンを回す。それでも足りなければ `streamGenerateContent` で途中まで受け取り、`salvageJson` に渡す。10.3 の手動確認に「60 品目のチラシの所要時間」を加える。

---

## 3. 設計書 [P3] との整合（16 章を含む）

- 16 章の判断 #1〜#16 は、いずれも実装と一致している。#8（Push 1 件の一時的な失敗で ok を落とさない）は妥当だが、401/403 だけは設定の不備なので、ok を落とすべき（M-1）。
- 4.6 手順 6 の「起動から 20 秒を過ぎたら新しい送信を始めない」は実装されているが、全体の 30 秒は保証されない（M-3）。
- 6.6 にはログアウト時の購読の扱いが書かれていない（M-2）。
- 6.4 のクレジット見積りは P3 のチラシを反映していない（M-4）。
- S10 の「最安」（16 章 #12）、未読の判定（#11）、停止監視の判定順（#10）は、テストとコードの両方で設計どおりであることを確認した。

## 4. テストの抜け

| # | 抜けている検証 | 追加先 |
|---|---|---|
| T-1 | `salvageJson` の境界: エスケープした引用符、文字列中の括弧、前置きの文とフェンス、`complete:true` のときに `truncated` を立てないこと（L-3）、トップレベルが配列のとき | `tests/flyer.test.mjs` |
| T-2 | `sw.js` の動作（静的検査だけで、動かしていない）: `safeUrl`（`//evil`・`https:`・`javascript:` の拒否）、壊れたペイロードのときのフォールバック、`focus` が失敗したとき（L-10）。`self` をモックして import すればテストできる | 新規 `tests/sw.test.mjs` |
| T-3 | `push.js` の `enable/resync/disable`（鍵が違う既存の購読、M-1）とログアウト時の解除（M-2） | `tests/push-client.test.mjs` |
| T-4 | `runSaleNotify`: 送信期限を過ぎた後の打ち切り、参照の失敗（確保した後）、401/403、ペイロードが上限を超えたとき、`IN_CHUNK` を超える件数での分割 | `tests/daily-job-handler.test.mjs` |
| T-5 | daily-job 全体の時間予算（遅い fetch でも `last_result` を書くこと）、`last_result.startedAt` と `last_run_at` の食い違いの判定（M-3） | 同上・`tests/sale.test.mjs` |
| T-6 | `register_push_subscription` で、別ユーザー・別家族が同じ endpoint を登録する場合（L-2）、11 台目の登録で最も古い購読が消えること | `supabase/checks/push_check.sql` |
| T-7 | `mergeFlyerResults`: ブランドの有無だけが違う重なり（L-5）、2 枚目にだけ期間がある場合に 1 枚目の品目へ期間が引き継がれること（既存テストは片方向のみ） | `tests/flyer.test.mjs` |
| T-8 | S08 のチラシの流れ（1 枚目 → 2 枚目 → 確認、4 枚の上限、サンプルでの上書き L-9）。今は lib のテストだけで、ビューのテストがない | `scripts/demo-screenshots.mjs` か DOM のモックを使ったテスト |
| T-9 | `saleListRows`・`unseenCount` を JST の日付境界（14:59Z と 15:00Z の `todayJst`）で呼ぶ統合テスト（今は日付文字列を直接渡している） | `tests/sale.test.mjs` |
