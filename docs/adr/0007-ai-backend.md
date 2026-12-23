# ADR 0007 – AI backend: többszolgáltatós proxy, admin, statisztika, receptgyorsítótár

Állapot: **elfogadott irány, megvalósítás folyamatban** (2026-12-21, Zsolt kérésére). A 0006-os ADR kiterjesztése.

## Döntések
- Egy Cloudflare Worker (ez a repó) szolgálja ki az appot és az admint; D1 az állapot. Nincs külön szerver.
- Szolgáltatók: OpenAI, Anthropic, Gemini, és OpenAI-kompatibilis (OpenRouter, egyedi). A szolgáltató és a modell a szerveren
  váltható; az app csak feladatot hív (`recipe_generate`, `menu_chat`, `import_cleanup`).
- Modell-kivezetés: feladatonként aktív + tartalék sorrend, automatikus átváltás hibaosztályozás alapján, riasztás.
- Statisztika kérésenként (idő, álnév, csomag, token, költség, válaszidő); tartalom nincs naplózva.
- „Melyik felhasználó": fiók nélküli működésben csak álnevesített azonosító (HMAC), csomagonkénti és top-lista nézetben.
- Az AI által készített receptek gyorsítótára: csak felsorolásos, fehérlistázott készítési paraméterekkel (étkezés típus, címkék,
  kerülendő allergéncsoportok, diéta, adag, idő, konyha); szabad szöveg és minden felhasználó-, kérés- vagy eszköz-azonosító kizárva,
  így másoknak is felkínálható. Az allergén-csoportot a modell állítja: az app a saját determinisztikus ellenőrzését mindig lefuttatja.
- Limitek csomagonként és feladatonként az adminban; bővítő kredit külön főkönyvben (lejárat nélkül).
- A kulcsok AES-GCM-mel titkosítva a D1-ben, a főkulcs Worker-titok; az admin API a kulcsot sosem adja vissza.

- Modellnevek és árak automatikus betöltése (napi cron): első kézből az Anthropic (kivezetés) és az OpenRouter (ár, kivezetés) API-ja;
  OpenAI és Gemini ára/kivezetése a LiteLLM közösségi katalógusból. Küszöbös előzetes riasztás, lejárat után automatikus kihagyás,
  tartalék-ellenőrzés (feladatonként legalább két használható modell).

## Nyitott
App Attest + StoreKit JWS (3. fázis), e-mail riasztás, a Free Worker CPU-korlátjának mérése.


## Heti keret az appban (2026-12-23, Zsolt kérése)

Az app mutatja a heti keretet és a felhasznált mennyiséget. A szerver mindig az admin élő beállításából olvassa a keretet (`limits` tábla, nincs gyorsítótár), ezért egy emelés az app következő lekérdezésekor megjelenik.

- `GET /v1/config`: feladatonként `weekly_limit`, `weekly_used`, `weekly_left`, `credits`; plusz `plan` és `resets_at` (a következő hét kezdete, ms).
- Sikeres AI-válasz `remaining`: `weekly_limit`, `weekly_used`, `weekly_left`, `credits`, `resets_at`.
- 402 `quota_exceeded`: ugyanezek a mezők.
- Az appnak a keretet nem szabad tárolnia vagy beégetnie: mindig a `/v1/config` válaszát mutassa (appnyitáskor és minden AI-hívás után).
