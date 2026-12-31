"use client";

import { useCallback, useState } from "react";
import { useLocale } from "next-intl";
import { type Problem } from "@/core/errors";
import { resolveText } from "@/core/text";
import { apiRequest, settle } from "@/lib/api-client";
import { formatSeat, formatTicketType } from "./format";
import { type ApiScanResult, hasTicket, type OrderExtra, orderExtras, type ScanSearchHit } from "./scan-core";
import { type ScanSession } from "./use-scan-session";

// The scanned order in the scan mode (scan-mode.tsx): its tickets, to let the others in at the door, and its extras, to hand out.

type ScanResult = NonNullable<ScanSession["scanResult"]>;

type GroupMember = {
  /** The ticket. */
  id: string;
  name: string;
  ticketType: string;
  seat: string | null;
  /** When it was let in (ISO), null while not. */
  checkedInAt: string | null;
  /** Why it was not let in from here, null when it was not tried or went in. */
  refused: ApiScanResult["result"] | null;
  /** The code to send to POST /scan; null for the scanned ticket itself. */
  code: string | null;
  /** The ticket that was just scanned. */
  current: boolean;
  /** Cancelled tickets stay in the list but can't be let in. */
  cancelled: boolean;
};

export type OrderGroup = {
  members: GroupMember[];
  /** Valid tickets of the order that are not in yet. */
  pending: GroupMember[];
  /** Its extras: not let in, so not in the counts above, and handed out one by one. */
  extras: OrderExtra[];
  checkedInCount: number;
  busy: boolean;
  error: Problem | null;
  /** Lets the given tickets in, or hands out an extra: one POST /scan each (the same as scanning them). */
  checkIn: (items: { id: string; code: string | null }[]) => Promise<void>;
};

type LocalGroupState = {
  sequence: number;
  checked: Record<string, string>;
  refused: Record<string, ApiScanResult["result"]>;
  busy: boolean;
  error: Problem | null;
};

/**
 * The tickets of the scanned ticket's order, with what was let in from this screen. The local part belongs to one
 * result (its `sequence`): a new scan starts from the server's answer again.
 */
export function useOrderGroup(
  result: ScanResult | null,
  related: ScanSearchHit[],
  performanceId: string | null,
  updateCounts: ScanSession["updateCounts"],
): OrderGroup {
  const locale = useLocale();
  const [local, setLocal] = useState<LocalGroupState>({ sequence: -1, checked: {}, refused: {}, busy: false, error: null });
  const sequence = result?.sequence ?? -1;
  const mine = local.sequence === sequence ? local : { sequence, checked: {}, refused: {}, busy: false, error: null };

  const members: GroupMember[] = [];
  const outcome = result?.outcome;
  if (outcome && hasTicket(outcome) && outcome.ticket) {
    const { ticket } = outcome;
    const scannedIn =
      outcome.result === "ok"
        ? outcome.checkedInAt
        : outcome.result === "duplicate" || outcome.result === "reentry"
          ? outcome.firstCheckedIn.at
          : null;
    members.push({
      id: ticket.ticketId,
      name: ticket.attendeeName,
      ticketType: formatTicketType(ticket.ticketTypeName, locale),
      seat: ticket.seat ? formatSeat(ticket.seat) : null,
      checkedInAt: scannedIn,
      refused: null,
      code: null,
      current: true,
      cancelled: outcome.result === "cancelled",
    });
    // Only this order: the search matches order numbers that merely contain the text too.
    for (const hit of related) {
      // An extra is handed out with its own code, not let in.
      if (hit.isExtra || hit.orderNumber !== ticket.orderNumber || hit.ticketId === ticket.ticketId) continue;
      members.push({
        id: hit.ticketId,
        name: hit.attendeeName,
        ticketType: resolveText(hit.ticketTypeName, locale, locale),
        seat: hit.seat ? formatSeat(hit.seat) : null,
        checkedInAt: mine.checked[hit.ticketId] ?? (hit.checkedInAt ? String(hit.checkedInAt) : null),
        refused: mine.refused[hit.ticketId] ?? null,
        code: hit.code,
        current: false,
        cancelled: hit.status !== "valid",
      });
    }
  }
  // Only when the scanned ticket itself may go in does the rest of its order make sense to let in.
  const canLetOthersIn = outcome?.result === "ok" || outcome?.result === "duplicate" || outcome?.result === "reentry";
  const pending = canLetOthersIn ? members.filter((m) => !m.current && !m.cancelled && m.checkedInAt === null) : [];

  const checkIn = useCallback(
    async (items: { id: string; code: string | null }[]) => {
      if (!performanceId) return;
      setLocal((prev) => ({ ...(prev.sequence === sequence ? prev : { sequence, checked: {}, refused: {} }), busy: true, error: null }));
      for (const { id, code } of items) {
        if (!code) continue;
        const answer = await settle(() =>
          apiRequest("POST", "/scan", { body: { code, performanceId, scannedAt: new Date().toISOString() } }),
        );
        if (!answer.ok) {
          setLocal((prev) => (prev.sequence === sequence ? { ...prev, busy: false, error: answer.problem } : prev));
          return;
        }
        const o = answer.data;
        const at =
          o.result === "ok"
            ? o.checkedInAt
            : o.result === "duplicate" || o.result === "reentry"
              ? o.firstCheckedIn.at
              : o.result === "extra_ok"
                ? o.handedOutAt
                : o.result === "extra_duplicate"
                  ? o.handedOut.at
                  : null;
        setLocal((prev) =>
          prev.sequence !== sequence
            ? prev
            : at
              ? { ...prev, checked: { ...prev.checked, [id]: at } }
              : { ...prev, refused: { ...prev.refused, [id]: o.result } },
        );
        if (hasTicket(o) && o.counts) updateCounts(sequence, o.counts);
      }
      setLocal((prev) => (prev.sequence === sequence ? { ...prev, busy: false } : prev));
    },
    [performanceId, sequence, updateCounts],
  );

  return {
    members,
    pending,
    extras: outcome ? orderExtras(outcome, related, mine.checked) : [],
    checkedInCount: members.filter((m) => m.checkedInAt !== null).length,
    busy: mine.busy,
    error: mine.error,
    checkIn,
  };
}
