import { children, content, ecdsaDerToRaw, oid, parseTime, readTlv, whole, type Tlv } from './der.ts';

export interface Cert {
  der: Uint8Array; tbs: Uint8Array; sigAlg: string; sig: Uint8Array;
  issuer: Uint8Array; subject: Uint8Array; notBefore: number; notAfter: number;
  spki: Uint8Array; curve: 'P-256' | 'P-384'; pubPoint: Uint8Array;
  ext: Map<string, Uint8Array>;
}

const CURVES: Record<string, 'P-256' | 'P-384'> = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384' };
const HASHES: Record<string, { name: string; size: number }> = {
  '1.2.840.10045.4.3.2': { name: 'SHA-256', size: 0 }, '1.2.840.10045.4.3.3': { name: 'SHA-384', size: 0 },
};

export function parseCert(der: Uint8Array): Cert {
  const top = readTlv(der, 0);
  const [tbsT, algT, sigT] = children(der, top) as [Tlv, Tlv, Tlv];
  const tbsKids = children(der, tbsT);
  let i = 0;
  if (tbsKids[0]!.tag === 0xa0) i++;            // version
  i++;                                           // serial
  i++;                                           // signature alg (ismétlés)
  const issuer = tbsKids[i++]!;
  const validity = children(der, tbsKids[i++]!);
  const subject = tbsKids[i++]!;
  const spkiT = tbsKids[i++]!;
  const spkiKids = children(der, spkiT);
  const algKids = children(der, spkiKids[0]!);
  if (oid(der, algKids[0]!) !== '1.2.840.10045.2.1') throw new Error('cert: not an EC key');
  const curve = CURVES[oid(der, algKids[1]!)];
  if (!curve) throw new Error('cert: unsupported curve');
  const bits = content(der, spkiKids[1]!);       // 0x00 + pont
  const ext = new Map<string, Uint8Array>();
  for (; i < tbsKids.length; i++) {
    if (tbsKids[i]!.tag !== 0xa3) continue;
    for (const e of children(der, children(der, tbsKids[i]!)[0]!)) {
      const k = children(der, e);
      const val = k[k.length - 1]!;              // OCTET STRING (a critical flag előtte opcionális)
      ext.set(oid(der, k[0]!), content(der, val));
    }
  }
  return {
    der, tbs: whole(der, tbsT), sigAlg: oid(der, children(der, algT)[0]!), sig: content(der, sigT).subarray(1),
    issuer: whole(der, issuer), subject: whole(der, subject),
    notBefore: parseTime(der, validity[0]!), notAfter: parseTime(der, validity[1]!),
    spki: whole(der, spkiT), curve, pubPoint: bits.subarray(1), ext,
  };
}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
export const bytesEqual = eq;

async function verifySig(child: Cert, issuer: Cert): Promise<boolean> {
  const h = HASHES[child.sigAlg];
  if (!h) throw new Error('cert: unsupported signature algorithm ' + child.sigAlg);
  const key = await crypto.subtle.importKey('spki', issuer.spki, { name: 'ECDSA', namedCurve: issuer.curve }, false, ['verify']);
  const size = issuer.curve === 'P-256' ? 32 : 48;
  return crypto.subtle.verify({ name: 'ECDSA', hash: h.name }, key, ecdsaDerToRaw(child.sig, size), child.tbs);
}

/**
 * A lánc ellenőrzése a rögzített gyökérig: chain[0] a levél. A gyökér a láncban is szerepelhet (az x5c-ben igen);
 * az utolsó elemnek vagy maga a rögzített gyökérnek kell lennie, vagy azt kell aláírnia.
 */
export async function verifyChain(chainDer: Uint8Array[], rootDer: Uint8Array, nowMs: number): Promise<Cert[]> {
  const root = parseCert(rootDer);
  let list = chainDer.map(parseCert);
  if (list.length && eq(list[list.length - 1]!.der, root.der)) list = list.slice(0, -1);
  const all = [...list, root];
  for (const c of all) if (nowMs < c.notBefore || nowMs > c.notAfter) throw new Error('cert: not valid at this time');
  for (let i = 0; i < all.length - 1; i++) {
    if (!eq(all[i]!.issuer, all[i + 1]!.subject)) throw new Error('cert: issuer mismatch');
    if (!(await verifySig(all[i]!, all[i + 1]!))) throw new Error('cert: bad signature');
  }
  return list;
}
