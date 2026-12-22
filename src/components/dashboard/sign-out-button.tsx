"use client";

import { useRouter } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { authClient } from "@/lib/auth-client";

export function useSignOut() {
  const router = useRouter();
  return async () => {
    const { error } = await authClient.signOut();
    // Still signed in: going to the login would only bounce back.
    if (error) return reportError(new Error(`sign-out failed: ${error.message ?? error.status}`));
    router.replace(ROUTES.login);
    router.refresh();
  };
}
