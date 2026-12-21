-- Longivio AI proxy: alapséma (D1 / SQLite)

CREATE TABLE providers (
  id TEXT PRIMARY KEY,                 -- openai | anthropic | gemini | openrouter | egyedi
  kind TEXT NOT NULL CHECK (kind IN ('openai','anthropic','gemini','compat')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  key_enc TEXT,                        -- AES-GCM titkosított API-kulcs (v1:iv:ct)
  key_last4 TEXT,
  status TEXT NOT NULL DEFAULT 'ok',   -- ok | auth_error | billing
  status_detail TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL REFERENCES providers(id),
  model TEXT NOT NULL,                 -- a szolgáltató modellazonosítója
  label TEXT,
  price_in REAL NOT NULL DEFAULT 0,    -- USD / 1M bemeneti token
  price_out REAL NOT NULL DEFAULT 0,   -- USD / 1M kimeneti token
  status TEXT NOT NULL DEFAULT 'ok',   -- ok | gone | disabled
  status_detail TEXT,
  last_checked_at INTEGER,
  UNIQUE (provider_id, model)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  schema_json TEXT,                    -- elvárt kimeneti JSON-séma
  max_output_tokens INTEGER NOT NULL DEFAULT 2000,
  max_input_chars INTEGER NOT NULL DEFAULT 6000,
  temperature REAL,
  cache_recipes INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE routes (                  -- feladatonként rendezett modell-lista (aktív + tartalék)
  task_id TEXT NOT NULL REFERENCES tasks(id),
  position INTEGER NOT NULL,
  model_id INTEGER NOT NULL REFERENCES models(id),
  PRIMARY KEY (task_id, position)
);

CREATE TABLE plans (
  id TEXT PRIMARY KEY,                 -- free | trial | pro_monthly | pro_yearly
  label TEXT NOT NULL,
  ai_enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE limits (                  -- heti keret csomagonként és feladatonként
  plan_id TEXT NOT NULL REFERENCES plans(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  per_week INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (plan_id, task_id)
);

CREATE TABLE products (                -- App Store termék -> csomag vagy kredit
  product_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('subscription','credit_pack')),
  plan_id TEXT REFERENCES plans(id),
  credits INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE principals (              -- álnevesített felhasználó (HMAC az előfizetés azonosítójából)
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL DEFAULT 'free',
  credits INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,                -- purchase | refund | admin | use | refund_use
  ref TEXT UNIQUE,                     -- pl. tranzakcióazonosító (idempotencia)
  created_at INTEGER NOT NULL
);

CREATE TABLE usage_week (
  principal_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  week_key TEXT NOT NULL,              -- 2026-W52 (hétfő 00:00 UTC-től)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (principal_id, task_id, week_key)
);

CREATE TABLE usage_log (               -- egy sor = egy szolgáltatói próbálkozás; tartalmat nem tárolunk
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  final INTEGER NOT NULL DEFAULT 0,    -- 1: a kérés végeredménye
  principal_id TEXT,
  plan_id TEXT,
  task_id TEXT,
  provider_id TEXT,
  model TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  error_class TEXT,
  in_tokens INTEGER NOT NULL DEFAULT 0,
  out_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd_micro INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX usage_log_ts ON usage_log(ts);
CREATE INDEX usage_log_principal_ts ON usage_log(principal_id, ts);

-- Az AI által készített receptek gyorsítótára. SZÁNDÉKOSAN nincs benne felhasználó-, kérés- vagy
-- eszközazonosító: a recept és a (szabványos, felsorolásos) készítési paraméterei másoknak is felkínálhatók.
CREATE TABLE recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,    -- cím + alapanyagok normalizált hash-e (duplikátum-szűrés)
  language TEXT NOT NULL,
  title TEXT NOT NULL,
  recipe_json TEXT NOT NULL,
  meal_types TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  diet TEXT NOT NULL DEFAULT '[]',
  allergen_groups TEXT NOT NULL DEFAULT '[]',  -- a recept által tartalmazott csoportok (a modell állítja, az app újraellenőrzi)
  params_json TEXT NOT NULL DEFAULT '{}',      -- csak a fehérlistás, nem személyes készítési paraméterek
  provider_id TEXT,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'new',          -- new | approved | hidden
  uses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX recipes_lang_status ON recipes(language, status);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT
);
