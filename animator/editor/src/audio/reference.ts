// Session-only reference audio, shared by the guide controls today and the
// waveform and cue tasks next.
//
// One decoded track belongs to exactly one clip. The mapping from playhead
// seconds to source seconds is the same function the ghost reference already
// uses (`mapSourceTime`), so an offset, a speed or a loop means the same thing
// for a picture and for a sound. Nothing here touches the document, the
// revision, the undo history or the portable format: the track lives in editor
// memory and is released when the clip disappears or the editor unmounts.
//
// The transport talks to a `GuideSink` rather than to Web Audio directly, so
// the seek, pause, resume and loop rules are testable as data in Node.

// The `.ts` specifier lets the data-only Node test load this module directly.
import { mapSourceTime } from "../reference/media.ts";

/** Playhead-to-source mapping of one audio reference. */
export type GuideSettings = {
  /** Positive offsets start the editor later in the source, as for ghost video. */
  offset_s: number;
  speed: number;
  loop: boolean;
};

export const guideDefaults: GuideSettings = { offset_s: 0, speed: 1, loop: true };

/** Decoded mono or stereo samples, kept so a waveform can be drawn later. */
export type GuideSamples = {
  /** Stable identity of the decoded file, independent of the clip slot. */
  id: string;
  clip: string;
  name: string;
  duration_s: number;
  sample_rate: number;
  channels: readonly Float32Array[];
};

/** One audible run of the decoded samples. */
export type GuideVoice = { stop(): void };

export type GuideSink = {
  /** Seconds on the audio clock, monotonic while the context runs. */
  now(): number;
  start(samples: GuideSamples, offset_s: number, loop: boolean): GuideVoice;
};

/** Largest position error, in seconds, before the voice is restarted. */
export const guideTolerance_s = 0.05;

const AUDIO = /^audio\/(x-)?(wav|wave|mpeg|mp3|ogg|vorbis|webm|mp4|x-m4a|aac|flac)$/i;
const AUDIO_EXT = /\.(wav|wave|mp3|ogg|oga|opus|m4a|aac|flac|webm)$/i;

/** Local audio only; the file never leaves the browser. */
export function audioKind(file: { type: string; name: string }): "audio" {
  if (AUDIO.test(file.type)) return "audio";
  if (!file.type && AUDIO_EXT.test(file.name)) return "audio";
  throw new Error("Choose a local audio file, such as WAV, MP3, OGG or M4A.");
}

/** The identity shown in the controls: file, clip and lifetime. */
export function trackIdentity(file: { name: string; size: number; lastModified: number },
  clip: string) {
  return `${clip}:${file.name}:${file.size}:${file.lastModified}`;
}

/** Playhead seconds mapped onto the source, wrapping only when looping. */
export function guideTime(time_s: number, duration: number, settings: GuideSettings) {
  return mapSourceTime(time_s, duration, settings);
}

/** Shortest signed distance from the mapped target, in seconds. */
export function guideDrift(position: number, target: number, duration: number, loop: boolean) {
  if (!loop || !Number.isFinite(duration) || duration <= 0) return position - target;
  const raw = (position - target) % duration;
  const wrapped = raw < 0 ? raw + duration : raw;
  return wrapped > duration / 2 ? wrapped - duration : wrapped;
}

export type GuideInput = {
  time_s: number;
  playing: boolean;
  muted: boolean;
  settings: GuideSettings;
};

/** Keep the decoded samples and follow the playhead with at most one voice. */
export function guideTransport(sink: GuideSink, fail: (message: string) => void) {
  let samples: GuideSamples | undefined;
  let voice: GuideVoice | undefined;
  let startedAt = 0;
  let startOffset = 0;
  let looped = true;
  let parked = 0;
  let disposed = false;

  function halt() {
    const running = voice;
    voice = undefined;
    if (!running) return;
    try {
      running.stop();
    } catch {
      // A stopped or already-ended source is not an editor error.
    }
  }

  function position() {
    if (!voice || !samples) return parked;
    const duration = samples.duration_s;
    const raw = startOffset + (sink.now() - startedAt);
    if (!looped) return Math.max(0, Math.min(duration, raw));
    const wrapped = raw % duration;
    return wrapped < 0 ? wrapped + duration : wrapped;
  }

  function start(target: number, loop: boolean) {
    halt();
    if (!samples) return;
    startedAt = sink.now();
    startOffset = target;
    looped = loop;
    parked = target;
    try {
      voice = sink.start(samples, target, loop);
    } catch (error) {
      fail(error instanceof Error ? error.message : "Cannot play this audio.");
      voice = undefined;
    }
  }

  return {
    load(next: GuideSamples) {
      halt();
      samples = next;
      parked = 0;
    },
    clear() {
      halt();
      samples = undefined;
      parked = 0;
    },
    /** Reconcile the voice with the playhead; safe to call every frame. */
    sync({ time_s, playing, muted, settings }: GuideInput) {
      if (disposed) return;
      const duration = samples?.duration_s ?? 0;
      const target = samples ? guideTime(time_s, duration, settings) : undefined;
      if (!samples || !playing || muted || target === undefined) {
        if (voice) halt();
        if (target !== undefined) {
          parked = target;
          looped = settings.loop;
        }
        return;
      }
      const current = voice ? position() : undefined;
      if (current === undefined) return start(target, settings.loop);
      const drift = guideDrift(current, target, duration, settings.loop);
      if (Math.abs(drift) > guideTolerance_s || looped !== settings.loop) {
        start(target, settings.loop);
      }
    },
    /** Audible position while playing, parked mapped position while paused. */
    position,
    get samples() {
      return samples;
    },
    dispose() {
      disposed = true;
      halt();
      samples = undefined;
    },
  };
}

/** Web Audio sink: one buffer source per run, built from the decoded channels. */
export function webAudioSink(ctx: AudioContext, destination: AudioNode) {
  const buffers = new WeakMap<GuideSamples, AudioBuffer>();
  function bufferFor(samples: GuideSamples) {
    const cached = buffers.get(samples);
    if (cached) return cached;
    const buffer = ctx.createBuffer(samples.channels.length,
      samples.channels[0]?.length ?? 0, samples.sample_rate);
    samples.channels.forEach((channel, index) => buffer.getChannelData(index).set(channel));
    buffers.set(samples, buffer);
    return buffer;
  }
  const sink: GuideSink = {
    now: () => ctx.currentTime,
    start(samples, offset_s, loop) {
      if (ctx.state === "suspended") void ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = bufferFor(samples);
      if (loop) {
        source.loop = true;
        source.loopStart = 0;
        source.loopEnd = samples.duration_s;
      }
      source.connect(destination);
      source.start(0, Math.min(offset_s, samples.duration_s));
      return {
        stop() {
          source.onended = null;
          try {
            source.stop();
          } catch {
            // Already ended; the voice is gone either way.
          }
          source.disconnect();
        },
      };
    },
  };
  return sink;
}
