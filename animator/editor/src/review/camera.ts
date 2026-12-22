// Fixed camera provider for the browser Review Player export.
//
// The shared provider in `animator/review/builder/camera.mjs` owns the camera
// rules. The editor only injects the committed Rust WASM JSON adapter (the same
// package embedded in the exported deck) and maps the provider's frozen camera
// records onto resolved project clips. No renderer or stage is involved.

import * as adapterModule from "../../../crates/wasm/pkg/avengine_animator_wasm.js";
import {
  computeReviewCameras,
  createWasmPoseEngine,
} from "../../../review/builder/camera.mjs";
import { reviewError } from "../../../review/core/errors.mjs";
import type { ReviewPlayerAssets } from "./browserAssets";

export type ReviewCamera = {
  readonly scale: number;
  readonly originPx: readonly [number, number];
};

export type ReviewResolvedClip = {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  readonly holdMs: number;
  readonly looping: boolean;
  readonly still: boolean;
  readonly camera?: ReviewCamera;
  readonly [key: string]: unknown;
};

export type ReviewResolvedProject = {
  readonly id: string;
  readonly name: string;
  readonly source: Record<string, unknown>;
  readonly document: { readonly format: "ron" | "json"; readonly text: string };
  readonly textures: readonly unknown[];
  readonly clips: readonly ReviewResolvedClip[];
  readonly portrait?: unknown;
};

export type ReviewCameraUpdate = {
  readonly phase?: string;
  readonly fraction?: number;
  readonly projectIndex?: number;
  readonly projectCount?: number;
  readonly clipIndex?: number;
  readonly clipCount?: number;
  readonly frameIndex?: number;
  readonly frameCount?: number;
  readonly completedSamples?: number;
  readonly totalSamples?: number;
};

export type EditorReviewPlan = {
  readonly capture: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly stepMs: number;
    readonly camera: {
      readonly scope: "clip" | "project";
      readonly fit: "artwork" | "document" | "explicit";
      readonly paddingPx: number;
      readonly explicit: ReviewCamera | null;
    };
  };
  readonly [key: string]: unknown;
};

function adapterBytes(assets: ReviewPlayerAssets): Uint8Array {
  const adapter = assets.runtime.packages.find((entry) => entry.id === "adapter");
  if (!adapter || !(adapter.bytes instanceof Uint8Array) || adapter.bytes.byteLength === 0) {
    throw reviewError(
      "wasm_package_unavailable",
      "The JSON adapter package is unavailable for camera evaluation",
      { component: "JSON adapter" },
    );
  }
  return adapter.bytes;
}

function explicitCameras(
  plan: EditorReviewPlan,
  projects: readonly ReviewResolvedProject[],
): Record<string, Record<string, ReviewCamera>> {
  const explicit = plan.capture.camera.explicit;
  if (!explicit) {
    throw reviewError(
      "invalid_argument",
      "Explicit camera framing requires an explicit scale and origin",
      { path: "capture.camera.explicit" },
    );
  }
  const cameras: Record<string, Record<string, ReviewCamera>> = {};
  for (const project of projects) {
    cameras[project.id] = {};
    for (const clip of project.clips) {
      cameras[project.id][clip.id] = {
        scale: explicit.scale,
        originPx: [explicit.originPx[0], explicit.originPx[1]],
      };
    }
  }
  return cameras;
}

/**
 * Compute one fixed camera per clip or project with the shared provider.
 * The provider never mutates the editor session or the resolved projects.
 */
export async function editorReviewCameras(options: {
  readonly plan: EditorReviewPlan;
  readonly facts: unknown;
  readonly projects: readonly ReviewResolvedProject[];
  readonly assets: ReviewPlayerAssets;
  readonly yield?: () => Promise<void>;
  readonly signal?: AbortSignal;
  readonly progress?: (update: ReviewCameraUpdate) => void;
}): Promise<Record<string, Record<string, ReviewCamera>>> {
  const { plan, facts, projects, assets, signal, progress } = options;
  if (plan.capture.camera.fit === "explicit") {
    return explicitCameras(plan, projects);
  }
  const engine = createWasmPoseEngine({
    Animator: adapterModule.Animator,
    initSync: adapterModule.initSync,
    wasmBytes: adapterBytes(assets),
  });
  return computeReviewCameras(
    { plan, facts, projects, signal, progress },
    { engine, yield: options.yield },
  ) as Promise<Record<string, Record<string, ReviewCamera>>>;
}
