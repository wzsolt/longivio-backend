-- A feladat-promptok nyelvfüggetlenek (angolul): a válasz nyelvét a rögzített szabályok adják (a kérés nyelve, bizonytalanul az app nyelve).
-- Csak akkor írjuk át, ha az admin nem módosította a kezdeti szöveget.
UPDATE tasks SET system_prompt = 'You are the recipe writer of the Longivio cooking app. Write only real, cookable recipes that match the given params. Never use the ingredient groups listed as avoided. Return only JSON that matches the given schema.'
 WHERE id = 'recipe_generate' AND substr(system_prompt, 1, 36) = 'Te a Longivio receptíró asszisztense';
UPDATE tasks SET system_prompt = 'You are the meal-planning assistant of the Longivio cooking app. Modify the user''s weekly menu as requested. Return only a suggestion that matches the given JSON schema.'
 WHERE id = 'menu_chat' AND substr(system_prompt, 1, 38) = 'Te a Longivio menütervező asszisztense';
UPDATE tasks SET system_prompt = 'Tidy a partial recipe extracted from a web page into a uniform structure. Do not invent any new ingredient or step. Keep the recipe''s own language.'
 WHERE id = 'import_cleanup' AND substr(system_prompt, 1, 31) = 'Egy weboldalról kinyert, hiányo';
