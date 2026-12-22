import type { CallResult, Env, ErrorClass, TaskRow } from './types.ts';
import { ProviderError } from './types.ts';
import { decryptSecret } from './crypto.ts';
import { callProvider, extraHeadersFor, type FetchFn } from './providers/index.ts';
import { raiseAlert } from './settings.ts';
import { costMicroUsd, validateSchema } from './util.ts';
import { checkOutput, guardedSystem, withRefusal } from './guard.ts';

interface Candidate {
  model_id: number; model: string; price_in: number; price_out: number;
  provider_id: string; kind: any; base_url: string; key_enc: string;
}

export interface Attempt { provider_id: string; model: string; ok: boolean; error_class?: ErrorClass; http_status?: number; latency_ms: number; }

export type ExecResult =
  | { ok: true; data: any; provider_id: string; model: string; attempts: Attempt[] }
  | { ok: false; code: 'no_route' | 'all_failed' | 'off_topic'; attempts: Attempt[]; message: string };

// Átmeneti hibák megszakítója (izolátumonként, 5 perc).
const breaker = new Map<string, number>();
const BREAKER_MS = 5 * 60_000;
export function resetBreaker() { breaker.clear(); }

export async function loadCandidates(env: Env, taskId: string): Promise<Candidate[]> {
  const rows = await env.DB.prepare(
    `SELECT m.id AS model_id, m.model, m.price_in, m.price_out, p.id AS provider_id, p.kind, p.base_url, p.key_enc
       FROM routes r JOIN models m ON m.id = r.model_id JOIN providers p ON p.id = m.provider_id
      WHERE r.task_id = ? AND m.status = 'ok' AND p.enabled = 1 AND p.status = 'ok' AND p.key_enc IS NOT NULL
      ORDER BY r.position`,
  ).bind(taskId).all<Candidate>();
  return rows.results;
}

function parseJson(text: string): any {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { throw new ProviderError('bad_output', 200, 'a válasz nem érvényes JSON'); }
}

export interface ExecOptions {
  task: TaskRow; user: string; requestId: string;
  principalId: string | null; planId: string | null;
  fetchFn?: FetchFn; now?: () => number;
}

async function logAttempt(env: Env, o: ExecOptions, n: number, c: Candidate, a: Attempt, r: CallResult | null): Promise<number> {
  const inT = r?.inputTokens ?? 0, outT = r?.outputTokens ?? 0;
  const res = await env.DB.prepare(
    `INSERT INTO usage_log (ts, request_id, attempt, final, principal_id, plan_id, task_id, provider_id, model, ok, http_status, error_class,
       in_tokens, out_tokens, cost_usd_micro, latency_ms) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind((o.now ?? Date.now)(), o.requestId, n, o.principalId, o.planId, o.task.id, c.provider_id, c.model, a.ok ? 1 : 0,
    a.http_status ?? null, a.error_class ?? null, inT, outT, costMicroUsd(inT, outT, c.price_in, c.price_out), a.latency_ms).run();
  return res.meta.last_row_id;
}

export async function executeTask(env: Env, o: ExecOptions): Promise<ExecResult> {
  const cands = await loadCandidates(env, o.task.id);
  const attempts: Attempt[] = [];
  const schema = withRefusal(o.task.id, o.task.schema_json ? JSON.parse(o.task.schema_json) : null);
  const clock = o.now ?? Date.now;
  let n = 0, lastId = 0;

  for (const c of cands) {
    const key = `${c.provider_id}/${c.model}`;
    if ((breaker.get(key) ?? 0) > clock()) continue;
    let apiKey: string;
    try { apiKey = await decryptSecret(c.key_enc, env.MASTER_KEY); } catch { continue; }

    for (let retry = 0; retry < 2; retry++) {
      const t0 = clock();
      n++;
      let result: CallResult | null = null;
      const att: Attempt = { provider_id: c.provider_id, model: c.model, ok: false, latency_ms: 0 };
      try {
        result = await callProvider(
          { kind: c.kind, baseUrl: c.base_url, apiKey, extraHeaders: extraHeadersFor(c.provider_id) },
          { model: c.model, system: guardedSystem(o.task.id, o.task.system_prompt), user: o.user, schema, maxOutputTokens: o.task.max_output_tokens, temperature: o.task.temperature },
          o.fetchFn ?? fetch,
        );
        const data = parseJson(result.text);
        const bad = schema ? validateSchema(data, schema) : null;
        if (bad) throw new ProviderError('bad_output', 200, `séma: ${bad}`);
        const g = checkOutput(o.task.id, data);
        att.ok = g.ok; att.latency_ms = clock() - t0;
        if (!g.ok) att.error_class = 'off_topic';
        attempts.push(att);
        lastId = await logAttempt(env, o, n, c, att, result);
        await env.DB.prepare('UPDATE usage_log SET final = 1 WHERE id = ?').bind(lastId).run();
        if (!g.ok) return { ok: false, code: 'off_topic', attempts, message: 'témán kívüli vagy érvénytelen válasz' };
        return { ok: true, data: g.data, provider_id: c.provider_id, model: c.model, attempts };
      } catch (e) {
        const pe = e instanceof ProviderError ? e : new ProviderError('transient', 0, (e as Error).message);
        att.error_class = pe.cls; att.http_status = pe.httpStatus; att.latency_ms = clock() - t0;
        attempts.push(att);
        lastId = await logAttempt(env, o, n, c, att, pe.cls === 'bad_output' ? result : null);
        await applySideEffects(env, c, pe);
        if (pe.cls === 'bad_output' && retry === 0) continue; // egyszer újrapróbáljuk ugyanazt
        break;
      }
    }
  }
  if (lastId) await env.DB.prepare('UPDATE usage_log SET final = 1 WHERE id = ?').bind(lastId).run();
  if (attempts.length === 0) return { ok: false, code: 'no_route', attempts, message: 'nincs használható szolgáltató/modell a feladathoz' };
  return { ok: false, code: 'all_failed', attempts, message: 'minden szolgáltatói próbálkozás sikertelen' };
}

async function applySideEffects(env: Env, c: Candidate, e: ProviderError): Promise<void> {
  const ts = Date.now();
  switch (e.cls) {
    case 'model_gone':
      await env.DB.prepare("UPDATE models SET status = 'gone', status_detail = ?, last_checked_at = ? WHERE id = ?")
        .bind(e.message.slice(0, 200), ts, c.model_id).run();
      await raiseAlert(env, 'model_gone', `${c.provider_id}/${c.model} megszűnt vagy kivezetett; a proxy a következő modellre váltott. ${e.message.slice(0, 160)}`);
      break;
    case 'auth':
      await env.DB.prepare("UPDATE providers SET status = 'auth_error', status_detail = ?, updated_at = ? WHERE id = ?")
        .bind(e.message.slice(0, 200), ts, c.provider_id).run();
      await raiseAlert(env, 'auth_error', `${c.provider_id}: érvénytelen vagy visszavont API-kulcs, a szolgáltató ki lett kapcsolva az útvonalakból.`);
      break;
    case 'billing':
      await env.DB.prepare("UPDATE providers SET status = 'billing', status_detail = ?, updated_at = ? WHERE id = ?")
        .bind(e.message.slice(0, 200), ts, c.provider_id).run();
      await raiseAlert(env, 'billing', `${c.provider_id}: elfogyott a kredit vagy a kvóta, a szolgáltató ki lett kapcsolva az útvonalakból.`);
      break;
    case 'transient':
      breaker.set(`${c.provider_id}/${c.model}`, Date.now() + BREAKER_MS);
      break;
    default:
      break;
  }
}
