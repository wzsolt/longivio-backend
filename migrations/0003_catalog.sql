-- Modell-katalógus: automatikus modellnév-/ár-betöltés és kivezetés-figyelés.
ALTER TABLE models ADD COLUMN price_mode TEXT NOT NULL DEFAULT 'manual';   -- auto | manual
ALTER TABLE models ADD COLUMN price_source TEXT;                            -- openrouter | litellm | manual
ALTER TABLE models ADD COLUMN price_updated_at INTEGER;
ALTER TABLE models ADD COLUMN lifecycle TEXT;                               -- active | deprecated | retired
ALTER TABLE models ADD COLUMN retires_at INTEGER;                           -- ms, UTC
ALTER TABLE models ADD COLUMN retire_source TEXT;                           -- anthropic_api | openrouter | litellm
ALTER TABLE models ADD COLUMN last_warned_days INTEGER;

CREATE TABLE catalog (                  -- a szolgáltatók ismert modelljei (választólistához)
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  display_name TEXT,
  price_in REAL,
  price_out REAL,
  retires_at INTEGER,
  lifecycle TEXT,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, model)
);

INSERT INTO settings (key, value) VALUES
  ('retire_warn_days', '30,14,7,1'),
  ('litellm_url', 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'),
  ('last_sync_at', '0'),
  ('last_sync_result', '');
