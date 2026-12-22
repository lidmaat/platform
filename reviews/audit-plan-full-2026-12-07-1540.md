# Full Spectrum Audit: Lidmaat — repo-gezondheid

**Datum**: 2026-12-07
**Modus**: Repo Health
**Bron**: `main` @ `315f0b8` (na merge van PR #111 `audit/mistral-audit-fix`)
**Lenzen gedraaid**: 10/10
**Lenzen overgeslagen**: geen. De Backend-lens is in de skill voor Rust/Tauri geschreven en hier toegepast op
Hono, Drizzle, pg-boss en de Postgres-transacties.

**Hoe gelezen**: in de diepte de kritieke paden (betalingen, terugbetalingen, manden/holds, scannen,
realtime, middleware, throttles, queue, startup, opslag, env, compose/Dockerfile/CI). Steekproeven op UI en
toegankelijkheid (seat-map, seat-picker, checkout, scanner, editor, unsaved-guard). Over heel `src/` gegrept op
patronen: `sql.raw`, `dangerouslySetInnerHTML`, `as any`, `eslint-disable`, hardgecodeerde kleuren, losse
`onClick`, `aria-live`, foutcodes zonder vertaling, diepe imports en indexen. Daarnaast nagekeken welke open
punten uit het logboek van 2026-12-06 (docs/08) op `main` nog kloppen.

---

## Master Verdict: APPROVE WITH CHANGES

De codebase is uitzonderlijk verzorgd. Transacties en lock-volgorde zijn consequent. Webhooks zijn idempotent
en de betaalstatus wordt altijd opnieuw bij de provider gevraagd. Throttles zijn begrensd, de shutdown is netjes,
de productie-compose is gehard en de CI is volledig. Er staat geen `dangerouslySetInnerHTML` in de app, maar één `as any`
of `ts-ignore` en geen losse `console.log`. Toch zijn twee punten uit de vorige ronde op `main` nog altijd fout, en beide raken geld
of vertrouwen:

- **Terugbetalen via Stripe kan dubbel uitbetalen of geld laten verdwijnen zonder registratie.**
- **De README raadt na een lek een sleutelrotatie aan die vervalste tickets blijft aanvaarden.**

Pas na die twee fixes, en na de nog open sandbox-test, is de repo klaar voor echte verkoop.

## Verdict per lens

| # | Lens | Verdict | Kritiek | Aanbevelingen |
|---|------|---------|---------|---------------|
| 1 | Design Engineer | APPROVE | 0 | 2 |
| 2 | UX Engineer | APPROVE WITH CHANGES | 0 | 4 |
| 3 | Frontend Engineer | APPROVE | 0 | 2 |
| 4 | Backend Engineer | NEEDS REWORK (lokaal: refunds) | 2 | 4 |
| 5 | Structural Engineer | APPROVE | 0 | 2 |
| 6 | Repo Maintainer | APPROVE WITH CHANGES | 0 | 3 |
| 7 | Production Readiness | APPROVE WITH CHANGES | 2 | 5 |
| 8 | DX Engineer | APPROVE WITH CHANGES | 0 | 3 |
| 9 | Performance Engineer | APPROVE | 0 | 3 |
| 10 | Accessibility Engineer | APPROVE | 0 | 2 |

## Alle kritieke punten (moeten opgelost)

| # | Punt | Lens(en) | Bestand(en) | Impact | Fix |
|---|------|----------|-------------|--------|-----|
| C1 | `refundViaProvider` controleert het maximum **buiten** een transactie en zonder lock. Het stuurt geen idempotency-key naar de provider, er is geen unieke index op `refund.provider_refund_id`, en het schrijft de refund pas weg **nadat** Stripe hem aanvaardde. | Backend, Production Readiness | `src/modules/orders/refunds.ts:151-189`, `src/db/schema/payment.ts:74` | Twee klikken of twee medewerkers tegelijk betalen twee keer terug: beide lezen hetzelfde `refundableCents`. Een timeout of crash tussen het antwoord van Stripe en de `INSERT` laat geld terug naar de koper gaan zonder registratie. Volgens Lidmaat is het dan nog terug te betalen, dus volgt een derde uitbetaling. | Zelfde patroon als `startPayment`: (1) in een transactie met `lockRow(order)` het maximum controleren en een `refund` met status `pending` (`mode: "api"`) invoegen; (2) buiten de transactie de provider aanroepen met `idempotencyKey = refund.id`; (3) het resultaat wegschrijven (`succeeded`, of `failed` met reden) en `providerRefundId` uniek maken; (4) een reconcile-job voor refunds die `pending` blijven hangen. `refundState` telt `pending` al mee (`ne(status, "failed")`), dus een tweede klik ziet het bedrag meteen als gereserveerd. "Enkel registreren" blijft in de dialoog. De Stripe-sleutel heeft schrijfrecht op Refunds nodig: hulptekst aanpassen. |
| C2 | De README zegt om na een lek de oude sleutel in `BETTER_AUTH_SECRET_PREVIOUS` te zetten. Die lijst blijft gelden voor **QR-handtekeningen** (`ticket-code.ts:50` aanvaardt elke sleutel in `accepted`) en voor verzegelde waarden. | Backend, Production Readiness, DX | `README.md:57-61`, `src/modules/orders/ticket-code.ts:9,50`, `src/server/seal.ts` | Wie de gelekte sleutel heeft én de ticketcodes (uit een database-kopie of back-up), maakt na de "rotatie" nog altijd QR-codes die echt scannen. Met de sleutel alleen niet: de scanner zoekt de code ook in de database op. *(Bijgesteld na de fix van 2026-12-07; oorspronkelijk te zwaar ingeschat.)* Juist bij een lek beschermt deze rotatie dus niet. | Twee procedures in de README. **Gewone rotatie**: oude sleutel in `_PREVIOUS` tot het laatste evenement voorbij is. **Na een lek**: de oude sleutel *niet* in `_PREVIOUS`. Gedrukte tickets opnieuw versturen (de "allemaal opnieuw versturen"-flow bestaat al) en betaalsleutels opnieuw invoeren, want verzegelde waarden onder de oude sleutel zijn dan onleesbaar. Overweeg een aparte `TICKET_SIGNING_SECRET`, zodat een sessie- of cookielek niet ook de tickets raakt. |

## Cross-cutting concerns

| Concern | Gemeld door | Oorzaak | Gezamenlijke fix |
|---------|-------------|---------|------------------|
| Open punten van de vorige auditronde staan in het logboek als "nog fout", maar zijn ongemerkt mee op `main` gekomen (PR #111) | Repo, Prod, Backend, UX, DX | De branch is gemerged met een bekende lijst open punten; die lijst staat alleen in proza in docs/08 | Maak van elk open punt een GitHub-issue (C1, C2, R1, R2, R6, R7, R13) en verwijs vanuit docs/08 naar de issues in plaats van naar de branch |
| Het geldpad heeft geen browsertest van begin tot eind | Prod, UX, A11y | De e2e-tests dekken M1, M5, dashboard en setup. Kopen (evenementpagina → plaatsen → checkout → testbetaling → bestelpagina/PDF) wordt alleen per API-route getest | Eén e2e-spec voor de koper met de testprovider, met axe op elke stap |
| Eén geheim voor sessies, seals en tickets | Backend, Prod | `BETTER_AUTH_SECRET` is de bron van alles (HKDF) | Zie C2; een aparte signing secret beperkt de schade bij een lek |
| Achtergrondwerk kan stil vastlopen | Prod, Perf | De worker-container heeft geen healthcheck. `/health/worker` bestaat, maar niets herstart op basis ervan | Healthcheck in de worker-container (zie R3) |
| Verouderde verwijzingen naar `/admin` | Repo, DX, Structural | Fase R hernoemde de paden; commentaar en docs volgden niet | Eén keer zoeken en vervangen (R7) |

## Alle aanbevelingen

| # | Aanbeveling | Lens | Bestand(en) | Fix |
|---|-------------|------|-------------|-----|
| R1 | De advisory lock van het web-singleton zit op een pool-verbinding. `release()` geeft die terug zonder `pg_advisory_unlock`, en een verbroken verbinding laat de lock ongemerkt los. De test bewijst niets: een tweede `takeWebSingletonLock()` krijgt vaak dezelfde pool-verbinding terug, en advisory locks zijn per sessie herneembaar. | Backend, Prod | `src/server/web-singleton.ts`, `src/server/startup.ts:49,73-75`, `web-singleton.int.test.ts` | Een eigen `new Client()` (zoals in `realtime/hub.ts`) met `on("error"/"end")` die het proces laat stoppen of de lock opnieuw neemt; bij shutdown `select pg_advisory_unlock(...)` en daarna `client.end()`; de test met een tweede pool/client en controle via `pg_locks` |
| R2 | Seating-editor: na een bewaarconflict doen links in de app **niets**. `save()` geeft `false`, de guard navigeert niet en er komt geen bevestigingsvraag. | UX, Frontend | `src/components/seating/seating-editor.tsx:195` | `useUnsavedGuard(dirty, saveState === "conflict" ? undefined : save)`: bij een conflict valt het terug op `window.confirm` |
| R3 | De worker-container heeft geen healthcheck. Een vastgelopen worker (geen crash) stopt mails, het vervallen van manden en de reconcile, en niemand merkt het. | Prod | `compose.prod.yaml` (service `worker`) | Een healthcheck die `lastCompleted(CART_EXPIRY_QUEUE)` controleert (bv. `node dist/worker-health.mjs`), of een heartbeat-bestand; anders in de README zeggen dat `/api/v1/health/worker` gemonitord moet worden |
| R4 | Er is geen e2e-test van de koperflow, en axe draait maar op drie pagina's (`/`, `/dashboard`, login). | Prod, UX, A11y | `e2e/a11y.spec.ts`, `e2e/` | Een `e2e/buyer.spec.ts`: evenement → zaal → mand → checkout → testbetaling → bestelpagina → PDF; axe op evenement, checkout, bestelling en scanner |
| R5 | `scannedAt` komt van het toestel en wordt onbegrensd weggeschreven als `ticket.first_checked_in_at` | Backend | `src/api/routes/scan.ts:120`, `src/modules/orders/scan.ts:233` | Begrens tot bv. ±1 dag rond de servertijd, of schrijf de servertijd als `first_checked_in_at` en bewaar de toesteltijd enkel in `check_in` |
| R6 | De loadtest-README spreekt `env.ts` tegen: `TEST_PAYMENTS=on` met het productie-image wordt geweigerd. Het k6-script stuurt geen `x-forwarded-for`, dus de limieten per IP slaan aan. `run.ts` en `setup.ts` worden niet meer genoemd. | DX, Prod | `scripts/load/README.md`, `scripts/load/sale-start.js` | De oude README terugzetten of aanvullen; een build met `NODE_ENV=production` maar een aparte vlag voor loadtests, of draaien als `NODE_ENV=development` documenteren; een XFF per virtuele koper en `TRUSTED_PROXIES` op de loadtest-host |
| R7 | Verwijzingen naar `/admin` en `src/components/admin` in commentaar en docs | Repo, DX | `src/components/dashboard/scan/*.ts(x)` (4×), `docs/12-m5-scanner.md`, `docs/14-plan-personen.md:48-49` | Paden aanpassen naar `/dashboard/tickets/scan`, `src/components/dashboard` en `ROUTES` |
| R8 | Mails en ticket-PDF gebruiken altijd Lidmaat-petrol. De publieke pagina's gebruiken de merkkleur van de vzw. | Design | `src/modules/mail/components.tsx:6`, `src/modules/orders/ticket-pdf.tsx` | `brandPalette(org.brandColor)` meegeven aan de mail-layout en de PDF (de knop en de naam van de vzw) |
| R9 | Een koper die tijdens een drukke verkoop de PDF opent, krijgt `pdf_busy` als ruwe `application/problem+json` in een browsertab | UX | PDF-route (`ticketPdf`), `src/lib/forms.test.ts:50` | Voor navigatieverzoeken (`Accept: text/html`) een eenvoudige HTML-pagina met `Retry-After` en een knop "opnieuw proberen" |
| R10 | Upgrade-noot ontbreekt: `compose.prod.yaml` draait de app nu met `WORKER_MODE=off`. Een eigen kopie zonder de service `worker` verstuurt geen mails meer. | Prod, DX | `README.md` (Backups/upgrading), release notes | Een expliciete upgrade-noot, en een waarschuwing in de log van de app als er na X minuten nog nooit een worker-job voltooid is |
| R11 | Diepe imports naast barrels: 85 bestanden in `app/api/components` importeren `@/modules/<x>/<y>` | Structural, Repo | o.a. `@/modules/auth/session` (33×), `@/modules/organization/request` (31×), `@/modules/realtime/hub` (21×) | Per module vastleggen wat publiek is: wat client-veilig of request-gebonden is (`files/view`, `organization/request`) als benoemde ingang, de rest via `index.ts`; afdwingen met `no-restricted-imports` |
| R12 | Staff-livepagina's doen `router.refresh()` per tab hoogstens om de 3 s zolang er berichten komen. Met 5 tabs tijdens een verkoop zijn dat zo'n 100 RSC-renders per minuut met zware queries. | Perf | `src/app/dashboard/(app)/tickets/events/[slug]/[date]/use-live.ts:13` | `REFRESH_AFTER_MS` laten meegroeien met de drukte, of de lijsten enkel verversen als de tab zichtbaar is (`document.visibilityState`) |
| R13 | Beslissingen van Aron die nog open staan: de aparte worker als standaard, en of terugbetalen via Stripe blijft | Repo | docs/08 | Beslissen en noteren |

**Nice-to-haves** (in de lensrapporten): `SEATS_PER_MESSAGE` op bytes in plaats van een vast aantal (Perf);
`evictOldest` is O(n) wanneer alle sleutels geblokkeerd zijn (Perf); `inTransaction` splitst pg-boss-SQL op
`$n`, wat breekbaar is als pg-boss ooit `$` in een literal zet (Backend); vertaalde teksten voor
`unsupported_file_type` en `invalid_crop` als vangnet (UX).

---

# Lensrapporten

---

## 1. Design Engineer

**Verdict**: APPROVE

### Bekeken bestanden
| Bestand | Rol |
|---|---|
| `src/app/globals.css` | Tokens (`@theme inline`, 93 custom properties), dark-variant |
| `src/components/public/public-shell.tsx` | Merkkleur van de vzw op `:root` |
| `src/modules/mail/components.tsx`, `src/modules/orders/ticket-pdf.tsx`, `name-cards-pdf.tsx` | Kleuren buiten de webtokens |
| `src/app/dashboard/(app)/settings/payments-form.tsx` | Providerlogo's |
| Grep over alle `.tsx` | Hex-waarden, arbitrary Tailwind-kleuren, ruwe paletklassen, `transition-all`, animaties |

### Kritieke punten
Geen.

### Aanbevelingen
| # | Punt | Bestand | Waarom | Fix |
|---|---|---|---|---|
| D1 | Mails en PDF negeren de merkkleur van de vzw (R8) | `mail/components.tsx:6`, `ticket-pdf.tsx:20-37` | De koper ziet op de website de kleur van de vzw en in de mail en op het ticket het petrol van Lidmaat. Dat is één merkbreuk per bestelling. | `brandPalette()` doorgeven; het contrast is al gecontroleerd bij het instellen |
| D2 | Grijswaarden in de ticket-PDF (`#111`, `#555`, `#999`) staan los van de webtokens | `ticket-pdf.tsx` | Kleine drift tegenover `--foreground` en `--muted-foreground` | Eén `PRINT_COLORS` in `src/core` dat met docs/06 overeenkomt |

### Nice-to-haves
- Dark mode is bewust uitgesteld (docs/06 §2) en goed afgeschermd: `@custom-variant dark (&:is(.dark *))` voorkomt
  een half thema via de shadcn-`dark:`-klassen. Niets te doen tot het thema ontworpen is.

### Design System Compliance
- Geen arbitrary kleurklassen (`bg-[#…]`) en geen ruwe Tailwind-paletklassen (`bg-red-500` en zo) in de app.
  Alles loopt via semantische tokens (`success`, `warning`, `danger`, `brand-*`).
- Hex-waarden enkel in mail en PDF (daar kan het niet anders) en in de providerlogo's (merkkleuren van derden).
- De merkkleur van de vzw komt enkel via `brandPalette()` in een `<style>`, dus alleen gevalideerde hex.
- Er is een `--shadow-lift`-token voor de zwevende mandbalk; geen losse schaduwen gevonden.

### Visual State Coverage (steekproef)
| Component | Default | Hover/Focus | Disabled | Loading | Empty | Error |
|---|---|---|---|---|---|---|
| Seat-map (koper) | ✅ | ✅ (focus via roving tabindex) | ✅ `aria-disabled` | n.v.t. | ✅ | ✅ alert bij weigering |
| Checkout | ✅ | ✅ | ✅ | ✅ skeleton + sr-tekst | ✅ | ✅ alert + retry |
| Scanner-resultaat | ✅ statuskleur | ✅ focus op "Volgende" | n.v.t. | ✅ `CheckingHint` | n.v.t. | ✅ |
| Zaalplan-editor | ✅ | ✅ | ✅ | ✅ bewaarstatus | ✅ | ⚠ conflictstatus blokkeert links (zie UX) |

### Verdict-details
- Token Fidelity: PASS
- State Coverage: PASS
- Dark Mode: PASS (bewust niet ontworpen, correct afgeschermd)
- Animation: PASS (alleen `animate-spin`, geen `transition-all`)
- Consistency: CONCERNS (mail en PDF tegenover de web-merkkleur)

---

## 2. UX Engineer

**Verdict**: APPROVE WITH CHANGES

### User Journey Map
| Reis | Stappen | Bevindingen |
|---|---|---|
| Koper | Evenement → zaal/plaatsen → mand (timer) → checkout → betalen → bestelpagina → PDF | Sterk. Live bezetting, advies tegen losse plaatsen met voorstellen, aankondiging als de zaal volloopt, "betaling wordt gecontroleerd" in plaats van een dubbele betaling. **Gat**: `pdf_busy` toont ruwe JSON (R9). |
| Kassa | Voorstelling → tarieven en plaatsen → koper → betaalwijze → bestelling | Eén transactie zonder mand. E2e-test aanwezig (`m5.spec.ts`). |
| Deur | Scanner → camera of manueel → grote resultaatkaart → "Volgende" | Duidelijk. "Next" krijgt focus, Escape werkt en een tik naast de kaart sluit hem niet. |
| Beheer zaalplan | Bewerken → autosave → conflict | **Doodlopend**: na een conflict reageren de zijbalklinks niet (R2). |
| Terugbetalen | Bestelling → terugbetalen (registreren of via provider) | De risico's van C1 zijn voor de gebruiker onzichtbaar: geen dubbele-klikbescherming op de server. |

### Kritieke punten
Geen op zichzelf. C1 heeft wel UX-gevolgen: een medewerker die twee keer klikt omdat Stripe traag is, betaalt
dubbel terug.

### Aanbevelingen
| # | Punt | Bestand | Waarom | Fix |
|---|---|---|---|---|
| U1 | Links werken niet na een bewaarconflict (R2) | `seating-editor.tsx:195` | De gebruiker klikt en er gebeurt niets, zonder uitleg | Terugvallen op confirm, of een melding "Eerst het conflict oplossen" |
| U2 | `pdf_busy` als JSON in de browser (R9) | PDF-route | Een koper ziet `{"type":…}` | Een HTML-foutpagina voor navigaties |
| U3 | Geen e2e-test van de koperreis (R4) | `e2e/` | Een regressie in de belangrijkste reis valt pas op bij een echte verkoop | `buyer.spec.ts` |
| U4 | `unsupported_file_type` en `invalid_crop` hebben geen vertaling. Ze worden per component afgehandeld (4 componenten), maar een nieuwe upload-plek valt terug op "Er ging iets mis". | `src/lib/forms.test.ts:53-54` | Een vangnet kost weinig | `errors.unsupported_file_type` en `errors.invalid_crop` toevoegen |

### Interaction Consistency Check
- Bevestiging bij weggaan: dezelfde `useUnsavedGuard` in drie formulieren. Alleen de editor gebruikt
  `beforeLeave`, en precies daar zit het gat.
- Fouten: overal `useApiAction` + `useProblemText`. Een test (`forms.test.ts`) dwingt af dat elke code een tekst
  heeft of bewust is uitgezonderd. Uitstekend.
- Live updates: dezelfde `useRoomStream` met resync op `ready` voor koper, zaal en gastenlijst.

### Verdict-details
- Flow Completeness: CONCERNS (doodlopend pad in de editor)
- Feedback: PASS
- Error Recovery: CONCERNS (PDF-melding voor kopers)
- Consistency: PASS

---

## 3. Frontend Engineer

**Verdict**: APPROVE

### Render Path Analysis
- `SeatPicker`: de beginstatus komt van de server. Live berichten tijdens het laden van een snapshot worden
  gebufferd (`createSnapshotBuffer`) en daarna opnieuw toegepast, zodat er geen race tussen snapshot en stream is.
  `useSyncExternalStore` voor `inBrowser` voorkomt hydration-mismatch.
- Staff-livepagina's (`useLiveRoom`): gedebounced `router.refresh()`, met cleanup van de timer bij unmount.
- `useUnsavedGuard`: refs voor de laatste waarden, één listener in de capture-fase, correcte cleanup.
- 86 client-componenten en 41 `useEffect` in `.tsx`; de steekproef toonde telkens cleanup.

### Type Safety Assessment
- Eén `as any`, `@ts-ignore` of `@ts-expect-error` buiten tests.
- API-client getypeerd vanuit OpenAPI (`openapi-types.ts`, gegenereerd, `api:check` in CI).
- 14 `eslint-disable`, alle met reden: 9× `no-img-element` (data-URL's en uploads), 4× `exhaustive-deps` met
  uitleg, 1× `alt-text`.

### Kritieke punten
Geen.

### Aanbevelingen
| # | Punt | Bestand | Fix |
|---|---|---|---|
| F1 | R2: de guard krijgt `save` ook bij een conflict | `seating-editor.tsx:195` | Zie R2 |
| F2 | `toggle` in `SeatPicker` leest `cart` uit de closure (`here(cart)`) voor de aankondiging bij vrijgeven. Bij snel na elkaar klikken kan het de vorige mand gebruiken (enkel de tekst, niet de staat). | `src/components/public/seat-picker.tsx:260` | De naam van de stoel bepalen vóór de `await`, of uit `seatsByKey` |

### Verdict-details
- Component Design: PASS
- State Management: PASS
- Type Safety: PASS
- Performance: PASS (zie Perf R12 voor de serverkant)

---

## 4. Backend Engineer

**Verdict**: NEEDS REWORK voor `refunds.ts`; APPROVE voor de rest.

### Samenvatting
Bekeken als TypeScript-backend: Hono-routes en middleware, de domeinmodules (betalingen, manden, checkout, kassa,
scan, refunds), pg-boss, realtime via `LISTEN/NOTIFY`, process lifecycle en lokale opslag.

### Bekeken bestanden
| Bestand | Rol | Risico |
|---|---|---|
| `src/modules/payments/payments.ts` | Betaling starten, webhooks, reconcile | Laag: voorbeeldig |
| `src/modules/orders/refunds.ts` | Terugbetalingen | **Hoog** |
| `src/modules/orders/holds.ts`, `checkout.ts`, `box-office.ts`, `scan.ts` | Plaatsen en tickets | Laag |
| `src/api/middleware.ts`, `src/api/routes/payments.ts`, `scan.ts` | HTTP-grens | Laag |
| `src/core/security/throttle.ts` | In-memory limieten | Laag |
| `src/server/queue.ts`, `startup.ts`, `web-singleton.ts` | Proces | Middel (singleton) |
| `src/modules/realtime/hub.ts`, `src/modules/events/live-seats.ts` | Realtime | Laag |
| `src/modules/files/index.ts`, `images.ts` | Opslag | Laag (path-check, `limitInputPixels`) |
| `src/modules/orders/ticket-code.ts`, `token.ts` | Ticket-QR | Middel (sleutelafleiding, zie C2) |

### Kritieke punten
| # | Punt | Bestand | Failure mode | Code-fix |
|---|---|---|---|---|
| B-C1 | Refund-race en verlies (C1) | `refunds.ts:151-189` | Twee gelijktijdige `refundViaProvider` lezen allebei `most`, en Stripe voert beide uit. Een fout tussen `provider.refund` en de transactie: geld weg, geen rij. | `pending`-rij onder de order-lock → provider met idempotency-key → resultaat wegschrijven → reconcile |
| B-C2 | Sleutelrotatie na een lek (C2) | `README.md:57`, `ticket-code.ts:50` | Met de gelekte sleutel en de ticketcodes (database-kopie) kun je QR-codes vervalsen | Procedure voor een lek; eventueel een eigen signing secret |

### Aanbevelingen
| # | Punt | Bestand | Waarom | Fix |
|---|---|---|---|---|
| B1 | Singleton-lock op een pool-verbinding (R1) | `web-singleton.ts` | De lock wordt nooit expliciet vrijgegeven en kan ongemerkt verloren gaan; de test is leeg | Eigen `Client`, unlock, foutlistener, test via `pg_locks` |
| B2 | `scannedAt` onbegrensd (R5) | `scan.ts` | Een toestel met een verkeerde klok schrijft 1970 of 2099 als eerste check-in | Begrenzen of de servertijd gebruiken |
| B3 | Geen unieke index op `refund.provider_refund_id` | `schema/payment.ts:74` | Hoort bij C1: een dubbele registratie van dezelfde provider-refund | Partiële unieke index `where provider_refund_id is not null` |
| B4 | `handleProviderEvent` leest de payment vóór de dedupe van het event. Bij een onbekende payment komt er `ignored` zonder bewaarde rij. | `payments.ts:337-345` | Bewust gedocumenteerd en veilig (de link volgt pas na `providerPaymentId`). Wel: een event dat binnenkomt in het venster tussen `createPayment` en het wegschrijven van `pending` wordt genegeerd. De reconcile-job vangt dat op. | Alleen een commentaarregel dat de reconcile dit venster dekt |

### Nice-to-haves
| # | Suggestie | Reden |
|---|---|---|
| B5 | `inTransaction` splitst pg-boss-SQL op `/\$(\d+)/` | Breekt als pg-boss ooit een `$1` in een stringliteral zet; een test die de huidige pg-boss-SQL vastlegt, vangt dat bij een upgrade |
| B6 | `SEATS_PER_MESSAGE = 100` gaat uit van ~55 bytes per stoel | Lange seat-keys (editor) kunnen 7 900 bytes overschrijden, en dan faalt de **hele transactie** in `publish`. Op bytes opsplitsen is robuuster. |

### Error Path Analysis
- **Domeinfouten**: `DomainError(code)` → Hono-handler → RFC 9457 met een stabiele `code` (één bron:
  `src/core/errors.ts`, status per code) → `useProblemText` → vertaling of bewuste fallback. Volledig en getest.
- **Provider-fouten**: `startPayment`: `createPayment` faalt → log met context → payment `failed` → 
  `payment_provider_error`. Goed. `refundViaProvider`: idem, **maar** een fout *na* het succes van de provider
  (de DB-transactie) gaat naar boven als 500, terwijl het geld al terug is. Daar raakt de fout echt kwijt (C1).
- **Webhooks**: een geweigerde handtekening telt als misbruik per IP; een verwerkingsfout wordt op het event
  bewaard en het event blijft onverwerkt, zodat de retry van de provider het opnieuw doet. Goed.
- **Startup**: elke fout geeft `console.error` + `exit(1)`, bewust niet via de logger. Goed.
- **Shutdown**: elke stap apart in try/catch; de eerste fout wordt na alle stappen gegooid. Goed.
- **Realtime**: een verbroken `LISTEN`-verbinding geeft backoff, dan `resync()` naar alle abonnees. Goed.

### Resource Lifecycle Audit
| Resource | Aangemaakt in | Opgeruimd in | Cleanup bij fout | Risico |
|---|---|---|---|---|
| Singleton-lockverbinding | `web-singleton.ts:13` | `startup.ts:74` (`release()`, zonder unlock) → `pool().end()` | Bij een mislukte lock: `release()` | Middel (R1) |
| `LISTEN`-client | `hub.ts:91` | `stopRealtime()` | `end()` in de catch van `listen()` | Laag |
| pg-boss | `queue.ts:queue()` | `stopQueue()` met een timeout afgeleid van de shutdown-watchdog | `state.boss = undefined` bij een mislukte start | Laag |
| Rate-limit-maps | `throttle.ts` | Sweep per window + `MAX_KEYS` | n.v.t. | Laag |
| Hold-tracker | `throttle.ts:173` | Lazy per netwerk + `MAX_KEYS` | n.v.t. | Laag |
| SSE-streams | `createStreamLimiter` | idempotente `close` | `closed`-vlag | Laag |
| Uploads (sharp) | `images.ts` | Gate (`createGate`) met `maxWaiting` | `GateFullError` → 503 | Laag |
| Opslagbestanden | `LocalStorage` | `FILE_CLEANUP_QUEUE` | Path-check `startsWith(root + sep)` | Laag |

### Verdict-details
- Error Handling: CONCERNS (refund na het succes van de provider)
- Concurrency Safety: CONCERNS (refund buiten de lock; de rest is voorbeeldig: lock-volgorde order → payment, `SKIP LOCKED`, voorwaardelijke `UPDATE` bij het scannen)
- Resource Management: CONCERNS (singleton-lock)
- IPC Correctness (API-contract): PASS (OpenAPI gegenereerd en gecontroleerd in CI)
- File System Safety: PASS

---

## 5. Structural Engineer

**Verdict**: APPROVE

### Dependency Map
```
src/app, src/components  ──►  src/lib (browser)  ──►  /api/v1 (fetch, getypeerd)
        │                                                   │
        └──► src/modules/<x>/{request,view,session}*        ▼
                                              src/api (Hono: valideren, rechten, aanroepen)
                                                            │
                                                            ▼
                                   src/modules/<domain> (regels + DB) ──► src/core (puur)
                                                            │
                                                  src/db (Drizzle), src/server (queue, logger, proces)
```
*Uitzonderingen voor pagina's die met opzet zijn toegelaten: `modules/auth` en `organization/request.ts` (CLAUDE.md).

### Boundary Crossing Analysis
- `src/core` en `src/modules` importeren geen React of Next (ESLint), en `lint:cycles` staat in CI.
- `src/server/queue.ts` importeert bewust geen module, zodat modules hem kunnen importeren (gedocumenteerd).
- `processState()` maakt module-state HMR- en bundle-veilig, met één patroon overal.
- Diepe imports: 85 bestanden in `app/api/components` importeren `@/modules/<x>/<y>`. Een deel is bedoeld
  (`files/view` is client-veilig, `organization/request` is request-gebonden). Voor andere is het onduidelijk of
  de barrel de publieke API is, bv. `events/places`, `events/seating`, `staff/roles`, `venues/import-grid`.

### Kritieke punten
Geen.

### Aanbevelingen
| # | Punt | Fix |
|---|---|---|
| S1 | De publieke oppervlakte van modules is niet afgedwongen (R11) | Per module een `index.ts` plus expliciete "entry"-bestanden; `no-restricted-imports` voor de rest |
| S2 | `BETTER_AUTH_SECRET` is één root of trust voor sessies, seals en tickets (C2) | Gescheiden secrets per doel, of minstens per doel een eigen HKDF-info en een rotatieprocedure per doel |

### Verdict-details
- Layering: PASS
- Coupling: PASS
- Cohesion: PASS
- Boundary Enforcement: CONCERNS (barrels niet afgedwongen)

---

## 6. Repo Maintainer

**Verdict**: APPROVE WITH CHANGES

### Convention Compliance Checklist
| Regel (CLAUDE.md / CONTRIBUTING) | Status |
|---|---|
| Hono onder `/api/v1`, geen server actions | ✅ |
| RFC 9457 met een stabiele `code`, één bron | ✅ `src/core/errors.ts`, status per code |
| `uuidv7()`, nooit in publieke URL's | ✅ steekproef: slugs en tokens (`newToken` 256 bit, ticketcode 96 bit) |
| Geen `organization_id` | ✅ |
| Domeinlogica in core/modules, geen UI-imports | ✅ ESLint |
| Seats, stock en betalingen in een transactie | ✅, **behalve** `refundViaProvider` (C1) |
| `publish(…, tx)` / `queueEmail(…, tx)` in de transactie | ✅ |
| next-intl, nl ↔ en gelijk | ✅ 1879 = 1879 sleutels, geen verschil |
| Geld in centen, `timestamptz`, `LocalizedText` | ✅ steekproef |
| Schema → `db:generate` → SQL gecommit | ✅ (`drizzle/`) |
| Conventional Commits | ✅ recente log |
| `pnpm check` + `pnpm build` in CI | ✅ plus `pnpm audit --prod`, e2e |
| Artefacten genegeerd (`dist`, `storage`, `playwright-report`, `test-results`, `tsbuildinfo`) | ✅ |
| Dependabot met cooldown, actions op SHA | ✅ |
| Lint zonder waarschuwingen | ⚠ `src/server/worker.ts:3`: `env` geïmporteerd maar niet gebruikt (warning, dus CI blijft groen) |
| Geen TODO/FIXME-ruis | ✅ één `TODO(domains)` met een docs-verwijzing |

Lokale controles (`format:check`, `lint`, `lint:cycles`, `typecheck`, `api:check`, unit-tests): zie de
aantekening onderaan dit document.

### Reuse Opportunities
- Het patroon "pending-rij → provider buiten de transactie → resultaat wegschrijven → reconcile" bestaat in
  `startPayment` en `refreshPayment`; `refundViaProvider` hoort het te hergebruiken (C1).
- `realtime/hub.ts` heeft al een eigen `Client` met foutafhandeling; het singleton kan dat overnemen (R1).

### Kritieke punten
Geen nieuwe. Wel een proceszorg: een branch met een gedocumenteerde lijst "nog fout" is naar `main` gemerged.

### Aanbevelingen
| # | Punt | Fix |
|---|---|---|
| M1 | Open punten alleen in proza in docs/08 | Als issues bijhouden (cross-cutting) |
| M2 | Verouderde `/admin`-verwijzingen (R7) | Zoeken en vervangen; docs/12 is in het Engels (de rest van `docs/` in het Nederlands), dus taal en paden in één keer rechtzetten |
| M3 | Loadtest-README overschreven (R6) | `git show 2745e83^:scripts/load/README.md` als basis |

### Verdict-details
- Conventions: PASS
- Hygiene: PASS
- Documentation Currency: CONCERNS
- Process: CONCERNS (merge met bekende open punten)

---

## 7. Production Readiness

**Verdict**: APPROVE WITH CHANGES

### Failure Mode Analysis
| Faalwijze | Gedrag nu | Oordeel |
|---|---|---|
| Stripe traag of onbereikbaar bij betalen | Payment `open` → wachten (20 s) → `failed`; tweede klik wacht op de eerste | ✅ |
| Gemiste webhook | Reconcile-job + refresh bij het terugkeren naar de bestelpagina | ✅ |
| Betaald na verval of dubbel betaald | `needsAttention` + mail naar wie mag terugbetalen; geen tickets voor weggegeven plaatsen | ✅ |
| Refund-timeout of dubbele klik | **Dubbele uitbetaling of uitbetaling zonder registratie** | ❌ C1 |
| Postgres herstart | Realtime: backoff + resync; pool: herverbinden; singleton-lock: **ongemerkt weg** | ⚠ R1 |
| Worker loopt vast (geen crash) | Geen herstart; mails, verval en reconcile staan stil | ⚠ R3 |
| SMTP-storing tijdens een verkoop | 11 pogingen over ~3 u; daarna een melding plus "allemaal opnieuw versturen" | ✅ |
| Veel PDF's tegelijk | Gate → `pdf_busy` 503 | ✅ (UX: R9) |
| Sleutel gelekt | Gedocumenteerde rotatie beschermt de tickets niet | ❌ C2 |
| Tweede app-container | Weigert te starten (lock) | ✅ (zie R1 voor de robuustheid) |
| Schijf vol door logs | json-file-rotatie 10m × 5 | ✅ |
| Kwaadaardige upload | `limitInputPixels`, type-check, gate | ✅ |

### Environment Checklist
| Item | Status |
|---|---|
| Productie-env gevalideerd (https, sterk geheim, geen catch-all proxies, geen `TEST_PAYMENTS`) | ✅ `src/env.ts` |
| Images vastgepind, upgrade via `LIDMAAT_VERSION` | ✅ |
| Containers gehard (`cap_drop`, `no-new-privileges`, `mem_limit`, `pids_limit`, `init`) | ✅ |
| Healthcheck app | ✅ |
| Healthcheck worker | ❌ R3 |
| Back-ups dagelijks | ✅; versleuteld en off-site nog open (docs/08) |
| Migraties bij de start, enkel vooruit | ✅ |
| Graceful shutdown (30 s, drain, jobs afwerken) | ✅ |
| Upgrade-noot over de aparte worker | ❌ R10 |
| Sandbox-test van begin tot eind (kaart en Bancontact, webhook dubbel/laat), PDF op papier, echte mailbox | ❌ open (docs/08, voor Aron) |
| Loadtest op een aparte server | ❌ open; het script werkt zo niet (R6) |

### Kritieke punten
C1 en C2 (zie boven).

### Aanbevelingen
R1, R3, R4, R6 en R10 (zie boven).

### Verdict-details
- Failure Recovery: CONCERNS (refund)
- Configuration: PASS
- Observability: PASS (request-id in elke log en elk antwoord, route-patroon in plaats van pad, zodat er geen tokens in de log komen)
- Deployment: CONCERNS (worker-healthcheck, upgrade-noot)
- Security: CONCERNS (C2)

---

## 8. DX Engineer

**Verdict**: APPROVE WITH CHANGES

### Error Message Audit
| Bron | Voorbeeld | Oordeel |
|---|---|---|
| Env-validatie | "Must be an https:// address in production", "generate one with `openssl rand -base64 32`" | ✅ zegt wat en hoe |
| Singleton | "another web process is already running … (see README, Self-hosting)" | ✅ |
| Realtime-payload | "realtime message for "room" is N bytes; the limit is 7900" | ✅ |
| `api:check` | "X is out of date. Run: pnpm api:export" | ✅ |
| Seed in productie | "db:seed adds demo data and is not meant for production." | ✅ |
| Loadtest | README vraagt `TEST_PAYMENTS=on` met het productie-image → env weigert | ❌ R6 |

### Developer Journey
1. `nix develop` / Node 26 + pnpm → `docker compose up -d` → `pnpm install` → `pnpm dev`: migraties en worker-bundel
   bij de start. ✅
2. `pnpm db:seed` (op een lege database eerst `db:migrate`). ✅ gedocumenteerd
3. Wijzigen → `pnpm check` + `pnpm build` (CONTRIBUTING). ✅
4. Een API-wijziging → `api:export` → gecontroleerd in CI. ✅
5. Een foutcode toevoegen → vertaling verplicht via `forms.test.ts`. ✅ uitstekend
6. Loadtest draaien → vastgelopen (R6). ❌
7. Na een lek de sleutel roteren → onveilige instructie (C2). ❌

### Kritieke punten
Geen eigen punten; C2 is ook een documentatiefout.

### Aanbevelingen
| # | Punt | Fix |
|---|---|---|
| X1 | R6 loadtest-README | Herschrijven met werkende instructies |
| X2 | R10 upgrade-noot over de worker | README + release notes |
| X3 | R7 paden in docs/12 en docs/14 | Bijwerken |

### Verdict-details
- Onboarding: PASS
- Error Messages: PASS
- Documentation: CONCERNS
- Tooling: PASS

---

## 9. Performance Engineer

**Verdict**: APPROVE

### Resource Budget
| Resource | Grens | Bron |
|---|---|---|
| Rate-limit-sleutels per limiter | 10 000 (`MAX_KEYS`) + sweep per window | `throttle.ts` |
| Holds per netwerk | 150 tickets; tracker begrensd op 10 000 netwerken | `middleware.ts`, `throttle.ts` |
| SSE-streams | per client en totaal (`createStreamLimiter`) | `throttle.ts` |
| Beelddecodering | gate met `maxWaiting` | `throttle.ts`, `files` |
| Body | standaardlimiet; 2 MB enkel voor het zaalplan | `middleware.ts` |
| NOTIFY | 7 900 bytes, gecontroleerd vóór de statement | `hub.ts` |
| App-geheugen | 1 GB (`APP_MEMORY_LIMIT`), worker 512 MB | `compose.prod.yaml` |

### Hot Path Analysis
- **Plaats vasthouden** (`POST /cart/seats`): één transactie op gelockte rijen; index
  `performance_seat_status_idx (performance_id, status, hold_expires_at)`. ✅
- **Verval** (`expireCarts`): in batches met `FOR UPDATE SKIP LOCKED`, zodat transacties kort blijven na een grote
  verkoop. ✅
- **Live fan-out**: berichten per room gebundeld (`BATCH_MS`) en samengevoegd (`mergeLiveMessages`). Eén
  `LISTEN`-verbinding per proces. ✅
- **Staff-pagina's tijdens een verkoop**: `router.refresh()` hoogstens om de 3 s per open tab; rendert de hele
  RSC-boom met lijsten opnieuw. ⚠ R12
- **Scan**: per scan een count (`scanCounts`) met index `check_in_performance_idx`. ✅
- **Zoeken in bestellingen**: trigram-indexen op nummer, e-mail en naam. ✅
- **Webhooks**: unieke `(provider, external_id)`; `payment_provider_payment_unique`. ✅

### Kritieke punten
Geen.

### Aanbevelingen
| # | Punt | Fix |
|---|---|---|
| P1 | R12: refresh-storm van staff-tabs | Verversen enkel als de tab zichtbaar is, en/of het interval laten meegroeien |
| P2 | `SEATS_PER_MESSAGE` op bytes | Zie B6; een overschrijding breekt de schrijvende transactie |
| P3 | Loadtest nog niet gedraaid (R6) | Zonder meting blijft het bij een vermoeden of één app-proces en 1 GB een openingsrush aankunnen |

### Nice-to-haves
- `evictOldest()` is O(n) wanneer alle 10 000 sleutels geblokkeerd zijn: bij een flood van unieke IP's die
  allemaal over de limiet gaan, kost elke nieuwe sleutel een volledige scan. Een tweede map met niet-geblokkeerde
  sleutels, of een verwijderen in O(1) via iteratorvolgorde, lost het op.

### Verdict-details
- Memory: PASS (alles begrensd)
- Database: PASS
- Realtime: PASS
- Long-running: PASS
- Measured: CONCERNS (geen loadtestresultaten)

---

## 10. Accessibility Engineer

**Verdict**: APPROVE

### Keyboard Navigation Walkthrough
| Scherm | Pad | Resultaat |
|---|---|---|
| Publieke pagina's | Tab → "Naar inhoud" (skiplink, zichtbaar bij focus) → hoofdinhoud | ✅ |
| Zaalplan (koper) | Tab naar de groep → pijltjes tussen stoelen (roving `tabIndex`) → Enter/Spatie | ✅ `role="button"` + `aria-pressed` + `aria-disabled`; zoomknoppen met label |
| Mand | Laatste ticket weg → focus naar de kop (`tabIndex={-1}`) | ✅ focus gaat niet verloren |
| Scanner | Resultaat → focus op "Volgende", Escape sluit, `finalFocus` terug naar de camera | ✅ |
| Zaalplan-editor | Lettersneltoetsen enkel op het canvas (WCAG 2.1.4), niet in tekstvelden of dialogen | ✅ |
| Editor na een conflict | Zijbalklink → niets | ⚠ R2 (geen a11y-specifiek punt, maar een toetsenbordgebruiker krijgt ook geen feedback) |

### ARIA Checklist
| Item | Status |
|---|---|
| Live regions voor asynchrone wijzigingen | ✅ 22 bestanden; `useAnnouncer` (polite), scanner (assertive), alerts bij weigering |
| Aankondiging "zaal vol" alleen bij een omslag, niet per stoel | ✅ |
| Geen klikbare `div`/`span`/`svg` zonder rol | ✅ grep: 0 treffers |
| Icoonknoppen gelabeld | ✅ steekproef |
| Decoratieve SVG `aria-hidden` | ✅ |
| Formulierlabels en `label-in-name` | ✅ (gefixt in `f615eba`) |
| Geautomatiseerde controle | ⚠ axe op 3 pagina's (R4) |
| Kleurcontrast merkkleur vzw | ✅ contrastcontrole bij het instellen |
| Reduced motion | ✅ enkel `animate-spin` (1 `motion-reduce`-gebruik) |

### Kritieke punten
Geen.

### Aanbevelingen
| # | Punt | Fix |
|---|---|---|
| A1 | axe uitbreiden naar evenement, zaalplan, checkout, bestelpagina en scanner (R4) | In `buyer.spec.ts` en `m5.spec.ts` |
| A2 | Scannerkaart: de statuskleur draagt de betekenis, en de titel herhaalt die in tekst. Controleer het contrast van wit op elke statuskleur (`STATUS_CLASSES`), vooral warning/geel. | `scan-client.tsx:99`, `scan-core.ts` |

### Verdict-details
- Keyboard: PASS
- Screen Reader: PASS
- Focus Management: PASS
- Contrast: PASS (A2 nakijken)
- Automated Coverage: CONCERNS

---

### Aantekening: lokale controles
Gestart in de achtergrond (`nix develop -c …`: `format:check`, `lint`, `lint:cycles`, `typecheck`, `api:check`,
`test:unit`). Resultaat op `315f0b8`: format ✅, lint ✅ (1 waarschuwing: ongebruikte `env` in
`src/server/worker.ts:3`), import-cycles ✅, typecheck ✅, `api:check` ✅, unit-tests ✅ (55 bestanden, 540 tests).
Niet lokaal gedraaid: de integratietests (Testcontainers), e2e en `pnpm build`. Die draaien in CI op elke PR.
