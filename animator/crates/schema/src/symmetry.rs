//! Explicit symmetric object pairs and deterministic counterpart resolution.
//!
//! A rig often contains objects that mirror each other, but the schema must not
//! guess a game, character or naming convention. This module therefore stores
//! only what a caller states explicitly: a [`SymmetricPair`] joins two existing
//! objects through their stable typed [`ObjectRef`]s, in either direction, and
//! nothing else is inferred from a name, role or tag.
//!
//! The pair list is optional at every supported schema version, is omitted
//! while empty, and never upgrades a document, so legacy RON and JSON bytes are
//! preserved. References are validated against the document like annotation
//! references: a pair can never outlive an object it names, and it may not join
//! an object to itself or repeat an already-paired object.
//!
//! Resolution is deliberately ordered and never silently guesses:
//!
//! 1. an explicit pair in the document always wins;
//! 2. otherwise the caller supplies inferred candidates (for example from
//!    [`infer_name_suffix_candidates`], which uses only a caller-provided
//!    suffix vocabulary);
//! 3. one candidate resolves, two or more produce
//!    [`CounterpartResolution::Ambiguous`] with every tied candidate in
//!    deterministic [`ObjectRef`] order, and none leaves the object unpaired.
//!
//! The module stores, validates and resolves. It never mirrors a transform,
//! edits a pose or assumes an axis; applying symmetry belongs to the caller.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::annotation::ObjectRef;
use crate::document::AnimDocument;

/// Two objects that explicitly mirror each other.
///
/// The fields are named `left` and `right` only for readability: the pair is
/// unordered, and a consumer may resolve from either end. The document
/// mutation helpers store the ends in [`ObjectRef`] order so repeated edits
/// serialize identically, while validation accepts a declaration in either
/// direction and rejects joining an already-paired object again.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SymmetricPair {
    /// One end of the pair.
    pub left: ObjectRef,
    /// The other end of the pair.
    pub right: ObjectRef,
}

impl SymmetricPair {
    /// Pair joining `left` and `right` in the given order.
    #[must_use]
    pub fn new(left: ObjectRef, right: ObjectRef) -> Self {
        Self { left, right }
    }

    /// Whether both ends name the same object.
    #[must_use]
    pub fn is_self_pair(&self) -> bool {
        self.left == self.right
    }

    /// Whether `target` is one of the pair's ends.
    #[must_use]
    pub fn contains(&self, target: &ObjectRef) -> bool {
        self.left == *target || self.right == *target
    }

    /// The end opposite `target`, `None` when `target` is not part of the pair.
    #[must_use]
    pub fn counterpart_of<'a>(&'a self, target: &ObjectRef) -> Option<&'a ObjectRef> {
        if self.left == *target {
            Some(&self.right)
        } else if self.right == *target {
            Some(&self.left)
        } else {
            None
        }
    }

    /// Pair with its ends in [`ObjectRef`] order.
    ///
    /// This is the canonical form document mutations store, so a pair declared
    /// as `(b, a)` and one declared as `(a, b)` serialize identically and
    /// compare equal.
    #[must_use]
    pub fn canonical(self) -> Self {
        if self.left <= self.right {
            self
        } else {
            Self {
                left: self.right,
                right: self.left,
            }
        }
    }

    /// Human-readable `"<left> <-> <right>"` label used in error messages.
    #[must_use]
    pub fn label(&self) -> String {
        format!("{} <-> {}", self.left.label(), self.right.label())
    }
}

/// Why an explicit pair could not be applied by a document mutation.
///
/// The store maps every variant onto `invalid_argument`; validation of a whole
/// document reports the same problems through [`crate::ValidationError`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SymmetryEditError {
    /// One end does not resolve in the document.
    UnknownObject {
        /// The dangling reference.
        target: ObjectRef,
    },
    /// Both ends name the same object.
    SelfPair {
        /// The repeated reference.
        target: ObjectRef,
    },
    /// One end already has a different explicit counterpart.
    ConflictingPair {
        /// The already-paired end.
        target: ObjectRef,
        /// Its current explicit counterpart.
        existing: ObjectRef,
        /// The rejected new counterpart.
        requested: ObjectRef,
    },
}

impl std::fmt::Display for SymmetryEditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownObject { target } => {
                write!(f, "{} does not exist in the document", target.label())
            }
            Self::SelfPair { target } => {
                write!(f, "{} cannot be paired with itself", target.label())
            }
            Self::ConflictingPair {
                target,
                existing,
                requested,
            } => write!(
                f,
                "{} is already paired with {}; cannot also pair it with {}",
                target.label(),
                existing.label(),
                requested.label()
            ),
        }
    }
}

impl std::error::Error for SymmetryEditError {}

/// Source of a resolved counterpart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PairSource {
    /// Declared by an explicit [`SymmetricPair`] in the document.
    Explicit,
    /// Derived from caller-supplied inferred candidates.
    Inferred,
}

/// Outcome of resolving one object's symmetric counterpart.
///
/// `Explicit` and `Inferred` are the only unambiguous outcomes. `Ambiguous`
/// carries two or more tied candidates in deterministic [`ObjectRef`] order so
/// a caller can report or ask instead of choosing one, and `Unpaired` means no
/// explicit pair and no inferred candidate.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CounterpartResolution<'a> {
    /// The document declares an explicit pair containing the object.
    Explicit(&'a ObjectRef),
    /// Exactly one inferred candidate exists and no explicit pair does.
    Inferred(&'a ObjectRef),
    /// Two or more inferred candidates tie; the list is sorted and deduplicated.
    Ambiguous(Vec<&'a ObjectRef>),
    /// No explicit pair and no inferred candidate.
    Unpaired,
}

impl<'a> CounterpartResolution<'a> {
    /// The unambiguous counterpart, `None` when ambiguous or unpaired.
    #[must_use]
    pub fn counterpart(&self) -> Option<&'a ObjectRef> {
        match self {
            Self::Explicit(target) | Self::Inferred(target) => Some(target),
            Self::Ambiguous(_) | Self::Unpaired => None,
        }
    }

    /// The tied candidates, `Some` only for [`Self::Ambiguous`].
    #[must_use]
    pub fn ambiguity(&self) -> Option<&[&'a ObjectRef]> {
        match self {
            Self::Ambiguous(candidates) => Some(candidates),
            _ => None,
        }
    }

    /// Where the counterpart came from, `None` when there is none.
    #[must_use]
    pub fn source(&self) -> Option<PairSource> {
        match self {
            Self::Explicit(_) => Some(PairSource::Explicit),
            Self::Inferred(_) => Some(PairSource::Inferred),
            Self::Ambiguous(_) | Self::Unpaired => None,
        }
    }

    /// Whether two or more inferred candidates tie.
    #[must_use]
    pub fn is_ambiguous(&self) -> bool {
        matches!(self, Self::Ambiguous(_))
    }
}

/// Explicit symmetric pairs of one document, indexed for O(log n) lookup.
///
/// Building the index never validates: document validation owns that, and an
/// invalid document is rejected before a store ever samples it. If a
/// hand-built document does carry two pairs for one object, the first pair in
/// document order wins, which keeps resolution deterministic rather than
/// panicking.
#[derive(Clone, Debug)]
pub struct SymmetryIndex<'a> {
    document: &'a AnimDocument,
    pairs: &'a [SymmetricPair],
    explicit: BTreeMap<&'a ObjectRef, &'a ObjectRef>,
}

impl<'a> SymmetryIndex<'a> {
    /// Index the explicit pairs of `document`.
    #[must_use]
    pub fn new(document: &'a AnimDocument) -> Self {
        let pairs = document.symmetric_pairs.as_slice();
        let mut explicit: BTreeMap<&'a ObjectRef, &'a ObjectRef> = BTreeMap::new();
        for pair in pairs {
            explicit.entry(&pair.left).or_insert(&pair.right);
            explicit.entry(&pair.right).or_insert(&pair.left);
        }
        Self {
            document,
            pairs,
            explicit,
        }
    }

    /// Explicit pairs in document order.
    #[must_use]
    pub fn pairs(&self) -> &'a [SymmetricPair] {
        self.pairs
    }

    /// Number of explicit pairs.
    #[must_use]
    pub fn len(&self) -> usize {
        self.pairs.len()
    }

    /// Whether the document declares no explicit pair.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pairs.is_empty()
    }

    /// The explicit counterpart of `target`, `None` when it is unpaired.
    #[must_use]
    pub fn explicit_counterpart(&self, target: &ObjectRef) -> Option<&'a ObjectRef> {
        self.explicit.get(target).copied()
    }

    /// Resolve `target` against the explicit pairs first, then `inferred`.
    ///
    /// An explicit pair always wins, even when inferred candidates exist.
    /// Otherwise `inferred` is filtered to references that exist in the
    /// document, the target itself and any duplicate, then sorted by
    /// [`ObjectRef`] order: one survivor is `Inferred`, two or more are
    /// `Ambiguous`, none is `Unpaired`. No candidate is ever chosen silently.
    #[must_use]
    pub fn resolve<'b>(
        &'b self,
        target: &ObjectRef,
        inferred: &'b [ObjectRef],
    ) -> CounterpartResolution<'b> {
        if let Some(counterpart) = self.explicit_counterpart(target) {
            return CounterpartResolution::Explicit(counterpart);
        }
        let mut candidates: Vec<&'b ObjectRef> = inferred
            .iter()
            .filter(|candidate| *candidate != target && candidate.resolves_in(self.document))
            .collect();
        candidates.sort();
        candidates.dedup();
        match candidates.as_slice() {
            [] => CounterpartResolution::Unpaired,
            [only] => CounterpartResolution::Inferred(only),
            tied => CounterpartResolution::Ambiguous(tied.to_vec()),
        }
    }
}

/// Generic, opt-in inference from a caller-provided suffix vocabulary.
///
/// For each `(from, to)` suffix, an id ending in `from` yields the same id with
/// `to`, and an id ending in `to` yields the same id with `from`. The swap only
/// applies when the remaining prefix is non-empty, produces a valid reference
/// of the same kind that resolves in `document`, and is not `target` itself.
/// Event ids stay inside their owning clip. Results are sorted and
/// deduplicated, so the caller sees a deterministic candidate list.
///
/// The schema supplies no default vocabulary: suffixes such as `_L`/`_R` are
/// the caller's convention, not the document format's.
#[must_use]
pub fn infer_name_suffix_candidates<'a>(
    document: &'a AnimDocument,
    target: &ObjectRef,
    suffixes: &[(&str, &str)],
) -> Vec<ObjectRef> {
    let id = target.id();
    let mut candidates: Vec<ObjectRef> = Vec::new();
    for (from, to) in suffixes {
        for (suffix, replacement) in [(*from, *to), (*to, *from)] {
            if suffix.is_empty() || !id.ends_with(suffix) {
                continue;
            }
            let prefix = &id[..id.len() - suffix.len()];
            if prefix.is_empty() {
                continue;
            }
            let candidate_id = format!("{prefix}{replacement}");
            if candidate_id == id {
                continue;
            }
            if let Some(candidate) = relabel(target, &candidate_id) {
                if candidate.resolves_in(document) && !candidates.contains(&candidate) {
                    candidates.push(candidate);
                }
            }
        }
    }
    candidates.sort();
    candidates
}

/// The same kind of reference as `target`, carrying `id`.
///
/// Returns `None` when the id cannot form a reference of that kind, such as an
/// invalid identifier. Existence is not checked here.
fn relabel(target: &ObjectRef, id: &str) -> Option<ObjectRef> {
    if !crate::id::is_valid_id(id) {
        return None;
    }
    let candidate = match target {
        ObjectRef::Node { .. } => ObjectRef::Node { node: id.into() },
        ObjectRef::Slot { .. } => ObjectRef::Slot { slot: id.into() },
        ObjectRef::Skin { .. } => ObjectRef::Skin { skin: id.into() },
        ObjectRef::Attachment { .. } => ObjectRef::Attachment {
            attachment: id.into(),
        },
        ObjectRef::Layer { .. } => ObjectRef::Layer { layer: id.into() },
        ObjectRef::Mask { .. } => ObjectRef::Mask { mask: id.into() },
        ObjectRef::Constraint { .. } => ObjectRef::Constraint {
            constraint: id.into(),
        },
        ObjectRef::Clip { .. } => ObjectRef::Clip { clip: id.into() },
        ObjectRef::Pose { .. } => ObjectRef::Pose { pose: id.into() },
        ObjectRef::Event { clip, .. } => ObjectRef::Event {
            clip: clip.clone(),
            event: id.into(),
        },
        ObjectRef::Texture { .. } => ObjectRef::Texture { asset: id.into() },
        ObjectRef::Point { .. } => ObjectRef::Point { point: id.into() },
    };
    Some(candidate)
}
