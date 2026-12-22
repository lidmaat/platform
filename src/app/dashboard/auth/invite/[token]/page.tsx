import type { Metadata } from "next";
import { requireSetUp } from "@/app/require-set-up";
import { getLocale, getTranslations } from "next-intl/server";
import { MessageCard } from "@/components/dashboard/page-parts";
import { getOrganization } from "@/modules/organization/request";
import { displayName } from "@/modules/organization";
import { findInvite } from "@/modules/staff";
import { resolveText } from "@/core/text";
import { AcceptInviteForm } from "@/components/auth/auth-forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("invite");
  // The token is in the URL: never send it along to other sites.
  return { title: t("metaTitle"), referrer: "no-referrer" };
}

export default async function InvitePage({ params }: PageProps<"/dashboard/auth/invite/[token]">) {
  await requireSetUp();
  const { token } = await params;
  const [invite, org, locale, t] = await Promise.all([findInvite(token), getOrganization(), getLocale(), getTranslations("invite")]);

  if (!invite) {
    return <MessageCard title={t("invalidTitle")} description={t("invalid")} />;
  }

  return (
    <AcceptInviteForm
      token={token}
      email={invite.email}
      role={resolveText(invite.role.name, locale, locale)}
      hasAccount={invite.hasAccount}
      organizationName={displayName(org, locale)}
    />
  );
}
