import type { CallRequest, CallResult, ProviderConfig } from '../types.ts';
import { ProviderError } from '../types.ts';
import { getJson, postJson, type FetchFn } from './http.ts';

/** A szigorú (strict) séma-mód csak akkor használható, ha minden objektum minden mezője kötelező és nincs további mező; különben a hívás 400-zal elbukik. */
export function strictCompatible(s: any): boolean {
  if (!s || typeof s !== 'object') return true;
  if (s.type === 'object' || s.properties) {
    const keys = Object.keys(s.properties ?? {});
    const req: string[] = Array.isArray(s.required) ? s.required : [];
    if (s.additionalProperties !== false || keys.some((k) => !req.includes(k))) return false;
    if (keys.some((k) => !strictCompatible(s.properties[k]))) return false;
  }
  if (s.items && !strictCompatible(s.items)) return false;
  return true;
}

/** OpenAI Chat Completions; az OpenAI-kompatibilis szolgáltatók (pl. OpenRouter) is ezt használják. */
export async function callOpenAI(cfg: ProviderConfig, req: CallRequest, fetchFn: FetchFn): Promise<CallResult> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
    max_completion_tokens: req.maxOutputTokens,
  };
  if (req.temperature != null) body.temperature = req.temperature;
  if (req.schema) {
    body.response_format = { type: 'json_schema', json_schema: { name: 'result', strict: strictCompatible(req.schema), schema: req.schema } };
  } else {
    body.response_format = { type: 'json_object' };
  }
  const base = cfg.baseUrl.replace(/\/$/, '');
  const json = await postJson(fetchFn, `${base}/chat/completions`, {
    authorization: `Bearer ${cfg.apiKey}`, ...(cfg.extraHeaders ?? {}),
  }, body);
  const choice = json?.choices?.[0];
  const text = choice?.message?.content;
  if (typeof text !== 'string' || !text) {
    throw new ProviderError('bad_output', 200, `empty completion (finish_reason=${choice?.finish_reason ?? '?'})`);
  }
  return { text, inputTokens: json?.usage?.prompt_tokens ?? 0, outputTokens: json?.usage?.completion_tokens ?? 0 };
}

export async function listOpenAIModels(cfg: ProviderConfig, fetchFn: FetchFn): Promise<string[]> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  const json = await getJson(fetchFn, `${base}/models`, { authorization: `Bearer ${cfg.apiKey}`, ...(cfg.extraHeaders ?? {}) });
  return (json?.data ?? []).map((m: any) => String(m.id));
}
