// One hosted capture session shared by the preview and screenshot handlers.
//
// The editor owns the document; these handlers own the device. A handler opens
// the offscreen renderer once, seeks it for every request and only reloads the
// document text when the host revision or text changes. That keeps two
// properties the canvas path cannot give a caller: a request is captured at the
// exact playhead it named, and an edit is visible to the very next request
// without reopening the device.

import { openCapture, type CaptureSession, type CaptureSource } from "./frame";
import { CaptureRequestError } from "./request";

/** The editor state a clean capture handler reads, never writes. */
export type CaptureHost = {
  /** Current document text and assets, including unsaved edits. */
  source(): CaptureSource | null;
  /** Monotonic revision of the loaded document. */
  revision(): number;
  /** Selected clip and skin the editor would use for an omitted request field. */
  current(): { clip: string | null; skin: string };
};

/** Device lifecycle counters a handler exposes for checks and diagnostics. */
export type CaptureStats = {
  /** Offscreen sessions opened in the handler's lifetime. */
  opens: number;
  /** Document reloads on an already open session. */
  reloads: number;
  /** Whether a device is currently held. */
  open: boolean;
};

export type HostedCaptureState = {
  readonly session: CaptureSession;
  readonly revision: number;
  readonly source: CaptureSource;
};

/**
 * One lazily opened capture session bound to a host.
 *
 * The first request opens the device; later requests reuse it and call
 * `reload` only when the revision or the document text changed. Callers must
 * `close` the handler so the device is released.
 */
export class HostedCapture {
  private session: CaptureSession | null = null;
  private ron = "";
  private revision = -1;
  private assetOwner: unknown = undefined;
  private assetGeneration = -1;
  private opens = 0;
  private reloads = 0;

  constructor(
    private readonly host: CaptureHost,
    private readonly options: { module?: unknown } = {},
  ) {}

  get stats(): CaptureStats {
    return { opens: this.opens, reloads: this.reloads, open: this.session !== null };
  }

  /** The current session, opened or refreshed to match the host document. */
  async ensure(width: number, height: number): Promise<HostedCaptureState> {
    const source = this.host.source();
    if (!source) {
      throw new CaptureRequestError("no_document", "no document is loaded");
    }
    const revision = this.host.revision();
    const assetGeneration = source.assetGeneration ?? 0;
    if (!this.session) {
      this.session = await openCapture(source, {
        width,
        height,
        module: this.options.module,
      });
      this.opens += 1;
    } else if (
      revision !== this.revision ||
      source.ron !== this.ron ||
      assetGeneration !== this.assetGeneration ||
      !Object.is(source.assetOwner, this.assetOwner)
    ) {
      // An edit replaces the text; the device and its target stay, and the
      // uploader reuses resident textures whose ids did not change. A changed
      // asset store reloads too, because local image bytes can change without
      // touching the document text or revision.
      await this.session.reload(source);
      this.reloads += 1;
    }
    this.ron = source.ron;
    this.revision = revision;
    this.assetOwner = source.assetOwner;
    this.assetGeneration = assetGeneration;
    return { session: this.session, revision, source };
  }

  close(): void {
    const session = this.session;
    this.session = null;
    this.ron = "";
    this.revision = -1;
    this.assetOwner = undefined;
    this.assetGeneration = -1;
    session?.close();
  }
}
