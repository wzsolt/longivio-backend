import type { Env } from './types.ts';
import { getSetting, setSetting } from './settings.ts';
import { decryptSecret } from './crypto.ts';
import { sha256Hex } from './crypto.ts';
import { fingerprint } from './recipes.ts';
import { precheckInput } from './guard.ts';
import { executeTask } from './router.ts';
import type { TaskRow } from './types.ts';

/** Workers AI listaár: 1000 neuron = 0,011 USD; a FLUX.2 klein 4B kimenete 26,05 neuron / 512×512 csempe. Mikro-USD / neuron = 11. */
export const NEURON_MICRO_USD = 11;
const MAX_STORED_BYTES = 6_000_000;
const CHUNK = 600_000;   // a D1 sor 2 MB-nál nem lehet nagyobb: a nagy képek base64-szövege ekkora darabokban tárolódik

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

const tiles = (w: number, h: number) => Math.ceil(w / 512) * Math.ceil(h / 512);
const nu = (n: number) => Math.round(n * NEURON_MICRO_USD);   // neuron -> mikro-USD

/**
 * A szerver által hívható Workers AI képmodellek. Az ár a Cloudflare listaára alapján becsült, a megadott méretre.
 * `paid`: a napi 10 000 ingyenes neuronból csak néhány kép jön ki, vagyis valójában fizetős Workers-csomag kell hozzá.
 * `sizable`: állítható-e a kép mérete; `fixed`: ha nem, ekkora képet ad a modell.
 */
export interface ImageModel { id: string; label: string; note: string; paid: boolean; sizable: boolean; fixed?: [number, number]; micro: (w: number, h: number) => number | null; }
export const IMAGE_MODELS: ImageModel[] = [
  { id: '@cf/black-forest-labs/flux-2-klein-4b', label: 'FLUX.2 klein 4B (legolcsóbb)', note: 'Workers AI · multipart · 4 lépés', paid: false, sizable: true,
    micro: (w, h) => nu(tiles(w, h) * 26.05) },
  { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 schnell', note: 'Workers AI · a méret nem állítható (kb. 1024×1024) · 4 lépés', paid: false, sizable: false, fixed: [1024, 1024],
    micro: () => nu(4 * 4.8 + 4 * 9.6) },
  { id: '@cf/black-forest-labs/flux-2-klein-9b', label: 'FLUX.2 klein 9B (jó minőség)', note: 'Workers AI · multipart · ~0,015 USD az első megapixelre', paid: true, sizable: true,
    micro: (w, h) => Math.round(15000 + Math.max(0, (w * h) / 1e6 - 1) * 2000) },
  { id: '@cf/leonardo/lucid-origin', label: 'Leonardo Lucid Origin', note: 'Workers AI · 636 neuron / 512² csempe + 12 / lépés (20 lépés)', paid: true, sizable: true,
    micro: (w, h) => nu(tiles(w, h) * 636 + 20 * 12) },
  { id: '@cf/leonardo/phoenix-1.0', label: 'Leonardo Phoenix 1.0', note: 'Workers AI · 530 neuron / 512² csempe + 10 / lépés (25 lépés)', paid: true, sizable: true,
    micro: (w, h) => nu(tiles(w, h) * 530 + 25 * 10) },
];
export const OR_PREFIX = 'openrouter:';

/** OpenRouter képmodell-lista (az adminból frissítve, a beállításokban tárolva). price_usd: képenkénti ár, ha kiolvasható. */
/** Az OpenRouter nyers ára képenkénti (>= 0,001) vagy tokenenkénti (< 0,001, a GPT Image modelleknél): utóbbinál ~200 kimeneti tokent (alap minőségű 1024² kép) feltételezünk. */
export const orPerImageUsd = (raw: number | null) => (raw == null ? null : raw < 0.001 ? raw * 200 : raw);
export interface OrModel { id: string; name: string; price_usd: number | null; price_note: string; }
export async function hiddenModels(env: Env): Promise<string[]> {
  try { const l = JSON.parse(await getSetting(env, 'image_models_hidden', '[]')); return Array.isArray(l) ? l.map(String) : []; } catch { return []; }
}

/** Ajánlott (első körben kipróbálandó) modellek: a normalizált azonosító+név alapján. */
const RECOMMENDED = [/gpt image 2( |$)/, /gpt image 2 6 flare/, /seedream 5 0 flash/, /nano banana 2 lite|flash lite image/, /nano banana 3( |$)/, /flux 3 image klein/, /qwen image 2 1 turbo/, /flux 2 klein 4b/, /flux 1 schnell/, /flux 2 klein 9b/];
export const isRecommended = (id: string, name: string) => { const t = (id + ' ' + name).toLowerCase().replace(/[^a-z0-9]+/g, ' '); return RECOMMENDED.some((r) => r.test(t)); };
/** Ételfotóhoz nem való modellek (háttéreltávolító, vektoros, szerkesztő, panoráma, stílus-/segédmodell, 3D). */
const NOT_FOOD = /remove.?background|background|vector|(^|[^a-z])edit([^a-z]|$)|panorama|upscal|utility|inpaint|outpaint|sketch|logo|world|3d/i;
export async function orModels(env: Env): Promise<OrModel[]> {
  try { const l = JSON.parse(await getSetting(env, 'image_or_models', '[]')); return Array.isArray(l) ? l : []; } catch { return []; }
}

export function isKnownImageModel(id: string, or: OrModel[]): boolean {
  return IMAGE_MODELS.some((m) => m.id === id) || (id.startsWith(OR_PREFIX) && or.some((m) => OR_PREFIX + m.id === id));
}

/** Becsült költség mikro-USD-ban; null: nem becsülhető (OpenRouter modell ismeretlen árral). */
export function estimateCostMicro(width: number, height: number, model = IMAGE_MODELS[0]!.id, or: OrModel[] = []): number | null {
  if (model.startsWith(OR_PREFIX)) { const m = or.find((x) => OR_PREFIX + x.id === model); return m?.price_usd != null ? Math.round(m.price_usd * 1e6) : null; }
  return (IMAGE_MODELS.find((m) => m.id === model) ?? IMAGE_MODELS[0]!).micro(width, height);
}

/** A mai (UTC) kép-használat a használati naplóból: darab és költség. Az admin próba- és összehasonlító képei (nincs felhasználó) nem számítanak bele, mert ezek a napi korlátot megkerülik.  A Cloudflare ingyenes kerete is UTC-éjfélkor nullázódik. */
export async function imageAdminToday(env: Env, ms = Date.now()): Promise<{ count: number; costMicro: number }> {
  const d = new Date(ms); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const r = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE task_id = 'recipe_image' AND ok = 1 AND principal_id IS NULL AND ts >= ?").bind(start).first<{ n: number; c: number }>();
  return { count: r?.n ?? 0, costMicro: r?.c ?? 0 };
}

export async function imageUsageToday(env: Env, ms = Date.now()): Promise<{ count: number; costMicro: number }> {
  const d = new Date(ms); const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const r = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE task_id = 'recipe_image' AND ok = 1 AND principal_id IS NOT NULL AND ts >= ?")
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

/** Rövid angol vizuális leírás a címből és a hozzávalókból (olcsó szövegmodell). Hiba esetén null: a képprompt a címmel és a hozzávalókkal készül. */
export async function describeDish(env: Env, title: string, ingredients: string[], requestId: string): Promise<{ text: string; costMicro: number } | null> {
  if (env.IMAGE_MOCK === '1') return { text: `A plated serving of ${title}.`, costMicro: 0 };
  const task = await env.DB.prepare("SELECT * FROM tasks WHERE id = 'image_describe'").first<TaskRow>();
  if (!task) return null;
  const rid = requestId + ':d';
  const r = await executeTask(env, { task, user: JSON.stringify({ title, ingredients }), requestId: rid, principalId: null, planId: null });
  if (!r.ok || typeof r.data?.description !== 'string' || !r.data.description.trim()) return null;
  const c = (await env.DB.prepare('SELECT COALESCE(SUM(cost_usd_micro),0) AS c FROM usage_log WHERE request_id = ?').bind(rid).first<{ c: number }>())?.c ?? 0;
  return { text: r.data.description.replace(/\s+/g, ' ').trim().slice(0, 600), costMicro: c };
}

export async function buildPrompt(env: Env, title: string, ingredients: string[], description?: string | null): Promise<string> {
  const t = await env.DB.prepare("SELECT system_prompt FROM tasks WHERE id = 'recipe_image'").first<{ system_prompt: string }>();
  const tpl = t?.system_prompt || 'Professional food photography. {description} No text.';
  const desc = description || `${title}, made with ${ingredients.join(', ')}.`;
  return tpl.replaceAll('{description}', desc).replaceAll('{title}', title).replaceAll('{ingredients}', ingredients.join(', '));
}

export interface Generated { bytes: Uint8Array; mime: string; costMicro?: number; b64?: string; }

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

/** Egy kép elkészítése. Modellenként csak azt a bemenetet küldjük, amit a modell sémája elfogad (különben a Workers AI 5006 hibát ad). */
export async function generateImage(env: Env, model: string, prompt: string, width: number, height: number): Promise<Generated> {
  if (env.IMAGE_MOCK === '1') return { bytes: b64decode(MOCK_PNG), mime: 'image/png' };
  if (model.startsWith(OR_PREFIX)) return generateOpenRouter(env, model.slice(OR_PREFIX.length), prompt, width, height);
  if (!env.AI) throw new Error('nincs Workers AI kötés');
  let out: any;
  if (/flux-2/.test(model)) {
    // multipart: prompt (+ width/height). A dokumentáció a mezőket nem sorolja fel: ha a méretet elutasítja, méret nélkül újrapróbáljuk.
    const run = (withSize: boolean) => {
      const form = new FormData();
      form.append('prompt', prompt);
      if (withSize) { form.append('width', String(width)); form.append('height', String(height)); }
      const resp = new Response(form);
      return env.AI!.run(model, { multipart: { body: resp.body, contentType: resp.headers.get('content-type') } });
    };
    try { out = await run(true); } catch (e: any) { if (/width|height|propert/i.test(String(e?.message))) out = await run(false); else throw e; }
  } else if (/flux-1-schnell/.test(model)) {
    out = await env.AI.run(model, { prompt, steps: 4 });                       // csak prompt és steps; width/height nem engedélyezett
  } else if (/lucid-origin/.test(model)) {
    out = await env.AI.run(model, { prompt, width, height, steps: 20 });
  } else if (/phoenix/.test(model)) {
    out = await env.AI.run(model, { prompt, width, height, num_steps: 25 });
  } else {
    out = await env.AI.run(model, { prompt, width, height });
  }
  return toImage(out);
}

/** OpenRouter képgenerálás (POST /images): a kulcs a szolgáltatók között tárolt „openrouter" kulcs. A tényleges költség a válasz usage.cost mezőjéből jön. */
async function generateOpenRouter(env: Env, model: string, prompt: string, width: number, height: number): Promise<Generated> {
  const p = await env.DB.prepare("SELECT base_url, key_enc FROM providers WHERE id = 'openrouter'").first<{ base_url: string; key_enc: string | null }>();
  if (!p?.key_enc) throw new Error('nincs OpenRouter kulcs');
  const key = await decryptSecret(p.key_enc, env.MASTER_KEY);
  const ratio = Math.abs(width / height - 1.5) < 0.05 ? '3:2' : width === height ? '1:1' : width > height ? '16:9' : '9:16';
  // A telefonra küldött kép kisebb legyen: hosszabb oldala ~1024 képpont (ha a modell elfogadja a méretet; különben a saját méretével kérjük újra).
  const k = 1024 / Math.max(width, height); const sw = Math.round((width * k) / 16) * 16, sh = Math.round((height * k) / 16) * 16;
  const call = (extra: Record<string, unknown>) => fetch(p.base_url.replace(/\/+$/, '') + '/images', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-title': 'Longivio' },
    body: JSON.stringify({ model, prompt, aspect_ratio: ratio, ...extra }),
  });
  let r = await call({ size: `${sw}x${sh}` });
  if (r.status === 400 || r.status === 422) r = await call({});
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${String(j?.error?.message ?? j?.message ?? '').slice(0, 200)}`);
  const d = j?.data?.[0];
  let bytes: Uint8Array; let b64: string | undefined;
  if (typeof d?.b64_json === 'string') { bytes = b64decode(d.b64_json); b64 = d.b64_json.replace(/^data:[^,]+,/, ''); }
  else if (typeof d?.url === 'string') bytes = new Uint8Array(await (await fetch(d.url)).arrayBuffer());
  else throw new Error('az OpenRouter válasza nem tartalmaz képet');
  const mime = sniffMime(bytes);
  if (mime === 'application/octet-stream') throw new Error('ismeretlen képformátum');
  const c = Number(j?.usage?.cost);
  return { bytes, mime, b64, costMicro: Number.isFinite(c) ? Math.round(c * 1e6) : undefined };
}

/** Az OpenRouter képmodell-lista lekérése (ár nélkül; az árakat az endpoints-lekérés tölti ki külön hívásokban, a subrequest-korlát miatt). */
export async function fetchOrImageModels(env: Env): Promise<OrModel[]> {
  const p = await env.DB.prepare("SELECT base_url, key_enc FROM providers WHERE id = 'openrouter'").first<{ base_url: string; key_enc: string | null }>();
  if (!p?.key_enc) throw new Error('nincs OpenRouter kulcs');
  const key = await decryptSecret(p.key_enc, env.MASTER_KEY); const base = p.base_url.replace(/\/+$/, '');
  let list: any[] | null = null; let last = '';
  for (const path of ['/images/models', '/models?output_modalities=image']) {
    const r = await fetch(base + path, { headers: { authorization: 'Bearer ' + key } });
    if (!r.ok) { last = `${path}: ${r.status}`; continue; }
    const j: any = await r.json().catch(() => ({}));
    const arr = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : null;
    if (arr?.length) { list = arr; break; }
  }
  if (!list) throw new Error('az OpenRouter képmodell-lista nem érhető el ' + last);
  const old = new Map((await orModels(env)).map((m) => [m.id, m]));
  return list.map((m: any): OrModel | null => {
    const id = String(m?.id ?? m?.slug ?? ''); if (!id) return null;
    const name = String(m?.name ?? id).slice(0, 80);
    if (NOT_FOOD.test(id + ' ' + name)) return null;
    const prev = old.get(id);
    return { id, name, price_usd: prev?.price_usd ?? null, price_note: prev?.price_note ?? '' };
  }).filter((x): x is OrModel => !!x).slice(0, 250);
}

const numOf = (v: any) => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null; };

/** Képenkénti ár kiolvasása az OpenRouter végpontonkénti árazásából (GET /images/models/{author}/{slug}/endpoints). Legfeljebb `n` modell, hogy beférjen a subrequest-korlátba. */
export async function fillOrPrices(env: Env, offset: number, n: number): Promise<{ done: boolean; next: number; priced: number; sample: string }> {
  const p = await env.DB.prepare("SELECT base_url, key_enc FROM providers WHERE id = 'openrouter'").first<{ base_url: string; key_enc: string | null }>();
  if (!p?.key_enc) throw new Error('nincs OpenRouter kulcs');
  const key = await decryptSecret(p.key_enc, env.MASTER_KEY); const base = p.base_url.replace(/\/+$/, '');
  const list = await orModels(env); const slice = list.slice(offset, offset + n); let priced = 0; let sample = '';
  await Promise.all(slice.map(async (m) => {
    try {
      const r = await fetch(`${base}/images/models/${m.id}/endpoints`, { headers: { authorization: 'Bearer ' + key } });
      if (!r.ok) return;
      const j: any = await r.json().catch(() => ({}));
      const eps: any[] = Array.isArray(j?.data?.endpoints) ? j.data.endpoints : Array.isArray(j?.endpoints) ? j.endpoints : Array.isArray(j?.data) ? j.data : [];
      const lines: any[] = [];
      for (const e of eps.length ? eps : [j?.data ?? j]) { const pr = e?.pricing; if (Array.isArray(pr)) lines.push(...pr); else if (pr && typeof pr === 'object') lines.push(...Object.entries(pr).map(([unit, cost_usd]) => ({ unit, cost_usd }))); }
      const lab = (x: any) => `${x?.billable ?? ''} ${x?.unit ?? ''}`;
      const img = lines.filter((x) => /output.?image/i.test(lab(x))).concat(lines.filter((x) => /image/i.test(lab(x)) && !/input|edit|output.?image/i.test(lab(x))));
      const costs = img.map((x) => numOf(x?.cost_usd)).filter((x): x is number => x != null && x > 0);
      m.price_usd = costs.length ? Math.min(...costs) : null;
      m.price_note = lines.slice(0, 5).map((x) => `${x?.billable ?? x?.unit ?? '?'}: ${x?.cost_usd ?? '?'}`).join('; ').slice(0, 160);
      if (m.price_usd != null) priced++;
      if (!sample && lines.length) sample = m.id + ' → ' + m.price_note;
    } catch { /* a modell ára ismeretlen marad */ }
  }));
  await setSetting(env, 'image_or_models', JSON.stringify(list));
  const next = offset + n;
  return { done: next >= list.length, next, priced, sample };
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

export async function logImageReject(env: Env, id: { principalId: string; planId: string }, code: string): Promise<void> {
  await env.DB.prepare("INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, provider_id, model, ok, http_status, error_class, in_tokens, out_tokens, cost_usd_micro, latency_ms) VALUES (?, ?, 1, 1, ?, ?, 'recipe_image', NULL, NULL, 0, 0, ?, 0, 0, 0, 0)")
    .bind(Date.now(), crypto.randomUUID(), id.principalId, id.planId, code).run().catch(() => {});
}

async function logImage(env: Env, o: { requestId: string; principalId: string | null; planId: string | null; model: string; ok: boolean; err?: string; cost: number; latency: number }) {
  await env.DB.prepare(
    `INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, provider_id, model, ok, http_status, error_class, in_tokens, out_tokens, cost_usd_micro, latency_ms)
     VALUES (?, ?, 1, 1, ?, ?, 'recipe_image', ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
  ).bind(Date.now(), o.requestId, o.principalId, o.planId, o.model.startsWith(OR_PREFIX) ? 'openrouter' : 'workers-ai', o.model, o.ok ? 1 : 0, o.ok ? 200 : 502, o.err ?? null, o.cost, o.latency).run();
}

/** Kép mentése darabolva (a főrekord data_b64 mezője üres). */
async function saveImageRow(env: Env, row: { fp: string; kind: string; title: string; model: string; mime: string; w: number; h: number; bytes: number; cost: number; latency: number; desc: string | null; b64: string }) {
  const stmts = [
    env.DB.prepare('DELETE FROM recipe_image_chunks WHERE fingerprint = ?').bind(row.fp),
    env.DB.prepare('INSERT OR REPLACE INTO recipe_images (fingerprint, created_at, kind, title, model, mime, width, height, bytes, cost_usd_micro, latency_ms, description, data_b64) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(row.fp, Date.now(), row.kind, row.title, row.model, row.mime, row.w, row.h, row.bytes, row.cost, row.latency, row.desc, ''),
  ];
  for (let i = 0, n = 0; i < row.b64.length; i += CHUNK, n++) stmts.push(env.DB.prepare('INSERT INTO recipe_image_chunks (fingerprint, seq, data_b64) VALUES (?, ?, ?)').bind(row.fp, n, row.b64.slice(i, i + CHUNK)));
  await env.DB.batch(stmts);
}

/** A kép base64-szövege (darabokból összefűzve, vagy a régi, egy soros tárolásból). */
export async function loadImageB64(env: Env, fp: string, inline: string): Promise<string> {
  if (inline) return inline;
  const r = await env.DB.prepare('SELECT data_b64 FROM recipe_image_chunks WHERE fingerprint = ? ORDER BY seq').bind(fp).all<{ data_b64: string }>();
  return r.results.map((x) => x.data_b64).join('');
}

export async function deleteImages(env: Env, where: 'one' | 'compare', fp?: string) {
  if (where === 'one') await env.DB.batch([env.DB.prepare('DELETE FROM recipe_image_chunks WHERE fingerprint = ?').bind(fp), env.DB.prepare('DELETE FROM recipe_images WHERE fingerprint = ?').bind(fp)]);
  else await env.DB.batch([env.DB.prepare("DELETE FROM recipe_image_chunks WHERE fingerprint IN (SELECT fingerprint FROM recipe_images WHERE kind = 'compare')"), env.DB.prepare("DELETE FROM recipe_images WHERE kind = 'compare'")]);
}

export type ImageResult =
  | { ok: true; image: { mime: string; data_base64: string; width: number; height: number }; shared: boolean; charged: boolean; model: string; cost_micro: number; latency_ms: number; stored_fp: string | null; description: string | null }
  | { ok: false; code: 'image_disabled' | 'image_unavailable' | 'no_existing'; detail?: string };

/**
 * Közös recept (a gyorsítótárban van, nem rejtett): egyszer készül, D1-ben marad, a meglévő kép ingyenes és nem fogyaszt keretet.
 * Saját/importált recept: elkészül, visszamegy a válaszban, a szerver nem tárol belőle semmit (se képet, se címet).
 * A hívó dönti el, hogy a keretet levonja-e (charged === true esetén a hívó a foglalást megtartja, különben visszaadja).
 * `sample`: admin próbakép (a kapcsolót nem nézi, a napi korlátot igen).
 */
export async function recipeImage(env: Env, inp: { title: string; ingredients: string[] }, ctx: { principalId: string | null; planId: string | null; requestId: string; sample?: boolean; onlyExisting?: boolean; model?: string; kind?: 'sample' | 'compare'; description?: string | null; noDescribe?: boolean }): Promise<ImageResult> {
  const cfg = await imageSettings(env);
  if (!ctx.sample && !cfg.enabled) return { ok: false, code: 'image_disabled' };
  const fp = await fingerprint(inp.title, inp.ingredients);
  const shared = !ctx.sample && !!(await env.DB.prepare("SELECT 1 AS x FROM recipes WHERE fingerprint = ? AND status != 'hidden'").bind(fp).first());
  if (shared) {
    const ex = await env.DB.prepare('SELECT mime, width, height, data_b64 FROM recipe_images WHERE fingerprint = ? AND kind = ?').bind(fp, 'shared')
      .first<{ mime: string; width: number; height: number; data_b64: string }>();
    if (ex) return { ok: true, image: { mime: ex.mime, data_base64: await loadImageB64(env, fp, ex.data_b64), width: ex.width, height: ex.height }, shared: true, charged: false, model: '', cost_micro: 0, latency_ms: 0, stored_fp: fp, description: null };
  }
  if (ctx.onlyExisting) return { ok: false, code: 'no_existing' };
  const model = ctx.model ?? cfg.model; const or = model.startsWith(OR_PREFIX) ? await orModels(env) : [];
  if (!ctx.model) {   // az admin összehasonlítás saját költségplafonnal fut, a napi korlát nem vonatkozik rá
    const use = await imageUsageToday(env);
    if (use.count >= cfg.dailyMax) return { ok: false, code: 'image_unavailable', detail: `daily_cap_count ${use.count}/${cfg.dailyMax}` };
    if (use.costMicro >= cfg.dailyUsd * 1e6) return { ok: false, code: 'image_unavailable', detail: `daily_cap_usd ${(use.costMicro / 1e6).toFixed(3)}/${cfg.dailyUsd}` };
  }
  let desc: string | null = ctx.description ?? null; let descCost = 0;
  if (!desc && !ctx.noDescribe) { const d = await describeDish(env, inp.title, inp.ingredients, ctx.requestId); if (d) { desc = d.text; descCost = d.costMicro; } }
  const prompt = await buildPrompt(env, inp.title, inp.ingredients, desc);
  const t0 = Date.now(); let cost = estimateCostMicro(cfg.width, cfg.height, model, or) ?? 0;
  try {
    const g = await generateImage(env, model, prompt, cfg.width, cfg.height);
    if (ctx.sample && g.bytes.length > MAX_STORED_BYTES) throw new Error('a kép túl nagy a tároláshoz (' + Math.round(g.bytes.length / 1e6) + ' MB)');
    const b64 = g.b64 ?? b64encode(g.bytes);
    const sz = imageSize(g.bytes); const W = sz.w || cfg.width, H = sz.h || cfg.height;
    cost = (g.costMicro ?? estimateCostMicro(W, H, model, or) ?? 0) + descCost; const latency = Date.now() - t0;
    await logImage(env, { requestId: ctx.requestId, principalId: ctx.principalId, planId: ctx.planId, model, ok: true, cost: cost - descCost, latency });
    const kind = shared ? 'shared' : (ctx.kind ?? 'sample');
    const store = (shared || ctx.sample) && g.bytes.length <= MAX_STORED_BYTES;
    let storedFp: string | null = null;
    if (store) {
      const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM recipe_images WHERE kind = ?').bind(shared ? 'shared' : 'sample').first<{ n: number }>())?.n ?? 0;
      if (ctx.sample || n < cfg.storeMax) {
        storedFp = shared ? fp : 'sample-' + (await sha256Hex(ctx.requestId)).slice(0, 16);
        await saveImageRow(env, { fp: storedFp, kind, title: inp.title, model, mime: g.mime, w: W, h: H, bytes: g.bytes.length, cost, latency, desc, b64 });
      }
    }
    return { ok: true, image: { mime: g.mime, data_base64: b64, width: W, height: H }, shared, charged: true, model, cost_micro: cost, latency_ms: latency, stored_fp: storedFp, description: desc };
  } catch (e: any) {
    await logImage(env, { requestId: ctx.requestId, principalId: ctx.principalId, planId: ctx.planId, model, ok: false, err: String(e?.message ?? e).slice(0, 200), cost: 0, latency: Date.now() - t0 });
    return { ok: false, code: 'image_unavailable', detail: String(e?.message ?? e).slice(0, 300) };
  }
}

/** A funkció elérhető-e most az appnak: be van kapcsolva, van képmodell-kötés, és a napi korlát nincs elérve. */
export async function imageAvailable(env: Env): Promise<boolean> {
  const cfg = await imageSettings(env);
  if (!cfg.enabled || !(env.AI || env.IMAGE_MOCK === '1' || cfg.model.startsWith(OR_PREFIX))) return false;
  const use = await imageUsageToday(env);
  return use.count < cfg.dailyMax && use.costMicro < cfg.dailyUsd * 1e6;
}
