import type { CallRequest, CallResult, ProviderConfig } from '../types.ts';
import { ProviderError } from '../types.ts';
import { getJson, postJson, type FetchFn } from './http.ts';

const VERSION = '2023-06-01';

/** Anthropic Messages API; a strukturált kimenethez kötelező eszközhívást (tool_use) használunk. */
export async function callAnthropic(cfg: ProviderConfig, req: CallRequest, fetchFn: FetchFn): Promise<CallResult> {
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
  };
  if (req.temperature != null) body.temperature = req.temperature;
  if (req.schema) {
    body.tools = [{ name: 'result', description: 'A kért eredmény JSON-ban.', input_schema: req.schema }];
    body.tool_choice = { type: 'tool', name: 'result' };
  }
  const base = cfg.baseUrl.replace(/\/$/, '');
  const json = await postJson(fetchFn, `${base}/v1/messages`, {
    'x-api-key': cfg.apiKey, 'anthropic-version': VERSION,
  }, body);
  const blocks: any[] = json?.content ?? [];
  let text: string | undefined;
  const tool = blocks.find((b) => b.type === 'tool_use');
  if (tool) text = JSON.stringify(tool.input);
  else text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (!text) throw new ProviderError('bad_output', 200, `empty response (stop_reason=${json?.stop_reason ?? '?'})`);
  return { text, inputTokens: json?.usage?.input_tokens ?? 0, outputTokens: json?.usage?.output_tokens ?? 0 };
}

export async function listAnthropicModels(cfg: ProviderConfig, fetchFn: FetchFn): Promise<string[]> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  const json = await getJson(fetchFn, `${base}/v1/models?limit=1000`, { 'x-api-key': cfg.apiKey, 'anthropic-version': VERSION });
  return (json?.data ?? []).map((m: any) => String(m.id));
}
