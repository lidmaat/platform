"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ROUTES } from "@/core/constants";
import { authClient } from "@/lib/auth-client";

export function useSignOut() {
  const router = useRouter();
  const t = useTranslations("common");
  return async () => {
    const signedOut = await authClient.signOut().then(
      ({ error }) => !error,
      () => false,
    );
    // Still signed in: going to the login would only bounce back. Told, or someone leaves a shared computer signed in.
    if (!signedOut) return window.alert(t("signOutFailed"));
    router.replace(ROUTES.login);
    router.refresh();
  };
}
