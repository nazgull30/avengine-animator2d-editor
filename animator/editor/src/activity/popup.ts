// Detached activity window. One popup per editor tab, opened synchronously from
// a click so Safari keeps the user gesture. It renders the same in-memory store
// as the in-editor console, renders every message as text, and closes when the
// editor unloads.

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
import type { ActivityEntry, ActivitySeverity, Language } from "./types";

const POPUP_NAME = `avengine-activity-${Math.random().toString(36).slice(2, 10)}`;

const POPUP_STYLE = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    background: #1b1e24; color: #d9dce4;
    font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  .wrap { display: flex; flex-direction: column; height: 100%; }
  header {
    display: flex; align-items: center; gap: 8px; flex: none;
    min-height: 44px; padding: 8px 12px; background: #1c1e25;
    border-bottom: 1px solid #101217;
  }
  header strong { font-size: 14px; letter-spacing: -0.2px; }
  .meta { color: #99a1b1; font-size: 12px; }
  .spacer { flex: 1; }
  button {
    min-height: 26px; padding: 4px 9px; border: 1px solid #404551;
    border-radius: 5px; background: #2b2f39; color: #c6cbd6;
    font: inherit; font-size: 12px; cursor: pointer;
  }
  button:hover { color: #73e5c4; border-color: #57766e; }
  button:focus-visible { outline: 1px solid #73e5c4; }
  .notice { padding: 6px 12px; color: #ffd29a; background: #332b24; font-size: 12px; }
  .notice[hidden] { display: none; }
  .hint { padding: 6px 12px; color: #99a1b1; font-size: 11px; border-bottom: 1px solid #2b3038; }
  ol { list-style: none; margin: 0; padding: 8px 12px; overflow: auto; flex: 1; display: grid; align-content: start; gap: 4px; }
  li { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: 8px; align-items: baseline; font-size: 12px; line-height: 1.45; }
  li, li * { user-select: text; }
  time { color: #8f98a8; font: 11px ui-monospace, Menlo, monospace; font-variant-numeric: tabular-nums; }
  .sev { font-size: 11px; font-weight: 600; color: #9fb0c8; }
  li[data-severity="success"] .sev { color: #73e5c4; }
  li[data-severity="warning"] .sev { color: #fac371; }
  li[data-severity="error"] .sev { color: #ffad86; }
  .msg { overflow-wrap: anywhere; }
  .empty { color: #99a1b1; padding: 12px 0; display: block; }
`;

let popup: Window | null = null;
let popupLanguage: Language = "en";
let unsubscribe: (() => void) | undefined;
let lifecycleBound = false;

function copyText(target: Window, text: string) {
  try {
    const clipboard = target.navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      return clipboard.writeText(text);
    }
  } catch {
    // Fall through to the legacy copy path.
  }
  return new Promise<void>((resolve, reject) => {
    try {
      const area = target.document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      target.document.body.append(area);
      area.select();
      const ok = target.document.execCommand("copy");
      area.remove();
      if (ok) resolve();
      else reject(new Error("copy failed"));
    } catch (error) {
      reject(error);
    }
  });
}

function buildShell(win: Window) {
  const doc = win.document;
  doc.open();
  doc.close();
  doc.title = uiCopy(popupLanguage, "popupTitle");
  doc.documentElement.lang = popupLanguage;
  const style = doc.createElement("style");
  style.textContent = POPUP_STYLE;
  doc.head.append(style);
  const wrap = doc.createElement("div");
  wrap.className = "wrap";
  const header = doc.createElement("header");
  const title = doc.createElement("strong");
  title.dataset.title = "";
  const meta = doc.createElement("span");
  meta.className = "meta";
  meta.dataset.meta = "";
  const spacer = doc.createElement("span");
  spacer.className = "spacer";
  const copy = doc.createElement("button");
  copy.type = "button";
  copy.dataset.copy = "";
  const clear = doc.createElement("button");
  clear.type = "button";
  clear.dataset.clear = "";
  header.append(title, meta, spacer, copy, clear);
  const hint = doc.createElement("div");
  hint.className = "hint";
  hint.dataset.hint = "";
  const notice = doc.createElement("div");
  notice.className = "notice";
  notice.setAttribute("role", "status");
  notice.dataset.notice = "";
  notice.hidden = true;
  const list = doc.createElement("ol");
  list.dataset.list = "";
  list.setAttribute("aria-label", uiCopy(popupLanguage, "consoleLabel"));
  wrap.append(header, hint, notice, list);
  doc.body.append(wrap);

  copy.addEventListener("click", () => {
    const text = formatActivityText(getActivitySnapshot(), popupLanguage);
    setNotice(popupLanguage === "ru" ? "Скопировано" : "Copied", "");
    copyText(win, text).catch(() =>
      setNotice(
        popupLanguage === "ru" ? "Не удалось скопировать" : "Copy failed",
        "error",
      ),
    );
  });
  clear.addEventListener("click", () => clearActivity());
}

function setNotice(message: string, tone: "ok" | "error" | "") {
  if (!popup || popup.closed) return;
  const notice = popup.document.querySelector<HTMLElement>("[data-notice]");
  if (!notice) return;
  notice.textContent = message;
  notice.hidden = !message;
  notice.dataset.tone = tone;
}

function render() {
  const win = popup;
  if (!win || win.closed) {
    forget();
    return;
  }
  let doc: Document;
  try {
    doc = win.document;
  } catch {
    forget();
    return;
  }
  doc.title = uiCopy(popupLanguage, "popupTitle");
  doc.documentElement.lang = popupLanguage;
  const title = doc.querySelector<HTMLElement>("[data-title]");
  if (title) title.textContent = uiCopy(popupLanguage, "popupTitle");
  const hint = doc.querySelector<HTMLElement>("[data-hint]");
  if (hint) hint.textContent = uiCopy(popupLanguage, "popupHint");
  const copy = doc.querySelector<HTMLButtonElement>("[data-copy]");
  if (copy) copy.textContent = uiCopy(popupLanguage, "copy");
  const clear = doc.querySelector<HTMLButtonElement>("[data-clear]");
  if (clear) clear.textContent = uiCopy(popupLanguage, "clear");
  const list = doc.querySelector<HTMLOListElement>("[data-list]");
  if (!list) return;
  list.setAttribute("aria-label", uiCopy(popupLanguage, "consoleLabel"));
  const entries = getActivitySnapshot();
  const meta = doc.querySelector<HTMLElement>("[data-meta]");
  if (meta) {
    meta.textContent = entries.length
      ? uiCopy(popupLanguage, entries.length === 1 ? "countOne" : "countMany", {
          count: String(entries.length),
        })
      : uiCopy(popupLanguage, "noActivity");
  }
  list.replaceChildren();
  if (!entries.length) {
    const empty = doc.createElement("li");
    empty.className = "empty";
    empty.textContent = uiCopy(popupLanguage, "empty");
    list.append(empty);
    return;
  }
  for (const entry of entries) {
    list.append(entryElement(doc, entry, popupLanguage));
  }
  list.scrollTop = list.scrollHeight;
}

function entryElement(doc: Document, entry: ActivityEntry, language: Language) {
  const item = doc.createElement("li");
  item.dataset.severity = entry.severity;
  const time = doc.createElement("time");
  time.dateTime = new Date(entry.time).toISOString();
  time.textContent = formatActivityTime(entry.time);
  const severity = doc.createElement("span");
  severity.className = "sev";
  severity.textContent = severityLabel(language, entry.severity as ActivitySeverity);
  const message = doc.createElement("span");
  message.className = "msg";
  message.textContent = resolveActivity(entry, language);
  item.append(time, severity, message);
  return item;
}

function cleanupSubscription() {
  unsubscribe?.();
  unsubscribe = undefined;
}

function forget() {
  cleanupSubscription();
  popup = null;
}

function dispose() {
  cleanupSubscription();
  const win = popup;
  popup = null;
  try {
    if (win && !win.closed) win.close();
  } catch {
    // The popup may already belong to another origin or be closed.
  }
}

function bindLifecycle() {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;
  window.addEventListener("pagehide", dispose);
  window.addEventListener("beforeunload", dispose);
}

/** Open, reuse or focus the single detached window for this editor tab. */
export function openActivityWindow(language: Language): "opened" | "focused" | "blocked" {
  popupLanguage = language;
  bindLifecycle();
  if (popup && !popup.closed) {
    render();
    popup.focus();
    return "focused";
  }
  forget();
  const win = window.open(
    "",
    POPUP_NAME,
    "popup=yes,width=620,height=480,resizable=yes,scrollbars=yes",
  );
  if (!win) return "blocked";
  popup = win;
  try {
    buildShell(win);
  } catch {
    forget();
    try {
      win.close();
    } catch {
      // Ignore a popup that already closed itself.
    }
    return "blocked";
  }
  render();
  unsubscribe = subscribeActivity(() => {
    if (!popup || popup.closed) {
      forget();
      return;
    }
    render();
  });
  win.addEventListener("beforeunload", () => {
    if (popup === win) forget();
  });
  return "opened";
}

/** Follow a language change in an open detached window. */
export function refreshActivityWindow(language: Language) {
  popupLanguage = language;
  if (popup && !popup.closed) render();
}

/** Whether the current editor tab still owns an open detached window. */
export function activityWindowOpen() {
  if (popup && popup.closed) forget();
  return !!popup;
}

export function closeActivityWindow() {
  dispose();
}
