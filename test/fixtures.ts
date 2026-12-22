// Tesztadatok: saját „Apple" CA-lánc, App Attest attesztáció/assertion és StoreKit JWS építése (node:crypto).
// A valódi Apple-lánc itt nem használható, ezért a verifikáló függvények a gyökeret paraméterként kapják.
import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

const sha256 = (...p: Uint8Array[]) => { const h = createHash('sha256'); p.forEach((x) => h.update(x)); return new Uint8Array(h.digest()); };
const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

// --- DER ---
const len = (n: number) => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]);
const tlv = (tag: number, ...p: Uint8Array[]) => { const body = cat(...p); return cat(new Uint8Array([tag, ...len(body.length)]), body); };
const seq = (...p: Uint8Array[]) => tlv(0x30, ...p);
const oidB = (s: string) => { const a = s.split('.').map(Number); const o = [a[0]! * 40 + a[1]!]; for (const v of a.slice(2)) { const st = [v & 127]; let x = v >> 7; while (x) { st.unshift((x & 127) | 128); x >>= 7; } o.push(...st); } return tlv(0x06, new Uint8Array(o)); };
const utf8 = (s: string) => tlv(0x0c, enc(s));
const name = (cn: string) => seq(tlv(0x31, seq(oidB('2.5.4.3'), utf8(cn))));
const utc = (d: Date) => tlv(0x17, enc(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const SIG_OID: Record<string, string> = { sha256: '1.2.840.10045.4.3.2', sha384: '1.2.840.10045.4.3.3' };

export interface Key { priv: KeyObject; pub: KeyObject; point: Uint8Array; }
export const newKey = (curve: 'P-256' | 'P-384'): Key => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: curve === 'P-256' ? 'prime256v1' : 'secp384r1' });
  const jwk = publicKey.export({ format: 'jwk' }) as any;
  const b = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
  return { priv: privateKey, pub: publicKey, point: cat(new Uint8Array([4]), b(jwk.x), b(jwk.y)) };
};

export function makeCert(o: { subject: string; issuer: string; pub: KeyObject; signer: KeyObject; hash: 'sha256' | 'sha384'; exts?: [string, Uint8Array][]; notBefore?: Date; notAfter?: Date; }): Uint8Array {
  const spki = new Uint8Array(o.pub.export({ type: 'spki', format: 'der' }));
  const sa = seq(oidB(SIG_OID[o.hash]!));
  const exts = (o.exts ?? []).map(([id, v]) => seq(oidB(id), tlv(0x04, v)));
  const tbs = seq(tlv(0xa0, tlv(0x02, new Uint8Array([2]))), tlv(0x02, new Uint8Array([1])), sa, name(o.issuer),
    seq(utc(o.notBefore ?? new Date(Date.now() - 864e5)), utc(o.notAfter ?? new Date(Date.now() + 3650 * 864e5))), name(o.subject), spki,
    ...(exts.length ? [tlv(0xa3, seq(...exts))] : []));
  const sig = new Uint8Array(sign(o.hash, tbs, { key: o.signer, dsaEncoding: 'der' }));
  return seq(tbs, sa, tlv(0x03, new Uint8Array([0]), sig));
}

// --- CBOR (csak az építéshez) ---
type C = number | string | Uint8Array | C[] | Map<string, C>;
const head = (major: number, n: number) => n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255];
export const cbor = (v: C): Uint8Array => {
  if (typeof v === 'number') return new Uint8Array(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === 'string') { const b = enc(v); return cat(new Uint8Array(head(3, b.length)), b); }
  if (v instanceof Uint8Array) return cat(new Uint8Array(head(2, v.length)), v);
  if (Array.isArray(v)) return cat(new Uint8Array(head(4, v.length)), ...v.map(cbor));
  return cat(new Uint8Array(head(5, v.size)), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)]));
};

export interface Pki { root: Uint8Array; inter: Uint8Array; interKey: Key; rootKey: Key; }
export function makePki(markInter?: string): Pki {
  const rootKey = newKey('P-384'), interKey = newKey('P-384');
  const root = makeCert({ subject: 'Test Root', issuer: 'Test Root', pub: rootKey.pub, signer: rootKey.priv, hash: 'sha384' });
  const inter = makeCert({ subject: 'Test Intermediate', issuer: 'Test Root', pub: interKey.pub, signer: rootKey.priv, hash: 'sha384', exts: markInter ? [[markInter, new Uint8Array([5, 0])]] : [] });
  return { root, inter, interKey, rootKey };
}

export function makeAttestation(pki: Pki, p: { appId: string; challenge: Uint8Array; development?: boolean; counter?: number; tamperNonce?: boolean; }) {
  const key = newKey('P-256');
  const keyHash = sha256(key.point);
  const aaguid = new Uint8Array(16); aaguid.set(enc(p.development ? 'appattestdevelop' : 'appattest'));
  const cose = cbor(new Map<string, C>([['1', 2], ['3', -7]]));
  const authData = cat(sha256(enc(p.appId)), new Uint8Array([0x40]), new Uint8Array([0, 0, 0, p.counter ?? 0]), aaguid, new Uint8Array([0, 32]), keyHash, cose);
  const nonce = sha256(authData, sha256(p.challenge));
  if (p.tamperNonce) nonce[0] = nonce[0]! ^ 1;
  const ext = seq(tlv(0xa1, tlv(0x04, nonce)));
  const leaf = makeCert({ subject: 'Leaf', issuer: 'Test Intermediate', pub: key.pub, signer: pki.interKey.priv, hash: 'sha384', exts: [['1.2.840.113635.100.8.2', ext]] });
  const attestation = cbor(new Map<string, C>([['fmt', 'apple-appattest'], ['attStmt', new Map<string, C>([['x5c', [leaf, pki.inter]], ['receipt', new Uint8Array([1, 2, 3])]])], ['authData', authData]]));
  return { attestation, key, keyId: Buffer.from(keyHash).toString('base64') };
}

export function makeAssertion(key: Key, appId: string, clientData: Uint8Array, counter: number, tamper = false) {
  const authData = cat(sha256(enc(appId)), new Uint8Array([0x40]), new Uint8Array([(counter >> 24) & 255, (counter >> 16) & 255, (counter >> 8) & 255, counter & 255]));
  const nonce = sha256(authData, sha256(clientData));
  const sig = new Uint8Array(sign('sha256', nonce, { key: key.priv, dsaEncoding: 'der' }));
  if (tamper) sig[sig.length - 1] = sig[sig.length - 1]! ^ 1;
  return cbor(new Map<string, C>([['signature', sig], ['authenticatorData', authData]]));
}

export function makeJws(payload: Record<string, unknown>, o: { markers?: boolean; notAfter?: Date; pki?: Pki } = {}) {
  const pki = o.pki ?? makePki(o.markers === false ? undefined : '1.2.840.113635.100.6.2.1');
  const leafKey = newKey('P-256');
  const leaf = makeCert({ subject: 'Leaf', issuer: 'Test Intermediate', pub: leafKey.pub, signer: pki.interKey.priv, hash: 'sha384', notAfter: o.notAfter,
    exts: o.markers === false ? [] : [['1.2.840.113635.100.6.11.1', new Uint8Array([5, 0])]] });
  const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');
  const h = b64u(JSON.stringify({ alg: 'ES256', x5c: [Buffer.from(leaf).toString('base64'), Buffer.from(pki.inter).toString('base64'), Buffer.from(pki.root).toString('base64')] }));
  const p = b64u(JSON.stringify(payload));
  const sig = sign('sha256', enc(`${h}.${p}`), { key: leafKey.priv, dsaEncoding: 'ieee-p1363' });
  return { jws: `${h}.${p}.${b64u(sig)}`, root: pki.root };
}

export { sha256, enc, cat, createPublicKey };
