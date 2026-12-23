export interface Env {
  DB: D1Database;
  AI?: { run(model: string, input: unknown, options?: unknown): Promise<unknown> };   // Workers AI (képkészítés)
  IMAGE_MOCK?: string;         // csak helyi fejlesztés: "1" = a képmodell helyett fix próbakép
  MASTER_KEY: string;          // base64, 32 bájt: a szolgáltatói kulcsok titkosítása
  HMAC_KEY: string;            // base64: a felhasználói azonosítók álnevesítése
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALERT_WEBHOOK_URL?: string;
  ADMIN_DEV?: string;          // "1": csak helyi fejlesztésben, kikapcsolja az Access-ellenőrzést
  DEV_AUTH?: string;
  TEST_ROOTS?: string;         // csak helyi fejlesztés (ADMIN_DEV=1): JSON {attest, g3} base64 tesztgyökerek
  APP_ID?: string;             // App Attest: <TeamID>.<bundle id>
  BUNDLE_ID?: string;          // StoreKit: bundle id           // "1": csak helyi fejlesztésben, az app-hitelesítés helyett fejlesztői token
}

export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'compat';

export interface ProviderRow {
  id: string; kind: ProviderKind; name: string; base_url: string; enabled: number;
  key_enc: string | null; key_last4: string | null; status: string; status_detail: string | null;
}

export interface ModelRow {
  id: number; provider_id: string; model: string; label: string | null;
  price_in: number; price_out: number; status: string; status_detail: string | null;
}

export interface TaskRow {
  id: string; label: string; system_prompt: string; schema_json: string | null;
  max_output_tokens: number; max_input_chars: number; temperature: number | null; cache_recipes: number;
}

export interface CallRequest {
  model: string;
  system: string;
  user: string;
  schema?: object | null;
  maxOutputTokens: number;
  temperature?: number | null;
}

export interface CallResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderConfig {
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
}

export type ErrorClass =
  | 'model_gone'   // a modell megszűnt / kivezetett
  | 'auth'         // érvénytelen kulcs
  | 'billing'      // elfogyott a kredit / kvóta
  | 'transient'    // átmeneti (429, 5xx, időtúllépés)
  | 'rejected'     // a szolgáltató elutasította a kérést (pl. séma nem támogatott)
  | 'bad_output'   // a válasz nem érvényes JSON / séma
  | 'off_topic';   // a válasz témán kívüli (témakorlát)

export class ProviderError extends Error {
  constructor(public cls: ErrorClass, public httpStatus: number, message: string) {
    super(message);
  }
}
