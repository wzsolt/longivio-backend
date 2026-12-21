import type { Env } from './types.ts';
import { handleApp } from './app.ts';
import { handleAdmin } from './admin.ts';
import { checkModelHealth, purgeOld } from './health.ts';
import { errorJson } from './util.ts';

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/admin/api/')) return handleAdmin(req, env, url);
    if (url.pathname.startsWith('/v1/')) return handleApp(req, env, url, ctx);
    if (url.pathname === '/apple/notify') return errorJson(501, 'not_implemented', 'App Store Server Notifications V2: 3. fázis');
    if (url.pathname === '/healthz') return new Response('ok');
    return errorJson(404, 'not_found', 'ismeretlen útvonal');
  },
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil((async () => { await checkModelHealth(env); await purgeOld(env); })());
  },
} satisfies ExportedHandler<Env>;
