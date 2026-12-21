import type { Env } from './types.ts';
import { syncCatalog } from './catalog.ts';
import type { FetchFn } from './providers/index.ts';

/** Napi ellenőrzés: katalógus-szinkron (modellek, árak, kivezetések) + előzetes riasztások. */
export async function checkModelHealth(env: Env, fetchFn?: FetchFn) {
  const r = await syncCatalog(env, fetchFn);
  return { checked: r.models, gone: [] as string[], result: r };
}

/** Régi használati sorok törlése a megőrzési idő után. */
export async function purgeOld(env: Env): Promise<void> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'retention_days'").first<{ value: string }>();
  const days = parseInt(r?.value ?? '395', 10) || 395;
  await env.DB.prepare('DELETE FROM usage_log WHERE ts < ?').bind(Date.now() - days * 86400000).run();
}
