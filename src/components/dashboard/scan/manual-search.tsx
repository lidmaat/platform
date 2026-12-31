"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SearchIcon } from "lucide-react";
import { type Problem } from "@/core/errors";
import { apiRequest, settle } from "@/lib/api-client";
import { useProblemText } from "@/lib/forms";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatSeat, formatTicketType } from "./format";
import { type ScanSearchHit } from "./scan-core";

// The manual search at the door (design doc 12 M5.3): for a ticket the camera cannot read, a phone without a camera, or
// someone who cannot use the camera. Part of a name, the order number or the ticket code; a tap scans that ticket.

/** Shorter text finds too much to be of use. */
const MIN_SEARCH_LENGTH = 2;
/** How long typing has to pause before the search goes out. */
const SEARCH_DELAY_MS = 250;

type Found = { q: string; hits: ScanSearchHit[] } | { q: string; problem: Problem };

export function ManualSearch({ performanceId, onPick }: { performanceId: string | null; onPick: (code: string) => void }) {
  const t = useTranslations("scan");
  const locale = useLocale();
  const problemText = useProblemText();
  const inputId = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  // Only the answer to the newest search counts: a slow one for older text must not replace it.
  const latest = useRef(0);

  const text = q.trim();
  const searching = performanceId !== null && text.length >= MIN_SEARCH_LENGTH;

  useEffect(() => {
    if (!searching) return;
    const request = ++latest.current;
    const timer = setTimeout(() => {
      void settle(() => apiRequest("GET", "/scan/performances/{id}/search", { params: { id: performanceId }, query: { q: text } })).then(
        (result) => {
          if (request !== latest.current) return;
          setFound(result.ok ? { q: text, hits: result.data } : { q: text, problem: result.problem });
        },
      );
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searching, performanceId, text]);

  // What the list shows: only an answer for the text in the field.
  const current = searching && found?.q === text ? found : null;
  const hits = current && "hits" in current ? current.hits : null;

  function pick(hit: ScanSearchHit) {
    onPick(hit.code);
    setQ("");
    setFound(null);
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className="mx-auto w-full max-w-2xl space-y-2">
      <h2 id={`${inputId}-title`} className="sr-only">
        {t("manualTitle")}
      </h2>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          // Enter with exactly one ticket found scans it: a typed code is one keystroke away.
          const [only, ...more] = hits ?? [];
          if (only && more.length === 0) pick(only);
        }}
        className="space-y-1.5"
      >
        <Label htmlFor={inputId}>{t("manualLabel")}</Label>
        <div className="relative">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={inputId}
            type="search"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder={t("manualPlaceholder")}
            disabled={performanceId === null}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={100}
            className="h-11 pl-9 text-base"
          />
        </div>
      </form>

      {/* Read to a screen reader once the answer is in: how many were found, or why none could be. */}
      <p role="status" className="text-sm text-muted-foreground">
        {searching && !current && t("searching")}
        {current && "problem" in current && t("scanFailed", { reason: problemText(current.problem) })}
        {hits && (hits.length === 0 ? t("noResults") : t("manualHits", { count: hits.length }))}
      </p>

      {hits && hits.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {hits.map((hit) => (
            <li key={hit.ticketId}>
              <button
                type="button"
                onClick={() => pick(hit)}
                className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0">
                  <span className="block font-semibold">{hit.attendeeName}</span>
                  <span className="block text-sm text-muted-foreground">
                    {formatTicketType(hit.ticketTypeName, locale)}
                    {hit.isExtra && ` (${t("extra")})`} – {hit.orderNumber}
                    {hit.seat && ` – ${formatSeat(hit.seat)}`}
                  </span>
                </span>
                <span className="shrink-0 text-sm text-muted-foreground">
                  {hit.status === "cancelled"
                    ? t("cancelled")
                    : hit.checkedInAt
                      ? t(hit.isExtra ? "handedOut" : "relatedIn")
                      : t("manualScan")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
