# Handoff: Stripe als eerste betaalprovider

> Opgesteld op 2026-11-28, op basis van de code en de Stripe-docs van die dag.
> **Er is nog niets van Stripe gebouwd en nog niets in een sandbox getest.**
> Dit is een tijdelijk werkdocument. Wat blijvend is, komt in `docs/` (zie fase 4).

## 1. Opdracht

Bouw online betalen met Stripe in Lidmaat, met een betaallaag waar later andere providers bij kunnen.

**Klaar is:** een koper betaalt in een Stripe-sandbox met een kaart én met Bancontact. De bestelling wordt
één keer bevestigd, ook als de webhook dubbel, te laat of niet aankomt. Alle tests en `pnpm build` slagen.

### Beslist door de maintainer
- Stripe wordt de **eerste** online betaalprovider.
- De rechtstreekse **Bancontact Pay-API** gaat voorlopig niet door: de maintainer kan geen API-sleutel krijgen.
  Wacht er niet op en plan er geen preprod-test voor.
- De betaallaag blijft **breed**, zodat er later andere providers bij kunnen.

### Voorstel in deze handoff (nog niet apart bevestigd)
- Stripe Checkout op de **betaalpagina van Stripe** (`ui_mode: hosted_page`), zonder kaartvelden in Lidmaat.
- Elke organisatie gebruikt haar **eigen Stripe-account**, zonder Stripe Connect.
- Eerst alleen **kaart en Bancontact**.
- De bestaande Bancontact Pay-module en haar tests blijven staan, maar uitgeschakeld. Stripe komt vooraan.

> **Twee verschillende dingen:** *Bancontact Pay* (`bancontact_pay`) is de rechtstreekse API zonder toegang.
> *Bancontact via Stripe* is een betaalmethode die je in Stripe aanzet. Daarvoor is geen API-sleutel van Bancontact
> nodig. Kopers kunnen dus waarschijnlijk toch met Bancontact betalen. Voor live moet Stripe de methode wel
> beschikbaar maken voor het account van de vzw. Dat is nog niet nagekeken.

### Niet in deze opdracht
Meerdere providers tegelijk aanbieden, terugbetalen via de API, sessies vroeger afsluiten, trage betaalmethodes,
Stripe Connect, Stripe Apps en abonnementen. Zie deel 8.

## 2. Werkafspraken

Lees eerst `CLAUDE.md`, `AGENTS.md`, `docs/README.md`, het begin van `docs/08-voortgang.md` en `docs/02` §2.10.
Lees voor werk aan Next.js de juiste gids in `node_modules/next/dist/docs/`.

- Praat **Nederlands** met de maintainer. Code, comments en commitberichten zijn in het Engels.
- Werk rechtstreeks op `main`. **Nooit zelf committen, pushen of een PR openen.** Stel aan het eind een commitbericht
  voor (Conventional Commits). Dit is een latere afspraak die voorgaat op "Work on a branch" in `CLAUDE.md`.
- **Niet van deze opdracht:** bij het schrijven waren `src/modules/orders/holds.ts`, `holds.int.test.ts` en
  `code-audit-2026-11-26.md` al gewijzigd of nieuw. De wijzigingen in `holds.ts` beperken het verwijderen van bestelregels tot
  de juiste voorstelling. Behoud ze. Begin met `git status` en `git diff`. `expireCarts` staat in hetzelfde bestand.
- **Echte sleutels horen nooit** in chat, code, Git, logs, tests of `.env.example`. De maintainer vult ze zelf in het
  beheerscherm in. Verzin in tests herkenbare nepwaarden. Gebruik nooit een live sleutel tijdens het ontwikkelen.
- De maintainer maakt het account aan, logt in en aanvaardt voorwaarden. Een model doet dat niet.
- Stop na elke fase, meld wat wel en niet getest is, en ga verder als de maintainer dat vraagt.

## 3. Voor de maintainer: van nul tot sandbox

De code van fase 1 en 2 kan zonder Stripe-account gebouwd worden. Voor fase 3 is dit deel wel nodig.

### Wat heb je nodig?

| Onderdeel | Nodig? | Waarvoor |
|---|---|---|
| Stripe-account | ja | Toegang tot het dashboard. Voor een sandbox hoef je het account niet te activeren. |
| Sandbox | ja | De **ontwikkelomgeving bij Stripe**: testbetalingen zonder echt geld. |
| Restricted key (`rk_test_…`) | ja | Hiermee praat de server van Lidmaat met Stripe. |
| Webhook-secret (`whsec_…`) | ja | Hiermee controleert Lidmaat of een bericht echt van Stripe komt. |
| Stripe CLI | ja, lokaal | Stuurt webhooks door naar `localhost`. |
| Publishable key (`pk_…`) | nee | Lidmaat stuurt de koper gewoon door naar Stripe. |
| **Development app / Stripe App** | **nee** | Stripe Apps dienen onder meer om het Stripe-dashboard uit te breiden. Lidmaat is zelf de app die je lokaal draait. |
| Stripe Connect of OAuth | nee | Elke organisatie plakt haar eigen sleutel. |

Je gebruikt dus **je lokale Lidmaat, een Stripe-sandbox en de Stripe CLI**.

### Stap 1: account en sandbox
1. Maak een account op <https://dashboard.stripe.com/register>. Voor live hoort het account van de **vzw** te zijn, met
   haar gegevens. Na activatie kun je het land niet meer wijzigen. Voor ontwikkeling hoef je niet te activeren.
2. Open de accountkiezer → **Switch to sandbox** → **Create sandbox**. Noem hem bijvoorbeeld `Lidmaat development`.
3. Heb je al een live account? Zet dan **Copy live account to sandbox** uit als je leeg wilt beginnen.
4. Blijf in deze sandbox voor alle volgende stappen. Sleutels en testobjecten uit een andere sandbox werken hier niet.

### Stap 2: betaalmethodes
1. Open in de sandbox <https://dashboard.stripe.com/settings/payment_methods>.
2. Controleer of kaarten aanstaan en zet **Bancontact** aan (**Turn on**). Soms staat er **Set up** of **Review terms**.
3. Staat Bancontact er niet bij? Bouw en test dan eerst met kaart en noteer dat Bancontact nog openstaat.

Sandbox en live kunnen verschillende instellingen hebben. Controleer dit dus opnieuw vóór je live gaat.

### Stap 3: API-sleutel
1. Open in de sandbox de pagina met API-sleutels en kies **Create restricted key**.
2. Noem de sleutel `Lidmaat development`.
3. Geef **Write** op Checkout Sessions. Lezen zit daarbij. Laat de rest op **None**. De docs vermelden de precieze naam
   van dit recht niet. Krijg je een rechtenfout, voeg dan alleen het recht toe dat Stripe noemt en noteer dat in deel 7.
4. Kopieer de sleutel meteen: Stripe toont hem **maar één keer**. Bewaar hem in je wachtwoordbeheerder.

De sleutel moet met `rk_test_` beginnen. Gebruik geen `sk_…`: Stripe raadt restricted keys aan. Zo kan een gelekte
sleutel minder schade aanrichten. Deel hem nooit met een AI-model.

### Stap 4: Lidmaat lokaal starten
Maak eerst een `.env` als die nog niet bestaat. **Overschrijf geen bestaande `.env`:** met een andere
`BETTER_AUTH_SECRET` worden opgeslagen betaalsleutels onleesbaar.

```bash
cp --update=none .env.example .env
```

```bash
nix develop
```

Voer de rest in die shell uit:

```bash
docker compose up -d
```

```bash
pnpm install
```

```bash
pnpm db:migrate
```

`pnpm db:seed` is optioneel en voegt voorbeeldgegevens toe. Is de database leeg, dan maakt het ook een beheerder aan en
toont het diens wachtwoord één keer.

```bash
pnpm dev
```

Lidmaat draait dan op <http://localhost:3000> en Mailpit op <http://localhost:8025>. Laat `APP_URL` op
`http://localhost:3000` staan. De Stripe-quickstart gebruikt zelf localhost als terugkeeradres, maar zegt ook dat het
adres publiek bereikbaar moet zijn. Test dit dus in fase 3. Weigert Stripe localhost, gebruik dan een https-tunnel als
`APP_URL`.

### Stap 5: Stripe CLI op NixOS
De commando's hieronder vragen versie **1.51.0 of nieuwer**. De nixpkgs-versie in `flake.lock` heeft 1.43.2 en is dus
te oud. `nixos-unstable` had op 2026-11-28 versie 1.55.3. `flake.lock` hoeft hiervoor niet te veranderen.

Open een **tweede terminal**:

```bash
nix shell github:NixOS/nixpkgs/nixos-unstable#stripe-cli
```

```bash
stripe version
```

```bash
stripe login
```

Kies in de browser **dezelfde sandbox** als in stap 1. Start daarna het doorsturen en laat dit draaien:

```bash
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired --forward-to localhost:3000/api/v1/webhooks/stripe
```

Dit toont een `whsec_…`. Volgens Stripe blijft die gelijk als je `stripe listen` opnieuw start. Voor lokaal testen hoef
je in het dashboard **geen** webhook-endpoint te maken. Laat het commando zonder `--live`.

### Stap 6: instellen in Lidmaat (na fase 2)
1. Open <http://localhost:3000/admin/settings/payments>. Je hebt het recht `settings.manage` nodig.
2. Kies bij Stripe de omgeving **Test** en plak de `rk_test_…` en de `whsec_…`.
3. Zet Stripe aan en sla op. Staat Bancontact Pay aan, zet die dan uit.

Beide waarden worden versleuteld in de database bewaard, niet in `.env`. Dat het callbackadres bij localhost
"niet bereikbaar" is, klopt: de CLI stuurt de webhooks door. Laat `TEST_PAYMENTS` gerust aan. De testprovider
valt alleen in als er geen bruikbare echte provider aanstaat. Kom je op `/pay/test/…` terecht, dan is Stripe dus niet
(goed) ingesteld.

## 4. Hoe de code nu werkt

| Bestand | Rol |
|---|---|
| `src/modules/payments/types.ts` | Contract voor providers (`PaymentProviderModule`) |
| `src/modules/payments/registry.ts` | Beschikbare providers, instellingen en `defaultProvider()` |
| `src/modules/payments/payments.ts` | `startPayment`, `applyState` en `handleProviderEvent` |
| `src/modules/payments/accounts.ts` | Versleutelde instellingen tonen en opslaan |
| `src/modules/payments/providers/` | `test.ts` en `bancontact-pay.ts`, als voorbeeld |
| `src/core/payments.ts` | Gedeelde types en `PROVIDER_PREFERENCE` |
| `src/db/schema/payment.ts` | `payment`, `refund`, `webhook_event` en `payment_provider_account` |
| `src/api/routes/payments.ts` | Betaling starten en `POST /api/v1/webhooks/:provider` |
| `src/api/routes/payment-providers.ts` | API van de betaalinstellingen |
| `src/modules/orders/holds.ts`, `confirm.ts` | `expireCarts`, `stillHeld` en `confirmOrder` |
| `src/server/worker.ts`, `queue.ts` | Achtergrondtaken; `expireCarts` draait elke minuut |
| `src/app/(public)/t/[token]/page.tsx` | Bestelpagina |
| `src/components/public/pay-button.tsx`, `order-live.tsx` | Betaalknop en live updates |
| `src/app/admin/(app)/settings/payments-form.tsx` | Instellingenscherm, opgebouwd uit `settings` van de provider |

**De flow:** `startPayment` bewaart een betaling als `open` en vraagt **buiten de transactie** een betaling aan bij de
provider. Daarna wordt ze `pending` en worden de stoelen langer vastgehouden. Een webhook wordt gecontroleerd en één
keer bewaard. Daarna vraagt Lidmaat de **status opnieuw op** en past `applyState` die toe.

**Dit moet zo blijven:**
- Een webhook of de terugkeer naar de site bevestigt nooit zelf een betaling. Alleen `getStatus` telt.
- Roep een provider nooit aan binnen een databasetransactie.
- Vergrendel eerst de bestelling en dan de betaling. Zo voorkom je deadlocks.
- `applyState` blijft idempotent en een betaalde betaling wordt nooit teruggedraaid.
- De koper krijgt de betaallink pas nadat `providerPaymentId` bewaard is.
- `queueEmail` en `publish` gebruiken de transactie van de wijziging.
- Bedragen zijn gehele centen en komen van de server, nooit van de browser.

`stripe` staat al in `PAYMENT_PROVIDERS` en in de database-enum. Voor Stripe zelf is dus geen migratie nodig.
Fase 1 heeft wel een kleine migratie nodig.

## 5. Bouwplan

### Regels om de betaallaag breed te houden
- Alles over Stripe (SDK, statussen, eventnamen en sleutelvormen) blijft in `providers/stripe.ts`.
- Schrijf nergens anders `if (provider === "stripe")`. Breid het contract uit als gedeelde code iets moet weten.
- Voeg alleen toe wat nu nodig is. Bouw geen dynamische plugins. Optionele functies zoals `cancelPayment?` en
  `refund?` komen er pas bij als ze gebruikt worden.
- Maak de wijzigingen in het contract ook in de testprovider en in Bancontact Pay, en houd hun tests groen.

### Fase 1: gedeelde betaallaag (nog zonder Stripe)

**1a. Contract en instellingen**
- `handleCallback` geeft `CallbackEvent | null` terug. `null` betekent: het bericht is **echt, maar niet voor Lidmaat**.
  De route antwoordt dan `200` en bewaart niets. Een ongeldige handtekening blijft `webhook_invalid`.
- Geef `checkConfig` ook de `mode`. Laat het de foute instelling teruggeven **met een reden**: ontbreekt, ongeldig of
  verkeerde omgeving. Pas alle aanroepen aan: `configuredProvider`, `listProviders` en `saveProvider`. Toon de reden
  ook in het scherm: nu toont dat alleen een algemene fout over ontbrekende gegevens.
- Weiger in `saveProvider` om tussen test en live te wisselen zolang die provider een betaling heeft die `open` of
  `pending` is, of nog nagekeken moet worden (1c). Er is maar één sleutel per provider, dus na een wissel kan Lidmaat
  de status van die betalingen niet meer opvragen. Gebruik een eigen foutcode, bijvoorbeeld
  `payment_provider_in_use`. Een nieuwe sleutel voor **dezelfde** omgeving moet mogelijk blijven.
- Vervang in `saveProvider` elke instelling met `secret: true` door `REDACTED` **voor** `recordChange`. Het auditlog
  herkent geheimen nu alleen aan hun naam (audit M3). Zorg dat je nog ziet **dat** een geheim gewijzigd is:
  `diffChanges` slaat gelijke waarden over, dus twee keer `REDACTED` zou de wijziging verbergen.

**1b. Onbekende betalingen**
- Zoek in `handleProviderEvent` eerst de betaling. Bestaat ze niet, geef dan `"ignored"` terug, antwoord `200` en
  bewaar niets. Nu komt er een fout, waardoor Stripe in live tot drie dagen opnieuw probeert. Een vzw kan haar
  account ook elders gebruiken, en gegevens van die kopers horen niet in `webhook_event`.
- Dit is veilig zolang de koper de link pas krijgt nadat `providerPaymentId` bewaard is. Een niet-bewaarde betaling kan
  dus niet betaald worden.
- Pas de test `does not believe a message about a payment it does not know` aan dit nieuwe gedrag aan.
- Lukt het verwerken van een **bekende** betaling niet, dan moet de provider het nog altijd opnieuw proberen.

**1c. Gemiste webhooks opvangen**

Nu laat `expireCarts` een bestelling verlopen zonder de provider iets te vragen. Maak één gedeelde functie die de status
**buiten een transactie** opvraagt en daarna `applyState` gebruikt. Gebruik die op drie plaatsen:

1. **Als de koper terugkomt.** Voeg een publieke, gedocumenteerde route toe, bijvoorbeeld
   `POST /api/v1/orders/{token}/payments/refresh`. Ze is begrensd per IP en controleert alleen betalingen van die
   bestelling. De bestelpagina roept haar één keer aan als er een betaling bezig is, zonder de pagina in een lus te
   vernieuwen. Een storing bij de provider mag de pagina niet breken. Zonder deze route kan het na een gemiste webhook
   ruim een halfuur duren voor de koper tickets krijgt.
2. **Rond het verlopen.** Maak een **aparte** achtergrondtaak die elke minuut draait. Zo blokkeert een trage provider
   `expireCarts` niet. Werk in kleine groepen, met weinig aanvragen tegelijk. Eén fout mag de rest niet tegenhouden.
   Een nieuwe groep moet ook aan de beurt komen als de eerste betalingen blijven mislukken.
3. **Bij een nieuwe poging** als de vorige betaling volgens onze klok verlopen is (1d).

Houd de bestelling en stoelen vast tot **3 minuten na** `payment.expiresAt`. Maak van die marge één gedeelde constante.
Gebruik `max(order.expiresAt, payment.expiresAt + marge)` en laat de koper `payment.expiresAt` zien als uiterste tijd.
Pas ook het commentaar in `expireCarts` aan als het niet meer klopt.

Blijft de provider langer dan die marge onbereikbaar, dan komen de stoelen vrij. Stoelen onbeperkt vasthouden is erger.
Een late betaling wordt dan gemeld met `needsAttention`.

`expireCarts` en een annulering zetten de betaling zelf op `expired` of `cancelled`, ook als de provider dat nog niet
bevestigd heeft. Voeg daarom bij `payment` een nullable tijdstip toe, bijvoorbeeld `provider_settled_at`:
- Vul het zodra de provider een **eindstatus** geeft (`paid`, `failed`, `expired` of `cancelled`). Doe dat vóór
  `applyState` stopt omdat de betaling bij ons al afgesloten is.
- Controleer in de achtergrondtaak `pending` betalingen vanaf hun eindtijd. Controleer ook recente betalingen die bij ons
  `expired` of `cancelled` zijn maar nog geen `provider_settled_at` hebben. Stop 24 uur na het einde van de betaling
  en log dan een waarschuwing.
- Beperk dit tot betalingen met een `providerPaymentId`. Zo blijven cash en oude mislukte pogingen buiten de controle.
- Bekijk of hier een index voor nodig is. Wijzig `src/db/schema`, draai `pnpm db:generate` en controleer de SQL.

**1d. Nieuwe poging en dubbele betaling**
- **H3:** de bestelpagina mag een verlopen `pending` betaling niet meer als actief tonen. Een verlopen QR-code laat de
  koper nu vastzitten.
- Start geen nieuwe betaling zolang de provider de oude niet definitief heeft afgesloten. Vraag eerst de status op.
  Is ze betaald, dan wordt ze verwerkt en hoeft de koper niet opnieuw te betalen. Is de status onbekend of de provider
  onbereikbaar, start dan niets nieuws en toon dat de betaling nagekeken wordt. Vertrouw dus niet alleen op onze klok.
  Controleer na het ophalen de toestand opnieuw onder het slot van de bestelling, ook bij twee klikken tegelijk.
- De marge van 3 minuten is **geen extra betaaltijd**. Laat een koper daarin geen nieuwe betaling starten en de stoelen
  zo nog eens 31 minuten vasthouden. Een gewone nieuwe poging na een mislukte betaling moet wel blijven werken.
- **H2:** elke betaalde `payment` die de bestelling **niet** bevestigt, krijgt `needsAttention` en een mail naar wie mag
  terugbetalen. Nu gebeurt dat niet als de bestelling al bevestigd is. Een herhaald bericht over **dezelfde** betaalde
  betaling mag niets doen. Pas ook de teksten in de mail, het beheer en de API aan: nu zeggen ze dat de bestelling
  verlopen was, en dat klopt niet bij een dubbele betaling.

**1e. Kassa**
- Vervang in de kassa-API `bancontact_pay` door het neutrale `online`: in `box-office.ts`, `orders.ts`, `sale.tsx`, de
  vertalingen en de tests. Welke provider gebruikt wordt, staat al in `payment.provider`.
- Dit wijzigt de API, maar niet de database-enum voor providers. Zoek ook naar ander gebruik van de oude waarde.
- Beloof geen QR-code: bij Stripe opent de bestelpagina de betaalpagina. Schrijf bijvoorbeeld "De koper betaalt online
  via de bestelpagina". Vraag de maintainer of betalen met Stripe aan de kassa handig genoeg is. Een QR-code naar de
  bestelpagina kan later.

**Tests voor fase 1**
- Echt, maar niet voor ons of onbekend: `200` en niets bewaard. Ongeldig: geweigerd.
- Een gemiste webhook wordt opgevangen bij terugkeer en door de achtergrondtaak.
- Een storing bij één betaling houdt de andere niet tegen. Het vrijgeven van stoelen gaat altijd door.
- Een betaling die pas na verlopen of annuleren betaald blijkt, geeft één melding.
- Een tweede echte betaling geeft één melding. Een herhaald bericht geeft er geen.
- De webhook, `refresh` en de achtergrondtaak lopen tegelijk: de bestelling wordt één keer bevestigd.
- Een nieuwe poging test je voor deze gevallen: betaald, verlopen, nog bezig, provider onbereikbaar, twee klikken
  tegelijk en binnen de marge.
- Wisselen tussen test en live wordt geweigerd bij lopende betalingen. Geheimen staan nooit in het auditlog, maar een
  wijziging ervan is wel zichtbaar.

### Fase 2: Stripe-provider

**Pakket.** Draai `pnpm add stripe` in `nix develop`. Op 2026-11-28 was dat 23.2.0, voor Node 20 en nieuwer. Controleer
in de types van de geïnstalleerde versie de API-versie en alle parameternamen. Leg `apiVersion` uitdrukkelijk vast op de
versie van de SDK. In de docs was dat `2026-11-18.endive`. Omzeil een verschil niet met `as any`.

Zet `timeout` op ongeveer 8 seconden en `maxNetworkRetries` op `0`. Standaard is dat 80 seconden met één nieuwe poging,
terwijl `START_WAIT_MS` maar 20 seconden is. Checkout wacht bovendien hooguit 10 seconden op de webhook vóór het de koper
terugstuurt. Een fout of time-out van Stripe is nooit hetzelfde als een mislukte betaling. Toon of log nooit een sleutel
of volledige sessie.

**Instellingen** (allebei `secret: true`)

| Sleutel | Controle |
|---|---|
| `apiKey` | `rk_test_…` bij test en `rk_live_…` bij live |
| `webhookSecret` | begint met `whsec_` |

**`createPayment`.** Maak een Checkout Session met:

| Veld | Waarde |
|---|---|
| `mode` | `payment` |
| `ui_mode` | `hosted_page` |
| `line_items` | één regel: aantal `1`, `price_data` met `currency: "eur"`, `unit_amount: amountCents` en `product_data.name` met het bestelnummer |
| `allowed_payment_method_types` | `["card", "bancontact"]` |
| `client_reference_id` | `paymentId` |
| `success_url` en `cancel_url` | allebei `returnUrl` |
| `expires_at` | `now` + 31 minuten, in **hele seconden** |
| `locale` | de taal van de bestelling (`nl` of `en`) |
| idempotency key (requestoptie) | `paymentId` |

- Eén regel met het totaal volstaat: Lidmaat berekent de prijzen en bewaart de tickets. Voeg bij Stripe geen btw,
  kortingen of verzendkosten toe. Controleer dat Checkout in EUR blijft en het bedrag niet kan wijzigen. Kijk daarvoor
  ook naar opties voor automatische valuta-omrekening in de SDK-types.
- `allowed_payment_method_types` filtert de methodes die Stripe voor deze koper beschikbaar vindt. Het zet dus niets
  aan. Controleer in de sandbox welke opties de koper ziet, ook wallets. Zet geen trage methodes aan.
- Stripe vraagt een looptijd van minstens 30 minuten en hoogstens 24 uur. De extra minuut vangt klokverschillen op.
  Stoelen blijven zo maximaal ongeveer 34 minuten bezet (31 + 3) vanaf de start van de betaling. Meld dat aan de
  maintainer.
- Bancontact werkt alleen in EUR en vanaf € 0,50. Zoek uit wat het minimum is voor kaarten en zorg voor een duidelijke
  foutmelding bij lagere bedragen. Gratis bestellingen gaan nooit naar Stripe.
- Geef `session.id`, `session.url` en de **`expires_at` van Stripe** terug. Een ontbrekende `url` is een fout. Geef geen
  `qrPayload` terug en bewaar niet de volledige sessie.
- De `returnUrl` bevat het geheime token van de bestelling, dus Stripe krijgt dat ook. Dat is nodig om terug te keren,
  maar zet het nergens anders, ook niet in metadata of logs. Stuur geen naam of e-mailadres mee als dat niet nodig is.

**`getStatus`.** Haal de sessie opnieuw op:

| Antwoord van Stripe | Lidmaat |
|---|---|
| `payment_status: "paid"` | `paid` |
| anders, `status: "expired"` | `expired` |
| al de rest, ook onbekende waarden | `pending` |

`complete` betekent **niet** altijd betaald: de betaling kan nog bezig zijn. Een geweigerde kaart is ook nog geen
mislukte Lidmaat-betaling, want zolang de sessie `open` is kan de koper het opnieuw proberen. `no_payment_required`
hoort hier niet voor te komen en is nooit `paid`. Bij trage methodes is deze tabel niet genoeg: een definitief
mislukte betaling blijft dan `pending`. Los dat op voor je zulke methodes toelaat.

**`handleCallback`**
1. Lees de body **één keer en ongewijzigd** (`await request.text()`). Lees of wijzig de JSON niet vooraf.
2. Controleer `Stripe-Signature` met de SDK (`webhooks.constructEvent`) en het `webhookSecret`. Behoud de standaardmarge
   van 5 minuten. Schrijf de handtekeningcontrole niet zelf.
3. Komt `event.livemode` niet overeen met de ingestelde omgeving, weiger het bericht dan.
4. Geef `null` terug voor alles behalve deze events:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `checkout.session.expired`
5. Gebruik `event.id` als `externalEventId` en het id van de sessie als `providerPaymentId`.
6. Bewaar als payload alleen event-id, type, aanmaaktijd, `livemode` en sessie-id. De volledige sessie kan
   persoonsgegevens en de terugkeerlink met het geheime token bevatten.

Events kunnen dubbel of in een andere volgorde aankomen. Dat is geen probleem, omdat de status altijd opnieuw opgevraagd
wordt. Gebruik **snapshot-events**, geen thin events.

**Aansluiten**
- Registreer de module in `registry.ts` en zet `stripe` vooraan in `PROVIDER_PREFERENCE`. Laat de Bancontact Pay-code
  staan. Alleen de eerste actieve provider in die volgorde wordt gebruikt voor nieuwe betalingen.
- Maak in NL en EN de naam, uitleg en labels voor Stripe, met uitleg over de restricted key, het webhook-secret en de
  snapshot-events. `payments-form.tsx` bouwt de velden al automatisch op. Los de casts naar `"bancontact_pay"` en
  `"apiKey"` netjes op.
- Maak teksten over terugbetalen neutraal. Ze noemen nu alleen het Bancontact-portaal. Tot de API-versie er is,
  betaalt iemand terug in Stripe en registreert die dat daarna in Lidmaat.
- De koper wordt met `window.location.assign` doorgestuurd. Verruim de CSP dus niet zonder aangetoonde reden.
- Werk na wijzigingen aan de API de OpenAPI-bestanden bij met `pnpm api:export`.

**Tests voor fase 2** (zonder internet of echte sleutels)
- Aanmaken: alle velden, centen, seconden, idempotency key, taal en een ontbrekende URL. Controleer ook time-outs en dat
  de instellingen geen nieuwe poging toelaten.
- Alle statussen, ook `complete` + `unpaid` en onbekende waarden.
- Webhook: geldige, foute, ontbrekende en te oude handtekening, gewijzigde body, verkeerde `livemode`, ander eventtype,
  onbekende sessie, dubbel bericht en andere volgorde. De opgeslagen payload bevat alleen de toegelaten velden.
  Gebruik `webhooks.generateTestHeaderString`.
- Instellingen: de sleutel past bij de omgeving, en geheimen komen nooit terug via de API of in het auditlog.
- De hele flow via de API. De voorbeelden staan in `payment-providers.int.test.ts` en `payments.int.test.ts`. De Bancontact-
  tests vervangen `fetch`. Controleer welke HTTP-client de Stripe-SDK in Node gebruikt: die gebruikt mogelijk geen
  `fetch`. Zorg dat een test nooit per ongeluk de echte API aanroept.

## 6. Controleren

### Automatisch
Draai dit in `nix develop`. Voor de integratietests moet Docker draaien:

```bash
pnpm check
```

```bash
pnpm build
```

`pnpm build` is verplicht: het vindt fouten in de Next.js-bundel die de andere controles missen. Meld ook wat niet kon
draaien. Maak voor beide providers geen e2e-test die van de echte Stripe-site afhangt.

### Fase 3: testbetalingen in de sandbox
Doorloop deel 3. De maintainer vult de sleutels in. Maak in Lidmaat een **betalende** bestelling en start **daar** de
betaling. `stripe trigger` maakt losse testobjecten die niet bij een Lidmaat-bestelling horen, en test dus niet de hele
flow. Gebruik nooit echte kaartgegevens. Vul bij testkaarten een datum in de toekomst en een willekeurige CVC van drie
cijfers in.

| Test | Hoe | Verwacht |
|---|---|---|
| Kaart | `4242 4242 4242 4242` | Eén bevestiging, één set tickets, één mail in Mailpit |
| Bancontact | Kies Bancontact en betaal (geen testnummer nodig) | Zelfde resultaat |
| Bancontact mislukt | Laat de betaling op de testpagina mislukken | Geen tickets; noteer de sessiestatus en of de koper opnieuw kan proberen |
| Kaart geweigerd | `4000 0000 0000 0002` | Geen tickets; opnieuw proberen met `4242…` lukt |
| Te weinig saldo | `4000 0000 0000 9995` | Geen tickets; opnieuw proberen kan |
| 3D Secure | `4000 0027 6000 3184` | Na goedkeuring bevestigd |
| Terug zonder te betalen | Terugknop van Checkout | Nog niet betaald; dezelfde sessie hervatten kan |
| Dubbelklik of twee tabbladen | Start twee keer | Eén sessie en één betaling |
| Dubbele webhook | Stuur het event opnieuw, bv. met `stripe events resend <evt_id>` | Geen extra tickets of mails. Controleer dat het opnieuw bij Lidmaat aankomt. |
| Gemiste webhook, koper komt terug | Stop `stripe listen` en betaal | `refresh` bevestigt de bestelling |
| Gemiste webhook, koper komt niet terug | Stop `stripe listen`, betaal en sluit het tabblad meteen, vóór de terugkeer | De achtergrondtaak bevestigt na `payment.expiresAt`, binnen de marge |
| Niet betaald | Wacht tot sessie en marge voorbij zijn | Stoelen vrij, geen tickets, één mail over verlopen |
| Betaald vlak voor het einde | Betaal in de laatste minuut | Eén bevestiging; stoelen niet dubbel verkocht |
| Bestelling geannuleerd, daarna betaald | Houd Checkout open, annuleer in beheer en betaal | Geen tickets, wel één melding |
| Andere betaling in hetzelfde account | Maak buiten Lidmaat een Checkout-betaling | `200`, niets bewaard in `webhook_event` |
| Verkeerd webhook-secret | Vul tijdelijk een verkeerde `whsec_…` in | Webhook geweigerd; na terugkeer bevestigt `refresh` wel. Zet het secret daarna terug. |

De nummers komen uit de [Stripe-testdocs](https://docs.stripe.com/testing). Het 3D Secure-nummer en hoe je een
Bancontact-betaling laat mislukken, waren onvolledig nagekeken. Controleer die eerst. Controleer naast de pagina ook de
bestelling, de betaling, tickets, stoelen en mails. Kijk na of er geen geheimen in de logs staan. Test NL en EN, en op
gsm.

### Fase 4: documentatie en overdracht
- `docs/02` §2.10: Stripe als eerste provider, het nieuwe contract en hoe gemiste webhooks opgevangen worden. Bewaar de
  technische info over Bancontact Pay, maar vermeld dat er geen toegang is.
- `docs/03`: het nieuwe veld.
- `docs/05`: MVP, betaalflow, vasthoudtijd en kassa. Stripe staat daar nu nog bij wat **niet** in de MVP zit.
- `docs/07`: Bancontact-toegang staat nu als ✅. Pas dat en M3 aan.
- `docs/08`: status, logboek en wat er echt getest is. Haal de Bancontact-preprod-test uit de volgende stappen.
- Zoek ook in `docs/00`, `docs/11` en `docs/README.md` naar zinnen die niet meer kloppen.
- Werk H2, H3 en het auditlog-deel van M3 in `code-audit-2026-11-26.md` alleen bij als de maintainer dat wil: het is hun eigen,
  niet-gecommitte bestand. M3 bevat ook een deel over `unseal()` dat niet bij deze opdracht hoort.
- Geef een voorstel voor een commitbericht, de testresultaten en wat nog openstaat. **Niet zelf committen.**

### Later: live gaan
Doe dit alleen samen met de maintainer, nadat fase 3 gelukt is. Volg ook de
[checklist van Stripe](https://docs.stripe.com/get-started/checklist/go-live).
1. De vzw activeert haar account en vult haar bedrijfs- en contactgegevens in, en de tekst op het rekeningafschrift.
2. Zet in **live** kaart en Bancontact aan en controleer of Bancontact echt beschikbaar is.
3. Maak een aparte live restricted key (`rk_live_…`) met dezelfde minimale rechten. Bekijk ook de toegangsregels die
   Stripe voor live sleutels aanraadt.
4. Maak in live een webhook-endpoint op `<APP_URL>/api/v1/webhooks/stripe`. `APP_URL` is dan een publiek https-adres.
   Kies **snapshot-events**, de vier events uit fase 2 en dezelfde API-versie als de SDK. Dit endpoint krijgt een
   **eigen** `whsec_…`: gebruik niet die van de CLI.
5. Vul in Lidmaat de live sleutel en het live secret in en kies **Live**. Er mogen dan geen testbetalingen meer lopen.
6. De maintainer beslist of er een kleine echte betaling en terugbetaling komt, en voert die zelf uit. Stripe geeft de
   kosten bij een terugbetaling niet terug. Controleer daarna ook of de webhooks aankomen.

## 7. Nog te controleren

Noteer hier het resultaat en de datum. Neem niets aan.

- [ ] De precieze naam van het recht op Checkout Sessions, en of **Write** daarop volstaat.
- [ ] `allowed_payment_method_types` met kaart en Bancontact, en welke wallets de koper dan ziet.
- [ ] Of Bancontact beschikbaar is in de sandbox en later voor het live account van de vzw.
- [ ] Of Stripe `http://localhost:3000` aanvaardt als `success_url` en `cancel_url`.
- [ ] De API-versie van de geïnstalleerde SDK en de HTTP-client die ze gebruikt.
- [ ] Of het bedrag en de valuta altijd gelijk blijven, en wat het minimumbedrag is voor kaarten.
- [ ] Of 31 minuten nog genoeg marge geeft als het opslaan of de aanvraag traag is.
- [ ] De status na een mislukte Bancontact-betaling, en wat er gebeurt bij betalen rond de eindtijd.
- [ ] Of ongeveer 34 minuten vasthouden aanvaardbaar is bij een drukke verkoop (vraag aan de maintainer).
- [ ] Of de Stripe-flow goed werkt aan de kassa (vraag aan de maintainer).

Wat er precies gebeurt als je een sessie via de API afsluit terwijl iemand betaalt, stond niet in de gelezen docs. Voor
deze opdracht is dat niet nodig, maar zoek het uit voor je sessies vroeger afsluit.

## 8. Later, niet nu bouwen

- **De koper laten kiezen tussen providers.** Laat de server controleren welke providers toegestaan zijn. Iemand mag pas
  wisselen als de vorige betaling definitief afgesloten is, anders kan die twee keer betalen.
- **Sessies vroeger afsluiten**, met een optionele `cancelPayment?`, bijvoorbeeld bij annuleren of drukke verkoop.
  Geef stoelen alleen eerder vrij als het afsluiten gelukt is. Vraag anders eerst de status op.
- **Terugbetalen via de API**, met een optionele `refund?`. Een terugbetaling kan later nog mislukken. Gebruik dus
  `pending`, `done` en `failed`, en verwerk minstens `refund.created`, `refund.updated` en `refund.failed`. De
  restricted key heeft dan extra rechten nodig. Bewaar wat nodig is om de betaling bij Stripe terug te vinden, en zorg
  voor een vaste idempotency key per terugbetaling. `CallbackEvent` verwijst nu alleen naar betalingen, dus breid het
  contract uit.
- **Trage betaalmethodes**, met een eigen vasthoudtijd en verwerking van mislukte betalingen.
- **Andere providers**, zoals Mollie, met één module achter hetzelfde contract.

## 9. Bronnen

- Start: [development](https://docs.stripe.com/development) · [account](https://docs.stripe.com/get-started/account) ·
  [activeren](https://docs.stripe.com/get-started/account/activate) ·
  [sandboxes](https://docs.stripe.com/sandboxes) ·
  [sandbox maken](https://docs.stripe.com/sandboxes/dashboard/manage) ·
  [sandbox-instellingen](https://docs.stripe.com/sandboxes/dashboard/sandbox-settings)
- Sleutels: [keys](https://docs.stripe.com/keys) ·
  [restricted keys](https://docs.stripe.com/keys/restricted-api-keys) ·
  [veilig gebruik](https://docs.stripe.com/keys-best-practices)
- Checkout: [overzicht](https://docs.stripe.com/payments/checkout) ·
  [quickstart](https://docs.stripe.com/checkout/quickstart) ·
  [sessie maken](https://docs.stripe.com/api/checkout/sessions/create) ·
  [statussen](https://docs.stripe.com/api/checkout/sessions/object) ·
  [afhandelen](https://docs.stripe.com/checkout/fulfillment) ·
  [afsluiten](https://docs.stripe.com/api/checkout/sessions/expire)
- Bancontact: [overzicht](https://docs.stripe.com/payments/bancontact) ·
  [met Checkout](https://docs.stripe.com/payments/bancontact/accept-a-payment?payment-ui=checkout) ·
  [methodes aanzetten](https://docs.stripe.com/payments/dashboard-payment-methods)
- Techniek: [webhooks](https://docs.stripe.com/webhooks) ·
  [idempotency](https://docs.stripe.com/api/idempotent_requests) ·
  [API-versies](https://docs.stripe.com/api/versioning) ·
  [stripe-node](https://github.com/stripe/stripe-node) ·
  [CLI](https://docs.stripe.com/stripe-cli) ·
  [`stripe listen`](https://docs.stripe.com/cli/listen)
- Testen en later: [testkaarten](https://docs.stripe.com/testing) ·
  [terugbetalen](https://docs.stripe.com/refunds) ·
  [Stripe Apps (niet nodig)](https://docs.stripe.com/stripe-apps)

## 10. Startprompt voor het volgende model

```text
Lees stripe-handoff.md volledig, en daarna CLAUDE.md, AGENTS.md, docs/README.md, het begin van
docs/08-voortgang.md en docs/02 §2.10. Praat Nederlands met mij.

Bekijk eerst git status en git diff, en behoud alle bestaande wijzigingen. Controleer of de
handoff nog klopt met de code en meld belangrijke verschillen. Bouw daarna alleen fase 1, met
tests. Werk op main, maar commit, push of open nooit een PR. Vraag niet naar API-sleutels: die
vul ik later zelf in het beheerscherm in. Draai aan het eind pnpm check en pnpm build in
nix develop. Meld wat wel en niet getest is, stel een commitbericht voor en stop voor fase 2.
```
