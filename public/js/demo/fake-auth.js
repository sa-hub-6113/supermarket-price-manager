// デモ版の認証: 常にログイン済みのデモユーザー（家族「デモ家族」の owner）。通信はしない。
export function createFakeAuth({ user }) {
  const session = {
    access_token: 'demo',
    refresh_token: 'demo',
    expires_at: 4102444800, // 2100-01-01
    user: { id: user.id, email: user.email },
  };
  return {
    getSession: () => session,
    saveSession() {},
    clearSession() {},
    onSignedOut: () => () => {},
    async sendLoginEmail() {
      return { ok: false, message: 'デモ版ではログインメールは送れません' };
    },
    consumeRedirect: () => ({ handled: false, error: null }),
    async getAccessToken() {
      return session.access_token;
    },
    async signOut() {},
  };
}
