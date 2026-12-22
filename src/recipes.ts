import type { Env } from './types.ts';
import { sha256Hex } from './crypto.ts';

/** Az EU 14 allergéncsoport azonosítói (étkezési preferencia, nem egészségügyi adat). */
export const ALLERGEN_GROUPS = [
  'gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soy', 'milk', 'nuts', 'celery', 'mustard',
  'sesame', 'sulphites', 'lupin', 'molluscs',
] as const;

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert', 'soup', 'main', 'side', 'salad'];

const strList = (v: unknown, allowed?: readonly string[], max = 12): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x.length > 0 && x.length <= 40 && (!allowed || allowed.includes(x)))
    .slice(0, max);

/**
 * A készítési paraméterek fehérlistás tisztítása a gyorsítótárhoz. Szabad szöveg (megjegyzés, név, stb.)
 * soha nem kerül be, mert személyes adatot hordozhat; csak felsorolásos / számszerű mezők maradnak.
 */
export function sanitizeParams(p: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out.meal_types = strList(p?.meal_types, MEAL_TYPES);
  out.avoid_groups = strList(p?.avoid_groups, ALLERGEN_GROUPS, 14);
  out.tags = strList(p?.tags, undefined, 10);
  out.diet = strList(p?.diet, undefined, 5);
  if (Number.isInteger(p?.servings) && p.servings > 0 && p.servings <= 20) out.servings = p.servings;
  if (Number.isInteger(p?.max_minutes) && p.max_minutes > 0 && p.max_minutes <= 600) out.max_minutes = p.max_minutes;
  if (typeof p?.cuisine === 'string' && /^[\p{L} -]{2,30}$/u.test(p.cuisine)) out.cuisine = p.cuisine.toLowerCase();
  return out;
}

export async function fingerprint(title: string, ingredientNames: string[]): Promise<string> {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return sha256Hex(norm(title) + '|' + ingredientNames.map(norm).sort().join(','));
}

/** A generált receptek mentése. Felhasználó-, kérés- és eszközazonosítót szándékosan nem tárol. */
export async function cacheRecipes(env: Env, data: any, params: any, language: string, provider: string, model: string): Promise<number> {
  const list: any[] = Array.isArray(data?.recipes) ? data.recipes : [];
  const clean = sanitizeParams(params);
  let saved = 0;
  for (const r of list) {
    if (typeof r?.title !== 'string' || !Array.isArray(r?.ingredients)) continue;
    const names = r.ingredients.map((i: any) => String(i?.name ?? ''));
    const fp = await fingerprint(r.title, names);
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO recipes (created_at, fingerprint, language, title, recipe_json, meal_types, tags, diet, allergen_groups,
         params_json, provider_id, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(Date.now(), fp, language, r.title.slice(0, 200), JSON.stringify(r),
      JSON.stringify(strList(r.meal_types, MEAL_TYPES)), JSON.stringify(strList(r.tags, undefined, 10)),
      JSON.stringify(clean.diet), JSON.stringify(strList(r.contains_allergen_groups, ALLERGEN_GROUPS, 14)),
      JSON.stringify(clean), provider, model).run();
    saved += res.meta.changes;
  }
  return saved;
}
