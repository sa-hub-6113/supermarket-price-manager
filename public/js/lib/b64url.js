// base64url ⇔ Uint8Array（atob/btoa ベース。Buffer 不使用。ブラウザと Node 22 で共用）

const B64URL_RE = /^[A-Za-z0-9_-]*$/;

/** Uint8Array → base64url（パディングなし） */
export function bytesToB64url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) {
    s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url（パディングあり・なし）→ Uint8Array。不正な文字列は TypeError */
export function b64urlToBytes(str) {
  const s = String(str ?? '').replace(/=+$/, '');
  if (!B64URL_RE.test(s) || s.length % 4 === 1) throw new TypeError('invalid base64url');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** base64url として妥当で、デコード後のバイト数が n か */
export function isB64urlOfLength(str, n) {
  try {
    return b64urlToBytes(str).length === n;
  } catch {
    return false;
  }
}
