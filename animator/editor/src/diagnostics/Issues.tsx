import { useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, TriangleAlert } from "lucide-react";
import type { DiagnosticIssue } from "../session/types";
export type { DiagnosticIssue } from "../session/types";
import "./issues.css";

const labels = {
  foot_slide: "Foot slide",
  joint_break: "Joint break",
  loop_gap: "Loop gap",
  loop_velocity: "Loop velocity",
  speed_spike: "Speed spike",
  rotation_spike: "Rotation spike",
  jerk_spike: "Jerk spike",
  ground_penetration: "Ground penetration",
};

export type IssuesProps = {
  /** Null or undefined means no current analysis; [] is a completed result. */
  issues?: readonly DiagnosticIssue[] | null;
  fps: number;
  onSeek: (time_s: number, node: string) => void;
  truncated?: boolean;
};

const pageSize = 4;

function measurement({ kind, value, threshold }: DiagnosticIssue) {
  const rotation = kind === "rotation_spike";
  const speed = kind === "speed_spike" || kind === "loop_velocity";
  const jerk = kind === "jerk_spike";
  const unit = rotation ? "°/s" : speed ? "u/s" : jerk ? "u/s³" : "u";
  const format = (n: number) => Number((rotation ? n * 180 / Math.PI : n).toPrecision(4));
  return `${format(value)} / ${format(threshold)} ${unit}`;
}

export function Issues({ issues, fps, onSeek, truncated }: IssuesProps) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  if (!issues) return <span role="status">Run analysis to check for issues.</span>;

  const matches = filter ? issues.filter((issue) => issue.kind === filter) : issues;
  const count = matches.length;
  const current = Math.min(page, Math.max(0, Math.ceil(count / pageSize) - 1));
  const start = current * pageSize;
  const end = Math.min(count, start + pageSize);
  return (
    <section className="diagnosticIssues" aria-label="Motion issues">
      <div className="issueTools">
        <strong>Issues</strong>
        <select aria-label="Filter by issue type" value={filter} onChange={(event) => {
          setFilter(event.target.value);
          setPage(0);
        }}>
          <option value="">All types</option>
          {Object.entries(labels).map(([kind, label]) => (
            <option key={kind} value={kind}>{label}</option>
          ))}
        </select>
        <span role="status">
          {count > pageSize ? `${start + 1}–${end} of ${count}` :
            count > 0 && `${count} ${count === 1 ? "issue" : "issues"}`}
          {truncated && <strong> Partial results</strong>}
        </span>
        {count > pageSize && (
          <div className="issuePages">
            <button type="button" aria-label="Previous issues" disabled={!start}
              onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
            <button type="button" aria-label="Next issues" disabled={end === count}
              onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
          </div>
        )}
      </div>
      {!count ? (
        <span role="status">{truncated || filter ? "No matching issues in these results." : "No issues found."}</span>
      ) : (
        <>
          <div className="issueColumns" aria-hidden="true">
            <span>Type / node</span><span>Frame / time</span><span>Value / limit</span>
          </div>
          {matches.slice(start, end).map((issue, index) => {
            const { severity, node, time_s, kind } = issue;
            const Icon = severity === "error" ? CircleAlert : TriangleAlert;
            return (
              <button type="button" className="issueColumns issueJump" key={start + index}
                title={`Jump to ${node} at ${time_s} s · ${severity}`}
                onClick={() => onSeek(time_s, node)}>
                <span className="issueName">
                  <span role="img" aria-label={severity} className={severity}><Icon size={14} /></span>
                  <span>{labels[kind]}<small>{node}</small></span>
                </span>
                <span>F{Math.round(time_s * fps)}<small>{time_s.toFixed(3)} s</small></span>
                <span>{measurement(issue)}</span>
              </button>
            );
          })}
        </>
      )}
    </section>
  );
}
