import type { Env } from './types.ts';
import { dailyRetireCheck, syncCatalog } from './catalog.ts';
import { getSetting } from './settings.ts';
import type { FetchFn } from './providers/index.ts';

/**
 * Napi futás. A kivezetési jelzések (30/14/7/1 nap) minden nap a tárolt dátumokból készülnek, hálózat nélkül.
 * A szolgáltatói modell-listák és árak lekérése ritkább: `sync_interval_days` (alapérték 7), és nem tölti a teljes választólistát
 * (azt a kézi "Katalógus frissítése" gomb teszi).
 */
export async function checkModelHealth(env: Env, fetchFn?: FetchFn, force = false) {
  const days = Math.max(1, parseInt(await getSetting(env, 'sync_interval_days', '7'), 10) || 7);
  const last = parseInt(await getSetting(env, 'last_sync_at', '0'), 10) || 0;
  const due = force || Date.now() - last >= days * 86400000 - 3600000;
  if (due) {
    const r = await syncCatalog(env, fetchFn, Date.now(), false);
    return { checked: r.models, gone: [] as string[], result: r, synced: true };
  }
  const warnings = await dailyRetireCheck(env);
  return { checked: 0, gone: [] as string[], result: null, synced: false, warnings };
}

/** Régi használati sorok törlése a megőrzési idő után. */
export async function purgeOld(env: Env): Promise<void> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'retention_days'").first<{ value: string }>();
  const days = parseInt(r?.value ?? '395', 10) || 395;
  await env.DB.prepare('DELETE FROM usage_log WHERE ts < ?').bind(Date.now() - days * 86400000).run();
  await env.DB.prepare('DELETE FROM chat_chains WHERE created_at < ?').bind(Date.now() - 2 * 86400000).run();
  await env.DB.prepare('DELETE FROM refine_chains WHERE created_at < ?').bind(Date.now() - 30 * 86400000).run();
}
