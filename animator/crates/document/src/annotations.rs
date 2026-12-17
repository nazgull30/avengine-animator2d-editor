//! Annotation mutations: attach custom semantic roles and tags to one project
//! object, or remove them, without touching the object itself.
//!
//! The schema owns the [`ObjectAnnotation`] type, the role/tag grammar and the
//! reference validation. This module owns the mutations so the store, the CLI,
//! the WASM adapter and the MCP server all edit annotations through one path
//! and keep the list canonical:
//!
//! - at most one entry per target, kept in [`ObjectRef`] order, so the same
//!   edits always serialize to the same document whatever order they arrived in;
//! - no entry without at least one role or tag, because an empty entry carries
//!   no information and would only widen the document;
//! - no dangling entry, because commands that remove an object drop its
//!   annotation in the same revision (see [`drop_object_annotations`]).

use avengine_animator_schema::{
    AnimDocument, ObjectAnnotation, ObjectRef, is_valid_annotation_label,
};

/// Rejected annotation edit. The store maps these onto `invalid_argument`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AnnotationEditError {
    /// A role or tag does not satisfy the label grammar.
    InvalidLabel {
        /// `roles` or `tags`.
        field: &'static str,
        /// Position inside that list.
        index: usize,
        /// Rejected label.
        value: String,
    },
    /// The same label appears twice in one list.
    DuplicateLabel {
        /// `roles` or `tags`.
        field: &'static str,
        /// Repeated label.
        value: String,
    },
}

impl std::fmt::Display for AnnotationEditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidLabel {
                field,
                index,
                value,
            } => write!(
                f,
                "{field}[{index}] = {value:?} is not a valid annotation label \
                 (1..=64 bytes, no leading, trailing or control whitespace)"
            ),
            Self::DuplicateLabel { field, value } => {
                write!(f, "{field} contains the duplicate label {value:?}")
            }
        }
    }
}

impl std::error::Error for AnnotationEditError {}

/// The annotation stored for `target`, if any.
#[must_use]
pub fn find_object_annotation<'a>(
    document: &'a AnimDocument,
    target: &ObjectRef,
) -> Option<&'a ObjectAnnotation> {
    document
        .annotations
        .iter()
        .find(|entry| entry.target == *target)
}

/// Every role attached to `target`, empty when the object has no annotation.
#[must_use]
pub fn object_roles<'a>(document: &'a AnimDocument, target: &ObjectRef) -> &'a [String] {
    find_object_annotation(document, target).map_or(&[], |entry| entry.roles.as_slice())
}

/// Every tag attached to `target`, empty when the object has no annotation.
#[must_use]
pub fn object_tags<'a>(document: &'a AnimDocument, target: &ObjectRef) -> &'a [String] {
    find_object_annotation(document, target).map_or(&[], |entry| entry.tags.as_slice())
}

/// Every target carrying `role`, in document order.
#[must_use]
pub fn targets_with_role<'a>(document: &'a AnimDocument, role: &str) -> Vec<&'a ObjectRef> {
    document
        .annotations
        .iter()
        .filter(|entry| entry.has_role(role))
        .map(|entry| &entry.target)
        .collect()
}

/// Every target carrying `tag`, in document order.
#[must_use]
pub fn targets_with_tag<'a>(document: &'a AnimDocument, tag: &str) -> Vec<&'a ObjectRef> {
    document
        .annotations
        .iter()
        .filter(|entry| entry.has_tag(tag))
        .map(|entry| &entry.target)
        .collect()
}

/// Replace the roles and tags of one object in place.
///
/// An empty pair removes the entry, because an annotation without labels is
/// redundant. Roles and tags are stored in the caller's order; the entry itself
/// is inserted at its [`ObjectRef`] order position, so repeated edits converge
/// on one canonical document. Callers must check that `target` resolves in
/// `document` first ([`ObjectRef::resolves_in`]); a dangling target is rejected
/// by document validation.
///
/// Returns `true` when an annotation was stored and `false` when the entry was
/// removed for having no labels.
pub fn set_object_annotation(
    document: &mut AnimDocument,
    target: ObjectRef,
    roles: Vec<String>,
    tags: Vec<String>,
) -> Result<bool, AnnotationEditError> {
    check_labels("roles", &roles)?;
    check_labels("tags", &tags)?;
    if roles.is_empty() && tags.is_empty() {
        remove_object_annotation(document, &target);
        return Ok(false);
    }
    let annotation = ObjectAnnotation {
        target,
        roles,
        tags,
    };
    document
        .annotations
        .retain(|entry| entry.target != annotation.target);
    let index = document
        .annotations
        .iter()
        .position(|entry| entry.target > annotation.target)
        .unwrap_or(document.annotations.len());
    document.annotations.insert(index, annotation);
    Ok(true)
}

/// Remove `target`'s annotation, returning whether one was present.
///
/// The object itself is untouched: annotations are metadata, never the sole
/// owner of an object.
pub fn remove_object_annotation(document: &mut AnimDocument, target: &ObjectRef) -> bool {
    let before = document.annotations.len();
    document.annotations.retain(|entry| entry.target != *target);
    document.annotations.len() != before
}

/// Drop every annotation whose target satisfies `predicate`.
///
/// A command that removes an object calls this in the same revision, so a
/// document never carries an annotation for an object that no longer exists.
pub(crate) fn drop_object_annotations(
    document: &mut AnimDocument,
    predicate: impl Fn(&ObjectRef) -> bool,
) {
    document
        .annotations
        .retain(|entry| !predicate(&entry.target));
}

fn check_labels(field: &'static str, labels: &[String]) -> Result<(), AnnotationEditError> {
    let mut seen: Vec<&str> = Vec::with_capacity(labels.len());
    for (index, label) in labels.iter().enumerate() {
        if !is_valid_annotation_label(label) {
            return Err(AnnotationEditError::InvalidLabel {
                field,
                index,
                value: label.clone(),
            });
        }
        if seen.contains(&label.as_str()) {
            return Err(AnnotationEditError::DuplicateLabel {
                field,
                value: label.clone(),
            });
        }
        seen.push(label.as_str());
    }
    Ok(())
}
