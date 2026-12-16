import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { IKForm } from "../ConstraintSetup";
import type { AnimDocument } from "../session/types";
import type { BatchCommand, StackCommand } from "../session/commands";
import { addConstraint, stackCommand } from "./commands";
import { Stack, type StackIntent } from "./Stack";

type Props = {
  doc: AnimDocument;
  selected: string;
  revision: number;
  clipId: string | null;
  playhead: number;
  pause: () => void;
  selectPath: (id: string | null) => void;
  seek: (time: number) => void;
  commit: (command: StackCommand | BatchCommand) => void;
  children: ReactNode;
};

export function ConstraintSetup({ doc, selected, revision, clipId, playhead, pause, seek, commit, children, selectPath }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, edit] = useState<{ revision: number; id: string | null }>();
  const { constraints, skeleton: { nodes } } = doc;
  function dispatch(intent: StackIntent) {
    switch (intent.type) {
      case "addChain": return commit({ type: "batch", commands: intent.links.map(link => ({ type: "add_constraint", ...link })) });
      case "addIK": return edit({ revision, id: null });
      case "editIK": return edit({ revision, id: intent.id });
      case "seek":
        if (intent.clipId === clipId) seek(intent.time_s);
        return;
      default: commit(stackCommand(constraints, intent));
    }
  }
  const editing = draft?.revision === revision
    ? draft.id === null ? null : constraints.find(c => c.id === draft.id && c.kind.kind === "ik")
    : undefined;
  return <>
    <button className="constraintToggle" aria-expanded={open} onClick={() => {
      pause();
      edit(undefined);
      setOpen(!open);
    }}>
      <ChevronRight size={14} /> Modifier stack · {constraints.length}
    </button>
    {!open ? children : editing !== undefined ? (
      <IKForm nodes={nodes} selected={selected} editing={editing} cancel={() => edit(undefined)}
        apply={(name, blend, kind) => commit(editing
          ? { type: "update_constraint", id: editing.id, name, blend, kind }
          : addConstraint(constraints, kind, name, blend))} />
    ) : (
      <Stack selectPath={selectPath} constraints={constraints} nodes={nodes} clips={doc.clips} activeClipId={clipId}
        playhead={playhead} selectedNodeId={selected} onIntent={dispatch} />
    )}
  </>;
}
