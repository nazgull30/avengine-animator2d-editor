// Pose defect checks: one clip sampled through the shared runtime diagnostics.
//
// The dialog is the editor's view of `diagnose_pose_defects`: it forwards a
// `PoseDiagnosticRequest` and renders the report. It never measures geometry
// itself, never edits the document and never touches history, so a run leaves
// the revision and the undo stack exactly as they were. Selecting a finding
// seeks its sampled time and hands the affected part to the existing mesh
// weight tools, unless the part's layer is locked.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ScanEye, X } from "lucide-react";
import type { ImageAssets } from "./imageAssets";
import { renderPreview } from "./preview";
import type { AnimatorSession } from "./session";
import type {
  AnimDocument,
  PoseDefect,
  PoseDiagnosticReport,
} from "./session/types";
import { browserLanguage, subscribeLanguage } from "./renderer/choice";
import {
  DEFAULT_POSE_THRESHOLDS,
  POSE_DEFECT_LABELS,
  POSE_SAMPLE_LIMITS,
  POSE_THRESHOLD_FIELDS,
  poseCountRows,
  poseDefectTotal,
  poseFindingKey,
  poseFindingsByTime,
  poseLocationText,
  poseMeasurement,
  poseMeasurementText,
  posePartLock,
  posePartOf,
  poseRepresentativeTimes,
  poseRequest,
  poseText,
  poseLockedNote,
  readPoseSampleCount,
  readPoseThresholds,
  type PoseLanguage,
  type PosePart,
} from "./poseValidation";
import "./poseChecks.css";

const number = (value: number) => String(Number(value.toPrecision(4)));

const seconds = (value: number) => `${Number(value.toFixed(4))}s`;

/** Cell size of the contact sheet; it fits the samples it lists. */
const CELL = 160;

function useLanguage() {
  const [language, setLanguage] = useState<PoseLanguage>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}

export type PoseChecksProps = {
  session: AnimatorSession;
  revision: number;
  clip: { id: string; duration_s: number };
  skin: string;
  doc: AnimDocument;
  images: ImageAssets;
  pause: () => void;
  /** Seek the stage to one sampled time without changing selection. */
  seek: (time_s: number) => void;
  /** Seek a finding and open its part in the existing correction tools. */
  openPart: (part: PosePart, time_s: number) => void;
};

/**
 * Sample one clip and list the shared runtime's pose defects.
 *
 * The panel is read-only: `diagnosePoseDefects` forwards the request, so the
 * document, its revision and both history stacks are unchanged by a run. Every
 * finding names its part, so the frame strip and the findings navigate to a
 * sampled time and the affected part instead of a guessed frame.
 */
export function PoseChecks(props: PoseChecksProps) {
  const { session, clip, skin, doc, images } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const language = useLanguage();
  const [report, show] = useState<PoseDiagnosticReport>();
  const [error, fail] = useState("");
  const [note, setNote] = useState<{ text: string; layer: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState("");
  const [sheetError, setSheetError] = useState("");
  const text = (key: Parameters<typeof poseText>[0]) => poseText(key, language);
  const label = (kind: PoseDefect["kind"]) => POSE_DEFECT_LABELS[kind][language];

  function analyze() {
    fail("");
    setNote(null);
    setBusy(true);
    try {
      const data = new FormData(form.current!);
      const request = poseRequest({
        clip: clip.id,
        skin,
        sampleCount: readPoseSampleCount(data),
        thresholds: readPoseThresholds(data),
        clipping: data.get("clipping") === "on",
      });
      const result = session.diagnosePoseDefects(request);
      show(result.report);
    } catch (failure) {
      show(undefined);
      fail(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  // The sheet renders representatives through the shared offscreen renderer. A
  // build without that package reports the gap and keeps the frame strip, which
  // needs no renderer.
  useEffect(() => {
    if (!report) return;
    const times = poseRepresentativeTimes(report);
    if (!times.length) return;
    let live = true;
    setSheet("");
    setSheetError("");
    void renderPreview(
      session,
      images,
      { clip: clip.id, skin },
      {
        times_s: times,
        cell_width: CELL,
        cell_height: CELL,
        columns: Math.min(4, times.length),
        bones: true,
      },
    ).then(
      (png) => {
        if (live) setSheet(`data:image/png;base64,${png}`);
      },
      (failure: unknown) => {
        if (live)
          setSheetError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [report, session, images, clip.id, skin]);

  /** Select one finding: seek its time, then open its part when it is editable. */
  function visit(finding: PoseDefect) {
    const part = posePartOf(finding);
    const lock = posePartLock(doc, part.slot);
    if (lock.locked) {
      props.seek(finding.time_s);
      setNote({
        text: poseLockedNote(lock.layer, language),
        layer: lock.layer,
      });
      return;
    }
    setNote(null);
    props.openPart(part, finding.time_s);
    // The stage, not the dialog, is where the correction happens, so the dialog
    // steps out of the way once the part is handed over.
    dialog.current!.close();
  }

  const grouped = report ? poseFindingsByTime(report) : [];
  const representatives = report ? poseRepresentativeTimes(report) : [];
  const counts = report ? poseCountRows(report.counts) : [];
  return (
    <>
      <button
        className="analyze"
        aria-haspopup="dialog"
        title={text("launch")}
        onClick={() => {
          props.pause();
          dialog.current!.showModal();
        }}
      >
        <ScanEye size={15} /> {text("launch")}
      </button>
      {createPortal(
        <dialog
          className="poseChecks"
          ref={dialog}
          aria-label={text("title")}
        >
          <div className="poseHeading">
            <ScanEye size={18} />
            <b>{text("title")}</b>
            <span>
              {clip.id} · {number(clip.duration_s)}s · {skin}
            </span>
            <button
              aria-label={text("close")}
              onClick={() => dialog.current!.close()}
            >
              <X size={17} />
            </button>
          </div>
          <div className="poseBody">
            <p className="poseIntro">{text("intro")}</p>
            <form
              ref={form}
              noValidate
              onChange={() => {
                show(undefined);
                setNote(null);
                fail("");
              }}
              onSubmit={(event) => {
                event.preventDefault();
                analyze();
              }}
            >
              <label>
                {text("samples")} ({POSE_SAMPLE_LIMITS.min}–
                {POSE_SAMPLE_LIMITS.max})
                <input
                  name="samples"
                  type="number"
                  required
                  min={POSE_SAMPLE_LIMITS.min}
                  max={POSE_SAMPLE_LIMITS.max}
                  step={1}
                  defaultValue={25}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  name="clipping"
                  defaultChecked
                />{" "}
                {text("clipping")}
              </label>
              <details className="poseThresholds">
                <summary>{text("thresholds")}</summary>
                <p>{text("thresholdHint")}</p>
                {POSE_THRESHOLD_FIELDS.map(([name, copy]) => (
                  <label key={name}>
                    {copy[language]}
                    <input
                      name={name}
                      type="number"
                      min={0}
                      step="any"
                      placeholder={String(DEFAULT_POSE_THRESHOLDS[name])}
                    />
                  </label>
                ))}
              </details>
              <button type="submit" disabled={busy}>
                {busy ? text("running") : text("run")}
              </button>
            </form>
            <div className="poseResults">
              {error && <p role="alert">{error}</p>}
              {note && (
                <p
                  className="poseNote"
                  role="status"
                  data-pose-note="locked"
                  data-pose-note-layer={note.layer}
                >
                  {note.text}
                </p>
              )}
              {!report && !error && <p role="status">{text("empty")}</p>}
              {report && (
                <>
                  <small role="status">
                    {report.samples_evaluated} / {report.sample_count} ·{" "}
                    {number(report.duration_s)}s · {text("counts")}:{" "}
                    {poseDefectTotal(report.counts)}
                    {!report.clipping && ` · ${label("clipping")}: —`}
                  </small>
                  {report.healthy ? (
                    <p className="poseHealthy">{text("healthy")}</p>
                  ) : (
                    <ul className="poseCounts">
                      {counts.map((row) => (
                        <li key={row.kind}>
                          <span>{label(row.kind)}</span>
                          <b>{row.count}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                  {report.truncated && (
                    <p role="status" className="poseTruncated">
                      {text("truncated")}
                    </p>
                  )}
                  <h4>{text("sheet")}</h4>
                  {sheet ? (
                    <img
                      className="poseSheet"
                      alt={text("sheet")}
                      data-pose-sheet="ready"
                      src={sheet}
                    />
                  ) : (
                    <p
                      className="poseSheetGap"
                      role="status"
                      data-pose-sheet={sheetError ? "unavailable" : "rendering"}
                    >
                      {sheetError ? text("sheetGap") : text("running")}
                    </p>
                  )}
                  <h4>{text("strip")}</h4>
                  <small>{text("stripHint")}</small>
                  <ol className="poseStrip" aria-label={text("strip")}>
                    {representatives.map((time) => {
                      const sample = grouped.find(
                        (entry) => entry.time_s === time,
                      );
                      const total = sample ? poseDefectTotal(sample.counts) : 0;
                      return (
                        <li key={time}>
                          <button
                            type="button"
                            data-strip-time={time}
                            className={total ? "warning" : ""}
                            aria-label={`${text("strip")} ${seconds(time)}${total ? ` · ${total} ${text("counts")}` : ` · ${text("healthyControl")}`}`}
                            onClick={() => {
                              dialog.current!.close();
                              props.seek(time);
                            }}
                          >
                            {seconds(time)}
                            <small>
                              {total
                                ? `${total} ${text("total")}`
                                : text("healthyControl")}
                            </small>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  <h4>{text("counts")}</h4>
                  <small>{text("findingHint")}</small>
                  {grouped.length === 0 ? (
                    <p role="status">{text("noFindings")}</p>
                  ) : (
                    <ol className="poseFindings">
                      {grouped.map((sample) => (
                        <li key={sample.time_s}>
                          <div className="poseSample">
                            {text("time")} {seconds(sample.time_s)} ·{" "}
                            {poseDefectTotal(sample.counts)} {text("total")}
                          </div>
                          <ul>
                            {sample.findings.map((finding) => {
                              const part = posePartOf(finding);
                              const lock = posePartLock(doc, part.slot);
                              const measured = poseMeasurement(finding);
                              const title = `${label(finding.kind)} · ${part.slot}/${part.attachment} · ${poseLocationText(finding, language)} · ${poseMeasurementText(finding)}`;
                              return (
                                <li key={poseFindingKey(finding)}>
                                  <button
                                    type="button"
                                    className={`poseFinding ${finding.kind}`}
                                    data-pose-finding={finding.kind}
                                    data-pose-time={finding.time_s}
                                    data-pose-part={`${part.slot}/${part.attachment}`}
                                    data-pose-vertex={part.vertex ?? ""}
                                    data-pose-locked={lock.locked}
                                    title={`${title} · ${lock.locked ? text("lockedHint") : text("navigate")}`}
                                    aria-label={title}
                                    onClick={() => visit(finding)}
                                  >
                                    <span className="poseKind">
                                      {label(finding.kind)}
                                      <small>
                                        {part.slot}/{part.attachment}
                                      </small>
                                    </span>
                                    <span className="poseWhere">
                                      {poseLocationText(finding, language)}
                                    </span>
                                    <span className="poseValue">
                                      {poseMeasurementText(finding)}
                                      <small>
                                        {measured.threshold === null
                                          ? ""
                                          : `${number(measured.value / measured.threshold)}×`}
                                      </small>
                                    </span>
                                    {lock.locked && (
                                      <span
                                        className="poseLock"
                                        data-pose-lock={lock.layer}
                                      >
                                        {text("locked")}
                                      </span>
                                    )}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              )}
            </div>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
