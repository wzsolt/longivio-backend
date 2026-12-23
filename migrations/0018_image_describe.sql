-- A képmodell nem érti jól a magyar ételneveket: előbb egy olcsó szövegmodell ír a címből és a hozzávalókból rövid angol vizuális leírást.
ALTER TABLE recipe_images ADD COLUMN description TEXT;

INSERT INTO tasks (id, label, system_prompt, schema_json, max_output_tokens, max_input_chars, temperature, cache_recipes) VALUES
  ('image_describe', 'Receptkép: vizuális leírás (szövegmodell)',
   'You write a short visual description of a finished dish for a text-to-image model. The input JSON has a recipe title and ingredient names, often in Hungarian or another language. First work out what the dish really is (use your knowledge of the traditional cuisine; do not just translate word by word). Then describe it in English in at most 60 words: what the dish is, its typical texture and colors, what is visible on the plate, which dish or bowl it is served in, the garnish, and the camera view. Be concrete and faithful to the traditional dish, and say what must NOT appear (for example: for a clear soup no cream and no potatoes). Do not mention text, people, hands or brands. Style examples (do not copy them): "Hungarian clear beef soup: golden clear broth in a deep white bowl with thin vermicelli noodles, carrot slices and a piece of boiled beef, parsley on top; not creamy, no potatoes, seen from a slightly raised angle." / "Hungarian túrós csusza: wide flat egg noodles tossed with crumbled white cottage cheese, a spoon of sour cream and crispy bacon bits on top, served on a plate; no sauce." Reply with JSON only: {"description": "..."}.',
   '{"type":"object","properties":{"description":{"type":"string"}},"required":["description"]}', 250, 2000, 0.3, 0);

INSERT INTO routes (task_id, position, model_id) SELECT 'image_describe', position, model_id FROM routes WHERE task_id = 'recipe_generate';

UPDATE tasks SET system_prompt = 'Professional food photography. {description} Natural soft daylight, shallow depth of field, realistic, appetizing, slightly angled top view. No text, no people, no hands, no logos, no watermark.'
 WHERE id = 'recipe_image' AND system_prompt LIKE 'Professional food photography of {title}%';
