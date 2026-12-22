export const now = () => Date.now();

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function errorJson(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

/** Hét kulcsa: a hét hétfőjének (UTC) ISO-hétszáma, pl. 2026-W52. */
export function weekKey(ms: number): string {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7; // hétfő = 0
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  const thursday = new Date(monday + 3 * 86400000);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / 86400000 / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function nextWeekStart(ms: number): number {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 7);
}

/** Költség mikro-USD-ban: az ár USD / 1M token, ezért tokenszám × ár = mikro-USD. */
export function costMicroUsd(inTokens: number, outTokens: number, priceIn: number, priceOut: number): number {
  return Math.round(inTokens * priceIn + outTokens * priceOut);
}

/** Egyszerű JSON-séma ellenőrzés (type, required, properties, items, enum); a kimenetre elég. */
export function validateSchema(value: unknown, schema: any, path = '$'): string | null {
  if (!schema || typeof schema !== 'object') return null;
  const t = schema.type;
  const isObj = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (t === 'object') {
    if (!isObj) return `${path}: objektum kell`;
    for (const k of schema.required ?? []) if (!(k in (value as object))) return `${path}.${k}: hiányzik`;
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in (value as object)) {
        const e = validateSchema((value as any)[k], sub, `${path}.${k}`);
        if (e) return e;
      }
    }
  } else if (t === 'array') {
    if (!Array.isArray(value)) return `${path}: tömb kell`;
    for (let i = 0; i < value.length; i++) {
      const e = validateSchema(value[i], schema.items, `${path}[${i}]`);
      if (e) return e;
    }
  } else if (t === 'string') { if (typeof value !== 'string') return `${path}: szöveg kell`; }
  else if (t === 'integer') { if (!Number.isInteger(value)) return `${path}: egész szám kell`; }
  else if (t === 'number') { if (typeof value !== 'number') return `${path}: szám kell`; }
  else if (t === 'boolean') { if (typeof value !== 'boolean') return `${path}: igaz/hamis kell`; }
  if (schema.enum && !schema.enum.includes(value)) return `${path}: nem megengedett érték`;
  return null;
}
