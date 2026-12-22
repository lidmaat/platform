"use client";

import { useRouter } from "next/navigation";
import { useRoomStream } from "@/lib/live";

// Keeps the order page true while it is open (design doc 02 §2.5): the server says "something changed",
// and the page is read again from the server. It renders nothing. EventSource connects again by
// itself and says "ready" on every connect, so a change that came while the connection was away
// is not missed either.
export function OrderLive({ token }: { token: string }) {
  const router = useRouter();
  useRoomStream(`order:${token}`, {
    // The first connect is the page as it was just rendered; later ones follow a dropped connection.
    onConnect: (first) => {
      if (!first) router.refresh();
    },
    onMessage: () => router.refresh(),
  });
  return null;
}
