import type { Env, ProviderRow } from './types.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { verifyAdmin } from './auth.ts';
import { runSelfTest, type SelfKind } from './selftest.ts';
import { ALLERGEN_LABELS, MEAL_LABELS, TAG_LABELS } from './taxonomy.ts';
import { COMPARE_CASES, planCompare, runCompareRow } from './compare.ts';
import { listModels, extraHeadersFor, type FetchFn } from './providers/index.ts';
import { audit, getSetting, setSetting } from './settings.ts';
import { routeRisks, syncCatalog } from './catalog.ts';
import { errorJson, json } from './util.ts';
import { orPerImageUsd, deleteImages, loadImageB64, describeDish, fillOrPrices, hiddenModels, isRecommended, IMAGE_MODELS, OR_PREFIX, b64decode, checkImageInput, estimateCostMicro, fetchOrImageModels, imageSettings, imageUsageToday, imageAdminToday, isKnownImageModel, orModels, parseImageInput, recipeImage } from './images.ts';

const SETTING_KEYS = ['ai_enabled', 'usd_huf', 'rate_per_min', 'monthly_budget_usd', 'retention_days', 'retire_warn_days', 'sync_interval_days', 'litellm_url', 'open_pro_for_attested', 'allow_sandbox_receipts', 'allow_dev_attest', 'chat_messages_per_conversation', 'recipe_image_enabled', 'image_model', 'image_width', 'image_height', 'image_daily_max', 'image_daily_usd', 'image_store_max'];
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export async function handleAdmin(req: Request, env: Env, url: URL, fetchFn?: FetchFn): Promise<Response> {
  const who = await verifyAdmin(req, env);
  if (!who) return errorJson(401, 'unauthorized', 'nincs jogosultság');
  const path = url.pathname.replace(/^\/admin\/api/, '');
  const seg = path.split('/').filter(Boolean);
  const method = req.method;
  const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await req.json().catch(() => ({})) as any : {};
  const db = env.DB;

  try {
    if (path === '/me') return json({ email: who });
    if (path === '/selftest') {
      const reps = Math.min(Math.max(Number(url.searchParams.get('reps') ?? 1) | 0, 1), 50), kind = (url.searchParams.get('kind') ?? 'attest') as SelfKind;
      if (!['noop', 'attest', 'jws', 'assert', 'sync'].includes(kind)) return errorJson(400, 'bad_kind', 'noop | attest | jws | assert | sync');
      await runSelfTest(env, kind, reps);
      return json({ kind, reps, ok: true });
    }

    if (path === '/taxonomy' && method === 'GET') return json({ meal_types: MEAL_LABELS, tags: TAG_LABELS, allergens: ALLERGEN_LABELS });
    if (path === '/compare/cases' && method === 'GET') return json(COMPARE_CASES.map(({ id, label }) => ({ id, label })));
    if (path === '/compare/plan' && method === 'POST') {
      const cap = Math.min(Math.max(Number(body.cap_usd) || 0.5, 0.01), 20);
      const r = await planCompare(env, { model_ids: (Array.isArray(body.model_ids) ? body.model_ids : []).map(Number).filter(Number.isInteger), case_ids: Array.isArray(body.case_ids) ? body.case_ids.map(String) : [], cap_usd: cap });
      if ('error' in r) return errorJson(400, 'compare_failed', r.error);
      await audit(env, who, 'compare.plan', { run_id: r.run_id, rows: r.rows, cap_usd: cap });
      return json(r);
    }
    if (path === '/compare/run' && method === 'POST') {
      const r = await runCompareRow(env, Number(body.row_id), fetchFn);
      if (!('run_id' in r)) return errorJson(400, 'compare_failed', r.error);
      return json(r);
    }
    if (seg[0] === 'compare' && seg[1] === 'runs' && seg[2] && method === 'DELETE') {   // végleges törlés (az admin megerősítést kér)
      const r = await db.prepare('DELETE FROM compare_runs WHERE run_id = ?').bind(seg[2]).run();
      await audit(env, who, 'compare.delete_run', { run_id: seg[2], rows: r.meta.changes });
      return json({ ok: true, deleted: r.meta.changes });
    }
    if (seg[0] === 'compare' && seg[1] === 'rows' && seg[2] && method === 'DELETE') {
      await db.prepare('DELETE FROM compare_runs WHERE id = ?').bind(parseInt(seg[2], 10)).run();
      await audit(env, who, 'compare.delete_row', { id: parseInt(seg[2], 10) });
      return json({ ok: true });
    }
    if (path === '/compare/runs' && method === 'GET') {
      return json((await db.prepare(`SELECT run_id, MIN(ts) AS ts, MAX(cap_usd) AS cap_usd, COUNT(*) AS rows, SUM(status = 'pending') AS pending, SUM(status = 'done') AS done,
          SUM(status = 'error') AS errors, SUM(cost_micro) AS cost_micro, COUNT(DISTINCT model_id) AS models FROM compare_runs GROUP BY run_id ORDER BY ts DESC LIMIT 30`).all()).results);
    }
    if (seg[0] === 'compare' && seg[1] === 'runs' && seg[2] && method === 'GET') {
      return json((await db.prepare('SELECT * FROM compare_runs WHERE run_id = ? ORDER BY id').bind(seg[2]).all()).results);
    }

    if (path === '/overview') return overview(env, Math.min(parseInt(url.searchParams.get('days') ?? '30', 10) || 30, 365));

    // --- Szolgáltatók ---
    if (seg[0] === 'providers') {
      if (method === 'GET' && seg.length === 1) {
        const r = await db.prepare('SELECT * FROM providers ORDER BY rowid').all<ProviderRow>();
        return json(r.results.map(({ key_enc, ...p }) => ({ ...p, has_key: !!key_enc })));
      }
      if (method === 'POST' && seg.length === 1) {
        const id = String(body.id ?? '').toLowerCase();
        if (!/^[a-z0-9_-]{2,32}$/.test(id) || !body.name || !/^https:\/\//.test(body.base_url ?? '')) return errorJson(400, 'bad_input', 'érvénytelen adatok (id, név, https alap-URL)');
        await db.prepare("INSERT INTO providers (id, kind, name, base_url, enabled, updated_at) VALUES (?, 'compat', ?, ?, 0, ?)")
          .bind(id, String(body.name), String(body.base_url), Date.now()).run();
        await audit(env, who, 'provider.create', { id });
        return json({ ok: true });
      }
      const id = seg[1]!;
      if (method === 'PUT' && seg.length === 2) {
        await db.prepare('UPDATE providers SET enabled = COALESCE(?, enabled), name = COALESCE(?, name), base_url = COALESCE(?, base_url), updated_at = ? WHERE id = ?')
          .bind(body.enabled == null ? null : (body.enabled ? 1 : 0), body.name ?? null, body.base_url ?? null, Date.now(), id).run();
        await audit(env, who, 'provider.update', { id, enabled: body.enabled });
        return json({ ok: true });
      }
      if (seg[2] === 'key' && method === 'PUT') {
        const key = String(body.key ?? '').trim();
        if (key.length < 8) return errorJson(400, 'bad_key', 'túl rövid kulcs');
        await db.prepare("UPDATE providers SET key_enc = ?, key_last4 = ?, status = 'ok', status_detail = NULL, updated_at = ? WHERE id = ?")
          .bind(await encryptSecret(key, env.MASTER_KEY), key.slice(-4), Date.now(), id).run();
        await audit(env, who, 'provider.key.set', { id }); // a kulcs értéke nem kerül a naplóba
        return json({ ok: true });
      }
      if (seg[2] === 'key' && method === 'DELETE') {
        await db.prepare("UPDATE providers SET key_enc = NULL, key_last4 = NULL, enabled = 0, updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
        await audit(env, who, 'provider.key.delete', { id });
        return json({ ok: true });
      }
      if (seg[2] === 'test' && method === 'POST') return testProvider(env, id, fetchFn);
      if (seg[2] === 'reset' && method === 'POST') {
        await db.prepare("UPDATE providers SET status = 'ok', status_detail = NULL WHERE id = ?").bind(id).run();
        await audit(env, who, 'provider.reset', { id });
        return json({ ok: true });
      }
    }

    // --- Katalógus: automatikus modell-/ár-betöltés ---
    if (path === '/catalog/sync' && method === 'POST') {
      const r = await syncCatalog(env, fetchFn);
      await audit(env, who, 'catalog.sync', { updated: r.updated.length, warnings: r.warnings.length });
      return json(r);
    }
    if (path === '/catalog/stats' && method === 'GET') {
      return json((await db.prepare(`SELECT c.provider_id, p.name AS provider_name, COUNT(*) AS n FROM catalog c JOIN providers p ON p.id = c.provider_id
        WHERE p.key_enc IS NOT NULL AND c.model NOT LIKE '%:batch' GROUP BY c.provider_id`).all()).results);
    }
    if (path === '/catalog/vendors' && method === 'GET') {
      // Gyártó szerinti csoportosítás (az azonosító "gyártó/modell" alakú, pl. OpenRouteren).
      return json((await db.prepare(`SELECT substr(c.model, 1, instr(c.model, '/') - 1) AS vendor, COUNT(*) AS n FROM catalog c JOIN providers p ON p.id = c.provider_id
        WHERE p.key_enc IS NOT NULL AND instr(c.model, '/') > 0 AND c.model NOT LIKE '%:batch' GROUP BY vendor ORDER BY n DESC LIMIT 40`).all()).results);
    }
    if (path === '/catalog' && method === 'GET') {
      // Csak azoknak a szolgáltatóknak a modelljei, amelyekhez van kulcs; a :batch (késleltetett feldolgozású) változatok nem valók élő kérésekhez.
      const pid = url.searchParams.get('provider_id');
      const q = '%' + (url.searchParams.get('q') ?? '') + '%';
      const offset = Math.max(parseInt(url.searchParams.get('offset') ?? '0', 10) || 0, 0);
      const vendors = (url.searchParams.get('vendors') ?? '').split(',').map((v) => v.trim().replace(/\/$/, '')).filter((v) => /^[~\w.-]{1,40}$/.test(v)).slice(0, 20);   // több gyártó is választható (VAGY kapcsolat)
      const vend = vendors.length ? ` AND (${vendors.map(() => "c.model LIKE ? ESCAPE '\\'").join(' OR ')})` : '';
      const rows = await db.prepare(`SELECT c.*, p.name AS provider_name,
          EXISTS(SELECT 1 FROM models m WHERE m.provider_id = c.provider_id AND m.model = c.model) AS added
        FROM catalog c JOIN providers p ON p.id = c.provider_id
        WHERE p.key_enc IS NOT NULL AND c.model NOT LIKE '%:batch' AND (? IS NULL OR c.provider_id = ?) AND (c.model LIKE ? OR c.display_name LIKE ?)${vend}
        ORDER BY c.provider_id, c.model LIMIT 50 OFFSET ?`).bind(pid, pid, q, q, ...vendors.map((v) => v.replace(/[\\%_]/g, (ch) => '\\' + ch) + '/%'), offset).all();
      return json(rows.results);
    }

    // --- Modellek ---
    if (seg[0] === 'models') {
      if (method === 'GET') {
        const r = await db.prepare('SELECT m.*, p.name AS provider_name FROM models m JOIN providers p ON p.id = m.provider_id ORDER BY p.rowid, m.id').all();
        return json(r.results);
      }
      if (method === 'POST' && seg.length === 1) {
        if (!body.provider_id || !body.model) return errorJson(400, 'bad_input', 'provider_id és model kell');
        const cat = await db.prepare('SELECT * FROM catalog WHERE provider_id = ? AND model = ?').bind(body.provider_id, String(body.model).trim()).first<any>();
        const manual = body.price_in != null && body.price_in !== '' && (num(body.price_in) > 0 || num(body.price_out) > 0);
        const auto = !manual;
        await db.prepare(`INSERT INTO models (provider_id, model, label, price_in, price_out, price_mode, price_source, price_updated_at, lifecycle, retires_at, retire_source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(body.provider_id, String(body.model).trim(), body.label ?? cat?.display_name ?? null,
            manual ? num(body.price_in) : (cat?.price_in ?? 0), manual ? num(body.price_out) : (cat?.price_out ?? 0),
            auto ? 'auto' : 'manual', manual ? 'manual' : (cat?.price_in != null ? 'catalog' : null), cat?.price_in != null ? Date.now() : null,
            cat?.lifecycle ?? null, cat?.retires_at ?? null, cat?.retires_at ? 'catalog' : null).run();
        await audit(env, who, 'model.create', { provider: body.provider_id, model: body.model });
        return json({ ok: true });
      }
      const id = parseInt(seg[1] ?? '', 10);
      if (method === 'PUT' && seg.length === 2) {
        const priceEdit = body.price_in != null || body.price_out != null;
        await db.prepare(`UPDATE models SET label = COALESCE(?, label), price_in = COALESCE(?, price_in), price_out = COALESCE(?, price_out), status = COALESCE(?, status),
            price_mode = COALESCE(?, price_mode), price_source = CASE WHEN ? THEN 'manual' ELSE price_source END, price_updated_at = CASE WHEN ? THEN ? ELSE price_updated_at END WHERE id = ?`)
          .bind(body.label ?? null, body.price_in ?? null, body.price_out ?? null, ['ok', 'disabled'].includes(body.status) ? body.status : null,
            ['auto', 'manual'].includes(body.price_mode) ? body.price_mode : (priceEdit ? 'manual' : null), priceEdit ? 1 : 0, priceEdit ? 1 : 0, Date.now(), id).run();
        await audit(env, who, 'model.update', { id });
        return json({ ok: true });
      }
      if (seg[2] === 'reset' && method === 'POST') {
        await db.prepare("UPDATE models SET status = 'ok', status_detail = NULL WHERE id = ?").bind(id).run();
        await audit(env, who, 'model.reset', { id });
        return json({ ok: true });
      }
      if (method === 'DELETE' && seg.length === 2) {
        await db.batch([db.prepare('DELETE FROM routes WHERE model_id = ?').bind(id), db.prepare('DELETE FROM models WHERE id = ?').bind(id)]);
        await audit(env, who, 'model.delete', { id });
        return json({ ok: true });
      }
    }

    // --- Receptképek (AI-kép): állapot, próbaképek, közös képek ---
    if (seg[0] === 'images') {
      if (seg.length === 1 && method === 'GET') {
        const cfg = await imageSettings(env); const use = await imageUsageToday(env); const adm = await imageAdminToday(env); const or = await orModels(env);
        const list = (await db.prepare("SELECT fingerprint, created_at, kind, title, model, mime, width, height, bytes, cost_usd_micro, latency_ms FROM recipe_images WHERE kind != 'compare' ORDER BY created_at DESC LIMIT 200").all()).results;
        const cmp = (await db.prepare("SELECT fingerprint, created_at, title, model, width, height, bytes, cost_usd_micro, latency_ms, description FROM recipe_images WHERE kind = 'compare' ORDER BY created_at DESC LIMIT 300").all()).results;
        const tot = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS b FROM recipe_images').first<{ n: number; b: number }>();
        const usd = (m: number | null) => (m == null ? null : m / 1e6);
        const hidden = await hiddenModels(env);
        const meas = new Map((await db.prepare("SELECT model, AVG(cost_usd_micro) AS c FROM recipe_images WHERE kind = 'compare' AND cost_usd_micro > 0 GROUP BY model").all<{ model: string; c: number }>()).results.map((r) => [r.model, r.c / 1e6]));
        const vendorOf = (id: string) => id.split('/')[0]!.replace(/^@cf$/, 'cloudflare');
        const all = [
          ...IMAGE_MODELS.map((m) => ({ id: m.id, label: m.label, note: m.note, paid: m.paid, sizable: m.sizable, est_usd: usd(m.micro(cfg.width, cfg.height)), provider: 'Workers AI', vendor: m.id.split('/')[1] ?? 'cloudflare', rec: isRecommended(m.id, m.label) })),
          ...or.map((m) => ({ id: OR_PREFIX + m.id, label: m.name, note: 'OpenRouter', raw_price: m.price_note, token_based: m.price_usd != null && m.price_usd < 0.001, paid: true, sizable: false, est_usd: orPerImageUsd(m.price_usd), provider: 'OpenRouter', vendor: vendorOf(m.id), rec: isRecommended(m.id, m.name) })),
        ].map((m) => ({ ...m, measured_usd: meas.get(m.id) ?? null }));
        const models = all.filter((m) => !hidden.includes(m.id) || m.id === cfg.model);
        const hiddenList = all.filter((m) => hidden.includes(m.id)).map((m) => ({ id: m.id, label: m.label }));
        return json({ settings: cfg, today: { count: use.count, cost_usd: use.costMicro / 1e6 }, today_admin: { count: adm.count, cost_usd: adm.costMicro / 1e6 }, est_cost_usd: usd(estimateCostMicro(cfg.width, cfg.height, cfg.model, or)), models, hidden: hiddenList, or_priced: or.filter((m) => m.price_usd != null).length, or_total: or.length, compare: cmp,
          ai_binding: !!env.AI || env.IMAGE_MOCK === '1', stored: { count: tot?.n ?? 0, bytes: tot?.b ?? 0 }, images: list });
      }
      if (seg[1] === 'or-refresh' && method === 'POST') {   // OpenRouter képmodell-lista frissítése a tárolt kulccsal
        try {
          const l = await fetchOrImageModels(env);
          await setSetting(env, 'image_or_models', JSON.stringify(l));
          await audit(env, who, 'image.or_refresh', { count: l.length });
          return json({ ok: true, count: l.length });
        } catch (e) { return errorJson(502, 'or_failed', (e as Error).message); }
      }
      if (seg[1] === 'describe' && method === 'POST') {   // vizuális leírás az összehasonlításhoz: egyszer készül, minden modell ugyanazt kapja
        const inp = parseImageInput({ title: body.title, ingredients: String(body.ingredients ?? '').split(',').map((x: string) => x.trim()) });
        if (!inp || !checkImageInput(inp)) return errorJson(400, 'bad_request', 'érvénytelen cím vagy hozzávalók');
        const d = await describeDish(env, inp.title, inp.ingredients, crypto.randomUUID());
        if (!d) return errorJson(502, 'describe_failed', 'a leírást adó szövegmodell nem válaszolt');
        return json({ ok: true, description: d.text, cost_usd: d.costMicro / 1e6 });
      }
      if (seg[1] === 'or-prices' && method === 'POST') {   // képenkénti árak a végpontonkénti árazásból, részletekben
        try { return json({ ok: true, ...(await fillOrPrices(env, Math.max(0, Number(body.offset) | 0), 30)) }); } catch (e) { return errorJson(502, 'or_failed', (e as Error).message); }
      }
      if (seg[1] === 'hide' && method === 'POST') {   // modellek törlése a listából (nem jönnek vissza a frissítéskor)
        const ids: string[] = (Array.isArray(body.ids) ? body.ids : []).map(String);
        if (ids.includes((await imageSettings(env)).model)) return errorJson(400, 'in_use', 'az éppen használt képmodellt nem lehet törölni: előbb válassz másikat');
        const cur = await hiddenModels(env);
        await setSetting(env, 'image_models_hidden', JSON.stringify([...new Set([...cur, ...ids])]));
        await audit(env, who, 'image.models_hide', { count: ids.length });
        return json({ ok: true });
      }
      if (seg[1] === 'restore' && method === 'POST') {
        const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const cur = await hiddenModels(env);
        await setSetting(env, 'image_models_hidden', JSON.stringify(body.all ? [] : cur.filter((x) => !ids.includes(x))));
        return json({ ok: true });
      }
      if (seg[1] === 'compare' && method === 'POST') {   // egy kép egy modellel (a kliens sorban hívja; költségplafon a kliensnél és itt is)
        const model = String(body.model ?? ''); const or = await orModels(env);
        if (!isKnownImageModel(model, or)) return errorJson(400, 'bad_model', 'ismeretlen képmodell');
        const inp = parseImageInput({ title: body.title, ingredients: String(body.ingredients ?? '').split(',').map((x: string) => x.trim()) });
        if (!inp || !checkImageInput(inp)) return errorJson(400, 'bad_request', 'érvénytelen cím vagy hozzávalók');
        const cfg = await imageSettings(env);
        const est = estimateCostMicro(cfg.width, cfg.height, model, or);
        const hour = (await db.prepare("SELECT COALESCE(SUM(cost_usd_micro),0) AS c FROM recipe_images WHERE kind = 'compare' AND created_at > ?").bind(Date.now() - 3600_000).first<{ c: number }>())?.c ?? 0;
        if (hour + (est ?? 20000) > 2e6) return errorJson(429, 'compare_cap', 'óránként legfeljebb 2 USD értékű összehasonlító kép készülhet');
        const r = await recipeImage(env, inp, { principalId: null, planId: null, requestId: crypto.randomUUID(), sample: true, model, kind: 'compare', description: typeof body.description === 'string' ? body.description.slice(0, 600) : null, noDescribe: !body.description });
        if (!r.ok) return errorJson(502, r.code, 'a kép nem készült el' + ('detail' in r && r.detail ? ': ' + r.detail : ''));
        return json({ ok: true, fingerprint: r.stored_fp, cost_usd: r.cost_micro / 1e6, latency_ms: r.latency_ms, description: r.description, width: r.image.width, height: r.image.height });
      }
      if (seg[1] === 'compare' && method === 'DELETE') { await deleteImages(env, 'compare'); await audit(env, who, 'image.compare_clear'); return json({ ok: true }); }
      if (seg.length === 1 && method === 'POST') {   // próbakép: a funkció-kapcsolótól függetlenül, a napi korláton belül
        const inp = parseImageInput({ title: body.title, ingredients: String(body.ingredients ?? '').split(',').map((x: string) => x.trim()) });
        if (!inp) return errorJson(400, 'bad_request', 'cím és legalább egy hozzávaló kell (vesszővel elválasztva)');
        if (!checkImageInput(inp)) return errorJson(422, 'off_topic', 'a szöveg a témakorlát szűrőjén fennakadt');
        const r = await recipeImage(env, inp, { principalId: null, planId: null, requestId: crypto.randomUUID(), sample: true });
        await audit(env, who, 'image.sample', { title: inp.title, ok: r.ok });
        if (!r.ok) return errorJson(502, r.code, 'a próbakép nem készült el' + ('detail' in r && r.detail ? ': ' + r.detail : ''));
        return json({ ok: true });
      }
      const fp = decodeURIComponent(seg[1] ?? '');
      if (seg[2] === 'data' && method === 'GET') {
        const row = await db.prepare('SELECT mime, data_b64 FROM recipe_images WHERE fingerprint = ?').bind(fp).first<{ mime: string; data_b64: string }>();
        if (!row) return errorJson(404, 'not_found', 'nincs ilyen kép');
        return new Response(b64decode(await loadImageB64(env, fp, row.data_b64)), { headers: { 'content-type': row.mime, 'cache-control': 'private, max-age=3600' } });
      }
      if (seg.length === 2 && method === 'DELETE') {
        await deleteImages(env, 'one', fp);
        await audit(env, who, 'image.delete', { fp: fp.slice(0, 12) });
        return json({ ok: true });
      }
    }

    // --- Feladatok és útvonalak ---
    if (seg[0] === 'tasks') {
      if (method === 'GET') {
        const t = await db.prepare('SELECT * FROM tasks ORDER BY rowid').all<any>();
        const r = await db.prepare('SELECT task_id, position, model_id FROM routes ORDER BY task_id, position').all<any>();
        return json(t.results.map((x) => ({ ...x, routes: r.results.filter((y) => y.task_id === x.id).map((y) => y.model_id) })));
      }
      const id = seg[1]!;
      if (method === 'PUT' && seg.length === 2) {
        if (body.schema_json) { try { JSON.parse(body.schema_json); } catch { return errorJson(400, 'bad_schema', 'a séma nem érvényes JSON'); } }
        await db.prepare(`UPDATE tasks SET system_prompt = COALESCE(?, system_prompt), schema_json = COALESCE(?, schema_json),
            max_output_tokens = COALESCE(?, max_output_tokens), max_input_chars = COALESCE(?, max_input_chars),
            temperature = ?, cache_recipes = COALESCE(?, cache_recipes) WHERE id = ?`)
          .bind(body.system_prompt ?? null, body.schema_json ?? null, body.max_output_tokens ?? null, body.max_input_chars ?? null,
            body.temperature ?? null, body.cache_recipes == null ? null : (body.cache_recipes ? 1 : 0), id).run();
        await audit(env, who, 'task.update', { id });
        return json({ ok: true });
      }
      if (seg[2] === 'routes' && method === 'PUT') {
        const ids: number[] = (Array.isArray(body.model_ids) ? body.model_ids : []).map(Number).filter(Number.isInteger);
        await db.batch([
          db.prepare('DELETE FROM routes WHERE task_id = ?').bind(id),
          ...ids.map((m, i) => db.prepare('INSERT INTO routes (task_id, position, model_id) VALUES (?, ?, ?)').bind(id, i, m)),
        ]);
        await audit(env, who, 'task.routes', { id, model_ids: ids });
        return json({ ok: true });
      }
    }

    // --- Csomagok, limitek, termékek ---
    if (path === '/plans' && method === 'GET') {
      const p = await db.prepare('SELECT * FROM plans ORDER BY rowid').all();
      const l = await db.prepare('SELECT * FROM limits').all();
      return json({ plans: p.results, limits: l.results });
    }
    if (seg[0] === 'plans' && method === 'PUT' && seg.length === 2) {
      await db.prepare('UPDATE plans SET ai_enabled = COALESCE(?, ai_enabled), label = COALESCE(?, label) WHERE id = ?')
        .bind(body.ai_enabled == null ? null : (body.ai_enabled ? 1 : 0), body.label ?? null, seg[1]).run();
      await audit(env, who, 'plan.update', { id: seg[1], ai_enabled: body.ai_enabled });
      return json({ ok: true });
    }
    if (path === '/limits' && method === 'PUT') {
      const v = Math.max(0, Math.min(1000, Math.floor(num(body.per_week))));
      await db.prepare('INSERT INTO limits (plan_id, task_id, per_week) VALUES (?, ?, ?) ON CONFLICT(plan_id, task_id) DO UPDATE SET per_week = excluded.per_week')
        .bind(body.plan_id, body.task_id, v).run();
      await audit(env, who, 'limit.set', { plan: body.plan_id, task: body.task_id, per_week: v });
      return json({ ok: true });
    }
    if (seg[0] === 'products') {
      if (method === 'GET') return json((await db.prepare('SELECT * FROM products ORDER BY product_id').all()).results);
      if (method === 'PUT') {
        if (!body.product_id || !['subscription', 'credit_pack'].includes(body.kind)) return errorJson(400, 'bad_input', 'érvénytelen termék');
        await db.prepare(`INSERT INTO products (product_id, kind, plan_id, credits, enabled) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(product_id) DO UPDATE SET kind = excluded.kind, plan_id = excluded.plan_id, credits = excluded.credits, enabled = excluded.enabled`)
          .bind(body.product_id, body.kind, body.kind === 'subscription' ? body.plan_id ?? null : null,
            body.kind === 'credit_pack' ? Math.max(0, Math.floor(num(body.credits))) : 0, body.enabled === false ? 0 : 1).run();
        await audit(env, who, 'product.set', { product_id: body.product_id });
        return json({ ok: true });
      }
      if (method === 'DELETE' && seg[1]) {
        await db.prepare('DELETE FROM products WHERE product_id = ?').bind(decodeURIComponent(seg[1])).run();
        await audit(env, who, 'product.delete', { product_id: seg[1] });
        return json({ ok: true });
      }
    }

    // --- Felhasználók (álnevek) és kredit ---
    if (path === '/principal-names' && method === 'GET') {
      const r = (await db.prepare('SELECT principal_id, name FROM principal_names').all<{ principal_id: string; name: string }>()).results;
      return json(Object.fromEntries(r.map((x) => [x.principal_id, x.name])));
    }
    if (seg[0] === 'principal-names' && seg[1] && method === 'PUT') {
      const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) await db.prepare('DELETE FROM principal_names WHERE principal_id = ?').bind(seg[1]).run();
      else await db.prepare('INSERT INTO principal_names (principal_id, name, updated_at) VALUES (?, ?, ?) ON CONFLICT(principal_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at').bind(seg[1], name, Date.now()).run();
      await audit(env, who, 'principal.name', { principal: seg[1].slice(0, 8), set: !!name });
      return json({ ok: true });
    }
    if (path === '/principals' && method === 'GET') {
      return json((await db.prepare('SELECT * FROM principals ORDER BY last_seen DESC LIMIT 200').all()).results);
    }
    if (seg[0] === 'principals' && seg[2] === 'credits' && method === 'POST') {
      const delta = Math.floor(num(body.delta));
      if (!delta) return errorJson(400, 'bad_input', 'delta kell');
      await db.batch([
        db.prepare('UPDATE principals SET credits = credits + ? WHERE id = ?').bind(delta, seg[1]),
        db.prepare('INSERT INTO credit_ledger (principal_id, delta, reason, ref, created_at) VALUES (?, ?, ?, NULL, ?)').bind(seg[1], delta, 'admin', Date.now()),
      ]);
      await audit(env, who, 'credits.adjust', { principal: seg[1], delta, note: String(body.note ?? '').slice(0, 200) });
      return json({ ok: true });
    }

    // --- Használati napló ---
    if (path === '/usage' && method === 'GET') {
      const q = url.searchParams;
      const days = Math.min(parseInt(q.get('days') ?? '7', 10) || 7, 365);
      const where = ['ts >= ?']; const args: unknown[] = [Number(q.get('from_ms')) || Date.now() - days * 86400000];
      if (Number(q.get('to_ms'))) { where.push('ts < ?'); args.push(Number(q.get('to_ms'))); }
      const u = (q.get('user') ?? '').trim().slice(0, 60);
      if (u) { where.push('(principal_id LIKE ? OR principal_id IN (SELECT principal_id FROM principal_names WHERE name LIKE ?))'); args.push(u + '%', '%' + u + '%'); }
      if (q.get('final') !== '0') where.push('final = 1');
      for (const k of ['task_id', 'provider_id', 'plan_id', 'principal_id'] as const) if (q.get(k)) { where.push(`${k} = ?`); args.push(q.get(k)); }
      if (q.get('ok')) { where.push('ok = ?'); args.push(q.get('ok') === '1' ? 1 : 0); }
      const limit = Math.min(parseInt(q.get('limit') ?? '50', 10) || 50, 200), offset = parseInt(q.get('offset') ?? '0', 10) || 0;
      const rows = await db.prepare(`SELECT * FROM usage_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all();
      const total = await db.prepare(`SELECT COUNT(*) AS n FROM usage_log WHERE ${where.join(' AND ')}`).bind(...args).first<{ n: number }>();
      return json({ rows: rows.results, total: total?.n ?? 0 });
    }

    // --- Receptgyorsítótár ---
    if (seg[0] === 'recipes') {
      if (method === 'GET' && seg.length === 1) {
        const sp = url.searchParams;
        const limit = Math.min(parseInt(sp.get('limit') ?? '50', 10) || 50, 200), offset = parseInt(sp.get('offset') ?? '0', 10) || 0;
        const where: string[] = [], args: unknown[] = [];
        const like = (s: string) => '%' + s.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
        const eq = (col: string, key: string) => { const v = sp.get(key); if (v) { where.push(`${col} = ?`); args.push(v); } };
        eq('status', 'status'); eq('language', 'language'); eq('provider_id', 'provider'); eq('model', 'model');
        for (const [col, key] of [['meal_types', 'meal'], ['tags', 'tag'], ['diet', 'diet'], ['allergen_groups', 'allergen']] as const) {
          const v = sp.get(key); if (v) { where.push(`${col} LIKE ? ESCAPE '\\'`); args.push(like('"' + v + '"')); }
        }
        const avoid = sp.get('avoid');   // olyan recept, amely NEM tartalmazza ezt az allergéncsoportot
        if (avoid) { where.push("allergen_groups NOT LIKE ? ESCAPE '\\'"); args.push(like('"' + avoid + '"')); }
        const refined = sp.get('refined'); if (refined === '1') where.push("params_json LIKE '%refined_by%'"); if (refined === '0') where.push("params_json NOT LIKE '%refined_by%'");
        const sv = parseInt(sp.get('servings') ?? '', 10); if (sv) { where.push("json_extract(params_json, '$.servings') = ?"); args.push(sv); }
        const mm = parseInt(sp.get('max_minutes') ?? '', 10); if (mm) { where.push("json_extract(recipe_json, '$.time_minutes') <= ?"); args.push(mm); }
        const q = (sp.get('q') ?? '').trim().slice(0, 80);   // szabad szöveg: cím, hozzávalók, lépések, címkék, paraméterek
        if (q) for (const w of q.split(/\s+/).slice(0, 5)) { where.push("(title LIKE ? ESCAPE '\\' OR recipe_json LIKE ? ESCAPE '\\' OR params_json LIKE ? ESCAPE '\\')"); args.push(like(w), like(w), like(w)); }
        const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
        const rows = await db.prepare(`SELECT id, created_at, language, title, meal_types, tags, diet, allergen_groups, params_json, provider_id, model, status, uses,
            json_extract(recipe_json, '$.time_minutes') AS time_minutes, json_extract(recipe_json, '$.servings') AS servings
            FROM recipes ${W} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all();
        const total = await db.prepare(`SELECT COUNT(*) AS n FROM recipes ${W}`).bind(...args).first<{ n: number }>();
        return json({ rows: rows.results, total: total?.n ?? 0 });
      }
      const id = parseInt(seg[1] ?? '', 10);
      if (method === 'GET' && seg[1]) {   // egy recept teljes tartalma (felhasználó- és kérésazonosító nélkül, ilyet a tábla nem tárol)
        const r = await db.prepare('SELECT id, created_at, language, title, recipe_json, meal_types, tags, diet, allergen_groups, params_json, provider_id, model, status, uses FROM recipes WHERE id = ?').bind(id).first<any>();
        return r ? json({ ...r, recipe: JSON.parse(r.recipe_json) }) : errorJson(404, 'not_found', 'nincs ilyen recept');
      }
      if (method === 'PUT' && ['new', 'approved', 'hidden'].includes(body.status)) {
        await db.prepare('UPDATE recipes SET status = ? WHERE id = ?').bind(body.status, id).run();
        await audit(env, who, 'recipe.status', { id, status: body.status });
        return json({ ok: true });
      }
      if (method === 'DELETE') {
        await db.prepare('DELETE FROM recipes WHERE id = ?').bind(id).run();
        await audit(env, who, 'recipe.delete', { id });
        return json({ ok: true });
      }
    }

    // --- Beállítások, riasztások, audit ---
    if (path === '/settings') {
      if (method === 'GET') {
        const out: Record<string, string> = {};
        for (const k of SETTING_KEYS) out[k] = await getSetting(env, k, '');
        return json(out);
      }
      if (method === 'PUT') {
        if (body.image_model != null && !isKnownImageModel(body.image_model, await orModels(env))) return errorJson(400, 'bad_model', 'ismeretlen képmodell');
        for (const [k, v] of Object.entries(body)) if (SETTING_KEYS.includes(k)) await setSetting(env, k, String(v));
        await audit(env, who, 'settings.update', body);
        return json({ ok: true });
      }
    }
    if (path === '/badges' && method === 'GET') {   // a bal oldali menü piros jelvényei
      const seen = parseInt(await getSetting(env, 'alerts_seen_ts', '0'), 10) || 0;
      const rn = await db.prepare("SELECT COUNT(*) AS n FROM recipes WHERE status = 'new'").first<{ n: number }>();
      const an = await db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE dismissed = 0 AND ts > ?').bind(seen).first<{ n: number }>();
      return json({ recipes: rn?.n ?? 0, alerts: an?.n ?? 0 });
    }
    if (path === '/alerts/seen' && method === 'POST') { await setSetting(env, 'alerts_seen_ts', String(Date.now())); return json({ ok: true }); }
    if (path === '/alerts' && method === 'GET') return json((await db.prepare('SELECT * FROM alerts WHERE dismissed = 0 ORDER BY id DESC LIMIT 100').all()).results);
    if (seg[0] === 'alerts' && seg[1] && seg[1] !== 'seen' && method === 'DELETE') {   // kuka: elrejtés (az azonos riasztás 30 napig nem jön vissza)
      await db.prepare('UPDATE alerts SET dismissed = 1 WHERE id = ?').bind(parseInt(seg[1], 10)).run();
      return json({ ok: true });
    }
    if (path === '/alerts' && method === 'DELETE') { await db.prepare('UPDATE alerts SET dismissed = 1 WHERE dismissed = 0').run(); await audit(env, who, 'alerts.dismiss_all'); return json({ ok: true }); }
    if (path === '/audit' && method === 'GET') return json((await db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200').all()).results);
  } catch (e) {
    return errorJson(500, 'admin_error', (e as Error).message);
  }
  return errorJson(404, 'not_found', 'ismeretlen admin végpont');
}

async function testProvider(env: Env, id: string, fetchFn?: FetchFn): Promise<Response> {
  const p = await env.DB.prepare('SELECT * FROM providers WHERE id = ?').bind(id).first<ProviderRow>();
  if (!p) return errorJson(404, 'not_found', 'nincs ilyen szolgáltató');
  if (!p.key_enc) return errorJson(400, 'no_key', 'nincs API-kulcs beállítva');
  const t0 = Date.now();
  try {
    const key = await decryptSecret(p.key_enc, env.MASTER_KEY);
    const names = await listModels({ kind: p.kind, baseUrl: p.base_url, apiKey: key, extraHeaders: extraHeadersFor(p.id) }, fetchFn);
    const configured = await env.DB.prepare('SELECT id, model FROM models WHERE provider_id = ?').bind(id).all<{ id: number; model: string }>();
    const missing = configured.results.filter((m) => !names.includes(m.model)).map((m) => m.model);
    return json({ ok: true, latency_ms: Date.now() - t0, model_count: names.length, missing_models: missing, sample: names.slice(0, 15) });
  } catch (e) {
    return json({ ok: false, latency_ms: Date.now() - t0, error: (e as Error).message.slice(0, 300) });
  }
}

async function overview(env: Env, days: number): Promise<Response> {
  const since = Date.now() - days * 86400000;
  const db = env.DB;
  const day = "strftime('%Y-%m-%d', ts/1000, 'unixepoch')";
  const [daily, byProvider, byPlan, byTask, errors, totals, lat, top, alerts] = await Promise.all([
    db.prepare(`SELECT ${day} AS day, SUM(final) AS requests, SUM(CASE WHEN final=1 AND ok=1 THEN 1 ELSE 0 END) AS ok_requests,
        SUM(in_tokens) AS in_tokens, SUM(out_tokens) AS out_tokens, SUM(cost_usd_micro) AS cost_micro
        FROM usage_log WHERE ts >= ? GROUP BY day ORDER BY day`).bind(since).all(),
    db.prepare(`SELECT provider_id, model, COUNT(*) AS attempts, SUM(final) AS finals, SUM(ok) AS ok_n, SUM(in_tokens) AS in_tokens,
        SUM(out_tokens) AS out_tokens, SUM(cost_usd_micro) AS cost_micro, AVG(latency_ms) AS avg_ms
        FROM usage_log WHERE ts >= ? GROUP BY provider_id, model ORDER BY cost_micro DESC`).bind(since).all(),
    db.prepare(`SELECT plan_id, COUNT(*) AS requests, SUM(cost_usd_micro) AS cost_micro, COUNT(DISTINCT principal_id) AS users
        FROM usage_log WHERE ts >= ? AND final = 1 GROUP BY plan_id`).bind(since).all(),
    db.prepare(`SELECT task_id, COUNT(*) AS requests, SUM(cost_usd_micro) AS cost_micro FROM usage_log WHERE ts >= ? AND final = 1 GROUP BY task_id`).bind(since).all(),
    db.prepare(`SELECT error_class, COUNT(*) AS n FROM usage_log WHERE ts >= ? AND ok = 0 GROUP BY error_class ORDER BY n DESC`).bind(since).all(),
    db.prepare(`SELECT SUM(final) AS requests, SUM(CASE WHEN final=1 AND ok=1 THEN 1 ELSE 0 END) AS ok_requests, SUM(in_tokens) AS in_tokens, SUM(out_tokens) AS out_tokens,
        SUM(cost_usd_micro) AS cost_micro, COUNT(DISTINCT principal_id) AS users FROM usage_log WHERE ts >= ?`).bind(since).first(),
    db.prepare('SELECT latency_ms FROM usage_log WHERE ts >= ? AND ok = 1 ORDER BY latency_ms LIMIT 20000').bind(since).all<{ latency_ms: number }>(),
    db.prepare(`SELECT principal_id, plan_id, COUNT(*) AS requests, SUM(cost_usd_micro) AS cost_micro, SUM(in_tokens + out_tokens) AS tokens
        FROM usage_log WHERE ts >= ? AND final = 1 GROUP BY principal_id ORDER BY cost_micro DESC LIMIT 10`).bind(since).all(),
    db.prepare('SELECT * FROM alerts WHERE dismissed = 0 ORDER BY id DESC LIMIT 8').all(),
  ]);
  const l = lat.results.map((r) => r.latency_ms);
  const pct = (p: number) => (l.length ? l[Math.min(l.length - 1, Math.floor(l.length * p))] : null);
  return json({
    days, totals, usd_huf: parseFloat(await getSetting(env, 'usd_huf', '360')),
    latency: { p50: pct(0.5), p95: pct(0.95) },
    daily: daily.results, by_provider: byProvider.results, by_plan: byPlan.results, by_task: byTask.results,
    errors: errors.results, top_users: top.results, alerts: alerts.results,
    risks: await routeRisks(env),
    retiring: (await db.prepare("SELECT m.id, m.provider_id, m.model, m.retires_at, m.retire_source FROM models m WHERE m.retires_at IS NOT NULL AND m.status = 'ok' ORDER BY m.retires_at LIMIT 20").all()).results,
    sync: { at: parseInt(await getSetting(env, 'last_sync_at', '0'), 10), result: await getSetting(env, 'last_sync_result', '') },
  });
}
