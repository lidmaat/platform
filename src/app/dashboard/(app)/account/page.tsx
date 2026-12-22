import { PageHeader } from "@/components/dashboard/page-parts";
import { type Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { requireUserPage } from "@/modules/auth/session";
import { getOrganization } from "@/modules/organization/request";
import { displayName } from "@/modules/organization";
import { PasswordForm, ProfileForm } from "./account-forms";
import { TwoFactorSection } from "./two-factor-section";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("metaTitle") };
}

// Your own account: name, password and 2FA. For everyone who signs in, staff or not.
export default async function AccountPage() {
  // Read from the session, which comes from the database on every request (no cookie cache).
  const { user, twoFactorEnabled } = await requireUserPage();
  const [t, org, locale] = await Promise.all([getTranslations("account"), getOrganization(), getLocale()]);

  return (
    <div className="max-w-2xl space-y-10">
      <PageHeader title={t("title")} description={t("description")} />
      <ProfileForm name={user.name} email={user.email} />
      <PasswordForm />
      <TwoFactorSection
        enabled={twoFactorEnabled}
        // Shown as the account name in the authenticator app.
        issuer={displayName(org, locale)}
      />
    </div>
  );
}
