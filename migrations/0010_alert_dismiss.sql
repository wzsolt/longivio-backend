-- Riasztás eltüntetése (kuka): nem törlődik, csak elrejtjük, hogy az ismétlődő napi ellenőrzés ugyanazt ne hozza vissza azonnal.
ALTER TABLE alerts ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0;
