// Panel visibility menu for the editor layout.
//
// Sizes are changed by dragging the dividers; this menu is how a panel is
// hidden and brought back, and how the whole placement is reset. It reads the
// persisted state from `./store` through props so `main.tsx` stays the only
// owner of the layout.

import { useId, useRef, useState } from "react";
import { Check, ChevronDown, RotateCcw, PanelsTopLeft } from "lucide-react";
import { PANELS, type PanelId } from "./store";
import "./layout.css";

const LABELS: Record<PanelId, string> = {
  hierarchy: "Hierarchy",
  inspector: "Inspector",
  timeline: "Timeline",
};

type Props = {
  hidden: readonly PanelId[];
  toggle(panel: PanelId): void;
  reset(): void;
};

export function LayoutMenu({ hidden, toggle, reset }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [expanded, expand] = useState(false);
  function show(last = false) {
    expand(true);
    requestAnimationFrame(() => {
      const buttons = list.current?.querySelectorAll("button");
      buttons?.[last ? buttons.length - 1 : 0]?.focus();
    });
  }
  function close() {
    expand(false);
    trigger.current?.focus();
  }
  return (
    <div
      className="layoutMenu"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) expand(false);
      }}
    >
      <button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        title="Show or hide panels and reset their placement"
        onClick={() => (expanded ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show(event.key === "ArrowUp");
          }
        }}
      >
        <PanelsTopLeft size={15} />
        Layout <ChevronDown size={14} />
      </button>
      {expanded && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label="Layout"
          onKeyDown={(event) => {
            if (event.key === "Tab") return;
            event.stopPropagation();
            if (event.key === "Escape") return close();
            const items = Array.from(
              event.currentTarget.querySelectorAll("button"),
            );
            const at = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next = {
              ArrowDown: at + 1,
              ArrowUp: at - 1,
              End: items.length - 1,
              Home: 0,
            }[event.key];
            if (typeof next !== "number") return;
            event.preventDefault();
            items[(next + items.length) % items.length].focus();
          }}
        >
          {PANELS.map((panel) => {
            const shown = !hidden.includes(panel);
            return (
              <button
                key={panel}
                role="menuitemcheckbox"
                aria-checked={shown}
                tabIndex={-1}
                onClick={(event) => {
                  // Keep the menu open so several panels can be toggled.
                  event.preventDefault();
                  toggle(panel);
                }}
              >
                <span className="layoutCheck" aria-hidden="true">
                  {shown && <Check />}
                </span>
                {LABELS[panel]}
              </button>
            );
          })}
          <hr />
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              reset();
              close();
            }}
          >
            <RotateCcw />
            Reset layout
          </button>
        </div>
      )}
    </div>
  );
}
