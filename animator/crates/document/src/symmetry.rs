//! Symmetric-pair mutations: declare that two existing objects mirror each
//! other, or remove that declaration, without touching either object.
//!
//! The schema owns [`SymmetricPair`], the typed [`ObjectRef`] ends, the
//! validation rules and the resolution order. This module owns the mutations so
//! the store, the CLI, the WASM adapter and the MCP server all edit pairs through
//! one path and keep the list canonical:
//!
//! - at most one pair per object, because a second pair would make resolution
//!   depend on declaration order;
//! - ends stored in [`ObjectRef`] order, and pairs kept in that order, so the
//!   same declaration always serializes to the same document;
//! - no self pair and no dangling end, because validation rejects both and a
//!   command that removes an object drops its pair in the same revision.
//!
//! Nothing here infers a pair from a name, role or tag: inference belongs to
//! callers, and an explicit pair always outranks it.

use avengine_animator_schema::{AnimDocument, ObjectRef, SymmetricPair, SymmetryEditError};

/// The explicit pair containing `target`, if any.
#[must_use]
pub fn find_symmetric_pair<'a>(
    document: &'a AnimDocument,
    target: &ObjectRef,
) -> Option<&'a SymmetricPair> {
    document
        .symmetric_pairs
        .iter()
        .find(|pair| pair.contains(target))
}

/// The explicit counterpart of `target`, `None` when it is unpaired.
#[must_use]
pub fn symmetric_counterpart<'a>(
    document: &'a AnimDocument,
    target: &ObjectRef,
) -> Option<&'a ObjectRef> {
    find_symmetric_pair(document, target).and_then(|pair| pair.counterpart_of(target))
}

/// Declare that `left` and `right` mirror each other.
///
/// Both ends must resolve in `document` ([`ObjectRef::resolves_in`]); otherwise
/// the edit is rejected with [`SymmetryEditError::UnknownObject`] and nothing
/// changes. A self pair is `SelfPair`, and an end that is already paired with a
/// different object is `ConflictingPair`, so an existing declaration is never
/// silently replaced. Re-declaring the same pair in either order succeeds and
/// leaves the document canonical.
///
/// Returns `true` when the document changed and `false` when the identical pair
/// was already present.
#[allow(clippy::result_large_err)] // the typed error mirrors the schema vocabulary
pub fn set_symmetric_pair(
    document: &mut AnimDocument,
    left: ObjectRef,
    right: ObjectRef,
) -> Result<bool, SymmetryEditError> {
    for target in [&left, &right] {
        if !target.resolves_in(document) {
            return Err(SymmetryEditError::UnknownObject {
                target: target.clone(),
            });
        }
    }
    if left == right {
        return Err(SymmetryEditError::SelfPair { target: left });
    }
    let pair = SymmetricPair::new(left, right).canonical();
    if document.symmetric_pairs.contains(&pair) {
        return Ok(false);
    }
    for (target, requested) in [(&pair.left, &pair.right), (&pair.right, &pair.left)] {
        if let Some(existing) = symmetric_counterpart(document, target) {
            if existing != requested {
                return Err(SymmetryEditError::ConflictingPair {
                    target: target.clone(),
                    existing: existing.clone(),
                    requested: requested.clone(),
                });
            }
        }
    }
    let index = document
        .symmetric_pairs
        .iter()
        .position(|existing| *existing > pair)
        .unwrap_or(document.symmetric_pairs.len());
    document.symmetric_pairs.insert(index, pair);
    Ok(true)
}

/// Remove the pair joining `left` and `right`, in either order.
///
/// Returns `true` when a pair was removed. An absent pair is not an error,
/// because the postcondition - these two objects are not paired - already
/// holds.
pub fn remove_symmetric_pair(
    document: &mut AnimDocument,
    left: &ObjectRef,
    right: &ObjectRef,
) -> bool {
    let before = document.symmetric_pairs.len();
    document
        .symmetric_pairs
        .retain(|pair| !(pair.contains(left) && pair.contains(right)));
    document.symmetric_pairs.len() != before
}

/// Drop every pair whose ends satisfy `predicate`.
///
/// A command that removes an object calls this in the same revision, so a
/// document never keeps a pair for an object that no longer exists.
pub(crate) fn drop_symmetric_pairs(
    document: &mut AnimDocument,
    predicate: impl Fn(&ObjectRef) -> bool,
) {
    document
        .symmetric_pairs
        .retain(|pair| !predicate(&pair.left) && !predicate(&pair.right));
}
