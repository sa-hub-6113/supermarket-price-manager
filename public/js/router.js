// ハッシュルーティング（#/products/:id?x=y）

/** '#/products/abc?x=1' → { path: '/products/abc', query: { x: '1' } } */
export function parseHash(hash) {
  const s = String(hash || '').replace(/^#/, '') || '/';
  const [pathPart, qs = ''] = s.split('?');
  const path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const query = Object.fromEntries(new URLSearchParams(qs));
  return { path: path.length > 1 ? path.replace(/\/+$/, '') : path, query };
}

/** パターン '/products/:id' と path を照合。一致すれば params、しなければ null */
export function matchRoute(pattern, path) {
  const ps = pattern.split('/').filter(Boolean);
  const xs = path.split('/').filter(Boolean);
  if (ps.length !== xs.length) return null;
  const params = {};
  for (let i = 0; i < ps.length; i++) {
    if (ps[i].startsWith(':')) {
      try {
        params[ps[i].slice(1)] = decodeURIComponent(xs[i]);
      } catch {
        return null;
      }
    } else if (ps[i] !== xs[i]) return null;
  }
  return params;
}

/**
 * @param {{routes: {pattern:string, view:()=>Promise<{render:Function}>, auth?:'none'|'session'|'member'}[],
 *          container: HTMLElement, guard: (route, location)=>Promise<string|null>, onRoute?: (location)=>void, ctx: object}} opts
 */
export function createRouter({ routes, container, guard, onRoute, ctx, notFound = '#/products' }) {
  let cleanup = null;
  let seq = 0;
  let current = null;

  async function handle() {
    const my = ++seq;
    const loc = parseHash(location.hash);
    let route = null;
    let params = null;
    for (const r of routes) {
      params = matchRoute(r.pattern, loc.path);
      if (params) {
        route = r;
        break;
      }
    }
    if (!route) {
      location.replace(notFound);
      return;
    }
    const redirect = await guard(route, loc);
    if (my !== seq) return;
    if (redirect && redirect !== location.hash) {
      location.replace(redirect);
      return;
    }
    const mod = await route.view();
    if (my !== seq) return;
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {
        /* ignore */
      }
    }
    cleanup = null;
    while (container.firstChild) container.removeChild(container.firstChild);
    current = route;
    onRoute?.(loc, route);
    window.scrollTo(0, 0);
    cleanup = mod.render(container, { ...loc.query, ...params }, ctx) || null;
  }

  return {
    start() {
      window.addEventListener('hashchange', handle);
      return handle();
    },
    refresh: handle,
    /** 表示中のルート定義 */
    current: () => current,
  };
}
