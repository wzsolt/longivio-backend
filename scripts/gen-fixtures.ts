// CPU-mérési fixture-ök (hamis Apple-lánccal): src/selftest-fixtures.ts. Csak a /admin/api/selftest használja.
import { writeFileSync } from 'node:fs';
import { makePki, makeAttestation, makeAssertion, makeJws, enc, sha256 } from '../test/fixtures.ts';
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const APP = 'SELFTEST.app.longivio';
const pkiA = makePki(), pkiJ = makePki('1.2.840.113635.100.6.2.1');
const challenge = enc('selftest-challenge');
const att = makeAttestation(pkiA, { appId: APP, challenge });
const clientData = enc('POST /v1/ai/recipe_generate\n{}');
const assertion = makeAssertion(att.key, APP, clientData, 1);
const jws = makeJws({ transactionId: '1', originalTransactionId: '1', bundleId: 'selftest', productId: 'x', expiresDate: Date.now() + 3650 * 864e5, environment: 'Sandbox' }, { pki: pkiJ }).jws;
const pubPoint = b64(att.key.point);
const out = { appId: APP, attestRoot: b64(pkiA.root), jwsRoot: b64(pkiJ.root), attestation: b64(att.attestation), keyId: att.keyId, challenge: b64(challenge), assertion: b64(assertion), clientData: b64(clientData), jws, bundle: 'selftest' };
void sha256; void pubPoint;
writeFileSync('src/selftest-fixtures.ts', '// GENERÁLT (npm run fixtures): hamis Apple-lánc, csak CPU-méréshez.\nexport const FX = ' + JSON.stringify(out, null, 1) + ';\n');
console.log('selftest-fixtures.ts kész');
