-- A hosszabb válaszokat író modellek (pl. Mistral) 3000 tokennél csonkultak, a csonka JSON pedig használhatatlan.
UPDATE tasks SET max_output_tokens = 4500 WHERE id = 'recipe_generate' AND max_output_tokens <= 3000;
