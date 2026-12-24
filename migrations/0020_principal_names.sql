-- Az admin által adott név a felhasználói azonosítóhoz (pl. tesztelő neve). Csak az adminban jelenik meg, az app nem kapja meg.
CREATE TABLE principal_names (
  principal_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
