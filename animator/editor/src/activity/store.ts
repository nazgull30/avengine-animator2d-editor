// Bounded, session-local activity history shared by the in-editor console, the
// footer summary and the detached log window. Nothing here persists, leaves the
// tab or reaches the document store.

import type { ActivityEntry, ActivityInput } from "./types";

export const ACTIVITY_LIMIT = 200;

let nextId = 1;
let entries: readonly ActivityEntry[] = [];
const listeners = new Set<() => void>();
const dedupeAt = new Map<string, number>();

function notify() {
  for (const listener of listeners) listener();
}

function sanitize(text: string) {
  return text
    .replace(/\bfile:\/\/\/[^\s"'`,;)]+/gi, "[local file]")
    .replace(
      /(?:\/Users|\/Volumes|\/home|\/private|\/var\/folders)\/[^\s"'`,;)]+/g,
      (match) => {
        const base = match.split("/").filter(Boolean).pop();
        return base ? `…/${base}` : "[local path]";
      },
    )
    .replace(/\b[A-Za-z]:\\[^\s"'`,;)]+/g, (match) => {
      const base = match.split(/[\\/]/).filter(Boolean).pop();
      return base ? `…/${base}` : "[local path]";
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** Add one entry, dropping the oldest entries beyond the fixed bound. */
export function recordActivity(input: ActivityInput) {
  const now = Date.now();
  if (input.dedupeKey) {
    const previous = dedupeAt.get(input.dedupeKey);
    const windowMs = input.dedupeWindowMs ?? 4000;
    if (previous !== undefined && now - previous < windowMs) return;
    dedupeAt.set(input.dedupeKey, now);
  }
  const text = input.text ? sanitize(input.text) : undefined;
  if (!input.key && !text) return;
  const entry: ActivityEntry = {
    id: nextId++,
    time: now,
    severity: input.severity,
    key: input.key,
    text,
    params: input.params,
  };
  entries = [...entries, entry].slice(-ACTIVITY_LIMIT);
  notify();
}

/** Clear the whole log; the footer returns to its neutral state. */
export function clearActivity() {
  if (!entries.length) return;
  entries = [];
  dedupeAt.clear();
  notify();
}

export function getActivitySnapshot(): readonly ActivityEntry[] {
  return entries;
}

export function subscribeActivity(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatActivityTime(time: number) {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
