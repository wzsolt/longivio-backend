// Minimális CBOR-olvasó (az App Attest attesztáció és assertion objektumaihoz).
export function cborDecode(b: Uint8Array): unknown {
  let p = 0;
  const read = (): unknown => {
    const ib = b[p++]!; const major = ib >> 5; let ai = ib & 31;
    const num = (): number => {
      if (ai < 24) return ai;
      const n = ai === 24 ? 1 : ai === 25 ? 2 : ai === 26 ? 4 : ai === 27 ? 8 : -1;
      if (n < 0) throw new Error('CBOR: unsupported');
      let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p++]!; return v;
    };
    switch (major) {
      case 0: return num();
      case 1: return -1 - num();
      case 2: { const n = num(); const o = b.slice(p, p + n); p += n; return o; }
      case 3: { const n = num(); const s = new TextDecoder().decode(b.subarray(p, p + n)); p += n; return s; }
      case 4: { const n = num(); const a: unknown[] = []; for (let i = 0; i < n; i++) a.push(read()); return a; }
      case 5: { const n = num(); const m = new Map<unknown, unknown>(); for (let i = 0; i < n; i++) { const k = read(); m.set(k, read()); } return m; }
      case 7: { if (ai === 20) return false; if (ai === 21) return true; if (ai === 22) return null; throw new Error('CBOR: unsupported simple'); }
      default: throw new Error('CBOR: unsupported major');
    }
  };
  const v = read();
  return v;
}
