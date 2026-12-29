// The browser's side of the live updates (src/api/routes/realtime.ts).

import { useEffect, useRef } from "react";

/** Over how long the browsers on one page spread their reload after a reconnect. */
export const RESYNC_SPREAD_MS = 2000;

/** Where the browser follows a room (design doc 02 §2.5). */
const streamUrl = (room: string) => `/api/v1/realtime/stream?room=${encodeURIComponent(room)}`;

/**
 * Calls `reload` on every "ready" of the stream: at once the first time, the page needs it. Later ones
 * come to every browser together (the server lost Postgres for a moment, or restarted), so each waits
 * a random part of RESYNC_SPREAD_MS and they do not all ask at the same instant. Returns the clean-up.
 */
export function onReady(source: EventSource, reload: (first: boolean) => void): () => void {
  let first = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  source.addEventListener("ready", () => {
    if (first) {
      first = false;
      reload(true);
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => reload(false), Math.random() * RESYNC_SPREAD_MS);
  });
  return () => clearTimeout(timer);
}

export type RoomHandlers = {
  /**
   * The stream is (again) connected: `first` the first time. EventSource connects again by itself and the
   * server says "ready" on every connect, so reading the state here misses nothing published in between.
   */
  onConnect?: (first: boolean) => void;
  /** One message as the server sent it (JSON text). */
  onMessage?: (data: string) => void;
  /** The connection dropped; it is tried again by itself. */
  onError?: () => void;
};

/** How long to wait at least before opening a stream again that the browser gave up on; at most twice this. */
export const REOPEN_MS = 10_000;

/**
 * Follows a stream until the returned clean-up is called. EventSource tries again by itself after a dropped connection, but gives up
 * for good on an answer that is not a stream (a 502 while the server restarts): then a new one is opened, each browser at its own moment.
 */
export function followStream(url: string, { onConnect, onMessage, onError }: RoomHandlers): () => void {
  let close: () => void;
  const open = (again: boolean) => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const source = new EventSource(url);
    const stopReady = onReady(source, (first) => onConnect?.(first && !again));
    source.addEventListener("message", (e: MessageEvent<string>) => onMessage?.(e.data));
    source.addEventListener("error", () => {
      onError?.();
      if (source.readyState !== EventSource.CLOSED) return;
      stopReady();
      retry = setTimeout(() => open(true), REOPEN_MS * (1 + Math.random()));
    });
    close = () => {
      clearTimeout(retry);
      stopReady();
      source.close();
    };
  };
  open(false);
  return () => close();
}

/**
 * Follows one live room while the component is shown. The handlers may change on every render: the
 * stream stays open, only another `room` opens a new one.
 */
export function useRoomStream(room: string, handlers: RoomHandlers) {
  const current = useRef(handlers);
  useEffect(() => {
    current.current = handlers;
  });
  useEffect(
    () =>
      followStream(streamUrl(room), {
        onConnect: (first) => current.current.onConnect?.(first),
        onMessage: (data) => current.current.onMessage?.(data),
        onError: () => current.current.onError?.(),
      }),
    [room],
  );
}

/** The shortest and longest wait between a live change and reading the page again (pacedRefresh). */
export const REFRESH_MIN_MS = 3000;
export const REFRESH_MAX_MS = 15_000;

export type PacedRefresh = {
  /** Something changed: read the page again soon. */
  poke: () => void;
  /** The tab became visible again: read now what was skipped while it was hidden. */
  shown: () => void;
  stop: () => void;
};

/**
 * Paces reading a page again after live changes. Every change in the wait shares one read. The wait starts
 * at REFRESH_MIN_MS and doubles (up to REFRESH_MAX_MS) while changes keep coming right after a read, so a busy
 * sale with several staff tabs open does not re-render every list every few seconds; a quiet moment brings it
 * back down. A hidden tab reads nothing: it notes that it is behind and reads once when it is shown again.
 */
export function pacedRefresh(
  refresh: () => void,
  { visible, now = Date.now }: { visible: () => boolean; now?: () => number },
): PacedRefresh {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = REFRESH_MIN_MS;
  let lastRead = -Infinity;
  let behind = false;
  const read = () => {
    behind = false;
    lastRead = now();
    refresh();
  };
  return {
    poke() {
      if (timer) return;
      // Busy: this change came while the last read was barely done.
      wait = now() - lastRead < wait ? Math.min(wait * 2, REFRESH_MAX_MS) : REFRESH_MIN_MS;
      timer = setTimeout(() => {
        timer = undefined;
        if (visible()) read();
        else behind = true;
      }, wait);
    },
    shown() {
      if (behind && !timer && visible()) read();
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
