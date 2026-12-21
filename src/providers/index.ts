import type { CallRequest, CallResult, ProviderConfig } from '../types.ts';
import type { FetchFn } from './http.ts';
import { callOpenAI, listOpenAIModels } from './openai.ts';
import { callAnthropic, listAnthropicModels } from './anthropic.ts';
import { callGemini, listGeminiModels } from './gemini.ts';

export type { FetchFn } from './http.ts';

export function callProvider(cfg: ProviderConfig, req: CallRequest, fetchFn: FetchFn = fetch): Promise<CallResult> {
  switch (cfg.kind) {
    case 'anthropic': return callAnthropic(cfg, req, fetchFn);
    case 'gemini': return callGemini(cfg, req, fetchFn);
    case 'openai':
    case 'compat': return callOpenAI(cfg, req, fetchFn);
  }
}

export function listModels(cfg: ProviderConfig, fetchFn: FetchFn = fetch): Promise<string[]> {
  switch (cfg.kind) {
    case 'anthropic': return listAnthropicModels(cfg, fetchFn);
    case 'gemini': return listGeminiModels(cfg, fetchFn);
    case 'openai':
    case 'compat': return listOpenAIModels(cfg, fetchFn);
  }
}

/** OpenRouter kéri (nem kötelezően) az alkalmazás azonosítását. */
export function extraHeadersFor(providerId: string): Record<string, string> {
  return providerId === 'openrouter' ? { 'x-title': 'Longivio' } : {};
}
