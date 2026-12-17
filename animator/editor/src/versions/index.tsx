import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, GitCompareArrows, X } from "lucide-react";
import type { ImageAssets } from "../imageAssets";
import {
  renderComparisonPreview,
  type ComparisonVersion,
} from "../preview";
import { createAnimatorSession, type AnimatorSession } from "../session";
import type { AnimDocument } from "../session/types";
import "./versions.css";

/**
 * One immutable document version the comparison can show. The text is a plain
 * `JSON.stringify` of a snapshot, so a version can never alias the live store.
 */
export type DocumentVersion = {
  label: string;
  revision: number;
  text: string;
};

/** Capture a detached copy of a document at one revision. */
export function captureVersion(
  document: AnimDocument,
  revision: number,
  label: string,
): DocumentVersion {
  return { label, revision, text: JSON.stringify(document) };
}

export type VersionsContext = {
  images: ImageAssets;
  skin: string;
  clip: string | null;
  pause: () => void;
  /** Live project document as it stands when the dialog opens. */
  current: DocumentVersion;
  /** Session-local baseline, captured when the project opened. */
  baseline: DocumentVersion;
  /** Replace the baseline with the live document, explicitly. */
  replaceBaseline: () => void;
};

/** One loaded version: an isolated session plus the document it was loaded from. */
type Side = {
  version: DocumentVersion;
  session: AnimatorSession;
  document: AnimDocument;
};

const CELL = 320;

const seconds = (value: number) => `${value.toFixed(3)} s`;

/** A clip both versions still hold, preferring the one the editor shows. */
function commonClip(documents: AnimDocument[], preferred: string | null) {
  const [first] = documents;
  if (!first) return null;
  const shared = first.clips.filter((clip) =>
    documents.every((document) =>
      document.clips.some((other) => other.id === clip.id),
    ),
  );
  return (
    shared.find((clip) => clip.id === preferred)?.id ??
    shared.find((clip) => clip.duration_s > 0)?.id ??
    shared[0]?.id ??
    null
  );
}

/**
 * Versions beside the Clip mixer's Transitions and Compare. The dialog is
 * preview-only: both sides are isolated sessions, so switching A/B or scrubbing
 * cannot write the live document, its revision or either history stack.
 */
export function Versions(context: VersionsContext) {
  const [open, show] = useState(false);
  return (
    <div className="rhLaunch vsLaunch">
      <button
        aria-haspopup="dialog"
        onClick={() => {
          context.pause();
          show(true);
        }}
      >
        <GitCompareArrows />
        Versions
      </button>
      {open &&
        createPortal(
          <Studio {...context} close={() => show(false)} />,
          document.body,
        )}
    </div>
  );
}

function Studio({
  images,
  skin,
  clip,
  current,
  baseline,
  replaceBaseline,
  close,
}: VersionsContext & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [swapped, swap] = useState(false);
  const [sides, setSides] = useState<Side[] | null>(null);
  const [png, setPng] = useState("");
  const [error, report] = useState("");
  const [busy, setBusy] = useState(true);
  const [time, seek] = useState(0);

  const duration = useMemo(() => {
    if (!sides) return 0;
    const shared = commonClip(
      sides.map((side) => side.document),
      clip,
    );
    if (!shared) return 0;
    const lengths = sides
      .map(
        (side) =>
          side.document.clips.find((item) => item.id === shared)?.duration_s ??
          0,
      )
      .filter((value) => value > 0);
    // A shared scrub time must be valid in both versions.
    return lengths.length ? Math.min(...lengths) : 0;
  }, [sides, clip]);

  // One throwaway WASM store per version, rebuilt only when a version changes.
  useEffect(() => {
    let cancelled = false;
    const built: Side[] = [];
    setSides(null);
    setBusy(true);
    (async () => {
      try {
        for (const version of [current, baseline]) {
          const session = await createAnimatorSession();
          if (cancelled) {
            session.dispose();
            return;
          }
          session.loadJson(version.text);
          built.push({
            version,
            session,
            document: session.snapshot().document,
          });
        }
        if (!cancelled) setSides(built);
      } catch (cause) {
        if (!cancelled) {
          report(String(cause));
          setBusy(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      built.forEach((side) => side.session.dispose());
    };
  }, [current.text, baseline.text]);

  // One render call per change: the shared renderer fits both versions from the
  // union of their bounds, so the rows always share one time and one scale.
  useEffect(() => {
    if (!sides || sides.length < 2) return;
    let cancelled = false;
    setBusy(true);
    const shown = Math.min(time, duration);
    const handle = window.setTimeout(() => {
      const order = swapped ? [sides[1], sides[0]] : sides;
      const shared = commonClip(
        order.map((side) => side.document),
        clip,
      );
      const versions = order.map(
        (side): ComparisonVersion => ({
          session: side.session,
          label: `${side.version.label} · r${side.version.revision}`,
        }),
      ) as [ComparisonVersion, ComparisonVersion];
      renderComparisonPreview(
        versions,
        images,
        { clip: shared, skin },
        {
          times_s: [shown],
          cell_width: CELL,
          cell_height: CELL,
          columns: 1,
          bones: false,
        },
      )
        .then((data) => {
          if (cancelled) return;
          report("");
          setPng(data);
          setBusy(false);
        })
        .catch((cause) => {
          if (cancelled) return;
          report(String(cause));
          setBusy(false);
        });
    }, 40);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [sides, swapped, time, duration, images, skin, clip]);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Keys aimed at the modal must not reach the editor's global shortcuts.
    const guard = (event: KeyboardEvent) => {
      if (event.target === document.body && element.open)
        event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", guard, true);
    return () => {
      window.removeEventListener("keydown", guard, true);
      element.close();
    };
  }, []);

  const order = sides && swapped ? [sides[1], sides[0]] : sides;
  const label = "Version comparison";
  return (
    <dialog
      ref={dialog}
      className="rhStudio vsStudio"
      aria-label={label}
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="rhHeader">
        <strong>Versions</strong>
        <div className="rhTabs">
          <button
            aria-label="Swap versions"
            disabled={!sides}
            onClick={() => swap((value) => !value)}
          >
            <ArrowLeftRight />
            Swap A/B
          </button>
        </div>
        <button aria-label="Close versions" onClick={close}>
          <X />
        </button>
      </div>
      <div className="vsBody">
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <img
            className="vsSheet"
            alt={label}
            aria-busy={busy}
            src={png ? `data:image/png;base64,${png}` : undefined}
          />
        )}
        {order && (
          <ol className="vsOrder">
            {order.map((side, index) => (
              <li key={side.version.label + side.version.revision}>
                <b>{index ? "B" : "A"}</b>
                <span>{side.version.label}</span>
                <small>revision {side.version.revision}</small>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="rhTransport">
        <input
          type="range"
          aria-label="Versions time"
          min={0}
          max={duration}
          step="any"
          value={Math.min(time, duration)}
          onChange={(event) => seek(event.target.valueAsNumber)}
        />
        <output>
          {seconds(Math.min(time, duration))} / {seconds(duration)}
        </output>
        <button
          onClick={replaceBaseline}
          disabled={current.text === baseline.text}
        >
          Replace baseline
        </button>
      </div>
      <div className="rhNote">
        Preview only · Both rows share one time and one scale, switching A/B
        keeps the document, revision and history unchanged, and closing returns
        to the editor where you left it.
      </div>
    </dialog>
  );
}
