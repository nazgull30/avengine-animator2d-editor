import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ZoomIn, ZoomOut } from "lucide-react";
import type { GuideSamples, GuideSettings } from "./reference.ts";
import { waveColumns, wavePeaks } from "./peaks.ts";

const height = 48;
const zooms = [1, 2, 4, 8, 16];

export type AudioWaveformProps = {
  samples: GuideSamples;
  settings: GuideSettings;
  /** Editor time of the playhead, in seconds. */
  time_s: number;
  /** Clip duration; the strip spans exactly this much editor time. */
  duration_s: number;
};

/**
 * Peaks of the decoded track drawn on the clip's own editor timeline. The
 * columns come from the same offset, speed and loop mapping the transport
 * plays, so a zoom or a scroll only changes the scale, never the alignment.
 */
export function AudioWaveform({ samples, settings, time_s, duration_s }: AudioWaveformProps) {
  const peaks = useMemo(() => wavePeaks(samples), [samples]);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, left: 0 });
  const [zoom, setZoom] = useState(1);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setView((previous) => {
      const next = { width: element.clientWidth, left: element.scrollLeft };
      return previous.width === next.width && previous.left === next.left ? previous : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const duration = Math.max(duration_s, 0.001);
  const content = Math.max(view.width, view.width * zoom);
  const px_per_s = view.width > 0 ? content / duration : 0;

  // A shorter clip or a zoom out must not leave the strip scrolled past its end.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const limit = Math.max(0, content - element.clientWidth);
    if (element.scrollLeft > limit) element.scrollLeft = limit;
  }, [content]);

  const first = px_per_s > 0
    ? Math.max(0, Math.min(Math.floor(content) - 1, Math.floor(view.left)))
    : 0;
  const last = px_per_s > 0
    ? Math.max(first + 1, Math.min(Math.floor(content), Math.ceil(view.left + view.width)))
    : first;
  const count = Math.max(0, last - first);
  const columns = useMemo(
    () => waveColumns(peaks, settings, {
      start_s: px_per_s > 0 ? first / px_per_s : 0, px_per_s, count,
    }),
    [peaks, settings.offset_s, settings.speed, settings.loop, first, count, px_per_s],
  );

  const head = time_s * px_per_s;
  const zoomed = zooms.indexOf(zoom);

  return (
    <div className="audioWave">
      <div className="audioWaveScale">
        <button type="button" aria-label="Zoom out waveform" title="Show more of the clip"
          disabled={zoomed <= 0} onClick={() => setZoom(zooms[Math.max(0, zoomed - 1)])}>
          <ZoomOut />
        </button>
        <code data-zoom={zoom}>{zoom}×</code>
        <button type="button" aria-label="Zoom in waveform" title="Show less of the clip in more detail"
          disabled={zoomed >= zooms.length - 1} onClick={() => setZoom(zooms[Math.min(zooms.length - 1, zoomed + 1)])}>
          <ZoomIn />
        </button>
        <button type="button" aria-label="Fit waveform" title="Fit the whole clip"
          onClick={() => {
            setZoom(1);
            if (scroller.current) scroller.current.scrollLeft = 0;
          }}>Fit</button>
      </div>
      <div className="audioWaveScroll" ref={scroller} aria-label="Audio waveform"
        data-px-per-second={px_per_s} data-duration={duration}
        onScroll={(event) => {
          const left = event.currentTarget.scrollLeft;
          setView((previous) => (previous.left === left ? previous : { ...previous, left }));
        }}>
        <div className="audioWaveContent" style={{ width: content }}>
          <svg width={content} height={height} aria-hidden="true">
            {Array.from(columns, (level, index) => {
              if (!(level > 0)) return null;
              const bar = level * (height - 2);
              return (
                <rect key={first + index} x={first + index} y={(height - bar) / 2}
                  width={1} height={bar} />
              );
            })}
          </svg>
          {head >= 0 && head <= content && <div className="audioWaveHead" data-time={time_s}
            style={{ left: head }} />}
        </div>
      </div>
    </div>
  );
}
