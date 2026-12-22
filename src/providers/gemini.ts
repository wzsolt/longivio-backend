import type { CallRequest, CallResult, ProviderConfig } from '../types.ts';
import { ProviderError } from '../types.ts';
import { getJson, postJson, type FetchFn } from './http.ts';

/** Google Gemini generateContent (v1beta). */
export async function callGemini(cfg: ProviderConfig, req: CallRequest, fetchFn: FetchFn): Promise<CallResult> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxOutputTokens, responseMimeType: 'application/json' };
  if (req.temperature != null) generationConfig.temperature = req.temperature;
  if (req.schema) generationConfig.responseJsonSchema = req.schema;
  const body = {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: req.user }] }],
    generationConfig,
  };
  const base = cfg.baseUrl.replace(/\/$/, '');
  const model = req.model.startsWith('models/') ? req.model : `models/${req.model}`;
  const json = await postJson(fetchFn, `${base}/v1beta/${model}:generateContent`, { 'x-goog-api-key': cfg.apiKey }, body);
  const cand = json?.candidates?.[0];
  const text = (cand?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
  if (!text) throw new ProviderError('bad_output', 200, `empty response (finishReason=${cand?.finishReason ?? json?.promptFeedback?.blockReason ?? '?'})`);
  const u = json?.usageMetadata ?? {};
  return { text, inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
}

export async function listGeminiModels(cfg: ProviderConfig, fetchFn: FetchFn): Promise<string[]> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  const json = await getJson(fetchFn, `${base}/v1beta/models?pageSize=1000`, { 'x-goog-api-key': cfg.apiKey });
  return (json?.models ?? []).map((m: any) => String(m.name).replace(/^models\//, ''));
}
