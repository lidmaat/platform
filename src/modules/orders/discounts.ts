import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import { chooseDiscounts, discountProblem, type DiscountProblem, type DiscountTicket, normalizeCode } from "@/core/discounts";
import { DomainError } from "@/core/errors";
import { splitCents } from "@/core/money";
import { type LocalizedText } from "@/core/text";
import { type Reader, type Tx } from "@/db";
import { discount, orderDiscount, ticketType } from "@/db/schema";
import { discountUses, targetsOf } from "@/modules/discounts";
import { passDatesOfTypes } from "@/modules/events/places";

// What an order costs with its discounts: the one place where basket, checkout and box office get their total from.

export type PricedLine = {
  performanceId: string;
  ticketTypeId: string;
  seatKey: string | null;
  /** The seats of one family ticket have the same number; each has its share as `unit`. */
  family?: number | null;
  unit: number;
  /** Tickets with this price: of a family ticket without seats the families, not the people. */
  quantity: number;
};

/** What became of the code the buyer typed. `not_better`: it counts, but other discounts take off as much or more. */
export type CodeResult = "applied" | "not_better" | "not_found" | DiscountProblem;

export type AppliedDiscount = { discountId: string; name: LocalizedText; code: string | null; amountCents: number };

export type OrderPrice = {
  subtotalCents: number;
  totalCents: number;
  discounts: AppliedDiscount[];
  /** Null when no code was typed. */
  code: CodeResult | null;
  /** The part of the discount on each line, in the order they came in. */
  perLine: number[];
};

/**
 * The lines as the tickets a discount looks at, each with the lines it is made of: a seat of a subscription is one ticket,
 * with a line per date, and so are the seats of a family ticket.
 */
async function ticketsOf(q: Reader, lines: readonly PricedLine[]): Promise<{ ticket: DiscountTicket; lines: number[] }[]> {
  const typeIds = [...new Set(lines.map((l) => l.ticketTypeId))];
  const types = new Map(
    (
      await q
        .select({ id: ticketType.id, eventId: ticketType.eventId, subscriptionId: ticketType.subscriptionId, persons: ticketType.persons })
        .from(ticketType)
        .where(inArray(ticketType.id, typeIds))
    ).map((t) => [t.id, t]),
  );
  const passes = await passDatesOfTypes(q, typeIds);
  const groups = Map.groupBy(
    lines.map((_, i) => i),
    (i) => {
      const line = lines[i]!;
      if (line.family != null) return `family/${line.family}`;
      return types.get(line.ticketTypeId)!.subscriptionId ? `${line.ticketTypeId}/${line.seatKey}` : String(i);
    },
  );
  return [...groups.values()].map((own) => {
    const line = lines[own[0]!]!;
    const type = types.get(line.ticketTypeId)!;
    const pass = passes.get(line.ticketTypeId)?.filter((d) => d.status === "scheduled");
    return {
      lines: own,
      ticket: {
        targetIds: [(type.subscriptionId ?? type.eventId)!, line.ticketTypeId],
        performanceIds: pass?.map((d) => d.performanceId) ?? own.map((i) => lines[i]!.performanceId),
        unitCents: own.reduce((sum, i) => sum + lines[i]!.unit, 0),
        quantity: line.quantity,
        persons: type.persons,
      },
    };
  });
}

/**
 * The price of these lines with the discounts that count for them now. `placing`: an order is being made with it, so whoever
 * else uses up the same discount waits here (take every other lock first), and the caller saves it with `saveDiscounts`.
 * `extrasCents`: what the extras cost, which no discount counts for.
 */
export async function priceOrder(
  q: Reader,
  lines: readonly PricedLine[],
  typed: string | null | undefined,
  now: Date,
  { placing = false, extrasCents = 0 }: { placing?: boolean; extrasCents?: number } = {},
): Promise<OrderPrice> {
  const subtotalCents = lines.reduce((sum, l) => sum + l.unit * l.quantity, extrasCents);
  const wanted = typed?.trim() ? normalizeCode(typed) : null;
  const inUse = (more?: SQL) =>
    q
      .select()
      .from(discount)
      .where(and(eq(discount.active, true), or(isNull(discount.code), wanted ? eq(discount.code, wanted) : undefined), more))
      .orderBy(asc(discount.id));
  // Those with a maximum are counted one order at a time; the others only may not be deleted before the order points at them.
  const rows = placing
    ? [...(await inUse(isNotNull(discount.maxUses)).for("update")), ...(await inUse(isNull(discount.maxUses)).for("key share"))].sort(
        (a, b) => (a.id < b.id ? -1 : 1),
      )
    : await inUse();

  const typedRow = wanted ? rows.find((r) => r.code === wanted) : undefined;
  const none = { subtotalCents, totalCents: subtotalCents, discounts: [], perLine: lines.map(() => 0) };
  if (rows.length === 0 || lines.length === 0) return { ...none, code: wanted ? (typedRow ? "other_tickets" : "not_found") : null };

  const uses = await discountUses(
    q,
    rows.filter((r) => r.maxUses !== null).map((r) => r.id),
  );
  const targets = await targetsOf(
    q,
    rows.map((r) => r.id),
  );
  const tickets = await ticketsOf(q, lines);
  const checked = rows.map((row) => {
    const own = targets.get(row.id);
    const rule = { ...row, targetIds: own ? [...own.eventIds, ...own.subscriptionIds, ...own.ticketTypeIds] : [] };
    const problem = discountProblem(
      rule,
      tickets.map((t) => t.ticket),
      uses.get(row.id) ?? 0,
      now,
    );
    return { row, rule, problem };
  });
  const { applied, perItem } = chooseDiscounts(
    checked.filter((c) => c.problem === null).map((c) => c.rule),
    tickets.map((t) => t.ticket),
  );

  const perLine = none.perLine;
  tickets.forEach((t, i) => splitCents(perItem[i]!, t.lines.length).forEach((cents, d) => (perLine[t.lines[d]!] = cents)));
  const discounts = applied.map((a) => {
    const row = rows.find((r) => r.id === a.id)!;
    return { discountId: row.id, name: row.name, code: row.code, amountCents: a.amountCents };
  });
  const code = !wanted
    ? null
    : !typedRow
      ? "not_found"
      : (checked.find((c) => c.row === typedRow)!.problem ??
        (discounts.some((d) => d.discountId === typedRow.id) ? "applied" : "not_better"));
  return { subtotalCents, totalCents: subtotalCents - perLine.reduce((sum, c) => sum + c, 0), discounts, code, perLine };
}

/** The buyer placed the order with a code that does not count (any more): they hear it instead of paying more. */
export function refuseBadCode(price: OrderPrice) {
  if (price.code !== null && price.code !== "applied" && price.code !== "not_better")
    throw new DomainError("discount_code_rejected", [{ path: "discountCode", message: price.code }]);
}

/** A price may have changed since the buyer (or who is at the desk) saw the total: it is never charged silently. */
export function refuseOtherTotal(expectedTotalCents: number | undefined, price: OrderPrice) {
  if (expectedTotalCents !== undefined && expectedTotalCents !== price.totalCents)
    throw new DomainError("price_changed", [{ path: "totalCents", message: String(price.totalCents) }]);
}

export async function saveDiscounts(tx: Tx, orderId: string, price: OrderPrice) {
  if (price.discounts.length > 0) await tx.insert(orderDiscount).values(price.discounts.map((d) => ({ orderId, ...d })));
}

/** What a placed order got, as its pages show it. */
export const discountsOfOrder = (q: Reader, orderId: string) =>
  q
    .select({ name: orderDiscount.name, code: orderDiscount.code, amountCents: orderDiscount.amountCents })
    .from(orderDiscount)
    .where(eq(orderDiscount.orderId, orderId))
    .orderBy(asc(orderDiscount.id));
