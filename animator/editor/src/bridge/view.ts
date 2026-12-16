import { flushSync } from "react-dom";
import type { BridgeEnvelope } from "./client";
import type { AnimatorSession } from "../session";

interface ViewPatch {
  clip?: string;
  joint?: string;
  playing?: boolean;
  time_s?: number;
  zoom?: number;
  pan?: { x: number; y: number };
  fit?: true;
}

export interface EditorView {
  state: {
    mode: string;
    clip: string | null;
    joint: string | null;
    skin: string;
    duration_s: number;
    time_s: number;
    playing: boolean;
    loop: boolean;
    zoom: number;
    pan: { x: number; y: number };
    fit_pending: boolean;
  };
  duration: (id: string) => number | undefined;
  hasJoint: (id: string) => boolean;
  select: (patch: ViewPatch) => void;
  seek: (time: number) => void;
  toggle: () => void;
}

function within(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function valid(args: Record<string, unknown>): args is Record<string, unknown> & ViewPatch {
  return Object.entries(args).every(([key, value]) => {
    switch (key) {
      case "clip": case "joint": return typeof value === "string" && value.length > 0;
      case "playing": return typeof value === "boolean";
      case "time_s": return within(value, 0, Number.MAX_VALUE);
      case "zoom": return within(value, 0.001, 1000);
      case "pan": return !!value && typeof value === "object" && Object.keys(value).length === 2 &&
        "x" in value && "y" in value && within(value.x, -1e6, 1e6) && within(value.y, -1e6, 1e6);
      case "fit": return value === true && !("zoom" in args || "pan" in args);
      default: return false;
    }
  });
}

export function executeView(
  session: AnimatorSession,
  args: Record<string, unknown>,
  current: () => EditorView,
): BridgeEnvelope {
  const revision = session.revision;
  const fail = (message: string) => ({ ok: false as const, revision, error: { code: "invalid_argument", message } });
  if (!valid(args)) return fail("Invalid animator_view arguments");
  const view = current();
  if (!Object.keys(args).length) return { ok: true, revision, view: view.state };
  const clip = args.clip ?? view.state.clip;
  const duration = clip === null ? undefined : view.duration(clip);
  if (args.clip && duration === undefined) return fail("Unknown clip ID");
  if (args.joint && !view.hasJoint(args.joint)) return fail("Unknown joint ID");
  if (args.time_s !== undefined && (duration === undefined || args.time_s > duration))
    return fail("time_s must be within the selected clip");
  if (args.playing && !duration) return fail("Select a playable clip first");
  // Never blur a local field: its blur handler could commit a document edit.
  if (document.querySelector("dialog[open]") || document.activeElement?.matches("input, textarea, [contenteditable=true]"))
    return fail("Finish the active editor input or dialog first");

  // Clip changes reset playback and time in layout effects. Each subsequent
  // operation must use the newly committed render, not the old clip's cursor.
  flushSync(() => view.select(args));
  if (args.time_s !== undefined) {
    const time = args.time_s;
    flushSync(() => current().seek(time));
  }
  if (args.playing !== undefined && args.playing !== current().state.playing)
    flushSync(() => current().toggle());
  return { ok: true, revision, view: current().state };
}
