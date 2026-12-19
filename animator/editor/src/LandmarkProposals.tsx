// Opt-in landmark suggestions for the assembled layers of one document.
//
// The panel is the human side of the read-only proposal engine: it shows what
// each layer scored against the skeleton, names the ambiguous and the missing
// layers instead of guessing, and lets a person override the landmark or the
// joint anchor before accepting anything. Every control leaves as one existing
// document command, so the store keeps its revision check, its locks and its
// history, and the panel itself never writes.
//
// Nothing here generates rig data. A proposal becomes project state only when a
// person accepts it, and accepting writes the persisted slot annotation role
// `landmark:<node id>` that the engine reads back after save and reopen.

import { useEffect, useMemo, useRef, useState } from "react";
import { browserLanguage, subscribeLanguage } from "./renderer/choice";
import type { Command } from "./session/commands";
import type {
  AnimDocument,
  Attachment,
  LandmarkProposal,
  LandmarkProposals,
  LandmarkProposalsRequest,
  ObjectRef,
  Pivot,
  Slot,
} from "./session/types";

/** Prefix the proposal engine reads as one manual layer-to-landmark pin. */
const PIN_PREFIX = "landmark:";

export type LandmarkLanguage = "en" | "ru";

const COPY = {
  title: { en: "Landmark suggestions", ru: "Предложения ориентиров" },
  open: { en: "Suggest landmarks", ru: "Предложить ориентиры" },
  close: { en: "Close suggestions", ru: "Закрыть предложения" },
  hint: {
    en: "Name and role evidence only. Nothing is written until you accept a row, and no rig data is generated.",
    ru: "Только имена и роли. Ничего не записывается, пока вы не примете строку, и данные рига не создаются.",
  },
  geometry: { en: "Use joint distance", ru: "Учитывать расстояние до узла" },
  radius: { en: "Radius", ru: "Радиус" },
  radiusHint: {
    en: "Geometry is off by default. A radius in rig units lets a nearby joint propose a layer that the name did not settle.",
    ru: "Геометрия по умолчанию выключена. Радиус в единицах рига позволяет ближайшему узлу предложить слой, который не определило имя.",
  },
  counts: {
    en: "{proposed} {proposedWord} · {ambiguous} ambiguous · {missing} missing · {refused} refused",
    ru: "Предложений: {proposed} · неоднозначных: {ambiguous} · без узла: {missing} · отклонено: {refused}",
  },
  ambiguous: { en: "Ambiguous", ru: "Неоднозначно" },
  missing: { en: "No landmark", ru: "Нет ориентира" },
  pinned: { en: "Accepted", ru: "Принято" },
  suggested: { en: "Suggested", ru: "Предложено" },
  reasonNoPlacement: {
    en: "the name matches no joint and the layer carries no placement",
    ru: "имя не совпадает с узлом, а слой не имеет размещения",
  },
  reasonGeometryDisabled: {
    en: "the name matches no joint, and joint distance is off",
    ru: "имя не совпадает с узлом, а расстояние до узла выключено",
  },
  reasonNoLandmark: {
    en: "no joint is inside the radius",
    ru: "в радиусе нет узла",
  },
  basisManual: { en: "accepted", ru: "принято" },
  basisName: { en: "name", ru: "имя" },
  basisRole: { en: "role", ru: "роль" },
  basisGeometry: { en: "distance", ru: "расстояние" },
  confidence: { en: "Confidence", ru: "Уверенность" },
  role: { en: "Role", ru: "Роль" },
  noRole: { en: "no role", ru: "роль не найдена" },
  landmark: { en: "Landmark", ru: "Ориентир" },
  landmarkNone: { en: "Choose a joint", ru: "Выберите узел" },
  applyLandmark: { en: "Accept landmark", ru: "Принять ориентир" },
  clearLandmark: { en: "Clear accepted landmark", ru: "Снять ориентир" },
  overrideHint: {
    en: "Accepting stores the manual pin as a slot annotation role, so it survives save and reopen and one undo removes it.",
    ru: "Принятие сохраняет ручную привязку как роль аннотации слота, поэтому она переживает сохранение и повторное открытие, а одна отмена её убирает.",
  },
  anchor: { en: "Joint anchor offset", ru: "Смещение узла" },
  anchorX: { en: "X", ru: "X" },
  anchorY: { en: "Y", ru: "Y" },
  applyAnchor: { en: "Move joint anchor", ru: "Сдвинуть узел" },
  anchorHint: {
    en: "Rig units from the slot joint. Moving the anchor is one attachment revision that undo removes.",
    ru: "Единицы рига от узла слота. Сдвиг узла — одна ревизия вложения, которую убирает отмена.",
  },
  anchorImageOnly: {
    en: "The anchor override needs an image attachment; this layer draws other artwork.",
    ru: "Смещение доступно только для изображения; этот слой рисует другую графику.",
  },
  anchorNoAttachment: {
    en: "This layer has no default attachment, so there is no anchor to move.",
    ru: "У этого слоя нет вложения по умолчанию, поэтому смещать нечего.",
  },
  lockedLayer: {
    en: "A lock protects this layer's attachment, so no landmark can be accepted for it.",
    ru: "Замок защищает вложение этого слоя, поэтому ориентир для него принять нельзя.",
  },
  lockedLandmark: {
    en: "A bone lock protects the proposed joint; unlock it before accepting.",
    ru: "Замок кости защищает предложенный узел; снимите его перед принятием.",
  },
  refused: { en: "Refused assignments", ru: "Отклонённые привязки" },
  refusedRow: { en: "{layer} → {landmark}", ru: "{layer} → {landmark}" },
  reasonUnknownLayer: { en: "unknown layer", ru: "неизвестный слой" },
  reasonUnknownLandmark: { en: "unknown joint", ru: "неизвестный узел" },
  reasonDuplicateLayer: { en: "layer named twice", ru: "слой указан дважды" },
  reasonLocked: { en: "locked", ru: "замок" },
  truncated: {
    en: "Only the first rows of every list are shown.",
    ru: "Показаны только первые строки каждого списка.",
  },
  empty: {
    en: "The document has no layer to suggest.",
    ru: "В документе нет слоёв для предложения.",
  },
  readOnly: {
    en: "Suggesting is read-only: the revision and the undo history stay untouched.",
    ru: "Предложение работает только на чтение: ревизия и история отмены не меняются.",
  },
  percentage: { en: "{percent}%", ru: "{percent}%" },
} as const;

type Copy = { readonly [K in keyof typeof COPY]: string };

function copyOf(language: LandmarkLanguage): Copy {
  return Object.fromEntries(
    Object.entries(COPY).map(([key, value]) => [key, value[language]]),
  ) as Copy;
}

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function countWord(
  count: number,
  forms: readonly [string, string],
  language: LandmarkLanguage,
) {
  if (language === "ru") return forms[1];
  return count === 1 ? forms[0] : forms[1];
}

/** Localized wording of one evidence tier. */
function basisLabel(basis: string | null, text: Copy) {
  switch (basis) {
    case "manual":
      return text.basisManual;
    case "name":
      return text.basisName;
    case "role":
      return text.basisRole;
    case "geometry":
      return text.basisGeometry;
    default:
      return basis ?? "";
  }
}

/** Localized wording of one missing reason. */
function missingLabel(reason: string, text: Copy) {
  switch (reason) {
    case "no-placement":
      return text.reasonNoPlacement;
    case "geometry-disabled":
      return text.reasonGeometryDisabled;
    case "no-landmark":
      return text.reasonNoLandmark;
    default:
      return reason;
  }
}

/** Localized wording of one refused assignment. */
function refusalLabel(reason: string, text: Copy) {
  switch (reason) {
    case "unknown-layer":
      return text.reasonUnknownLayer;
    case "unknown-landmark":
      return text.reasonUnknownLandmark;
    case "duplicate-layer":
      return text.reasonDuplicateLayer;
    case "locked":
      return text.reasonLocked;
    default:
      return reason;
  }
}

function slotTarget(slot: string): ObjectRef {
  return { kind: "slot", slot };
}

/** Slots are the only targets this panel annotates, so the key stays simple. */
function slotKey(ref: ObjectRef): string {
  return ref.kind === "slot" ? `slot:${ref.slot}` : "";
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function slotOf(doc: AnimDocument, id: string): Slot | undefined {
  return doc.slots.find((slot) => slot.id === id);
}

/** The default attachment of one slot, wherever the owning skin declares it. */
function defaultAttachment(doc: AnimDocument, id: string): Attachment | undefined {
  const attachment = slotOf(doc, id)?.default_attachment;
  if (!attachment) return undefined;
  for (const skin of doc.skins)
    for (const group of skin.slots)
      for (const entry of group.attachments)
        if (entry.id === attachment) return entry;
  return undefined;
}

/** Roles already authored on one slot, in document order. */
function slotRoles(doc: AnimDocument, id: string): string[] {
  const target = slotTarget(id);
  const annotation = (doc.annotations ?? []).find(
    (entry) => slotKey(entry.target) === slotKey(target),
  );
  return annotation?.roles ?? [];
}

/** The persisted manual landmark pin of one slot, when it carries one. */
function pinnedLandmark(roles: readonly string[]): string | null {
  const pin = roles.find(
    (role) => role.startsWith(PIN_PREFIX) && role.length > PIN_PREFIX.length,
  );
  return pin ? pin.slice(PIN_PREFIX.length) : null;
}

function nodeLabel(doc: AnimDocument, id: string) {
  const node = doc.skeleton.nodes.find((entry) => entry.id === id);
  return node ? `${node.name} · ${node.id}` : id;
}

export type LandmarkProposalsPanelProps = {
  readonly doc: AnimDocument;
  /** Current document revision; a change re-reads the proposals. */
  readonly revision: number;
  /** Read-only proposals for this document. */
  propose(request: LandmarkProposalsRequest): LandmarkProposals;
  apply(command: Command): void;
};

export function LandmarkProposalsPanel(props: LandmarkProposalsPanelProps) {
  const [language, setLanguage] = useState<LandmarkLanguage>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  const text = useMemo(() => copyOf(language), [language]);

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState(false);
  const [radius, setRadius] = useState("0.5");
  const [report, setReport] = useState<LandmarkProposals | null>(null);
  const [error, setError] = useState("");
  /** One pending landmark choice per layer, before it is accepted. */
  const [choices, setChoices] = useState<Record<string, string>>({});
  /** One pending joint anchor offset per layer, before it is applied. */
  const [anchors, setAnchors] = useState<Record<string, { x: number; y: number }>>({});

  // `propose` is a fresh closure on every parent render; reading it through a
  // ref keeps the read tied to the revision instead of the render count.
  const propose = useRef(props.propose);
  propose.current = props.propose;

  const distance = Number(radius);
  const radiusReady = Number.isFinite(distance) && distance > 0;

  useEffect(() => {
    if (!open) return;
    try {
      setReport(
        propose.current(
          geometry && radiusReady ? { max_distance: distance } : {},
        ),
      );
      setError("");
    } catch (caught) {
      setReport(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, geometry, radiusReady, distance, props.revision]);

  const proposals = report?.proposals ?? [];
  const missingByLayer = new Map((report?.missing ?? []).map((entry) => [entry.layer, entry]));
  const counts = report
    ? {
        proposed: report.proposals.length,
        proposedWord: countWord(
          report.proposals.length,
          ["layer", "layers"],
          language,
        ),
        ambiguous: report.total_ambiguous,
        missing: report.total_missing,
        refused: report.total_rejected_hints,
      }
    : { proposed: 0, proposedWord: "layers", ambiguous: 0, missing: 0, refused: 0 };

  function acceptPin(row: LandmarkProposal, landmark: string, roles: string[]) {
    const target = slotTarget(row.layer);
    const existing = (props.doc.annotations ?? []).find(
      (entry) => slotKey(entry.target) === slotKey(target),
    );
    const next = roles.filter((role) => !role.startsWith(PIN_PREFIX));
    if (landmark) next.push(`${PIN_PREFIX}${landmark}`);
    props.apply({
      type: "set_object_annotation",
      target,
      roles: next,
      tags: existing?.tags ?? [],
    });
    setChoices((current) => withoutKey(current, row.layer));
  }

  function acceptAnchor(row: LandmarkProposal, attachment: Attachment, pivot: Pivot) {
    const draft = anchors[row.layer] ?? pivot.offset;
    props.apply({
      type: "set_image_attachment_region",
      slot: row.slot,
      attachment: attachment.id,
      region: { type: "keep" },
      pivot: { offset: { x: draft.x, y: draft.y }, rotation_rad: pivot.rotation_rad },
    });
    setAnchors((current) => withoutKey(current, row.layer));
  }

  return (
    <section className="properties landmarkProposals" aria-label={text.title}>
      <div className="landmarkProposalsTitle">
        <h4>
          {text.title} · {counts.proposed}
        </h4>
        <button type="button" onClick={() => setOpen(!open)}>
          {open ? text.close : text.open}
        </button>
      </div>
      {!open ? (
        <>
          <p className="landmarkProposalsNote">{text.hint}</p>
          <p className="landmarkProposalsNote" role="status">
            {text.readOnly}
          </p>
        </>
      ) : (
          <>
            <div className="landmarkProposalsHead">
              <label className="landmarkProposalsToggle">
                <input
                  type="checkbox"
                  checked={geometry}
                  onChange={(event) => setGeometry(event.target.checked)}
                />
                <span>{text.geometry}</span>
              </label>
              <label>
                {text.radius}
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={radius}
                  disabled={!geometry}
                  onChange={(event) => setRadius(event.target.value)}
                />
              </label>
            </div>
            <p className="landmarkProposalsNote">{text.radiusHint}</p>
            {report && (
              <p className="landmarkProposalsCounts" role="status">
                {fill(text.counts, counts)}
              </p>
            )}
            {report?.truncated && (
              <p className="landmarkProposalsNote">{text.truncated}</p>
            )}
            {error && (
              <p className="landmarkProposalsError" role="alert">
                {error}
              </p>
            )}
            {report && proposals.length === 0 && (
              <p className="landmarkProposalsNote">{text.empty}</p>
            )}
            <ul className="landmarkProposalsList">
              {proposals.map((row) => {
                const roles = slotRoles(props.doc, row.layer);
                const pinned = pinnedLandmark(roles);
                // A persisted pin is accepted evidence only when the engine
                // reads it back; a lock refuses the pin, so the panel keeps
                // the suggestion and names the refusal below instead.
                const accepted = row.hint_source ? pinned ?? row.landmark : null;
                const attachment = defaultAttachment(props.doc, row.slot);
                const missing = missingByLayer.get(row.layer);
                const blocked = row.layer_locked;
                const chosen =
                  choices[row.layer] ?? accepted ?? row.landmark ?? "";
                // A bone lock protects the joint the row would accept, so the
                // accept button is refused for it before the engine sees it.
                const chosenBoneLocked =
                  chosen !== "" && (props.doc.locked_bones ?? []).includes(chosen);
                const anchor = anchors[row.layer] ?? attachment?.pivot.offset ?? { x: 0, y: 0 };
                const image = attachment?.kind.kind === "image";
                return (
                  <li key={row.layer}>
                    <div className="landmarkProposalsRow">
                      <span className="landmarkProposalsLayer">
                        {row.name || row.layer} · {row.layer}
                      </span>
                      <span className="landmarkProposalsMeta">
                        {accepted
                          ? `${text.pinned}: ${nodeLabel(props.doc, accepted)}`
                          : row.landmark
                            ? `${text.suggested}: ${nodeLabel(props.doc, row.landmark)} · ${basisLabel(row.basis, text)} ${Math.round(row.confidence * 100)}%`
                            : row.candidates.length
                              ? `${text.ambiguous}: ${row.candidates.map((id) => nodeLabel(props.doc, id)).join(" · ")}`
                              : `${text.missing}: ${missingLabel(missing?.reason ?? "no-landmark", text)}`}
                      </span>
                      <span className="landmarkProposalsMeta">
                        {text.role}:{" "}
                        {row.role
                          ? `${row.role.role}${row.role.side ? ` (${row.role.side})` : ""} · ${row.role.basis}`
                          : text.noRole}
                      </span>
                      {row.layer_locked && (
                        <span className="landmarkProposalsLock" role="status">
                          {text.lockedLayer}
                        </span>
                      )}
                      {!row.layer_locked && (row.landmark_locked || chosenBoneLocked) && (
                        <span className="landmarkProposalsLock" role="status">
                          {text.lockedLandmark}
                        </span>
                      )}
                      <div className="landmarkProposalsControls">
                        <label className="landmarkProposalsChoice">
                          {text.landmark}
                          <select
                            aria-label={`${text.landmark} ${row.slot}`}
                            value={chosen}
                            disabled={blocked}
                            onChange={(event) =>
                              setChoices((current) => ({
                                ...current,
                                [row.layer]: event.target.value,
                              }))
                            }
                          >
                            <option value="">{text.landmarkNone}</option>
                            {props.doc.skeleton.nodes.map((node) => (
                              <option
                                key={node.id}
                                value={node.id}
                                disabled={(props.doc.locked_bones ?? []).includes(node.id)}
                              >
                                {node.name} · {node.id}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          disabled={blocked || !chosen || chosenBoneLocked}
                          onClick={() => acceptPin(row, chosen, roles)}
                        >
                          {text.applyLandmark}
                        </button>
                        {pinned && (
                          <button
                            type="button"
                            onClick={() => acceptPin(row, "", roles)}
                          >
                            {text.clearLandmark}
                          </button>
                        )}
                      </div>
                      {!blocked && (
                        <div className="landmarkProposalsControls">
                          <label>
                            {`${text.anchor} X`}
                            <input
                              type="number"
                              step="any"
                              aria-label={`${text.anchorX} ${row.slot}`}
                              value={anchor.x}
                              disabled={!image}
                              onChange={(event) => {
                                const value = Number(event.target.value);
                                if (!Number.isFinite(value)) return;
                                setAnchors((current) => ({
                                  ...current,
                                  [row.layer]: { x: value, y: anchor.y },
                                }));
                              }}
                            />
                          </label>
                          <label>
                            {`${text.anchor} Y`}
                            <input
                              type="number"
                              step="any"
                              aria-label={`${text.anchorY} ${row.slot}`}
                              value={anchor.y}
                              disabled={!image}
                              onChange={(event) => {
                                const value = Number(event.target.value);
                                if (!Number.isFinite(value)) return;
                                setAnchors((current) => ({
                                  ...current,
                                  [row.layer]: { x: anchor.x, y: value },
                                }));
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            disabled={!image || !attachment}
                            onClick={() =>
                              image && attachment && acceptAnchor(row, attachment, attachment.pivot)
                            }
                          >
                            {text.applyAnchor}
                          </button>
                        </div>
                      )}
                      {!blocked && attachment && !image && (
                        <p className="landmarkProposalsNote">{text.anchorImageOnly}</p>
                      )}
                      {!blocked && !attachment && (
                        <p className="landmarkProposalsNote">{text.anchorNoAttachment}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {report && report.rejected_hints.length > 0 && (
              <div className="landmarkProposalsBlock">
                <h4>{text.refused}</h4>
                <ul className="landmarkProposalsList">
                  {report.rejected_hints.map((entry) => (
                    <li key={`${entry.layer}:${entry.landmark}:${entry.reason}`}>
                      {fill(text.refusedRow, { layer: entry.layer, landmark: entry.landmark })} ·{" "}
                      {refusalLabel(entry.reason, text)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="landmarkProposalsNote">{text.overrideHint}</p>
            <p className="landmarkProposalsNote">{text.anchorHint}</p>
          </>
      )}
    </section>
  );
}
