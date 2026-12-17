import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Music, Trash2, Volume2, VolumeX, Crosshair, Flag } from "lucide-react";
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
import { addCue, cueAtPlayhead, cueSeconds, cueTime, removeCue, type CuePick } from "./cues";
import { AudioWaveform } from "./waveform";

type Entry = {
  samples: GuideSamples;
  settings: GuideSettings;
  muted: boolean;
  /** Markers, in source seconds; they belong to this decoded track alone. */
  cues: readonly number[];
  /** Selected marker repetition, if the author picked one on the strip. */
  pick?: CuePick;
};

const noEntry = { settings: guideDefaults, muted: false, cues: [], samples: undefined };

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
  /** Clip duration, so a marker can name every repetition the strip holds. */
  clip_duration_s: number;
  playing: boolean;
}) {
  const { clip, clips, time_s, playing, clip_duration_s } = input;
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
        .set(clip, { samples, settings: guideDefaults, muted: false, cues: [] }));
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

  // A marker belongs to one decoded track, so replacing that track starts a new
  // set and a failed decode keeps the markers of the track already loaded.
  const cues = current?.cues ?? [];
  const pick = current?.pick;
  const mark = useCallback(() => {
    const entry = current;
    if (!clip || !entry) return;
    try {
      const at = cueAtPlayhead(time_s, entry.settings, entry.samples.duration_s);
      if (at === undefined) throw new Error("The playhead is not over any part of this reference.");
      const next = addCue(entry.cues, at);
      // The new marker becomes the selection, ready for one snap.
      setEntries((previous) => {
        const kept = previous.get(clip);
        if (!kept) return previous;
        return new Map(previous).set(clip, {
          ...kept, cues: next, pick: { source_s: at, cycle: 0 },
        });
      });
      report("");
    } catch (e) {
      report(e instanceof Error ? e.message : "Cannot mark this moment.");
    }
  }, [clip, current, time_s]);
  const unmark = useCallback(() => {
    if (!clip) return;
    setEntries((previous) => {
      const entry = previous.get(clip);
      if (!entry?.pick) return previous;
      const next = removeCue(entry.cues, entry.pick.source_s);
      return new Map(previous).set(clip, { ...entry, cues: next, pick: undefined });
    });
    report("");
  }, [clip]);
  const choose = useCallback((chosen: CuePick | undefined) => {
    if (!clip) return;
    setEntries((previous) => {
      const entry = previous.get(clip);
      if (!entry) return previous;
      return new Map(previous).set(clip, { ...entry, pick: chosen });
    });
  }, [clip]);
  // Editor time of the picked repetition; undefined once the mapping no longer
  // reaches it, so a snap can never use a stale position.
  const cueTime_s = pick && current
    ? cueTime(pick, current.settings, current.samples.duration_s, clip_duration_s)
    : undefined;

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
    cues,
    pick,
    mark,
    unmark,
    choose,
    /** Editor time of the picked marker repetition, when it is still audible. */
    cueTime_s,
  };
}

export type AudioReferenceControlsProps = {
  guide: AudioGuide;
  clipName: string | undefined;
  /** Editor time of the playhead, for the waveform cursor. */
  time_s: number;
  /** Clip duration; the waveform spans exactly this much editor time. */
  duration_s: number;
  /** Key selection a picked marker can snap; absent outside key editing. */
  snap?: AudioCueSnapTarget;
};

/** The key edit a marker can snap: how many keys are selected and how to move them. */
export type AudioCueSnapTarget = {
  keys: number;
  snap: (time_s: number) => void;
};

const ms = (value: number) => `${Math.round(value * 1000)} ms`;

/** Load, replace, mute and remove the reference track of the selected clip. */
export function AudioReferenceControls({
  guide, clipName, time_s, duration_s, snap,
}: AudioReferenceControlsProps) {
  const picker = useRef<HTMLInputElement>(null);
  const { track, error, busy, readout, cues, pick, cueTime_s } = guide;
  const { settings, muted, samples } = track ?? noEntry;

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
        <div className="audioCues" role="group" aria-label="Audio markers">
          <button type="button" aria-label="Add audio marker at playhead"
            title="Mark the moment of the reference under the playhead"
            onClick={guide.mark}><Flag size={14} />Marker</button>
          <button type="button" aria-label="Remove audio marker" disabled={!pick}
            title="Drop the selected marker" onClick={guide.unmark}><Trash2 size={14} /></button>
          <button type="button" aria-label="Snap key to audio marker"
            disabled={cueTime_s === undefined || !snap?.keys}
            title={cueTime_s === undefined
              ? "Select a marker and a key to snap"
              : `Move the selected keys so the first lands on ${cueSeconds(cueTime_s)}`}
            onClick={() => cueTime_s !== undefined && snap?.snap(cueTime_s)}>
            <Crosshair size={14} />Snap key
          </button>
        </div>
        <span className="audioCueReadout" aria-live="polite">
          {`${cues.length} ${cues.length === 1 ? "marker" : "markers"}`}
          {cueTime_s === undefined ? "" : ` · selected ${cueSeconds(cueTime_s)}`}
        </span>
        <AudioWaveform samples={samples} settings={settings}
          time_s={time_s} duration_s={duration_s}
          cues={cues} pick={pick} onPick={guide.choose} />
      </>}
      <small>
        {clipName ? `Clip “${clipName}” · ` : ""}Session only · Not saved or exported
      </small>
    </section>
  );
}
