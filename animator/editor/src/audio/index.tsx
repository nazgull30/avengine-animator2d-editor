import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Music, Trash2, Volume2, VolumeX } from "lucide-react";
import {
  audioKind,
  guideDefaults,
  guideDrift,
  guideTime,
  guideTransport,
  trackIdentity,
  webAudioSink,
  type GuideSamples,
  type GuideSettings,
} from "./reference";
import "../reference/reference.css";
import { AudioWaveform } from "./waveform";

type Entry = { samples: GuideSamples; settings: GuideSettings; muted: boolean };

/** One engine per mounted editor, so a project cannot hear the previous one. */
function engine() {
  const ctx = new AudioContext();
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  const transport = guideTransport(webAudioSink(ctx, gain), () => undefined);
  return { ctx, gain, transport };
}

export type AudioGuide = ReturnType<typeof useReferenceAudio>;

/**
 * Session-only reference audio for the selected clip. Nothing is persisted: the
 * decoded track belongs to this editor mount and is dropped with the clip, on a
 * project change (the editor remounts) or on unmount, when the context closes.
 */
export function useReferenceAudio(input: {
  clip: string | undefined;
  clips: readonly { id: string }[];
  time_s: number;
  playing: boolean;
}) {
  const { clip, clips, time_s, playing } = input;
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(() => new Map());
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef<ReturnType<typeof engine> | null>(null);
  const token = useRef(0);
  const current = clip ? entries.get(clip) : undefined;

  const ensure = useCallback(() => (running.current ??= engine()), []);

  useEffect(() => () => {
    running.current?.transport.dispose();
    running.current?.gain.disconnect();
    void running.current?.ctx.close();
    running.current = null;
  }, []);

  // A track never outlives its clip, and the map never grows past the document.
  useEffect(() => {
    const ids = new Set(clips.map((entry) => entry.id));
    setEntries((previous) => {
      const kept = new Map<string, Entry>();
      let changed = false;
      for (const [id, entry] of previous) {
        if (ids.has(id)) kept.set(id, entry);
        else changed = true;
      }
      return changed ? kept : previous;
    });
  }, [clips]);

  const load = useCallback(async (file: File) => {
    if (!clip) {
      report("Select a clip before loading reference audio.");
      return;
    }
    const mine = ++token.current;
    setBusy(true);
    try {
      audioKind(file);
      const { ctx } = ensure();
      await ctx.resume();
      const data = await file.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      if (mine !== token.current) return;
      if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) {
        throw new Error("This audio file is empty.");
      }
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
        buffer.getChannelData(index).slice());
      const samples: GuideSamples = {
        id: trackIdentity(file, clip),
        clip,
        name: file.name,
        duration_s: buffer.duration,
        sample_rate: buffer.sampleRate,
        channels,
      };
      setEntries((previous) => new Map(previous)
        .set(clip, { samples, settings: guideDefaults, muted: false }));
      report("");
    } catch (e) {
      if (mine === token.current) report(e instanceof Error ? e.message : "Cannot open this audio file.");
    } finally {
      if (mine === token.current) setBusy(false);
    }
  }, [clip, ensure]);

  const remove = useCallback(() => {
    token.current++;
    if (!clip) return;
    setEntries((previous) => {
      if (!previous.has(clip)) return previous;
      const next = new Map(previous);
      next.delete(clip);
      return next;
    });
    report("");
  }, [clip]);

  const change = useCallback((patch: Partial<GuideSettings>) => {
    if (!clip) return;
    setEntries((previous) => {
      const entry = previous.get(clip);
      if (!entry) return previous;
      return new Map(previous).set(clip, { ...entry, settings: { ...entry.settings, ...patch } });
    });
  }, [clip]);

  const mute = useCallback((muted: boolean) => {
    if (!clip) return;
    setEntries((previous) => {
      const entry = previous.get(clip);
      if (!entry) return previous;
      return new Map(previous).set(clip, { ...entry, muted });
    });
  }, [clip]);

  const active = current?.samples;
  useLayoutEffect(() => {
    const engine = running.current;
    if (!engine) return;
    if (active) engine.transport.load(active);
    else engine.transport.clear();
  }, [active]);

  // Measured in the sync effect so the readout pairs one sound position with
  // the playhead it was actually reconciled against, not with a later frame.
  const [readout, setReadout] = useState({ position: 0, playhead: 0, drift: 0, state: "" });
  useLayoutEffect(() => {
    const engine = running.current;
    if (!engine || !active || !current) return;
    const { duration_s } = active;
    engine.transport.sync({ time_s, playing, muted: current.muted, settings: current.settings });
    const position = engine.transport.position();
    const target = guideTime(time_s, duration_s, current.settings);
    const drift = target === undefined
      ? 0
      : guideDrift(position, target, duration_s, current.settings.loop);
    const state = engine.ctx.state;
    setReadout((previous) =>
      Math.abs(previous.position - position) < 0.0005 &&
      Math.abs(previous.playhead - time_s) < 0.0005 &&
      Math.abs(previous.drift - drift) < 0.0005 &&
      previous.state === state
        ? previous
        : { position, playhead: time_s, drift, state });
  }, [current, active, time_s, playing]);

  return {
    clip,
    track: current,
    busy,
    error,
    load,
    remove,
    change,
    mute,
    readout,
  };
}

export type AudioReferenceControlsProps = {
  guide: AudioGuide;
  clipName: string | undefined;
  /** Editor time of the playhead, for the waveform cursor. */
  time_s: number;
  /** Clip duration; the waveform spans exactly this much editor time. */
  duration_s: number;
};

const ms = (value: number) => `${Math.round(value * 1000)} ms`;

/** Load, replace, mute and remove the reference track of the selected clip. */
export function AudioReferenceControls({
  guide, clipName, time_s, duration_s,
}: AudioReferenceControlsProps) {
  const picker = useRef<HTMLInputElement>(null);
  const { track, error, busy, readout } = guide;
  const { settings, muted, samples } = track ?? { settings: guideDefaults, muted: false, samples: undefined };

  function number(key: "offset_s" | "speed", label: string, step: number, min?: number, max?: number) {
    const value = settings[key];
    return (
      <label>{label}
        <input key={value} type="number" defaultValue={value} step={step} min={min} max={max}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.value = String(value);
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const n = e.currentTarget.valueAsNumber;
            if (Number.isFinite(n)) guide.change({ [key]: Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)) });
            e.currentTarget.value = String(value);
          }} />
      </label>
    );
  }

  return (
    <section className="ghostControls" aria-label="Reference audio">
      <div className="ghostRow">
        <strong>Reference audio</strong>
        {samples && <>
          <button type="button" aria-label={muted ? "Unmute audio reference" : "Mute audio reference"}
            aria-pressed={muted} onClick={() => guide.mute(!muted)}
            title={muted ? "Hear the reference again" : "Silence the reference without removing it"}>
            {muted ? <VolumeX /> : <Volume2 />}
          </button>
          <button type="button" aria-label="Remove audio reference" onClick={guide.remove}><Trash2 /></button>
        </>}
      </div>
      <input hidden ref={picker} type="file"
        accept=".wav,.wave,.mp3,.ogg,.oga,.opus,.m4a,.aac,.flac,.webm,audio/*"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void guide.load(file);
        }} />
      <button type="button" className="ghostPick" aria-label="Choose audio"
        onClick={() => picker.current?.click()}>
        <Music />
        <span title={samples?.name}>{samples?.name ?? (busy ? "Decoding audio" : "Choose audio")}</span>
      </button>
      {error && <span role="alert">{error}</span>}
      {samples && <>
        <span className="audioIdentity">
          {samples.name} · {samples.duration_s.toFixed(2)} s · {samples.channels.length === 1 ? "mono" : "stereo"}
        </span>
        <div className="ghostFields">
          {number("offset_s", "Offset · s", 0.01)}
          {number("speed", "Speed ×", 0.05, 0.01, 100)}
        </div>
        <label className="ghostRow">
          <input type="checkbox" checked={settings.loop} onChange={() => guide.change({ loop: !settings.loop })} />
          Loop audio
        </label>
        <span className="audioReadout">
          {`pos ${readout.position.toFixed(3)} s · playhead ${readout.playhead.toFixed(3)} s · Δ ${ms(readout.drift)} · ctx ${readout.state}`}
        </span>
        <AudioWaveform samples={samples} settings={settings}
          time_s={time_s} duration_s={duration_s} />
      </>}
      <small>
        {clipName ? `Clip “${clipName}” · ` : ""}Session only · Not saved or exported
      </small>
    </section>
  );
}
