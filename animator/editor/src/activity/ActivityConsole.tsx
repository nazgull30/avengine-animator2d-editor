import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Info,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEditorLanguage } from "../editorLanguage";
import {
  clearActivity,
  formatActivityTime,
  getActivitySnapshot,
  subscribeActivity,
} from "./store";
import {
  formatActivityText,
  resolveActivity,
  severityLabel,
  uiCopy,
} from "./messages";
import {
  activityWindowOpen,
  openActivityWindow,
  refreshActivityWindow,
} from "./popup";
import type { ActivityEntry, ActivitySeverity, Language } from "./types";
import "./activity.css";

function useActivity() {
  return useSyncExternalStore(subscribeActivity, getActivitySnapshot);
}

function SeverityIcon({
  severity,
  size = 13,
}: {
  severity?: ActivitySeverity;
  size?: number;
}) {
  if (severity === "success") return <CheckCircle2 size={size} aria-hidden="true" />;
  if (severity === "warning") return <AlertTriangle size={size} aria-hidden="true" />;
  if (severity === "error") return <XCircle size={size} aria-hidden="true" />;
  if (severity === "info") return <Info size={size} aria-hidden="true" />;
  return <Terminal size={size} aria-hidden="true" />;
}

function copyText(text: string) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text);
    }
  } catch {
    // Fall through to the legacy copy path.
  }
  return new Promise<void>((resolve, reject) => {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (ok) resolve();
      else reject(new Error("copy failed"));
    } catch (error) {
      reject(error);
    }
  });
}

function EntryRow({ entry, language }: { entry: ActivityEntry; language: Language }) {
  return (
    <li data-severity={entry.severity}>
      <SeverityIcon severity={entry.severity} />
      <time dateTime={new Date(entry.time).toISOString()}>
        {formatActivityTime(entry.time)}
      </time>
      <span className="activitySeverity">{severityLabel(language, entry.severity)}</span>
      <span className="activityMessage">{resolveActivity(entry, language)}</span>
    </li>
  );
}

export function ActivityConsole({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const language = useEditorLanguage();
  const entries = useActivity();
  const list = useRef<HTMLOListElement>(null);
  const [copyStatus, setCopyStatus] = useState<"" | "copied" | "failed">("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    refreshActivityWindow(language);
  }, [language]);

  useEffect(() => {
    if (!open || !list.current) return;
    list.current.scrollTop = list.current.scrollHeight;
  }, [open, entries.length]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  function copy() {
    copyText(formatActivityText(entries, language))
      .then(() => setCopyStatus("copied"))
      .catch(() => setCopyStatus("failed"));
  }

  function separateWindow() {
    const result = openActivityWindow(language);
    if (result === "blocked") {
      const blocked = uiCopy(language, "popupBlocked");
      setNotice(blocked);
      return;
    }
    setNotice("");
  }

  return (
    <section
      className="activityConsole"
      id="activityConsole"
      aria-label={uiCopy(language, "consoleLabel")}
      hidden={!open}
    >
      <div className="activityBar">
        <Terminal size={14} aria-hidden="true" />
        <strong>{uiCopy(language, "consoleTitle")}</strong>
        <span className="activityCount" role="status">
          {entries.length
            ? uiCopy(language, entries.length === 1 ? "countOne" : "countMany", {
                count: String(entries.length),
              })
            : uiCopy(language, "noActivity")}
        </span>
        <div className="space" />
        <button
          type="button"
          className="activityButton"
          onClick={copy}
          disabled={!entries.length}
        >
          <Copy size={13} aria-hidden="true" />
          {copyStatus === "copied"
            ? uiCopy(language, "copied")
            : copyStatus === "failed"
              ? uiCopy(language, "copyFailed")
              : uiCopy(language, "copy")}
        </button>
        <button
          type="button"
          className="activityButton"
          onClick={() => {
            clearActivity();
            setNotice("");
          }}
          disabled={!entries.length}
        >
          <Trash2 size={13} aria-hidden="true" />
          {uiCopy(language, "clear")}
        </button>
        <button
          type="button"
          className="activityButton"
          onClick={separateWindow}
          data-activity-window
        >
          <ExternalLink size={13} aria-hidden="true" />
          {uiCopy(language, "openWindow")}
        </button>
        <button
          type="button"
          className="activityButton activityCollapse"
          aria-label={uiCopy(language, "collapse")}
          aria-expanded="true"
          aria-controls="activityConsole"
          onClick={() => setOpen(false)}
        >
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      {notice && (
        <div className="activityNotice" role="status" data-activity-notice>
          {notice}
        </div>
      )}
      <ol
        ref={list}
        className="activityList"
        aria-live="polite"
        aria-label={uiCopy(language, "consoleLabel")}
      >
        {entries.length ? (
          entries.map((entry) => (
            <EntryRow key={entry.id} entry={entry} language={language} />
          ))
        ) : (
          <li className="activityEmpty">{uiCopy(language, "empty")}</li>
        )}
      </ol>
    </section>
  );
}

export function ActivityFooter({
  open,
  onOpen,
}: {
  open: boolean;
  onOpen: () => void;
}) {
  const language = useEditorLanguage();
  useActivity();
  const entry = getActivitySnapshot().at(-1);
  const message = entry
    ? resolveActivity(entry, language)
    : uiCopy(language, "noActivity");
  const full = entry
    ? `${formatActivityTime(entry.time)} · ${severityLabel(language, entry.severity)} · ${message}`
    : message;
  return (
    <button
      type="button"
      className="activityLatest"
      aria-expanded={open}
      aria-controls="activityConsole"
      aria-label={`${uiCopy(language, "openConsole")}: ${full}`}
      title={full}
      data-activity-latest
      data-severity={entry?.severity ?? "none"}
      onClick={onOpen}
    >
      <SeverityIcon severity={entry?.severity} size={12} />
      {entry && (
        <time dateTime={new Date(entry.time).toISOString()}>
          {formatActivityTime(entry.time)}
        </time>
      )}
      {entry && (
        <span className="activitySeverity">
          {severityLabel(language, entry.severity)}
        </span>
      )}
      <span className="activityLatestText">{message}</span>
      {activityWindowOpen() && (
        <span className="activityDetached" aria-hidden="true">
          ↗
        </span>
      )}
    </button>
  );
}
