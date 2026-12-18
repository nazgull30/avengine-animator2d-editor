import { useEffect, useRef, useState } from "react";
import { Application, Bounds, Circle, Container, Graphics, Rectangle } from "pixi.js";
import { destroyApp } from "./pixiApp";
import { cameraProjection as projection, zoomBy, type Camera } from "./editorCamera";
import { registerScreenshotStage } from "./bridge/screenshot";
import { rig, held, type Transform } from "./model";
import { MeshSetup, type MeshEditing } from "./MeshSetup";
import { Gizmos } from "./gizmo/Gizmos";
import type { Handle, StagePosing } from "./gizmo/pose";
import type { ImageAssets } from "./imageAssets";
import { drawInfluence, type InfluenceTarget } from "./influence";
import { WeightBrush } from "./WeightBrush";
import type { Brush } from "./weightStroke";
import { overlayLayers } from "./overlayLayers";
import type { Overlays } from "./overlays";
import { StageOverlays } from "./renderer/overlays/StageOverlays";
import type { SkeletonBoneLength } from "./renderer/overlays/live";
import { orbitIds, sampleLayers, type StageSample } from "./sampleStage";
import { sampleForStage } from "./sampleForStage";
import { fitSampleTimes } from "./fitSample";
import { outlineFromPixels } from "./silhouetteBalance";

const ink = 0x192331,
  ivory = 0xffefcf,
  orange = 0xff9842,
  rust = 0xc45327,
  slate = 0x435369,
  light = 0xffbe61;
function art(i: number) {
  const g = new Graphics();
  function box(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    c: number,
    b = 0,
  ) {
    g.roundRect(x, y, w, h, r).fill(c);
    if (b) g.stroke({ color: ink, width: b });
  }
  function dot(x: number, y: number, r: number, c: number) {
    g.circle(x, y, r).fill(c);
  }
  if (i === 3) {
    box(-35, -96, 5, 34, 2, slate);
    dot(-33, -95, 8, ink);
    dot(-33, -95, 5, 0xff8163);
    box(-69, -58, 139, 39, 12, orange, 5);
    box(-59, -83, 118, 87, 35, ivory, 5);
    box(-51, -72, 102, 67, 29, 0xe3c7a6);
    box(-47, -69, 98, 61, 26, ink);
    box(-41, -64, 85, 21, 10, 0x293848);
    for (const x of [-18, 21]) {
      box(x, -50, 10, 22, 5, 0x74f4d0);
      dot(x + 5, -45, 3, 0xe5fff6);
    }
    g.moveTo(-2, -27)
      .quadraticCurveTo(4, -22, 10, -27)
      .stroke({ color: 0x74f4d0, width: 3, cap: "round" });
    box(-67, -48, 7, 17, 3, rust);
    box(61, -48, 7, 17, 3, rust);
    box(-16, -82, 28, 5, 2, orange);
  } else if (i === 2) {
    box(-38, -81, 76, 80, 22, orange, 5);
    box(-31, -69, 62, 60, 15, light);
    box(-27, -62, 54, 46, 12, ivory, 3);
    box(-18, -52, 36, 13, 5, slate);
    for (let n = 0; n < 3; n++)
      box(-14 + n * 10, -49, 7, 7, 2, n === 2 ? ink : 0x6ce1bc);
    box(-13, -32, 26, 4, 2, 0xd19356);
    box(-31, -88, 62, 14, 7, rust, 4);
  } else if (i === 1) {
    box(-36, -15, 72, 32, 13, slate, 5);
    box(-14, -10, 28, 17, 4, orange, 3);
  } else if (i >= 4) {
    const upper = i % 2 === 0,
      leg = i >= 8,
      w = leg ? 32 : 27;
    box(-w / 2 + 5, 0, w - 10, 52, 7, slate, 4);
    dot(0, 0, 16, ink);
    dot(0, 0, 11, slate);
    box(
      -w / 2,
      upper ? 4 : 8,
      w,
      upper ? 35 : 37,
      10,
      upper ? ivory : orange,
      4,
    );
    box(-w / 2 + 4, upper ? 10 : 13, 5, 18, 2, upper ? 0xffffff : light);
    if (!upper) {
      box(-w / 2, 35, w, 9, 3, rust, 3);
      if (leg) {
        box(i === 9 ? -26 : -17, 44, 43, 23, 9, ivory, 4);
        box(i === 9 ? -27 : -18, 60, 45, 9, 4, ink);
      } else {
        box(-15, 45, 30, 29, 11, slate, 4);
        box(8, 45, 12, 19, 6, slate, 3);
      }
    }
  }
  return g;
}
export { zoomBy } from "./editorCamera";
export type { Camera } from "./editorCamera";

function fitCamera(
  body: Container,
  sample: StageSample,
  width: number,
  height: number,
  pixelsPerUnit: number,
  preserveOrbit: boolean,
  posing?: StagePosing,
  motion?: { bounds: Bounds; nodes: readonly StageSample["nodes"][number][] },
): Camera {
  // Use the rendered geometry (including pivots and image placeholders), not
  // the overlay bounds: handles have a screen-space radius independent of zoom.
  const bounds = body.getLocalBounds().clone();
  if (!body.children.length) bounds.clear();
  function include(x: number, y: number) {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minY = Math.min(bounds.minY, -y);
    bounds.maxY = Math.max(bounds.maxY, -y);
  }
  for (const { world } of sample.nodes) include(world.tx, world.ty);
  if (motion) {
    const extra = motion.bounds;
    if (extra.isValid) {
      bounds.minX = Math.min(bounds.minX, extra.minX);
      bounds.maxX = Math.max(bounds.maxX, extra.maxX);
      bounds.minY = Math.min(bounds.minY, extra.minY);
      bounds.maxY = Math.max(bounds.maxY, extra.maxY);
    }
    for (const { world } of motion.nodes) include(world.tx, world.ty);
  }
  if (posing && "pathId" in posing) {
    const { start, segments } = posing.constraint.path;
    include(start.x, start.y);
    for (const segment of segments) {
      include(segment.to.x, segment.to.y);
      if (segment.kind === "cubic") {
        include(segment.control1.x, segment.control1.y);
        include(segment.control2.x, segment.control2.y);
      }
    }
  }
  for (const { enabled, kind } of posing?.snapshot.document.constraints ?? []) {
    if (!enabled || (kind.kind !== "ik" && kind.kind !== "two_bone_ik") || !kind.pole) continue;
    include(kind.pole.x, kind.pole.y);
  }
  if (!bounds.isValid)
    return { x: 0, y: 0, zoom: 1, center: { x: 0, y: 0 }, follow: true };
  if (
    preserveOrbit &&
    pixelsPerUnit === 1 &&
    bounds.minX >= 12 - width / 2 &&
    bounds.maxX <= width / 2 - 12 &&
    bounds.minY + 145 >= 12 - height / 2 &&
    bounds.maxY + 145 <= height / 2 - 12 &&
    bounds.height >= 200
  ) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const scale = Math.min(
    bounds.width ? Math.max(1, width - 96) / bounds.width : Infinity,
    bounds.height ? Math.max(1, height - 96) / bounds.height : Infinity,
  );
  return {
    x: 0,
    y: 0,
    zoom: Number.isFinite(scale) ? scale / pixelsPerUnit : 1,
    center: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    follow: true,
  };
}

/** Even frames sampled once for an open or requested fit of the live clip. */
type Props = (
  | {
      sample?: undefined;
      frame: number;
      selected: number;
      select: (i: number) => void;
      offsets: Transform[];
    }
  | {
      sample: StageSample;
      posing?: StagePosing;
      setupBones?: (nodes: StageSample["nodes"]) => React.ReactNode;
      images?: ImageAssets;
      overlays?: Overlays;
      /** One captured pose drawn stationary behind the current sample. */
      pinned?: StageSample;
      influenceMesh?: InfluenceTarget;
      brush?: Brush & { identity: string };
      /** Direct motion-path points for authored keys outside the playhead. */
      pathPoints?: Handle[];
      selected: string;
      select: (id: string) => void;
    }
) & {
  meshEditing?: MeshEditing;
  backdrop?: React.ReactNode;
  pixelsPerUnit?: number;
  camera: Camera;
  setCamera: (v: Camera) => void;
  grid: boolean;
  bones: boolean;
  pan: boolean;
  preview: boolean;
  previewBones?: boolean;
  mirrored?: boolean;
  /** Authored node lengths, so the overlay draws a bone at its real size. */
  skeleton?: readonly SkeletonBoneLength[];
  /** Draw the shared Canvas2D overlay above a Rust stage's artwork. */
  rustOverlays?: boolean;
};
function renderedSilhouette(app: Application, body: Container) {
  const bounds = body.getLocalBounds();
  if (!bounds.isValid || !body.children.length) return [];
  const x = Math.floor(bounds.minX) - 1;
  const y = Math.floor(bounds.minY) - 1;
  const frameWidth = Math.max(1, Math.ceil(bounds.maxX) + 1 - x);
  const frameHeight = Math.max(1, Math.ceil(bounds.maxY) + 1 - y);
  const resolution = Math.min(
    4,
    Math.max(0.03125, 512 / Math.max(frameWidth, frameHeight)),
  );
  const extracted = app.renderer.extract.pixels({
    target: body,
    frame: new Rectangle(x, y, frameWidth, frameHeight),
    resolution,
  });
  return outlineFromPixels(extracted.pixels, extracted.width, extracted.height, {
    x,
    y,
    width: frameWidth,
    height: frameHeight,
  });
}

function marker(m: Graphics, length: number, active: boolean) {
  const c = active ? 0x65ffcf : 0xdef4ff;
  m.clear();
  if (length)
    m.poly([0, 0, -4, length * 0.21, 0, length, 4, length * 0.21])
      .fill({ color: c, alpha: active ? 0.95 : 0.48 })
      .stroke({ width: 1, color: ink, alpha: 0.6 });
  if (active) m.circle(0, 0, 11).stroke({ color: c, width: 2 });
  m.circle(0, 0, active ? 6 : 4)
    .fill(c)
    .stroke({ width: 1.75, color: ink });
}

export function scene(app: Application) {
  const body = new Container(),
    overlay = new Container();
  const shadow = new Graphics()
    .ellipse(0, 2, 99, 10)
    .fill({ color: 0x06080c, alpha: 0.4 });
  const sampled = sampleLayers(art);
  const motion = overlayLayers(art);
  const ghostPose = sampleLayers(art);
  // A hidden copy of the sampled layers measures the clip extent a fit needs
  // without touching the live stage or rendering intermediate frames.
  const fitting = sampleLayers(art);
  fitting.body.visible = fitting.overlay.visible = false;
  fitting.body.eventMode = fitting.overlay.eventMode = "none";
  ghostPose.body.tint = 0x9fe8ff;
  ghostPose.body.alpha = 0.3;
  ghostPose.overlay.alpha = 0.55;
  ghostPose.body.eventMode = ghostPose.overlay.eventMode = "none";
  const influence = new Graphics();
  influence.eventMode = "none";
  app.stage.addChild(
    shadow,
    body,
    overlay,
    motion.ghosts,
    ghostPose.body,
    ghostPose.overlay,
    fitting.body,
    fitting.overlay,
    sampled.body,
    sampled.overlay,
    motion.trail,
    motion.path,
    motion.balance,
    influence,
  );
  const parts = rig.map((_, i) => art(i)),
    marks = rig.map(() => new Graphics());
  for (const i of [8, 10, 9, 11, 4, 5, 6, 7, 1, 2, 3]) body.addChild(parts[i]);
  for (const mark of marks) overlay.addChild(mark);
  return (p: Props) => {
    const { width, height } = app.screen;
    const units = p.pixelsPerUnit ?? 1;
    const { x, y, scale } = projection(p.camera, units);
    // Reflect the entire scene around the camera center, keeping pan in screen pixels.
    const mirror = p.preview && p.mirrored;
    app.stage.position.set(width / 2 + (mirror ? 2 * p.camera.x - x : x), height / 2 + y);
    app.stage.scale.set(mirror ? -scale : scale, scale);
    const orbit =
      !p.sample ||
      (p.sample.nodes.length === orbitIds.length &&
        p.sample.nodes.every(({ id }) => orbitIds.includes(id)) &&
        p.sample.drawables.some((d) => d.attachment_id.startsWith("orbit.")));
    shadow.visible = orbit;
    const bind = (node: Container, select: () => void) => {
      node.eventMode = p.pan || p.preview ? "none" : "static";
      node.cursor = "pointer";
      node.onpointerdown = (e) => {
        if (e.button === 0 && !e.altKey) select();
      };
    };
    body.visible = !p.sample;
    overlay.visible = !p.sample && p.bones && !p.preview;
    sampled.body.visible = !!p.sample;
    const pinned = p.sample && !p.preview ? p.pinned : undefined;
    if (p.sample && pinned)
      ghostPose.update(pinned, () => {}, () => {}, p.images);
    ghostPose.body.visible = ghostPose.overlay.visible = !!pinned;
    sampled.overlay.visible = !!p.sample && (p.preview ? !!p.previewBones : p.bones);
    const overlays = p.sample && !p.preview ? p.overlays : undefined;
    if (!p.sample) motion.update(undefined, "", undefined, scale, undefined);
    influence.clear();
    if (p.sample) {
      if (!p.preview && p.influenceMesh) {
        drawInfluence(influence, p.sample, p.influenceMesh, p.selected, scale, !!p.brush);
      }
      const diagnostics = sampled.update(
        p.sample,
        (view, id) => bind(view, () => p.select(id)),
        (view, id) => {
          if (orbit) {
            view.scale.set(view.scale.x / scale, view.scale.y / scale);
            view.hitArea = null;
          } else {
            view.skew.set(0);
            view.scale.set(1 / scale);
            view.hitArea ??= new Circle(0, 0, 12);
          }
          marker(
            view,
            orbit ? rig[orbitIds.indexOf(id)].length * scale : 0,
            p.selected === id,
          );
        },
        p.images,
      );
      let drawnOverlays = overlays;
      let renderedSilhouetteError: string | undefined;
      if (overlays?.balance && !overlays.balance.silhouetteError) {
        try {
          const silhouette = renderedSilhouette(app, sampled.body);
          if (!silhouette.length)
            renderedSilhouetteError = "Silhouette unavailable: no rendered pixels";
          drawnOverlays = {
            ...overlays,
            balance: {
              ...overlays.balance,
              silhouette,
              silhouetteError: renderedSilhouetteError,
            },
          };
        } catch (error) {
          renderedSilhouetteError = `Silhouette unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`;
          drawnOverlays = {
            ...overlays,
            balance: {
              ...overlays.balance,
              silhouette: [],
              silhouetteError: renderedSilhouetteError,
            },
          };
        }
      }
      motion.update(drawnOverlays, p.selected, p.sample, scale, p.images);
      if (overlays?.error) diagnostics.push(overlays.error);
      if (overlays?.path?.error) diagnostics.push(overlays.path.error);
      if (overlays?.balance?.silhouetteError)
        diagnostics.push(overlays.balance.silhouetteError);
      if (renderedSilhouetteError)
        diagnostics.push(renderedSilhouetteError);
      if (overlays?.balance?.balanceError)
        diagnostics.push(overlays.balance.balanceError);
      if (p.camera.fit && width && height) {
        // An open or requested fit frames the whole live clip, so scrubbing or
        // choosing another clip does not push the rig off stage after a fit.
        let motion: { bounds: Bounds; nodes: readonly StageSample["nodes"][number][] } | undefined;
        const posing = p.posing;
        const clip = posing?.clip;
        if (!orbit && posing && clip) {
          const bounds = new Bounds();
          const nodes: StageSample["nodes"][number][] = [];
          for (const time_s of fitSampleTimes(clip.duration_s, posing.time_s)) {
            if (Math.abs(time_s - posing.time_s) < 1e-6) continue;
            const frame = sampleForStage(posing.session, {
              clip: clip.id,
              pose: null,
              skin: posing.skin,
              time_s,
            });
            fitting.update(frame, () => {}, () => {}, p.images);
            const frameBounds = fitting.body.getLocalBounds();
            if (frameBounds.isValid) {
              bounds.minX = Math.min(bounds.minX, frameBounds.minX);
              bounds.maxX = Math.max(bounds.maxX, frameBounds.maxX);
              bounds.minY = Math.min(bounds.minY, frameBounds.minY);
              bounds.maxY = Math.max(bounds.maxY, frameBounds.maxY);
            }
            nodes.push(...frame.nodes);
          }
          if (bounds.isValid) motion = { bounds, nodes };
        }
        p.setCamera(
          fitCamera(
            sampled.body,
            p.sample,
            width,
            height,
            units,
            orbit && p.camera.fit === "open",
            p.bones && !p.preview ? p.posing : undefined,
            motion,
          ),
        );
        return diagnostics;
      }
      const selected = sampled.overlay.getChildByLabel(p.selected);
      if (selected) sampled.overlay.addChild(selected);
      // Multiply needs a readable backdrop. Avoid the extra WebGL pass on
      // legacy scenes. Pixi presents this buffer over the existing canvas, so
      // clear it even when several samples render within one browser frame.
      if ("backBuffer" in app.renderer) {
        const needed = p.sample.slots.some((s) => s.visible && s.blend_mode === "multiply");
        app.renderer.backBuffer.useBackBuffer = needed;
        if (needed) app.renderer.clear({ target: app.canvas });
      }
      app.render();
      return diagnostics;
    }
    rig.forEach((j, i) => {
      const a = parts[j.parent],
        b = parts[i],
        m = marks[i],
        d = p.offsets[i];
      const r = a?.rotation ?? 0,
        x = j.x + d.x,
        y = j.y + d.y;
      b.x = (a?.x ?? 0) + x * Math.cos(r) - y * Math.sin(r);
      b.y = (a?.y ?? 0) + x * Math.sin(r) + y * Math.cos(r);
      b.rotation = r + ((held(j, p.frame) + d.angle) * Math.PI) / 180;
      m.position.copyFrom(b.position);
      m.rotation = b.rotation;
      marker(m, j.length, i === p.selected);
      for (const node of [m, b]) bind(node, () => p.select(i));
    });
    if (marks[p.selected]) overlay.addChild(marks[p.selected]);
    if ("backBuffer" in app.renderer) app.renderer.backBuffer.useBackBuffer = false;
    app.render();
    return [];
  };
}
export function Stage(props: Props) {
  const host = useRef<HTMLDivElement>(null),
    latest = useRef(props),
    draw = useRef<((p: Props) => void) | null>(null);
  const [error, setError] = useState(false);
  const [diagnostics, setDiagnostics] = useState("");
  const [draft, setDraft] = useState<StageSample>();
  const brush = props.sample && !props.preview && !props.pan && !props.camera.fit ? props.brush : undefined;
  const posing = props.sample && !brush && !props.preview && !props.pan && props.bones && !props.camera.fit
    ? props.posing : undefined;
  useEffect(() => {
    const frame = props.sample && posing && draft ? { ...props, sample: draft } : props;
    latest.current = frame;
    const refresh = () => draw.current?.(frame);
    refresh();
    if (props.sample) return props.images?.subscribe(refresh);
  }, [props, posing, draft]);
  useEffect(() => {
    const el = host.current!,
      app = new Application();
    let gone = false,
      ready = false;
    const resize = new ResizeObserver(() => {
      app.renderer.resize(el.clientWidth, el.clientHeight);
      draw.current?.(latest.current);
    });
    void app
      .init({
        backgroundAlpha: 0,
        antialias: true,
        autoStart: false,
        autoDensity: true,
        resolution: Math.min(devicePixelRatio, 2),
        preference: "webgl",
      })
      .then(() => {
        if (gone) {
          destroyApp(app);
          return;
        }
        ready = true;
        el.append(app.canvas);
        if (import.meta.env.MODE !== "pages") registerScreenshotStage(app);
        const render = scene(app);
        draw.current = (p) => setDiagnostics(render(p).join("; "));
        resize.observe(el);
      })
      .catch(() => setError(true));
    return () => {
      gone = true;
      resize.disconnect();
      draw.current = null;
      if (ready) destroyApp(app);
    };
  }, []);
  const drag = useRef<Camera | null>(null),
    { camera: c, setCamera } = props,
    { x, y, scale } = projection(c, props.pixelsPerUnit),
    step = 24 * 2 ** (Math.log2(scale) - Math.floor(Math.log2(scale)));
  return (
    <div
      ref={host}
      className={
        "stage " +
        (props.grid && !props.preview ? "grid " : "") +
        (props.pan ? "hand" : "")
      }
      style={{
        backgroundSize: `${step}px ${step}px`,
        backgroundPosition: `calc(50% + ${(x % step) + step / 2}px) calc(50% + ${(y % step) + step / 2}px)`,
      }}
      onWheel={(e) =>
        setCamera({
          ...zoomBy(
            c,
            Math.exp(-Math.max(-500, Math.min(500, e.deltaY)) * 0.0015),
          ),
          follow: false,
        })
      }
      onPointerDown={(e) => {
        if (props.pan || e.button === 1 || e.altKey) {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { ...c, x: c.x - e.clientX, y: c.y - e.clientY };
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setCamera({ ...d, x: d.x + e.clientX, y: d.y + e.clientY, follow: false });
      }}
      onLostPointerCapture={() => (drag.current = null)}
    >
      {props.backdrop}
      {props.rustOverlays && props.sample && (
        <StageOverlays
          sample={props.sample}
          skeleton={props.skeleton}
          selected={props.selected}
          bones={props.preview ? !!props.previewBones : props.bones}
          // The stage draws its DOM world axes; the canvas keeps bones and
          // guides only, so nothing is painted twice.
          camera={props.camera}
          pixelsPerUnit={props.pixelsPerUnit}
          mirrored={props.mirrored}
          preview={props.preview}
          motion={props.preview ? undefined : props.overlays?.path}
          path={
            posing && "pathId" in posing
              ? posing.constraint.path
              : undefined
          }
        />
      )}
      {props.sample && props.setupBones?.((posing && draft ? draft : props.sample).nodes)}
      {props.meshEditing && !props.preview && (
        <MeshSetup {...props.meshEditing} view={{ x, y, scale }} pan={props.pan || !!c.fit} />
      )}
      {brush && <WeightBrush key={JSON.stringify([brush.identity, x, y, scale])}
        brush={brush} x={x} y={y} scale={scale} />}
      {props.sample && posing && Number.isFinite(scale) && scale > 0 && (
        <Gizmos key={"pathId" in posing ? `path:${posing.pathId}` : "pose"} posing={posing} selected={props.selected} select={props.select}
          base={props.sample} view={{ x, y, scale }} preview={setDraft} pathPoints={props.pathPoints} />
      )}
      {!props.preview && props.grid && (
        <>
          <i className="axis x" style={{ top: `calc(50% + ${y}px)` }} />
          <i className="axis y" style={{ left: `calc(50% + ${x}px)` }} />
        </>
      )}
      {error && <p>Canvas unavailable. Enable WebGL and reload.</p>}
      {diagnostics && (
        <p role="status" style={{ position: "absolute", zIndex: 1 }}>
          {diagnostics}
        </p>
      )}
    </div>
  );
}
