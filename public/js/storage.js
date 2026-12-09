// localStorage / sessionStorage の安全なラッパ。
// 使えない環境（プライベートモード・サンドボックス化された iframe 等）や例外時はメモリに保存する。

/**
 * @param {'local'|'session'} kind
 * @param {{prefix?:string, backend?:Storage|null}} [o] backend はテスト用
 */
export function createStore(kind = 'local', { prefix = '', backend } = {}) {
  const memory = new Map();
  let store = backend;
  if (store === undefined) {
    try {
      store = kind === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
      const probe = `${prefix}__probe__`;
      store.setItem(probe, '1');
      store.removeItem(probe);
    } catch {
      store = null;
    }
  }
  const k = (key) => `${prefix}${key}`;
  let writeFailed = false;
  return {
    /** 永続化できているか（false ならメモリのみ。書き込みに一度でも失敗したら false） */
    get persistent() {
      return Boolean(store) && !writeFailed;
    },
    getRaw(key) {
      // setItem だけが失敗した場合（容量超過など）はメモリの値が最新（レビュー P2 M-5）
      if (memory.has(k(key))) return memory.get(k(key));
      if (store) {
        try {
          return store.getItem(k(key));
        } catch {
          /* メモリへ */
        }
      }
      return null;
    },
    setRaw(key, value) {
      if (store) {
        try {
          store.setItem(k(key), value);
          memory.delete(k(key));
          return true;
        } catch {
          /* 容量超過などはメモリへ */
          writeFailed = true;
        }
      }
      memory.set(k(key), value);
      return false;
    },
    get(key) {
      const raw = this.getRaw(key);
      if (raw === null || raw === undefined) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    set(key, value) {
      return this.setRaw(key, JSON.stringify(value));
    },
    remove(key) {
      memory.delete(k(key));
      if (store) {
        try {
          store.removeItem(k(key));
        } catch {
          /* ignore */
        }
      }
    },
  };
}
