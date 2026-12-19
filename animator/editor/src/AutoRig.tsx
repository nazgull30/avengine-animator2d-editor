// Opt-in auto-rig from the landmarks the document already confirms or infers.
//
// The panel is the human side of the read-only `rig_from_landmarks` planner. It
// reads the same name-and-role evidence as the landmark suggestions, turns the
// settled joints into document-space anchors, and asks the planner for the exact
// parent-first chains an apply would create or rewrite. Nothing here writes on
// its own: a preview is read-only, and an apply is one revision-checked batch
// that the store commits atomically with one undo step.
//
// Locks and manual corrections are never overridden. The panel sends no `locked`
// list of its own, so the document's `locked_bones` stay authoritative, and the
// planner reports every preserved node in `omissions`. A preview is tied to the
// revision and the landmark draft it was computed from; either changing makes
// it stale and the apply button refuses until the person previews again.

import { useEffect, useMemo, useRef, useState } from "react";
import { browserLanguage, subscribeLanguage } from "./renderer/choice";
import { jointAlias } from "./jointMap";
import type {
  AnimDocument,
  ConstraintKind,
  LandmarkProposal,
  LandmarkProposals,
  LandmarkProposalsRequest,
  RigFromLandmarksRequest,
  RigFromLandmarksResult,
  RigPlan,
  RigPlannedNode,
  RigOmissionKind,
  RigOmissionReason,
  Vec2,
} from "./session/types";

export type AutoRigLanguage = "en" | "ru";

const COPY = {
  title: { en: "Auto-rig from landmarks", ru: "Авториг по ориентирам" },
  open: { en: "Preview auto-rig", ru: "Открыть авториг" },
  close: { en: "Close auto-rig", ru: "Закрыть авториг" },
  hint: {
    en: "Read-only. Landmarks come from the confirmed and inferred layer joints; nothing is written until you apply a preview.",
    ru: "Только чтение. Ориентиры берутся из подтверждённых и выведенных узлов слоёв; ничего не записывается, пока вы не примените предпросмотр.",
  },
  refresh: { en: "Load landmarks", ru: "Загрузить ориентиры" },
  refreshHint: {
    en: "Re-reads the settled layer landmarks and their rest positions. Edits below are replaced.",
    ru: "Повторно читает выбранные ориентиры слоёв и их позиции покоя. Правки ниже будут заменены.",
  },
  confirmed: { en: "confirmed", ru: "подтверждён" },
  inferred: { en: "inferred", ru: "выведен" },
  layer: { en: "Layer", ru: "Слой" },
  anchor: { en: "Landmark", ru: "Ориентир" },
  position: { en: "Position", ru: "Позиция" },
  empty: {
    en: "No layer reports a landmark yet. Accept a suggestion above first.",
    ru: "Пока ни один слой не сообщает ориентир. Сначала примите предложение выше.",
  },
  geometry: { en: "Use joint distance", ru: "Учитывать расстояние до узла" },
  radius: { en: "Radius", ru: "Радиус" },
  counts: {
    en: "{landmarks} {landmarksWord} · {create} create · {update} update · {preserve} preserve · {omitted} omitted",
    ru: "Ориентиров: {landmarks} · создать: {create} · обновить: {update} · сохранить: {preserve} · пропущено: {omitted}",
  },
  preview: { en: "Preview chains", ru: "Предпросмотр цепочек" },
  previewing: { en: "Preview revision {revision}", ru: "Предпросмотр ревизии {revision}" },
  noPreview: {
    en: "Preview shows the exact chains an apply would write, without changing the document.",
    ru: "Предпросмотр показывает точные цепочки, которые запишет применение, не меняя документ.",
  },
  stale: {
    en: "The document or the landmark draft changed since this preview. Preview again before applying.",
    ru: "Документ или черновик ориентиров изменились после предпросмотра. Перед применением сделайте предпросмотр снова.",
  },
  chains: { en: "Chains", ru: "Цепочки" },
  chain: { en: "Chain {root}", ru: "Цепочка {root}" },
  selectChain: { en: "Apply chain {root}", ru: "Применить цепочку {root}" },
  selectAll: { en: "Select all chains", ru: "Выбрать все цепочки" },
  noChains: {
    en: "The preview planned no chain. Check that landmarks have usable positions.",
    ru: "Предпросмотр не построил ни одной цепочки. Проверьте, что у ориентиров есть пригодные позиции.",
  },
  actions: { en: "Changes", ru: "Изменения" },
  create: { en: "create", ru: "создать" },
  update: { en: "update", ru: "обновить" },
  preserve: { en: "preserve", ru: "сохранить" },
  pivot: { en: "pivot", ru: "пивот" },
  length: { en: "length", ru: "длина" },
  inferredParent: { en: "inferred parent", ru: "выведенный родитель" },
  root: { en: "root", ru: "корень" },
  constraints: { en: "Constraints", ru: "Ограничения" },
  slots: { en: "Slot bindings", ru: "Привязки слотов" },
  omissions: { en: "Omissions", ru: "Пропуски" },
  omissionLocked: {
    en: "kept: a lock protects this joint",
    ru: "сохранено: замок защищает этот узел",
  },
  omissionUnselected: { en: "outside the selected chains", ru: "вне выбранных цепочек" },
  omissionMissingLandmark: { en: "names a missing landmark", ru: "указывает на отсутствующий ориентир" },
  omissionUnknownNode: { en: "unknown joint", ru: "неизвестный узел" },
  omissionUnknownSlot: { en: "unknown slot", ru: "неизвестный слот" },
  omissionNode: { en: "joint", ru: "узел" },
  omissionSlot: { en: "slot", ru: "слот" },
  omissionConstraint: { en: "constraint", ru: "ограничение" },
  ik: { en: "Add two-bone IK for complete chains", ru: "Добавить IK на две кости для полных цепочек" },
  ikTarget: { en: "IK target", ru: "Цель IK" },
  ikNone: { en: "None", ru: "Нет" },
  ikHint: {
    en: "Optional. A complete arm or leg chain gets one two-bone IK aimed at the chosen joint; incomplete chains stay unconstrained.",
    ru: "Необязательно. Полная цепочка руки или ноги получает IK на две кости с выбранной целью; неполные цепочки остаются без ограничений.",
  },
  ikOmitted: { en: "IK omitted", ru: "IK пропущен" },
  ikRootNotLimb: {
    en: "torso or pelvis cannot root a limb solve",
    ru: "торс или таз не могут быть корнем конечности",
  },
  ikIncompleteLimb: {
    en: "incomplete limb: expected upper arm, forearm, hand or thigh, shin, foot",
    ru: "неполная конечность: нужны плечо, предплечье, кисть или бедро, голень, стопа",
  },
  ikUnselected: { en: "outside the selected chains", ru: "вне выбранных цепочек" },
  ikLocked: {
    en: "kept: a lock protects this joint",
    ru: "сохранено: замок защищает этот узел",
  },
  ikTargetInChain: {
    en: "the IK target is inside this chain",
    ru: "цель IK находится внутри этой цепочки",
  },
  ikZeroLength: {
    en: "the effector bone has no length",
    ru: "у кости-эффектора нет длины",
  },
  apply: { en: "Apply selected chains", ru: "Применить выбранные цепочки" },
  applyHint: {
    en: "One atomic revision and one undo step. Locked joints and their manual corrections stay as authored.",
    ru: "Одна атомарная ревизия и один шаг отмены. Заблокированные узлы и их ручные правки остаются как заданы.",
  },
  applied: {
    en: "Applied at revision {revision}. One undo removes the whole rig.",
    ru: "Применено в ревизии {revision}. Одна отмена убирает весь риг.",
  },
  noSelection: {
    en: "Select at least one chain before previewing or applying.",
    ru: "Выберите хотя бы одну цепочку перед предпросмотром или применением.",
  },
  missing: {
    en: "{count} layers stay unassigned and are not part of this run.",
    ru: "{count} слоёв остаются без ориентира и не входят в этот запуск.",
  },
  truncated: {
    en: "Only the first landmark rows are shown.",
    ru: "Показаны только первые строки ориентиров.",
  },
  error: { en: "Auto-rig refused", ru: "Авториг отклонён" },
} as const;

type Copy = { readonly [K in keyof typeof COPY]: string };

function copyOf(language: AutoRigLanguage): Copy {
  return Object.fromEntries(
    Object.entries(COPY).map(([key, value]) => [key, value[language]]),
  ) as Copy;
}

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** One landmark row the panel drafts before previewing. */
type LandmarkRow = {
  anchor: string;
  layer: string;
  slot: string;
  name: string;
  /** True when a manual pin settled the landmark. */
  confirmed: boolean;
  x: string;
  y: string;
};

function rowFrom(
  proposal: LandmarkProposal,
  world: (id: string) => Vec2 | null,
): LandmarkRow | null {
  if (!proposal.landmark) return null;
  const point = world(proposal.landmark) ?? { x: 0, y: 0 };
  return {
    anchor: proposal.landmark,
    layer: proposal.layer,
    slot: proposal.slot,
    name: proposal.name || proposal.layer,
    confirmed: proposal.hint_source !== null,
    x: String(Number(point.x.toFixed(4))),
    y: String(Number(point.y.toFixed(4))),
  };
}

/** One planned chain, grouped under its topmost planned ancestor. */
type Chain = { root: string; nodes: RigPlannedNode[] };

function chainsOf(plan: RigPlan): Chain[] {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const rootOf = (node: RigPlannedNode) => {
    let current = node;
    const seen = new Set<string>([node.id]);
    while (current.parent && byId.has(current.parent) && !seen.has(current.parent)) {
      seen.add(current.parent);
      current = byId.get(current.parent)!;
    }
    return current.id;
  };
  const groups = new Map<string, RigPlannedNode[]>();
  for (const node of plan.nodes) {
    const root = rootOf(node);
    groups.set(root, [...(groups.get(root) ?? []), node]);
  }
  return [...groups].map(([root, nodes]) => ({ root, nodes }));
}

function finite(value: number) {
  return Number.isFinite(value);
}

export type AutoRigPanelProps = {
  readonly doc: AnimDocument;
  /** Current document revision; a change invalidates a pending preview. */
  readonly revision: number;
  /** Rest-space document origin of one joint, in rig units. */
  world(id: string): Vec2 | null;
  /** Read-only landmark proposals for the current document. */
  propose(request: LandmarkProposalsRequest): LandmarkProposals;
  /** Read-only auto-rig plan; never mutates the store. */
  preview(request: RigFromLandmarksRequest): RigFromLandmarksResult;
  /** Apply one plan as one revision-checked batch. */
  apply(request: RigFromLandmarksRequest): RigFromLandmarksResult;
};

export function AutoRigPanel(props: AutoRigPanelProps) {
  const [language, setLanguage] = useState<AutoRigLanguage>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  const text = useMemo(() => copyOf(language), [language]);

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState(false);
  const [radius, setRadius] = useState("0.5");
  const [rows, setRows] = useState<LandmarkRow[]>([]);
  const [missing, setMissing] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [ik, setIk] = useState(false);
  const [ikOmitted, setIkOmitted] = useState<IkOmission[]>([]);
  const [target, setTarget] = useState("");
  const [checked, setChecked] = useState<Set<string> | null>(null);
  const [plan, setPlan] = useState<
    { revision: number; signature: string; plan: RigPlan } | null
  >(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [error, setError] = useState("");

  const propose = useRef(props.propose);
  propose.current = props.propose;
  const preview = useRef(props.preview);
  preview.current = props.preview;
  const apply = useRef(props.apply);
  apply.current = props.apply;
  const world = useRef(props.world);
  world.current = props.world;

  const distance = Number(radius);
  const radiusReady = Number.isFinite(distance) && distance > 0;

  const joints = useMemo(
    () => props.doc.skeleton.nodes.map((node) => node.id),
    [props.doc],
  );
  const targetReady = joints.includes(target);

  const load = () => {
    try {
      const report = propose.current(
        geometry && radiusReady ? { max_distance: distance } : {},
      );
      const next: LandmarkRow[] = [];
      const seen = new Set<string>();
      for (const proposal of report.proposals) {
        if (proposal.landmark && seen.has(proposal.landmark)) continue;
        const row = rowFrom(proposal, world.current);
        if (!row) continue;
        seen.add(row.anchor);
        next.push(row);
      }
      setRows(next);
      setMissing(report.total_missing);
      setTruncated(report.truncated);
      setChecked(null);
      setPlan(null);
      setApplied(null);
      setIkOmitted([]);
      setError("");
      setLoaded(true);
    } catch (caught) {
      setRows([]);
      setLoaded(true);
      setPlan(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  useEffect(() => {
    if (!open || loaded) return;
    load();
    // Loading reads the revision through `propose`; rerunning on every render
    // would discard a draft the person is editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loaded]);

  const parsed = rows.map((row) => ({
    row,
    x: Number(row.x),
    y: Number(row.y),
  }));
  const anchorsReady =
    rows.length > 0 && parsed.every(({ x, y }) => finite(x) && finite(y));

  // One request built from the draft, reused for the signature and the calls.
  // The optional IK constraints come from a finished plan, because the chains
  // they need only exist after a read-only pass.
  const request = (
    selection: string[] | undefined,
    chains: RigPlan | null,
  ): RigFromLandmarksRequest => ({
    anchors: parsed.map(({ row, x, y }) => ({ id: row.anchor, x, y })),
    slots: rows.map((row) => ({ slot: row.slot, bone: row.anchor })),
    ...(ik && targetReady && chains
      ? { constraints: ikConstraints(chains, target).constraints }
      : {}),
    ...(selection === undefined ? {} : { selection }),
  });

  const selectedChains = () => {
    if (checked === null) return undefined;
    return [...checked];
  };
  const previewRequest = request(selectedChains(), plan?.plan ?? null);
  // The draft signature deliberately leaves the planned constraints out: they
  // are derived from the previous preview, so folding them in would make every
  // IK preview stale the moment it produced its own chains.
  const signature = JSON.stringify({
    anchors: previewRequest.anchors,
    slots: previewRequest.slots,
    selection: previewRequest.selection ?? null,
    ik,
    target: ik ? target : "",
  });

  const chains = plan ? chainsOf(plan.plan) : [];
  const isChecked = (root: string) => checked === null || checked.has(root);
  const anyChecked = chains.length === 0 || checked === null || checked.size > 0;
  const stale = plan !== null && (plan.revision !== props.revision || plan.signature !== signature);

  const counts = plan
    ? {
        landmarks: rows.length,
        landmarksWord: rows.length === 1 ? "landmark" : "landmarks",
        create: plan.plan.nodes.filter((node) => node.action === "create").length,
        update: plan.plan.nodes.filter((node) => node.action === "update").length,
        preserve: plan.plan.nodes.filter((node) => node.action === "preserve").length,
        omitted: plan.plan.omissions.length,
      }
    : { landmarks: rows.length, landmarksWord: "landmarks", create: 0, update: 0, preserve: 0, omitted: 0 };

  function runPreview() {
    if (!anchorsReady) {
      setError(text.empty);
      return;
    }
    if (!anyChecked) {
      setError(text.noSelection);
      return;
    }
    try {
      const selection = selectedChains();
      const base = request(selection, null);
      let result = preview.current(base);
      // With IK on, a first pass finds the chains, then the second pass adds one
      // two-bone chain per complete limb branch; both passes are read-only.
      if (ik && targetReady) {
        const ikPlan = ikConstraints(result.plan, target);
        setIkOmitted(ikPlan.omitted);
        if (ikPlan.constraints.length > 0) {
          result = preview.current({ ...base, constraints: ikPlan.constraints });
        }
      } else {
        setIkOmitted([]);
      }
      setPlan({ revision: result.revision, signature, plan: result.plan });
      setApplied(null);
      setError("");
      setChecked((current) => {
        if (current === null) return null;
        const roots = new Set(chainsOf(result.plan).map((chain) => chain.root));
        return new Set([...current].filter((root) => roots.has(root)));
      });
    } catch (caught) {
      setPlan(null);
      setIkOmitted([]);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  function runApply() {
    if (!plan || stale) return;
    if (!anyChecked) {
      setError(text.noSelection);
      return;
    }
    try {
      const result = apply.current({
        ...request(selectedChains(), plan.plan),
        base_revision: plan.revision,
      });
      setPlan({ revision: result.revision, signature, plan: result.plan });
      setApplied(result.revision);
      setError("");
    } catch (caught) {
      setPlan(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  function toggleChain(root: string, next: boolean) {
    if (!plan) return;
    const roots = chainsOf(plan.plan).map((chain) => chain.root);
    const current = checked === null ? new Set(roots) : new Set(checked);
    if (next) current.add(root);
    else current.delete(root);
    setChecked(current);
    setApplied(null);
  }

  return (
    <section className="properties autoRig" aria-label={text.title}>
      <div className="autoRigTitle">
        <h4>
          {text.title} · {rows.length}
        </h4>
        <button type="button" onClick={() => setOpen(!open)}>
          {open ? text.close : text.open}
        </button>
      </div>
      {!open ? (
        <>
          <p className="autoRigNote">{text.hint}</p>
        </>
      ) : (
        <>
          <div className="autoRigHead">
            <button type="button" onClick={load} title={text.refreshHint}>
              {text.refresh}
            </button>
            <label className="autoRigToggle">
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
          <p className="autoRigNote">{text.hint}</p>
          {truncated && <p className="autoRigNote">{text.truncated}</p>}
          {missing > 0 && (
            <p className="autoRigNote">
              {fill(text.missing, { count: missing })}
            </p>
          )}
          {error && (
            <p className="autoRigError" role="alert">
              {text.error} · {error}
            </p>
          )}
          {loaded && rows.length === 0 && (
            <p className="autoRigNote">{text.empty}</p>
          )}
          {rows.length > 0 && (
            <ul className="autoRigLandmarks">
              {rows.map((row) => (
                <li key={row.anchor}>
                  <div className="autoRigLandmarkHead">
                    <span className="autoRigAnchor">{row.anchor}</span>
                    <span className="autoRigBasis">
                      {row.confirmed ? text.confirmed : text.inferred}
                    </span>
                  </div>
                  <p className="autoRigNote">
                    {text.layer} {row.name} · {row.layer}
                  </p>
                  <div className="autoRigPosition">
                    <label>
                      X
                      <input
                        type="number"
                        step="any"
                        aria-label={`X ${row.anchor}`}
                        value={row.x}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry) =>
                              entry.anchor === row.anchor
                                ? { ...entry, x: event.target.value }
                                : entry,
                            ),
                          )
                        }
                      />
                    </label>
                    <label>
                      Y
                      <input
                        type="number"
                        step="any"
                        aria-label={`Y ${row.anchor}`}
                        value={row.y}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry) =>
                              entry.anchor === row.anchor
                                ? { ...entry, y: event.target.value }
                                : entry,
                            ),
                          )
                        }
                      />
                    </label>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="autoRigHead">
            <label className="autoRigToggle">
              <input
                type="checkbox"
                checked={ik}
                onChange={(event) => setIk(event.target.checked)}
              />
              <span>{text.ik}</span>
            </label>
            <label>
              {text.ikTarget}
              <select
                value={target}
                disabled={!ik}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="">{text.ikNone}</option>
                {joints.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="autoRigNote">{text.ikHint}</p>
          {plan && ikOmitted.length > 0 && (
            <>
              <h5>{text.ikOmitted}</h5>
              <ul className="autoRigOmissions autoRigIkOmissions">
                {ikOmitted.map((omission) => (
                  <li
                    key={`${omission.chain}:${omission.reason}`}
                    data-reason={omission.reason}
                  >
                    {omission.chain} · {
                      ikOmissionReasonText(text, omission.reason)
                    }
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="autoRigActions">
            <button
              type="button"
              onClick={runPreview}
              disabled={!anchorsReady}
            >
              {text.preview}
            </button>
            <button
              type="button"
              onClick={runApply}
              disabled={!plan || stale || !anyChecked || applied === plan.revision}
            >
              {text.apply}
            </button>
          </div>
          <p className="autoRigNote">{text.applyHint}</p>

          {applied !== null && !stale && !error && (
            <p className="autoRigApplied" role="status">
              {fill(text.applied, { revision: applied })}
            </p>
          )}
          {plan && (
            <p className="autoRigCounts" role="status">
              {fill(text.previewing, { revision: plan.revision })} ·{" "}
              {fill(text.counts, counts)}
            </p>
          )}
          {plan && stale && (
            <p className="autoRigStale" role="alert">
              {text.stale}
            </p>
          )}
          {!plan && <p className="autoRigNote">{text.noPreview}</p>}

          {plan && chains.length > 0 && (
            <>
              <h5>
                {text.chains} ·{" "}
                <button
                  type="button"
                  onClick={() => {
                    setChecked(null);
                    setApplied(null);
                  }}
                >
                  {text.selectAll}
                </button>
              </h5>
              <ul className="autoRigChains">
                {chains.map((chain) => (
                  <li key={chain.root}>
                    <label className="autoRigToggle">
                      <input
                        type="checkbox"
                        aria-label={fill(text.selectChain, { root: chain.root })}
                        checked={isChecked(chain.root)}
                        onChange={(event) =>
                          toggleChain(chain.root, event.target.checked)
                        }
                      />
                      <span>{fill(text.chain, { root: chain.root })}</span>
                    </label>
                    <ul className="autoRigNodes">
                      {chain.nodes.map((node) => (
                        <li key={node.id} data-action={node.action}>
                          <span className="autoRigAction">{text[node.action]}</span>
                          {" "}
                          <span className="autoRigNode">{node.id}</span>
                          {" · "}
                          {node.parent ?? text.root}
                          {" · "}
                          {text.pivot} ({Number(node.pivot.x.toFixed(3))},{" "}
                          {Number(node.pivot.y.toFixed(3))})
                          {node.length !== null && (
                            <>
                              {" · "}
                              {text.length} {Number(node.length.toFixed(3))}
                            </>
                          )}
                          {node.inferred_parent && (
                            <span className="autoRigBasis">
                              {" "}
                              · {text.inferredParent}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan && plan.plan.slot_bindings.length > 0 && (
            <>
              <h5>{text.slots}</h5>
              <ul className="autoRigOmissions">
                {plan.plan.slot_bindings.map((binding) => (
                  <li key={binding.slot}>
                    {binding.slot} → {binding.bone}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan && plan.plan.constraints.length > 0 && (
            <>
              <h5>{text.constraints}</h5>
              <ul className="autoRigOmissions">
                {plan.plan.constraints.map((entry) => (
                  <li key={entry.id}>
                    {entry.action} · {entry.id} · {entry.kind.kind}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan && plan.plan.omissions.length > 0 && (
            <>
              <h5>{text.omissions}</h5>
              <ul className="autoRigOmissions">
                {plan.plan.omissions.map((omission) => (
                  <li key={`${omission.kind}:${omission.id}`} data-reason={omission.reason}>
                    {omissionKindText(text, omission.kind)} · {omission.id} ·{" "}
                    {omissionReasonText(text, omission.reason)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

function cap(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function omissionKindText(text: Copy, kind: RigOmissionKind) {
  return text[`omission${cap(kind)}` as "omissionNode"];
}

function omissionReasonText(text: Copy, reason: RigOmissionReason) {
  switch (reason) {
    case "locked":
      return text.omissionLocked;
    case "unselected":
      return text.omissionUnselected;
    case "missing_landmark":
      return text.omissionMissingLandmark;
    case "unknown_node":
      return text.omissionUnknownNode;
    case "unknown_slot":
      return text.omissionUnknownSlot;
  }
}

function ikOmissionReasonText(text: Copy, reason: IkOmissionReason) {
  switch (reason) {
    case "root-not-limb":
      return text.ikRootNotLimb;
    case "incomplete-limb":
      return text.ikIncompleteLimb;
    case "unselected":
      return text.ikUnselected;
    case "locked":
      return text.ikLocked;
    case "target-in-chain":
      return text.ikTargetInChain;
    case "zero-length":
      return text.ikZeroLength;
  }
}

/** One two-bone IK constraint the panel would add. */
type IkConstraint = {
  id: string;
  name: string;
  kind: ConstraintKind;
};

/** Why one candidate branch got no IK. */
type IkOmissionReason =
  | "root-not-limb"
  | "incomplete-limb"
  | "unselected"
  | "locked"
  | "target-in-chain"
  | "zero-length";

type IkOmission = { chain: string; reason: IkOmissionReason };

/** Joint roles that may start a solved two-bone limb. */
const IK_LIMBS: Record<string, { mid: string; effector: string }> = {
  upperarm: { mid: "forearm", effector: "hand" },
  thigh: { mid: "shin", effector: "foot" },
};

/**
 * Optional two-bone IK for every complete, selected limb branch of the preview.
 *
 * A branch only becomes an IK chain when its three joints are a real limb:
 * `upper_arm → forearm → hand` or `thigh → shin → foot`. The torso and the
 * pelvis never start a solve, because rotating them would carry the head and
 * every other limb along with the constrained bones. The effector is the leaf
 * bone itself, whose own length places the solved end; the chosen target must
 * stay outside the chain; and a preserve action (a locked joint) keeps the
 * whole branch unconstrained. Every rejected branch is returned with one
 * stable reason so the panel can report it instead of inventing a joint.
 */
function ikConstraints(
  plan: RigPlan,
  target: string,
): { constraints: IkConstraint[]; omitted: IkOmission[] } {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const parents = new Set(
    plan.nodes
      .map((node) => node.parent)
      .filter((parent): parent is string => parent !== null),
  );
  const constraints: IkConstraint[] = [];
  const omitted: IkOmission[] = [];
  const reject = (chain: string, reason: IkOmissionReason) =>
    omitted.push({ chain, reason });
  for (const tip of plan.nodes) {
    if (parents.has(tip.id) || !tip.parent) continue;
    const mid = byId.get(tip.parent);
    if (!mid) continue;
    const root = mid.parent ? byId.get(mid.parent) : undefined;
    const chain = [root?.id, mid.id, tip.id]
      .filter((id): id is string => id !== undefined)
      .join(" → ");
    if (!root) {
      // A branch that stops at the skeleton root cannot name three joints.
      reject(chain, "incomplete-limb");
      continue;
    }
    const limb = IK_LIMBS[jointAlias(root).role];
    if (!limb) {
      // Torso and pelvis roots would rotate the whole body with the limb.
      reject(chain, "root-not-limb");
      continue;
    }
    if (
      jointAlias(mid).role !== limb.mid ||
      jointAlias(tip).role !== limb.effector
    ) {
      reject(chain, "incomplete-limb");
      continue;
    }
    if (tip.length === null || !(tip.length > 0)) {
      reject(chain, "zero-length");
      continue;
    }
    if ([root, mid, tip].some((node) => node.action === "preserve")) {
      reject(chain, "locked");
      continue;
    }
    if (![root, mid, tip].every((node) => node.selected)) {
      reject(chain, "unselected");
      continue;
    }
    if (target === root.id || target === mid.id || target === tip.id) {
      reject(chain, "target-in-chain");
      continue;
    }
    constraints.push({
      id: `ik_${tip.id}`,
      name: `IK ${tip.id}`,
      kind: {
        kind: "two_bone_ik",
        root: root.id,
        mid: mid.id,
        tip: tip.id,
        target,
        pole: null,
      },
    });
  }
  return { constraints, omitted };
}
