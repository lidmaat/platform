import { randomBytes } from "node:crypto";
import { DEFAULT_TIMEZONE } from "@/core/locale";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { nextDay, zonedParts, zonedTime } from "@/core/time";
import { db } from "@/db";
import { event, organization, venue } from "@/db/schema";
import { changeEventStatus, createEvent, createPerformance, updateEvent } from "@/modules/events";
import { createTicketType, type TicketTypeInput } from "@/modules/events";
import { uploadImage } from "@/modules/files";
import { createSeason, seasonForDay } from "@/modules/seasons";
import { completeSetup, isSetUp } from "@/modules/setup";
import { createVenue } from "@/modules/venues";
import { createSeatingPlan, saveSeatingPlanLayout } from "@/modules/venues";
import { addRowBlock } from "@/seating/edit";
import { type Layout, newPlanLayout } from "@/seating/layout";

// Demo data for development and browser tests (`pnpm db:seed`). Goes
// through the same functions as the API, so the same rules and audit trail apply. Safe to
// run again: what already exists is left alone.

export const DEMO_EVENT_SLUG = "demo-peter-pan";
export const DEMO_THEATRE_SLUG = "demo-zaaltheater";
const DEMO_THEATRE_VENUE = "Demoschouwburg";
const DEMO_DRAFT_SLUG = "demo-workshop-improvisatie";
const DEMO_VENUE = "Demozaal";

export type SeedReport = {
  /** Only when the database was empty: the new admin's login. Shown once. */
  admin?: { email: string; password: string };
  created: string[];
  skipped: string[];
};

const addDays = (day: string, days: number) => {
  let d = day;
  for (let i = 0; i < days; i++) d = nextDay(d);
  return d;
};

/** A 16:9 poster to try the main image with (no external files needed). */
async function demoPoster(title: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">
    <rect width="1600" height="900" fill="#0e5a66"/>
    <circle cx="1350" cy="180" r="260" fill="#16808f"/>
    <text x="120" y="520" font-family="sans-serif" font-size="150" font-weight="700" fill="#ffffff">${title}</text>
    <text x="124" y="610" font-family="sans-serif" font-size="56" fill="#cfe7ea">Demo · Lidmaat</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * A theatre plan with rows (design doc 05 §4 needs rows: tables have no neighbours): 8 rows of 14 seats with
 * an aisle in the middle, the Chair style, facing the stage. The front 5 rows are the stalls, the back 3 the balcony.
 */
export function demoTheatreLayout(): Layout {
  const empty: Layout = {
    ...newPlanLayout(),
    seatStyle: "chair",
    zones: [
      { key: "stalls", name: { nl: "Parterre", en: "Stalls" }, color: "#b45309" },
      { key: "balcony", name: { nl: "Balkon", en: "Balcony" }, color: "#0e7490" },
    ],
  };
  const { layout } = addRowBlock(empty, { rows: 8, count: 14, curve: "straight", middleAisle: true, numbering: "odd-left" });
  // Rows are laid out in order from the stage: the last three get the balcony zone.
  const rows = layout.sections.flatMap((section) => section.groups).filter((group) => group.kind === "row");
  for (const row of rows.slice(5)) for (const seat of row.seats) seat.zone = "balcony";
  return layout;
}

const noLimits = { description: {}, minPerOrder: null, maxPerOrder: null, maxPerPerformance: null, requiresAttendeeName: false };

const description = (text: string) => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Over de voorstelling" }] },
    { type: "paragraph", content: [{ type: "text", text }] },
    {
      type: "bulletList",
      content: ["Duur: ongeveer 90 minuten", "Vanaf 6 jaar", "Rolstoeltoegankelijk"].map((item) => ({
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: item }] }],
      })),
    },
  ],
});

export async function seedDemo(now = new Date()): Promise<SeedReport> {
  const report: SeedReport = { created: [], skipped: [] };

  if (!(await isSetUp())) {
    const password = randomBytes(12).toString("base64url");
    const email = "admin@lidmaat.test";
    await completeSetup({
      organizationName: "Toneelgroep Demo vzw",
      defaultLocale: "nl",
      enabledLocales: ["nl", "en"],
      admin: { name: "Demo Beheerder", email, password },
      ip: null,
    });
    report.admin = { email, password };
    report.created.push("organisatie + beheerder");
  }
  const [org] = await db().select({ timezone: organization.timezone }).from(organization).limit(1);
  const tz = org?.timezone ?? DEFAULT_TIMEZONE;
  const today = zonedParts(now, tz).day;

  // Season: the one running today, or a school year around today.
  let season = await seasonForDay(today);
  if (!season) {
    const year = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 9 ? 1 : 0);
    try {
      season = await createSeason(
        {
          name: { nl: `Seizoen ${year}–${year + 1}`, en: `Season ${year}–${year + 1}` },
          startsOn: `${year}-09-01`,
          endsOn: `${year + 1}-08-31`,
        },
        SYSTEM_ACTOR,
      );
      report.created.push("seizoen");
    } catch {
      report.skipped.push("seizoen (overlapt met een bestaand)");
    }
  } else report.skipped.push("seizoen");

  let [hall] = await db().select({ id: venue.id }).from(venue).where(eq(venue.name, DEMO_VENUE));
  if (!hall) {
    hall = await createVenue(
      {
        name: DEMO_VENUE,
        address: { street: "Kerkstraat 1", postalCode: "9000", city: "Gent", country: "BE" },
        notes: "Demodata: sleutel bij de conciërge.",
        defaultCapacity: 120,
      },
      SYSTEM_ACTOR,
    );
    report.created.push("zaal");
  } else report.skipped.push("zaal");

  // A published show in a theatre with a seating plan of rows: for trying seat picking, the live map
  // and "no single seats". Added on its own, so a database that has the other demo events gets it too.
  const seedTheatre = async () => {
    const [done] = await db().select({ id: event.id }).from(event).where(eq(event.slug, DEMO_THEATRE_SLUG));
    if (done) {
      report.skipped.push("zaaltheater-evenement");
      return;
    }
    let [theatre] = await db().select({ id: venue.id }).from(venue).where(eq(venue.name, DEMO_THEATRE_VENUE));
    if (!theatre) {
      theatre = await createVenue(
        {
          name: DEMO_THEATRE_VENUE,
          address: { street: "Theaterplein 2", postalCode: "9000", city: "Gent", country: "BE" },
          notes: "Demodata.",
          defaultCapacity: null,
        },
        SYSTEM_ACTOR,
      );
    }
    const plan = await createSeatingPlan(theatre.id, "Zaal met rijen", SYSTEM_ACTOR);
    await saveSeatingPlanLayout(plan.id, { revision: plan.revision, layout: demoTheatreLayout() });
    const show = await createEvent(
      { title: { nl: "Het Zaaltheater", en: "The Theatre Show" }, seasonId: season?.id ?? null },
      SYSTEM_ACTOR,
    );
    await updateEvent(
      show.id,
      {
        slug: DEMO_THEATRE_SLUG,
        subtitle: { nl: "Met genummerde plaatsen", en: "With numbered seats" },
        description: {
          nl: description(
            "Demo-evenement met een zaalplan van rijen: kies je plaatsen, probeer het live zaalplan en de regel geen losse plaatsen.",
          ),
          en: description("Demo event with a seating plan of rows: pick your seats, try the live map and the no-single-seats rule."),
        },
      },
      SYSTEM_ACTOR,
    );
    const start = addDays(today, 40);
    for (const [day, time] of [
      [start, "20:00"],
      [nextDay(start), "20:00"],
    ] as const) {
      await createPerformance(show.id, { startsAt: zonedTime(day, time, tz), venueId: theatre.id, seatingPlanId: plan.id }, SYSTEM_ACTOR);
    }
    // After the performances: the plan's zones are what a ticket type can have prices in.
    await createTicketType(
      show.id,
      {
        ...noLimits,
        name: { nl: "Volwassene", en: "Adult" },
        pricing: "fixed",
        priceCents: 1500,
        zonePrices: { balcony: 1000 },
        visibility: "public",
      },
      SYSTEM_ACTOR,
    );
    await createTicketType(
      show.id,
      { ...noLimits, name: { nl: "Kind -12", en: "Child under 12" }, pricing: "fixed", priceCents: 800, visibility: "public" },
      SYSTEM_ACTOR,
    );
    await changeEventStatus(show.id, "published", SYSTEM_ACTOR, now);
    report.created.push("zaaltheater-evenement (zaalplan met 8 rijen, 2 zones, 2 voorstellingen)");
  };

  const [existing] = await db().select({ id: event.id }).from(event).where(eq(event.slug, DEMO_EVENT_SLUG));
  if (existing) {
    report.skipped.push("demo-evenementen");
    await seedTheatre();
    return report;
  }

  // The published demo: three performances a month from now.
  const show = await createEvent({ title: { nl: "Peter Pan", en: "Peter Pan" }, seasonId: season?.id ?? null }, SYSTEM_ACTOR);
  const poster = await uploadImage({ data: await demoPoster("Peter Pan"), filename: "peter-pan.png", purpose: "image", userId: null });
  await updateEvent(
    show.id,
    {
      slug: DEMO_EVENT_SLUG,
      subtitle: { nl: "Een familievoorstelling", en: "A family show" },
      imageFileId: poster.id,
      description: {
        nl: description("Een vrolijke musical over de jongen die nooit groot wilde worden. Dit is een demo-evenement."),
        en: description("A cheerful musical about the boy who never wanted to grow up. This is a demo event."),
      },
    },
    SYSTEM_ACTOR,
  );
  const first = addDays(today, 35);
  for (const [day, time, label] of [
    [first, "20:00", { nl: "Première", en: "Premiere" }],
    [nextDay(first), "20:00", {}],
    [addDays(first, 2), "15:00", { nl: "Matinee", en: "Matinee" }],
  ] as const) {
    await createPerformance(
      show.id,
      {
        startsAt: zonedTime(day, time, tz),
        doorsOpenAt: zonedTime(day, time === "15:00" ? "14:30" : "19:30", tz),
        venueId: hall.id,
        label,
      },
      SYSTEM_ACTOR,
    );
  }
  const ticketTypes: TicketTypeInput[] = [
    { ...noLimits, name: { nl: "Volwassene", en: "Adult" }, pricing: "fixed", priceCents: 1250, visibility: "public" },
    {
      ...noLimits,
      name: { nl: "Kind -12", en: "Child under 12" },
      description: { nl: "Tot en met 11 jaar", en: "Up to 11 years" },
      pricing: "fixed",
      priceCents: 800,
      visibility: "public",
    },
    {
      ...noLimits,
      name: { nl: "Vrijkaart", en: "Free ticket" },
      pricing: "free",
      priceCents: null,
      visibility: "box_office_only",
      maxPerPerformance: 20,
    },
  ];
  for (const tt of ticketTypes) await createTicketType(show.id, tt, SYSTEM_ACTOR);
  await changeEventStatus(show.id, "published", SYSTEM_ACTOR, now);
  report.created.push("gepubliceerd evenement (3 voorstellingen, 3 tarieven)");

  // A draft next to it, with one free performance and nothing else yet.
  const draft = await createEvent(
    { title: { nl: "Workshop improvisatie", en: "Improv workshop" }, seasonId: season?.id ?? null },
    SYSTEM_ACTOR,
  );
  await updateEvent(draft.id, { slug: DEMO_DRAFT_SLUG }, SYSTEM_ACTOR);
  await createPerformance(draft.id, { startsAt: zonedTime(addDays(today, 50), "19:30", tz), venueId: hall.id, capacity: 20 }, SYSTEM_ACTOR);
  report.created.push("concept-evenement");

  await seedTheatre();
  return report;
}
