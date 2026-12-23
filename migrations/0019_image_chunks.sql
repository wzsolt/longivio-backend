-- A nagy (több MB-os) képek a D1 sorméret-korlát miatt darabokban tárolódnak: a főrekord data_b64 mezője ilyenkor üres.
CREATE TABLE recipe_image_chunks (
  fingerprint TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  PRIMARY KEY (fingerprint, seq)
);
