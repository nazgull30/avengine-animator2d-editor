// Automatic joint mapping for Transfer clip.
//
// Pure, read-only suggestion logic: it never retargets and never mutates a
// document, so `retarget_clip` stays the only executor and every mapping stays
// explicit and editable. The editor seeds the Joint selects from `map`; the
// user can still override or clear any row, and an override always wins over a
// suggestion.
//
// Matching runs in three tiers, and a target that is already taken by an
// earlier tier is never reassigned:
//   1. exact joint id (unique, so a shared id is the strongest signal),
//   2. normalised joint name (`Left Wing` == `left_wing` == `LeftWing`),
//   3. limb role plus side (`upper_arm.L` -> `left_arm`, `left_upper_leg` ->
//      `left_leg` in the rosters where `left_leg` is the thigh).
//
// Two safety rules are hard invariants, not heuristics:
//   * a left joint never maps to a right joint (and a sided joint is never
//     mapped onto an unsided one), so opposite limbs cannot be crossed;
//   * one target joint receives at most one source joint.
// A source with more than one equally good candidate stays unmatched for a
// manual choice, and a target claimed by several equally good sources keeps
// only the source whose role rank matches the target's own rank.
import type { Node } from "./session/types";

export type Joint = Pick<Node, "id" | "name">;
export type Side = "left" | "right" | null;
export type JointMap = Record<string, string>;
export type MatchBasis = "override" | "id" | "name" | "role";

export type JointAlias = { role: string; side: Side; rank: number };

export type JointMatch = {
  source: string;
  target: string | null;
  basis: MatchBasis | null;
  candidates: readonly string[];
};

export type JointSuggestion = {
  /** Source id -> target id. Contains resolved suggestions and overrides only. */
  map: JointMap;
  matches: JointMatch[];
  unmatched: string[];
  ambiguous: { source: string; candidates: string[] }[];
  conflicts: { target: string; sources: string[] }[];
  rejected: { source: string; target: string; reason: string }[];
};

export type SuggestOptions = {
  /** Manual choices that must survive suggestion; they are never replaced. */
  overrides?: Readonly<JointMap>;
  /** Restrict suggestions to these source ids (subset transfer, mirror). */
  only?: readonly string[];
};

// Bigram keys are checked before single tokens, so `upper_leg` resolves to the
// thigh before the generic `leg`. The rank orders generically named torso
// joints: `pelvis` is the body root, `chest` sits above it.
const ROLE: Record<string, { role: string; rank: number }> = {
  upperleg: { role: "thigh", rank: 0 },
  lowerleg: { role: "shin", rank: 0 },
  upperarm: { role: "upperarm", rank: 0 },
  lowerarm: { role: "forearm", rank: 0 },
  shoulderpad: { role: "shoulderpad", rank: 0 },
  root: { role: "root", rank: 0 },
  pelvis: { role: "torso", rank: 0 },
  hip: { role: "torso", rank: 0 },
  hips: { role: "torso", rank: 0 },
  body: { role: "torso", rank: 0 },
  torso: { role: "torso", rank: 0 },
  spine: { role: "torso", rank: 1 },
  chest: { role: "torso", rank: 2 },
  head: { role: "head", rank: 0 },
  neck: { role: "head", rank: 1 },
  thigh: { role: "thigh", rank: 0 },
  leg: { role: "thigh", rank: 1 },
  shin: { role: "shin", rank: 0 },
  calf: { role: "shin", rank: 1 },
  foot: { role: "foot", rank: 0 },
  forearm: { role: "forearm", rank: 0 },
  arm: { role: "upperarm", rank: 1 },
  hand: { role: "hand", rank: 0 },
  wing: { role: "wing", rank: 0 },
  tail: { role: "tail", rank: 0 },
  cloak: { role: "cloak", rank: 0 },
  rag: { role: "rag", rank: 0 },
  dagger: { role: "dagger", rank: 0 },
  bow: { role: "bow", rank: 0 },
  trident: { role: "trident", rank: 0 },
  shadow: { role: "shadow", rank: 0 },
  pad: { role: "shoulderpad", rank: 1 },
};

const SIDES: Record<string, Side> = {
  left: "left",
  right: "right",
  l: "left",
  r: "right",
};

const UNKNOWN: JointAlias = { role: "unknown", side: null, rank: 0 };

/** Split `Left Wing`, `left_wing` and `LeftWing` into the same tokens. */
export function jointTokens(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Case, space, underscore and dot insensitive name key. */
export function normalizeJointName(value: string): string {
  return jointTokens(value).join("");
}

export function oppositeSide(side: Side): Side {
  if (side === "left") return "right";
  if (side === "right") return "left";
  return null;
}

/**
 * Role, side and rank of one joint, from its id first and its name second.
 * Ids are the stable reference vocabulary; names are display text.
 */
export function jointAlias(joint: Joint): JointAlias {
  for (const value of [joint.id, joint.name]) {
    if (!value) continue;
    const tokens = jointTokens(value);
    const side = sideOf(tokens);
    for (let i = 0; i + 1 < tokens.length; i++) {
      const hit = ROLE[tokens[i] + tokens[i + 1]];
      if (hit) return { ...hit, side };
    }
    for (const token of tokens) {
      const hit = ROLE[token];
      if (hit) return { ...hit, side };
    }
  }
  return UNKNOWN;
}

function sideOf(tokens: readonly string[]): Side {
  const found = new Set(
    tokens.map((token) => SIDES[token]).filter((side): side is Side => !!side),
  );
  return found.size === 1 ? [...found][0] : null;
}

/** A numbered alternative is a distinct limb, never the same joint. */
function sameSide(a: JointAlias, b: JointAlias): boolean {
  return a.side === b.side;
}

/**
 * Suggest a source-to-target joint map. Resolved entries are unambiguous by
 * construction; everything else is reported so the editor can leave it manual.
 */
export function suggestJointMap(
  source: readonly Joint[],
  target: readonly Joint[],
  options: SuggestOptions = {},
): JointSuggestion {
  const overrides = options.overrides ?? {};
  const only = options.only ? new Set(options.only) : null;
  const pending = only ? source.filter((j) => only.has(j.id)) : [...source];
  const targets = [...target];
  const targetIds = new Set(targets.map((j) => j.id));
  const targetAlias = new Map(targets.map((j) => [j.id, jointAlias(j)]));
  const sourceAlias = new Map(pending.map((j) => [j.id, jointAlias(j)]));

  const map: JointMap = {};
  const owner = new Map<string, string>();
  const matches: JointMatch[] = [];
  const conflicts: { target: string; sources: string[] }[] = [];
  const rejected: { source: string; target: string; reason: string }[] = [];

  for (const joint of pending) {
    const value = overrides[joint.id];
    if (!value) continue;
    if (!targetIds.has(value)) {
      rejected.push({
        source: joint.id,
        target: value,
        reason: "target-unavailable",
      });
      continue;
    }
    const taken = owner.get(value);
    if (taken !== undefined) {
      conflicts.push({ target: value, sources: [taken, joint.id] });
      rejected.push({
        source: joint.id,
        target: value,
        reason: "target-claimed",
      });
      continue;
    }
    owner.set(value, joint.id);
    map[joint.id] = value;
    matches.push({
      source: joint.id,
      target: value,
      basis: "override",
      candidates: [],
    });
  }

  const open = () => pending.filter((joint) => map[joint.id] === undefined);
  const free = (id: string) => owner.get(id) === undefined;
  const compatible = (a: JointAlias, b: JointAlias) => sameSide(a, b);

  const tiers: { basis: MatchBasis; of: (s: Joint, t: Joint) => boolean }[] = [
    { basis: "id", of: (s, t) => s.id === t.id },
    {
      basis: "name",
      of: (s, t) =>
        normalizeJointName(s.name || s.id) ===
        normalizeJointName(t.name || t.id),
    },
    {
      basis: "role",
      of: (s, t) => {
        const role = sourceAlias.get(s.id)!.role;
        return role !== "unknown" && role === targetAlias.get(t.id)!.role;
      },
    },
  ];

  for (const tier of tiers) {
    let changed = true;
    while (changed) {
      changed = false;
      const proposers = new Map<string, string[]>();
      for (const joint of open()) {
        const alias = sourceAlias.get(joint.id)!;
        const candidates = targets.filter(
          (candidate) =>
            free(candidate.id) &&
            compatible(alias, targetAlias.get(candidate.id)!) &&
            tier.of(joint, candidate),
        );
        if (candidates.length !== 1) continue;
        const id = candidates[0].id;
        proposers.set(id, [...(proposers.get(id) ?? []), joint.id]);
      }
      for (const [id, sources] of proposers) {
        let winners = sources;
        if (sources.length > 1) {
          const rank = targetAlias.get(id)!.rank;
          const byRank = sources.filter(
            (sid) => sourceAlias.get(sid)!.rank === rank,
          );
          if (byRank.length !== 1) {
            conflicts.push({ target: id, sources: [...sources] });
            continue;
          }
          winners = byRank;
        }
        const [sid] = winners;
        owner.set(id, sid);
        map[sid] = id;
        matches.push({
          source: sid,
          target: id,
          basis: tier.basis,
          candidates: [id],
        });
        changed = true;
      }
    }
  }

  const unmatched = open().map((joint) => joint.id);
  const ambiguous = unmatched.flatMap((sid) => {
    const alias = sourceAlias.get(sid)!;
    if (alias.role === "unknown") return [];
    const candidates = targets
      .filter(
        (candidate) =>
          free(candidate.id) &&
          compatible(alias, targetAlias.get(candidate.id)!) &&
          alias.role === targetAlias.get(candidate.id)!.role,
      )
      .map((candidate) => candidate.id);
    return candidates.length > 1 ? [{ source: sid, candidates }] : [];
  });
  for (const sid of unmatched) {
    if (ambiguous.some((entry) => entry.source === sid)) continue;
    matches.push({ source: sid, target: null, basis: null, candidates: [] });
  }
  for (const entry of ambiguous) {
    matches.push({
      source: entry.source,
      target: null,
      basis: null,
      candidates: entry.candidates,
    });
  }
  matches.sort(
    (a, b) =>
      pending.findIndex((j) => j.id === a.source) -
      pending.findIndex((j) => j.id === b.source),
  );

  return { map, matches, unmatched, ambiguous, conflicts, rejected };
}
