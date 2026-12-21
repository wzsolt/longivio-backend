import type { Env, ProviderRow } from './types.ts';
import { decryptSecret } from './crypto.ts';
import { extraHeadersFor, listModels, type FetchFn } from './providers/index.ts';
import { raiseAlert } from './settings.ts';

/**
 * Napi ellenőrzés: a beállított modellek léteznek-e még a szolgáltató modell-listájában.
 * Ha egy modell eltűnt, megjelöli, és riaszt, még mielőtt egy felhasználó hibát látna.
 */
export async function checkModelHealth(env: Env, fetchFn?: FetchFn): Promise<{ checked: number; gone: string[] }> {
  const providers = await env.DB.prepare('SELECT * FROM providers WHERE enabled = 1 AND key_enc IS NOT NULL').all<ProviderRow>();
  const gone: string[] = [];
  let checked = 0;
  for (const p of providers.results) {
    let names: string[];
    try {
      const key = await decryptSecret(p.key_enc!, env.MASTER_KEY);
      names = await listModels({ kind: p.kind, baseUrl: p.base_url, apiKey: key, extraHeaders: extraHeadersFor(p.id) }, fetchFn);
    } catch (e) {
      await raiseAlert(env, 'health_check_failed', `${p.id}: a modell-lista lekérése nem sikerült (${(e as Error).message.slice(0, 120)})`);
      continue;
    }
    if (names.length === 0) continue; // üres lista: nem döntünk belőle
    const models = await env.DB.prepare("SELECT id, model FROM models WHERE provider_id = ? AND status = 'ok'").bind(p.id).all<{ id: number; model: string }>();
    for (const m of models.results) {
      checked++;
      if (!names.includes(m.model)) {
        await env.DB.prepare("UPDATE models SET status = 'gone', status_detail = 'nem szerepel a szolgáltató modell-listájában', last_checked_at = ? WHERE id = ?")
          .bind(Date.now(), m.id).run();
        gone.push(`${p.id}/${m.model}`);
        await raiseAlert(env, 'model_gone', `${p.id}/${m.model} már nem szerepel a szolgáltató modell-listájában; a proxy kihagyja, a tartalék-sorrend szerint a következő modell dolgozik.`);
      } else {
        await env.DB.prepare('UPDATE models SET last_checked_at = ? WHERE id = ?').bind(Date.now(), m.id).run();
      }
    }
  }
  return { checked, gone };
}

/** Régi használati sorok törlése a megőrzési idő után. */
export async function purgeOld(env: Env): Promise<void> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'retention_days'").first<{ value: string }>();
  const days = parseInt(r?.value ?? '395', 10) || 395;
  await env.DB.prepare('DELETE FROM usage_log WHERE ts < ?').bind(Date.now() - days * 86400000).run();
}
