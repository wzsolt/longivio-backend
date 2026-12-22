-- Kezdő adatok. A modellnevek és árak SZÁNDÉKOSAN üresek: az adminban kell felvenni a benchmark után.
INSERT INTO providers (id, kind, name, base_url, enabled) VALUES
  ('openai','openai','OpenAI','https://api.openai.com/v1',0),
  ('anthropic','anthropic','Anthropic (Claude)','https://api.anthropic.com',0),
  ('gemini','gemini','Google Gemini','https://generativelanguage.googleapis.com',0),
  ('openrouter','compat','OpenRouter','https://openrouter.ai/api/v1',0);

INSERT INTO plans (id, label, ai_enabled) VALUES
  ('free','Ingyenes',0),
  ('trial','Próbaidő',1),
  ('pro_monthly','Pro havi',1),
  ('pro_yearly','Pro éves',1);

INSERT INTO tasks (id, label, system_prompt, schema_json, max_output_tokens, cache_recipes) VALUES
  ('recipe_generate','Receptgenerálás',
   'Te a Longivio receptíró asszisztense vagy. A kért nyelven írj. Csak a megadott paramétereknek megfelelő, valós, elkészíthető recepteket adj. Ne állíts semmit egészségügyi hatásról. A kerülendő alapanyag-csoportokat soha ne használd. Kizárólag a megadott JSON-sémának megfelelő JSON-t add vissza.',
   '{"type":"object","additionalProperties":false,"required":["recipes"],"properties":{"recipes":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["title","servings","ingredients","steps","meal_types","tags","contains_allergen_groups"],"properties":{"title":{"type":"string"},"servings":{"type":"integer"},"time_minutes":{"type":"integer"},"ingredients":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["name","amount","unit"],"properties":{"name":{"type":"string"},"amount":{"type":"number"},"unit":{"type":"string"}}}},"steps":{"type":"array","items":{"type":"string"}},"meal_types":{"type":"array","items":{"type":"string"}},"tags":{"type":"array","items":{"type":"string"}},"contains_allergen_groups":{"type":"array","items":{"type":"string"}}}}}}}',
   3000, 1),
  ('menu_chat','Menü-chat',
   'Te a Longivio menütervező asszisztense vagy. A felhasználó heti menüjét kell módosítanod a kérése szerint. Csak a megadott JSON-sémának megfelelő javaslatot add vissza. Egészségügyi állítást ne tegyél.',
   NULL, 2000, 0),
  ('import_cleanup','Importált recept rendezése',
   'Egy weboldalról kinyert, hiányos receptet rendezz egységes szerkezetbe. Ne találj ki új alapanyagot vagy lépést.',
   NULL, 1500, 0);

INSERT INTO limits (plan_id, task_id, per_week) VALUES
  ('free','recipe_generate',0),('free','menu_chat',0),('free','import_cleanup',0),
  ('trial','recipe_generate',3),('trial','menu_chat',5),('trial','import_cleanup',5),
  ('pro_monthly','recipe_generate',5),('pro_monthly','menu_chat',10),('pro_monthly','import_cleanup',10),
  ('pro_yearly','recipe_generate',5),('pro_yearly','menu_chat',10),('pro_yearly','import_cleanup',10);

INSERT INTO settings (key, value) VALUES
  ('ai_enabled','1'),
  ('usd_huf','360'),
  ('rate_per_min','6'),
  ('monthly_budget_usd','0'),
  ('retention_days','395');
