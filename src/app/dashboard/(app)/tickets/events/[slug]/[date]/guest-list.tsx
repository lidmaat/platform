"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTES } from "@/core/constants";
import { type HallTicket } from "./hall-map";
import { useLiveRoom } from "./use-live";

// Who is coming to one date (design doc 05 §7): search, and "not in yet" for at the door. Follows the date live.

export function GuestList({ room, tickets }: { room: string; tickets: HallTicket[] }) {
  const t = useTranslations("hall");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "coming" | "in">("all");
  useLiveRoom(room);

  const q = query.trim().toLowerCase();
  const listed = tickets.filter(
    (tk) =>
      (filter === "all" || (filter === "in" ? tk.checkedIn : !tk.checkedIn)) &&
      (!q || [tk.buyerName, tk.attendeeName ?? "", tk.orderNumber, tk.seat ?? "", tk.ticketType].some((v) => v.toLowerCase().includes(q))),
  );

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <h2 className="mr-auto text-lg font-semibold">{t("listTitle", { count: tickets.length })}</h2>
        <label className="sr-only" htmlFor="guest-search">
          {t("search")}
        </label>
        <Input
          id="guest-search"
          type="search"
          placeholder={t("search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-56"
        />
        <label className="sr-only" htmlFor="guest-filter">
          {t("filter")}
        </label>
        <NativeSelect id="guest-filter" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">{t("filters.all")}</option>
          <option value="coming">{t("filters.coming")}</option>
          <option value="in">{t("filters.in")}</option>
        </NativeSelect>
      </div>
      {listed.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card text-sm">
          {listed.map((tk) => (
            <li key={tk.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <span>
                <span className="font-medium">{tk.attendeeName ?? tk.buyerName}</span>
                {tk.attendeeName && <span className="text-muted-foreground"> · {t("boughtBy", { name: tk.buyerName })}</span>}
                <span className="block text-muted-foreground">
                  {tk.seat ? `${tk.seat} · ` : ""}
                  {tk.ticketType} ·{" "}
                  <Link href={ROUTES.adminOrder(tk.orderId)} className="underline-offset-4 hover:underline">
                    {tk.orderNumber}
                  </Link>
                </span>
              </span>
              <Badge variant={tk.checkedIn ? "default" : "outline"}>{tk.checkedIn ? t("inAt", { time: tk.checkedIn }) : t("notIn")}</Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
