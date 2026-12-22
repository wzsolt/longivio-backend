-- Modell-összehasonlítás: a futások és eredményeik tartósak (oldalelhagyás után is megnyithatók, a megszakadt futás folytatható).
CREATE TABLE compare_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  cap_usd REAL NOT NULL,
  model_id INTEGER NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  case_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | done | error
  ok INTEGER,
  latency_ms INTEGER,
  in_tokens INTEGER,
  out_tokens INTEGER,
  cost_micro INTEGER NOT NULL DEFAULT 0,
  recipes INTEGER,
  checks_json TEXT,
  text TEXT,
  error TEXT
);
CREATE INDEX idx_compare_run ON compare_runs(run_id, id);
