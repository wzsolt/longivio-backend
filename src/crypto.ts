const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64decode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}
export function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function aesKey(masterB64: string): Promise<CryptoKey> {
  const raw = b64decode(masterB64);
  if (raw.length !== 32) throw new Error('MASTER_KEY must be 32 bytes (base64)');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string, masterB64: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(masterB64), enc.encode(plain));
  return `v1:${b64encode(iv)}:${b64encode(ct)}`;
}

export async function decryptSecret(blob: string, masterB64: string): Promise<string> {
  const [v, iv, ct] = blob.split(':');
  if (v !== 'v1' || !iv || !ct) throw new Error('bad secret format');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64decode(iv) }, await aesKey(masterB64), b64decode(ct));
  return dec.decode(pt);
}

/** Álnév: HMAC-SHA256(kulcs, érték), hexben, 32 karakterre rövidítve. */
export async function pseudonym(value: string, hmacB64: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', b64decode(hmacB64), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(value))).slice(0, 32);
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
