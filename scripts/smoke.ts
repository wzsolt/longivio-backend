// Helyi füstteszt: mock szolgáltató + `wrangler dev --local` + végigfuttatott folyamat. Nem hív valódi AI-t.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const PORT = 8787, MOCK = 8799;
const RECIPES = { recipes: [{ title: 'Gulyásleves', servings: 4, time_minutes: 90, ingredients: [{ name: 'marhahús', amount: 500, unit: 'g' }, { name: 'hagyma', amount: 2, unit: 'db' }],
  steps: ['Főzd meg.'], meal_types: ['lunch', 'soup'], tags: ['hagyományos'], contains_allergen_groups: ['celery'] }] };

const mock = createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const send = (s: number, o: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url?.endsWith('/models')) return send(200, { data: [{ id: 'ok-model' }] }); // a gone-model nincs a listán
    const j = b ? JSON.parse(b) : {};
    if (j.model === 'gone-model') return send(404, { error: { message: 'The model `gone-model` has been deprecated', code: 'model_not_found' } });
    send(200, { choices: [{ message: { content: JSON.stringify(RECIPES) } }], usage: { prompt_tokens: 1200, completion_tokens: 800 } });
  });
}).listen(MOCK);

const env = `MASTER_KEY=${Buffer.alloc(32, 3).toString('base64')}\nHMAC_KEY=${Buffer.alloc(32, 5).toString('base64')}\nADMIN_DEV=1\nDEV_AUTH=1\n`;
await import('node:fs').then((fs) => fs.writeFileSync('.dev.vars', env));
const sh = (cmd: string) => new Promise<void>((ok, bad) => { const p = spawn(cmd, { shell: true, stdio: 'inherit' }); p.on('exit', (c) => (c ? bad(new Error(cmd)) : ok())); });
await sh('rm -rf .wrangler/state && npx wrangler d1 migrations apply longivio-ai --local --persist-to .wrangler/state');
const dev = spawn('npx', ['wrangler', 'dev', '--local', '--persist-to', '.wrangler/state', '--port', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; dev.stdout.on('data', (d) => (log += d)); dev.stderr.on('data', (d) => (log += d));
const stop = () => { dev.kill('SIGTERM'); mock.close(); };

const A = (p: string, method = 'GET', body?: unknown) => fetch(`http://127.0.0.1:${PORT}/admin/api${p}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, j: await r.json() as any }));
const V = (p: string, plan: string, user: string, body?: unknown) => fetch(`http://127.0.0.1:${PORT}/v1${p}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-dev-plan': plan, 'x-dev-principal': user }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, j: await r.json() as any }));

try {
  for (let i = 0; i < 60 && !log.includes('Ready on'); i++) await new Promise((r) => setTimeout(r, 500));
  assert.ok(log.includes('Ready on'), 'wrangler dev nem indult el:\n' + log.slice(-800));

  assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', {})).status, 503, 'útvonal nélkül nem futhat');
  await A('/providers/openrouter', 'PUT', { base_url: `http://127.0.0.1:${MOCK}/v1`, enabled: true });
  assert.equal((await A('/providers/openrouter/key', 'PUT', { key: 'sk-or-teszt-0000' })).status, 200);
  const provs = (await A('/providers')).j; const or = provs.find((p: any) => p.id === 'openrouter');
  assert.equal(or.has_key, true); assert.equal(or.key_last4, '0000'); assert.equal('key_enc' in or, false, 'a kulcs nem szivároghat az API-n');
  await A('/models', 'POST', { provider_id: 'openrouter', model: 'gone-model', price_in: 1, price_out: 2 });
  await A('/models', 'POST', { provider_id: 'openrouter', model: 'ok-model', price_in: 0.5, price_out: 1.5 });
  const models = (await A('/models')).j; const gone = models.find((m: any) => m.model === 'gone-model'), okm = models.find((m: any) => m.model === 'ok-model');
  await A('/tasks/recipe_generate/routes', 'PUT', { model_ids: [gone.id, okm.id] });

  await A('/settings', 'PUT', { rate_per_min: '60' });

  // 1) kivezetett modell -> automatikus átváltás, riasztás, költség a második modellre
  const r1 = await V('/ai/recipe_generate', 'pro_monthly', 'u1', { language: 'hu', params: { meal_types: ['lunch'], avoid_groups: ['gluten'], note: 'Kovács Anna', servings: 4 } });
  assert.equal(r1.status, 200, JSON.stringify(r1.j)); assert.equal(r1.j.data.recipes[0].title, 'Gulyásleves');
  assert.equal(r1.j.remaining.weekly_left, 4);
  assert.equal(JSON.stringify(r1.j).includes('ok-model'), false, 'az app nem látja a modellnevet');
  const m2 = (await A('/models')).j; assert.equal(m2.find((m: any) => m.model === 'gone-model').status, 'gone');
  assert.ok((await A('/alerts')).j.some((a: any) => a.kind === 'model_gone'));
  const usage = (await A('/usage?final=0')).j.rows; assert.equal(usage.length, 2, 'két próbálkozás naplózva');
  const okRow = usage.find((u: any) => u.ok === 1); assert.equal(okRow.in_tokens, 1200); assert.equal(okRow.cost_usd_micro, Math.round(1200 * 0.5 + 800 * 1.5));
  assert.equal(JSON.stringify(usage).includes('Gulyás'), false, 'tartalom nincs a naplóban');

  // 2) receptgyorsítótár: paraméterek fehérlistázva, felhasználóhoz nem köthető
  await new Promise((r) => setTimeout(r, 300));
  const rec = (await A('/recipes')).j; assert.equal(rec.total, 1);
  const params = JSON.parse(rec.rows[0].params_json); assert.deepEqual(params.avoid_groups, ['gluten']); assert.equal('note' in params, false);
  assert.equal(JSON.stringify(rec.rows[0]).includes('u1'), false);
  const cached = await V('/recipes/cached?language=hu&meal_type=lunch&avoid=celery', 'pro_monthly', 'u2'); assert.equal(cached.j.recipes.length, 0, 'celeres recept kiszűrve');
  assert.equal((await V('/recipes/cached?language=hu&meal_type=lunch', 'pro_monthly', 'u2')).j.recipes.length, 1);

  // 3) heti keret: 5 a pro_monthly-nak, a 6. már 402; az ingyenes csomag sosem fut
  for (let i = 0; i < 4; i++) assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} })).status, 200);
  const over = await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} }); assert.equal(over.status, 402); assert.equal(over.j.error.code, 'quota_exceeded');
  assert.equal((await V('/ai/recipe_generate', 'free', 'u3', { params: {} })).status, 402);
  const cfg = await V('/config', 'pro_monthly', 'u1'); assert.equal(cfg.j.tasks.recipe_generate.weekly_left, 0);

  // 4) kredit-csomag: admin jóváírás után a heti keret felett is fut
  await A('/principals/u1/credits', 'POST', { delta: 2, note: 'teszt' });
  assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} })).status, 200);
  assert.equal((await V('/config', 'pro_monthly', 'u1')).j.tasks.recipe_generate.credits, 1);

  // 5) limit módosítása az adminban érvényesül
  await A('/limits', 'PUT', { plan_id: 'pro_monthly', task_id: 'recipe_generate', per_week: 7 });
  assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} })).status, 200);

  // 6) sebességkorlát
  await A('/settings', 'PUT', { rate_per_min: '3' });
  assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} })).status, 429);
  await A('/settings', 'PUT', { rate_per_min: '60' });

  // 7) statisztika és teszt végpont
  const ov = (await A('/overview?days=7')).j; assert.ok(ov.totals.requests >= 7); assert.ok(ov.totals.cost_micro > 0); assert.ok(ov.daily.length >= 1);
  const t = (await A('/providers/openrouter/test', 'POST')).j; assert.equal(t.ok, true); assert.deepEqual(t.missing_models, ['gone-model']);

  // 8) globális kapcsoló
  await A('/settings', 'PUT', { ai_enabled: '0' });
  assert.equal((await V('/ai/recipe_generate', 'pro_monthly', 'u1', { params: {} })).status, 503);

  // 9) admin statikus oldal
  const page = await fetch(`http://127.0.0.1:${PORT}/admin/`); assert.equal(page.status, 200); assert.match(await page.text(), /Longivio AI admin/);
  console.log('\nSMOKE OK');
} catch (e) { console.error('\nSMOKE HIBA', e); process.exitCode = 1; } finally { stop(); }
