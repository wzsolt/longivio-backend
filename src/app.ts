import type { Env, TaskRow } from './types.ts';
import { authenticateApp } from './auth.ts';
import { issueChallenge, registerDevice } from './identity.ts';
import { getAllowance, recentRequestCount, release, reserve } from './quota.ts';
import { executeTask } from './router.ts';
import { cleanRecipe, offTopicMessage, precheckInput, ruleViolations } from './guard.ts';
import { cacheRecipes, sanitizeParams } from './recipes.ts';
import { chatUserJson, finalizeChat, parseChat } from './chat.ts';
import { imageAvailable, logImageReject, checkImageInput, imageSettings, parseImageInput, recipeImage } from './images.ts';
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
  if (m && req.method === 'POST' && m[1] === 'recipe_refine') return runRefine(req, env, body, fetchFn);
  if (m && req.method === 'POST' && m[1] === 'recipe_image') return runImage(req, env, body);
  if (m && req.method === 'POST' && m[1] === 'menu_chat') return runChat(req, env, body, ctx, fetchFn);
  if (m && req.method === 'POST') return runTask(req, env, m[1]!, ctx, body, fetchFn);
  return errorJson(404, 'not_found', 'ismeretlen végpont');
}

const OFF_TOPIC_FREE_PER_DAY = 5;

/** Melyik szöveg váltotta ki a témakorlát-szűrőt (az app ebből tudja, mit jelezzen). Ha nem különíthető el, nincs mező. */
function offTopicField(parts: Record<string, unknown>): { field?: string } {
  for (const [k, v] of Object.entries(parts)) {
    const t = Array.isArray(v) ? v.join(' ') : typeof v === 'string' ? v : '';
    if (t && !precheckInput(t)) return { field: k };
  }
  return {};
}

/** A hátralévő keret a válaszban (az app ebből frissíti a kijelzőt). */
function remainingOf(a: { limit: number; used: number; credits: number }, ms: number) {
  return { weekly_limit: a.limit, weekly_used: a.used, weekly_left: Math.max(a.limit - a.used, 0), credits: a.credits, resets_at: nextWeekStart(ms) };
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
  const features = { recipe_image: await imageAvailable(env) };
  return json({ plan: id.planId, week: weekKey(ms), resets_at: nextWeekStart(ms), tasks: out, features });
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
  if (!precheckInput(user)) {
    const al = await getAllowance(env, id.principalId, id.planId, taskId, Date.now());   // nem vonunk le semmit, a modell sem fut
    const f = offTopicField({ input: free, notes: params.notes, avoid_ingredients: params.avoid_ingredients, prefer_ingredients: params.prefer_ingredients });
    return json({ error: { code: 'off_topic', message: offTopicMessage(language), ...f }, remaining: remainingOf(al, Date.now()) }, 422);
  }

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
    // A témán kívüli elutasítás nem fogyaszt keretet. Visszaélés ellen naponta az első 5 elutasítás ingyenes, utána levonódik.
    const dayStart = Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate());
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE principal_id = ? AND error_class = 'off_topic' AND final = 1 AND ts >= ?")
      .bind(id.principalId, dayStart).first<{ n: number }>())?.n ?? 0;
    if (n <= OFF_TOPIC_FREE_PER_DAY) await release(env, id.principalId, taskId, ms, reservation);
    const al = await getAllowance(env, id.principalId, id.planId, taskId, ms);
    return json({ error: { code: 'off_topic', message: offTopicMessage(language) }, request_id: requestId, remaining: remainingOf(al, ms) }, 422);
  }
  if (!res.ok) {
    await release(env, id.principalId, taskId, ms, reservation);
    return json({ error: { code: 'ai_unavailable', message: 'az AI most nem érhető el, nem vontunk le keretet' }, request_id: requestId }, 503);
  }
  if (taskId === 'recipe_generate' && Array.isArray(res.data?.recipes)) {
    // Kemény szabályok (kerülendő csoport/hozzávaló, étrend) szerveroldali ellenőrzése: a szabályt sértő recept nem jut el az apphoz.
    const kept = res.data.recipes.filter((r: any) => ruleViolations(r, params).length === 0);
    if (!kept.length) {
      await release(env, id.principalId, taskId, ms, reservation);
      return json({ error: { code: 'rule_violation', message: 'a javasolt receptek nem feleltek meg a kerülendő összetevőknek vagy az étrendnek, nem vontunk le keretet' }, request_id: requestId }, 503);
    }
    const want = ((params.meal_types as string[]) ?? []);
    res.data = { ...res.data, recipes: kept.map((r: any) => (r.meal_types?.length || !want.length ? r : { ...r, meal_types: want })) };   // ha a modell nem adott érthető étkezés-típust, a kért típus kerül a receptre
  }
  if (task.cache_recipes) {
    ctx.waitUntil(cacheRecipes(env, res.data, sanitizeParams(body?.params), language, res.provider_id, res.model).catch(() => 0));
  }
  const a = await getAllowance(env, id.principalId, id.planId, taskId, ms);
  let data = res.data;
  if (taskId === 'recipe_generate' && Array.isArray(data?.recipes)) {
    // Minden recept kap egy szerver által kiadott hivatkozást: a hozzá tartozó 3 ingyenes finomítást ezen számoljuk.
    const refs = data.recipes.map(() => crypto.randomUUID());
    await env.DB.batch(refs.map((r: string) => env.DB.prepare('INSERT INTO refine_chains (chain_id, principal_id, free_used, created_at) VALUES (?, ?, 0, ?)').bind(r, id.principalId, ms)));
    data = { ...data, recipes: data.recipes.map((r: any, i: number) => ({ ...r, recipe_ref: refs[i] })) };
  }
  return json({ data, request_id: requestId, remaining: remainingOf(a, ms) });
}

const FREE_REFINEMENTS = 3;
const CHANGES: Record<string, string> = {
  simpler: 'Make the recipe simpler: fewer ingredients and easier, shorter steps.',
  faster: 'Make the recipe faster to prepare: reduce the total time.',
  cheaper: 'Make the recipe cheaper: replace expensive ingredients with cheaper ones.',
  meat_free: 'Make the recipe meat-free and fish-free (vegetarian) while keeping it tasty.',
  different_side: 'Replace the side dish (garnish) with a different one.',
};

/** Recept finomítása: az első 3 finomítás receptenként ingyenes (szerveroldali számláló), a többi a recept-generálás keretéből fogy. */
async function runRefine(req: Request, env: Env, bodyBytes: Uint8Array, fetchFn?: FetchFn): Promise<Response> {
  if ((await getSetting(env, 'ai_enabled', '1')) !== '1') return errorJson(503, 'ai_disabled', 'az AI jelenleg ki van kapcsolva');
  const id = await authenticateApp(req, env, bodyBytes);
  if (id instanceof Response) return id;
  const task = await env.DB.prepare("SELECT * FROM tasks WHERE id = 'recipe_refine'").first<TaskRow>();
  if (!task) return errorJson(404, 'unknown_task', 'ismeretlen feladat');
  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return errorJson(400, 'bad_json', 'érvénytelen JSON'); }
  const language = typeof body?.language === 'string' ? body.language.slice(0, 8) : 'hu';
  const recipe = cleanRecipe(body?.recipe);
  const kinds = ['change', 'input', 'swap'].filter((k) => body?.[k] != null && body?.[k] !== '');
  if (!recipe || kinds.length !== 1) return errorJson(400, 'bad_request', 'kell egy érvényes recept és pontosan egy utasítás (change, input vagy swap)');
  let instruction = '', userText: string | null = null, checkText = '';
  if (kinds[0] === 'change') {
    if (!CHANGES[String(body.change)]) return errorJson(400, 'bad_request', 'ismeretlen change érték');
    instruction = CHANGES[String(body.change)]!;
  } else if (kinds[0] === 'input') {
    if (typeof body.input !== 'string') return errorJson(400, 'bad_request', 'az input szöveg legyen');
    const t: string = body.input.slice(0, 300); userText = t; checkText = t;
    instruction = 'Apply the change the user describes in user_text, as long as it is about changing this recipe.';
  } else {
    const ing = typeof body.swap?.ingredient === 'string' ? body.swap.ingredient.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    if (!ing || !['missing', 'replace'].includes(body.swap?.action)) return errorJson(400, 'bad_request', 'a swap: {ingredient, action: missing|replace}');
    checkText = ing;
    instruction = body.swap.action === 'missing'
      ? `The user does not have this ingredient at home: "${ing}". Adapt the recipe so it is not needed (substitute or leave it out).`
      : `Replace this ingredient with a suitable alternative: "${ing}".`;
  }
  const params = sanitizeParams(body?.params);
  if (typeof params.notes === 'string') checkText = (checkText + ' ' + params.notes).trim();
  const user = JSON.stringify({ language, params, recipe, instruction, user_text: userText });
  if (user.length > task.max_input_chars) return errorJson(413, 'too_large', 'a kérés túl nagy');
  const ms = Date.now();
  if (checkText && !precheckInput(checkText)) {
    const al = await getAllowance(env, id.principalId, id.planId, 'recipe_generate', ms);
    const f = offTopicField({ input: userText, notes: params.notes, swap: kinds[0] === 'swap' ? checkText : '' });
    return json({ error: { code: 'off_topic', message: offTopicMessage(language), ...f }, remaining: remainingOf(al, ms) }, 422);
  }
  const budget = parseFloat(await getSetting(env, 'monthly_budget_usd', '0'));
  if (budget > 0) {
    const d = new Date(); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE ts >= ?').bind(start).first<{ c: number }>();
    if ((r?.c ?? 0) / 1e6 >= budget) return errorJson(503, 'budget_reached', 'az AI havi keret elfogyott, később próbáld újra');
  }
  const perMin = parseInt(await getSetting(env, 'rate_per_min', '6'), 10);
  if (perMin > 0 && (await recentRequestCount(env, id.principalId, ms)) >= perMin) return errorJson(429, 'rate_limited', 'túl sok kérés, várj egy percet');

  // Ingyenes finomítás? Csak a saját, ismert lánc számít, és a számláló atomikusan nő.
  let chainId = typeof body?.recipe_ref === 'string' ? body.recipe_ref.slice(0, 64) : '';
  const known = chainId ? await env.DB.prepare('SELECT chain_id FROM refine_chains WHERE chain_id = ? AND principal_id = ?').bind(chainId, id.principalId).first() : null;
  let free = false;
  if (known) {
    const u = await env.DB.prepare('UPDATE refine_chains SET free_used = free_used + 1 WHERE chain_id = ? AND principal_id = ? AND free_used < ?').bind(chainId, id.principalId, FREE_REFINEMENTS).run();
    free = u.meta.changes > 0;
  }
  let reservation: Awaited<ReturnType<typeof reserve>> = null;
  if (!free) {
    reservation = await reserve(env, id.principalId, id.planId, 'recipe_generate', ms);
    if (!reservation) {
      const a = await getAllowance(env, id.principalId, id.planId, 'recipe_generate', ms);
      // Naplózzuk az elutasítást (tartalom nélkül), hogy látszódjon: ismert lánc volt-e, és mennyi ingyenes finomítás maradt.
      await env.DB.prepare("INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, ok, http_status, error_class, latency_ms) VALUES (?, ?, 1, 1, ?, ?, 'recipe_refine', 0, 402, ?, 0)")
        .bind(ms, crypto.randomUUID(), id.principalId, id.planId, known ? 'quota_free_used_up' : 'quota_unknown_ref').run().catch(() => 0);
      return json({ error: { code: 'quota_exceeded', message: 'elfogyott a heti keret' }, weekly_limit: a.limit, weekly_used: a.used, credits: a.credits, resets_at: nextWeekStart(ms) }, 402);
    }
  }
  const undo = async () => {
    if (free) await env.DB.prepare('UPDATE refine_chains SET free_used = MAX(free_used - 1, 0) WHERE chain_id = ? AND principal_id = ?').bind(chainId, id.principalId).run();
    else if (reservation) await release(env, id.principalId, 'recipe_generate', ms, reservation);
  };

  const requestId = crypto.randomUUID();
  const res = await executeTask(env, { task, user, requestId, principalId: id.principalId, planId: id.planId, fetchFn });
  if (!res.ok && res.code === 'off_topic') {
    const dayStart = Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate());
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE principal_id = ? AND error_class = 'off_topic' AND final = 1 AND ts >= ?").bind(id.principalId, dayStart).first<{ n: number }>())?.n ?? 0;
    if (n <= OFF_TOPIC_FREE_PER_DAY) await undo();
    const al = await getAllowance(env, id.principalId, id.planId, 'recipe_generate', ms);
    return json({ error: { code: 'off_topic', message: offTopicMessage(language) }, request_id: requestId, remaining: remainingOf(al, ms) }, 422);
  }
  if (!res.ok) {
    await undo();
    return json({ error: { code: 'ai_unavailable', message: 'az AI most nem érhető el, nem vontunk le keretet' }, request_id: requestId }, 503);
  }
  // A kemény szabályok (kerülendő csoport/hozzávaló, étrend) szerveroldali ellenőrzése: ha az eredmény sérti, nem adjuk át.
  const out = res.data.recipes[0];
  const bad = ruleViolations(out, params);
  if (bad.length) {
    await undo();
    return json({ error: { code: 'avoided_allergen', message: 'a módosított recept kerülendő összetevőt vagy az étrendnek nem megfelelőt tartalmazna, nem vontunk le keretet', detail: bad }, request_id: requestId }, 503);
  }
  if (!out.meal_types?.length) out.meal_types = recipe.meal_types;
  // A finomított változat (gyors gomb vagy hozzávalócsere alapján) a gyorsítótárba is bekerül, hogy az adminban látszódjon.
  // A szabad szöveges kérésből készült nem kerül be, mert személyes tartalom lehet.
  if (kinds[0] !== 'input' && !params.notes) {
    const tag = kinds[0] === 'change' ? String(body.change) : 'swap_' + String(body.swap.action);
    await cacheRecipes(env, res.data, params, language, res.provider_id, res.model, { refined_by: tag }).catch(() => 0);
  }
  if (!known) {   // ismeretlen vagy lejárt hivatkozás: új lánc, ingyenes finomítás nélkül
    chainId = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO refine_chains (chain_id, principal_id, free_used, created_at) VALUES (?, ?, ?, ?)').bind(chainId, id.principalId, FREE_REFINEMENTS, ms).run();
  }
  const row = await env.DB.prepare('SELECT free_used FROM refine_chains WHERE chain_id = ?').bind(chainId).first<{ free_used: number }>();
  const al = await getAllowance(env, id.principalId, id.planId, 'recipe_generate', ms);
  return json({ data: { recipes: [{ ...out, recipe_ref: chainId }] }, recipe_ref: chainId, request_id: requestId, remaining: remainingOf(al, ms),
    refinement: { free_left: Math.max(FREE_REFINEMENTS - (row?.free_used ?? FREE_REFINEMENTS), 0), free_total: FREE_REFINEMENTS, counted: !free } });
}

/** Gyorsítótárazott receptek keresése AI-költség nélkül (a megadott szűrők szerint). */
async function cachedRecipes(req: Request, env: Env, url: URL, body: Uint8Array): Promise<Response> {
  const id = await authenticateApp(req, env, body);
  if (id instanceof Response) return id;
  const lang = url.searchParams.get('language') ?? 'hu';
  const meal = url.searchParams.get('meal_type');
  const avoid = (url.searchParams.get('avoid') ?? '').split(',').filter(Boolean);
  const rules = sanitizeParams({ avoid_groups: avoid, avoid_ingredients: (url.searchParams.get('avoid_ingredients') ?? '').split(',').filter(Boolean), diet: (url.searchParams.get('diet') ?? '').split(',').filter(Boolean) });
  const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '20', 10) || 20, 50);
  const rows = await env.DB.prepare(
    "SELECT id, title, recipe_json, meal_types, tags, allergen_groups FROM recipes WHERE language = ? AND status != 'hidden' ORDER BY uses ASC, id DESC LIMIT 400",
  ).bind(lang).all<any>();
  const out = rows.results.filter((r) => {
    if (meal && !JSON.parse(r.meal_types).includes(meal)) return false;
    const groups: string[] = JSON.parse(r.allergen_groups);
    if (avoid.some((g) => groups.includes(g))) return false;
    return ruleViolations(JSON.parse(r.recipe_json), rules).length === 0;   // a gyorsítótár sem adhat ki szabálysértő receptet
  }).slice(0, limit).map((r) => ({ id: r.id, recipe: JSON.parse(r.recipe_json) }));
  // Figyelem: az allergén-csoportot a modell állítja; az appnak a saját determinisztikus ellenőrzését is le kell futtatnia.
  return json({ recipes: out, note: 'allergen_groups_unverified' });
}


type ChatOutcome = { ok: true; payload: any } | { ok: false; status: number; body: any };

/**
 * Menüchat: a beszélgetés előzményét és a környezetet (menü, saját receptek, beállítások) az app küldi, a szerver nem tárolja.
 * Elszámolás: az első üzenet 1 egységet fogyaszt a menu_chat keretből, a beszélgetés további üzenetei (chat_ref) a megadott darabszámig ingyenesek.
 * SSE-nél a válasz szövege darabokban érkezik (delta), a végén a teljes, szűrt eredmény (final).
 */
async function runChat(req: Request, env: Env, bodyBytes: Uint8Array, ctx: ExecutionContext, fetchFn?: FetchFn): Promise<Response> {
  if ((await getSetting(env, 'ai_enabled', '1')) !== '1') return errorJson(503, 'ai_disabled', 'az AI jelenleg ki van kapcsolva');
  const id = await authenticateApp(req, env, bodyBytes);
  if (id instanceof Response) return id;
  const task = await env.DB.prepare("SELECT * FROM tasks WHERE id = 'menu_chat'").first<TaskRow>();
  if (!task) return errorJson(404, 'unknown_task', 'ismeretlen feladat');
  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return errorJson(400, 'bad_json', 'érvénytelen JSON'); }
  const inp = parseChat(body);
  if ('error' in inp) return errorJson(400, 'bad_request', inp.error);
  const user = chatUserJson(inp);
  if (user.length > task.max_input_chars) return errorJson(413, 'too_large', 'a kérés túl nagy');
  const ms = Date.now();
  if (!precheckInput(inp.user_texts.join('\n'))) {
    const al = await getAllowance(env, id.principalId, id.planId, 'menu_chat', ms);
    return json({ error: { code: 'off_topic', message: offTopicMessage(inp.language), field: 'input' }, remaining: remainingOf(al, ms) }, 422);
  }
  const budget = parseFloat(await getSetting(env, 'monthly_budget_usd', '0'));
  if (budget > 0) {
    const d = new Date(); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE ts >= ?').bind(start).first<{ c: number }>();
    if ((r?.c ?? 0) / 1e6 >= budget) return errorJson(503, 'budget_reached', 'az AI havi keret elfogyott, később próbáld újra');
  }
  const perMin = parseInt(await getSetting(env, 'rate_per_min', '6'), 10);
  if (perMin > 0 && (await recentRequestCount(env, id.principalId, ms)) >= perMin) return errorJson(429, 'rate_limited', 'túl sok kérés, várj egy percet');

  // Elszámolás: meglévő beszélgetésben ingyenes üzenet, különben új beszélgetés = 1 egység.
  const maxMsgs = parseInt(await getSetting(env, 'chat_messages_per_conversation', '8'), 10) || 8;
  let chatRef = typeof body?.chat_ref === 'string' ? body.chat_ref.slice(0, 64) : '';
  let counted = true;
  if (chatRef) {
    const r = await env.DB.prepare('UPDATE chat_chains SET messages = messages + 1 WHERE chat_ref = ? AND principal_id = ? AND messages < ?').bind(chatRef, id.principalId, maxMsgs).run();
    if (r.meta.changes > 0) counted = false;
  }
  let reservation: Awaited<ReturnType<typeof reserve>> = null;
  if (counted) {
    reservation = await reserve(env, id.principalId, id.planId, 'menu_chat', ms);
    if (!reservation) {
      const a = await getAllowance(env, id.principalId, id.planId, 'menu_chat', ms);
      return json({ error: { code: 'quota_exceeded', message: 'elfogyott a heti keret' }, remaining: remainingOf(a, ms),
        weekly_limit: a.limit, weekly_used: a.used, credits: a.credits, resets_at: nextWeekStart(ms) }, 402);
    }
    chatRef = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO chat_chains (chat_ref, principal_id, messages, created_at) VALUES (?, ?, 1, ?)').bind(chatRef, id.principalId, ms).run();
  }
  let undone = false;
  const undo = async () => {
    if (undone) return; undone = true;
    if (counted && reservation) { await release(env, id.principalId, 'menu_chat', ms, reservation); await env.DB.prepare('DELETE FROM chat_chains WHERE chat_ref = ?').bind(chatRef).run(); }
    else if (!counted) await env.DB.prepare('UPDATE chat_chains SET messages = messages - 1 WHERE chat_ref = ? AND messages > 1').bind(chatRef).run();
  };
  const requestId = crypto.randomUUID();

  const work = async (): Promise<ChatOutcome> => {
    const res = await executeTask(env, { task, user, requestId, principalId: id.principalId, planId: id.planId, fetchFn });
    if (!res.ok && res.code === 'off_topic') {
      // A témán kívüli elutasítás nem fogyaszt keretet; visszaélés ellen naponta az első 5 ingyenes.
      const d = new Date(ms); const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE principal_id = ? AND error_class = 'off_topic' AND final = 1 AND ts >= ?").bind(id.principalId, dayStart).first<{ n: number }>())?.n ?? 0;
      if (n <= OFF_TOPIC_FREE_PER_DAY) await undo();
      const al = await getAllowance(env, id.principalId, id.planId, 'menu_chat', ms);
      return { ok: true, payload: { data: { on_topic: false, reply: offTopicMessage(inp.language), recipes: [], menu_actions: [], dropped: 0 }, chat_ref: chatRef, request_id: requestId, remaining: remainingOf(al, ms) } };
    }
    if (!res.ok) { await undo(); return { ok: false, status: 503, body: { error: { code: 'ai_unavailable', message: 'az AI most nem érhető el, nem vontunk le keretet' }, request_id: requestId } }; }
    const out = finalizeChat(res.data, inp);
    const a = await getAllowance(env, id.principalId, id.planId, 'menu_chat', ms);
    const used = (await env.DB.prepare('SELECT messages FROM chat_chains WHERE chat_ref = ?').bind(chatRef).first<{ messages: number }>())?.messages ?? 1;
    return { ok: true, payload: { data: { on_topic: true, ...out }, chat_ref: chatRef, request_id: requestId, remaining: remainingOf(a, ms), conversation: { messages_used: used, messages_max: maxMsgs } } };
  };

  if (!(req.headers.get('accept') ?? '').includes('text/event-stream')) {
    const o = await work().catch(async () => { await undo(); return { ok: false, status: 503, body: { error: { code: 'ai_unavailable', message: 'az AI most nem érhető el, nem vontunk le keretet' } } } as ChatOutcome; });
    return o.ok ? json(o.payload) : json(o.body, o.status);
  }

  // SSE: minden esemény `event:` sor + egyetlen soros `data:` sor + üres sor.
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter(); const enc = new TextEncoder();
  const send = (event: string, data: unknown) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  ctx.waitUntil((async () => {
    let finished = false;
    const ping = setInterval(() => { send('ping', {}).catch(() => {}); }, 4000);
    try {
      await send('start', { chat_ref: chatRef, request_id: requestId });
      const o = await work();
      if (!o.ok) { await send('error', o.body.error); finished = true; return; }
      const reply: string = o.payload.data.reply;
      const delay = parseInt(await getSetting(env, 'chat_stream_delay_ms', '15'), 10) || 0;
      for (const piece of reply.match(/\S+\s*/g) ?? []) {
        // néhány szóból álló darabok, hogy a szöveg folyamatosan íródjon ki
        await send('delta', { text: piece });
        if (delay) await new Promise((r) => setTimeout(r, delay));
      }
      await send('final', o.payload);
      finished = true;
    } catch {
      if (!finished) { await undo().catch(() => {}); await send('error', { code: 'ai_unavailable', message: 'a kapcsolat megszakadt, nem vontunk le keretet' }).catch(() => {}); }
    } finally {
      clearInterval(ping);
      await w.close().catch(() => {});
    }
  })());
  return new Response(readable, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}

/**
 * Receptkép (AI-kép a mentett recepthez). Közös recept: a kép egyszer készül és közös; saját recept: elkészül és visszamegy,
 * a szerver nem tárol belőle semmit. A keretet csak új kép készítésekor vonjuk le.
 */
async function runImage(req: Request, env: Env, bodyBytes: Uint8Array): Promise<Response> {
  if ((await getSetting(env, 'ai_enabled', '1')) !== '1') return errorJson(503, 'ai_disabled', 'az AI jelenleg ki van kapcsolva');
  const id = await authenticateApp(req, env, bodyBytes);
  if (id instanceof Response) return id;
  if (!(await imageSettings(env)).enabled) return errorJson(503, 'image_disabled', 'a receptkép funkció jelenleg ki van kapcsolva');
  let body: any;
  try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return errorJson(400, 'bad_json', 'érvénytelen JSON'); }
  const inp = parseImageInput(body);
  if (!inp) { await logImageReject(env, id, 'bad_request'); return errorJson(400, 'bad_request', 'cím és hozzávalók szükségesek'); }
  const ms = Date.now();
  if (!checkImageInput(inp)) {
    await logImageReject(env, id, 'off_topic');
    const al = await getAllowance(env, id.principalId, id.planId, 'recipe_image', ms);
    return json({ error: { code: 'off_topic', message: offTopicMessage(inp.language) }, remaining: remainingOf(al, ms) }, 422);
  }
  // A képkérés külön számlálóval fut: egy heti terv mentése egyszerre akár 8-10 képkérést is jelent.
  const imgPerMin = parseInt(await getSetting(env, 'image_rate_per_min', '20'), 10);
  const recentImgs = (await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE principal_id = ? AND task_id = 'recipe_image' AND (error_class IS NULL OR error_class NOT IN ('rate_limited','quota_exceeded','off_topic','bad_request')) AND ts > ?").bind(id.principalId, ms - 60_000).first<{ n: number }>())?.n ?? 0;
  if (imgPerMin > 0 && recentImgs >= imgPerMin) { await logImageReject(env, id, 'rate_limited'); return errorJson(429, 'rate_limited', 'túl sok kérés, várj egy percet'); }
  const requestId = crypto.randomUUID();
  const reservation = await reserve(env, id.principalId, id.planId, 'recipe_image', ms);
  if (!reservation) {
    // Elfogyott a keret: a már elkészült közös kép ettől még jár.
    const ex = await recipeImage(env, inp, { principalId: id.principalId, planId: id.planId, requestId, onlyExisting: true });
    const a = await getAllowance(env, id.principalId, id.planId, 'recipe_image', ms);
    if (ex.ok) return json({ data: { image: ex.image, shared: ex.shared }, request_id: requestId, remaining: remainingOf(a, ms), charged: false });
    await logImageReject(env, id, 'quota_exceeded');
    return json({ error: { code: 'quota_exceeded', message: 'elfogyott a heti keret' }, remaining: remainingOf(a, ms) }, 402);
  }
  const r = await recipeImage(env, inp, { principalId: id.principalId, planId: id.planId, requestId });
  if (!r.ok || !r.charged) await release(env, id.principalId, 'recipe_image', ms, reservation);
  const a = await getAllowance(env, id.principalId, id.planId, 'recipe_image', ms);
  if (!r.ok) {
    if (r.code === 'image_disabled') return errorJson(503, 'image_disabled', 'a receptkép funkció jelenleg ki van kapcsolva');
    await logImageReject(env, id, r.code + ('detail' in r && r.detail ? ': ' + r.detail : ''));
    return errorJson(503, 'image_unavailable', 'a képkészítés most nem érhető el, nem vontunk le keretet');
  }
  return json({ data: { image: r.image, shared: r.shared }, request_id: requestId, remaining: remainingOf(a, ms), charged: r.charged });
}
