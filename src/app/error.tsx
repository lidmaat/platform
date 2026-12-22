"use client";

import { ErrorView } from "@/components/common/error-view";

// A page outside the admin and the buyer pages (setup, login, invite) that fails.
export default function PublicError(props: { error: unknown; retry: () => void }) {
  return (
    <main className="px-4">
      <ErrorView {...props} />
    </main>
  );
}
