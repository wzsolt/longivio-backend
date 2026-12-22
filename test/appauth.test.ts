import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAssertion, verifyAttestation } from '../src/appattest.ts';
import { verifySignedTransaction } from '../src/storekit.ts';
import { makeAssertion, makeAttestation, makeJws, makePki, enc, sha256 } from './fixtures.ts';
import { b64decode } from '../src/crypto.ts';
import { APPLE_APP_ATTEST_ROOT, APPLE_ROOT_CA_G3 } from '../src/apple-roots.ts';
import { parseCert } from '../src/x509.ts';

const APP = '83Z6BFRY5A.app.longivio';
const challenge = new Uint8Array(32).fill(9);
const base = (pki: ReturnType<typeof makePki>, a: ReturnType<typeof makeAttestation>, over: any = {}) =>
  ({ attestation: a.attestation, keyId: a.keyId, challenge, appId: APP, rootDer: pki.root, allowDevelopment: true, nowMs: Date.now(), ...over });

test('Apple gyökértanúsítványok: beágyazott, a várt alanyok és ujjlenyomatok', async () => {
  const fp = async (b: Uint8Array) => Buffer.from(await crypto.subtle.digest('SHA-256', b)).toString('hex');
  assert.equal(await fp(APPLE_APP_ATTEST_ROOT), '1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932');
  assert.equal(await fp(APPLE_ROOT_CA_G3), '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179');
  assert.equal(parseCert(APPLE_APP_ATTEST_ROOT).curve, 'P-384'); assert.equal(parseCert(APPLE_ROOT_CA_G3).curve, 'P-384');
});

test('attesztáció: érvényes lánc, nonce, kulcsazonosító, app id, számláló', async () => {
  const pki = makePki(); const a = makeAttestation(pki, { appId: APP, challenge });
  const r = await verifyAttestation(base(pki, a));
  assert.equal(r.development, false); assert.equal(Buffer.from(r.publicKey, 'base64').length, 65);
});

test('attesztáció: elutasítások', async () => {
  const pki = makePki(); const a = makeAttestation(pki, { appId: APP, challenge });
  await assert.rejects(verifyAttestation(base(pki, a, { challenge: new Uint8Array(32).fill(1) })), /nonce/);
  await assert.rejects(verifyAttestation(base(pki, a, { appId: 'X.app.other' })), /app id/);
  await assert.rejects(verifyAttestation(base(pki, a, { keyId: Buffer.from(sha256(enc('x'))).toString('base64') })), /key id/);
  await assert.rejects(verifyAttestation(base(pki, a, { rootDer: makePki().root })), /issuer|signature/);
  await assert.rejects(verifyAttestation(base(pki, makeAttestation(pki, { appId: APP, challenge, tamperNonce: true }))), /nonce/);
  await assert.rejects(verifyAttestation(base(pki, makeAttestation(pki, { appId: APP, challenge, counter: 1 }))), /counter/);
  await assert.rejects(verifyAttestation(base(pki, makeAttestation(pki, { appId: APP, challenge, development: true }), { allowDevelopment: false })), /environment/);
  assert.equal((await verifyAttestation(base(pki, makeAttestation(pki, { appId: APP, challenge, development: true })))).development, true);
  await assert.rejects(verifyAttestation(base(pki, a, { nowMs: Date.now() + 4000 * 864e5 })), /valid/);
});

test('assertion: érvényes, számláló nő, újrajátszás és hamis aláírás elutasítva', async () => {
  const pki = makePki(); const a = makeAttestation(pki, { appId: APP, challenge });
  const pub = Buffer.from(a.key.point).toString('base64');
  const cd = enc('POST /v1/ai/recipe_generate\n{"params":{}}');
  assert.equal(await verifyAssertion({ assertion: makeAssertion(a.key, APP, cd, 1), clientData: cd, publicKey: pub, storedCounter: 0, appId: APP }), 1);
  await assert.rejects(verifyAssertion({ assertion: makeAssertion(a.key, APP, cd, 1), clientData: cd, publicKey: pub, storedCounter: 1, appId: APP }), /replay/);
  await assert.rejects(verifyAssertion({ assertion: makeAssertion(a.key, APP, cd, 2, true), clientData: cd, publicKey: pub, storedCounter: 1, appId: APP }), /signature/);
  await assert.rejects(verifyAssertion({ assertion: makeAssertion(a.key, APP, cd, 2), clientData: enc('POST /v1/ai/other\n'), publicKey: pub, storedCounter: 1, appId: APP }), /signature/);
});

test('StoreKit JWS: érvényes, módosított tartalom, rossz gyökér, hiányzó Apple-jelölő, lejárt tanúsítvány', async () => {
  const payload = { transactionId: '1', originalTransactionId: '100', bundleId: 'app.longivio', productId: 'app.longivio.pro.monthly', expiresDate: Date.now() + 864e5, environment: 'Sandbox' };
  const { jws, root } = makeJws(payload);
  const tx = await verifySignedTransaction(jws, root, Date.now());
  assert.equal(tx.originalTransactionId, '100'); assert.equal(tx.productId, 'app.longivio.pro.monthly');
  const [h, p, s] = jws.split('.');
  const forged = Buffer.from(JSON.stringify({ ...payload, productId: 'app.longivio.pro.yearly' })).toString('base64url');
  await assert.rejects(verifySignedTransaction(`${h}.${forged}.${s}`, root, Date.now()), /signature/);
  await assert.rejects(verifySignedTransaction(jws, makePki().root, Date.now()), /issuer|signature/);
  await assert.rejects(verifySignedTransaction(makeJws(payload, { markers: false }).jws, makeJws(payload, { markers: false }).root, Date.now()), /signature|issuer|App Store/);
  const nm = makeJws(payload, { markers: false }); await assert.rejects(verifySignedTransaction(nm.jws, nm.root, Date.now()), /App Store certificate/);
  await assert.rejects(verifySignedTransaction(jws, root, Date.now() + 4000 * 864e5), /valid/);
  void b64decode;
});
