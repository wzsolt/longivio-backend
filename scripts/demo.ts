// Helyi bemutató: mintaadatokkal feltöltött admin, Cloudflare-fiók és valódi AI-kulcs nélkül.
// Használat: npm run demo  ->  http://localhost:8787/admin/
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { encryptSecret } from '../src/crypto.ts';

const master = Buffer.alloc(32, 3).toString('base64');
writeFileSync('.dev.vars', `MASTER_KEY=${master}\nHMAC_KEY=${Buffer.alloc(32, 5).toString('base64')}\nADMIN_DEV=1\nDEV_AUTH=1\nIMAGE_MOCK=1\n`);
const run = (cmd: string) => { const r = spawnSync(cmd, { shell: true, stdio: 'inherit' }); if (r.status) process.exit(r.status); };
rmSync('.wrangler/state', { recursive: true, force: true });
run('npx wrangler d1 migrations apply longivio-ai --local --persist-to .wrangler/state');

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const sql: string[] = [];
const fakeKey = await encryptSecret('demo-key-0000', master);
sql.push(`UPDATE providers SET key_enc=${q(fakeKey)}, key_last4='0000', enabled=1 WHERE id IN ('openrouter','openai','gemini');`);
// KITALÁLT demó modellek és árak, csak a felület bemutatásához; az éles adatot a benchmark után kell felvenni.
sql.push(`INSERT INTO models (provider_id, model, label, price_in, price_out, status, status_detail) VALUES
  ('openrouter','demo/gyors-modell','Demó gyors',0.15,0.60,'ok',NULL),
  ('openai','demo-kozepes','Demó közepes',1.0,4.0,'ok',NULL),
  ('gemini','demo-regi-modell','Demó régi (kivezetett)',0.3,1.2,'gone','nem szerepel a szolgáltató modell-listájában');`);
sql.push(`UPDATE models SET price_mode='auto', price_source='openrouter', price_updated_at=${Date.now() - 864e5}, lifecycle='active' WHERE id=1;
  UPDATE models SET price_mode='manual', price_source='manual' WHERE id=2;
  UPDATE models SET lifecycle='deprecated', retires_at=${Date.now() + 18 * 864e5}, retire_source='litellm', price_mode='auto', price_source='litellm' WHERE id=2;`);
sql.push(`INSERT INTO routes (task_id, position, model_id) VALUES ('recipe_generate',0,3),('recipe_generate',1,1),('recipe_generate',2,2),('menu_chat',0,1),('menu_chat',1,2);`);
sql.push(`INSERT INTO products (product_id, kind, plan_id, credits) VALUES
  ('hu.longivio.pro.monthly','subscription','pro_monthly',0),('hu.longivio.pro.yearly','subscription','pro_yearly',0),
  ('hu.longivio.ai.pack10','credit_pack',NULL,10),('hu.longivio.ai.pack30','credit_pack',NULL,30);`);

let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const users = Array.from({ length: 12 }, (_, i) => ({ id: (0xa1b2c3d4e5f6 + i * 7919).toString(16).padEnd(32, '0'), plan: i < 7 ? 'pro_monthly' : i < 10 ? 'pro_yearly' : 'trial' }));
const now = Date.now();
for (const u of users) sql.push(`INSERT INTO principals (id, plan_id, credits, first_seen, last_seen) VALUES (${q(u.id)}, ${q(u.plan)}, ${u.plan === 'pro_yearly' ? 10 : 0}, ${now - 14 * 864e5}, ${now});`);
let n = 0;
for (let d = 13; d >= 0; d--) {
  const perDay = Math.round(8 + rnd() * 14 + (13 - d) * 0.8);
  for (let i = 0; i < perDay; i++) {
    const u = users[Math.floor(rnd() * users.length)]!;
    const task = rnd() < 0.7 ? 'recipe_generate' : 'menu_chat';
    const ts = now - d * 864e5 - Math.floor(rnd() * 12 * 36e5);
    const model = rnd() < 0.75 ? ['openrouter', 'demo/gyors-modell', 0.15, 0.6] : ['openai', 'demo-kozepes', 1.0, 4.0];
    const inT = 900 + Math.floor(rnd() * 1200), outT = task === 'recipe_generate' ? 1500 + Math.floor(rnd() * 1800) : 400 + Math.floor(rnd() * 600);
    const fail = rnd() < 0.05; const lat = Math.round((task === 'recipe_generate' ? 9000 : 3500) * (0.6 + rnd()));
    const rid = `demo-${++n}`;
    const cost = fail ? 0 : Math.round(inT * (model[2] as number) + outT * (model[3] as number));
    sql.push(`INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, provider_id, model, ok, http_status, error_class, in_tokens, out_tokens, cost_usd_micro, latency_ms)
      VALUES (${ts}, ${q(rid)}, 1, 1, ${q(u.id)}, ${q(u.plan)}, ${q(task)}, ${q(model[0] as string)}, ${q(model[1] as string)}, ${fail ? 0 : 1}, ${fail ? 503 : 200}, ${fail ? "'transient'" : 'NULL'}, ${fail ? 0 : inT}, ${fail ? 0 : outT}, ${cost}, ${fail ? 30000 : lat});`);
  }
}
sql.push(`INSERT INTO alerts (ts, kind, detail, notified) VALUES (${now - 3 * 864e5}, 'model_gone', 'gemini/demo-regi-modell már nem szerepel a szolgáltató modell-listájában; a proxy kihagyja, a következő modell dolgozik.', 0),
  (${now - 864e5}, 'billing', 'openai: elfogyott a kredit (DEMÓ riasztás).', 0);`);
const titles: [string, string][] = [['Gulyásleves', 'lunch,soup'], ['Rakott krumpli', 'dinner'], ['Túrós csusza', 'lunch'], ['Zabkása almával', 'breakfast'], ['Lencsefőzelék', 'lunch,main'], ['Csirkepaprikás nokedlivel', 'dinner,main']];
titles.forEach(([t, m], i) => sql.push(`INSERT INTO recipes (created_at, fingerprint, language, title, recipe_json, meal_types, tags, diet, allergen_groups, params_json, provider_id, model, status)
  VALUES (${now - i * 36e5 * 5}, ${q('demo-fp-' + i)}, 'hu', ${q(t)}, ${q(JSON.stringify({ title: t, servings: 4, ingredients: [], steps: [] }))}, ${q(JSON.stringify(m.split(',')))}, '["hagyományos"]', '[]', ${q(JSON.stringify(i % 2 ? ['gluten', 'milk'] : []))}, ${q(JSON.stringify({ meal_types: m.split(','), avoid_groups: [], servings: 4 }))}, 'openrouter', 'demo/gyors-modell', ${q(i < 2 ? 'approved' : 'new')});`));
writeFileSync('.demo-seed.sql', sql.join('\n'));
run('npx wrangler d1 execute longivio-ai --local --persist-to .wrangler/state --file .demo-seed.sql');
rmSync('.demo-seed.sql');
console.log('\n>>> Admin: http://localhost:8787/admin/  (Ctrl+C a leállításhoz)\n');
spawn('npx', ['wrangler', 'dev', '--local', '--persist-to', '.wrangler/state', '--port', '8787'], { stdio: 'inherit' });
