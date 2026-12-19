// Manual skeleton editing in Setup: placement, chain parenting, mirroring,
// attachment binding and pivots, plus the bone lock that protects them.
//
// Every action is one shared document-store command, so a placement, a parent
// change, a mirror, a bound part or a moved pivot is one revision and one undo
// step, and a refusal leaves the document, revision and both history stacks
// untouched. The panel never rewrites the document itself, which keeps the
// rest pose, the clip keys and the locks under the document layer's rules.
//
// The labels carry both editions the editor ships: English and Russian, the
// same pair the help reader and the loading screen expose.

import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Link2, Move3d, RefreshCw, Trash2, Unlock, Lock, Plus } from "lucide-react";
import { chainError } from "../ConstraintSetup";
import type { Pivot, Transform2d, Vec2 } from "../session/types";
import type { LockCommand, SkeletonCommand } from "../session/commands";
import type { AnimDocument, Node } from "../session/types";
import {
  chainDepth,
  deleteNodeCommand,
  deletionRefusal,
  fieldValue,
  jointSlots,
  mirrorNodesCommand,
  setNodePoseCommand,
  subtreeNodes,
  transformFields,
  transformFromFields,
  type DeletionRefusal,
  type MirrorScope,
  type TransformField,
} from "./edit";
import "./skeletonEdit.css";

type Language = "en" | "ru";

/** The two inheritance switches, applied as one shared document command. */
type InheritanceCommand = {
  type: "set_node_inheritance";
  node: string;
  inherit_rotation: boolean;
  inherit_scale: boolean;
};

/** A label rewrite reuses the atomic whole-document command. */
type RenameCommand = { type: "replace_document"; document: AnimDocument };

const languageKey = "avengine.animator.help.language";

/** The single string table, with one entry per edition. */
type Copy = {
  title: string;
  language: string;
  placeTitle: string;
  placeOnStage: string;
  placeHint: string;
  worldX: string;
  worldY: string;
  place: string;
  jointTitle: string;
  label: string;
  parent: string;
  parentNone: string;
  length: string;
  lengthNone: string;
  inheritRotation: string;
  inheritScale: string;
  keepChildren: string;
  bindRest: string;
  applyJoint: string;
  chainHint: string;
  applyOrder: string;
  invalidParent: string;
  mirrorTitle: string;
  axis: string;
  scope: string;
  scopeJoint: string;
  scopeSubtree: string;
  scopeRig: string;
  restPolicy: string;
  restKeep: string;
  restLocal: string;
  mirror: string;
  mirrorHint: string;
  bindingTitle: string;
  slot: string;
  part: string;
  bind: string;
  pivotX: string;
  pivotY: string;
  pivotAngle: string;
  applyPivot: string;
  noSlot: string;
  lockTitle: string;
  lockJoint: string;
  unlockJoint: string;
  lockedList: string;
  lockedNote: string;
  unlockedNote: string;
  undoNote: string;
  deleteTitle: string;
  deleteJoint: string;
  deleteHint: string;
  deleteConfirm: string;
  confirmDelete: string;
  cancelDelete: string;
  deleteLocked: string;
  deleteReasons: Record<DeletionRefusal, string>;
  fields: Record<TransformField, string>;
};

const copy: Record<Language, Copy> = {
  en: {
    title: "Skeleton",
    language: "Panel language",
    placeTitle: "Place joint",
    placeOnStage: "Place on stage",
    placeHint: "Click the stage while armed to add a joint under the selected parent.",
    worldX: "World X",
    worldY: "World Y",
    place: "Place joint",
    jointTitle: "Joint",
    label: "Label",
    parent: "Parent",
    parentNone: "None · root",
    length: "Length",
    lengthNone: "None",
    inheritRotation: "Inherit rotation",
    inheritScale: "Inherit scale",
    keepChildren: "Keep children in place",
    bindRest: "Bind rest pose",
    applyJoint: "Apply joint",
    chainHint: "Keep children in place keeps every sampled world pose and the rest pose unchanged.",
    applyOrder: "Apply the joint transform and the parent change separately.",
    invalidParent: "Choose a parent outside this branch that keeps IK chains intact.",
    mirrorTitle: "Mirror",
    axis: "Axis",
    scope: "Scope",
    scopeJoint: "Selected joint",
    scopeSubtree: "Subtree",
    scopeRig: "Whole rig",
    restPolicy: "Bind pose",
    restKeep: "Keep rest pose",
    restLocal: "Rebind mirrored pose",
    mirror: "Mirror",
    mirrorHint: "Mirrors the base pose. Keys stay unchanged; a locked joint refuses the whole edit.",
    bindingTitle: "Binding and pivot",
    slot: "Slot",
    part: "Part",
    bind: "Bind part",
    pivotX: "Pivot X",
    pivotY: "Pivot Y",
    pivotAngle: "Pivot rotation °",
    applyPivot: "Apply pivot",
    noSlot: "No slot is bound to this joint yet.",
    lockTitle: "Locks",
    lockJoint: "Lock joint",
    unlockJoint: "Unlock joint",
    lockedList: "Locked joints",
    lockedNote: "This joint is locked. Unlock it to place, mirror, reparent or edit it.",
    unlockedNote: "A lock protects the joint, its track and every joint added below it.",
    undoNote: "Undo restores each step as one revision.",
    deleteTitle: "Delete joint",
    deleteJoint: "Delete joint",
    deleteHint: "Deletes one leaf joint that no slot, clip, pose, mask or constraint uses. Undo restores it in one step.",
    deleteConfirm: "Delete this joint? The parent stays selected and Undo restores it.",
    confirmDelete: "Confirm delete",
    cancelDelete: "Cancel",
    deleteLocked: "Unlock this joint before deleting it.",
    deleteReasons: {
      root: "Root joints cannot be deleted.",
      children: "Move or delete child joints first.",
      slot: "Used by a slot.",
      track: "Used by a clip track.",
      pose: "Used by a pose.",
      mask: "Used by a mask.",
      constraint: "Used by a constraint.",
    },
    fields: {
      x: "X",
      y: "Y",
      angle: "Rotation °",
      sx: "Scale X",
      sy: "Scale Y",
      shx: "Shear X",
      shy: "Shear Y",
    },
  },
  ru: {
    title: "Скелет",
    language: "Язык панели",
    placeTitle: "Поставить сустав",
    placeOnStage: "Ставить на сцене",
    placeHint: "Включите и щёлкните по сцене, чтобы добавить сустав под выбранным родителем.",
    worldX: "Мировая X",
    worldY: "Мировая Y",
    place: "Поставить сустав",
    jointTitle: "Сустав",
    label: "Название",
    parent: "Родитель",
    parentNone: "Нет · корень",
    length: "Длина",
    lengthNone: "Нет",
    inheritRotation: "Наследовать поворот",
    inheritScale: "Наследовать масштаб",
    keepChildren: "Сохранить дочерние на месте",
    bindRest: "Привязать позу покоя",
    applyJoint: "Применить сустав",
    chainHint: "Сохранение дочерних не меняет мировые позы и позу покоя.",
    applyOrder: "Примените трансформацию сустава и смену родителя по отдельности.",
    invalidParent: "Выберите родителя вне этой ветви, сохраняя цепочки IK.",
    mirrorTitle: "Зеркало",
    axis: "Ось",
    scope: "Область",
    scopeJoint: "Выбранный сустав",
    scopeSubtree: "Ветвь",
    scopeRig: "Весь скелет",
    restPolicy: "Поза покоя",
    restKeep: "Сохранить позу покоя",
    restLocal: "Привязать зеркальную позу",
    mirror: "Отразить",
    mirrorHint: "Отражает базовую позу. Ключи не меняются; заблокированный сустав отменяет правку.",
    bindingTitle: "Привязка и пивот",
    slot: "Слот",
    part: "Часть",
    bind: "Привязать часть",
    pivotX: "Пивот X",
    pivotY: "Пивот Y",
    pivotAngle: "Поворот пивота °",
    applyPivot: "Применить пивот",
    noSlot: "К этому суставу ещё не привязан слот.",
    lockTitle: "Блокировки",
    lockJoint: "Заблокировать сустав",
    unlockJoint: "Разблокировать сустав",
    lockedList: "Заблокированные суставы",
    lockedNote: "Сустав заблокирован. Снимите блокировку, чтобы ставить, отражать, переподчинять или править его.",
    unlockedNote: "Блокировка защищает сустав, его дорожку и каждый добавленный ниже сустав.",
    undoNote: "Отмена возвращает каждый шаг как одну ревизию.",
    deleteTitle: "Удаление сустава",
    deleteJoint: "Удалить сустав",
    deleteHint: "Удаляет один листовой сустав, не занятый слотом, клипом, позой, маской или ограничением. Отмена возвращает его одним шагом.",
    deleteConfirm: "Удалить этот сустав? Родитель останется выбранным, а отмена вернёт сустав.",
    confirmDelete: "Подтвердить удаление",
    cancelDelete: "Отмена",
    deleteLocked: "Снимите блокировку, чтобы удалить сустав.",
    deleteReasons: {
      root: "Корневые суставы удалять нельзя.",
      children: "Сначала переместите или удалите дочерние суставы.",
      slot: "Используется слотом.",
      track: "Используется дорожкой клипа.",
      pose: "Используется позой.",
      mask: "Используется маской.",
      constraint: "Используется ограничением.",
    },
    fields: {
      x: "X",
      y: "Y",
      angle: "Поворот °",
      sx: "Масштаб X",
      sy: "Масштаб Y",
      shx: "Сдвиг X",
      shy: "Сдвиг Y",
    },
  },
};

function initialLanguage(): Language {
  try {
    return localStorage.getItem(languageKey) === "ru" ? "ru" : "en";
  } catch {
    return "en";
  }
}

/**
 * True when both transforms carry the same numbers, shear included.
 *
 * The form shows every channel rounded, so an untouched field comes back a
 * hair away from the document value. Comparing with that tolerance keeps a
 * parent change from looking like a simultaneous pose edit.
 */
function sameTransform(left: Transform2d, right: Transform2d) {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6;
  return (
    close(left.translation.x, right.translation.x) &&
    close(left.translation.y, right.translation.y) &&
    close(left.rotation_rad, right.rotation_rad) &&
    close(left.scale.x, right.scale.x) &&
    close(left.scale.y, right.scale.y) &&
    close(left.shear?.x ?? 0, right.shear?.x ?? 0) &&
    close(left.shear?.y ?? 0, right.shear?.y ?? 0)
  );
}

function degrees(radians: number) {
  return Number(((radians * 180) / Math.PI).toFixed(4));
}

export type SkeletonEditProps = {
  doc: AnimDocument;
  selected: string;
  skin: string;
  /** Stage selection point in rig units, used as the placement default. */
  world: Vec2;
  placing: boolean;
  onPlacing: (active: boolean) => void;
  place: (world: Vec2) => void;
  report: (message: string) => void;
  apply: (command: InheritanceCommand | RenameCommand | SkeletonCommand | LockCommand, refusal?: string) => void;
  /** Selection to restore after the panel deletes a safe leaf joint. */
  onDelete: (selected: string) => void;
};

export function SkeletonEdit({
  doc,
  selected,
  skin,
  world,
  placing,
  onPlacing,
  place,
  report,
  apply,
  onDelete,
}: SkeletonEditProps) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [mirrorAxis, setMirrorAxis] = useState<"x" | "y">("x");
  const [mirrorScope, setMirrorScope] = useState<MirrorScope>("joint");
  const [mirrorRest, setMirrorRest] = useState<"keep" | "local">("keep");
  const [slotChoice, setSlotChoice] = useState<string>();
  const [partChoice, setPartChoice] = useState<string>();
  const [placeX, setPlaceX] = useState(() => String(Number(world.x.toFixed(3))));
  const [placeY, setPlaceY] = useState(() => String(Number(world.y.toFixed(3))));
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const t = copy[language];

  useLayoutEffect(() => {
    try {
      localStorage.setItem(languageKey, language);
    } catch {
      // A private session without storage still reads the Dataset below.
    }
    document.documentElement.dataset.helpLanguage = language;
  }, [language]);
  // A confirmation belongs to one joint, so a new selection starts closed.
  useEffect(() => setConfirmingDelete(false), [selected]);

  const node = doc.skeleton.nodes.find((entry) => entry.id === selected);
  const locked = (doc.locked_bones ?? []).includes(selected);
  const lockedBones = doc.locked_bones ?? [];
  const depth = useMemo(() => chainDepth(doc), [doc]);
  const slots = useMemo(() => jointSlots(doc, selected, skin), [doc, selected, skin]);
  const slot = slots.find((entry) => entry.slot === slotChoice) ?? slots[0];
  // Undo, a bind or a reopened document restores the slot's own default part,
  // so a pinned preview part yields to it instead of editing a stale one.
  useEffect(() => {
    setPartChoice(undefined);
  }, [doc]);
  const part =
    slot?.parts.find((entry) => entry.id === partChoice) ??
    slot?.parts.find((entry) => entry.id === slot.current) ??
    slot?.parts[0];
  const attachment =
    doc.skins
      .find((entry) => entry.id === skin)
      ?.slots.find((entry) => entry.slot === slot?.slot)
      ?.attachments.find((entry) => entry.id === part?.id) ?? undefined;
  if (!node) return null;
  // A callback may run after a rerender, so the guard's narrowing is pinned.
  const joint = node;
  const deleteRefusal = deletionRefusal(doc, joint);
  const deleteBlocked = locked
    ? t.deleteLocked
    : deleteRefusal
      ? t.deleteReasons[deleteRefusal]
      : "";

  const blocked = new Set(subtreeNodes(doc, selected));
  // A locked joint refuses placement; a root is a valid parent, so a new
  // joint can be added above the current top of the hierarchy.
  const placeLocked = locked;
  const formKey = JSON.stringify([
    node.id,
    node.name,
    node.parent,
    node.local,
    node.rest,
    node.length,
    node.inherit_rotation,
    node.inherit_scale,
  ]);

  /**
   * Chain-valid parents: never the joint itself or a joint below it, and never
   * a move that breaks a legacy IK chain or a two-bone root, mid and tip.
   */
  function validParent(candidate: Node) {
    if (blocked.has(candidate.id)) return false;
    const proposed = doc.skeleton.nodes.map((entry) =>
      entry.id === selected ? { ...entry, parent: candidate.id } : entry,
    );
    const proposedParent = (id: string) =>
      proposed.find((entry) => entry.id === id)?.parent ?? null;
    return !doc.constraints.some(({ kind }) =>
      kind.kind === "ik"
        ? !chainError(doc.skeleton.nodes, kind) && Boolean(chainError(proposed, kind))
        : kind.kind === "two_bone_ik" &&
          (proposedParent(kind.mid) !== kind.root || proposedParent(kind.tip) !== kind.mid)
    );
  }

  function submitJoint(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const data = new FormData(event.currentTarget);
    const text = (key: string) => String(data.get(key) ?? "");
    const number = (key: string) => Number(text(key));
    const values = {} as Record<TransformField, number>;
    for (const field of transformFields) values[field] = number(field);
    const nextLocal = transformFromFields(values);
    // An empty length field clears the bone length; it is not "keep as it was".
    const nextLength = text("length") === "" ? null : number("length");
    const nextParent = text("parent") || null;
    const keepChildren = data.has("keepChildren");
    const nextName = text("name").trim();
    const bindRest = data.has("bindRest");
    const lengthChanged =
      nextLength === null
        ? joint.length !== null
        : joint.length === null || Math.abs(nextLength - joint.length) > 1e-6;
    const poseChanged = !sameTransform(nextLocal, joint.local) || lengthChanged;
    const parentChanged = nextParent !== joint.parent;
    const nameChanged = nextName !== joint.name;
    if (parentChanged && (poseChanged || nameChanged || bindRest)) {
      report(t.applyOrder);
      return;
    }
    if (parentChanged) {
      const candidate =
        nextParent === null ? undefined : doc.skeleton.nodes.find((n) => n.id === nextParent);
      if (nextParent === null || !candidate || !validParent(candidate)) {
        report(t.invalidParent);
        return;
      }
      apply({
        type: "set_node_parent",
        node: selected,
        parent: nextParent,
        keep_world: keepChildren,
      });
      return;
    }
    if (!poseChanged && !nameChanged && !bindRest) return;
    if (!nameChanged) {
      apply(
        setNodePoseCommand({
          node: selected,
          local: nextLocal,
          rest: bindRest ? nextLocal : undefined,
          length: nextLength,
          keep_world: keepChildren,
        }),
      );
      return;
    }
    // The pose commands never carry a label, so a rename rewrites that one
    // node in the same single revision and undo step as any pose change.
    const nodes = doc.skeleton.nodes.map((entry) =>
      entry.id === selected
        ? {
            ...entry,
            name: nextName,
            local: nextLocal,
            rest: bindRest ? nextLocal : entry.rest,
            length: nextLength,
          }
        : entry,
    );
    apply({ type: "replace_document", document: { ...doc, skeleton: { ...doc.skeleton, nodes } } });
  }

  function submitPlacement(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const x = Number(placeX);
    const y = Number(placeY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    place({ x, y });
  }

  function submitPivot(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slot || !part || !attachment) return;
    const data = new FormData(event.currentTarget);
    const pivot: Pivot = {
      offset: { x: Number(data.get("pivotX")), y: Number(data.get("pivotY")) },
      rotation_rad: (Number(data.get("pivotAngle")) * Math.PI) / 180,
    };
    if (!Number.isFinite(pivot.offset.x) || !Number.isFinite(pivot.offset.y)) return;
    apply({ type: "set_attachment_pivot", slot: slot.slot, attachment: part.id, pivot });
  }

  function toggleLock() {
    apply({
      type: "set_locked_bones",
      nodes: locked
        ? lockedBones.filter((id) => id !== selected)
        : [...lockedBones.filter((id) => id !== selected), selected],
    });
  }

  return (
    <div className="properties skeletonEdit" data-language={language}>
      <h3>
        {t.title}
        <span className="skeletonLanguage" role="group" aria-label={t.language}>
          {(["en", "ru"] as const).map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={language === code}
              onClick={() => setLanguage(code)}
            >
              {code.toUpperCase()}
            </button>
          ))}
        </span>
      </h3>

      <section className="skeletonSection skeletonPlace">
        <h4>{t.placeTitle}</h4>
        <button
          type="button"
          className="skeletonArm"
          data-hint="Place on stage"
          aria-pressed={placing}
          disabled={placeLocked}
          onClick={() => onPlacing(!placing)}
        >
          <Move3d size={14} />
          {t.placeOnStage}
        </button>
        <small>{locked ? t.lockedNote : t.placeHint}</small>
        <form onSubmit={submitPlacement}>
          <label>
            {t.worldX}
            <input
              type="number"
              step="any"
              value={placeX}
              disabled={placeLocked}
              onChange={(event) => setPlaceX(event.target.value)}
            />
          </label>
          <label>
            {t.worldY}
            <input
              type="number"
              step="any"
              value={placeY}
              disabled={placeLocked}
              onChange={(event) => setPlaceY(event.target.value)}
            />
          </label>
          <button type="submit" disabled={placeLocked} data-hint="Place joint">
            <Plus size={14} />
            {t.place}
          </button>
        </form>
      </section>

      <section className="skeletonSection">
        <h4>{t.jointTitle}</h4>
        <form key={formKey} onSubmit={submitJoint}>
          <label>
            {t.label}
            <input name="name" defaultValue={node.name} required pattern=".*\S.*" disabled={locked} />
          </label>
          <label className="skeletonWide">
            {t.parent}
            <select name="parent" defaultValue={node.parent ?? ""} disabled={locked}>
              {node.parent === null ? (
                <option value="">{t.parentNone}</option>
              ) : (
                doc.skeleton.nodes.map((candidate) => (
                  <option
                    key={candidate.id}
                    value={candidate.id}
                    disabled={!validParent(candidate)}
                  >
                    {"· ".repeat(depth.get(candidate.id) ?? 0)}
                    {candidate.name} · {candidate.id}
                  </option>
                ))
              )}
            </select>
          </label>
          {transformFields.map((field) => (
            <label key={field}>
              {t.fields[field]}
              <input
                type="number"
                step="any"
                name={field}
                required
                defaultValue={Number(fieldValue(node.local, field).toFixed(6))}
                disabled={locked}
              />
            </label>
          ))}
          <label>
            {t.length}
            <input
              type="number"
              step="any"
              min="0"
              name="length"
              placeholder={t.lengthNone}
              defaultValue={
                node.length === null ? "" : Number(node.length.toFixed(6))
              }
              disabled={locked}
            />
          </label>
          <div className="skeletonRow">
            <label>
              <input
                type="checkbox"
                name="inherit_rotation"
                checked={node.inherit_rotation ?? true}
                disabled={locked || node.parent === null}
                onChange={(event) =>
                  apply({
                    type: "set_node_inheritance",
                    node: selected,
                    inherit_rotation: event.target.checked,
                    inherit_scale: node.inherit_scale ?? true,
                  })
                }
              />
              {t.inheritRotation}
            </label>
            <label>
              <input
                type="checkbox"
                name="inherit_scale"
                checked={node.inherit_scale ?? true}
                disabled={locked || node.parent === null}
                onChange={(event) =>
                  apply({
                    type: "set_node_inheritance",
                    node: selected,
                    inherit_rotation: node.inherit_rotation ?? true,
                    inherit_scale: event.target.checked,
                  })
                }
              />
              {t.inheritScale}
            </label>
          </div>
          <label className="skeletonWide">
            <input type="checkbox" name="keepChildren" defaultChecked disabled={locked} />
            {t.keepChildren}
          </label>
          <label className="skeletonWide">
            <input type="checkbox" name="bindRest" disabled={locked} />
            {t.bindRest}
          </label>
          <small className="skeletonWide">{t.chainHint}</small>
          <button type="submit" className="skeletonWide" disabled={locked}>
            <RefreshCw size={13} />
            {t.applyJoint}
          </button>
        </form>
      </section>

      <section className="skeletonSection skeletonDelete">
        <h4>{t.deleteTitle}</h4>
        {confirmingDelete ? (
          <>
            <small role="status">{t.deleteConfirm}</small>
            <div className="skeletonRow">
              <button
                type="button"
                disabled={Boolean(deleteBlocked)}
                onClick={() => {
                  if (deleteBlocked) return;
                  apply(deleteNodeCommand(doc, selected));
                  setConfirmingDelete(false);
                  onDelete(joint.parent ?? "");
                }}
              >
                <Trash2 size={13} />
                {t.confirmDelete}
              </button>
              <button type="button" onClick={() => setConfirmingDelete(false)}>
                {t.cancelDelete}
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            disabled={Boolean(deleteBlocked)}
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2 size={13} />
            {t.deleteJoint}
          </button>
        )}
        <small>{deleteBlocked || t.deleteHint}</small>
      </section>

      <section className="skeletonSection">
        <h4>{t.mirrorTitle}</h4>
        <div className="skeletonRow">
          <label>
            {t.axis}
            <select
              aria-label={t.axis}
              value={mirrorAxis}
              onChange={(event) => setMirrorAxis(event.target.value === "y" ? "y" : "x")}
              disabled={locked}
            >
              <option value="x">X</option>
              <option value="y">Y</option>
            </select>
          </label>
          <label>
            {t.scope}
            <select
              aria-label={t.scope}
              value={mirrorScope}
              onChange={(event) => setMirrorScope(event.target.value as MirrorScope)}
              disabled={locked}
            >
              <option value="joint">{t.scopeJoint}</option>
              <option value="subtree">{t.scopeSubtree}</option>
              <option value="rig">{t.scopeRig}</option>
            </select>
          </label>
          <label>
            {t.restPolicy}
            <select
              aria-label={t.restPolicy}
              value={mirrorRest}
              onChange={(event) => setMirrorRest(event.target.value === "local" ? "local" : "keep")}
              disabled={locked}
            >
              <option value="keep">{t.restKeep}</option>
              <option value="local">{t.restLocal}</option>
            </select>
          </label>
        </div>
        <button
          type="button"
          disabled={locked}
          onClick={() =>
            apply(
              mirrorNodesCommand(doc, {
                axis: mirrorAxis,
                scope: mirrorScope,
                joint: selected,
                rest: mirrorRest,
              }),
            )
          }
        >
          <RefreshCw size={13} />
          {t.mirror}
        </button>
        <small>{t.mirrorHint}</small>
      </section>

      <section className="skeletonSection">
        <h4>{t.bindingTitle}</h4>
        {slot ? (
          <>
            <div className="skeletonRow">
              <label>
                {t.slot}
                <select
                  aria-label={t.slot}
                  value={slot.slot}
                  onChange={(event) => {
                    setSlotChoice(event.target.value);
                    setPartChoice(undefined);
                  }}
                >
                  {slots.map((entry) => (
                    <option key={entry.slot} value={entry.slot}>
                      {entry.name} · {entry.slot}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t.part}
                <select
                  aria-label={t.part}
                  value={part?.id ?? ""}
                  onChange={(event) => setPartChoice(event.target.value)}
                >
                  {slot.parts.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} · {entry.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button
              type="button"
              disabled={!part || part.id === slot.current}
              onClick={() =>
                part &&
                apply({
                  type: "set_slot_default_attachment",
                  slot: slot.slot,
                  attachment: part.id,
                  skin,
                })
              }
            >
              <Link2 size={13} />
              {t.bind}
            </button>
            <form key={`${slot.slot}:${part?.id}`} onSubmit={submitPivot}>
              <label>
                {t.pivotX}
                <input
                  type="number"
                  step="any"
                  name="pivotX"
                  defaultValue={Number((attachment?.pivot.offset.x ?? 0).toFixed(6))}
                />
              </label>
              <label>
                {t.pivotY}
                <input
                  type="number"
                  step="any"
                  name="pivotY"
                  defaultValue={Number((attachment?.pivot.offset.y ?? 0).toFixed(6))}
                />
              </label>
              <label>
                {t.pivotAngle}
                <input
                  type="number"
                  step="any"
                  name="pivotAngle"
                  defaultValue={degrees(attachment?.pivot.rotation_rad ?? 0)}
                />
              </label>
              <button type="submit" disabled={!attachment}>
                {t.applyPivot}
              </button>
            </form>
          </>
        ) : (
          <small>{t.noSlot}</small>
        )}
      </section>

      <section className="skeletonSection skeletonLocks">
        <h4>{t.lockTitle}</h4>
        <button type="button" onClick={toggleLock} aria-pressed={locked}>
          {locked ? <Unlock size={13} /> : <Lock size={13} />}
          {locked ? t.unlockJoint : t.lockJoint}
        </button>
        <small>{locked ? t.lockedNote : t.unlockedNote}</small>
        {lockedBones.length > 0 && (
          <>
            <h5>{t.lockedList}</h5>
            <ul>
              {lockedBones.map((id) => {
                const entry = doc.skeleton.nodes.find((item) => item.id === id);
                return (
                  <li key={id}>
                    <span>{entry?.name ?? id}</span>
                    <button
                      type="button"
                      aria-label={`${t.unlockJoint}: ${entry?.name ?? id}`}
                      onClick={() =>
                        apply({
                          type: "set_locked_bones",
                          nodes: lockedBones.filter((item) => item !== id),
                        })
                      }
                    >
                      <Unlock size={12} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <small>{t.undoNote}</small>
      </section>
    </div>
  );
}
