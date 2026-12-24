// Load test, step 1 (scripts/load/README.md): a published event with one big hall, on sale now.
// Goes through the same functions as the API. Prints what scripts/load/run.ts needs.
//   DATABASE_URL=… pnpm exec tsx scripts/load/setup.ts [rows] [seats per row]
// Writes the event and the seats per row to .load-plan.json (git-ignored), for run.ts.
import { rmSync, writeFileSync } from "node:fs";
import { DEFAULT_TIMEZONE } from "@/core/locale";
import { zonedParts, zonedTime } from "@/core/time";
import { db } from "@/db";
import { organization } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { changeEventStatus, createEvent, createPerformance, updateEvent } from "@/modules/events";
import { createTicketType } from "@/modules/events/ticket-types";
import { createVenue } from "@/modules/venues";
import { createSeatingPlan, saveSeatingPlanLayout } from "@/modules/venues/seating-plans";
import { seedDemo } from "@/db/seed-demo";
import { addRowBlock } from "@/seating/edit";
import { fitPlan } from "@/seating/modify";
import { listSeats, newPlanLayout } from "@/seating/layout";

// Gone first: when setting up fails, run.ts must not quietly test the previous (sold) hall.
rmSync(".load-plan.json", { force: true });

const rows = Number(process.argv[2] ?? 40);
const perRow = Number(process.argv[3] ?? 30);

// Refuse to seed a database that does not look like the load-test one (README: lidmaat_load).
const url = process.env.DATABASE_URL ?? "";
if (process.env.NODE_ENV === "production" || !/load/i.test(new URL(url).pathname)) {
  console.error(
    "Refusing: DATABASE_URL does not look like a load-test database (expected a path containing 'load'). See scripts/load/README.md.",
  );
  process.exit(1);
}

// The organization and its first admin, when the database is new.
await seedDemo();
const [org] = await db().select({ timezone: organization.timezone }).from(organization);
const tz = org?.timezone ?? DEFAULT_TIMEZONE;

const stamp = Date.now().toString(36);
const hall = await createVenue({ name: `Load ${stamp}`, address: null, notes: "Load test.", defaultCapacity: null }, SYSTEM_ACTOR);
const plan = await createSeatingPlan(hall.id, "Big hall", SYSTEM_ACTOR);
// fitPlan: a big block would run off the default plan size.
const layout = fitPlan(
  addRowBlock(newPlanLayout(), { rows, count: perRow, curve: "straight", middleAisle: true, numbering: "odd-left" }).layout,
);
await saveSeatingPlanLayout(plan.id, { revision: plan.revision, layout });

const show = await createEvent({ title: { nl: `Loadtest ${stamp}`, en: `Load test ${stamp}` } }, SYSTEM_ACTOR);
await updateEvent(show.id, { slug: `load-${stamp}` }, SYSTEM_ACTOR);
const day = zonedParts(new Date(Date.now() + 30 * 86_400_000), tz).day;
const performance = await createPerformance(
  show.id,
  { startsAt: zonedTime(day, "20:00", tz), venueId: hall.id, seatingPlanId: plan.id },
  SYSTEM_ACTOR,
);
// Free first: a buyer's seats get it without choosing, and the order is confirmed at once (tickets, mail).
const noLimits = { description: {}, minPerOrder: null, maxPerOrder: null, maxPerPerformance: null, requiresAttendeeName: false };
await createTicketType(
  show.id,
  { ...noLimits, name: { nl: "Gratis", en: "Free" }, pricing: "free", priceCents: null, visibility: "public" },
  SYSTEM_ACTOR,
);
await changeEventStatus(show.id, "published", SYSTEM_ACTOR, new Date());

// Each row as runs of seats side by side (the middle aisle splits a row), left to right.
const seats = listSeats(layout).filter((s) => s.groupKind === "row");
const byKey = new Map(seats.map((s) => [s.key, s]));
const runs = seats
  .filter((s) => !s.leftKey || !byKey.has(s.leftKey))
  .map((start) => {
    const run: string[] = [];
    for (let s: (typeof seats)[number] | undefined = start; s; s = s.rightKey ? byKey.get(s.rightKey) : undefined) run.push(s.key);
    return run;
  });
const out = { eventSlug: `load-${stamp}`, performanceSlug: performance.slug, seats: seats.length, runs };
writeFileSync(".load-plan.json", JSON.stringify(out));
console.log(JSON.stringify({ ...out, runs: runs.length }));
process.exit(0);
