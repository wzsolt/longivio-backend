import { cborDecode } from './cbor.ts';
import { children, content, oid, readTlv } from './der.ts';
import { b64decode, b64encode } from './crypto.ts';
import { bytesEqual, verifyChain } from './x509.ts';
import { ecdsaDerToRaw } from './der.ts';

const NONCE_OID = '1.2.840.113635.100.8.2';
const te = new TextEncoder();
const sha256 = async (...parts: Uint8Array[]) => {
  const n = parts.reduce((a, p) => a + p.length, 0); const all = new Uint8Array(n); let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', all));
};
const aaguid = (s: string) => { const a = new Uint8Array(16); a.set(te.encode(s)); return a; };
const AAGUID_PROD = aaguid('appattest'), AAGUID_DEV = aaguid('appattestdevelop');

export interface AttestResult { publicKey: string; development: boolean; }

/** Az App Attest attesztáció ellenőrzése (https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server). */
export async function verifyAttestation(p: {
  attestation: Uint8Array; keyId: string; challenge: Uint8Array; appId: string; rootDer: Uint8Array; allowDevelopment: boolean; nowMs: number;
}): Promise<AttestResult> {
  const obj = cborDecode(p.attestation) as Map<string, any>;
  if (!(obj instanceof Map) || obj.get('fmt') !== 'apple-appattest') throw new Error('attest: bad format');
  const authData = obj.get('authData') as Uint8Array;
  const x5c = obj.get('attStmt')?.get('x5c') as Uint8Array[] | undefined;
  if (!authData || !x5c || x5c.length < 2) throw new Error('attest: missing data');
  const chain = await verifyChain(x5c, p.rootDer, p.nowMs);
  const leaf = chain[0]!;
  // a nonce: SHA256(authData || SHA256(challenge)) = a tanúsítvány kiterjesztésében lévő érték
  const nonce = await sha256(authData, await sha256(p.challenge));
  const extVal = leaf.ext.get(NONCE_OID);
  if (!extVal) throw new Error('attest: no nonce extension');
  const seq = readTlv(extVal, 0);
  const tagged = children(extVal, seq)[0]!;                         // [1] EXPLICIT
  const octet = children(extVal, tagged)[0]!;                       // OCTET STRING
  if (!bytesEqual(content(extVal, octet), nonce)) throw new Error('attest: nonce mismatch');
  // a kulcsazonosító = a levélkulcs (X9.62 pont) SHA-256-ja
  const keyHash = await sha256(leaf.pubPoint);
  if (b64encode(keyHash) !== p.keyId && !bytesEqual(keyHash, safeB64(p.keyId))) throw new Error('attest: key id mismatch');
  // authData: rpIdHash(32) flags(1) counter(4) aaguid(16) credIdLen(2) credId
  if (authData.length < 55) throw new Error('attest: short authData');
  if (!bytesEqual(authData.subarray(0, 32), await sha256(te.encode(p.appId)))) throw new Error('attest: app id mismatch');
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  if (counter !== 0) throw new Error('attest: counter must be 0');
  const guid = authData.subarray(37, 53);
  const development = bytesEqual(guid, AAGUID_DEV);
  if (!bytesEqual(guid, AAGUID_PROD) && !(development && p.allowDevelopment)) throw new Error('attest: environment not allowed');
  const credLen = (authData[53]! << 8) | authData[54]!;
  if (!bytesEqual(authData.subarray(55, 55 + credLen), keyHash)) throw new Error('attest: credential id mismatch');
  return { publicKey: b64encode(leaf.pubPoint), development };
}

function safeB64(s: string): Uint8Array { try { return b64decode(s); } catch { return new Uint8Array(); } }

/** Az assertion ellenőrzése; visszaadja az új számláló-értéket. A kérés clientData-ja a hívó dolga. */
export async function verifyAssertion(p: {
  assertion: Uint8Array; clientData: Uint8Array; publicKey: string; storedCounter: number; appId: string;
}): Promise<number> {
  const obj = cborDecode(p.assertion) as Map<string, any>;
  const sig = obj.get('signature') as Uint8Array, authData = obj.get('authenticatorData') as Uint8Array;
  if (!sig || !authData || authData.length < 37) throw new Error('assertion: bad object');
  if (!bytesEqual(authData.subarray(0, 32), await sha256(te.encode(p.appId)))) throw new Error('assertion: app id mismatch');
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  if (counter <= p.storedCounter) throw new Error('assertion: counter did not increase (replay)');
  const nonce = await sha256(authData, await sha256(p.clientData));
  const key = await crypto.subtle.importKey('raw', b64decode(p.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, ecdsaDerToRaw(sig, 32), nonce))) throw new Error('assertion: bad signature');
  return counter;
}

export { oid as _oid };
