/**
 * Az EU 14 allergéncsoportja: a modell által megadott csoportnevek egységesítése és a hozzávalók alapján történő kiegészítés.
 * A modell saját listája nem megbízható (hiányos vagy eltérő névvel), ezért a szerver a hozzávalók nevéből is következtet.
 * Ez csak védőháló, nem helyettesíti az app saját, determinisztikus ellenőrzését, ami a végső szabály.
 */
export const GROUPS = ['gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soy', 'milk', 'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs'] as const;
export type Group = (typeof GROUPS)[number];

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

const SYNONYMS: Record<Group, string[]> = {
  gluten: ['gluten', 'gluten', 'bugdawheat', 'bu za', 'cereal', 'cereals', 'wheat', 'buza', 'liszt'],
  crustaceans: ['crustaceans', 'crustacean', 'rakfelek', 'rak', 'shellfish'],
  eggs: ['eggs', 'egg', 'tojas'],
  fish: ['fish', 'hal'],
  peanuts: ['peanuts', 'peanut', 'foldimogyoro'],
  soy: ['soy', 'soya', 'soybeans', 'szoja'],
  milk: ['milk', 'dairy', 'lactose', 'tej', 'tejtermek', 'laktoz'],
  nuts: ['nuts', 'tree nuts', 'treenuts', 'dio', 'olajos magvak', 'olajosmagvak', 'diofelek'],
  celery: ['celery', 'zeller'],
  mustard: ['mustard', 'mustar'],
  sesame: ['sesame', 'szezam'],
  sulphites: ['sulphites', 'sulfites', 'sulphur dioxide', 'szulfit', 'kendioxid'],
  lupin: ['lupin', 'lupine', 'csillagfurt'],
  molluscs: ['molluscs', 'mollusks', 'puhatestuek', 'kagylo'],
};

const LOOKUP = new Map<string, Group>();
for (const [g, list] of Object.entries(SYNONYMS) as [Group, string[]][]) for (const w of list) LOOKUP.set(norm(w), g);

/** A modell által megadott csoportnevek egységesítése (tej, dairy, tejtermék → milk). Ismeretlen nevet eldob. */
export function normalizeGroups(list: unknown): Group[] {
  const out = new Set<Group>();
  for (const x of Array.isArray(list) ? list : []) { const g = LOOKUP.get(norm(String(x))); if (g) out.add(g); }
  return [...out];
}

// Hozzávaló-szavak (ékezet nélkül, részszó-egyezés). Tudatosan inkább túlérzékeny: a téves riasztás olcsóbb, mint a kihagyott allergén.
const WORDS: Record<Group, RegExp> = {
  gluten: /(liszt|buza|rozs|arpa|zab|kenyer|zsemle|kifli|teszta|spagetti|makaroni|galuska|nokedli|bulgur|kuszkusz|dara|korpa|morzsa|piskota|leveles|kakaos csiga|pirit|tarhonya|nudli|tortilla|pita|bagett|szeitan|seitan|sor\b)/,
  crustaceans: /(garnela|rak\b|rakok|languszta|homar|scampi)/,
  eggs: /(tojas|tojasfeher|tojassarga|majonez|tojaslikor)/,
  fish: /(\bhal\b|halfile|lazac|tonhal|ponty|harcsa|pisztrang|szardinia|szardella|makrela|hering|tokehal|busa|keszeg|fogas|tengeri hal|halszosz|worcester)/,
  peanuts: /(foldimogyoro|mogyoroajvar|mogyorovaj|peanut)/,
  soy: /(szoja|tofu|tempeh|edamame|miso|szojaszosz|szojatej)/,
  milk: /(\btej\b|tejfol|tejszin|\bvaj\b|vajat|sajt|joghurt|turo|kefir|mascarpone|ricotta|mozzarella|parmezan|felfujt|laktoz|habtejszin|ghee|zsiros tej|tejpor|vajkrem|tejsavo|krem sajt|cottage)/,
  nuts: /(\bdio\b|dios|mandula|mogyoro\b|mogyoros|kesudio|pisztacia|makadam|pekan|brazil dio|mogyorokrem|marcipan|nutella|gesztenye)/,
  celery: /(zeller|zellerlevel|zellergumo|zellermag|leveszoldseg)/,
  mustard: /(mustar)/,
  sesame: /(szezam|tahini|tahina)/,
  sulphites: /(szulfit|aszalt|szaritott gyumolcs|\bbor\b|borecet|balzsamecet)/,
  lupin: /(csillagfurt)/,
  molluscs: /(kagylo|tintahal|polip|csiga|osztriga|kalamari|szepia)/,
};

// Angol, német, spanyol, francia és portugál hozzávaló-szavak (ugyanaz az elv: inkább túlérzékeny).
const WORDS_INTL: Record<Group, RegExp> = {
  gluten: /(flour|wheat|bread|pasta|spaghetti|noodle|barley|\brye\b|\boats?\b|semolina|couscous|bulgur|breadcrumb|\bbeer\b|mehl|weizen|\bbrot\b|brotchen|nudeln|haferflocken|harina|trigo|\bpan\b|farine|\bble\b|\bpain\b|farinha|trigo|massa\b)/,
  crustaceans: /(shrimp|prawn|\bcrab|lobster|krebs|garnele|krabbe|gamba|camaron|crevette|crabe|homard|camarao|caranguejo)/,
  eggs: /(\begg|eggs\b|mayonnaise|\beier\b|\bei\b|huevo|mayonesa|\boeuf|mayonnaise|\bovos?\b)/,
  fish: /(\bfish\b|salmon|\btuna\b|\bcod\b|anchov|sardine|mackerel|herring|\bfisch|lachs|thunfisch|pescado|atun|salmon|poisson|saumon|thon|peixe|atum)/,
  peanuts: /(peanut|erdnuss|cacahuete|mani\b|cacahuete|arachide|amendoim)/,
  soy: /(\bsoy|tofu|tempeh|edamame|\bmiso\b|\bsoja)/,
  milk: /(\bmilk\b|\bbutter\b|cheese|cream|yogh?urt|mascarpone|ricotta|parmesan|mozzarella|\bghee\b|milch|kase|sahne|joghurt|quark|leche|queso|mantequilla|\bnata\b|yogur|\blait\b|fromage|beurre|creme|yaourt|leite|queijo|manteiga|natas?\b|iogurte)/,
  nuts: /(almond|hazelnut|walnut|cashew|pistachio|pecan|macadamia|marzipan|mandel|haselnuss|walnuss|cashew|almendra|avellana|nuez|nueces|amande|noisette|noix|amendoa|avela|noz\b|nozes)/,
  celery: /(celery|\bsellerie|apio\b|celeri|aipo\b)/,
  mustard: /(mustard|senf|mostaza|moutarde|mostarda)/,
  sesame: /(sesame|tahini|sesam|sesamo|sesame|gergelim)/,
  sulphites: /(\bwine\b|wine vinegar|balsamic|dried (fruit|apricot|grape)|\bwein\b|\bvino\b|\bvin\b|vinho|raisin|passas)/,
  lupin: /(lupin|lupine|lupino|altramuz|tremoco)/,
  molluscs: /(\bclam|mussel|squid|oyster|octopus|calamari|scallop|muschel|tintenfisch|almeja|mejillon|calamar|pulpo|moule|calmar|poulpe|amêijoa|amijoa|lula|polvo)/,
};

// Növényi tej, mogyoróvaj, kakaóvaj stb. nem tejtermék: ezeket a tej-felismerés előtt eltávolítjuk.
const NOT_DAIRY = /((coconut|kokos|kokus|almond|mandel|mandula|soy|soja|szoja|oat|hafer|zab|rice|reis|rizs|cashew|hazelnut|haselnuss|mogyoro|almendra|coco|avoine|amande|noisette|noix de coco|amendoa|aveia)[ -]?(milk|milch|tej|leche|lait|leite|cream|sahne|szin|krem)|(coconut|kokos|kokus|peanut|erdnuss|almond|mandel|nut|nuss|foldi ?mogyoro|mogyoro|kakao|cocoa|cacao|shea|mani|almendra|cacahuete|cacahuete)[ -]?(butter|vaj|mantequilla|beurre|manteiga|krem|cream))/g;

export function detectGroups(ingredientNames: string[]): Group[] {
  const text = ' ' + ingredientNames.map(norm).join(' | ') + ' ';
  const dairyText = text.replace(NOT_DAIRY, ' ');
  return GROUPS.filter((g) => { const t = g === 'milk' ? dairyText : text; return WORDS[g].test(t) || WORDS_INTL[g].test(t); });
}
