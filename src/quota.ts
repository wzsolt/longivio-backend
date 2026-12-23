import type { Env } from './types.ts';
import { weekKey } from './util.ts';

export interface Allowance { limit: number; used: number; credits: number; }

export async function getAllowance(env: Env, principalId: string, planId: string, taskId: string, ms: number): Promise<Allowance> {
  const lim = await env.DB.prepare('SELECT per_week FROM limits WHERE plan_id = ? AND task_id = ?')
    .bind(planId, taskId).first<{ per_week: number }>();
  const plan = await env.DB.prepare('SELECT ai_enabled FROM plans WHERE id = ?').bind(planId).first<{ ai_enabled: number }>();
  const used = await env.DB.prepare('SELECT count FROM usage_week WHERE principal_id = ? AND task_id = ? AND week_key = ?')
    .bind(principalId, taskId, weekKey(ms)).first<{ count: number }>();
  const p = await env.DB.prepare('SELECT credits FROM principals WHERE id = ?').bind(principalId).first<{ credits: number }>();
  return { limit: plan?.ai_enabled ? (lim?.per_week ?? 0) : 0, used: used?.count ?? 0, credits: p?.credits ?? 0 };
}

export type Reservation = { source: 'weekly' | 'credit' } | null;

/** Egy egység lefoglalása, atomikusan: előbb a heti keretből, utána a kreditből. */
export async function reserve(env: Env, principalId: string, planId: string, taskId: string, ms: number): Promise<Reservation> {
  const a = await getAllowance(env, principalId, planId, taskId, ms);
  const wk = weekKey(ms);
  if (a.limit > 0) {
    await env.DB.prepare('INSERT OR IGNORE INTO usage_week (principal_id, task_id, week_key, count) VALUES (?, ?, ?, 0)')
      .bind(principalId, taskId, wk).run();
    const r = await env.DB.prepare('UPDATE usage_week SET count = count + 1 WHERE principal_id = ? AND task_id = ? AND week_key = ? AND count < ?')
      .bind(principalId, taskId, wk, a.limit).run();
    if (r.meta.changes > 0) return { source: 'weekly' };
  }
  const plan = await env.DB.prepare('SELECT ai_enabled FROM plans WHERE id = ?').bind(planId).first<{ ai_enabled: number }>();
  if (plan?.ai_enabled) {
    const r = await env.DB.prepare('UPDATE principals SET credits = credits - 1 WHERE id = ? AND credits > 0').bind(principalId).run();
    if (r.meta.changes > 0) {
      await env.DB.prepare('INSERT INTO credit_ledger (principal_id, delta, reason, ref, created_at) VALUES (?, -1, ?, NULL, ?)')
        .bind(principalId, 'use', ms).run();
      return { source: 'credit' };
    }
  }
  return null;
}

/** Sikertelen kérésnél a lefoglalás visszaadása. */
export async function release(env: Env, principalId: string, taskId: string, ms: number, r: NonNullable<Reservation>): Promise<void> {
  if (r.source === 'weekly') {
    await env.DB.prepare('UPDATE usage_week SET count = MAX(count - 1, 0) WHERE principal_id = ? AND task_id = ? AND week_key = ?')
      .bind(principalId, taskId, weekKey(ms)).run();
  } else {
    await env.DB.prepare('UPDATE principals SET credits = credits + 1 WHERE id = ?').bind(principalId).run();
    await env.DB.prepare('INSERT INTO credit_ledger (principal_id, delta, reason, ref, created_at) VALUES (?, 1, ?, NULL, ?)')
      .bind(principalId, 'refund_use', ms).run();
  }
}

export async function recentRequestCount(env: Env, principalId: string, ms: number): Promise<number> {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE principal_id = ? AND final = 1 AND task_id != 'recipe_image' AND ts > ?")
    .bind(principalId, ms - 60_000).first<{ n: number }>();
  return r?.n ?? 0;
}
