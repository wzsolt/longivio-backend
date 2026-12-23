import type { Env } from './types.ts';
import { getSetting } from './settings.ts';
import { sha256Hex } from './crypto.ts';
import { fingerprint } from './recipes.ts';
import { precheckInput } from './guard.ts';

/** Workers AI listaár: 1000 neuron = 0,011 USD; a FLUX.2 klein 4B kimenete 26,05 neuron / 512×512 csempe. Mikro-USD / neuron = 11. */
const NEURON_MICRO_USD = 11;
const MAX_STORED_BYTES = 1_500_000;   // a D1 sor 2 MB-nál nem lehet nagyobb (base64-gyel együtt)

export interface ImageSettings { enabled: boolean; model: string; width: number; height: number; dailyMax: number; dailyUsd: number; storeMax: number; }

export async function imageSettings(env: Env): Promise<ImageSettings> {
  const g = (k: string, d: string) => getSetting(env, k, d);
  const num = (v: string, d: number, lo: number, hi: number) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d; };
  return {
    enabled: (await g('recipe_image_enabled', '0')) === '1',
    model: (await g('image_model', '@cf/black-forest-labs/flux-2-klein-4b')).trim(),
    width: Math.round(num(await g('image_width', '768'), 768, 256, 1024) / 16) * 16,
    height: Math.round(num(await g('image_height', '512'), 512, 256, 1024) / 16) * 16,
    dailyMax: num(await g('image_daily_max', '150'), 150, 0, 100000),
    dailyUsd: num(await g('image_daily_usd', '0.05'), 0.05, 0, 1000),
    storeMax: num(await g('image_store_max', '300'), 300, 0, 100000),
  };
}

/** A szerver által hívható képmodellek (Workers AI). Az ár listaár-alapú becslés a megadott méretre; `paid`: a napi ingyenes keret kevés lehet hozzá. */
export const IMAGE_MODELS: { id: string; label: string; note: string; paid: boolean; sizable: boolean; micro: (w: number, h: number) => number }[] = [
  { id: '@cf/black-forest-labs/flux-2-klein-4b', label: 'FLUX.2 klein 4B (ajánlott, legolcsóbb)', note: 'neuron-alapú, 4 lépés', paid: false, sizable: true,
    micro: (w, h) => Math.round(Math.ceil(w / 512) * Math.ceil(h / 512) * 26.05 * NEURON_MICRO_USD) },
  { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 schnell', note: 'a méret nem állítható (a modell fix, kb. 1024×1024 képet ad); neuron-alapú: 4,8 / csempe + 9,6 / lépés', paid: false, sizable: false,
    micro: () => Math.round(4 * (4.8 + 4 * 9.6) * NEURON_MICRO_USD) },
  { id: '@cf/black-forest-labs/flux-2-klein-9b', label: 'FLUX.2 klein 9B (jobb minőség, drágább)', note: 'megapixel-alapú: ~0,015 USD az első megapixelre', paid: true, sizable: true,
    micro: (w, h) => Math.round(15000 * Math.max(1, (w * h) / 1e6)) },
];

/** Becsült költség mikro-USD-ban. Ismeretlen (kézzel beírt régi) modellnél a klein 4B árát használjuk. */
export function estimateCostMicro(width: number, height: number, model = IMAGE_MODELS[0]!.id): number {
  return (IMAGE_MODELS.find((m) => m.id === model) ?? IMAGE_MODELS[0]!).micro(width, height);
}

/** A mai (UTC) kép-használat a használati naplóból: darab és költség. A Cloudflare ingyenes kerete is UTC-éjfélkor nullázódik. */
export async function imageUsageToday(env: Env, ms = Date.now()): Promise<{ count: number; costMicro: number }> {
  const d = new Date(ms); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const r = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE task_id = 'recipe_image' AND ok = 1 AND ts >= ?")
    .bind(start).first<{ n: number; c: number }>();
  return { count: r?.n ?? 0, costMicro: r?.c ?? 0 };
}

/** Bemenet: a cím (max 100 karakter) és a hozzávalók nevei (max 12). Más nem megy a képmodellhez. */
export function parseImageInput(body: any): { language: string; title: string; ingredients: string[] } | null {
  const rec = body?.recipe ?? body;
  const title = typeof rec?.title === 'string' ? rec.title.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  const raw: any[] = Array.isArray(rec?.ingredients) ? rec.ingredients : [];
  const ingredients = raw.map((i) => (typeof i === 'string' ? i : typeof i?.name === 'string' ? i.name : ''))
    .map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean).slice(0, 12);
  if (!title || !ingredients.length) return null;
  return { language: typeof body?.language === 'string' ? body.language.slice(0, 8) : 'hu', title, ingredients };
}

export function checkImageInput(inp: { title: string; ingredients: string[] }): boolean {
  return precheckInput(JSON.stringify({ title: inp.title, ingredients: inp.ingredients }));
}

export async function buildPrompt(env: Env, title: string, ingredients: string[]): Promise<string> {
  const t = await env.DB.prepare("SELECT system_prompt FROM tasks WHERE id = 'recipe_image'").first<{ system_prompt: string }>();
  const tpl = t?.system_prompt || 'Professional food photography of {title}, made with {ingredients}. No text.';
  return tpl.replaceAll('{title}', title).replaceAll('{ingredients}', ingredients.join(', '));
}

export interface Generated { bytes: Uint8Array; mime: string; }

function sniffMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46) return 'image/webp';
  return 'application/octet-stream';
}

export function b64decode(s: string): Uint8Array {
  const bin = atob(s.replace(/^data:[^,]+,/, '')); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64encode(b: Uint8Array): string {
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// 1×1 képpont, csak a helyi teszthez (IMAGE_MOCK=1)
const MOCK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Egy kép elkészítése a beállított Workers AI modellel. A FLUX.2 modellek multipart űrlapot várnak, a régebbiek JSON-t. */
export async function generateImage(env: Env, model: string, prompt: string, width: number, height: number): Promise<Generated> {
  if (env.IMAGE_MOCK === '1') return { bytes: b64decode(MOCK_PNG), mime: 'image/png' };
  if (!env.AI) throw new Error('nincs Workers AI kötés');
  let out: any;
  if (/flux-2/.test(model)) {
    const run = (withSize: boolean) => {
      const form = new FormData();
      form.append('prompt', prompt);
      if (withSize) { form.append('width', String(width)); form.append('height', String(height)); }
      const resp = new Response(form);
      return env.AI!.run(model, { multipart: { body: resp.body, contentType: resp.headers.get('content-type') } });
    };
    // A dokumentáció a méret mezőit nem sorolja fel: ha a modell elutasítja, méret nélkül (a modell alapértelmezésével) újrapróbáljuk.
    try { out = await run(true); } catch (e: any) { if (/width|height|propert/i.test(String(e?.message))) out = await run(false); else throw e; }
  } else {
    out = await env.AI.run(model, { prompt, steps: 4 });   // FLUX.1 schnell: csak prompt és steps (a width/height nem engedélyezett)
  }
  return toImage(out);
}

/** A kép tényleges mérete a fejlécből (PNG vagy JPEG); ha nem olvasható, 0. */
export function imageSize(b: Uint8Array): { w: number; h: number } {
  if (b[0] === 0x89 && b[1] === 0x50) { const v = new DataView(b.buffer, b.byteOffset); return { w: v.getUint32(16), h: v.getUint32(20) }; }
  if (b[0] === 0xff && b[1] === 0xd8) {
    const v = new DataView(b.buffer, b.byteOffset); let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: v.getUint16(i + 5), w: v.getUint16(i + 7) };
      i += 2 + v.getUint16(i + 2);
    }
  }
  return { w: 0, h: 0 };
}

async function toImage(out: any): Promise<Generated> {
  let bytes: Uint8Array | null = null;
  if (out && typeof out === 'object' && typeof out.image === 'string') bytes = b64decode(out.image);
  else if (out && typeof out === 'object' && typeof out.result?.image === 'string') bytes = b64decode(out.result.image);
  else if (typeof out === 'string') bytes = b64decode(out);
  else if (out instanceof Uint8Array) bytes = out;
  else if (out instanceof ArrayBuffer) bytes = new Uint8Array(out);
  else if (out instanceof Response) bytes = new Uint8Array(await out.arrayBuffer());
  else if (out && typeof out.getReader === 'function') bytes = new Uint8Array(await new Response(out).arrayBuffer());
  if (!bytes || bytes.length < 100) throw new Error('a modell válasza nem kép: ' + (out && typeof out === 'object' ? Object.keys(out).join(',') : typeof out));
  const mime = sniffMime(bytes);
  if (mime === 'application/octet-stream') throw new Error('ismeretlen képformátum');
  return { bytes, mime };
}

async function logImage(env: Env, o: { requestId: string; principalId: string | null; planId: string | null; model: string; ok: boolean; err?: string; cost: number; latency: number }) {
  await env.DB.prepare(
    `INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, provider_id, model, ok, http_status, error_class, in_tokens, out_tokens, cost_usd_micro, latency_ms)
     VALUES (?, ?, 1, 1, ?, ?, 'recipe_image', 'workers-ai', ?, ?, ?, ?, 0, 0, ?, ?)`,
  ).bind(Date.now(), o.requestId, o.principalId, o.planId, o.model, o.ok ? 1 : 0, o.ok ? 200 : 502, o.err ?? null, o.cost, o.latency).run();
}

export type ImageResult =
  | { ok: true; image: { mime: string; data_base64: string; width: number; height: number }; shared: boolean; charged: boolean; model: string }
  | { ok: false; code: 'image_disabled' | 'image_unavailable' | 'no_existing'; detail?: string };

/**
 * Közös recept (a gyorsítótárban van, nem rejtett): egyszer készül, D1-ben marad, a meglévő kép ingyenes és nem fogyaszt keretet.
 * Saját/importált recept: elkészül, visszamegy a válaszban, a szerver nem tárol belőle semmit (se képet, se címet).
 * A hívó dönti el, hogy a keretet levonja-e (charged === true esetén a hívó a foglalást megtartja, különben visszaadja).
 * `sample`: admin próbakép (a kapcsolót nem nézi, a napi korlátot igen).
 */
export async function recipeImage(env: Env, inp: { title: string; ingredients: string[] }, ctx: { principalId: string | null; planId: string | null; requestId: string; sample?: boolean; onlyExisting?: boolean }): Promise<ImageResult> {
  const cfg = await imageSettings(env);
  if (!ctx.sample && !cfg.enabled) return { ok: false, code: 'image_disabled' };
  const fp = await fingerprint(inp.title, inp.ingredients);
  const shared = !ctx.sample && !!(await env.DB.prepare("SELECT 1 AS x FROM recipes WHERE fingerprint = ? AND status != 'hidden'").bind(fp).first());
  if (shared) {
    const ex = await env.DB.prepare('SELECT mime, width, height, data_b64 FROM recipe_images WHERE fingerprint = ? AND kind = ?').bind(fp, 'shared')
      .first<{ mime: string; width: number; height: number; data_b64: string }>();
    if (ex) return { ok: true, image: { mime: ex.mime, data_base64: ex.data_b64, width: ex.width, height: ex.height }, shared: true, charged: false, model: '' };
  }
  if (ctx.onlyExisting) return { ok: false, code: 'no_existing' };
  const use = await imageUsageToday(env);
  if (use.count >= cfg.dailyMax || use.costMicro >= cfg.dailyUsd * 1e6) return { ok: false, code: 'image_unavailable' };
  const prompt = await buildPrompt(env, inp.title, inp.ingredients);
  const t0 = Date.now(); let cost = estimateCostMicro(cfg.width, cfg.height, cfg.model);
  try {
    const g = await generateImage(env, cfg.model, prompt, cfg.width, cfg.height);
    const b64 = b64encode(g.bytes);
    const sz = imageSize(g.bytes); const W = sz.w || cfg.width, H = sz.h || cfg.height;
    cost = estimateCostMicro(W, H, cfg.model);
    await logImage(env, { requestId: ctx.requestId, principalId: ctx.principalId, planId: ctx.planId, model: cfg.model, ok: true, cost, latency: Date.now() - t0 });
    const store = (shared || ctx.sample) && g.bytes.length <= MAX_STORED_BYTES;
    if (store) {
      const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM recipe_images WHERE kind = ?').bind(shared ? 'shared' : 'sample').first<{ n: number }>())?.n ?? 0;
      if (ctx.sample || n < cfg.storeMax) {
        await env.DB.prepare('INSERT OR REPLACE INTO recipe_images (fingerprint, created_at, kind, title, model, mime, width, height, bytes, cost_usd_micro, data_b64) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(shared ? fp : 'sample-' + (await sha256Hex(ctx.requestId)).slice(0, 16), Date.now(), shared ? 'shared' : 'sample', inp.title, cfg.model, g.mime, W, H, g.bytes.length, cost, b64).run();
      }
    }
    return { ok: true, image: { mime: g.mime, data_base64: b64, width: W, height: H }, shared, charged: true, model: cfg.model };
  } catch (e: any) {
    await logImage(env, { requestId: ctx.requestId, principalId: ctx.principalId, planId: ctx.planId, model: cfg.model, ok: false, err: String(e?.message ?? e).slice(0, 200), cost: 0, latency: Date.now() - t0 });
    return { ok: false, code: 'image_unavailable', detail: String(e?.message ?? e).slice(0, 300) };
  }
}
