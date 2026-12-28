"use client";

import { ErrorView } from "@/components/common/error-view";

// When a buyer page fails: a message inside the public frame, so the organization's name and the
// way back home stay on the page.
export default function PublicError(props: { error: unknown; retry: () => void }) {
  return <ErrorView {...props} forBuyer />;
}
