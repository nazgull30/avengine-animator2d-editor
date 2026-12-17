//! Dependency-ordered `parameter_driver` evaluation.
//!
//! A parameter driver maps one sampled local channel of a node onto one local
//! channel of another node. Because the driver of one entry may itself be the
//! target of another, the entries are not evaluated in document order but in
//! dependency order: every entry sees the final value of its driver parameter,
//! so a multi-hop chain resolves once per sample and reaches the same fixed
//! point no matter how the entries are arranged in the array.
//!
//! Validation already rejects a target with more than one writer, a parameter
//! driving itself and a dependency cycle. The plan below re-derives the order
//! and reports the same conditions as a sampling error, so a hand-built
//! document that skipped validation still fails cleanly instead of iterating.

use std::collections::HashMap;

use avengine_animator_schema::{
    AnimDocument, ConstraintKind, NodeId, ParameterChannel, Transform2d,
};

use crate::{SampleError, blend_transform};

/// Driver entries of one document in dependency order.
pub(crate) struct ParameterPlan {
    /// Constraint indices, dependencies before their consumers.
    order: Vec<usize>,
    /// Driver links between each pre-pass entry and a source with no writer.
    depth: HashMap<usize, usize>,
}

impl ParameterPlan {
    /// Whether the plan would change any local.
    pub(crate) fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// Constraint indices of the driver pre-pass in evaluation order.
    pub(crate) fn order(&self) -> &[usize] {
        &self.order
    }

    /// Driver links between one pre-pass entry and a source with no writer.
    ///
    /// A source entry reads no driven parameter, so its depth is `0`; every
    /// link adds one. The value is `0` for an index the plan does not carry,
    /// which is every non-driver entry.
    pub(crate) fn depth(&self, index: usize) -> usize {
        self.depth.get(&index).copied().unwrap_or(0)
    }

    /// Dependency order of the document's `parameter_driver` entries.
    ///
    /// Every writer appears before the entries that read its target, and
    /// independent entries keep document order. Depth is computed from the
    /// dependency graph alone, so it does not change when the array is
    /// reordered.
    pub(crate) fn build(document: &AnimDocument) -> Result<Self, SampleError> {
        let constraints = &document.constraints;
        let mut writer_of: HashMap<ParameterKey, usize> = HashMap::new();
        for (index, constraint) in constraints.iter().enumerate() {
            if let ConstraintKind::ParameterDriver {
                target,
                target_channel,
                ..
            } = &constraint.kind
            {
                let key = ParameterKey::new(target, *target_channel);
                if let Some(first) = writer_of.insert(key, index) {
                    return Err(SampleError::InvalidConstraint {
                        constraint: constraint.id.clone(),
                        reason: format!(
                            "parameter_driver target {} is already driven by constraint {}; \
                             each parameter may have exactly one driver",
                            parameter_label(target, *target_channel),
                            constraints[first].id,
                        ),
                    });
                }
            }
        }
        if writer_of.is_empty() {
            return Ok(Self {
                order: Vec::new(),
                depth: HashMap::new(),
            });
        }

        // Depth = the number of driver links between an entry and a source
        // with no writer. A missing depth entry means the walk is still in
        // progress, which is exactly a cycle.
        let mut depth: HashMap<usize, usize> = HashMap::new();
        for start in 0..constraints.len() {
            let ConstraintKind::ParameterDriver { .. } = &constraints[start].kind else {
                continue;
            };
            if depth.contains_key(&start) {
                continue;
            }
            let mut walk: Vec<usize> = Vec::new();
            let mut cursor = Some(start);
            while let Some(index) = cursor {
                if depth.contains_key(&index) {
                    break;
                }
                if walk.contains(&index) {
                    let mut cycle: Vec<String> = walk
                        .iter()
                        .map(|entry| entry_label(&constraints[*entry].kind))
                        .collect();
                    cycle.push(entry_label(&constraints[index].kind));
                    return Err(SampleError::InvalidConstraint {
                        constraint: constraints[index].id.clone(),
                        reason: format!(
                            "parameter_driver dependencies form a cycle: {}; \
                             break the loop by driving one link from a different parameter",
                            cycle.join(" -> ")
                        ),
                    });
                }
                walk.push(index);
                cursor = parent_of(constraints, &writer_of, index)?;
            }
            // Resolve the walked chain from its source back to `start`.
            while let Some(index) = walk.pop() {
                let base = parent_of(constraints, &writer_of, index)?
                    .and_then(|writer| depth.get(&writer).copied())
                    .map_or(0, |value| value + 1);
                depth.insert(index, base);
            }
        }

        let mut order: Vec<usize> = depth.keys().copied().collect();
        order.sort_by_key(|index| (depth[index], *index));
        Ok(Self { order, depth })
    }

    /// Write every driven parameter into `locals` in dependency order.
    ///
    /// `weights` is indexed by constraint index and holds the resolved
    /// effective influence, so keyed per-clip influence curves and the
    /// composite `mix` path weight a driver exactly like every other entry. The
    /// target channel is set, not added, and the blend interpolates from the
    /// value the target had before this entry.
    pub(crate) fn apply(
        &self,
        document: &AnimDocument,
        locals: &mut [Transform2d],
        weights: &[f64],
    ) -> Result<(), SampleError> {
        let node_index: HashMap<&str, usize> = document
            .skeleton
            .nodes
            .iter()
            .enumerate()
            .map(|(i, node)| (node.id.as_str(), i))
            .collect();
        for &index in &self.order {
            let ConstraintKind::ParameterDriver {
                driver,
                driver_channel,
                driver_from,
                driver_to,
                target,
                target_channel,
                target_from,
                target_to,
            } = &document.constraints[index].kind
            else {
                continue;
            };
            let weight = weights.get(index).copied().unwrap_or(0.0);
            if weight <= 0.0 {
                continue;
            }
            let driver_index =
                *node_index
                    .get(driver.as_str())
                    .ok_or_else(|| SampleError::InvalidConstraint {
                        constraint: document.constraints[index].id.clone(),
                        reason: format!("unknown parameter_driver driver node {driver:?}"),
                    })?;
            let target_index =
                *node_index
                    .get(target.as_str())
                    .ok_or_else(|| SampleError::InvalidConstraint {
                        constraint: document.constraints[index].id.clone(),
                        reason: format!("unknown parameter_driver target node {target:?}"),
                    })?;
            let value = read_channel(locals[driver_index], *driver_channel);
            let span = driver_to - driver_from;
            if !value.is_finite() || span == 0.0 {
                return Err(SampleError::InvalidConstraint {
                    constraint: document.constraints[index].id.clone(),
                    reason: format!(
                        "parameter_driver {} is not finite or has an empty driver range",
                        parameter_label(driver, *driver_channel)
                    ),
                });
            }
            let progress = ((value - driver_from) / span).clamp(0.0, 1.0);
            let mapped = target_from + progress * (target_to - target_from);
            if !mapped.is_finite() {
                return Err(SampleError::InvalidConstraint {
                    constraint: document.constraints[index].id.clone(),
                    reason: format!(
                        "parameter_driver mapped a non-finite value onto {}",
                        parameter_label(target, *target_channel)
                    ),
                });
            }
            let pre = locals[target_index];
            let mut candidate = pre;
            write_channel(&mut candidate, *target_channel, mapped);
            locals[target_index] = blend_transform(pre, candidate, weight);
        }
        Ok(())
    }
}

/// A `(node, channel)` pair identifying one driven parameter.
#[derive(Clone, PartialEq, Eq, Hash)]
struct ParameterKey {
    node: String,
    channel: ParameterChannel,
}

impl ParameterKey {
    fn new(node: &NodeId, channel: ParameterChannel) -> Self {
        Self {
            node: node.0.clone(),
            channel,
        }
    }
}

fn driver_key(kind: &ConstraintKind) -> Option<ParameterKey> {
    match kind {
        ConstraintKind::ParameterDriver {
            driver,
            driver_channel,
            ..
        } => Some(ParameterKey::new(driver, *driver_channel)),
        _ => None,
    }
}

/// The entry that writes this entry's driver parameter, if any.
fn parent_of(
    constraints: &[avengine_animator_schema::Constraint],
    writer_of: &HashMap<ParameterKey, usize>,
    index: usize,
) -> Result<Option<usize>, SampleError> {
    let key =
        driver_key(&constraints[index].kind).ok_or_else(|| SampleError::InvalidConstraint {
            constraint: constraints[index].id.clone(),
            reason: "parameter_driver entry has no driver".to_owned(),
        })?;
    Ok(writer_of.get(&key).copied())
}

fn entry_label(kind: &ConstraintKind) -> String {
    match kind {
        ConstraintKind::ParameterDriver {
            driver,
            driver_channel,
            target,
            target_channel,
            ..
        } => format!(
            "{} -> {}",
            parameter_label(driver, *driver_channel),
            parameter_label(target, *target_channel)
        ),
        _ => "<non-driver>".to_owned(),
    }
}

fn parameter_label(node: &NodeId, channel: ParameterChannel) -> String {
    format!("{}.{}", node.as_str(), channel.as_str())
}

fn read_channel(transform: Transform2d, channel: ParameterChannel) -> f64 {
    match channel {
        ParameterChannel::TranslationX => transform.translation.x,
        ParameterChannel::TranslationY => transform.translation.y,
        ParameterChannel::Rotation => transform.rotation_rad,
        ParameterChannel::ScaleX => transform.scale.x,
        ParameterChannel::ScaleY => transform.scale.y,
    }
}

fn write_channel(transform: &mut Transform2d, channel: ParameterChannel, value: f64) {
    match channel {
        ParameterChannel::TranslationX => transform.translation.x = value,
        ParameterChannel::TranslationY => transform.translation.y = value,
        ParameterChannel::Rotation => transform.rotation_rad = value,
        ParameterChannel::ScaleX => transform.scale.x = value,
        ParameterChannel::ScaleY => transform.scale.y = value,
    }
}
