"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { useRoomStream } from "@/lib/live";
import { cn } from "@/lib/utils";

// The demo is not in the OpenAPI document (src/api/routes/realtime.ts), so no apiRequest here.
type Hall = { rows: number; perRow: number; taken: string[] };
type Change = { seat: string; taken: boolean; at: Date };

/** The demo hall, kept live: every change anyone makes arrives through the event stream. */
export function LiveSeats() {
  const t = useTranslations("realtimeTest");
  const format = useFormatter();
  const [hall, setHall] = useState<{ rows: number; perRow: number; taken: ReadonlySet<string> } | null>(null);
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [changes, setChanges] = useState<Change[]>([]);

  const reload = async () => {
    const res = await fetch("/api/v1/realtime/demo").catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as Hall;
    setHall({ ...data, taken: new Set(data.taken) });
  };
  // "ready" comes on every (re)connect, so the state is reloaded then and nothing published in
  // between is missed.
  useRoomStream("demo", {
    onConnect: () => {
      setConnection("live");
      void reload();
    },
    onMessage: (data) => {
      const change = JSON.parse(data) as { seat: string; taken: boolean };
      setHall((h) => {
        if (!h) return h;
        const taken = new Set(h.taken);
        if (change.taken) taken.add(change.seat);
        else taken.delete(change.seat);
        return { ...h, taken };
      });
      setChanges((list) => [{ ...change, at: new Date() }, ...list].slice(0, 8));
    },
    onError: () => setConnection("offline"),
  });

  // No local change: the seat turns when the event comes back, like for everyone else.
  const toggle = (seat: string) =>
    void fetch(`/api/v1/realtime/demo/seats/${encodeURIComponent(seat)}`, { method: "POST" }).catch(() => {});

  return (
    <div className="space-y-6">
      <p role="status" className="flex items-center gap-2 text-sm">
        <span
          className={cn(
            "size-2.5 rounded-full",
            connection === "live" ? "bg-success" : connection === "offline" ? "bg-destructive" : "bg-muted-foreground",
          )}
          aria-hidden
        />
        {t(`connection.${connection}`)}
      </p>
      {hall && (
        <div className="space-y-2" role="group" aria-label={t("hall")}>
          {Array.from({ length: hall.rows }, (_, r) => {
            const row = String.fromCharCode(65 + r);
            return (
              <div key={row} className="flex items-center gap-2">
                <span className="w-5 text-sm text-muted-foreground">{row}</span>
                {Array.from({ length: hall.perRow }, (_, i) => {
                  const seat = `${row}${i + 1}`;
                  const taken = hall.taken.has(seat);
                  return (
                    <button
                      key={seat}
                      type="button"
                      aria-pressed={taken}
                      aria-label={t("seat", { seat })}
                      onClick={() => toggle(seat)}
                      className={cn(
                        "size-9 rounded-full text-xs font-semibold transition-colors",
                        taken ? "bg-brand text-white" : "border border-border bg-card text-foreground hover:bg-brand-tint",
                      )}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      <div className="space-y-2">
        <h2 className="text-sm font-medium">{t("changes")}</h2>
        {changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noChanges")}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {changes.map((c, i) => (
              <li key={i} className="tabular-nums">
                {format.dateTime(c.at, { timeStyle: "medium" })} · {t(c.taken ? "taken" : "freed", { seat: c.seat })}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
