import type { Env } from './types.ts';

export async function getSetting(env: Env, key: string, fallback: string): Promise<string> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? fallback;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value).run();
}

export async function audit(env: Env, actor: string, action: string, detail?: unknown): Promise<void> {
  await env.DB.prepare('INSERT INTO audit (ts, actor, action, detail) VALUES (?, ?, ?, ?)')
    .bind(Date.now(), actor, action, detail === undefined ? null : JSON.stringify(detail)).run();
}

/** Riasztás: adatbázisba kerül, és ha van webhook, oda is megy. Az e-mail küldés a telepítéskor köthető be. */
export async function raiseAlert(env: Env, kind: string, detail: string): Promise<void> {
  let notified = 0;
  if (env.ALERT_WEBHOOK_URL) {
    try {
      const r = await fetch(env.ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[Longivio AI] ${kind}: ${detail}` }),
      });
      notified = r.ok ? 1 : 0;
    } catch { notified = 0; }
  }
  await env.DB.prepare('INSERT INTO alerts (ts, kind, detail, notified) VALUES (?, ?, ?, ?)')
    .bind(Date.now(), kind, detail, notified).run();
}
