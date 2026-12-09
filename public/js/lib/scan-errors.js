// 画像読み取りのエラーコードと利用者向け文言（設計書 4.3）。純粋データ・関数。

export const SCAN_MESSAGES = {
  INVALID_INPUT: '画像を読み込めませんでした。撮り直してください',
  UNAUTHENTICATED: '再ログインしてください',
  NOT_MEMBER: '権限がありません',
  IMAGE_UNREADABLE: '値札・チラシとして読み取れませんでした',
  DAILY_LIMIT: '今日の読み取り回数を使い切りました。手入力で登録してください',
  GEMINI_QUOTA_EXHAUSTED: '今日の読み取り回数を使い切りました。手入力で登録してください',
  FLYER_DAILY_LIMIT: '今日のチラシの読み取り回数を使い切りました。値札・POP の読み取りと手入力は使えます',
  PUSH_TEST_COOLDOWN: 'テスト通知は 30 秒に 1 回までです。少し待ってから送ってください',
  GEMINI_RATE_LIMITED: '混み合っています。1 分ほど待ってから再試行してください',
  SERVER_MISCONFIG: '設定に問題があります。管理者に連絡してください',
  GEMINI_UNAVAILABLE: '読み取りサービスが一時的に使えません',
  GEMINI_BLOCKED: '読み取れませんでした。手入力してください',
  GEMINI_TRUNCATED: '品目が多すぎて読み取りが途中で止まりました。チラシを半分ずつ撮影してください',
  FLYER_IN_TAG_MODE: 'チラシの画像のようです。「チラシ」を選んで、上下半分ずつ撮って読み取ってください',
  PARSE_ERROR: '読み取れませんでした。手入力してください',
  GEMINI_TIMEOUT: '時間内に読み取れませんでした',
  UPSTREAM_ERROR: '一時的に処理できません。しばらくしてから再試行してください',
  NETWORK: '通信できませんでした。電波の良い場所で再試行してください',
  TOO_LARGE: '画像が大きすぎます。撮り直してください',
  IMAGE_DECODE: '画像を開けませんでした。別の写真を選んでください',
  // デモ（Claude の sample 機能）
  SAMPLE_UNAVAILABLE: 'デモでは画像の読み取りを使えません',
  SAMPLE_NOT_GRANTED: 'この環境では画像の読み取りが許可されていません',
  SAMPLE_RATE_LIMITED: '読み取りの回数制限に達しました。しばらく時間をおいてください',
  SAMPLE_NO_IMAGES: 'この環境では画像を送れないため、読み取りを使えません',
  SAMPLE_FAILED: '読み取れませんでした。手入力してください',
  INTERNAL: 'エラーが発生しました',
};

/** 再試行ボタンを出さず手入力へ誘導するコード */
export const NO_RETRY_CODES = new Set([
  'DAILY_LIMIT', 'GEMINI_QUOTA_EXHAUSTED', 'FLYER_DAILY_LIMIT', 'SERVER_MISCONFIG', 'NOT_MEMBER', 'UNAUTHENTICATED',
  'SAMPLE_UNAVAILABLE', 'SAMPLE_NOT_GRANTED', 'SAMPLE_RATE_LIMITED', 'SAMPLE_NO_IMAGES',
  // 同じ写真・同じモードで読み直しても同じ結果になる（チラシモードでの読み直しを案内する）
  'FLYER_IN_TAG_MODE',
]);

/** 回数を使い切った扱いにするコード（残り 0 として保存し、リセットまで [読み取る] を無効化） */
export const EXHAUSTED_CODES = new Set(['DAILY_LIMIT', 'GEMINI_QUOTA_EXHAUSTED', 'FLYER_DAILY_LIMIT']);

export class ScanError extends Error {
  /**
   * @param {string} code
   * @param {{message?:string, status?:number, usage?:object|null, retryAfter?:number|null}} [o]
   */
  constructor(code, { message, status = 0, usage = null, retryAfter = null } = {}) {
    super(message || SCAN_MESSAGES[code] || SCAN_MESSAGES.INTERNAL);
    this.name = 'ScanError';
    this.code = code;
    this.status = status;
    this.usage = usage;
    this.retryAfter = retryAfter;
    this.userMessage = this.message;
    this.retryable = !NO_RETRY_CODES.has(code);
  }
}
