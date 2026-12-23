-- A napi költségkorlát igazodik a Cloudflare napi ingyenes keretéhez (10 000 neuron ≈ 0,11 USD): 150 kép × ~0,0006 USD.
UPDATE settings SET value = '0.1' WHERE key = 'image_daily_usd' AND value = '0.05';
INSERT OR IGNORE INTO settings (key, value) VALUES ('image_rate_per_min', '20');
