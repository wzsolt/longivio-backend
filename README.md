# Longivio AI proxy + admin

Cloudflare Worker (TypeScript) + D1 + statikus admin felület. Az app ezen át éri el az AI-szolgáltatókat; a szolgáltatói
kulcs sosem kerül az appba. Terv: `docs/adr/0006-cloud-ai-fallback-proxy.md`, `docs/adr/0007-ai-backend.md`.

## Mi van kész (helyben tesztelve)
- Adapterek: OpenAI, Anthropic (Claude), Google Gemini, OpenAI-kompatibilis (OpenRouter és bármely egyedi, https alap-URL-lel).
- Feladat-alapú API: `POST /v1/ai/{task}` (`recipe_generate`, `menu_chat`, `import_cleanup`), `GET /v1/config`, `GET /v1/recipes/cached`.
- Feladatonként rendezett modell-lista (aktív + tartalék). Hibaosztályozás: kivezetett modell → tartós átváltás + riasztás;
  érvénytelen kulcs / elfogyott kredit → szolgáltató kikapcsolása + riasztás; átmeneti hiba → 5 perces megszakító; érvénytelen
  kimenet → egy újrapróbálás, majd tovább. Napi cron a modell-lista alapján előre jelez.
- Heti keret csomagonként és feladatonként (D1, atomikus lefoglalás, sikertelen kérésnél visszaadás), kredit-főkönyv, sebességkorlát,
  havi költségplafon, globális kapcsoló.
- Statisztika: minden szolgáltatói próbálkozás naplózva (idő, álnevesített felhasználó, csomag, feladat, szolgáltató/modell, tokenek,
  költség, válaszidő, hibaosztály). Tartalom (prompt, válasz) NEM kerül naplóba.
- Receptgyorsítótár: az AI-receptek + fehérlistás (felsorolásos) készítési paraméterek; felhasználó-, kérés- vagy eszközazonosító nélkül.
- Admin: reszponzív SPA (`public/admin/`): áttekintés grafikonokkal, szolgáltatók és titkosított kulcsok, modellek és útvonalak,
  limitek és termékek, kérések naplója, receptgyorsítótár, beállítások/promptok, riasztások és audit.

## Automatikus modell- és ár-katalógus (napi cron + „Szinkronizálás most")
| Szolgáltató | Modell-lista | Ár | Kivezetési dátum | Megbízhatóság |
| --- | --- | --- | --- | --- |
| Anthropic | modell-API (`/v1/models`) | nincs az API-ban → LiteLLM katalógus | modell-API: `lifecycle`, `retires_at` | kivezetés: első kézből; ár: közösségi |
| OpenRouter | modell-API (`/api/v1/models`) | modell-API (`pricing`, USD/token) | modell-API: `expiration_date` | első kézből |
| OpenAI | `/v1/models` (csak azonosítók) | LiteLLM közösségi katalógus | LiteLLM (`deprecation_date`, forrás: OpenAI deprecations oldal) | közösségi, késhet |
| Gemini | `models.list` | LiteLLM közösségi katalógus | LiteLLM (forrás: Google deprecations oldal) | közösségi, késhet |
Az „automatikus" árú modellek ára frissül; a kézzel megadott ár nem íródik felül. Küszöbök: 30/14/7/1 nappal a kivezetés előtt egy-egy
riasztás; lejárt dátum vagy `retired` állapot után a modell tartósan kimarad az útvonalból. Tartalék-ellenőrzés: minden feladatnak
legalább két használható, nem hamarosan kivezetett modellje legyen, különben kockázati figyelmeztetés.
**Kockázat:** a LiteLLM-fájl ~6 MB; a Free Worker cron 10 ms CPU-ja ehhez szűk lehet (a kinyerés célzott szövegkereséssel megy, nem
teljes JSON-feldolgozással, de nincs mérve éles környezetben). Ha nem fér bele: Workers Paid, vagy egy előszűrt kis katalógus-fájl.

## Még NINCS kész (3. fázis, külön lépés)
- **App-hitelesítés:** App Attest + StoreKit JWS ellenőrzés (`src/auth.ts`). Addig éles környezetben a `/v1/*` 501-et ad;
  csak a helyi `DEV_AUTH=1` mód működik.
- App Store Server Notifications V2 (`/apple/notify`), kredit-csomag bevonás (`/v1/credits/redeem`).
- E-mail riasztás: most adatbázis + opcionális `ALERT_WEBHOOK_URL`.
- Az App Attest / JWS CPU-idejének mérése az ingyenes Worker 10 ms-os korlátja ellen.

## Helyi futtatás
```bash
npm install
npm test            # egységtesztek (adapterek, hibaosztályozás, kvóta-hét, titkosítás, adatvédelmi fehérlista)
npm run smoke       # mock szolgáltató + wrangler dev --local: teljes folyamat (fallback, kvóta, kredit, cache, statisztika)
npm run dev         # helyi szerver; .dev.vars: MASTER_KEY, HMAC_KEY (base64, 32 bájt), ADMIN_DEV=1, DEV_AUTH=1
```

## Telepítés (tulajdonosi lépések, nincs megtéve)
1. `wrangler d1 create longivio-ai`, az azonosító a `wrangler.toml`-ba; `wrangler d1 migrations apply longivio-ai --remote`.
2. Titkok: `wrangler secret put MASTER_KEY` és `HMAC_KEY` (`openssl rand -base64 32`).
3. Cloudflare Access alkalmazás az `admin.<domain>/admin*` útvonalra (csak a tulajdonos e-mail-címe); az `ACCESS_TEAM_DOMAIN` és
   `ACCESS_AUD` változók beállítása. Az `ADMIN_DEV` és `DEV_AUTH` éles környezetben soha nem lehet bekapcsolva.
4. Az adminban: szolgáltatók kulcsai, modellek + árak felvétele, feladatok útvonalai, limitek.

## Üzemeltetés (2026-12-22 állapot)

- Éles: Cloudflare Worker `longivio-ai-proxy` + D1 `longivio-ai` (wzsolt fiók), cím: `admin.longivio.app` (Cloudflare Access mögött, egyszeri kódos belépés, csak a megadott e-mail). A workers.dev cím ki van kapcsolva.
- Az app API-nak (`/v1/*`) később külön cím kell (pl. `ai.longivio.app`), mert az `admin.longivio.app` teljes egészében Access mögött van.
- Telepítés: Actions → „Deploy backend" (kézi). Titkok a GitHub repóban: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. A Worker titkai (`MASTER_KEY`, `HMAC_KEY`, szolgáltatói kulcsok) a Cloudflare-ben/D1-ben vannak, nem a repóban.
- FIGYELEM: a `wrangler.toml` `[vars]` értékei felülírják az éleseket. Üres `ACCESS_AUD` esetén az admin minden kérést elutasít (szándékosan zárt).
- A modell-lista és az árak hetente frissülnek (`sync_interval_days`), a kivezetési figyelmeztetések naponta, a tárolt dátumokból.
- A migrációkat a workflow futtatja (`wrangler d1 migrations apply`); a 0001–0004-et korábban kézzel alkalmaztuk, a nyilvántartásuk be van jegyezve.
