// base64url ⇔ Uint8Array（Functions 用。実装はブラウザと共用の public/js/lib/b64url.js。Buffer 不使用）
import { bytesToB64url, b64urlToBytes, isB64urlOfLength } from '../../public/js/lib/b64url.js';

export { bytesToB64url, b64urlToBytes, isB64urlOfLength };

/** 文字列 → UTF-8 → base64url（JWT のヘッダ・クレーム用） */
export function utf8ToB64url(s) {
  return bytesToB64url(new TextEncoder().encode(String(s)));
}
