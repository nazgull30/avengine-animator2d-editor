export type ReferenceSettings = {
  visible: boolean;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  offset_s: number;
  speed: number;
  loop: boolean;
};

export const defaults: ReferenceSettings = {
  visible: true, opacity: 0.4, scale: 1, x: 0, y: 0,
  offset_s: 0, speed: 1, loop: false,
};

export function mediaKind(file: Pick<File, "type" | "name">) {
  if (/^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(file.type)) return "image";
  if (/^video\/(mp4|webm|ogg|quicktime|x-m4v)$/i.test(file.type)) return "video";
  if (!file.type) {
    if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.name)) return "image";
    if (/\.(mp4|webm|ogv|mov|m4v)$/i.test(file.name)) return "video";
  }
  throw new Error("Choose a local raster image or video, such as PNG, MP4 or WebM.");
}

// A positive offset starts the editor at a later point in the source.
export function mapSourceTime(time_s: number, duration: number,
  { offset_s, speed, loop }: Pick<ReferenceSettings, "offset_s" | "speed" | "loop">) {
  const t = time_s * speed + offset_s;
  if (!Number.isFinite(t) || !Number.isFinite(duration) || duration <= 0) return;
  if (!loop) return Math.max(0, Math.min(duration, t));
  const remainder = t % duration;
  return remainder < 0 ? remainder + duration : remainder || 0;
}

// A positive offset starts the editor at a later point in the source.
export function referenceTime(time_s: number, duration: number, settings: ReferenceSettings) {
  return mapSourceTime(time_s, duration, settings);
}

// Keep at most one decoder seek in flight. `seeked` consumes the newest target,
// not a queue of intermediate frames that the editor has already passed.
export function videoFollower(video: HTMLVideoElement, fail: () => void) {
  let requested = 0;
  let settings = defaults;
  let last: number | undefined;
  let disposed = false;
  function sync() {
    if (disposed || !settings.visible || video.readyState < 1 || video.seeking) return;
    const target = referenceTime(requested, video.duration, settings);
    if (target === undefined || !video.videoWidth) return fail();
    if (target === last) return;
    last = target;
    try {
      if (video.currentTime !== target) video.currentTime = target;
    } catch {
      fail();
    }
  }
  video.muted = true;
  video.pause();
  video.addEventListener("loadedmetadata", sync);
  video.addEventListener("seeked", sync);
  return {
    update(time_s: number, next: ReferenceSettings) {
      requested = time_s;
      settings = next;
      sync();
    },
    dispose() {
      disposed = true;
      video.removeEventListener("loadedmetadata", sync);
      video.removeEventListener("seeked", sync);
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };
}
