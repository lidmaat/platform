// What a buyer filled in at the checkout, kept for this tab: after a reload, or when the time ran out and they chose
// again, the form is filled in. Gone once the order is placed (or the tab is closed).

const KEY = "lidmaat.checkout";

export type CheckoutDraft = {
  /** The buyer's own details: the only part that also counts for another event. */
  buyer: Record<string, string>;
  /** The names on the tickets, in the order of the form: the id of the field and what is in it. */
  names: [string, string][];
  /** The ticket type per seat, when the buyer chose one. */
  rates: Record<string, string>;
  /** How many of each extra. */
  extras: Record<string, number>;
};

const EMPTY: CheckoutDraft = { buyer: {}, names: [], rates: {}, extras: {} };

/** `page`: the event or subscription the checkout is of. */
export function readDraft(page: string): CheckoutDraft {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Partial<CheckoutDraft> & { page?: string };
    const { page: of, ...draft } = kept;
    return of === page ? { ...EMPTY, ...draft } : { ...EMPTY, buyer: draft.buyer ?? {} };
  } catch {
    return EMPTY;
  }
}

export function saveDraft(page: string, part: Partial<CheckoutDraft>) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...readDraft(page), ...part, page }));
  } catch {
    // Storage may be off (private window): the form still works, it only forgets.
  }
}

export function clearDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}

/** The name for each field: its own, else one of a ticket that is not there any more (the buyer had to choose other seats). */
export function restoreNames(fields: readonly string[], names: CheckoutDraft["names"]): Record<string, string> {
  const own = new Map(names.filter(([, name]) => name));
  const left = [...own].flatMap(([field, name]) => (fields.includes(field) ? [] : [name]));
  return Object.fromEntries(
    fields.flatMap((field) => {
      const name = own.get(field) ?? left.shift();
      return name ? [[field, name]] : [];
    }),
  );
}

/** The chosen rates, only as a whole: a family ticket needs all its seats, so part of a choice may not be possible. */
export function restoreRates(
  seats: readonly string[],
  rates: CheckoutDraft["rates"],
  sells: (seat: string, ticketTypeId: string) => boolean,
): CheckoutDraft["rates"] {
  const same = seats.length === Object.keys(rates).length && seats.every((seat) => rates[seat] && sells(seat, rates[seat]));
  return same ? rates : {};
}

/** The chosen extras that are still for sale, no more than there are left. */
export const restoreExtras = (extras: readonly { id: string; left: number | null }[], chosen: CheckoutDraft["extras"]) =>
  Object.fromEntries(
    extras.flatMap(({ id, left }) => {
      const quantity = Math.min(chosen[id] ?? 0, left ?? Infinity);
      return quantity > 0 ? [[id, quantity]] : [];
    }),
  );
