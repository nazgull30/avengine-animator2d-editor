//! Deterministic role hints for skeleton nodes that carry no annotation role.
//!
//! The editor's automatic joint mapping (`animator/editor/src/jointMap.ts`)
//! already answers "which limb is this joint" from its id first and its display
//! name second. The rig summary answers the same question for a headless caller,
//! so it reuses that vocabulary and that two-pass order: adjacent tokens are
//! checked before single tokens (so `upper_leg` resolves to the thigh before the
//! generic `leg`), and the stable node id wins over the display name.
//!
//! This module only *suggests*. A hint never replaces an authored annotation
//! role, never writes to the document and never invents a role for a node whose
//! id and name say nothing: those stay unsupported instead of being guessed.
//! Two distinct roles of equal strength are reported as ambiguous rather than
//! resolved by table order, so a caller always sees what the resolver saw.
//!
//! Every published confidence is a fixed property of how the hint was found,
//! not a fit to any data:
//!
//! | Source | Pass | Confidence |
//! | --- | --- | --- |
//! | node id | two-token | `1.0` |
//! | node id | single token | `0.9` |
//! | node name | two-token | `0.8` |
//! | node name | single token | `0.7` |
//!
//! Tokenisation matches `jointTokens` in the editor so `Left Wing`,
//! `left_wing` and `LeftWing` resolve identically on both sides.

/// Where a hint came from: the stable id is stronger evidence than the name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HintBasis {
    /// The node id matched.
    Id,
    /// The display name matched after the id did not.
    Name,
}

impl HintBasis {
    /// Stable wire name, matching the editor's `MatchBasis` values.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Id => "id",
            Self::Name => "name",
        }
    }
}

/// One unambiguous role suggestion for a node.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoleHint {
    /// Role label such as `thigh` or `torso`, from the shared vocabulary.
    pub role: &'static str,
    /// `Some("left")` or `Some("right")` when every side token agrees.
    pub side: Option<&'static str>,
    /// Depth rank inside one generic role: `pelvis` is 0 under `torso`,
    /// `spine` 1 and `chest` 2.
    pub rank: u8,
    /// Whether the id or the name produced this hint.
    pub basis: HintBasis,
    /// Fixed confidence for this basis and pass, never zero.
    pub confidence: f64,
}

/// Result of reading one node's id and name.
#[derive(Clone, Debug, PartialEq)]
pub enum RoleResolution {
    /// One role at the strongest pass that found anything.
    Hint(RoleHint),
    /// Two or more distinct roles at the strongest pass; no role is chosen.
    Ambiguous {
        /// Distinct role labels, sorted and deduplicated.
        candidates: Vec<&'static str>,
        /// Whether the id or the name produced the candidates.
        basis: HintBasis,
    },
    /// Neither the id nor the name matched the vocabulary.
    Unsupported,
}

/// Alphabetical table of the editor's role vocabulary: token key, role, rank.
///
/// Keeping the order stable keeps the lookup deterministic; a key that appears
/// as both a two-token and a one-token form is deliberately absent here and
/// resolved by the two passes in [`resolve_role`].
const ROLE: [(&str, &str, u8); 32] = [
    ("arm", "upperarm", 1),
    ("body", "torso", 0),
    ("bow", "bow", 0),
    ("calf", "shin", 1),
    ("chest", "torso", 2),
    ("cloak", "cloak", 0),
    ("dagger", "dagger", 0),
    ("foot", "foot", 0),
    ("forearm", "forearm", 0),
    ("hand", "hand", 0),
    ("head", "head", 0),
    ("hip", "torso", 0),
    ("hips", "torso", 0),
    ("leg", "thigh", 1),
    ("lowerarm", "forearm", 0),
    ("lowerleg", "shin", 0),
    ("neck", "head", 1),
    ("pad", "shoulderpad", 1),
    ("pelvis", "torso", 0),
    ("rag", "rag", 0),
    ("root", "root", 0),
    ("shadow", "shadow", 0),
    ("shin", "shin", 0),
    ("shoulderpad", "shoulderpad", 0),
    ("spine", "torso", 1),
    ("tail", "tail", 0),
    ("thigh", "thigh", 0),
    ("torso", "torso", 0),
    ("trident", "trident", 0),
    ("upperarm", "upperarm", 0),
    ("upperleg", "thigh", 0),
    ("wing", "wing", 0),
];

/// Side tokens, matching `SIDES` in the editor.
const SIDES: [(&str, &str); 4] = [
    ("l", "left"),
    ("left", "left"),
    ("r", "right"),
    ("right", "right"),
];

/// Split `Left Wing`, `left_wing` and `LeftWing` into the same lowercase tokens.
#[must_use]
pub fn joint_tokens(value: &str) -> Vec<String> {
    let chars: Vec<char> = value.chars().collect();
    let mut spaced = String::with_capacity(value.len() + 4);
    for (index, current) in chars.iter().enumerate() {
        if index > 0 {
            let previous = chars[index - 1];
            let next = chars.get(index + 1).copied();
            let boundary = ((previous.is_lowercase() || previous.is_ascii_digit())
                && current.is_uppercase())
                || (previous.is_uppercase()
                    && current.is_uppercase()
                    && next.is_some_and(char::is_lowercase));
            if boundary {
                spaced.push(' ');
            }
        }
        spaced.push(*current);
    }
    spaced
        .to_lowercase()
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .collect()
}

fn role_of(key: &str) -> Option<(&'static str, u8)> {
    ROLE.iter()
        .find(|(token, _, _)| *token == key)
        .map(|(_, role, rank)| (*role, *rank))
}

fn side_of(tokens: &[String]) -> Option<&'static str> {
    let mut found: Option<&'static str> = None;
    for token in tokens {
        for (key, side) in SIDES {
            if key != token {
                continue;
            }
            match found {
                Some(previous) if previous != side => return None,
                Some(_) => {}
                None => found = Some(side),
            }
        }
    }
    found
}

/// Every distinct role reachable at one pass, in table order.
fn roles_at(tokens: &[String], adjacent: bool) -> Vec<(&'static str, u8)> {
    let mut found: Vec<(&'static str, u8)> = Vec::new();
    let keys: Vec<String> = if adjacent {
        tokens
            .windows(2)
            .map(|pair| format!("{}{}", pair[0], pair[1]))
            .collect()
    } else {
        tokens.to_vec()
    };
    for key in &keys {
        let Some((role, rank)) = role_of(key) else {
            continue;
        };
        if !found.iter().any(|(known, _)| *known == role) {
            found.push((role, rank));
        }
    }
    found
}

/// Suggest a role for one node from its id first and its display name second.
///
/// An id that yields nothing falls through to the name, exactly like the
/// editor's `jointAlias`; a node whose id yields an ambiguous pair stays
/// ambiguous instead of being settled by the name.
#[must_use]
pub fn resolve_role(id: &str, name: &str) -> RoleResolution {
    for (source_index, value) in [id, name].into_iter().enumerate() {
        if value.is_empty() {
            continue;
        }
        let tokens = joint_tokens(value);
        let basis = if source_index == 0 {
            HintBasis::Id
        } else {
            HintBasis::Name
        };
        for adjacent in [true, false] {
            let found = roles_at(&tokens, adjacent);
            if found.is_empty() {
                continue;
            }
            let confidence = match (basis, adjacent) {
                (HintBasis::Id, true) => 1.0,
                (HintBasis::Id, false) => 0.9,
                (HintBasis::Name, true) => 0.8,
                (HintBasis::Name, false) => 0.7,
            };
            if found.len() > 1 {
                let mut candidates: Vec<&'static str> =
                    found.iter().map(|(role, _)| *role).collect();
                candidates.sort_unstable();
                return RoleResolution::Ambiguous { candidates, basis };
            }
            let (role, rank) = found[0];
            return RoleResolution::Hint(RoleHint {
                role,
                side: side_of(&tokens),
                rank,
                basis,
                confidence,
            });
        }
    }
    RoleResolution::Unsupported
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hint(id: &str, name: &str) -> RoleHint {
        match resolve_role(id, name) {
            RoleResolution::Hint(hint) => hint,
            other => panic!("{id}/{name} resolved to {other:?}"),
        }
    }

    #[test]
    fn tokens_match_the_editor_conventions() {
        assert_eq!(joint_tokens("Left Wing"), ["left", "wing"]);
        assert_eq!(joint_tokens("left_upper_leg"), ["left", "upper", "leg"]);
        assert_eq!(joint_tokens("LeftWing"), ["left", "wing"]);
        assert_eq!(joint_tokens("upper_arm.L"), ["upper", "arm", "l"]);
    }

    #[test]
    fn adjacent_tokens_beat_single_tokens_and_ids_beat_names() {
        // `upper_leg` is the thigh before the generic `leg`, and a matching id
        // wins over a name that would say something else.
        let thigh = hint("left_upper_leg", "Right Wing");
        assert_eq!(
            (thigh.role, thigh.side, thigh.rank),
            ("thigh", Some("left"), 0)
        );
        assert_eq!((thigh.basis, thigh.confidence), (HintBasis::Id, 1.0));
    }

    #[test]
    fn names_decide_when_ids_say_nothing() {
        let chest = hint("joint_7", "Chest");
        assert_eq!((chest.role, chest.side, chest.rank), ("torso", None, 2));
        assert_eq!((chest.basis, chest.confidence), (HintBasis::Name, 0.7));
        let left_wing = hint("joint_8", "Left Wing");
        assert_eq!((left_wing.role, left_wing.side), ("wing", Some("left")));
    }

    #[test]
    fn two_distinct_roles_at_one_pass_stay_ambiguous() {
        assert_eq!(
            resolve_role("sigil", "Head Wing"),
            RoleResolution::Ambiguous {
                candidates: vec!["head", "wing"],
                basis: HintBasis::Name,
            }
        );
        assert_eq!(resolve_role("sigil", "Sigil"), RoleResolution::Unsupported);
    }

    #[test]
    fn disagreeing_sides_leave_the_hint_unsided() {
        let crossed = hint("left_arm.Right", "Arm");
        assert_eq!((crossed.role, crossed.side), ("upperarm", None));
    }
}
