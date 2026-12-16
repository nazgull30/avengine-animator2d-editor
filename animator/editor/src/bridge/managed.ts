import type { BridgeConnectionStatus } from "./client";

export type ConnectionState =
  | BridgeConnectionStatus["state"]
  | "retrying"
  | "occupied";

export function launched() {
  return !!document.querySelector(
    'meta[name="avengine-animator-launcher"][content="1"]',
  );
}

// Own the lock across transport failures, never across explicit disconnects.
// A cancelled lock request can still enter its callback (notably Strict Mode).
export function manageConnection(
  status: (state: ConnectionState) => void,
  open: (
    port: number,
    secret: string,
    update: (state: ConnectionState) => void,
  ) => void,
  close: () => void,
) {
  let stopped = false;
  let release: (() => void) | undefined;
  let current: AbortController | undefined;
  let timer: number | undefined;
  let delay = 500;

  async function attempt() {
    const request = new AbortController();
    current = request;
    status("connecting");
    function retry() {
      if (current !== request) return;
      current = undefined;
      window.clearTimeout(timer);
      request.abort();
      close();
      status("retrying");
      timer = window.setTimeout(attempt, delay);
      delay = Math.min(delay * 2, 8000);
    }
    timer = window.setTimeout(retry, 15000);
    try {
      const response = await fetch("/__animator/session", {
        method: "POST",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: { "X-Animator-Session": "1" },
        signal: request.signal,
      });
      if (!response.ok) return retry();
      const { port, secret } = await response.json();
      if (current !== request) return;
      // The normal client validates both constructor inputs and authenticates.
      open(port, secret, (state) => {
        if (current !== request) return;
        if (state === "error" || state === "closed" || state === "disconnected")
          return retry();
        if (state === "connected") {
          window.clearTimeout(timer);
          delay = 500;
        }
        status(state);
      });
    } catch {
      retry();
    }
  }

  status("connecting");
  async function acquire() {
    if (stopped) return;
    try {
      await navigator.locks.request(
        "avengine-animator-mcp",
        { ifAvailable: true },
        (lock) => {
          if (stopped) return;
          if (!lock) return status("occupied");
          return new Promise<void>((resolve) => {
            release = resolve;
            void attempt();
          });
        },
      );
    } catch {
      if (!stopped) status("error"); // Never POST without an exclusive lock.
    }
  }
  queueMicrotask(acquire);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    current?.abort();
    current = undefined;
    close();
    release?.();
  };
}
