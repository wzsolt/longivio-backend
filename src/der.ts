// Minimális DER-olvasó az Apple-tanúsítványláncok ellenőrzéséhez (nincs külső függőség).
export interface Tlv { tag: number; start: number; hdr: number; len: number; end: number; }

export function readTlv(b: Uint8Array, pos: number): Tlv {
  const tag = b[pos]!;
  let l = b[pos + 1]!, hdr = 2;
  if (l & 0x80) {
    const n = l & 0x7f;
    if (n === 0 || n > 4) throw new Error('DER: bad length');
    l = 0;
    for (let i = 0; i < n; i++) l = l * 256 + b[pos + 2 + i]!;
    hdr = 2 + n;
  }
  if (pos + hdr + l > b.length) throw new Error('DER: truncated');
  return { tag, start: pos, hdr, len: l, end: pos + hdr + l };
}

export function children(b: Uint8Array, t: Tlv): Tlv[] {
  const out: Tlv[] = [];
  let p = t.start + t.hdr;
  while (p < t.end) { const c = readTlv(b, p); out.push(c); p = c.end; }
  return out;
}

export const content = (b: Uint8Array, t: Tlv) => b.subarray(t.start + t.hdr, t.end);
export const whole = (b: Uint8Array, t: Tlv) => b.subarray(t.start, t.end);

export function oid(b: Uint8Array, t: Tlv): string {
  const c = content(b, t);
  const parts: number[] = [Math.floor(c[0]! / 40), c[0]! % 40];
  let v = 0;
  for (let i = 1; i < c.length; i++) {
    v = v * 128 + (c[i]! & 0x7f);
    if (!(c[i]! & 0x80)) { parts.push(v); v = 0; }
  }
  return parts.join('.');
}

export function parseTime(b: Uint8Array, t: Tlv): number {
  const s = new TextDecoder().decode(content(b, t));
  const m = t.tag === 0x17 ? s.match(/^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/) : s.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/);
  if (!m) throw new Error('DER: bad time');
  let y = parseInt(m[1]!, 10);
  if (t.tag === 0x17) y += y >= 50 ? 1900 : 2000;
  return Date.UTC(y, parseInt(m[2]!, 10) - 1, parseInt(m[3]!, 10), parseInt(m[4]!, 10), parseInt(m[5]!, 10), parseInt(m[6]!, 10));
}

/** ECDSA DER {r, s} -> nyers r||s (WebCrypto formátum). */
export function ecdsaDerToRaw(der: Uint8Array, size: number): Uint8Array {
  const seq = readTlv(der, 0);
  const [r, s] = children(der, seq);
  if (!r || !s) throw new Error('bad ECDSA signature');
  const fix = (t: Tlv) => {
    let c = content(der, t);
    while (c.length > size && c[0] === 0) c = c.subarray(1);
    const out = new Uint8Array(size);
    if (c.length > size) throw new Error('bad ECDSA integer');
    out.set(c, size - c.length);
    return out;
  };
  const out = new Uint8Array(size * 2);
  out.set(fix(r), 0); out.set(fix(s), size);
  return out;
}
