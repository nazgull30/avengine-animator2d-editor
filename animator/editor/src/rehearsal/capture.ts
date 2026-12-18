// Rehearsal monitor frames from the shared Rust offscreen renderer.
//
// The monitor shows one or two live poses side by side under one expanding
// envelope, so the camera only ever reframes when the artwork actually grows.
// Artwork comes from the same offscreen device the capture path uses: the
// document text is loaded once, the composed rehearsal plan is installed per
// side and every cell is read back from the renderer's own colour target.
//
// Nothing here reads the editor's stage, camera or transport, and one session
// serves every repaint until the component unmounts.

import { openCapture, type CaptureAssets, type CaptureFrame, type CaptureSession } from "../capture/frame";
import { artworkBounds } from "../capture/fit";
import type { CaptureCamera } from "../capture/request";
import { unionBounds, type BoundsRect } from "../video/render/fit";

/** One monitored side: the plan to evaluate and the playhead to sample. */
export type RehearsalSide = {
  readonly plan: string;
  readonly time_s: number;
};

/** What one repaint renders. */
export type RehearsalRender = {
  /** Current document as RON, including unsaved edits. */
  readonly ron: string;
  readonly skin: string;
  readonly sides: readonly RehearsalSide[];
  readonly cell_width: number;
  readonly cell_height: number;
  /** Envelope key: a new group resets the expanding fit. */
  readonly group: string;
  /** Asset ids the document references; re-uploaded on reload. */
  readonly assets: CaptureAssets;
  readonly alpha?: number;
};

/** Frames of one repaint plus the camera they share. */
export type RehearsalFrames = {
  readonly camera: CaptureCamera;
  /** Renderer generation that served the frames, for checks and the status line. */
  readonly backend: string;
  /** Document pixels per rig unit the camera was fitted against. */
  readonly pixels_per_unit: number;
  /** Pixels per rig unit, so overlays project through the same scale. */
  readonly unit: number;
  readonly frames: readonly CaptureFrame[];
};

const EMPTY: BoundsRect | null = null;

/** One reusable device and the envelope its camera fits. */
export class RehearsalCapture {
  private session: CaptureSession | null = null;
  private ron: string | null = null;
  private group = "";
  private envelope: BoundsRect | null = EMPTY;
  private pixelsPerUnit = 1;
  private closed = false;

  /** Release the device; a later repaint would open a new one. */
  close(): void {
    this.closed = true;
    this.session?.close();
    this.session = null;
    this.ron = null;
  }

  /** Forget the loaded document so the next repaint re-uploads its textures. */
  invalidate(): void {
    this.ron = null;
  }

  private async ensure(render: RehearsalRender): Promise<CaptureSession> {
    if (this.closed) throw Error("the rehearsal monitor is closed");
    if (!this.session) {
      this.session = await openCapture(
        { ron: render.ron, assets: render.assets },
        { width: render.cell_width, height: render.cell_height },
      );
      this.ron = render.ron;
      return this.session;
    }
    if (this.ron !== render.ron) {
      await this.session.reload({ ron: render.ron, assets: render.assets });
      this.ron = render.ron;
    }
    return this.session;
  }

  /**
   * Measure the artwork of every side into one document-space envelope.
   *
   * `pixels_per_unit` comes from the plan's own document, so the envelope is in
   * rig units and survives a cell resize: the fit only re-derives the scale.
   */
  private async measure(
    session: CaptureSession,
    render: RehearsalRender,
  ): Promise<void> {
    if (render.group !== this.group) {
      this.group = render.group;
      this.envelope = null;
    }
    const width = render.cell_width;
    const height = render.cell_height;
    const probe: CaptureCamera = { scale: 1, origin_px: [width / 2, height / 2] };
    for (const side of render.sides) {
      const frame = await session.frame({
        width,
        height,
        skin: render.skin,
        time_s: side.time_s,
        camera: probe,
        alpha: 1,
        plan: side.plan,
      });
      const bounds = artworkBounds(frame.rgba, width, height);
      if (!bounds) continue;
      const unit = this.pixelsPerUnit;
      // Image pixels back to rig units: the frame is flipped once around its own
      // height, and the probe offset is the cell centre on both axes.
      const rect: BoundsRect = {
        x: (bounds.x - probe.origin_px[0]) / unit,
        y: (height - (bounds.y + bounds.height) - probe.origin_px[1]) / unit,
        width: bounds.width / unit,
        height: bounds.height / unit,
      };
      this.envelope = unionBounds(this.envelope, rect);
    }
  }

  /** Camera that frames the accumulated envelope inside one cell. */
  private camera(render: RehearsalRender): CaptureCamera {
    const width = render.cell_width;
    const height = render.cell_height;
    const unit = this.pixelsPerUnit;
    const bounds = this.envelope;
    if (!bounds || bounds.width <= 0 || bounds.height <= 0)
      return { scale: 1 / unit, origin_px: [width / 2, height / 2] };
    const scale = Math.min(
      width / Math.max(1, bounds.width * unit),
      height / Math.max(1, bounds.height * unit),
    ) * 0.82;
    const centerX = bounds.x + bounds.width / 2;
    const centerY = bounds.y + bounds.height / 2;
    return {
      scale: scale / unit,
      origin_px: [width / 2 - centerX * scale, height / 2 - centerY * scale],
    };
  }

  /**
   * Render every side at its own playhead through one device.
   *
   * The first call measures, and a new group or a grown envelope reframes; every
   * call returns the same camera for all sides so a comparison shares one scale.
   */
  async render(
    render: RehearsalRender,
    pixelsPerUnit: number,
  ): Promise<RehearsalFrames> {
    this.pixelsPerUnit = pixelsPerUnit > 0 ? pixelsPerUnit : 1;
    const session = await this.ensure(render);
    await this.measure(session, render);
    const camera = this.camera(render);
    const frames: CaptureFrame[] = [];
    for (const side of render.sides) {
      frames.push(
        await session.frame({
          width: render.cell_width,
          height: render.cell_height,
          skin: render.skin,
          time_s: side.time_s,
          camera,
          alpha: render.alpha ?? 0,
          plan: side.plan,
        }),
      );
    }
    return {
      camera,
      backend: session.backend,
      pixels_per_unit: this.pixelsPerUnit,
      unit: camera.scale * this.pixelsPerUnit,
      frames,
    };
  }
}
