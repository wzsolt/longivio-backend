import { cleanRecipe, ruleViolations } from './guard.ts';
import { sanitizeParams } from './recipes.ts';

export const CHAT_MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const CHAT_COURSES = ['soup', 'main', 'side', 'salad', 'dessert'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v: unknown, n: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export interface ChatInput {
  language: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  week: { days: { date: string; meals: { meal: string; courses: { course: string; title: string; fixed?: true }[] }[] }[] };
  required_ids: string[];
  my_recipes: { id: string; title: string; meal_types: string[]; tags: string[]; time_minutes?: number }[];
  params: Record<string, unknown>;
  focus?: { day: string; meal?: string };
  memory?: string;        // a felhasználó emlékeztetője (csak a kérés idejéig él, nem naplózzuk és nem tároljuk)
  user_texts: string[];   // a témakorlát bemeneti szűrőjéhez
}

/** A kérés ellenőrzése és tisztítása. A menü, a receptlista és a beállítások csak a kérés idejéig élnek, a szerver nem tárolja őket. */
export function parseChat(body: any): ChatInput | { error: string } {
  const language = typeof body?.language === 'string' ? body.language.slice(0, 8) : 'hu';
  const raw = Array.isArray(body?.messages) ? body.messages.slice(-12) : [];
  const messages = raw.map((m: any) => ({ role: m?.role === 'assistant' ? 'assistant' as const : 'user' as const, content: clip(m?.content, 800) })).filter((m: any) => m.content);
  if (!messages.length || messages[messages.length - 1]!.role !== 'user') return { error: 'az utolsó üzenet a felhasználóé kell legyen' };
  const days = (Array.isArray(body?.context?.week?.days) ? body.context.week.days : []).slice(0, 14).filter((d: any) => DAY.test(String(d?.date))).map((d: any) => ({
    date: String(d.date),
    meals: (Array.isArray(d.meals) ? d.meals : []).slice(0, 5).map((m: any) => ({
      meal: clip(m?.meal, 12),
      courses: (Array.isArray(m?.courses) ? m.courses : []).slice(0, 6).map((c: any) => ({ course: clip(c?.course, 10), title: clip(c?.title, 80), ...(c?.fixed === true ? { fixed: true as const } : {}) })),
    })),
  }));
  if (!days.length) return { error: 'a hét menüje (context.week.days) kötelező' };
  const my = (Array.isArray(body?.context?.my_recipes) ? body.context.my_recipes : []).slice(0, 60).map((r: any) => ({
    id: clip(r?.id, 40), title: clip(r?.title, 80),
    meal_types: (Array.isArray(r?.meal_types) ? r.meal_types : []).slice(0, 4).map((x: any) => clip(x, 12)),
    tags: (Array.isArray(r?.tags) ? r.tags : []).slice(0, 4).map((x: any) => clip(x, 20)),
    ...(Number.isInteger(r?.time_minutes) ? { time_minutes: r.time_minutes } : {}),
  })).filter((r: any) => r.id && r.title);
  const req = (Array.isArray(body?.context?.required_recipes) ? body.context.required_recipes : []).slice(0, 20).map((r: any) => ({
    id: clip(typeof r === 'string' ? r : r?.id, 40), title: clip(r?.title, 80),
    meal_types: (Array.isArray(r?.meal_types) ? r.meal_types : []).slice(0, 4).map((x: any) => clip(x, 12)), tags: [] as string[],
    ...(Number.isInteger(r?.time_minutes) ? { time_minutes: r.time_minutes } : {}),
  })).filter((r: any) => r.id);
  const byId = new Map<string, any>(my.map((r: any) => [r.id, r]));
  for (const r of req) { if (!byId.has(r.id) && r.title) byId.set(r.id, r); else if (byId.has(r.id) && r.title && !byId.get(r.id).title) byId.set(r.id, r); }   // a kötelező étel akkor is bekerül a listába, ha a 60-asba nem fért
  const myAll = [...byId.values()];
  const required_ids = [...new Set(req.map((r: any) => r.id).filter((x: string) => byId.has(x)))] as string[];
  const s = body?.context?.settings ?? {};
  const params = sanitizeParams(s);
  if (Number.isInteger(s?.servings) && s.servings > 0 && s.servings <= 20) params.servings = s.servings;
  const meals = (Array.isArray(s?.meals_per_day) ? s.meals_per_day : []).map((x: any) => clip(x, 12)).filter((x: string) => CHAT_MEALS.includes(x));
  if (meals.length) params.meals_per_day = meals;
  const cpm: Record<string, string[]> = {};
  for (const m of CHAT_MEALS) { const l = (Array.isArray(s?.courses_per_meal?.[m]) ? s.courses_per_meal[m] : []).map((x: any) => clip(x, 10)).filter((x: string) => CHAT_COURSES.includes(x)); if (l.length) cpm[m] = [...new Set(l)] as string[]; }
  if (Object.keys(cpm).length) params.courses_per_meal = cpm;
  if (body?.fill_all === true) params.fill_all = true;
  const f = body?.focus;
  const focus = f && DAY.test(String(f.day)) ? { day: String(f.day), ...(CHAT_MEALS.includes(String(f.meal)) ? { meal: String(f.meal) } : {}) } : undefined;
  const memory = clip(body?.context?.memory?.summary, 1200);
  const user_texts = [...messages.map((m: any) => m.content), memory, String(params.notes ?? ''), ...((params.avoid_ingredients as string[]) ?? []), ...((params.prefer_ingredients as string[]) ?? [])];
  return { language, messages, week: { days }, my_recipes: myAll, required_ids, params, ...(focus ? { focus } : {}), ...(memory ? { memory } : {}), user_texts };
}

/** A modellnek szóló bemenet (JSON-szöveg). */
export function chatUserJson(i: ChatInput): string {
  return JSON.stringify({ language: i.language, params: i.params, ...(i.focus ? { focus: i.focus } : {}), ...(i.memory ? { memory: i.memory } : {}), messages: i.messages, week: i.week, my_recipes: i.my_recipes, ...(i.required_ids.length ? { required_recipe_ids: i.required_ids } : {}) });
}

/**
 * A modell válaszának szerveroldali szűrése: a szabályt sértő új recept és a rá hivatkozó művelet kiesik,
 * a nem létező nap, saját recept vagy új recept hivatkozású művelet is. A menüt a szerver soha nem módosítja, csak javaslatot ad.
 */
export function finalizeChat(data: any, i: ChatInput): { reply: string; recipes: any[]; menu_actions: any[]; dropped: number; missing_required: string[]; memory_suggestions?: { text: string }[] } {
  let dropped = 0;
  const days = new Set(i.week.days.map((d) => d.date));
  const own = new Set(i.my_recipes.map((r) => r.id));
  const recipes: any[] = [];
  const seen = new Set<string>();
  const badRefs = new Set<string>();
  (Array.isArray(data?.recipes) ? data.recipes : []).slice(0, 8).forEach((r: any, n: number) => {
    const ref = clip(r?.ref, 12) || `n${n + 1}`;
    if (seen.has(ref)) return;
    seen.add(ref);
    if (ruleViolations(r, i.params).length) { dropped++; badRefs.add(ref); return; }
    recipes.push({ ...r, ref });
  });
  const keep = new Set(recipes.map((r) => r.ref));
  const fixed = new Set(i.week.days.flatMap((d) => d.meals.flatMap((m) => m.courses.filter((c) => c.fixed).map((c) => `${d.date}|${m.meal}|${c.course}`))));
  const actions: any[] = [];
  for (const a of Array.isArray(data?.menu_actions) ? data.menu_actions : []) {
    if (!days.has(a.day) || !CHAT_MEALS.includes(a.meal) || !CHAT_COURSES.includes(a.course)) { dropped++; continue; }
    if (fixed.has(`${a.day}|${a.meal}|${a.course}`)) { dropped++; continue; }   // rögzített fogást a chat nem módosíthat
    if (a.action === 'remove') { actions.push({ action: 'remove', day: a.day, meal: a.meal, course: a.course }); continue; }
    if (a.own_id && own.has(a.own_id)) { actions.push({ action: a.action, day: a.day, meal: a.meal, course: a.course, recipe: { own_id: a.own_id } }); continue; }
    if (a.new_ref && keep.has(a.new_ref)) { actions.push({ action: a.action, day: a.day, meal: a.meal, course: a.course, recipe: { new_ref: a.new_ref } }); continue; }
    dropped++;
  }
  const final = actions.slice(0, 80);
  const inWeek = new Set(i.week.days.flatMap((d) => d.meals.flatMap((m) => m.courses.map((c) => c.title.toLowerCase()))));
  const used = new Set(final.filter((a) => a.recipe?.own_id).map((a) => a.recipe.own_id));
  const title = new Map(i.my_recipes.map((r) => [r.id, r.title.toLowerCase()]));
  const missing_required = i.required_ids.filter((id) => !used.has(id) && !inWeek.has(title.get(id) ?? '\u0000'));
  const memory_suggestions = (Array.isArray(data?.memory_suggestions) ? data.memory_suggestions : []).slice(0, 3).map((m: any) => ({ text: clip(m?.text, 160) })).filter((m: any) => m.text);
  return { reply: String(data?.reply ?? ''), recipes, menu_actions: final, dropped, missing_required, ...(memory_suggestions.length ? { memory_suggestions } : {}) };
}
