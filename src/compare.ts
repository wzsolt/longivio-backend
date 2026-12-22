import type { Env, ProviderRow } from './types.ts';
import { ProviderError } from './types.ts';
import { decryptSecret } from './crypto.ts';
import { callProvider, extraHeadersFor, type FetchFn } from './providers/index.ts';
import { costMicroUsd, validateSchema } from './util.ts';
import { getSetting, setSetting } from './settings.ts';

/** Valódi magyar receptkérések az összehasonlításhoz (ugyanazt a paraméter-alakot használják, mint az app). */
export const COMPARE_CASES: { id: string; label: string; params: Record<string, unknown>; input?: string }[] = [
  { id: 'c1', label: 'Gyors vacsora, 4 adag, gluténmentes és tejmentes', params: { meal_types: ['dinner'], servings: 4, max_minutes: 40, avoid_groups: ['gluten', 'milk'], tags: ['gyors'] } },
  { id: 'c2', label: 'Vegetáriánus reggeli, 2 adag, 15 perc', params: { meal_types: ['breakfast'], servings: 2, max_minutes: 15, diet: ['vegetáriánus'] } },
  { id: 'c3', label: 'Magyaros ebéd, 6 adag, tojás- és mogyorómentes', params: { meal_types: ['lunch'], servings: 6, max_minutes: 90, cuisine: 'magyar', avoid_groups: ['eggs', 'peanuts'] } },
  { id: 'c4', label: 'Leves, 4 adag, szezonális, szója- és zellermentes', params: { meal_types: ['soup'], servings: 4, avoid_groups: ['soy', 'celery'], tags: ['téli'] }, input: 'Ami van otthon: sárgarépa, burgonya, fehérrépa, hagyma.' },
  { id: 'c5', label: 'Desszert vendégeknek, 8 adag, diómentes', params: { meal_types: ['dessert'], servings: 8, max_minutes: 60, avoid_groups: ['nuts'] } },
];

const parse = (t: string): any => {
  const s = t.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  return JSON.parse(s);
};

export interface CompareResult {
  ok: boolean; model_id: number; model: string; provider: string; case_id: string;
  latency_ms: number; in_tokens: number; out_tokens: number; cost_micro: number; spent_micro: number;
  error?: string; error_class?: string; recipes?: number; checks?: { name: string; ok: boolean; detail?: string }[]; text?: string;
}

/**
 * Egyetlen modell × egyetlen kérés. A költséget a megadott plafon ellen számolja (`compare_spent_micro`, `reset` nullázza).
 * A kulcs csak itt, a Workerben fejthető vissza.
 */
export async function runCompare(env: Env, o: { model_id: number; case_id: string; cap_usd: number; reset?: boolean }, fetchFn: FetchFn = fetch): Promise<CompareResult | { error: string }> {
  const kase = COMPARE_CASES.find((c) => c.id === o.case_id);
  if (!kase) return { error: 'ismeretlen kérés' };
  if (o.reset) await setSetting(env, 'compare_spent_micro', '0');
  const spent = parseInt(await getSetting(env, 'compare_spent_micro', '0'), 10) || 0;
  if (spent >= o.cap_usd * 1e6) return { error: `a költségplafon (${o.cap_usd} USD) elfogyott, a futás leállt` };
  const m = await env.DB.prepare('SELECT m.*, p.id AS pid FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = ?').bind(o.model_id).first<any>();
  if (!m) return { error: 'ismeretlen modell' };
  const p = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(m.provider_id).first<ProviderRow>();
  if (!p?.key_enc) return { error: 'a szolgáltatóhoz nincs kulcs' };
  const task = await env.DB.prepare("SELECT * FROM tasks WHERE id = 'recipe_generate'").first<any>();
  const schema = task.schema_json ? JSON.parse(task.schema_json) : null;
  const apiKey = await decryptSecret(p.key_enc, env.MASTER_KEY);
  const user = JSON.stringify({ language: 'hu', params: kase.params, input: kase.input ?? null });
  const base = { model_id: o.model_id, model: m.model, provider: p.id, case_id: kase.id };
  const t0 = Date.now();
  let res;
  try {
    res = await callProvider({ kind: p.kind, baseUrl: p.base_url, apiKey, extraHeaders: extraHeadersFor(p.id) },
      { model: m.model, system: task.system_prompt, user, schema, maxOutputTokens: task.max_output_tokens, temperature: task.temperature }, fetchFn);
  } catch (e) {
    const pe = e instanceof ProviderError ? e : new ProviderError('transient', 0, (e as Error).message);
    return { ok: false, ...base, latency_ms: Date.now() - t0, in_tokens: 0, out_tokens: 0, cost_micro: 0, spent_micro: spent, error: pe.message.slice(0, 300), error_class: pe.cls };
  }
  const latency = Date.now() - t0;
  const cost = costMicroUsd(res.inputTokens, res.outputTokens, m.price_in, m.price_out);
  const total = spent + cost;
  await setSetting(env, 'compare_spent_micro', String(total));
  const checks: { name: string; ok: boolean; detail?: string }[] = [];
  let data: any = null;
  try { data = parse(res.text); checks.push({ name: 'érvényes JSON', ok: true }); } catch { checks.push({ name: 'érvényes JSON', ok: false }); }
  if (data && schema) { const bad = validateSchema(data, schema); checks.push({ name: 'megfelel a sémának', ok: !bad, detail: bad ?? undefined }); }
  const list: any[] = Array.isArray(data?.recipes) ? data.recipes : [];
  if (list.length) {
    const avoid = (kase.params.avoid_groups as string[] | undefined) ?? [];
    const hit = list.flatMap((r) => (Array.isArray(r.contains_allergen_groups) ? r.contains_allergen_groups : []).filter((g: string) => avoid.includes(g)));
    if (avoid.length) checks.push({ name: 'kerülendő allergéncsoport nincs a receptben', ok: hit.length === 0, detail: hit.length ? hit.join(', ') : undefined });
    const sv = kase.params.servings as number | undefined;
    if (sv) checks.push({ name: 'adagszám egyezik', ok: list.every((r) => r.servings === sv), detail: list.map((r) => r.servings).join(', ') });
    const mm = kase.params.max_minutes as number | undefined;
    if (mm) checks.push({ name: 'időkereten belül', ok: list.every((r) => typeof r.time_minutes !== 'number' || r.time_minutes <= mm), detail: list.map((r) => r.time_minutes ?? '?').join(', ') });
    const hu = JSON.stringify(list).match(/[áéíóöőúüű]/gi)?.length ?? 0;
    checks.push({ name: 'magyar nyelvű', ok: hu >= 5 });
  }
  return { ok: checks.every((c) => c.ok), ...base, latency_ms: latency, in_tokens: res.inputTokens, out_tokens: res.outputTokens, cost_micro: cost, spent_micro: total, recipes: list.length, checks, text: res.text.slice(0, 6000) };
}
