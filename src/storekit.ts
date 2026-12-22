import { b64decode } from './crypto.ts';
import { ecdsaDerToRaw } from './der.ts';
import { verifyChain } from './x509.ts';

export interface SignedTransaction {
  transactionId: string; originalTransactionId: string; bundleId: string; productId: string;
  purchaseDate?: number; expiresDate?: number; revocationDate?: number; type?: string; environment?: string; appAccountToken?: string;
}

const MARK_LEAF = '1.2.840.113635.100.6.11.1', MARK_INTERMEDIATE = '1.2.840.113635.100.6.2.1';
const dec = (s: string) => JSON.parse(new TextDecoder().decode(b64decode(s)));

/** Az App Store által aláírt tranzakció (JWS) ellenőrzése: lánc az Apple Root CA - G3-ig, ES256 aláírás. */
export async function verifySignedTransaction(jws: string, rootDer: Uint8Array, nowMs: number, markers = true): Promise<SignedTransaction> {
  const [h, p, s] = jws.split('.');
  if (!h || !p || !s) throw new Error('jws: format');
  const header = dec(h);
  if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length < 2) throw new Error('jws: header');
  const chain = await verifyChain(header.x5c.map((c: string) => b64decode(c)), rootDer, nowMs);
  if (markers && (!chain[0]!.ext.has(MARK_LEAF) || !chain[chain.length - 1]!.ext.has(MARK_INTERMEDIATE))) throw new Error('jws: not an App Store certificate');
  const key = await crypto.subtle.importKey('spki', chain[0]!.spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const raw = b64decode(s);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw.length === 64 ? raw : ecdsaDerToRaw(raw, 32), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('jws: bad signature');
  return dec(p) as SignedTransaction;
}
