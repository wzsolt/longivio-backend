import type { Env, ProviderConfig, ProviderRow } from './types.ts';
import { decryptSecret } from './crypto.ts';
import { getJson, type FetchFn } from './providers/http.ts';
import { extraHeadersFor, listModels } from './providers/index.ts';
import { getSetting, raiseAlert, setSetting } from './settings.ts';

export interface RichModel {
  id: string; display?: string;
  price_in?: number; price_out?: number;      // USD / 1M token
  retires_at?: number;                         // ms
  lifecycle?: 'active' | 'deprecated' | 'retired';
  source: string;                              // honnan jött az információ
}

const DAY = 86400000;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const dateToMs = (s?: string | null): number | undefined => {
  if (!s) return undefined;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T23:59:59Z' : s);
  return Number.isFinite(t) ? t : undefined;
};

/** Szolgáltatónkénti modell-lista a legtöbb elérhető információval (első kézből, ha az API adja). */
export async function listRich(cfg: ProviderConfig, providerId: string, fetchFn: FetchFn): Promise<RichModel[]> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  if (cfg.kind === 'anthropic') {
    const out: RichModel[] = [];
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const qs = `limit=1000&lifecycle[]=active&lifecycle[]=deprecated&lifecycle[]=retired${after ? `&after_id=${after}` : ''}`;
      let json: any;
      try {
        json = await getJson(fetchFn, `${base}/v1/models?${qs}`, { 'x-api-key': cfg.apiKey, 'anthropic-version': '2026-10-21' });
      } catch {
        json = await getJson(fetchFn, `${base}/v1/models?limit=1000`, { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' });
      }
      for (const m of json?.data ?? []) {
        out.push({ id: String(m.id), display: m.display_name, lifecycle: m.lifecycle, retires_at: dateToMs(m.retires_at), source: 'anthropic_api' });
      }
      if (!json?.has_more || !json?.last_id) break;
      after = json.last_id;
    }
    return out;
  }
  if (providerId === 'openrouter' || /openrouter\.ai/.test(cfg.baseUrl)) {
    const json = await getJson(fetchFn, `${base}/models`, { authorization: `Bearer ${cfg.apiKey}` });
    return (json?.data ?? []).map((m: any): RichModel => {
      const pi = parseFloat(m?.pricing?.prompt), po = parseFloat(m?.pricing?.completion);
      const ok = Number.isFinite(pi) && Number.isFinite(po) && pi >= 0 && po >= 0; // -1: dinamikus router
      return { id: String(m.id), display: m.name, price_in: ok ? r6(pi * 1e6) : undefined, price_out: ok ? r6(po * 1e6) : undefined,
        retires_at: dateToMs(m.expiration_date), source: 'openrouter' };
    });
  }
  return (await listModels(cfg, fetchFn)).map((id) => ({ id, source: 'provider_list' }));
}

/** A LiteLLM-katalógus (közösségi) egyetlen bejegyzésének kinyerése szövegből, teljes JSON-feldolgozás nélkül (CPU-kímélő). */
export function extractLiteLLM(text: string, key: string): Record<string, any> | null {
  const needle = `"${key}":`;
  let from = 0;
  for (;;) {
    const i = text.indexOf(needle, from);
    if (i < 0) return null;
    const prev = text[i - 1];
    let k = i + needle.length;
    while (text[k] === ' ' || text[k] === '\n' || text[k] === '\t') k++;
    if ((i === 0 || prev === ' ' || prev === '\n' || prev === '\t' || prev === '{' || prev === ',') && text[k] === '{') {
      let depth = 0, inStr = false;
      for (let j = k; j < text.length; j++) {
        const c = text[j];
        if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          try { return JSON.parse(text.slice(k, j + 1)); } catch { return null; }
        }
      }
      return null;
    }
    from = i + 1;
  }
}

export function litellmKeys(kind: string, providerId: string, model: string): string[] {
  if (kind === 'gemini') return [`gemini/${model}`, model];
  if (providerId === 'openrouter') return [`openrouter/${model}`];
  return [model];
}

export interface SyncResult { providers: number; models: number; listed: number; updated: string[]; warnings: string[]; errors: string[]; }

/**
 * Napi szinkron: modell-listák, árak és kivezetési dátumok frissítése, kivezetés előzetes jelzése, tartalék-ellenőrzés.
 * Adatforrások: Anthropic (modell-API: lifecycle, retires_at), OpenRouter (modell-API: ár, expiration_date),
 * OpenAI és Gemini (a modell-lista csak azonosítókat ad; ár és kivezetés a LiteLLM közösségi katalógusból).
 */
export async function syncCatalog(env: Env, fetchFn: FetchFn = fetch, nowMs = Date.now(), full = true): Promise<SyncResult> {
  const res: SyncResult = { providers: 0, models: 0, listed: 0, updated: [], warnings: [], errors: [] };
  const providers = (await env.DB.prepare('SELECT * FROM providers WHERE enabled = 1 AND key_enc IS NOT NULL').all<ProviderRow>()).results;
  const configured = (await env.DB.prepare('SELECT * FROM models').all<any>()).results;
  const rich = new Map<string, Map<string, RichModel>>();
  let litellm: string | null = null;

  for (const p of providers) {
    res.providers++;
    let list: RichModel[];
    try {
      const key = await decryptSecret(p.key_enc!, env.MASTER_KEY);
      list = await listRich({ kind: p.kind, baseUrl: p.base_url, apiKey: key, extraHeaders: extraHeadersFor(p.id) }, p.id, fetchFn);
    } catch (e) {
      res.errors.push(`${p.id}: ${(e as Error).message.slice(0, 120)}`);
      await raiseAlert(env, 'health_check_failed', `${p.id}: a modell-lista lekérése nem sikerült (${(e as Error).message.slice(0, 120)})`);
      continue;
    }
    if (list.length === 0) continue;
    res.listed += list.length;
    rich.set(p.id, new Map(list.map((m) => [m.id, m])));
    // katalógus a választólistához (csak kézi frissítéskor: az ütemezett futás nem tölti a teljes listát)
    if (full) await env.DB.batch(list.slice(0, 1500).map((m) => env.DB.prepare(
      `INSERT INTO catalog (provider_id, model, display_name, price_in, price_out, retires_at, lifecycle, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, model) DO UPDATE SET display_name = excluded.display_name, price_in = excluded.price_in, price_out = excluded.price_out,
         retires_at = excluded.retires_at, lifecycle = excluded.lifecycle, seen_at = excluded.seen_at`,
    ).bind(p.id, m.id, m.display ?? null, m.price_in ?? null, m.price_out ?? null, m.retires_at ?? null, m.lifecycle ?? null, nowMs)));
    if (full) await env.DB.prepare('DELETE FROM catalog WHERE provider_id = ? AND seen_at < ?').bind(p.id, nowMs).run();
  }

  const warnDays = (await getSetting(env, 'retire_warn_days', '30,14,7,1')).split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0).sort((a, b) => b - a);

  for (const m of configured) {
    const p = providers.find((x) => x.id === m.provider_id);
    if (!p) continue;
    const list = rich.get(p.id);
    if (!list) continue;
    res.models++;
    const label = `${p.id}/${m.model}`;
    const r = list.get(m.model);
    if (!r) {
      if (m.status === 'ok') {
        await env.DB.prepare("UPDATE models SET status = 'gone', status_detail = 'nem szerepel a szolgáltató modell-listájában', last_checked_at = ? WHERE id = ?").bind(nowMs, m.id).run();
        await raiseAlert(env, 'model_gone', `${label} már nem szerepel a szolgáltató modell-listájában; a proxy kihagyja, a tartalék-sorrend szerint a következő modell dolgozik.`);
      }
      continue;
    }
    let price_in = r.price_in, price_out = r.price_out, priceSource = r.source === 'openrouter' ? 'openrouter' : undefined;
    let retires = r.retires_at, retireSource = retiresSource(r);
    let lifecycle = r.lifecycle;
    // Közösségi katalógus: ár és kivezetési dátum, ahol az API nem adja
    if ((price_in == null || retires == null) && ['openai', 'gemini', 'anthropic', 'compat'].includes(p.kind)) {
      if (litellm === null) {
        try {
          const rr = await fetchFn(await getSetting(env, 'litellm_url', ''));
          litellm = rr.ok ? await rr.text() : '';
          if (!rr.ok) res.errors.push(`litellm: HTTP ${rr.status}`);
        } catch (e) { litellm = ''; res.errors.push(`litellm: ${(e as Error).message.slice(0, 100)}`); }
      }
      if (litellm) {
        for (const k of litellmKeys(p.kind, p.id, m.model)) {
          const e = extractLiteLLM(litellm, k);
          if (!e) continue;
          if (price_in == null && typeof e.input_cost_per_token === 'number' && typeof e.output_cost_per_token === 'number') {
            price_in = r6(e.input_cost_per_token * 1e6); price_out = r6(e.output_cost_per_token * 1e6); priceSource = 'litellm';
          }
          if (retires == null && e.deprecation_date && r.source !== 'anthropic_api') { retires = dateToMs(e.deprecation_date); retireSource = 'litellm'; }
          break;
        }
      }
    }
    // Ár-frissítés (csak automatikus módban)
    if (m.price_mode === 'auto' && price_in != null && price_out != null) {
      const changed = Math.abs(price_in - m.price_in) > 0.005 * Math.max(m.price_in, 1e-9) || Math.abs(price_out - m.price_out) > 0.005 * Math.max(m.price_out, 1e-9);
      if (changed) {
        await env.DB.prepare('UPDATE models SET price_in = ?, price_out = ?, price_source = ?, price_updated_at = ? WHERE id = ?').bind(price_in, price_out!, priceSource!, nowMs, m.id).run();
        res.updated.push(`${label}: ${m.price_in}/${m.price_out} → ${+price_in.toFixed(4)}/${+price_out!.toFixed(4)} USD/1M`);
        if (m.price_updated_at) await raiseAlert(env, 'price_changed', `${label} ára megváltozott: ${m.price_in}/${m.price_out} → ${+price_in.toFixed(4)}/${+price_out!.toFixed(4)} USD / 1M token (be/ki). Forrás: ${priceSource}.`);
      }
    }
    await env.DB.prepare('UPDATE models SET lifecycle = ?, retires_at = ?, retire_source = ?, last_checked_at = ? WHERE id = ?')
      .bind(lifecycle ?? null, retires ?? null, retires != null ? retireSource : null, nowMs, m.id).run();
    // lejárt vagy kivezetett modell: tartósan kihagyjuk (a proxy a tartalékra vált)
    if (m.status === 'ok' && (lifecycle === 'retired' || (retires != null && retires <= nowMs))) {
      await env.DB.prepare("UPDATE models SET status = 'gone', status_detail = 'a kivezetési dátum elmúlt', last_checked_at = ? WHERE id = ?").bind(nowMs, m.id).run();
      await raiseAlert(env, 'model_gone', `${label}: a kivezetési dátum elmúlt (${new Date(retires ?? nowMs).toISOString().slice(0, 10)}), a proxy a tartalék modellre váltott.`);
      continue;
    }
    await warnRetiring(env, m, label, retires, retireSource, nowMs, warnDays, res.warnings);
  }

  // tartalék-ellenőrzés: minden feladatnak legyen legalább két egészséges, nem hamarosan kivezetett modellje
  for (const w of await routeRisks(env, nowMs)) {
    const dup = await env.DB.prepare("SELECT 1 FROM alerts WHERE kind = ? AND detail = ? AND (ts > ? OR (dismissed = 1 AND ts > ?))").bind(w.kind, w.message, nowMs - 7 * DAY, nowMs - 30 * DAY).first();
    if (!dup) await raiseAlert(env, w.kind, w.message);
    res.warnings.push(w.message);
  }
  await setSetting(env, 'last_sync_at', String(nowMs));
  await setSetting(env, 'last_sync_result', JSON.stringify({ providers: res.providers, models: res.models, updated: res.updated.length, warnings: res.warnings.length, errors: res.errors }));
  return res;
}


/** Előzetes kivezetési jelzés küszöbönként egyszer (a tárolt dátum alapján, hálózat nélkül is hívható). */
export async function warnRetiring(env: Env, m: any, label: string, retires: number | null | undefined, retireSource: string | null | undefined,
  nowMs: number, warnDays: number[], warnings: string[]): Promise<void> {
  // előzetes jelzés: küszöbönként egyszer
    if (retires != null && retires > nowMs && m.status === 'ok') {
      const days = Math.ceil((retires - nowMs) / DAY);
      const crossed = warnDays.filter((t) => days <= t);
      const tNow = crossed.length ? Math.min(...crossed) : null;
      if (tNow != null && (m.last_warned_days == null || tNow < m.last_warned_days)) {
        const used = (await env.DB.prepare('SELECT COUNT(*) AS n FROM routes WHERE model_id = ?').bind(m.id).first<{ n: number }>())?.n ?? 0;
        const msg = `${label} kivezetésre kerül ${new Date(retires).toISOString().slice(0, 10)}-án (${days} nap múlva; forrás: ${retireSource}).${used ? ' Útvonalban használatos: cseréld időben, vagy ellenőrizd a tartalékot.' : ''}`;
        await raiseAlert(env, 'retiring_soon', msg);
        await env.DB.prepare('UPDATE models SET last_warned_days = ? WHERE id = ?').bind(tNow, m.id).run();
        warnings.push(msg);
      }
    } else if (retires == null && m.last_warned_days != null) {
      await env.DB.prepare('UPDATE models SET last_warned_days = NULL WHERE id = ?').bind(m.id).run();
    }
}

/** Napi, hálózat nélküli ellenőrzés: a már tárolt kivezetési dátumok és a tartalék-kockázatok. */
export async function dailyRetireCheck(env: Env, nowMs = Date.now()): Promise<string[]> {
  const warnings: string[] = [];
  const warnDays = (await getSetting(env, 'retire_warn_days', '30,14,7,1')).split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0).sort((a, b) => b - a);
  const rows = (await env.DB.prepare("SELECT m.*, p.id AS pid FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.retires_at IS NOT NULL AND m.status = 'ok'").all<any>()).results;
  for (const m of rows) {
    const label = `${m.pid}/${m.model}`;
    if (m.retires_at <= nowMs) {
      await env.DB.prepare("UPDATE models SET status = 'gone', status_detail = 'a kivezetési dátum elmúlt', last_checked_at = ? WHERE id = ?").bind(nowMs, m.id).run();
      await raiseAlert(env, 'model_gone', `${label}: a kivezetési dátum elmúlt (${new Date(m.retires_at).toISOString().slice(0, 10)}), a proxy a tartalék modellre váltott.`);
      continue;
    }
    await warnRetiring(env, m, label, m.retires_at, m.retire_source, nowMs, warnDays, warnings);
  }
  for (const w of await routeRisks(env, nowMs)) {
    const dup = await env.DB.prepare('SELECT 1 FROM alerts WHERE kind = ? AND detail = ? AND (ts > ? OR (dismissed = 1 AND ts > ?))').bind(w.kind, w.message, nowMs - 7 * DAY, nowMs - 30 * DAY).first();
    if (!dup) await raiseAlert(env, w.kind, w.message);
    warnings.push(w.message);
  }
  return warnings;
}

function retiresSource(r: RichModel): string { return r.source === 'provider_list' ? 'litellm' : r.source; }

export interface Risk { kind: 'no_fallback' | 'no_route'; task_id: string; message: string; }

/** Feladatonként: hány használható modell van, és mennyi marad a kivezetési időszakok után. */
export async function routeRisks(env: Env, nowMs = Date.now()): Promise<Risk[]> {
  const warnDays = Math.max(...(await getSetting(env, 'retire_warn_days', '30')).split(',').map((x) => parseInt(x, 10) || 0), 1);
  const rows = (await env.DB.prepare(
    `SELECT t.id AS task_id, t.label, m.id AS model_id, m.model, m.status, m.retires_at, p.id AS provider_id, p.enabled, p.status AS pstatus, p.key_enc IS NOT NULL AS has_key
       FROM tasks t LEFT JOIN routes r ON r.task_id = t.id LEFT JOIN models m ON m.id = r.model_id LEFT JOIN providers p ON p.id = m.provider_id
      WHERE t.id != 'recipe_image' AND t.id IN (SELECT task_id FROM limits WHERE per_week > 0) ORDER BY t.id, r.position`,
  ).all<any>()).results;
  const byTask = new Map<string, any[]>();
  for (const r of rows) { if (!byTask.has(r.task_id)) byTask.set(r.task_id, []); if (r.model_id) byTask.get(r.task_id)!.push(r); }
  const risks: Risk[] = [];
  for (const [task, list] of byTask) {
    const usable = list.filter((m) => m.status === 'ok' && m.enabled && m.has_key && m.pstatus === 'ok');
    const stable = usable.filter((m) => !m.retires_at || m.retires_at > nowMs + warnDays * DAY);
    const label = rows.find((r) => r.task_id === task)?.label ?? task;
    if (usable.length === 0) risks.push({ kind: 'no_route', task_id: task, message: `${label}: nincs használható modell, a feladat jelenleg nem fut.` });
    else if (usable.length < 2) risks.push({ kind: 'no_fallback', task_id: task, message: `${label}: nincs tartalék modell (csak ${usable[0].provider_id}/${usable[0].model}). Vegyél fel egy másodikat, hogy ne legyen kiesés.` });
    else if (stable.length < 2) risks.push({ kind: 'no_fallback', task_id: task, message: `${label}: a használható modellek közül kevesebb mint kettő marad a hamarosan kivezetések után. Adj hozzá új modellt.` });
  }
  return risks;
}
