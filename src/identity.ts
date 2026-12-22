import type { Env } from './types.ts';
import { b64decode, b64encode, pseudonym, sha256Hex } from './crypto.ts';
import { verifyAssertion, verifyAttestation } from './appattest.ts';
import { verifySignedTransaction } from './storekit.ts';
import { APPLE_APP_ATTEST_ROOT, APPLE_ROOT_CA_G3 } from './apple-roots.ts';
import { getSetting } from './settings.ts';
import { errorJson, json } from './util.ts';

export interface AppIdentity { principalId: string; planId: string; }

/** Rögzített Apple-gyökerek; csak helyi fejlesztésben (ADMIN_DEV=1) írhatók felül tesztgyökerekkel. */
function roots(env: Env): { attest: Uint8Array; g3: Uint8Array } {
  if (env.ADMIN_DEV === '1' && env.TEST_ROOTS) { const t = JSON.parse(env.TEST_ROOTS); return { attest: b64decode(t.attest), g3: b64decode(t.g3) }; }
  return { attest: APPLE_APP_ATTEST_ROOT, g3: APPLE_ROOT_CA_G3 };
}

const TX_TTL = 3_600_000;           // egy ellenőrzött tranzakció 1 óráig újraellenőrzés nélkül érvényes
const CHALLENGE_TTL = 5 * 60_000;
const MAX_CHALLENGES_PER_IP_HOUR = 30;

const bodyHash = (m: string, path: string, body: Uint8Array) => {
  const head = new TextEncoder().encode(`${m} ${path}\n`);
  const all = new Uint8Array(head.length + body.length); all.set(head); all.set(body, head.length); return all;
};

export async function issueChallenge(req: Request, env: Env): Promise<Response> {
  const now = Date.now();
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  const ipHash = await pseudonym('ip:' + ip, env.HMAC_KEY);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM challenges WHERE ip_hash = ? AND ts > ?').bind(ipHash, now - 3_600_000).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_CHALLENGES_PER_IP_HOUR) return errorJson(429, 'rate_limited', 'túl sok kihívás-kérés');
  const challenge = b64encode(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT INTO challenges (challenge, ts, ip_hash) VALUES (?, ?, ?)').bind(challenge, now, ipHash).run();
  await env.DB.prepare('DELETE FROM challenges WHERE ts < ?').bind(now - CHALLENGE_TTL * 12).run();
  return json({ challenge });
}

export async function registerDevice(body: any, env: Env): Promise<Response> {
  const now = Date.now();
  const { key_id: keyId, attestation, challenge } = body ?? {};
  if (typeof keyId !== 'string' || typeof attestation !== 'string' || typeof challenge !== 'string') return errorJson(400, 'bad_request', 'key_id, attestation, challenge kell');
  // a kihívás egyszer használható és friss: előbb ezt ellenőrizzük, mert az attesztáció ellenőrzése a drága
  const row = await env.DB.prepare('DELETE FROM challenges WHERE challenge = ? RETURNING ts').bind(challenge).first<{ ts: number }>();
  if (!row || now - row.ts > CHALLENGE_TTL) return errorJson(400, 'bad_challenge', 'érvénytelen vagy lejárt kihívás');
  try {
    const r = await verifyAttestation({
      attestation: b64decode(attestation), keyId, challenge: b64decode(challenge), appId: env.APP_ID ?? '',
      rootDer: roots(env).attest, allowDevelopment: (await getSetting(env, 'allow_dev_attest', '1')) === '1', nowMs: now,
    });
    await env.DB.prepare('INSERT INTO devices (key_id, public_key, counter, development, created_at, last_seen) VALUES (?, ?, 0, ?, ?, ?) ON CONFLICT(key_id) DO NOTHING')
      .bind(keyId, r.publicKey, r.development ? 1 : 0, now, now).run();
    return json({ ok: true });
  } catch (e) {
    return errorJson(401, 'attestation_failed', (e as Error).message.slice(0, 120));
  }
}

/** Valódi hitelesítés: App Attest assertion (eszköz) + opcionális StoreKit JWS (előfizetés) -> álnevesített azonosító és csomag. */
export async function authenticateAttested(req: Request, env: Env, body: Uint8Array): Promise<AppIdentity | Response> {
  const now = Date.now();
  const keyId = req.headers.get('x-app-key'), assertion = req.headers.get('x-app-assertion');
  if (!keyId || !assertion) return errorJson(401, 'attestation_required', 'App Attest hitelesítés kell');
  const dev = await env.DB.prepare('SELECT * FROM devices WHERE key_id = ?').bind(keyId).first<{ public_key: string; counter: number }>();
  if (!dev) return errorJson(401, 'unknown_device', 'ismeretlen eszköz: előbb /v1/attest');
  let counter: number;
  try {
    counter = await verifyAssertion({ assertion: b64decode(assertion), clientData: bodyHash(req.method, new URL(req.url).pathname, body), publicKey: dev.public_key, storedCounter: dev.counter, appId: env.APP_ID ?? '' });
  } catch (e) { return errorJson(401, 'assertion_failed', (e as Error).message.slice(0, 120)); }
  const upd = await env.DB.prepare('UPDATE devices SET counter = ?, last_seen = ? WHERE key_id = ? AND counter < ?').bind(counter, now, keyId, counter).run();
  if (!upd.meta.changes) return errorJson(401, 'assertion_failed', 'újrajátszás');

  let principalId = await pseudonym('key:' + keyId, env.HMAC_KEY), planId = 'free';
  const jws = req.headers.get('x-app-transaction');
  if (jws) {
    const sub = await resolveSubscription(jws, env, now);
    if (sub) { principalId = sub.principalId; planId = sub.planId; }
  }
  if (planId === 'free' && (await getSetting(env, 'open_pro_for_attested', '0')) === '1') planId = 'tester';
  await env.DB.prepare(`INSERT INTO principals (id, plan_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, last_seen = excluded.last_seen`).bind(principalId, planId, now, now).run();
  return { principalId, planId };
}

async function resolveSubscription(jws: string, env: Env, now: number): Promise<AppIdentity | null> {
  const h = await sha256Hex(jws);
  const hit = await env.DB.prepare('SELECT principal_id, plan_id, expires_at, verified_at FROM tx_cache WHERE jws_hash = ?').bind(h).first<any>();
  if (hit && now - hit.verified_at < TX_TTL && hit.expires_at > now) return { principalId: hit.principal_id, planId: hit.plan_id };
  try {
    const tx = await verifySignedTransaction(jws, roots(env).g3, now);
    if (tx.bundleId !== env.BUNDLE_ID || tx.revocationDate || !tx.expiresDate || tx.expiresDate <= now) return null;
    if (tx.environment !== 'Production' && !(tx.environment === 'Sandbox' && (await getSetting(env, 'allow_sandbox_receipts', '0')) === '1')) return null;
    const prod = await env.DB.prepare("SELECT plan_id FROM products WHERE product_id = ? AND kind = 'subscription' AND enabled = 1").bind(tx.productId).first<{ plan_id: string }>();
    if (!prod?.plan_id) return null;
    const principalId = await pseudonym('tx:' + tx.originalTransactionId, env.HMAC_KEY);
    await env.DB.prepare('INSERT OR REPLACE INTO tx_cache (jws_hash, principal_id, plan_id, product_id, expires_at, verified_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(h, principalId, prod.plan_id, tx.productId, tx.expiresDate, now).run();
    return { principalId, planId: prod.plan_id };
  } catch { return null; }
}
