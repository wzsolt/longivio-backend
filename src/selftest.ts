import type { Env } from './types.ts';
import { verifyAttestation, verifyAssertion } from './appattest.ts';
import { verifySignedTransaction } from './storekit.ts';
import { b64decode } from './crypto.ts';
import { checkModelHealth } from './health.ts';
import { getSetting, setSetting } from './settings.ts';

export type SelfKind = 'noop' | 'attest' | 'jws' | 'assert' | 'sync';

/** Hamis Apple-lánccal futtatott ellenőrzések: a Worker CPU-idejét a Cloudflare méri (1102 hiba / analitika). */
export async function runSelfTest(env: Env, kind: SelfKind, reps: number): Promise<void> {
  const { FX } = await import('./selftest-fixtures.ts');
  const d = (x: string) => b64decode(x), now = Date.now();
  let pub = '';
  const att = async () => (await verifyAttestation({ attestation: d(FX.attestation), keyId: FX.keyId, challenge: d(FX.challenge), appId: FX.appId, rootDer: d(FX.attestRoot), allowDevelopment: true, nowMs: now })).publicKey;
  for (let i = 0; i < reps; i++) {
    if (kind === 'attest') await att();
    else if (kind === 'jws') await verifySignedTransaction(FX.jws, d(FX.jwsRoot), now);
    else if (kind === 'assert') { pub ||= await att(); await verifyAssertion({ assertion: d(FX.assertion), clientData: d(FX.clientData), publicKey: pub, storedCounter: 0, appId: FX.appId }); }
    else if (kind === 'sync') await checkModelHealth(env);
  }
}

const PLAN: [SelfKind, number][] = [['noop', 1], ['attest', 1], ['attest', 2], ['attest', 4], ['jws', 1], ['jws', 2], ['jws', 4], ['assert', 1], ['assert', 4], ['sync', 1]];

/** Percenkénti cron-lépés (csak ha a selftest_enabled=1): egy mérés, az eredmény a settings táblába kerül. */
export async function selfTestTick(env: Env): Promise<void> {
  if ((await getSetting(env, 'selftest_enabled', '0')) !== '1') return;
  const idx = Number((await getSetting(env, 'selftest_idx', '0')));
  if (idx >= PLAN.length) return;
  const [kind, reps] = PLAN[idx]!;
  await setSetting(env, 'selftest_idx', String(idx + 1));          // előbb léptetünk: ha a futás CPU-limiten elhal, a következő perc már a következő lépés
  const log = JSON.parse((await getSetting(env, 'selftest_log', '[]'))) as unknown[];
  const entry: Record<string, unknown> = { ts: Date.now(), kind, reps, done: false };
  log.push(entry); await setSetting(env, 'selftest_log', JSON.stringify(log));
  try { await runSelfTest(env, kind, reps); entry.done = true; } catch (e) { entry.error = String((e as Error).message ?? e).slice(0, 200); }
  await setSetting(env, 'selftest_log', JSON.stringify(log));
}
