import type { Env, TaskRow } from './types.ts';
import { authenticateApp } from './auth.ts';
import { issueChallenge, registerDevice } from './identity.ts';
import { getAllowance, recentRequestCount, release, reserve } from './quota.ts';
import { executeTask } from './router.ts';
import { offTopicMessage, precheckInput } from './guard.ts';
import { cacheRecipes, sanitizeParams } from './recipes.ts';
import { getSetting } from './settings.ts';
import { errorJson, json, nextWeekStart, weekKey } from './util.ts';
import type { FetchFn } from './providers/index.ts';

export async function handleApp(req: Request, env: Env, url: URL, ctx: ExecutionContext, fetchFn?: FetchFn): Promise<Response> {
  const body = new Uint8Array(await req.arrayBuffer());
  if (req.method === 'GET' && url.pathname === '/v1/challenge') return issueChallenge(req, env);
  if (req.method === 'POST' && url.pathname === '/v1/attest') { let b: any; try { b = JSON.parse(new TextDecoder().decode(body)); } catch { return errorJson(400, 'bad_json', 'érvénytelen JSON'); } return registerDevice(b, env); }
  if (req.method === 'GET' && url.pathname === '/v1/config') return config(req, env, body);
  if (req.method === 'GET' && url.pathname === '/v1/recipes/cached') return cachedRecipes(req, env, url, body);
  const m = url.pathname.match(/^\/v1\/ai\/([a-z_]+)$/);
  if (m && req.method === 'POST') return runTask(req, env, m[1]!, ctx, body, fetchFn);
  return errorJson(404, 'not_found', 'ismeretlen végpont');
}

async function config(req: Request, env: Env, body: Uint8Array): Promise<Response> {
  const id = await authenticateApp(req, env, body);
  if (id instanceof Response) return id;
  const ms = Date.now();
  const tasks = await env.DB.prepare('SELECT id FROM tasks').all<{ id: string }>();
  const out: Record<string, unknown> = {};
  for (const t of tasks.results) {
    const a = await getAllowance(env, id.principalId, id.planId, t.id, ms);
    out[t.id] = { weekly_limit: a.limit, weekly_used: a.used, weekly_left: Math.max(a.limit - a.used, 0), credits: a.credits };
  }
  return json({ plan: id.planId, week: weekKey(ms), resets_at: nextWeekStart(ms), tasks: out });
}

async function runTask(req: Request, env: Env, taskId: string, ctx: ExecutionContext, bodyBytes: Uint8Array, fetchFn?: FetchFn): Promise<Response> {
  if ((await getSetting(env, 'ai_enabled', '1')) !== '1') return errorJson(503, 'ai_disabled', 'az AI jelenleg ki van kapcsolva');
  const id = await authenticateApp(req, env, bodyBytes);
  if (id instanceof Response) return id;

  const task = await env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(taskId).first<TaskRow>();
  if (!task) return errorJson(404, 'unknown_task', 'ismeretlen feladat');

  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return errorJson(400, 'bad_json', 'érvénytelen JSON'); }
  const language = typeof body?.language === 'string' ? body.language.slice(0, 8) : 'hu';
  // Témakorlát 1. réteg: a recept-feladatnál csak ismert paraméterek mennek a modellig (a szabad szöveg külön, rövidítve),
  // és a nyilvánvaló kijátszási kísérletek már a modellhívás előtt elutasításra kerülnek.
  const free = typeof body?.input === 'string' ? body.input.slice(0, 600) : (body?.input ?? null);
  const params = taskId === 'recipe_generate' ? sanitizeParams(body?.params) : (body?.params ?? {});
  const user = JSON.stringify({ language, params, input: free });
  if (user.length > task.max_input_chars) return errorJson(413, 'too_large', 'a kérés túl nagy');
  if (!precheckInput(user)) return json({ error: { code: 'off_topic', message: offTopicMessage(language) } }, 422);

  const budget = parseFloat(await getSetting(env, 'monthly_budget_usd', '0'));
  if (budget > 0) {
    const d = new Date(); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE ts >= ?').bind(start).first<{ c: number }>();
    if ((r?.c ?? 0) / 1e6 >= budget) return errorJson(503, 'budget_reached', 'az AI havi keret elfogyott, később próbáld újra');
  }

  const perMin = parseInt(await getSetting(env, 'rate_per_min', '6'), 10);
  const ms = Date.now();
  if (perMin > 0 && (await recentRequestCount(env, id.principalId, ms)) >= perMin) {
    return errorJson(429, 'rate_limited', 'túl sok kérés, várj egy percet');
  }

  const reservation = await reserve(env, id.principalId, id.planId, taskId, ms);
  if (!reservation) {
    const a = await getAllowance(env, id.principalId, id.planId, taskId, ms);
    return json({ error: { code: 'quota_exceeded', message: 'elfogyott a heti keret' },
      weekly_limit: a.limit, weekly_used: a.used, credits: a.credits, resets_at: nextWeekStart(ms) }, 402);
  }

  const requestId = crypto.randomUUID();
  const res = await executeTask(env, { task, user, requestId, principalId: id.principalId, planId: id.planId, fetchFn });
  if (!res.ok && res.code === 'off_topic') {
    return json({ error: { code: 'off_topic', message: offTopicMessage(language) }, request_id: requestId }, 422);   // a keretet ilyenkor is levonjuk: a modell dolgozott
  }
  if (!res.ok) {
    await release(env, id.principalId, taskId, ms, reservation);
    return json({ error: { code: 'ai_unavailable', message: 'az AI most nem érhető el, nem vontunk le keretet' }, request_id: requestId }, 503);
  }
  if (task.cache_recipes) {
    ctx.waitUntil(cacheRecipes(env, res.data, sanitizeParams(body?.params), language, res.provider_id, res.model).catch(() => 0));
  }
  const a = await getAllowance(env, id.principalId, id.planId, taskId, ms);
  return json({ data: res.data, request_id: requestId,
    remaining: { weekly_limit: a.limit, weekly_used: a.used, weekly_left: Math.max(a.limit - a.used, 0), credits: a.credits, resets_at: nextWeekStart(ms) } });
}

/** Gyorsítótárazott receptek keresése AI-költség nélkül (a megadott szűrők szerint). */
async function cachedRecipes(req: Request, env: Env, url: URL, body: Uint8Array): Promise<Response> {
  const id = await authenticateApp(req, env, body);
  if (id instanceof Response) return id;
  const lang = url.searchParams.get('language') ?? 'hu';
  const meal = url.searchParams.get('meal_type');
  const avoid = (url.searchParams.get('avoid') ?? '').split(',').filter(Boolean);
  const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '20', 10) || 20, 50);
  const rows = await env.DB.prepare(
    "SELECT id, title, recipe_json, meal_types, tags, allergen_groups FROM recipes WHERE language = ? AND status != 'hidden' ORDER BY uses ASC, id DESC LIMIT 400",
  ).bind(lang).all<any>();
  const out = rows.results.filter((r) => {
    if (meal && !JSON.parse(r.meal_types).includes(meal)) return false;
    const groups: string[] = JSON.parse(r.allergen_groups);
    return !avoid.some((g) => groups.includes(g));
  }).slice(0, limit).map((r) => ({ id: r.id, recipe: JSON.parse(r.recipe_json) }));
  // Figyelem: az allergén-csoportot a modell állítja; az appnak a saját determinisztikus ellenőrzését is le kell futtatnia.
  return json({ recipes: out, note: 'allergen_groups_unverified' });
}
