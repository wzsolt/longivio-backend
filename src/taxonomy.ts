/**
 * Nyelvfüggetlen kulcslisták: az étkezés típusa, a címkék és az allergéncsoportok minden nyelven ugyanazokkal a kulcsokkal jelennek meg.
 * A feliratok az adminnak és az appnak (az app fordítja); a szerver csak a kulcsokat tárolja és adja vissza.
 */
export const MEAL_LABELS: Record<string, { hu: string; en: string }> = {
  breakfast: { hu: 'Reggeli', en: 'Breakfast' }, lunch: { hu: 'Ebéd', en: 'Lunch' }, dinner: { hu: 'Vacsora', en: 'Dinner' },
  snack: { hu: 'Tízórai / uzsonna', en: 'Snack' }, dessert: { hu: 'Desszert', en: 'Dessert' }, soup: { hu: 'Leves', en: 'Soup' },
  main: { hu: 'Főétel', en: 'Main course' }, side: { hu: 'Köret', en: 'Side dish' }, salad: { hu: 'Saláta', en: 'Salad' },
};
export const ALLERGEN_LABELS: Record<string, { hu: string; en: string }> = {
  gluten: { hu: 'Glutén', en: 'Gluten' }, crustaceans: { hu: 'Rákfélék', en: 'Crustaceans' }, eggs: { hu: 'Tojás', en: 'Eggs' }, fish: { hu: 'Hal', en: 'Fish' },
  peanuts: { hu: 'Földimogyoró', en: 'Peanuts' }, soy: { hu: 'Szója', en: 'Soy' }, milk: { hu: 'Tej', en: 'Milk' }, nuts: { hu: 'Diófélék', en: 'Tree nuts' },
  celery: { hu: 'Zeller', en: 'Celery' }, mustard: { hu: 'Mustár', en: 'Mustard' }, sesame: { hu: 'Szezám', en: 'Sesame' }, sulphites: { hu: 'Szulfitok', en: 'Sulphites' },
  lupin: { hu: 'Csillagfürt', en: 'Lupin' }, molluscs: { hu: 'Puhatestűek', en: 'Molluscs' },
};
export const TAG_LABELS: Record<string, { hu: string; en: string }> = {
  quick: { hu: 'Gyors', en: 'Quick' }, easy: { hu: 'Könnyű elkészíteni', en: 'Easy' }, budget: { hu: 'Olcsó', en: 'Budget-friendly' },
  family_friendly: { hu: 'Családbarát', en: 'Family-friendly' }, festive: { hu: 'Ünnepi', en: 'Festive' }, comfort_food: { hu: 'Kedvenc, megnyugtató étel', en: 'Comfort food' },
  light: { hu: 'Könnyű étel', en: 'Light' }, hearty: { hu: 'Laktató', en: 'Hearty' }, spicy: { hu: 'Csípős', en: 'Spicy' }, no_cook: { hu: 'Főzés nélkül', en: 'No-cook' },
  one_pot: { hu: 'Egy fazékban', en: 'One-pot' }, make_ahead: { hu: 'Előre elkészíthető', en: 'Make-ahead' }, seasonal: { hu: 'Szezonális', en: 'Seasonal' },
  grilled: { hu: 'Grillezett', en: 'Grilled' }, baked: { hu: 'Sült', en: 'Baked' }, traditional: { hu: 'Hagyományos', en: 'Traditional' },
  leftovers: { hu: 'Maradékból', en: 'Uses leftovers' }, sweet: { hu: 'Édes', en: 'Sweet' }, savory: { hu: 'Sós', en: 'Savory' }, vegetable_rich: { hu: 'Zöldségben gazdag', en: 'Veggie-rich' },
};
export const TAGS = Object.keys(TAG_LABELS);

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const W = (key: string, words: string): [string, string[]] => [key, words.split('|')];
const TAG_WORDS: [string, string[]][] = [
  W('quick', 'gyors|quick|fast|schnell|rapido|rapide|rapido|rapida|express|15 perces|30 perces|hétköznapi gyors'),
  W('easy', 'konnyu elkeszites|egyszeru|easy|simple|einfach|facil|sencillo|facile|simple|simples|konnyu|kezdo'),
  W('budget', 'olcso|koltseghatekony|budget|cheap|affordable|gunstig|billig|economico|barato|economique|pas cher|economica'),
  W('family_friendly', 'csaladbarat|csaladi|family|family-friendly|familie|familiar|familial|familia|kid-friendly|gyerekbarat|kinderfreundlich'),
  W('festive', 'unnepi|vendegvaro|festive|party|festlich|festivo|festif|festa'),
  W('comfort_food', 'comfort|comfort food|megnyugtato|kedvenc|wohlfuhl|reconfortante|reconfort'),
  W('light', 'konnyu etel|light|leicht|ligero|leger|leve|friss|fresh'),
  W('hearty', 'laktato|hearty|filling|herzhaft|sattigend|contundente|copieux|substancioso'),
  W('spicy', 'csipos|spicy|hot|scharf|picante|epice|pimentado'),
  W('no_cook', 'foz es nelkul|fozes nelkul|no-cook|no cook|raw|roh|sin cocinar|sans cuisson|sem cozinhar'),
  W('one_pot', 'egy fazekban|egytaletel|egy tal|one-pot|one pot|eintopf|una olla|une marmite|uma panela|one pan|egy serpenyo'),
  W('make_ahead', 'elore elkeszitheto|make-ahead|make ahead|meal prep|vorbereitet|preparar con antelacion|preparer a l avance|preparar antes'),
  W('seasonal', 'szezonalis|szezon|teli|nyari|tavaszi|osz|seasonal|winter|summer|spring|autumn|saisonal|de temporada|de saison'),
  W('grilled', 'grill|grillezett|grilled|bbq|barbecue|gegrillt|a la parrilla|grille|grelhado'),
  W('baked', 'sult|sutoben|sutoben keszult|baked|roasted|oven|ofen|gebacken|horneado|au four|assado'),
  W('traditional', 'hagyomanyos|klasszikus|classic|klassisch|magyaros|traditional|klassisch|tradicional|traditionnel'),
  W('leftovers', 'maradek|maradekbol|leftover|leftovers|resteverwertung|sobras|restes|sobras'),
  W('sweet', 'edes|sweet|sus|dulce|sucre|doce'),
  W('savory', 'sos|savory|savoury|herzhaft salzig|salado|sale|salgado'),
  W('vegetable_rich', 'zoldseges|zoldsegben gazdag|veggie|vegetable|gemuse|verduras|legumes|vegetais'),
];
const TAG_INDEX = new Map<string, string>();
for (const [k, ws] of TAG_WORDS) for (const w of ws) TAG_INDEX.set(plain(w), k);
for (const k of TAGS) TAG_INDEX.set(k, k);

/** Bármilyen nyelvű címkelistából a rögzített kulcsok; ami nem illik bele, kiesik. */
export function normalizeTags(list: unknown): string[] {
  const out = new Set<string>();
  for (const x of Array.isArray(list) ? list : []) {
    const k = plain(String(x)).replace(/[_]+/g, '_');
    const v = TAG_INDEX.get(k) ?? TAG_INDEX.get(k.replace(/_/g, ' ')) ?? TAG_INDEX.get(k.replace(/-/g, ' '));
    if (v) out.add(v);
  }
  return [...out].slice(0, 6);
}
