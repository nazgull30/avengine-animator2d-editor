import { useId, useRef, useState } from "react";
import {
  ChevronDown,
  FileArchive,
  FolderInput,
  FolderOpen,
  Grid2X2,
  Layers,
  ScanSearch,
  Save,
} from "lucide-react";
import "./menu.css";

type Props = {
  busy: boolean;
  folder?: string;
  openFolder(): void;
  /** Import one PSD file as a new project built from its raster layers. */
  importPsd(): void;
  openZip(): void;
  saveFolder(as: boolean): void;
  exportZip(): void;
  packAtlas(): void;
  /** Open the read-only atlas viewer: pages, regions, alpha and zoom. */
  inspectAtlas(): void;
};

export function ProjectMenu({
  busy,
  folder,
  openFolder,
  importPsd,
  openZip,
  saveFolder,
  exportZip,
  packAtlas,
  inspectAtlas,
}: Props) {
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
      className="portableProject"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) expand(false);
      }}
    >
      <button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        disabled={busy}
        onClick={() => (expanded ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show(event.key === "ArrowUp");
          }
        }}
      >
        Project <ChevronDown size={14} />
      </button>
      {expanded && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label="Project"
          onClick={close}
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
          <button role="menuitem" tabIndex={-1} onClick={openFolder}>
            <FolderOpen />
            Open Project folder
          </button>
          <button role="menuitem" tabIndex={-1} onClick={importPsd}>
            <Layers />
            Import PSD layers…
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => saveFolder(false)}
          >
            <Save />
            Save Project
          </button>
          {folder && (
            <button
              role="menuitem"
              tabIndex={-1}
              onClick={() => saveFolder(true)}
            >
              <FolderInput />
              Save Project As…
            </button>
          )}
          <button role="menuitem" tabIndex={-1} onClick={inspectAtlas}>
            <ScanSearch />
            Inspect texture atlas…
          </button>
          <button role="menuitem" tabIndex={-1} onClick={packAtlas}>
            <Grid2X2 />
            Pack texture atlas…
          </button>
          <hr />
          <button role="menuitem" tabIndex={-1} onClick={openZip}>
            <FileArchive />
            Open Package
          </button>
          <button role="menuitem" tabIndex={-1} onClick={exportZip}>
            <FileArchive />
            Export Package ZIP
          </button>
        </div>
      )}
    </div>
  );
}
