import { useEffect, useRef, useState } from "react";
import { Keyboard, RotateCcw, X } from "lucide-react";
import {
  SHORTCUT_ACTIONS,
  assignShortcut,
  bindingFromEvent,
  defaultBinding,
  formatBinding,
  ignoredShortcutConflicts,
  resetAllShortcuts,
  resetShortcut,
  shortcutConflicts,
  shortcutLabel,
  useShortcutBindings,
  type ShortcutId,
} from ".";
import "./shortcuts.css";

type Notice = { text: string; error?: boolean };

export function Shortcuts({ pause }: { pause: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const bindings = useShortcutBindings();
  const [capturing, setCapturing] = useState<ShortcutId | null>(null);
  const [notice, setNotice] = useState<Notice>();
  const conflicts = shortcutConflicts(bindings);
  const ignored = ignoredShortcutConflicts();

  function open() {
    pause();
    setCapturing(null);
    setNotice(undefined);
    dialog.current?.showModal();
  }

  useEffect(() => {
    if (!capturing) return;
    const capture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(null);
        setNotice({ text: "Shortcut change cancelled." });
        return;
      }
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const result = assignShortcut(capturing, binding);
      if (!result.ok) {
        if ("reserved" in result)
          setNotice({ text: `${formatBinding(binding)} is reserved. ${result.reserved}`, error: true });
        else
          setNotice({
            text: `${formatBinding(binding)} is already used by ${shortcutLabel(result.conflict)}.`,
            error: true,
          });
      } else {
        setNotice({ text: `${shortcutLabel(capturing)} is now ${formatBinding(binding)}.` });
      }
      setCapturing(null);
    };
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [capturing]);

  return (
    <>
      <button
        className="shortcutLaunch"
        type="button"
        title="Keyboard shortcuts"
        aria-label="Keyboard shortcuts"
        aria-haspopup="dialog"
        onClick={open}
      >
        <Keyboard size={20} />
      </button>
      <dialog
        ref={dialog}
        className="shortcutGuide"
        aria-labelledby="shortcutsTitle"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !capturing) dialog.current?.close();
        }}
      >
        <div className="shortcutBar">
          <div id="shortcutsTitle">
            <Keyboard size={20} /> Keyboard shortcuts
          </div>
          <button
            type="button"
            aria-label="Close keyboard shortcuts"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <div className="shortcutBody">
          <p className="shortcutIntro">
            Select Change and press a key combination. Bindings save in this
            browser and apply immediately. Press Escape to cancel a change.
          </p>
          {ignored.length > 0 && (
            <p className="shortcutNotice" role="alert">
              Stored bindings were ignored because they conflicted:{" "}
              {ignored.map((id) => shortcutLabel(id)).join(", ")}.
            </p>
          )}
          {conflicts.length > 0 && (
            <p className="shortcutNotice" role="alert">
              {conflicts
                .map(
                  ({ ids }) =>
                    `${formatBinding(bindings[ids[0]])} is used by ${ids
                      .map((id) => shortcutLabel(id))
                      .join(" and ")}.`,
                )
                .join(" ")}
            </p>
          )}
          <ul className="shortcutList">
            {SHORTCUT_ACTIONS.map((action) => {
              const binding = bindings[action.id];
              const changed = formatBinding(binding) !== formatBinding(defaultBinding(action.id));
              return (
                <li key={action.id}>
                  <div className="shortcutText">
                    <strong>{action.label}</strong>
                    <small>{action.detail}</small>
                  </div>
                  <kbd aria-label={`${action.label} shortcut`}>
                    {capturing === action.id ? "Press keys…" : formatBinding(binding)}
                  </kbd>
                  <button
                    type="button"
                    aria-label={`Change ${action.label} shortcut`}
                    aria-pressed={capturing === action.id}
                    onClick={() => {
                      setNotice(undefined);
                      setCapturing(capturing === action.id ? null : action.id);
                    }}
                  >
                    {capturing === action.id ? "Cancel" : "Change"}
                  </button>
                  <button
                    type="button"
                    aria-label={`Reset ${action.label} shortcut`}
                    disabled={!changed}
                    onClick={() => {
                      resetShortcut(action.id);
                      setNotice({ text: `${action.label} is back to its default.` });
                    }}
                  >
                    <RotateCcw size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
          {notice && (
            <p
              className="shortcutNotice"
              role={notice.error ? "alert" : "status"}
              aria-live="polite"
            >
              {notice.text}
            </p>
          )}
        </div>
        <div className="shortcutActions">
          <button
            type="button"
            onClick={() => {
              resetAllShortcuts();
              setCapturing(null);
              setNotice({ text: "All shortcuts are back to their defaults." });
            }}
          >
            Reset all to defaults
          </button>
          <button type="button" onClick={() => dialog.current?.close()}>
            Done
          </button>
        </div>
      </dialog>
    </>
  );
}
