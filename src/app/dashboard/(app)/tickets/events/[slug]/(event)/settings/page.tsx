import { can } from "@/core/security/permissions";
import { type Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { requireStaffPage } from "@/modules/auth/session";
import { resolveText } from "@/core/text";
import { CURRENCY } from "@/core/money";
import { zonedParts } from "@/core/time";
import { eventChoices, listTicketLimits } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";
import { DescriptionEditorLazy } from "../../description-editor-lazy";
import { EventActions, SeasonHint, StatusActions } from "../../event-header";
import { EventForm } from "../../event-form";
import { EventImage } from "../../event-image";
import { loadEvent } from "../../load";
import { PerformanceList } from "../../performances";
import { TicketLimits } from "../../ticket-limits";
import { TicketTypeList } from "../../ticket-types";

// The settings of an event (only who manages events): publishing, its details, image and description, its dates and
// its ticket types.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("tabs.settings") };
}

export default async function EventSettingsPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/settings">) {
  const { role } = await requireStaffPage("events.manage");
  const found = await loadEvent((await params).slug);
  const [locale, { enabled, fallback, timeZone }, { seasons, venues }, limits] = await Promise.all([
    getLocale(),
    getLocaleSettings(),
    eventChoices(),
    listTicketLimits(found.id),
  ]);
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const first = found.performances[0];
  const firstDay = first ? zonedParts(first.startsAt, timeZone).day : null;
  const suggested = !found.seasonId && firstDay ? seasons.find((s) => s.startsOn <= firstDay && firstDay <= s.endsOn) : undefined;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-start gap-2 sm:justify-end">
        <StatusActions
          eventId={found.id}
          status={found.status}
          performances={found.performances}
          zoneNames={Object.fromEntries(found.zones.map((z) => [z.key, name(z.name)]))}
        />
        <EventActions eventId={found.id} canDelete={found.status === "draft"} title={name(found.title)} />
      </div>

      {suggested && <SeasonHint eventId={found.id} seasonId={suggested.id} seasonName={name(suggested.name)} />}

      <EventForm
        key={found.slug}
        event={found}
        locales={enabled}
        defaultLocale={fallback}
        seasons={seasons.map((s) => ({ id: s.id, name: name(s.name) }))}
      />

      <EventImage eventId={found.id} image={found.image} title={name(found.title)} />

      <DescriptionEditorLazy
        eventId={found.id}
        description={found.description}
        images={found.descriptionImages}
        locales={enabled}
        defaultLocale={fallback}
      />

      <PerformanceList
        eventId={found.id}
        eventSlug={found.slug}
        canRefund={can(role, "orders.refund")}
        isDraft={found.status === "draft"}
        performances={found.performances}
        venues={venues}
        locales={enabled}
        defaultLocale={fallback}
        timeZone={timeZone}
      />

      <TicketTypeList
        eventId={found.id}
        isDraft={found.status === "draft"}
        ticketTypes={found.ticketTypes}
        performances={found.performances}
        zones={found.zones}
        locales={enabled}
        defaultLocale={fallback}
        currency={CURRENCY}
        timeZone={timeZone}
      />

      {found.ticketTypes.length > 1 && (
        <TicketLimits eventId={found.id} limits={limits} types={found.ticketTypes.map((tt) => ({ id: tt.id, name: name(tt.name) }))} />
      )}
    </div>
  );
}
