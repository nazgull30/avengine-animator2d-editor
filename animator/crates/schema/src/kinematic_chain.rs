//! Deterministic enumeration of kinematic chains in a skeleton hierarchy.
//!
//! A kinematic chain is one maximal root-to-leaf path through the skeleton's
//! parent/child topology. A branching ancestor belongs to every chain that
//! passes through it. Enumeration follows each node's `parent` reference, never
//! node names or identifiers, and visits siblings in skeleton array order, so
//! renaming nodes keeps the same structural order and repeated calls return the
//! same chains.
//!
//! A validated document has exactly one root, no missing parents, no cycles and
//! unique node ids, so enumeration on it cannot fail. A single-node rig yields
//! one one-node chain. Direct callers of [`Skeleton`] get a typed
//! [`KinematicChainError`] instead of an infinite walk or silently dropped nodes
//! when the hierarchy is malformed.

use std::collections::HashMap;
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::document::{AnimDocument, Skeleton};
use crate::id::NodeId;

/// One maximal root-to-leaf kinematic chain in parent-to-child order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct KinematicChain {
    nodes: Vec<NodeId>,
}

impl KinematicChain {
    /// Chain nodes ordered root-to-tip.
    #[must_use]
    pub fn nodes(&self) -> &[NodeId] {
        &self.nodes
    }

    /// Number of nodes in the chain.
    #[must_use]
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Whether the chain has no nodes; an enumerated chain is never empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Topmost ancestor of the chain.
    #[must_use]
    pub fn root(&self) -> Option<&NodeId> {
        self.nodes.first()
    }

    /// Leaf/tip node of the chain.
    #[must_use]
    pub fn tip(&self) -> Option<&NodeId> {
        self.nodes.last()
    }

    /// Whether `node` appears in this chain.
    #[must_use]
    pub fn contains(&self, node: &NodeId) -> bool {
        self.nodes.contains(node)
    }

    /// Consume the chain and return its root-to-tip node list.
    #[must_use]
    pub fn into_nodes(self) -> Vec<NodeId> {
        self.nodes
    }
}

impl AsRef<[NodeId]> for KinematicChain {
    fn as_ref(&self) -> &[NodeId] {
        &self.nodes
    }
}

impl std::ops::Deref for KinematicChain {
    type Target = [NodeId];

    fn deref(&self) -> &Self::Target {
        &self.nodes
    }
}

impl From<Vec<NodeId>> for KinematicChain {
    fn from(nodes: Vec<NodeId>) -> Self {
        Self { nodes }
    }
}

/// Rejected skeleton hierarchy during kinematic-chain enumeration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KinematicChainError {
    /// The skeleton has no nodes to walk.
    EmptySkeleton,
    /// Two or more nodes share one identifier.
    DuplicateNode {
        /// The repeated node id.
        node: NodeId,
    },
    /// A node names a parent absent from the skeleton.
    MissingParent {
        /// Node that owns the dangling parent reference.
        node: NodeId,
        /// Parent id that was not found.
        parent: NodeId,
    },
    /// A node names itself as its parent.
    SelfParent {
        /// The self-parenting node.
        node: NodeId,
    },
    /// The hierarchy has more than one root, so it is not one rig tree.
    MultipleRoots {
        /// Root node ids in skeleton array order.
        roots: Vec<NodeId>,
    },
    /// The hierarchy contains a parent cycle.
    HierarchyCycle {
        /// First node in skeleton array order that could not be reached from
        /// the single root.
        node: NodeId,
    },
}

impl fmt::Display for KinematicChainError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptySkeleton => write!(f, "skeleton must contain at least one node"),
            Self::DuplicateNode { node } => {
                write!(f, "skeleton contains duplicate node id {:?}", node.as_str())
            }
            Self::MissingParent { node, parent } => write!(
                f,
                "node {:?} references missing parent {:?}",
                node.as_str(),
                parent.as_str()
            ),
            Self::SelfParent { node } => {
                write!(f, "node {:?} cannot parent itself", node.as_str())
            }
            Self::MultipleRoots { roots } => {
                let roots: Vec<&str> = roots.iter().map(NodeId::as_str).collect();
                write!(f, "skeleton must have exactly one root; found {roots:?}")
            }
            Self::HierarchyCycle { node } => write!(
                f,
                "skeleton hierarchy contains a cycle at node {:?}",
                node.as_str()
            ),
        }
    }
}

impl std::error::Error for KinematicChainError {}

/// Enumerate every maximal root-to-leaf kinematic chain of `skeleton`.
///
/// Chains are emitted in deterministic depth-first order: siblings are visited
/// in the order their nodes appear in the skeleton's `nodes` array, never by
/// node name or id. Each chain runs root-to-tip and a single-node rig yields one
/// one-node chain. Malformed hierarchies return a [`KinematicChainError`]
/// instead of panicking or looping.
pub fn enumerate_kinematic_chains(
    skeleton: &Skeleton,
) -> Result<Vec<KinematicChain>, KinematicChainError> {
    let nodes = &skeleton.nodes;
    if nodes.is_empty() {
        return Err(KinematicChainError::EmptySkeleton);
    }

    let mut index: HashMap<&str, usize> = HashMap::with_capacity(nodes.len());
    for (position, node) in nodes.iter().enumerate() {
        if index.insert(node.id.as_str(), position).is_some() {
            return Err(KinematicChainError::DuplicateNode {
                node: node.id.clone(),
            });
        }
    }

    let mut children: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    let mut roots: Vec<usize> = Vec::new();
    for (position, node) in nodes.iter().enumerate() {
        match &node.parent {
            None => roots.push(position),
            Some(parent) => {
                if parent == &node.id {
                    return Err(KinematicChainError::SelfParent {
                        node: node.id.clone(),
                    });
                }
                let parent_index = *index.get(parent.as_str()).ok_or_else(|| {
                    KinematicChainError::MissingParent {
                        node: node.id.clone(),
                        parent: parent.clone(),
                    }
                })?;
                children[parent_index].push(position);
            }
        }
    }

    if roots.is_empty() {
        return Err(KinematicChainError::HierarchyCycle {
            node: nodes[0].id.clone(),
        });
    }
    if roots.len() != 1 {
        return Err(KinematicChainError::MultipleRoots {
            roots: roots
                .iter()
                .map(|&position| nodes[position].id.clone())
                .collect(),
        });
    }

    struct Frame {
        node: usize,
        next_child: usize,
    }

    let mut chains = Vec::new();
    let mut visited = vec![false; nodes.len()];
    let mut path = vec![roots[0]];
    let mut stack = vec![Frame {
        node: roots[0],
        next_child: 0,
    }];
    visited[roots[0]] = true;

    while let Some(frame) = stack.last_mut() {
        let node = frame.node;
        if frame.next_child < children[node].len() {
            let child = children[node][frame.next_child];
            frame.next_child += 1;
            if visited[child] {
                return Err(KinematicChainError::HierarchyCycle {
                    node: nodes[child].id.clone(),
                });
            }
            visited[child] = true;
            path.push(child);
            stack.push(Frame {
                node: child,
                next_child: 0,
            });
        } else {
            if children[node].is_empty() {
                chains.push(KinematicChain {
                    nodes: path
                        .iter()
                        .map(|&position| nodes[position].id.clone())
                        .collect(),
                });
            }
            stack.pop();
            path.pop();
        }
    }

    if let Some((position, _)) = visited.iter().enumerate().find(|(_, seen)| !**seen) {
        return Err(KinematicChainError::HierarchyCycle {
            node: nodes[position].id.clone(),
        });
    }
    Ok(chains)
}

impl Skeleton {
    /// Enumerate every maximal root-to-leaf kinematic chain of this skeleton.
    ///
    /// Siblings are visited in `nodes` array order, independent of node names
    /// and ids; see [`enumerate_kinematic_chains`].
    pub fn kinematic_chains(&self) -> Result<Vec<KinematicChain>, KinematicChainError> {
        enumerate_kinematic_chains(self)
    }
}

impl AnimDocument {
    /// Enumerate every maximal root-to-leaf kinematic chain of the document's
    /// skeleton, deterministically from parent references and array order.
    pub fn kinematic_chains(&self) -> Result<Vec<KinematicChain>, KinematicChainError> {
        enumerate_kinematic_chains(&self.skeleton)
    }
}
