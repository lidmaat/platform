// The rules of discounts: when one counts, and what it takes off which ticket. What they are given (the tickets of a basket or
// a sale, how often a discount was used) is read in src/modules/orders/discounts.ts, which every price goes through.

export const DISCOUNT_KINDS = ["percentage", "amount"] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/** Letters, digits, - and _, as `normalizeCode` leaves them. */
export const DISCOUNT_CODE = /^[A-Z0-9_-]{3,30}$/;
export const MAX_DISCOUNT_CODE_LENGTH = 30;

/** Capitals and spaces around it do not matter to who types a code. */
export const normalizeCode = (code: string): string => code.trim().toUpperCase();

export type DiscountRule = {
  id: string;
  kind: DiscountKind;
  /** A whole percentage, or cents off every ticket. */
  value: number;
  /** Counts together with the other discounts that may; else it is alone on its order. */
  combinable: boolean;
  /** For everything, or only for what is in `targetIds`: events, subscriptions and ticket types. */
  allTickets: boolean;
  targetIds: readonly string[];
  /** Conditions on the tickets the discount is for. */
  minTickets: number | null;
  minDates: number | null;
  /** So many tickets of an order get it, the dearest first. */
  maxTicketsPerOrder: number | null;
  /** Orders, however many tickets are in them. */
  maxUses: number | null;
  validFrom: Date | null;
  validUntil: Date | null;
};

/** Tickets of one price in an order; a seat of a subscription is one ticket for all its dates. */
export type DiscountTicket = {
  /** What it belongs to: its event or subscription, and its ticket type. */
  targetIds: readonly string[];
  performanceIds: readonly string[];
  /** The price of one: a family ticket is one ticket with one price, for `persons` people. */
  unitCents: number;
  quantity: number;
  persons?: number;
};

/** Why a discount does not count; `min_tickets` and `min_dates` say how many it takes. */
export type DiscountProblem = "not_yet" | "over" | "used_up" | "other_tickets" | `min_tickets:${number}` | `min_dates:${number}`;

const isFor = (rule: DiscountRule, ticket: DiscountTicket) => rule.allTickets || ticket.targetIds.some((id) => rule.targetIds.includes(id));

/** Why this discount does not count for these tickets, or null when it does. `uses`: the orders that already have it. */
export function discountProblem(rule: DiscountRule, tickets: readonly DiscountTicket[], uses: number, now: Date): DiscountProblem | null {
  if (rule.validFrom && now < rule.validFrom) return "not_yet";
  if (rule.validUntil && now >= rule.validUntil) return "over";
  if (rule.maxUses !== null && uses >= rule.maxUses) return "used_up";
  const own = tickets.filter((t) => isFor(rule, t));
  if (own.length === 0) return "other_tickets";
  if (rule.minTickets !== null && own.reduce((sum, t) => sum + t.quantity * (t.persons ?? 1), 0) < rule.minTickets)
    return `min_tickets:${rule.minTickets}`;
  if (rule.minDates !== null && new Set(own.flatMap((t) => t.performanceIds)).size < rule.minDates) return `min_dates:${rule.minDates}`;
  return null;
}

/** What one discount takes off each of `singles`: tickets one by one, the dearest first. */
function savings(rule: DiscountRule, singles: readonly DiscountTicket[]): number[] {
  let left = rule.maxTicketsPerOrder ?? Infinity;
  return singles.map((ticket) => {
    if (left === 0 || !isFor(rule, ticket)) return 0;
    left--;
    return rule.kind === "percentage" ? Math.round((ticket.unitCents * rule.value) / 100) : Math.min(rule.value, ticket.unitCents);
  });
}

export type ChosenDiscounts = { applied: { id: string; amountCents: number }[]; perItem: number[] };

/**
 * The discounts an order gets, out of those that count for it: all that combine together, or the single other one that saves
 * more. Each is worked out on the full price; together they never take off more than a ticket costs.
 */
export function chooseDiscounts(rules: readonly DiscountRule[], tickets: readonly DiscountTicket[]): ChosenDiscounts {
  const singles = tickets
    .flatMap((ticket, item) => Array.from({ length: ticket.quantity }, () => ({ ticket, item })))
    .sort((a, b) => b.ticket.unitCents - a.ticket.unitCents);
  const together = (set: readonly DiscountRule[]): ChosenDiscounts & { total: number } => {
    const left = singles.map((s) => s.ticket.unitCents);
    const perItem = tickets.map(() => 0);
    const applied: ChosenDiscounts["applied"] = [];
    for (const rule of set) {
      let amountCents = 0;
      savings(
        rule,
        singles.map((s) => s.ticket),
      ).forEach((wanted, i) => {
        const off = Math.min(wanted, left[i]!);
        left[i]! -= off;
        perItem[singles[i]!.item]! += off;
        amountCents += off;
      });
      if (amountCents > 0) applied.push({ id: rule.id, amountCents });
    }
    return { applied, perItem, total: applied.reduce((sum, a) => sum + a.amountCents, 0) };
  };
  const options = [together(rules.filter((r) => r.combinable)), ...rules.filter((r) => !r.combinable).map((r) => together([r]))];
  const { applied, perItem } = options.reduce((best, option) => (option.total > best.total ? option : best));
  return { applied, perItem };
}
