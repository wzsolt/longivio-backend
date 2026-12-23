import type { Env } from './types.ts';
import { handleApp } from './app.ts';
import { handleAdmin } from './admin.ts';
import { checkModelHealth, purgeOld } from './health.ts';
import { errorJson } from './util.ts';
import { selfTestTick } from './selftest.ts';
import { verifyAdmin } from './auth.ts';
import { ADMIN_ASSETS } from './admin-assets.ts';

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // A nyilvános app-cím csak az app API-t szolgálja ki; az admin és minden más útvonal itt nem létezik.
    if (url.hostname === 'ai.longivio.app' && !url.pathname.startsWith('/v1/') && url.pathname !== '/healthz') return errorJson(404, 'not_found', 'ismeretlen útvonal');
    if (url.pathname.startsWith('/admin/api/')) return handleAdmin(req, env, url);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      if (!(await verifyAdmin(req, env))) return errorJson(401, 'unauthorized', 'nincs jogosultság');
      const a = ADMIN_ASSETS[url.pathname === '/admin' || url.pathname === '/admin/' ? '/admin/index.html' : url.pathname];
      return a ? new Response(a.body, { headers: { 'content-type': a.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }) : errorJson(404, 'not_found', 'ismeretlen útvonal');
    }
    if (url.pathname === '/') return new Response(null, { status: 302, headers: { location: '/admin/', 'cache-control': 'no-store' } });
    if (url.pathname.startsWith('/v1/')) return handleApp(req, env, url, ctx);
    if (url.pathname === '/apple/notify') return errorJson(501, 'not_implemented', 'App Store Server Notifications V2: később');
    if (url.pathname === '/healthz') return new Response('ok');
    return errorJson(404, 'not_found', 'ismeretlen útvonal');
  },
  async scheduled(e: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (e.cron === '* * * * *') { ctx.waitUntil(selfTestTick(env)); return; }   // ideiglenes CPU-mérés
    ctx.waitUntil((async () => { await checkModelHealth(env); await purgeOld(env); })());
  },
} satisfies ExportedHandler<Env>;
