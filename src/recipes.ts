import { normalizeTags } from './taxonomy.ts';
import type { Env } from './types.ts';
import { sha256Hex } from './crypto.ts';

/** Az EU 14 allergéncsoport azonosítói (étkezési preferencia, nem egészségügyi adat). */
export const ALLERGEN_GROUPS = [
  'gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soy', 'milk', 'nuts', 'celery', 'mustard',
  'sesame', 'sulphites', 'lupin', 'molluscs',
] as const;

export const APPROACHES = ['balanced', 'mediterranean', 'plant_based', 'flexible', 'family_friendly', 'quick_weekdays', 'cheap', 'seasonal', 'use_leftovers', 'varied'] as const;
export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert', 'soup', 'main', 'side', 'salad'];

const strList = (v: unknown, allowed?: readonly string[], max = 12): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x.length > 0 && x.length <= 40 && (!allowed || allowed.includes(x)))
    .slice(0, max);

const ingredientList = (v: unknown): string[] =>
  [...new Set(strList(v, undefined, 30).filter((x) => x.length >= 2 && /^[\p{L}\p{N} .'’-]+$/u.test(x)))];

/**
 * A készítési paraméterek fehérlistás tisztítása a gyorsítótárhoz. Szabad szöveg (megjegyzés, név, stb.)
 * soha nem kerül be, mert személyes adatot hordozhat; csak felsorolásos / számszerű mezők maradnak.
 */
export function sanitizeParams(p: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out.meal_types = strList(p?.meal_types, MEAL_TYPES);
  out.avoid_groups = strList(p?.avoid_groups, ALLERGEN_GROUPS, 14);
  out.tags = normalizeTags(p?.tags);
  out.diet = strList(p?.diet, undefined, 5);
  if (Number.isInteger(p?.servings) && p.servings > 0 && p.servings <= 20) out.servings = p.servings;
  if (Number.isInteger(p?.max_minutes) && p.max_minutes > 0 && p.max_minutes <= 600) out.max_minutes = p.max_minutes;
  out.avoid_ingredients = ingredientList(p?.avoid_ingredients);
  out.prefer_ingredients = ingredientList(p?.prefer_ingredients);
  out.approaches = strList(p?.approaches, APPROACHES, 10);
  // A felhasználó saját megjegyzése: csak a modellhívásig él, a gyorsítótárba soha nem kerül (cacheRecipes eltávolítja).
  if (typeof p?.notes === 'string') { const n = p.notes.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400); if (n) out.notes = n; }
  if (typeof p?.cuisine === 'string' && /^[\p{L} -]{2,30}$/u.test(p.cuisine)) out.cuisine = p.cuisine.toLowerCase();
  return out;
}

export async function fingerprint(title: string, ingredientNames: string[]): Promise<string> {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return sha256Hex(norm(title) + '|' + ingredientNames.map(norm).sort().join(','));
}

/** A generált receptek mentése. Felhasználó-, kérés- és eszközazonosítót szándékosan nem tárol. */
export async function cacheRecipes(env: Env, data: any, params: any, language: string, provider: string, model: string, extra: Record<string, string> = {}): Promise<number> {
  const list: any[] = Array.isArray(data?.recipes) ? data.recipes : [];
  const clean = sanitizeParams(params);
  // Személyes vagy egyedi kérés (megjegyzés) alapján készült receptet nem tárolunk; a személyes jellegű listák sem kerülnek a paraméterek közé.
  if (clean.notes) return 0;
  delete clean.avoid_ingredients; delete clean.prefer_ingredients; delete clean.notes;
  Object.assign(clean, extra);   // pl. refined_by: 'simpler' (a finomított változat jelölése)
  let saved = 0;
  for (const r of list) {
    if (typeof r?.title !== 'string' || !Array.isArray(r?.ingredients)) continue;
    const names = r.ingredients.map((i: any) => String(i?.name ?? ''));
    const fp = await fingerprint(r.title, names);
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO recipes (created_at, fingerprint, language, title, recipe_json, meal_types, tags, diet, allergen_groups,
         params_json, provider_id, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(Date.now(), fp, language, r.title.slice(0, 200), JSON.stringify(r),
      JSON.stringify(strList(r.meal_types, MEAL_TYPES)), JSON.stringify(normalizeTags(r.tags)),
      JSON.stringify(clean.diet), JSON.stringify(strList(r.contains_allergen_groups, ALLERGEN_GROUPS, 14)),
      JSON.stringify(clean), provider, model).run();
    saved += res.meta.changes;
  }
  return saved;
}
