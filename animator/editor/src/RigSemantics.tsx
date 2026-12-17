import { useState, type FormEvent } from "react";
import type {
  AnimDocument,
  ContactPoint,
  ObjectRef,
  SymmetricPair,
} from "./session/types";
import type { Command } from "./session/commands";

const MAX_LABEL_BYTES = 64;
const CONTROL = /\p{Cc}/u;

function nodeRef(node: string): ObjectRef {
  return { kind: "node", node };
}

function refKey(ref: ObjectRef): string {
  switch (ref.kind) {
    case "node": return `node:${ref.node}`;
    case "slot": return `slot:${ref.slot}`;
    case "skin": return `skin:${ref.skin}`;
    case "attachment": return `attachment:${ref.attachment}`;
    case "layer": return `layer:${ref.layer}`;
    case "mask": return `mask:${ref.mask}`;
    case "constraint": return `constraint:${ref.constraint}`;
    case "clip": return `clip:${ref.clip}`;
    case "pose": return `pose:${ref.pose}`;
    case "event": return `event:${ref.clip}:${ref.event}`;
    case "texture": return `texture:${ref.asset}`;
    case "point": return `point:${ref.point}`;
  }
}

function sameRef(a: ObjectRef, b: ObjectRef): boolean {
  return refKey(a) === refKey(b);
}

function nodeName(doc: AnimDocument, id: string): string {
  const node = doc.skeleton.nodes.find((n) => n.id === id);
  return node ? `${node.name} · ${id}` : id;
}

type LabelOption = { key: string; ref: ObjectRef; label: string; group: string };

/** Every object a symmetry pair can name, grouped by kind. */
function objectOptions(doc: AnimDocument): LabelOption[] {
  const options: LabelOption[] = [];
  const add = (group: string, ref: ObjectRef, label: string) =>
    options.push({ key: refKey(ref), ref, label, group });
  for (const node of doc.skeleton.nodes)
    add("Joints", nodeRef(node.id), nodeName(doc, node.id));
  for (const slot of doc.slots) add("Slots", { kind: "slot", slot: slot.id }, slot.name || slot.id);
  for (const skin of doc.skins) {
    add("Skins", { kind: "skin", skin: skin.id }, skin.name || skin.id);
    for (const group of skin.slots)
      for (const art of group.attachments)
        add("Attachments", { kind: "attachment", attachment: art.id }, art.name || art.id);
  }
  for (const layer of doc.layers) add("Layers", { kind: "layer", layer: layer.id }, layer.name || layer.id);
  for (const mask of doc.masks) add("Masks", { kind: "mask", mask: mask.id }, mask.name || mask.id);
  for (const constraint of doc.constraints)
    add("Constraints", { kind: "constraint", constraint: constraint.id }, constraint.name || constraint.id);
  for (const clip of doc.clips) add("Clips", { kind: "clip", clip: clip.id }, clip.name || clip.id);
  for (const pose of doc.poses) add("Poses", { kind: "pose", pose: pose.id }, pose.name || pose.id);
  for (const asset of Object.keys(doc.textures ?? {}))
    add("Textures", { kind: "texture", asset }, asset);
  for (const point of doc.contact_points ?? [])
    add("Points", { kind: "point", point: point.id }, point.name || point.id);
  return options;
}

function refLabel(options: LabelOption[], ref: ObjectRef): string {
  return options.find((option) => option.key === refKey(ref))?.label ?? refKey(ref);
}

function parseLabels(text: string): string[] {
  return text.split(",").map((value) => value.trim()).filter(Boolean);
}

function labelProblem(labels: readonly string[]): string {
  const seen = new Set<string>();
  for (const label of labels) {
    const bytes = new TextEncoder().encode(label).length;
    if (bytes < 1 || bytes > MAX_LABEL_BYTES)
      return `Each tag must be 1–${MAX_LABEL_BYTES} bytes.`;
    if (label.trim() !== label) return "Tags cannot start or end with whitespace.";
    if (CONTROL.test(label)) return "Tags cannot contain control characters.";
    if (seen.has(label)) return `Duplicate tag “${label}”.`;
    seen.add(label);
  }
  return "";
}

function pairProblem(
  pairs: readonly SymmetricPair[],
  left: ObjectRef | null,
  right: ObjectRef | null,
): string {
  if (!left || !right) return "Choose two objects to pair.";
  if (sameRef(left, right)) return "A pair needs two different objects.";
  const existing = pairs.find(
    (pair) =>
      (sameRef(pair.left, left) && sameRef(pair.right, right)) ||
      (sameRef(pair.left, right) && sameRef(pair.right, left)),
  );
  if (existing) return "";
  const paired = (ref: ObjectRef) =>
    pairs.some((pair) => sameRef(pair.left, ref) || sameRef(pair.right, ref));
  if (paired(left) || paired(right))
    return "One end is already paired. Remove that pair first.";
  return "";
}

type Props = {
  doc: AnimDocument;
  selected: string;
  apply: (command: Command) => void;
};

export function RigSemantics({ doc, selected, apply }: Props) {
  const target = nodeRef(selected);
  const annotation = doc.annotations?.find((entry) => sameRef(entry.target, target));
  const roles = annotation?.roles ?? [];
  const tags = annotation?.tags ?? [];
  const [tagText, setTagText] = useState(tags.join(", "));
  const [tagError, setTagError] = useState("");
  const pairs = doc.symmetric_pairs ?? [];
  const options = objectOptions(doc);
  const [leftKey, setLeftKey] = useState(refKey(target));
  const [rightKey, setRightKey] = useState("");
  const [pairError, setPairError] = useState("");
  const points = doc.contact_points ?? [];
  const [draft, setDraft] = useState<ContactPoint>();
  const [pointError, setPointError] = useState("");
  const left = options.find((option) => option.key === leftKey)?.ref ?? target;
  const right = options.find((option) => option.key === rightKey)?.ref;
  const groups = [...new Set(options.map((option) => option.group))];
  const tagList = parseLabels(tagText);
  const tagProblem = labelProblem(tagList);

  function saveTags() {
    const problem = labelProblem(tagList);
    setTagError(problem);
    if (problem) return;
    // Roles are caller-owned and live outside this form; keep every one of them.
    apply({ type: "set_object_annotation", target, roles, tags: tagList });
  }

  function pair() {
    const problem = pairProblem(pairs, left, right ?? null);
    setPairError(problem);
    if (!problem && right) apply({ type: "set_symmetric_pair", left, right });
  }

  function newPoint(): ContactPoint {
    let n = 1;
    while (points.some((point) => point.id === `support_${n}`)) n++;
    return { id: `support_${n}`, name: "", node: selected, kind: "support", local: { x: 0, y: 0 } };
  }

  function savePoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const point: ContactPoint = {
      id: draft.id,
      name: name || undefined,
      node: String(data.get("node")),
      kind: String(data.get("kind")) === "contact" ? "contact" : "support",
      local: { x: Number(data.get("x")), y: Number(data.get("y")) },
    };
    if (CONTROL.test(name)) {
      setPointError("Point names cannot contain control characters.");
      return;
    }
    if (!Number.isFinite(point.local.x) || !Number.isFinite(point.local.y)) {
      setPointError("Enter a finite local X and Y.");
      return;
    }
    setPointError("");
    apply({
      type: "set_contact_point",
      id: point.id,
      name: point.name ?? "",
      node: point.node,
      kind: point.kind,
      local: point.local,
    });
    setDraft(undefined);
  }

  return (
    <section className="properties rigSemantics">
      <details open>
        <summary>Tags · {tags.length}</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            saveTags();
          }}
        >
          <label className="wide">
            Tags (comma-separated)
            <input
              name="tags"
              value={tagText}
              onChange={(event) => {
                setTagText(event.target.value);
                setTagError("");
              }}
              placeholder="hero, cloth"
            />
          </label>
          <small className="wide">
            {roles.length
              ? `Custom roles kept: ${roles.join(", ")}.`
              : "This object has no custom roles."}
          </small>
          {(tagError || tagProblem) && (
            <small className="wide" role="alert">
              {tagError || tagProblem}
            </small>
          )}
          <button type="submit">Apply tags</button>
        </form>
      </details>
      <details>
        <summary>Symmetry pairs · {pairs.length}</summary>
        <div className="rigSemanticsList">
          {pairs.map((entry) => (
            <button
              key={`${refKey(entry.left)}|${refKey(entry.right)}`}
              title="Remove symmetry pair"
              onClick={() =>
                apply({
                  type: "remove_symmetric_pair",
                  left: entry.left,
                  right: entry.right,
                })
              }
            >
              {refLabel(options, entry.left)} ↔ {refLabel(options, entry.right)} ×
            </button>
          ))}
        </div>
        <div className="rigSemanticsPair">
          <label>
            Left
            <select aria-label="Pair left" value={leftKey} onChange={(event) => setLeftKey(event.target.value)}>
              {groups.map((group) => (
                <optgroup key={group} label={group}>
                  {options
                    .filter((option) => option.group === group)
                    .map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label>
            Right
            <select aria-label="Pair right" value={rightKey} onChange={(event) => setRightKey(event.target.value)}>
              <option value="">Choose object</option>
              {groups.map((group) => (
                <optgroup key={group} label={group}>
                  {options
                    .filter((option) => option.group === group)
                    .map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
        {(pairError || (right ? pairProblem(pairs, left, right) : "")) && (
          <small role="alert">{pairError || (right ? pairProblem(pairs, left, right) : "")}</small>
        )}
        <button type="button" onClick={pair}>Add symmetry pair</button>
      </details>
      <details>
        <summary>Contact and support points · {points.length}</summary>
        <div className="rigSemanticsList">
          {points.map((point) => (
            <div key={point.id} className="rigSemanticsRow">
              <button
                title="Edit point"
                onClick={() => {
                  setDraft(point);
                  setPointError("");
                }}
              >
                {point.name || point.id} · {point.kind} · {nodeName(doc, point.node)} ·{" "}
                {point.local.x}, {point.local.y}
              </button>
              <button
                title="Remove point"
                aria-label={`Remove ${point.name || point.id}`}
                onClick={() => apply({ type: "remove_contact_point", id: point.id })}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        {draft ? (
          <form key={JSON.stringify(draft)} onSubmit={savePoint}>
            <label className="wide">
              Name
              <input name="name" defaultValue={draft.name ?? ""} placeholder="Optional" />
            </label>
            <label>
              Joint
              <select aria-label="Point joint" name="node" defaultValue={draft.node}>
                {doc.skeleton.nodes.map((node) => (
                  <option key={node.id} value={node.id}>
                    {nodeName(doc, node.id)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Kind
              <select aria-label="Point kind" name="kind" defaultValue={draft.kind}>
                <option value="support">support</option>
                <option value="contact">contact</option>
              </select>
            </label>
            <label>
              Local X
              <input type="number" step="any" name="x" required defaultValue={draft.local.x} />
            </label>
            <label>
              Local Y
              <input type="number" step="any" name="y" required defaultValue={draft.local.y} />
            </label>
            <small className="wide">{draft.id}</small>
            {pointError && (
              <small className="wide" role="alert">{pointError}</small>
            )}
            <button type="submit">{points.some((point) => point.id === draft.id) ? "Apply point" : "Create point"}</button>
            <button type="button" onClick={() => setDraft(undefined)}>Cancel</button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraft(newPoint());
              setPointError("");
            }}
          >
            Add support point
          </button>
        )}
      </details>
    </section>
  );
}
