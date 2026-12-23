-- AI-képek a mentett receptekhez (alapból KIKAPCSOLVA). A közös gyorsítótárbeli receptek képe egyszer készül és itt marad;
-- a felhasználó saját/importált receptjének képe SOHA nem kerül ide (csak a válaszban megy vissza).
CREATE TABLE recipe_images (
  fingerprint TEXT PRIMARY KEY,         -- közös kép: a recipes.fingerprint; próbakép: 'sample-<uuid>'
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'shared',  -- shared | sample
  title TEXT NOT NULL,                  -- csak a gyorsítótárbeli recept címe, vagy a próbakép megadott címe
  model TEXT NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  cost_usd_micro INTEGER NOT NULL DEFAULT 0,
  data_b64 TEXT NOT NULL
);
CREATE INDEX recipe_images_kind ON recipe_images(kind, created_at);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('recipe_image_enabled', '0'),
  ('image_model', '@cf/black-forest-labs/flux-2-klein-4b'),
  ('image_width', '768'),
  ('image_height', '512'),
  ('image_daily_max', '150'),
  ('image_daily_usd', '0.05'),
  ('image_store_max', '300');

-- A kép-feladat: a rendszer-prompt itt a képkészítő sablon ({title}, {ingredients}); modell-útvonal nincs hozzá (a kép-modell a beállításokban van).
INSERT INTO tasks (id, label, system_prompt, schema_json, max_output_tokens, max_input_chars, temperature, cache_recipes) VALUES
  ('recipe_image', 'Receptkép (AI-kép)',
   'Professional food photography of {title}, made with {ingredients}. The finished dish plated on a table, natural soft daylight, shallow depth of field, appetizing, realistic, slightly angled top view. No text, no people, no hands, no logos, no watermark.',
   NULL, 0, 2000, NULL, 0);

INSERT INTO limits (plan_id, task_id, per_week)
  SELECT id, 'recipe_image',
    CASE id WHEN 'pro_monthly' THEN 15 WHEN 'pro_yearly' THEN 15 WHEN 'trial' THEN 3 WHEN 'tester' THEN 5 ELSE 0 END
  FROM plans;
