import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  BUNDLED_PACK_CHARACTERS,
  hasBundledLicense,
} from "./examples/bundledCharacters";
import "./characterPicker.css";

// An example whose art ships under third-party terms is still just its own name
// here: the menu names the pack, never an upstream product or vendor. The entry
// carries the licence notice instead, and the exact terms stay in the pack's own
// `license.txt` beside `animator.ron`.
// A pack's menu label is its directory with words separated and capitalised, so
// `mix-and-match` reads like the document's own name, "Mix and Match": `and`
// stays lower case unless it opens the label.
const LOWERCASE_WORDS = new Set(["and", "of", "the"]);
/** Menu and loading label of one example pack directory. */
export function exampleLabel(id: string): string {
  return id
    .replace(/[_-]+/g, " ")
    .split(" ")
    .map((word, index) =>
      index > 0 && LOWERCASE_WORDS.has(word)
        ? word
        : word.replace(/\b\w/g, (letter) => letter.toUpperCase()),
    )
    .join(" ");
}
const characters = BUNDLED_PACK_CHARACTERS.map((id) => ({
  id,
  label: exampleLabel(id),
  licensed: hasBundledLicense(id),
}));

type Props = {
  disabled: boolean;
  onOpen: (id: string) => void;
};

export function CharacterPicker({ disabled, onOpen }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setExpanded(false);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [expanded]);

  function close() {
    setExpanded(false);
    trigger.current?.focus();
  }

  if (!characters.length) return null;

  return (
    <div
      className="characterPicker"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
      }}
    >
      <button
        ref={trigger}
        disabled={disabled}
        title="Open a bundled example project with its animations"
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setExpanded(true);
          }
        }}
      >
        Examples <ChevronDown size={14} />
      </button>
      {expanded && (
        <div
          id={id}
          role="menu"
          aria-label="Examples"
          onKeyDown={(event) => {
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const index = items.indexOf(event.target as HTMLButtonElement);
            switch (event.key) {
              case "Escape":
                close();
                break;
              case "Home":
                items[0].focus();
                break;
              case "End":
                items.at(-1)?.focus();
                break;
              case "ArrowUp":
                items.at(index - 1)?.focus();
                break;
              case "ArrowDown":
                items[(index + 1) % items.length].focus();
                break;
              default:
                return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {characters.map(({ id, label, licensed }, index) => (
            <button
              key={id}
              role="menuitem"
              tabIndex={-1}
              autoFocus={index === 0}
              title={
                licensed
                  ? `Art under a noncommercial licence: read examples/${id}/license.txt before use`
                  : undefined
              }
              onClick={() => {
                close();
                onOpen(id);
              }}
            >
              {label}
              {licensed && (
                <span className="characterPicker-license">Noncommercial art</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
