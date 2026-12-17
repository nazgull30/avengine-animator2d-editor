//! Topology-only kinematic chain enumeration tests.

use avengine_animator_schema::{
    AnimDocument, KinematicChainError, Node, NodeId, Skeleton, enumerate_kinematic_chains,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn node(id: &str, parent: Option<&str>) -> Node {
    let mut node = AnimDocument::from_json(FIXTURE_JSON)
        .expect("fixture is valid")
        .skeleton
        .nodes[0]
        .clone();
    node.id = id.into();
    node.name = format!("label for {id}");
    node.parent = parent.map(Into::into);
    node
}

fn skeleton(spec: &[(&str, Option<&str>)]) -> Skeleton {
    Skeleton {
        nodes: spec.iter().map(|&(id, parent)| node(id, parent)).collect(),
    }
}

fn ids(names: &[&str]) -> Vec<NodeId> {
    names.iter().map(|name| NodeId::from(*name)).collect()
}

fn chain_ids(chains: &[avengine_animator_schema::KinematicChain]) -> Vec<Vec<NodeId>> {
    chains.iter().map(|chain| chain.nodes().to_vec()).collect()
}

#[test]
fn linear_rig_is_one_chain_from_root_to_leaf() {
    let skeleton = skeleton(&[
        ("a", None),
        ("b", Some("a")),
        ("c", Some("b")),
        ("d", Some("c")),
    ]);
    let chains = enumerate_kinematic_chains(&skeleton).expect("linear hierarchy enumerates");
    assert_eq!(chain_ids(&chains), vec![ids(&["a", "b", "c", "d"])]);
    assert_eq!(chains[0].root(), Some(&NodeId::from("a")));
    assert_eq!(chains[0].tip(), Some(&NodeId::from("d")));
    assert_eq!(chains[0].len(), 4);
    assert!(!chains[0].is_empty());
    assert!(chains[0].contains(&NodeId::from("c")));
    assert!(!chains[0].contains(&NodeId::from("missing")));
}

#[test]
fn branching_rig_enumerates_each_root_to_leaf_path_in_document_sibling_order() {
    // The array is deliberately not in topological order. Siblings of `spine`
    // are `arm` (index 1) and `leg` (index 4), so the arm branch must come first
    // even though its tip appears later in the array than the leg tip.
    let skeleton = skeleton(&[
        ("hand", Some("arm")),
        ("arm", Some("spine")),
        ("foot", Some("leg")),
        ("spine", None),
        ("leg", Some("spine")),
    ]);
    let chains = skeleton
        .kinematic_chains()
        .expect("branching hierarchy enumerates");
    assert_eq!(
        chain_ids(&chains),
        vec![
            ids(&["spine", "arm", "hand"]),
            ids(&["spine", "leg", "foot"]),
        ]
    );
}

#[test]
fn deeper_branch_keeps_shared_ancestor_prefix() {
    let skeleton = skeleton(&[
        ("root", None),
        ("torso", Some("root")),
        ("head", Some("torso")),
        ("left_arm", Some("torso")),
        ("left_hand", Some("left_arm")),
        ("right_arm", Some("torso")),
    ]);
    let chains = skeleton.kinematic_chains().expect("branch enumerates");
    assert_eq!(
        chain_ids(&chains),
        vec![
            ids(&["root", "torso", "head"]),
            ids(&["root", "torso", "left_arm", "left_hand"]),
            ids(&["root", "torso", "right_arm"]),
        ]
    );
}

#[test]
fn renaming_nodes_does_not_change_chain_structure_or_order() {
    let original = skeleton(&[
        ("b_tip", Some("b_mid")),
        ("a_tip", Some("a_mid")),
        ("a_mid", Some("z_root")),
        ("b_mid", Some("z_root")),
        ("z_root", None),
    ]);
    // Rename every node so lexicographic id order reverses relative to the
    // original branch order. Traversal must still follow parent links and
    // document sibling order.
    let renamed = skeleton(&[
        ("aa_tip", Some("aa_mid")),
        ("zz_tip", Some("zz_mid")),
        ("zz_mid", Some("mm_root")),
        ("aa_mid", Some("mm_root")),
        ("mm_root", None),
    ]);
    let original_chains = original.kinematic_chains().expect("original enumerates");
    let renamed_chains = renamed.kinematic_chains().expect("renamed enumerates");

    assert_eq!(
        chain_ids(&original_chains),
        vec![
            ids(&["z_root", "a_mid", "a_tip"]),
            ids(&["z_root", "b_mid", "b_tip"]),
        ]
    );
    assert_eq!(
        chain_ids(&renamed_chains),
        vec![
            ids(&["mm_root", "zz_mid", "zz_tip"]),
            ids(&["mm_root", "aa_mid", "aa_tip"]),
        ]
    );
    assert_eq!(
        original_chains
            .iter()
            .map(|chain| chain.len())
            .collect::<Vec<_>>(),
        renamed_chains
            .iter()
            .map(|chain| chain.len())
            .collect::<Vec<_>>()
    );

    // Same document node ids but changed display names must leave the result
    // byte-for-byte equal to the topology-only chain list.
    let mut relabelled = original.clone();
    for node in &mut relabelled.nodes {
        node.name = format!("renamed display {}", node.id);
    }
    assert_eq!(
        original.kinematic_chains().expect("original enumerates"),
        relabelled
            .kinematic_chains()
            .expect("relabelled enumerates")
    );
}

#[test]
fn document_fixture_enumerates_its_two_branches() {
    let document = AnimDocument::from_json(FIXTURE_JSON).expect("fixture parses");
    let chains = document
        .kinematic_chains()
        .expect("valid document enumerates");
    assert_eq!(
        chain_ids(&chains),
        vec![ids(&["root", "body", "arm"]), ids(&["root", "ik_target"]),]
    );
    assert_eq!(chains, document.skeleton.kinematic_chains().unwrap());
}

#[test]
fn single_node_and_degenerate_hierarchies_are_handled() {
    let single = skeleton(&[("solo", None)]);
    let chains = single.kinematic_chains().expect("single node enumerates");
    assert_eq!(chain_ids(&chains), vec![ids(&["solo"])]);

    assert_eq!(
        skeleton(&[]).kinematic_chains(),
        Err(KinematicChainError::EmptySkeleton)
    );

    let duplicate = skeleton(&[("root", None), ("root", Some("root"))]);
    assert_eq!(
        duplicate.kinematic_chains(),
        Err(KinematicChainError::DuplicateNode {
            node: NodeId::from("root")
        })
    );

    let missing_parent = skeleton(&[("root", None), ("child", Some("ghost"))]);
    assert_eq!(
        missing_parent.kinematic_chains(),
        Err(KinematicChainError::MissingParent {
            node: NodeId::from("child"),
            parent: NodeId::from("ghost"),
        })
    );

    let self_parent = skeleton(&[("root", None), ("loop", Some("loop"))]);
    assert_eq!(
        self_parent.kinematic_chains(),
        Err(KinematicChainError::SelfParent {
            node: NodeId::from("loop")
        })
    );

    let multiple_roots = skeleton(&[("first", None), ("second", None)]);
    assert_eq!(
        multiple_roots.kinematic_chains(),
        Err(KinematicChainError::MultipleRoots {
            roots: ids(&["first", "second"]),
        })
    );

    let pure_cycle = skeleton(&[("a", Some("b")), ("b", Some("a"))]);
    assert_eq!(
        pure_cycle.kinematic_chains(),
        Err(KinematicChainError::HierarchyCycle {
            node: NodeId::from("a")
        })
    );

    let disconnected_cycle = skeleton(&[
        ("root", None),
        ("leaf", Some("root")),
        ("loop_a", Some("loop_b")),
        ("loop_b", Some("loop_a")),
    ]);
    assert_eq!(
        disconnected_cycle.kinematic_chains(),
        Err(KinematicChainError::HierarchyCycle {
            node: NodeId::from("loop_a")
        })
    );
}
