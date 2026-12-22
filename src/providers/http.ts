import { ProviderError } from '../types.ts';
import { classifyHttpError } from '../errors.ts';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function postJson(
  fetchFn: FetchFn, url: string, headers: Record<string, string>, body: unknown, timeoutMs = 60_000,
): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new ProviderError('transient', 0, `network: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError(classifyHttpError(res.status, text), res.status, text.slice(0, 500));
  try { return JSON.parse(text); } catch { throw new ProviderError('bad_output', res.status, 'non-JSON provider response'); }
}

export async function getJson(fetchFn: FetchFn, url: string, headers: Record<string, string>, timeoutMs = 20_000): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers, signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) throw new ProviderError(classifyHttpError(res.status, text), res.status, text.slice(0, 500));
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('transient', 0, `network: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}
