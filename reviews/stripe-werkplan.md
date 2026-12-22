# Stripe-werkplan — stap-voor-stap (branch `feat/stripe-payments`)

> **Status (fase 0–2 gedraaid, alles groen):** fase 1 (gedeelde betaallaag) is gebouwd en geverifieerd;
> fase 2 (Stripe-provider) is gebouwd: `stripe` 23.2.0, `apiVersion` gepind op `2026-11-18.endive`,
> `timeout: 8000`, `maxNetworkRetries: 0`, `src/modules/payments/providers/stripe.ts`, stripe vooraan in
> `PROVIDER_PREFERENCE`. `pnpm check` (1017 tests) en `pnpm build` groen. **Fase 3 (sandbox) wacht op de
> maintainer: account, sleutels, CLI.**
>
> Opgesteld op basis van `stripe-handoff.md` (2026-11-28) en de code op deze branch.
> **Nog niets van Stripe is gebouwd.** Dit document is de uitvoeringsversie van de handoff:
> elke fase is een los uit te voeren stap met bestanden, tests en een "klaar"-definitie.
> Blijvende documentatie komt pas in fase 4 in `docs/`.

## Harde regels (gelden voor elk model dat eraan werkt)

1. **Werk op branch `feat/stripe-payments`. Nooit zelf committen, pushen of een PR openen** —
   de maintainer vraagt expliciet wanneer er gecommit wordt. Aan het eind van een fase wel een
   commitbericht-voorstel doen (Conventional Commits, Engels).
2. **Praat Nederlands met de maintainer.** Code, comments, commitberichten, docs: Engels
   (docs/ zijn wel Nederlands — die gaan over het product).
3. **Echte Stripe-sleutels horen NOOIT in chat, code, Git, logs, tests of `.env.example`.**
   Nooit naar sleutels vragen; de maintainer vult ze zelf in op `/admin/settings/payments`.
   In tests alleen herkenbare nepwaarden (bv. `rk_test_1234567890`, `whsec_test_...`).
   Gebruik nooit een live sleutel tijdens ontwikkelen.
4. De maintainer maakt het Stripe-account aan en logt in. Een model doet dat niet.
5. Lees vóór je begint: `CLAUDE.md`, `AGENTS.md`, `docs/README.md`, het begin van
   `docs/08-voortgang.md`, `docs/02` §2.10. Lees vóór werk aan Next.js-code de juiste gids in
   `node_modules/next/dist/docs/` (zie AGENTS.md — deze Next.js-versie heeft breaking changes).
6. Start met `git status` en `git diff` en behoud alle bestaande wijzigingen.
7. Werkafspraken code (uit de handoff, moeten zo blijven):
   - Een webhook of terugkeer van de site bevestigt nooit zelf een betaling — alleen `getStatus` telt.
   - Roep een provider nooit aan binnen een databasetransactie.
   - Vergrendel eerst de bestelling, dan de betaling (deadlocks).
   - `applyState` blijft idempotent; een betaalde betaling wordt nooit teruggedraaid.
   - De koper krijgt de betaallink pas nadat `providerPaymentId` bewaard is.
   - `queueEmail` en `publish` gebruiken de transactie van de wijziging.
   - Bedragen zijn gehele centen en komen van de server, nooit van de browser.
   - Alles Stripe-specifieks (SDK, statussen, eventnamen, sleutelvormen) blijft in
     `providers/stripe.ts`. Schrijf nergens anders `if (provider === "stripe")`.
8. Stop na elke fase, meld wat wel en niet getest is, en ga pas verder als de maintainer dat vraagt.
9. Draai aan het eind van elke codefase in `nix develop`:
   `pnpm check` (format, lint, import cycles, types, OpenAPI, tests — integratietests hebben Docker nodig)
   en `pnpm build` (verplicht). Meld expliciet wat niet kon draaien.

## Fase 0 — Omgeving klaarzetten (lokaal, geen Stripe-account nodig)

Uitvoerder: model + maintainer samen.

1. Branch: `git checkout -b feat/stripe-payments` (al aangemaakt door de maintainer).
2. `.env` aanmaken **zonder een bestaande te overschrijven**:
   `cp --update=none .env.example .env`
   (een andere `BETTER_AUTH_SECRET` maakt opgeslagen betaalsleutels onleesbaar).
3. In `nix develop`:
   - `docker compose up -d` (Postgres + Mailpit)
   - `pnpm install`
   - `pnpm db:migrate`
   - `pnpm db:seed` (optioneel; lege database maakt anders zelf een beheerder aan)
   - `pnpm dev` → app op <http://localhost:3000>, Mailpit op <http://localhost:8025>
   - `APP_URL` laten staan op `http://localhost:3000`
4. Baseline: `pnpm check` en `pnpm build` moeten groen zijn vóór fase 1.
5. Tweede terminal (maintainer): Stripe CLI ≥ 1.51.0 — de nixpkgs-versie in `flake.lock`
   (1.43.2) is te oud:
   - `nix shell github:NixOS/nixpkgs/nixos-unstable#stripe-cli`
   - `stripe login` (kies dezelfde sandbox als in het dashboard)
   - `stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired --forward-to localhost:3000/api/v1/webhooks/stripe`
   - de getoonde `whsec_…` is voor lokaal testen (geen webhook-endpoint in het dashboard nodig)

**Klaar fase 0:** app draait lokaal, `pnpm check` + `pnpm build` groen, CLI draait (sleutels pas in fase 3).

## Fase 1 — Gedeelde betaallaag (code + tests, geen Stripe-account nodig)

Bestaat uit 1a–1e. Na elke sub-stap: tests draaien; na fase 1: `pnpm check` + `pnpm build`.

### 1a. Contract en instellingen

Bestanden: `src/modules/payments/types.ts`, `registry.ts`, `accounts.ts`,
`src/api/routes/payment-providers.ts`, `src/app/admin/(app)/settings/payments-form.tsx`,
providers `test.ts` en `bancontact-pay.ts`, i18n (`src/i18n/messages/nl.json` + `en.json`).

- `handleCallback` geeft `CallbackEvent | null` terug. `null` = bericht is echt, maar niet voor
  Lidmaat; de route (`src/api/routes/payments.ts`) antwoordt dan `200` en bewaart niets.
  Een ongeldige handtekening blijft `webhook_invalid`. Pas `test.ts` en `bancontact-pay.ts` aan.
- `checkConfig` krijgt óók de `mode` en geeft de foute instelling terug **met een reden**
  (ontbreekt / ongeldig / verkeerde omgeving), bv.
  `checkConfig(mode, config): { setting: string; reason: "missing" | "invalid" | "wrong_mode" } | null`.
  Pas alle aanroepen aan: `configuredProvider`, `listProviders`, `saveProvider`.
  Toon de reden in het instellingenscherm (nu staat er alleen een algemene fout).
- Weiger in `saveProvider` een wissel tussen `test` en `live` zolang die provider een betaling
  heeft die `open` of `pending` is, of die nagekeken moet worden (1c). Eigen foutcode
  `payment_provider_in_use` (toevoegen aan de route-errors in `payment-providers.ts`).
  Een nieuwe sleutel voor **dezelfde** modus moet wel mogen.
- Vervang in `saveProvider` elke instelling met `secret: true` door `REDACTED` **vóór**
  `recordChange` (het auditlog herkent geheimen nu alleen aan hun naam). Zorg dat je wél ziet
  dát een geheim gewijzigd is: `diffChanges` slaat gelijke waarden over, dus twee keer
  `REDACTED` verbergt de wijziging — voeg bv. een expliciet veld `changedSecrets: string[]`
  toe aan de `recordChange`-payload.

### 1b. Onbekende betalingen

In `handleProviderEvent` (`src/modules/payments/payments.ts`): zoek eerst de betaling
(op `provider` + `providerPaymentId`). Bestaat ze niet → return `"ignored"`, route antwoordt
`200`, bewaar niets in `webhook_event`. (Nu gooit het een fout, waardoor Stripe in live tot 3
dagen opnieuw probeert.) Dit is veilig omdat de koper de link pas krijgt nadat
`providerPaymentId` bewaard is. Pas de test
`does not believe a message about a payment it does not know` hierop aan.
Lukt het verwerken van een **bekende** betaling niet, dan moet de provider het wel opnieuw
kunnen proberen (huidige gedrag houden).

### 1c. Gemiste webhooks opvangen

Maak één gedeelde functie (in `payments.ts`): status **buiten een transactie** opvragen bij de
provider (`getStatus`), daarna `applyState` in een transactie. Gebruik haar op drie plaatsen:

1. **Koper komt terug:** nieuwe publieke, gedocumenteerde route
   `POST /api/v1/orders/{token}/payments/refresh` in `src/api/routes/payments.ts`
   (rate-limit per IP via `PUBLIC_LIMITS`, alleen betalingen van die bestelling).
   De bestelpagina (`src/app/(public)/t/[token]/page.tsx` + `src/components/public/pay-button.tsx`
   / `order-live.tsx`) roept haar één keer aan als er een betaling bezig is — geen lus/refresh.
   Een storing bij de provider mag de pagina niet breken (errors afvangen).
2. **Rond het verlopen:** aparte achtergrondtaak, elke minuut, eigen queue
   (bv. `PAYMENT_RECONCILE_QUEUE = "payments.reconcile"` in `src/server/queue.ts`, schedulen in
   `src/server/worker.ts` zoals `CART_EXPIRY_QUEUE`). Aparte queue zodat een trage provider
   `expireCarts` niet blokkeert. Werk in kleine batches met weinig tegelijk; één fout mag de
   rest niet tegenhouden; een nieuwe batch moet ook aan de beurt komen als de eerste betalingen
   blijven mislukken.
3. **Bij een nieuwe poging** als de vorige betaling volgens onze klok verlopen is (zie 1d).

Vasthoudtijd: stoelen blijven vast tot **3 minuten na** `payment.expiresAt`. Maak hier één
gedeelde constante van (bv. `PAYMENT_GRACE_MS = 3 * 60_000` in `src/core/payments.ts`).
Gebruik `max(order.expiresAt, payment.expiresAt + marge)` in `startPayment` (nu staat er
`max(row.expiresAt, result.expiresAt)`), laat de koper `payment.expiresAt` zien als uiterste
tijd, en pas `expireCarts` (`src/modules/orders/holds.ts`) + het commentaar daarop aan zodat
stoelen pas na die marge vrijkomen.

Nieuwe kolom op `payment`: nullable `providerSettledAt` (`provider_settled_at`, timestamptz):
- Vul die zodra de provider een **eindstatus** geeft (`paid`, `failed`, `expired`,
  `cancelled`) — in `applyState`, vóór de early-return als de betaling bij ons al
  afgesloten is.
- De achtergrondtaak controleert `pending` betalingen vanaf hun eindtijd, plus recente
  betalingen die bij ons `expired`/`cancelled` zijn maar geen `provider_settled_at` hebben.
  Stop 24 uur na het einde van de betaling en log dan een waarschuwing.
- Beperk tot betalingen met een `providerPaymentId` (cash en oude mislukte pogingen vallen erbuiten).
- Index nodig? Beslis, wijzig `src/db/schema/payment.ts`, draai `pnpm db:generate`, review de SQL in `drizzle/`.
- `expireCarts` en annuleren zetten de betaling zelf op `expired`/`cancelled`.

### 1d. Nieuwe poging en dubbele betaling

- **H3:** de bestelpagina mag een verlopen `pending` betaling niet meer als actief tonen
  (`page.tsx`/`pay-button.tsx`: alleen `pending` met `expiresAt > now` is actief).
- Start geen nieuwe betaling zolang de provider de oude niet definitief heeft afgesloten:
  vraag eerst de status op (1c-functie). Is ze betaald → verwerk, koper hoeft niet opnieuw te
  betalen. Status onbekend of provider onbereikbaar → start niets nieuws, toon "betaling wordt
  nagekeken". Controleer na het ophalen de toestand opnieuw onder het slot van de
  bestelling (ook bij twee klikken tegelijk) — dit in `startPayment`.
- De 3-minutenmarge is **geen extra betaaltijd**: in de marge geen nieuwe betaling starten en
  de stoelen niet nog eens 31 minuten vasthouden. Een gewone nieuwe poging na een mislukte
  betaling moet blijven werken.
- **H2:** elke betaalde `payment` die de bestelling **niet** bevestigt krijgt `needsAttention`
  + een mail naar wie mag terugbetalen (`orders.refund`) — nu gebeurt dat niet als de
  bestelling al bevestigd is (`applyState`: de `else if (theOrder.status !== "confirmed")`-tak).
  Een herhaald bericht over **dezelfde** betaalde betaling doet niets (idempotent, check of
  `needsAttention` al gezet is). Pas de teksten van mail, beheer en API aan: die zeggen nu dat
  de bestelling verlopen was, wat bij een dubbele betaling niet klopt.

### 1e. Kassa

Vervang in de kassa-API `bancontact_pay` door het neutrale `online`:
`src/modules/orders/box-office.ts` (`BOX_OFFICE_PAYMENTS`), `src/api/routes/orders.ts`
(`body.payment === "bancontact_pay"`), `src/app/admin/(app)/tickets/events/[slug]/[date]/sell/sale.tsx`,
de vertalingen (nl.json/en.json) en de tests (`box-office.int.test.ts` en andere).
Welke provider echt gebruikt wordt staat al in `payment.provider`.
Dit wijzigt de API, niet de database-enum. Zoek álle gebruik van de oude waarde.
Beloof geen QR-code: bij Stripe opent de bestelpagina de betaalpagina — tekst als
"De koper betaalt online via de bestelpagina".

### Tests fase 1 (verplicht)

- Echt maar niet voor ons / onbekend: `200` en niets bewaard. Ongeldig: geweigerd.
- Gemiste webhook wordt opgevangen bij terugkeer én door de achtergrondtaak.
- Een storing bij één betaling houdt de andere niet tegen; het vrijgeven van stoelen gaat altijd door.
- Een betaling die pas na verlopen/annuleren betaald blijkt: één melding.
- Een tweede echte betaling: één melding. Een herhaald bericht: geen.
- Webhook, refresh en achtergrondtaak tegelijk: de bestelling wordt één keer bevestigd.
- Nieuwe poging in alle gevallen: betaald, verlopen, nog bezig, provider onbereikbaar,
  twee klikken tegelijk, binnen de marge.
- Wissel test↔live geweigerd bij lopende betalingen; geheimen nooit in het auditlog, wél
  zichtbaar als wijziging.

**Klaar fase 1:** bovenstaande tests groen, `pnpm check` + `pnpm build` groen, fase-1-rapport
(wat wel/niet getest) gemeld. Stop hier voor fase 2.

## Fase 2 — Stripe-provider (code + tests, nog steeds geen sleutels nodig)

### 2a. Pakket

- `pnpm add stripe` in `nix develop`. Controleer in de types van de geïnstalleerde versie de
  API-versie en alle parameternamen; pin `apiVersion` expliciet op de SDK-versie (docs noemden
  `2026-11-18.endive`) — geen `as any` om een verschil heen.
- Client-instellingen: `timeout: 8000`, `maxNetworkRetries: 0` (standaard 80 s met 1 retry;
  `START_WAIT_MS` is 20 s). Een Stripe-fout/time-out is nooit hetzelfde als een mislukte
  betaling. Log nooit een sleutel of een volledige sessie.

### 2b. `src/modules/payments/providers/stripe.ts` (nieuw)

Alleen hier staat iets Stripe-specifieks.

**Instellingen** (beide `secret: true`):

| Sleutel | Controle in `checkConfig` |
|---|---|
| `apiKey` | `rk_test_…` bij mode `test`, `rk_live_…` bij mode `live` |
| `webhookSecret` | begint met `whsec_` |

**`createPayment`** — Checkout Session aanmaken:

| Veld | Waarde |
|---|---|
| `mode` | `payment` |
| `ui_mode` | `hosted_page` |
| `line_items` | één regel: quantity `1`, `price_data` met `currency: "eur"`, `unit_amount: amountCents`, `product_data.name` = bestelnummer (`description`) |
| `allowed_payment_method_types` | `["card", "bancontact"]` |
| `client_reference_id` | `paymentId` |
| `success_url` / `cancel_url` | beide `returnUrl` |
| `expires_at` | `now` + 31 minuten, **hele seconden** (min. 30 min, max. 24 u bij Stripe) |
| `locale` | taal van de bestelling (`nl`/`en`) |
| idempotency key | `paymentId` (request-optie) |

- Eén regel met het totaal volstaat; bij Stripe geen btw/kortingen/verzendkosten. Controleer
  dat Checkout in EUR blijft en het bedrag niet wijzigt (check ook valuta-omrekening in de SDK-types).
- Bancontact werkt alleen in EUR en vanaf € 0,50; check het minimum voor kaarten en maak een
  duidelijke foutmelding bij lagere bedragen. Gratis bestellingen gaan nooit naar Stripe.
- Geef terug: `session.id`, `session.url` (ontbreekt → fout), en de **`expires_at` van Stripe**.
  Geen `qrPayload`, en bewaar niet de volledige sessie.
- De `returnUrl` bevat het geheime token van de bestelling — zet het nergens anders (ook niet
  in metadata of logs). Stuur geen naam/e-mail mee als dat niet nodig is.

**`getStatus`** — sessie opnieuw ophalen:

| Stripe | Lidmaat |
|---|---|
| `payment_status: "paid"` | `paid` |
| anders, `status: "expired"` | `expired` |
| al de rest, ook onbekende waarden | `pending` |

`complete` betekent niet altijd betaald; een geweigerde kaart is nog geen mislukte betaling
zolang de sessie `open` is; `no_payment_required` is nooit `paid`.

**`handleCallback`**

1. Lees de body **één keer, ongewijzigd**: `await request.text()`. Geen JSON parsen/wijzigen vooraf.
2. Controleer `Stripe-Signature` met de SDK (`webhooks.constructEvent`) + `webhookSecret`;
   standaardmarge van 5 minuten behouden. Schrijf de handtekeningcontrole niet zelf.
3. `event.livemode` moet overeenkomen met de ingestelde modus, anders weigeren.
4. Return `null` voor alles behalve:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`.
5. `externalEventId` = `event.id`; `providerPaymentId` = id van de sessie.
6. Payload bewaar je als alleen: event-id, type, aanmaaktijd, `livemode`, sessie-id
   (de volledige sessie kan persoonsgegevens + de terugkeerlink met het geheime token bevatten).

Gebruik **snapshot-events**, geen thin events.

### 2c. Aansluiten

- Registreer in `src/modules/payments/registry.ts` (`PROVIDERS.stripe`) en zet `stripe` **vooraan**
  in `PROVIDER_PREFERENCE` (`src/core/payments.ts`). Bancontact Pay-code laten staan.
  Alleen de eerste actieve provider in die volgorde wordt gebruikt voor nieuwe betalingen.
- i18n NL + EN: naam, uitleg en labels voor Stripe, met uitleg over de restricted key, het
  webhook-secret en snapshot-events (`src/i18n/messages/nl.json` is de bron; élke key ook in `en.json`).
  `payments-form.tsx` bouwt de velden automatisch op — los de casts `as "bancontact_pay"` en
  `as "apiKey"` netjes op (getypte lookup in plaats van cast).
- Maak teksten over terugbetalen neutraal (nu noemen ze alleen het Bancontact-portaal): tot de
  refund-API er is, betaalt iemand terug in Stripe en registreert die dat in Lidmaat.
- De koper wordt met `window.location.assign` doorgestuurd (`pay-button.tsx` doet dat al) —
  CSP niet verruimen zonder demonstrated reden.
- Na API-wijzigingen: `pnpm api:export` (OpenAPI-bestanden bijwerken).
- Pas `test.ts` en `bancontact-pay.ts` aan het nieuwe contract (1a) en houd hun tests groen.

### Tests fase 2 (zonder internet of echte sleutels)

- Aanmaken: alle velden, centen, seconden, idempotency key, taal, ontbrekende URL, time-outs,
  en dat de instellingen geen nieuwe poging toelaten.
- Alle statussen, ook `complete` + `unpaid` en onbekende waarden.
- Webhook: geldig, fout, ontbrekend, te oude handtekening, gewijzigde body, verkeerde
  `livemode`, ander eventtype, onbekende sessie, dubbel bericht, andere volgorde.
  Payload bevat alleen de toegelaten velden. Gebruik `webhooks.generateTestHeaderString`.
- Instellingen: sleutel past bij de modus; geheimen komen nooit terug via de API of in het auditlog.
- Hele flow via de API (voorbeelden in `payment-providers.int.test.ts` en `payments.int.test.ts`).
  Let op: check welke HTTP-client de Stripe-SDK in Node gebruikt (mogelijk géén `fetch`) — mock
  op de SDK-grens zodat een test nooit per ongeluk de echte API aanroept.

**Klaar fase 2:** tests groen, `pnpm check` + `pnpm build` + `pnpm api:export` gedraaid, rapport.

## Fase 3 — Testbetalingen in de Stripe-sandbox (maintainer + model)

De maintainer doorloopt handoff §3 (account, sandbox, Bancontact aanzetten in de sandbox,
restricted key, CLI) en vult de sleutels in op `/admin/settings/payments` (modus **Test**,
Stripe aan, Bancontact Pay uit). Maak in Lidmaat een **betalende** bestelling en start dáár de
betaling (`stripe trigger` test niet de hele flow). Nooit echte kaartgegevens; testkaarten
met datum in de toekomst en willekeurige 3-cijferige CVC.

Testmatrix (handoff §5): kaart `4242 4242 4242 4242` · Bancontact · Bancontact mislukt ·
kaart geweigerd `4000 0000 0000 0002` · te weinig saldo `4000 0000 0000 9995` ·
3D Secure `4000 0027 6000 3184` · terug zonder betalen · dubbelklik/twee tabbladen ·
dubbele webhook (`stripe events resend <evt_id>`) · gemiste webhook + koper komt terug (refresh) ·
gemiste webhook + koper komt niet terug (achtergrondtaak) · niet betaald (stoelen vrij, één mail) ·
betaald vlak voor het einde · bestelling geannuleerd daarna betaald (één melding) ·
andere betaling in hetzelfde account (`200`, niets in `webhook_event`) ·
verkeerd webhook-secret (geweigerd; refresh bevestigt wel; secret daarna terugzetten).

Controleer per test: pagina, bestelling, betaling, tickets, stoelen, mails (Mailpit), NL en EN,
gsm, en dat er geen geheimen in de logs staan.

## Fase 4 — Documentatie en overdracht

- `docs/02` §2.10: Stripe als eerste provider, het nieuwe contract, opvangen van gemiste
  webhooks; Bancontact Pay-technicaliteit behouden maar vermelden dat er geen toegang is.
- `docs/03`: het nieuwe veld `provider_settled_at`.
- `docs/05`: MVP, betaalflow, vasthoudtijd, kassa (Stripe stond daar als "niet in MVP").
- `docs/07`: Bancontact-toegang staat nu als ✅ — pas aan, idem M3.
- `docs/08`: status, logboek, wat écht getest is; Bancontact-preprod-test uit de volgende stappen.
- Zoek ook in `docs/00`, `docs/11`, `docs/README.md` naar zinnen die niet meer kloppen.
- `code-audit-2026-11-26.md` (H2, H3, auditlog-deel van M3) alleen bijwerken als de maintainer dat wil —
  het is zijn eigen, niet-gecommitte bestand.
- Afsluiten met: een voorgesteld commitbericht (Conventional Commits), testresultaten, openstaande
  punten. **Niet zelf committen.**

## Later (NIET in deze opdracht — niet bouwen)

Koper kiest provider · sessies vroeger afsluiten (`cancelPayment?`) · terugbetalen via API
(`refund?`, statuses pending/done/failed + refund-events) · trage betaalmethodes ·
andere providers (Mollie) · Stripe Connect/Apps · abonnementen.

## Open punten om uit te zoeken (handoff §7 — noteer resultaat + datum)

- [x] Precieze naam van het recht op Checkout Sessions: resource **Checkout Sessions**, recht **Write** (docs.stripe.com/keys/restricted-api-keys). Restricted key aanmaken: `dashboard.stripe.com/apikeys` (in de sandbox!) → knop **Create restricted key** → naam → per resource None/Read/Write → Create key → 2FA. De key zie je maar één keer.
- [x] `allowed_payment_method_types` met kaart + Bancontact werkt NIET als het account **Managed Payments** heeft (standaard aan op sommige accounts) → daarom sturen we `managed_payments: { enabled: false }` mee per sessie. Alternatief: uitzetten via `dashboard.stripe.com/acct_…/test/settings/managed-payments`. Welke wallets de koper dan ziet: nog na te kijken in de sandbox.
- [ ] `allowed_payment_method_types` met kaart + Bancontact; welke wallets ziet de koper?
- [ ] Bancontact beschikbaar in sandbox en later voor het live account van de vzw?
- [ ] Accepteert Stripe `http://localhost:3000` als `success_url`/`cancel_url`?
- [ ] API-versie van de geïnstalleerde SDK + HTTP-client die ze gebruikt
- [ ] Blijven bedrag/valuta gelijk; minimumbedrag voor kaarten?
- [ ] Is 31 minuten genoeg marge bij traag opslaan/aanvragen?
- [ ] Status na mislukte Bancontact-betaling; betalen rond de eindtijd?
- [ ] ±34 minuten vasthouden aanvaardbaar bij drukke verkoop? (vraag maintainer)
- [ ] Werkt de Stripe-flow handig aan de kassa? (vraag maintainer)

## Startprompt voor een model dat een fase oppakt

> Lees `stripe-werkplan.md` (deze map) volledig, daarna `CLAUDE.md`, `AGENTS.md`,
> `docs/README.md`, het begin van `docs/08-voortgang.md` en `docs/02` §2.10.
> Lees vóór Next.js-code de gids in `node_modules/next/dist/docs/`.
> Praat Nederlands met de maintainer; code en comments Engels.
> Werk op branch `feat/stripe-payments`; commit, push of PR nooit zelf.
> Vraag nooit naar API-sleutels — de maintainer vult ze zelf in het beheerscherm in.
> Begin met `git status` / `git diff` en behoud bestaande wijzigingen.
> Voer alleen de fase uit die je is opgedragen, met tests; draai daarna in `nix develop`
> `pnpm check` en `pnpm build`; meld wat wel/niet getest is, stel een commitbericht voor, stop.
