// One camera transform shared by the stage artwork and pointer hit testing.
//
// The PixiJS stage and the WebGPU stage draw the same rig with the same camera,
// so the projection lives here instead of in a renderer. `stageView` turns the
// editor camera into the exact presentation numbers the WebGPU frame takes:
//
// - `unit` is device pixels per stage unit: camera zoom times the document's
//   pixels-per-unit times the capped device pixel ratio.
// - `pivot` is the device-pixel position of the camera's centre point, moved by
//   the pan in CSS pixels.
// - `offset` is the presentation offset the renderer adds before its single Y
//   flip, already including the camera centre and the mirror sign.
//
// `Screen` is a CSS point inside the canvas; `World` is a stage point in rig
// units with Y up. `worldToScreen` and `screenToWorld` are exact inverses, so a
// pointer pick and the drawn frame cannot drift apart.

/** Editor camera: pan in CSS pixels, zoom, and a Y-down stage centre. */
export type Camera = {
  x: number;
  y: number; // Pan in CSS pixels.
  zoom: number;
  center?: { x: number; y: number }; // Y-down stage units.
  fit?: "open" | "request";
  // Automatic framing: a clip change refits the view until a manual zoom or pan.
  follow?: boolean;
};

/** Zoom by `factor` about the stage centre, keeping the pan proportional. */
export function zoomBy(camera: Camera, factor: number): Camera {
  const zoom = camera.zoom * factor;
  if (!Number.isFinite(zoom) || zoom <= 0) return camera;
  return { ...camera, zoom, x: camera.x * factor, y: camera.y * factor };
}

/** Y-down stage centre the projection subtracts; the stage default when unset. */
export function cameraCenter(camera: Camera) {
  return camera.center ?? { x: 0, y: -145 };
}

/**
 * The stage placement PixiJS uses: `scale` in CSS pixels per rig unit and the
 * offset of the rig origin from the pane centre.
 */
export function cameraProjection(camera: Camera, pixelsPerUnit = 1) {
  const scale = camera.zoom * pixelsPerUnit;
  const center = cameraCenter(camera);
  return {
    scale,
    x: camera.x - center.x * scale,
    y: camera.y - center.y * scale,
  };
}

/**
 * Stage chrome geometry for one camera: the grid cell in CSS pixels, the
 * pane placement of the grid background and the two world-axis offsets.
 *
 * The PixiJS stage paints its grid as a CSS background and its axes as two
 * absolutely positioned lines. The Rust pane reproduces both from these
 * numbers, so switching renderer never moves the grid or an axis.
 */
export function stageGrid(camera: Camera, pixelsPerUnit = 1) {
  const { x, y, scale } = cameraProjection(camera, pixelsPerUnit);
  const step = 24 * 2 ** (Math.log2(scale) - Math.floor(Math.log2(scale)));
  return {
    step,
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `calc(50% + ${(x % step) + step / 2}px) calc(50% + ${(y % step) + step / 2}px)`,
    /** Offset of the world X axis from the pane's vertical centre. */
    axisX: y,
    /** Offset of the world Y axis from the pane's horizontal centre. */
    axisY: x,
  };
}

export type World = { x: number; y: number };
export type Screen = { x: number; y: number };

/** One presentation, in device pixels, for the current pane and camera. */
export type StageView = {
  /** CSS size of the canvas pane. */
  widthCss: number;
  heightCss: number;
  /** Backing-store size of the canvas in device pixels. */
  width: number;
  height: number;
  /** Capped device pixel ratio the backing store uses. */
  ratio: number;
  /** Rig units per CSS pixel conversion from the document. */
  pixelsPerUnit: number;
  /** Camera zoom, in CSS pixels per rig unit before `pixelsPerUnit`. */
  zoom: number;
  /** Camera zoom times `pixelsPerUnit`, in CSS pixels per rig unit. */
  scale: number;
  /** Device pixels per rig unit. */
  unit: number;
  /** `+1`, or `-1` when the view is mirrored on X. */
  signX: number;
  /** Camera pivot in device pixels. */
  pivotX: number;
  pivotY: number;
  /** Presentation offset in device pixels, before the renderer's Y flip. */
  offsetX: number;
  offsetY: number;
  /** Presentation height in device pixels; the Y flip uses this. */
  frameHeight: number;
  mirrored: boolean;
  /** CSS position of the world origin, for the shared overlay transform. */
  originX: number;
  originY: number;
};

/** Backing-store size for a CSS pane, rounded the way the stage sizes it. */
export function backingSize(widthCss: number, heightCss: number, ratio: number) {
  return {
    width: Math.max(1, Math.round(widthCss * ratio)),
    height: Math.max(1, Math.round(heightCss * ratio)),
  };
}

/**
 * Device-pixel ratio a pane may actually use for its surface.
 *
 * The renderer publishes the largest texture side its device accepts, and the
 * surface and the frame camera must share one ratio. A pane wide enough at
 * ratio 2 to exceed that side is capped here instead of asking the renderer for
 * a surface beyond its negotiated limits.
 */
export function boundedBackingRatio(
  deviceRatio: number,
  maxTextureDimension: number,
  widthCss: number,
  heightCss: number,
): number {
  if (!(deviceRatio > 0)) return deviceRatio;
  if (!(Number.isFinite(maxTextureDimension) && maxTextureDimension > 0))
    return deviceRatio;
  return Math.min(
    deviceRatio,
    maxTextureDimension / Math.max(widthCss, heightCss, 1),
  );
}

/** Build the shared presentation for one pane size, camera and mirror state. */
export function stageView(
  camera: Camera,
  pixelsPerUnit: number,
  widthCss: number,
  heightCss: number,
  ratio: number,
  mirrored = false,
): StageView {
  const { scale } = cameraProjection(camera, pixelsPerUnit);
  const center = cameraCenter(camera);
  const { width, height } = backingSize(widthCss, heightCss, ratio);
  const unit = scale * ratio;
  const signX = mirrored ? -1 : 1;
  const pivotX = (widthCss / 2 + camera.x) * ratio;
  const pivotY = (heightCss / 2 + camera.y) * ratio;
  return {
    widthCss,
    heightCss,
    width,
    height,
    ratio,
    pixelsPerUnit,
    zoom: camera.zoom,
    scale,
    unit,
    signX,
    pivotX,
    pivotY,
    // A mirrored camera reflects the pane about the pan position, matching the
    // PixiJS stage; the centre only enters through its Y-down sign.
    offsetX: pivotX - signX * center.x * unit,
    offsetY: height - pivotY + center.y * unit,
    frameHeight: height,
    mirrored,
    originX: widthCss / 2 + camera.x - signX * center.x * scale,
    originY: heightCss / 2 + camera.y - center.y * scale,
  };
}

/**
 * Presentation numbers the WebGPU frame takes, in binding order.
 *
 * The renderer multiplies the document's pixels-per-unit by `scale`, so `scale`
 * is only the camera zoom and device ratio; `offset` and `frameHeight` are
 * device pixels, and `mirrorX` is the PixiJS preview reflection.
 */
export function presentationOf(view: StageView) {
  return {
    scale: view.zoom * view.ratio,
    offsetX: view.offsetX,
    offsetY: view.offsetY,
    frameHeight: view.frameHeight,
    mirrorX: view.mirrored,
  };
}

/**
 * The same camera as the overlay `ViewTransform` shared with future WebGPU
 * overlay drawing: the CSS position of the world origin, CSS pixels per rig
 * unit and the mirror flag. A mirrored stage reflects about the pan position,
 * so this origin is the only value the overlay builders need to stay aligned.
 */
export function overlayTransform(view: StageView) {
  return {
    x: view.originX,
    y: view.originY,
    scale: view.scale,
    mirror: view.mirrored,
  };
}

/** Device-pixel position of one world point, matching the renderer's frame. */
export function worldToDevice(view: StageView, point: World): [number, number] {
  return [
    point.x * view.unit * view.signX + view.offsetX,
    view.frameHeight - (point.y * view.unit + view.offsetY),
  ];
}

/** CSS-pixel position of one world point inside the canvas. */
export function worldToScreen(view: StageView, point: World): Screen {
  const [x, y] = worldToDevice(view, point);
  return { x: x / view.ratio, y: y / view.ratio };
}

/** World point under one CSS-pixel canvas position; exact inverse of the frame. */
export function screenToWorld(view: StageView, point: Screen): World {
  const x = point.x * view.ratio;
  const y = point.y * view.ratio;
  return {
    x: (x - view.offsetX) / (view.unit * view.signX),
    y: (view.frameHeight - y - view.offsetY) / view.unit,
  };
}
