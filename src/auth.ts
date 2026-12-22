import type { Env } from './types.ts';
import { b64decode } from './crypto.ts';
import { errorJson } from './util.ts';
import { authenticateAttested } from './identity.ts';

export interface AppIdentity { principalId: string; planId: string; }

/**
 * Az app hitelesítése: App Attest assertion (valódi app) + opcionális StoreKit JWS (előfizetés), lásd identity.ts.
 * A `principalId` az előfizetés `originalTransactionId`-jának, előfizetés nélkül az eszközkulcsnak HMAC-álneve.
 * Helyi fejlesztésben (DEV_AUTH=1) fejlesztői fejlécekkel kiváltható.
 */
export async function authenticateApp(req: Request, env: Env, body: Uint8Array = new Uint8Array()): Promise<AppIdentity | Response> {
  if (env.DEV_AUTH === '1' && req.headers.has('x-dev-principal')) {
    const principalId = (req.headers.get('x-dev-principal') ?? 'dev-user').slice(0, 64);
    const planId = req.headers.get('x-dev-plan') ?? 'pro_monthly';
    const ms = Date.now();
    await env.DB.prepare(
      `INSERT INTO principals (id, plan_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, last_seen = excluded.last_seen`,
    ).bind(principalId, planId, ms, ms).run();
    return { principalId, planId };
  }
  if (!env.APP_ID || !env.BUNDLE_ID) return errorJson(503, 'auth_not_configured', 'APP_ID és BUNDLE_ID nincs beállítva');
  return authenticateAttested(req, env, body);
}

// --- Cloudflare Access JWT (admin) ---

let jwksCache: { at: number; keys: any[] } | null = null;

async function getJwks(team: string): Promise<any[]> {
  if (jwksCache && Date.now() - jwksCache.at < 3_600_000) return jwksCache.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('JWKS fetch failed');
  const j = (await r.json()) as { keys: any[] };
  jwksCache = { at: Date.now(), keys: j.keys };
  return j.keys;
}

/** Az Access által küldött JWT ellenőrzése (RS256, aud, iss, exp). Visszaadja az admin e-mail-címét. */
export async function verifyAdmin(req: Request, env: Env): Promise<string | null> {
  if (env.ADMIN_DEV === '1') return 'dev@local';
  const team = env.ACCESS_TEAM_DOMAIN, aud = env.ACCESS_AUD;
  if (!team || !aud) return null;
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  try {
    const dec = (x: string) => JSON.parse(new TextDecoder().decode(b64decode(x)));
    const header = dec(h), payload = dec(p);
    const jwk = (await getJwks(team)).find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== 'RS256') return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64decode(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const audOk = Array.isArray(payload.aud) ? payload.aud.includes(aud) : payload.aud === aud;
    if (!audOk || payload.iss !== `https://${team}` || payload.exp * 1000 < Date.now()) return null;
    return String(payload.email ?? payload.sub ?? 'admin');
  } catch {
    return null;
  }
}
