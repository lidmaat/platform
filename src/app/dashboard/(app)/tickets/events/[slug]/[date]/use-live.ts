"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { type LiveSeatsMessage, parseLiveSeatsMessage } from "@/core/live-seats";
import { pacedRefresh, type PacedRefresh, useRoomStream } from "@/lib/live";

/**
 * Follows the live room of a performance (design doc 02 §2.5). Each seat change goes to `onChange` at once (the plan shows it);
 * every message — a seat change or a scan at the door — makes the page read its data again a moment later (lists and
 * counts), paced by pacedRefresh: a few seconds when it is quiet, up to 15 s during a busy sale, and not at all while the
 * tab is hidden (once when it is shown again). "ready" comes on every (re)connect, so whatever happened in between is read
 * again too.
 */
export function useLiveRoom(room: string, onChange?: (message: LiveSeatsMessage) => void) {
  const router = useRouter();
  const pacer = useRef<PacedRefresh | null>(null);
  useEffect(() => {
    const paced = pacedRefresh(() => router.refresh(), { visible: () => document.visibilityState === "visible" });
    pacer.current = paced;
    const onVisibility = () => paced.shown();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      paced.stop();
      pacer.current = null;
    };
  }, [router]);
  const later = () => pacer.current?.poke();
  useRoomStream(room, {
    onConnect: later,
    onMessage: (data) => {
      const message = parseLiveSeatsMessage(data);
      if (message) onChange?.(message);
      // Any message may have changed the page's data — a seat change, or a scan at the door
      // (ids and a time only, never personal data, design doc 12 M5.4): read it all again soon.
      later();
    },
  });
}
