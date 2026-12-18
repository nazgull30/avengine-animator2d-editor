// The live editor's guide layer: reference media, onion skins and the pin.
//
// The planners in this folder resolve every guide into plain data. This
// component owns one browser draw surface on the stage and drives it from the
// editor's clock, camera and reference controls: it measures the host, re-plans
// on every frame, presents a paused video frame when the plan asks for a seek
// and drops everything on unmount or a source change. Guides stay local: the
// preview and export paths render `withoutGuides()` and therefore paint nothing.
//
// The canvas lives in a shadow root so the guide surface never joins the page's
// own canvas selectors, and the media element stays in the light DOM under the
// same `.ghostMedia` hook the reference controls already expose. Body, mesh and
// gizmo painting stay with the existing renderers and the shared overlay layer.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  overlayTransform,
  stageView,
  type Camera,
} from "../../editorCamera";
import type { PinnedPose } from "../../pinnedPose";
import type { ReferenceSettings } from "../../reference/media";
import type { StageSample } from "../../sampleStage";
import {
  createGuideBrowserLayer,
  createGuideMedia,
  disposeGuideMedia,
  type GuideBrowserLayer,
  type GuideMedia,
} from "./browser.ts";
import type { MediaSize } from "./media.ts";
import { planReferenceLayers, type ReferencePlan } from "./plan.ts";

/** The stage caps the overlay surface at two device pixels per CSS pixel. */
const MAX_RATIO = 2;

export type StageGuideSource = {
  name: string;
  url: string;
  kind: "image" | "video";
};

export type StageGuidesProps = {
  /** Local reference image or video; absent leaves the surface empty. */
  source?: StageGuideSource;
  settings: ReferenceSettings;
  /** Editor playhead in seconds. */
  time_s: number;
  /** Current frame on the clip frame grid and the clip's frame count. */
  frame: number;
  frame_count: number;
  loop: boolean;
  /** Onion skin toggle; the ghosts also need a frame provider. */
  onion: boolean;
  /** Samples one document time for the onion window. */
  ghosts?(time_s: number): StageSample | undefined;
  /** Captured pose kept stationary behind the current artwork. */
  pinned?: PinnedPose;
  /** Preview and export never draw editing guides. */
  preview?: boolean;
  camera: Camera;
  pixelsPerUnit?: number;
  mirrored?: boolean;
  selected?: string;
  /** Extra class on the host, so a pane can place the layer. */
  className?: string;
  fail?(url: string): void;
};

type Size = { width: number; height: number };

function ratioNow() {
  const device = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  return Math.min(Math.max(device, 1), MAX_RATIO);
}

export function StageGuides(props: StageGuidesProps) {
  const host = useRef<HTMLDivElement>(null);
  const surfaceHost = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [ratio, setRatio] = useState(ratioNow);
  const [layer, setLayer] = useState<GuideBrowserLayer>();
  const [media, setMedia] = useState<GuideMedia>();
  const [natural, setNatural] = useState<MediaSize>();
  const [duration, setDuration] = useState(0);
  const latest = useRef<ReferencePlan | undefined>(undefined);
  const layerRef = useRef<GuideBrowserLayer | null>(null);
  const attached = useRef(false);

  // The canvas host owns a closed shadow root, so the guide canvas never joins
  // the artwork's own canvas selectors and React never reconciles it.
  useEffect(() => {
    const element = surfaceHost.current;
    if (!element || attached.current) return;
    const root = element.attachShadow({ mode: "closed" });
    const inner = document.createElement("div");
    inner.style.cssText = "position:absolute;inset:0;overflow:hidden;";
    root.appendChild(inner);
    surface.current = inner;
    attached.current = true;
    setMounted(true);
  }, []);

  // The surface follows the stage box; a resized pane rebuilds it below.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const device = () => setRatio(ratioNow());
    window.addEventListener("resize", device);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", device);
    };
  }, []);

  const mirror = !!props.mirrored;
  const view = useMemo(
    () =>
      overlayTransform(
        stageView(
          props.camera,
          props.pixelsPerUnit ?? 1,
          size.width,
          size.height,
          ratio,
          mirror,
        ),
      ),
    [props.camera, props.pixelsPerUnit, size.width, size.height, ratio, mirror],
  );

  // One canvas per mounted component; a resize or camera change only updates
  // the existing surface, so the media element is never released mid-life.
  useEffect(() => {
    return () => {
      layerRef.current?.dispose();
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const element = surface.current;
    if (!mounted || layer || !element || !size.width || !size.height) return;
    const created = createGuideBrowserLayer({
      host: element,
      view: { width: size.width, height: size.height },
      ratio,
      camera: view,
    });
    layerRef.current = created;
    setLayer(created);
  }, [mounted, layer, size.width, size.height, ratio]);

  // The same surface follows the stage box and its device pixel ratio.
  useEffect(() => {
    if (!layer || !size.width || !size.height) return;
    layer.resize({ width: size.width, height: size.height }, ratio);
  }, [layer, size.width, size.height, ratio]);

  // A source change builds one detached element, attaches its decode listeners
  // before the browser can see the source, and hands it to the layer, which
  // owns and releases it. Nothing mounts it in the page.
  useEffect(() => {
    if (!props.source) {
      setMedia(undefined);
      setNatural(undefined);
      setDuration(0);
      return;
    }
    const url = props.source.url;
    const read = (element: HTMLImageElement | HTMLVideoElement) => () => {
      if (element instanceof HTMLVideoElement) {
        if (element.videoWidth > 0 && element.videoHeight > 0)
          setNatural({ width: element.videoWidth, height: element.videoHeight });
        setDuration(
          Number.isFinite(element.duration) && element.duration > 0
            ? element.duration
            : 0,
        );
      } else if (element.naturalWidth > 0 && element.naturalHeight > 0) {
        setNatural({ width: element.naturalWidth, height: element.naturalHeight });
        setDuration(0);
      }
    };
    const fail = (element: HTMLImageElement | HTMLVideoElement) => () => {
      // A released source is not a decode failure.
      if (!element.getAttribute("src")) return;
      props.fail?.(url);
    };
    const events = ["load", "loadedmetadata", "loadeddata", "durationchange"];
    let handlers: Array<() => void> = [];
    const created = createGuideMedia(
      { name: props.source.name, kind: props.source.kind, url },
      {
        attach(element) {
          const loaded = read(element);
          const failed = fail(element);
          for (const event of events) element.addEventListener(event, loaded);
          element.addEventListener("error", failed);
          handlers = [
            () => {
              for (const event of events)
                element.removeEventListener(event, loaded);
              element.removeEventListener("error", failed);
            },
            () => loaded(),
          ];
        },
      },
    );
    handlers[1]?.();
    setMedia(created);
    return () => {
      for (const handler of handlers) handler();
      setMedia(undefined);
      disposeGuideMedia(created);
    };
  }, [props.source?.url, props.source?.kind, props.source?.name]);

  useEffect(() => {
    if (!layer) return;
    // The layer owns the element; nothing mounts it in the page.
    layer.setMedia(media);
  }, [layer, media]);

  const plan = useMemo(
    () =>
      planReferenceLayers(
        {
          ...(props.source
            ? {
                source: {
                  name: props.source.name,
                  kind: props.source.kind,
                  url: props.source.url,
                },
              }
            : {}),
          settings: props.settings,
          time_s: props.time_s,
          duration_s: duration,
          view: { width: size.width, height: size.height },
          natural: natural ?? { width: 0, height: 0 },
          frame: props.frame,
          frame_count: props.frame_count,
          loop: props.loop,
          onion: props.onion,
          pinned: props.pinned,
          preview: !!props.preview,
          camera: view,
          ...(props.selected === undefined ? {} : { selected: props.selected }),
        },
        props.ghosts ?? (() => undefined),
      ),
    [
      props.source?.url,
      props.source?.kind,
      props.source?.name,
      props.settings,
      props.time_s,
      duration,
      size.width,
      size.height,
      natural,
      props.frame,
      props.frame_count,
      props.loop,
      props.onion,
      props.pinned,
      props.preview,
      props.selected,
      props.ghosts,
      view,
    ],
  );

  useEffect(() => {
    if (!layer) return;
    layer.setCamera(view);
    latest.current = plan;
    // A preview or export is a clean surface: no reference media, ghosts or pin.
    const count =
      props.preview || !media ? layer.renderExport() : layer.render(plan);
    const element = host.current;
    if (element) {
      element.dataset.guides = String(count);
      element.dataset.reference = String(
        !!plan.media && plan.media.visible && plan.media.opacity > 0,
      );
      element.dataset.ghosts = String(plan.ghosts.length);
      element.dataset.pinned = String(!!plan.pinned);
      element.dataset.ratio = String(layer.ratio);
      element.dataset.source = props.source ? props.source.kind : "none";
      element.dataset.media = natural
        ? `${natural.width}x${natural.height}`
        : "none";
      element.dataset.duration = String(duration);
    }
  }, [layer, plan, view, media, props.preview, natural, duration, props.source]);

  // A video plan owns the paused frame: wait for the decode, seek once and draw.
  useEffect(() => {
    if (!layer || !media || props.preview) return;
    if (plan.media?.kind !== "video" || plan.media.seek_s === undefined) return;
    let cancelled = false;
    const element = host.current;
    if (element) element.dataset.seek = "pending";
    void layer.present(plan).then((presented) => {
      if (element)
        element.dataset.seek = presented ? String(plan.media?.seek_s ?? "") : "failed";
      const next = latest.current;
      if (!cancelled && next && next !== plan) void layer.present(next);
    });
    return () => {
      cancelled = true;
    };
  }, [layer, plan, media, props.preview]);

  return (
    <div
      ref={host}
      className={`stageGuides${props.className ? ` ${props.className}` : ""}`}
      aria-hidden="true"
      data-guides="0"
      data-reference="false"
      data-ghosts="0"
      data-pinned="false"
    >
      <div ref={surfaceHost} className="ghostSurface" />
    </div>
  );
}
