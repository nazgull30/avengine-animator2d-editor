// Real rendered silhouette for the live stage's balance overlay.
//
// The presentation canvas refuses a readback: its frame belongs to a surface,
// not to a colour target. So the overlay traces a portrait of the same pose
// through the clean capture path instead - one offscreen Rust device, the
// editor's own document text, plan and artwork - and maps the traced alpha back
// into document space. Texture alpha, clip masks and blend modes are part of
// that render, so a transparent hole or a masked slot keeps its real shape
// instead of its attachment rectangle.
//
// The device is opened by the first request and released when the overlay turns
// off. A request that is superseded before it renders is dropped, and the
// document is reloaded only when the revision or its text changed, so a seek
// does not pay a new device. Nothing here runs while the overlay is disabled.

import { HostedCapture, type CaptureHost } from "./handler";
import {
  outlineFromCapturePixels,
  silhouetteCapture,
  type OverlayBounds,
  type OverlayContour,
} from "../silhouetteBalance";

export { silhouetteCapture, type SilhouetteCapture } from "../silhouetteBalance";

/** What one silhouette request evaluates, on top of the host document. */
export type SilhouetteRequest = {
  readonly bounds: OverlayBounds;
  readonly pixels_per_unit: number;
  /** Stage plan JSON the editor presented at this frame. */
  readonly plan: string;
  readonly skin: string;
  readonly time_s: number;
  readonly maxSide?: number;
};

/** One traced portrait, or the reason the pixel path could not produce one. */
export type SilhouetteResult = {
  readonly contours: OverlayContour[];
  readonly width: number;
  readonly height: number;
  /** Capture failure; the caller keeps its geometric fallback in that case. */
  readonly error?: string;
};

/**
 * Lazily opened, serialized silhouette portrait of one editor document.
 *
 * Requests run one at a time on one device. A request that a newer one replaced
 * before it started returns an empty result without rendering, so scrubbing
 * cannot queue a readback per frame. `close` releases the device and ends the
 * probe; the overlay opens a new one when it is enabled again.
 */
export class SilhouetteProbe {
  private hosted: HostedCapture | null = null;
  private latest = 0;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly host: CaptureHost,
    private readonly options: { module?: unknown } = {},
  ) {}

  /** Whether an offscreen device is currently held. */
  get open(): boolean {
    return this.hosted !== null;
  }

  request(input: SilhouetteRequest): Promise<SilhouetteResult> {
    const token = ++this.latest;
    const run = this.chain.then(async (): Promise<SilhouetteResult> => {
      if (this.closed)
        return { contours: [], width: 0, height: 0, error: "the silhouette probe is closed" };
      // A newer request owns the next frame; this one would only add latency.
      if (token !== this.latest)
        return { contours: [], width: 0, height: 0, error: "superseded" };
      return this.render(input, token);
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async render(
    input: SilhouetteRequest,
    token: number,
  ): Promise<SilhouetteResult> {
    const capture = silhouetteCapture(
      input.bounds,
      input.pixels_per_unit,
      input.maxSide,
    );
    try {
      const hosted = (this.hosted ??= new HostedCapture(this.host, this.options));
      const { session } = await hosted.ensure(capture.width, capture.height);
      if (token !== this.latest)
        return { contours: [], width: capture.width, height: capture.height, error: "superseded" };
      const frame = await session.frame({
        width: capture.width,
        height: capture.height,
        clip: null,
        skin: input.skin,
        pose: null,
        time_s: input.time_s,
        camera: capture.camera,
        // A transparent background turns every untouched clear pixel into alpha
        // zero, so the traced mask is exactly the artwork the render covered.
        alpha: 0,
        plan: input.plan,
      });
      return {
        contours: outlineFromCapturePixels(
          frame.rgba,
          frame.width,
          frame.height,
          capture.view,
        ),
        width: frame.width,
        height: frame.height,
      };
    } catch (error) {
      return {
        contours: [],
        width: capture.width,
        height: capture.height,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Release the offscreen device; a released probe renders nothing more. */
  close(): void {
    this.closed = true;
    this.latest += 1;
    this.hosted?.close();
    this.hosted = null;
  }
}
