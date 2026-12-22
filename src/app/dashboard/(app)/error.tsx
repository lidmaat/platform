"use client";

import { ErrorView } from "@/components/common/error-view";

// When an admin page fails: a message inside the admin frame. The sidebar stays, so the rest of
// the admin is one click away.
export default function AdminError(props: { error: unknown; retry: () => void }) {
  return <ErrorView {...props} />;
}
