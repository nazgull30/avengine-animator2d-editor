import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Eye, EyeOff, Frame, ImagePlus, Trash2 } from "lucide-react";
import { defaults, mediaKind, videoFollower, type ReferenceSettings } from "./media";
import "./reference.css";

export type { ReferenceSettings } from "./media";
export type ReferenceSource = { name: string; url: string; kind: "image" | "video" };
export type ReferenceController = ReturnType<typeof useReferenceMedia>;
export type ReferenceControlsProps = { controller: ReferenceController };
export type ReferenceLayerProps = ReferenceControlsProps & { time_s: number };

// Own the URL at workspace scope, not in the collapsible controls or the stage.
export function useReferenceMedia() {
  const [source, setSource] = useState<ReferenceSource>();
  const [settings, setSettings] = useState(defaults);
  const [error, report] = useState("");
  const owned = useRef<string | undefined>(undefined);
  const release = useCallback(() => {
    if (owned.current) URL.revokeObjectURL(owned.current);
    owned.current = undefined;
  }, []);
  useLayoutEffect(() => release, [release]);
  const fail = useCallback((url: string) => {
    if (owned.current !== url) return;
    release();
    setSource(undefined);
    report("Cannot decode this reference. Try a PNG image or a browser-compatible video.");
  }, [release]);
  function select(file?: File) {
    try {
      const kind = file && mediaKind(file);
      const next: ReferenceSource | undefined = file && kind && {
        name: file.name, kind, url: URL.createObjectURL(file),
      };
      release();
      owned.current = next?.url;
      setSource(next);
      setSettings(defaults);
      report("");
    } catch (e) {
      report(e instanceof Error ? e.message : "Unable to open local file.");
    }
  }
  function change(patch: Partial<ReferenceSettings>) {
    setSettings(previous => ({ ...previous, ...patch }));
  }
  return { source, settings, error, select, change, fail };
}

export function ReferenceLayer({ controller, time_s }: ReferenceLayerProps) {
  const { source, settings, fail } = controller;
  const video = useRef<HTMLVideoElement>(null);
  const follower = useRef<ReturnType<typeof videoFollower> | null>(null);
  useLayoutEffect(() => {
    if (!video.current || !source) return;
    const el = video.current;
    follower.current = videoFollower(el, () => fail(source.url));
    el.src = source.url;
    return () => {
      follower.current?.dispose();
      follower.current = null;
    };
  }, [source, fail]);
  useLayoutEffect(() => {
    follower.current?.update(time_s, settings);
  }, [source, time_s, settings]);
  if (!source) return null;
  const { visible, opacity, x, y, scale } = settings;
  const onError = () => fail(source.url);
  return (
    <div className="ghostMedia" aria-hidden="true" hidden={!visible} style={{ opacity }}>
      <div style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}>
        {source.kind === "image" ? (
          <img key={source.url} alt="" draggable={false} src={source.url} onError={onError} />
        ) : (
          <video key={source.url} ref={video} muted playsInline preload="auto"
            disablePictureInPicture disableRemotePlayback onError={onError} />
        )}
      </div>
    </div>
  );
}

export function ReferenceControls({ controller }: ReferenceControlsProps) {
  const picker = useRef<HTMLInputElement>(null);
  const { source, settings, change, select, error } = controller;
  const { visible, loop, opacity } = settings;
  function number(key: "x" | "y" | "scale" | "offset_s" | "speed", label: string,
    step: number, min?: number, max?: number) {
    const value = settings[key];
    return (
      <label>{label}
        <input key={value} type="number" defaultValue={value} step={step} min={min} max={max}
          onKeyDown={e => {
            if (e.key === "Escape") e.currentTarget.value = String(value);
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          onBlur={e => {
            const n = e.currentTarget.valueAsNumber;
            if (Number.isFinite(n)) change({ [key]: Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)) });
            e.currentTarget.value = String(value);
          }} />
      </label>
    );
  }
  return (
    <section className="ghostControls" aria-label="Ghost reference">
      <div className="ghostRow">
        <strong>Ghost reference</strong>
        {source && <>
          <button type="button" aria-label="Show reference" aria-pressed={visible}
            onClick={() => change({ visible: !visible })}>{visible ? <Eye /> : <EyeOff />}</button>
          <button type="button" aria-label="Remove reference" onClick={() => select()}><Trash2 /></button>
        </>}
      </div>
      <input hidden ref={picker} type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.avif,.bmp,.mp4,.webm,.mov,.ogv,.m4v"
        onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) select(file);
        }} />
      <button type="button" className="ghostPick" onClick={() => picker.current?.click()}>
        <ImagePlus /><span title={source?.name}>{source?.name ?? "Choose image or video"}</span>
      </button>
      {error && <span role="alert">{error}</span>}
      {source && <>
        <label className="ghostRow">Opacity
          <input type="range" min={0} max={100} value={Math.round(opacity * 100)}
            onChange={e => change({ opacity: e.currentTarget.valueAsNumber / 100 })} />
          <span>{Math.round(opacity * 100)}%</span>
        </label>
        <div className="ghostFields">
          {number("x", "X · px", 1)}{number("y", "Y · px", 1)}
          {number("scale", "Scale ×", 0.05, 0.01, 100)}
          <button type="button" onClick={() => change({ x: 0, y: 0, scale: 1 })}><Frame />Fit</button>
          {source.kind === "video" && <>
            {number("offset_s", "Offset · s", 0.01)}{number("speed", "Speed ×", 0.05, 0.01, 100)}
          </>}
        </div>
        {source.kind === "video" && <label className="ghostRow">
          <input type="checkbox" checked={loop} onChange={() => change({ loop: !loop })} />Loop reference
        </label>}
      </>}
      <small>Local only · Not saved or exported</small>
    </section>
  );
}
