-- App-hitelesítés: App Attest eszközkulcsok, egyszeri kihívások, ellenőrzött tranzakciók gyorsítótára, tesztelő csomag.
CREATE TABLE devices (
  key_id TEXT PRIMARY KEY,             -- App Attest kulcsazonosító (base64)
  public_key TEXT NOT NULL,            -- X9.62 pont (base64)
  counter INTEGER NOT NULL DEFAULT 0,
  development INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  ip_hash TEXT
);
CREATE INDEX challenges_ip ON challenges(ip_hash, ts);

CREATE TABLE tx_cache (                -- sikeresen ellenőrzött aláírt tranzakciók (a JWS hash-e alapján)
  jws_hash TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_at INTEGER NOT NULL
);

INSERT INTO plans (id, label, ai_enabled) VALUES ('tester', 'Tesztelő (TestFlight, vásárlás nélkül)', 1);
INSERT INTO limits (plan_id, task_id, per_week) VALUES ('tester','recipe_generate',3),('tester','menu_chat',5),('tester','import_cleanup',5);

INSERT INTO settings (key, value) VALUES
  ('open_pro_for_attested', '1'),     -- 1: a hitelesített eszköz vásárlás nélkül is „tesztelő" csomagot kap (TestFlight idejére)
  ('allow_sandbox_receipts', '1'),    -- 1: Sandbox környezetű tranzakciókat is elfogad (TestFlight-vásárlás)
  ('allow_dev_attest', '1');          -- 1: a fejlesztői App Attest környezetet is elfogadja
