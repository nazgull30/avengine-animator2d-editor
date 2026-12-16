import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, X } from "lucide-react";
import { fps } from "./model";
import { Issues } from "./diagnostics/Issues";
import { Thresholds, readThresholds } from "./diagnostics/Thresholds";
import type { AnimatorSession, MotionDiagnosticsReport } from "./session";

const degrees = (rad: number) => rad * (180 / Math.PI);
const fmt = (n: number) => String(Number(n.toPrecision(4)));

type Props = {
  session: AnimatorSession;
  revision: number;
  clip: { id: string; duration_s: number };
  skin: string;
  joints: string[];
  selected: string;
  pause: () => void;
  jump: (node: string, time: number) => void;
};

// The workspace remounts this panel on project, revision, clip or skin changes.
export function MotionPanel({
  session,
  revision,
  clip,
  skin,
  joints,
  selected,
  pause,
  jump,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [visible, setVisible] = useState(false);
  const [joint, setJoint] = useState<string>();
  const [contact, setContact] = useState(false);
  const [limit, setLimit] = useState(false);
  const [report, show] = useState<MotionDiagnosticsReport>();
  const [checksEnabled, setChecksEnabled] = useState(false);
  const [error, fail] = useState("");
  function analyze() {
    const data = new FormData(form.current!);
    const number = (name: string) => Number(data.get(name));
    const node = String(data.get("joint"));
    show(undefined);
    fail("");
    if (!form.current!.checkValidity()) {
      fail(
        "Check the highlighted values. Use whole samples and finite numbers within range.",
      );
      form.current!.reportValidity();
      return;
    }
    if (contact && number("start") >= number("end")) {
      fail("Contact start must precede the end.");
      return;
    }
    if (limit && number("min") > number("max")) {
      fail("Minimum rotation cannot exceed maximum rotation.");
      return;
    }
    try {
      const thresholds = readThresholds(data);
      const result = session.diagnoseMotion({
        thresholds,
        base_revision: revision,
        clip: clip.id,
        pose: null,
        skin,
        sample_count: number("samples"),
        contact_windows: contact
          ? [
              {
                node,
                start_s: number("start"),
                end_s: number("end"),
                max_slide_units: number("slide"),
              },
            ]
          : [],
        joint_limits: limit
          ? [
              {
                node,
                min_rad: number("min") * (Math.PI / 180),
                max_rad: number("max") * (Math.PI / 180),
              },
            ]
          : [],
      });
      setChecksEnabled(contact || !!thresholds);
      show(result.report);
    } catch (e) {
      fail(String(e));
    }
  }
  function seek(time: number, node: string) {
    dialog.current!.close();
    jump(node, time);
  }
  function target(
    node: string,
    time: number,
    metric: string,
    text: string,
    warning = false,
  ) {
    const label = `${node} · ${metric} at ${time}s`;
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-description={text}
        className={warning ? "warning" : ""}
        onClick={() => seek(time, node)}
      >
        {text} <small>{fmt(time)}s</small>
      </button>
    );
  }
  return (
    <>
      <button
        className="analyze"
        aria-haspopup="dialog"
        onClick={() => {
          pause();
          setVisible(true);
          setJoint(joint ?? selected);
          dialog.current!.showModal();
          if (!report && !error) analyze();
        }}
      >
        <Activity size={15} /> Analyze
      </button>
      {createPortal(
        <dialog
          className="motionPanel"
          ref={dialog}
          onClose={(e) => setVisible(e.currentTarget.open)}
          aria-labelledby="motionTitle"
        >
          <div className="motionHeading">
            <Activity size={18} />
            <b id="motionTitle">Motion analysis</b>
            <span>
              {clip.id} · {clip.duration_s}s
            </span>
            <button
              aria-label="Close analysis"
              onClick={() => dialog.current!.close()}
            >
              <X size={17} />
            </button>
          </div>
          <div className="motionBody">
            <form
              ref={form}
              noValidate
              onChange={() => {
                show(undefined);
                fail("");
              }}
              onSubmit={(e) => {
                e.preventDefault();
                analyze();
              }}
            >
              <label>
                Samples (3–{contact ? 4094 : 4096})
                <input
                  name="samples"
                  type="number"
                  required
                  min={3}
                  max={contact ? 4094 : 4096}
                  defaultValue={49}
                />
              </label>
              <label>
                Joint for checks
                <select
                  name="joint"
                  value={joint ?? selected}
                  onChange={(e) => setJoint(e.target.value)}
                  required={contact || limit}
                >
                  {joints.map((id) => (
                    <option key={id}>{id}</option>
                  ))}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={contact}
                  onChange={(e) => setContact(e.target.checked)}
                />{" "}
                Contact slide
              </label>
              <fieldset disabled={!contact}>
                <label>
                  Start (s)
                  <input
                    name="start"
                    type="number"
                    required
                    step="any"
                    min={0}
                    max={clip.duration_s}
                    defaultValue={0}
                  />
                </label>
                <label>
                  End (s)
                  <input
                    name="end"
                    type="number"
                    required
                    step="any"
                    min={0}
                    max={clip.duration_s}
                    defaultValue={clip.duration_s}
                  />
                </label>
                <label>
                  Slide threshold (u)
                  <input
                    name="slide"
                    type="number"
                    required
                    step="any"
                    min={0}
                    defaultValue={0}
                  />
                </label>
              </fieldset>
              <label>
                <input
                  type="checkbox"
                  checked={limit}
                  onChange={(e) => setLimit(e.target.checked)}
                />{" "}
                Local rotation limits
              </label>
              <fieldset disabled={!limit}>
                <label>
                  Min (°)
                  <input
                    name="min"
                    type="number"
                    required
                    step="any"
                    defaultValue={-180}
                  />
                </label>
                <label>
                  Max (°)
                  <input
                    name="max"
                    type="number"
                    required
                    step="any"
                    defaultValue={180}
                  />
                </label>
              </fieldset>
              <Thresholds joints={joints} />
              <button type="submit">Run analysis</button>
            </form>
            <div className="motionResults">
              {error && <p role="alert">{error}</p>}
              {!error && !report && (
                <p role="status">Run analysis to update the results.</p>
              )}
              {visible && report && (
                <>
                  <small role="status">
                    {report.samples_evaluated} evaluations · Select a value to
                    jump to its time.
                  </small>
                  {checksEnabled ? (
                    <Issues
                      issues={report.issues}
                      truncated={report.truncated}
                      fps={fps}
                      onSeek={seek}
                    />
                  ) : (
                    <small>Enable Contact slide or set Issue thresholds to check for issues.</small>
                  )}
                  {report.contacts.map((c) => (
                    <div className="motionCheck" key={c.node}>
                      {c.node} · Slide
                      {target(
                        c.node,
                        c.max_slide_time_s,
                        "slide",
                        `${c.exceeds_tolerance ? "Exceeded" : "Within threshold"} · ${fmt(c.max_slide_units)} u`,
                        !!c.exceeds_tolerance,
                      )}
                    </div>
                  ))}
                  {report.joint_limits.map((l) => (
                    <div className="motionCheck" key={l.node}>
                      {l.node} · Rotation
                      {target(
                        l.node,
                        l.worst_time_s,
                        "rotation",
                        `${l.violated ? `Outside by ${fmt(degrees(l.max_deviation_rad))}°` : "Within limits"} · ${fmt(degrees(l.worst_angle_rad))}°`,
                        l.violated,
                      )}
                    </div>
                  ))}
                  <div className="motionScroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Joint</th>
                          <th>Peak speed · u/s</th>
                          <th>Peak accel · u/s²</th>
                          <th>Loop gap · u / ° / scale</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.nodes.map((n, index) => {
                          const g = n.loop_gap;
                          return (
                            <tr key={n.node}>
                              <td title={n.node}>{n.node}</td>
                              <td>
                                {target(
                                  n.node,
                                  n.velocity_peak_time_s,
                                  "peak speed",
                                  fmt(n.velocity_peak_units_per_s),
                                )}
                              </td>
                              <td>
                                {target(
                                  n.node,
                                  n.acceleration_peak_time_s,
                                  "peak acceleration",
                                  fmt(n.acceleration_peak_units_per_s2),
                                )}
                              </td>
                              <td>
                                {g ? (
                                  <button
                                    type="button"
                                    aria-label={`${n.node} · loop gap at ${report.duration_s}s`}
                                    className={
                                      Object.values(g).some(Boolean)
                                        ? "warning"
                                        : ""
                                    }
                                    aria-describedby={`gap-${index}`}
                                    onClick={() => {
                                      dialog.current!.close();
                                      jump(n.node, report.duration_s);
                                    }}
                                  >
                                    <span id={`gap-${index}`}>
                                      Local {fmt(g.local_translation_units)} /{" "}
                                      {fmt(degrees(g.local_rotation_rad))} /{" "}
                                      {fmt(g.local_scale)}
                                      <br />
                                      World {fmt(
                                        g.world_translation_units,
                                      )} / {fmt(degrees(g.world_rotation_rad))}{" "}
                                      / {fmt(g.world_scale)}
                                    </span>
                                  </button>
                                ) : (
                                  "Not looping"
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {report.looping && (
                    <small>
                      Gaps compare authored endpoints. Playback wraps at the
                      end.
                    </small>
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
