//! Static mobile-baseline checks for the two production WGSL sources.
//!
//! These tests need no adapter and no device: they parse [`SPRITE_WGSL`] and
//! [`MESH_WGSL`] with the naga version pinned by `wgpu =30.0.1`, validate each
//! module with [`naga::valid::Capabilities::empty`], and walk the module IR to
//! prove the baseline envelope the contract states:
//!
//! - one vertex entry point plus one fragment entry point, no compute;
//! - one uniform, one sampled 2D texture and one sampler in two bind groups;
//! - no storage buffer, storage texture, workgroup memory, arrayed image,
//!   comparison sampler or optional shader capability;
//! - vertex input locations and float counts match the published
//!   [`SPRITE_INSTANCE_ATTRIBUTES`], [`MESH_VERTEX_ATTRIBUTES`] and
//!   [`QuadInstance`] layouts.
//!
//! Device tests live in `adapter_baseline.rs` and `wgpu_adapter.rs`; this file
//! passes on a machine with no GPU.

use std::collections::BTreeSet;

use avengine_animator_render::{
    MESH_VERTEX_ATTRIBUTES, MESH_WGSL, QuadInstance, SPRITE_INSTANCE_ATTRIBUTES, SPRITE_WGSL,
};
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Binding, ImageClass, ImageDimension, ScalarKind, ShaderStage, TypeInner};

fn parse_and_validate(label: &str, source: &str) -> naga::Module {
    let module = naga::front::wgsl::parse_str(source)
        .unwrap_or_else(|error| panic!("{label} WGSL failed to parse: {error}"));
    let mut validator = Validator::new(ValidationFlags::all(), Capabilities::empty());
    validator
        .validate(&module)
        .unwrap_or_else(|error| panic!("{label} WGSL failed baseline validation: {error:?}"));
    module
}

fn vertex_entry(module: &naga::Module) -> &naga::EntryPoint {
    module
        .entry_points
        .iter()
        .find(|entry| entry.stage == ShaderStage::Vertex)
        .expect("one vertex entry point")
}

/// `(location, float count)` for every `@location` vertex input.
fn vertex_inputs(module: &naga::Module) -> Vec<(u32, u64)> {
    let mut inputs = Vec::new();
    for argument in &vertex_entry(module).function.arguments {
        match &argument.binding {
            Some(Binding::Location { location, .. }) => {
                let TypeInner::Vector { size, scalar } = &module.types[argument.ty].inner else {
                    panic!("vertex input at location {location} is not a vector");
                };
                assert_eq!(scalar.kind, ScalarKind::Float, "location {location}");
                assert_eq!(scalar.width, 4, "location {location}");
                inputs.push((*location, u64::from(u32::from(*size))));
            }
            Some(Binding::BuiltIn(_)) => {}
            None => panic!("vertex argument without a binding"),
        }
    }
    inputs.sort_unstable();
    inputs
}

fn fragment_locations(module: &naga::Module) -> Vec<u32> {
    let entry = module
        .entry_points
        .iter()
        .find(|entry| entry.stage == ShaderStage::Fragment)
        .expect("one fragment entry point");
    let result = entry.function.result.as_ref().expect("fragment result");
    match &result.binding {
        Some(Binding::Location { location, .. }) => vec![*location],
        other => panic!("fragment result must be one colour location, got {other:?}"),
    }
}

#[test]
fn production_shaders_are_one_vertex_and_one_fragment_entry_point() {
    for (label, source) in [("sprite", SPRITE_WGSL), ("mesh", MESH_WGSL)] {
        let module = parse_and_validate(label, source);
        assert_eq!(
            module.entry_points.len(),
            2,
            "{label} must publish exactly two entry points"
        );
        let vertex = module
            .entry_points
            .iter()
            .filter(|entry| entry.stage == ShaderStage::Vertex)
            .count();
        let fragment = module
            .entry_points
            .iter()
            .filter(|entry| entry.stage == ShaderStage::Fragment)
            .count();
        assert_eq!((vertex, fragment), (1, 1), "{label} stages");
        assert!(
            module
                .entry_points
                .iter()
                .all(|entry| matches!(entry.stage, ShaderStage::Vertex | ShaderStage::Fragment)),
            "{label} declares a stage outside vertex and fragment"
        );
    }
}

#[test]
fn production_shaders_need_no_optional_capabilities() {
    // `parse_and_validate` already validates with `Capabilities::empty()`, which
    // excludes f16, f64, dual-source blending, subgroups, ray queries and the
    // indexing features. Parsing again here makes the requirement explicit if
    // the helper ever grows capabilities.
    for (label, source) in [("sprite", SPRITE_WGSL), ("mesh", MESH_WGSL)] {
        let module = parse_and_validate(label, source);
        let mut validator = Validator::new(ValidationFlags::all(), Capabilities::empty());
        validator
            .validate(&module)
            .unwrap_or_else(|error| panic!("{label} needs an optional capability: {error:?}"));
    }
}

#[test]
fn production_shaders_bind_one_uniform_one_texture_and_one_sampler() {
    for (label, source) in [("sprite", SPRITE_WGSL), ("mesh", MESH_WGSL)] {
        let module = parse_and_validate(label, source);
        let mut groups = BTreeSet::new();
        let (mut uniforms, mut textures, mut samplers) = (0, 0, 0);
        for (_, variable) in module.global_variables.iter() {
            let binding = variable
                .binding
                .unwrap_or_else(|| panic!("{label} global without a resource binding"));
            groups.insert(binding.group);
            match variable.space {
                AddressSpace::Uniform => {
                    uniforms += 1;
                    assert_eq!((binding.group, binding.binding), (0, 0), "{label} uniform");
                    let TypeInner::Struct { span, .. } = &module.types[variable.ty].inner else {
                        panic!("{label} uniform is not a struct");
                    };
                    assert!(
                        u64::from(*span) <= (16 << 10),
                        "{label} uniform {span} bytes exceeds the 16 KiB GLES 3.0 minimum"
                    );
                }
                AddressSpace::Handle => match &module.types[variable.ty].inner {
                    TypeInner::Image {
                        dim: ImageDimension::D2,
                        arrayed: false,
                        class: ImageClass::Sampled { multi: false, .. },
                    } => {
                        textures += 1;
                        assert_eq!((binding.group, binding.binding), (1, 0), "{label} texture");
                    }
                    TypeInner::Sampler { comparison: false } => {
                        samplers += 1;
                        assert_eq!((binding.group, binding.binding), (1, 1), "{label} sampler");
                    }
                    other => panic!("{label} uses a non-baseline resource: {other:?}"),
                },
                other => panic!("{label} uses the {other:?} address space"),
            }
        }
        assert_eq!(
            (uniforms, textures, samplers),
            (1, 1, 1),
            "{label} resource counts"
        );
        assert_eq!(
            groups,
            BTreeSet::from([0, 1]),
            "{label} must use groups 0 and 1 only"
        );
    }
}

#[test]
fn production_shaders_sample_and_write_one_colour_location() {
    for (label, source) in [("sprite", SPRITE_WGSL), ("mesh", MESH_WGSL)] {
        let module = parse_and_validate(label, source);
        assert_eq!(fragment_locations(&module), vec![0], "{label} result");
    }
}

#[test]
fn production_shaders_match_the_published_sprite_layout() {
    let module = parse_and_validate("sprite", SPRITE_WGSL);
    let mut expected = vec![(0, 2)];
    expected.extend(
        SPRITE_INSTANCE_ATTRIBUTES
            .iter()
            .map(|&(location, _, floats)| (location, floats)),
    );
    expected.sort_unstable();
    assert_eq!(vertex_inputs(&module), expected, "sprite input locations");
    let instance_bytes: u64 = SPRITE_INSTANCE_ATTRIBUTES
        .iter()
        .map(|&(_, offset, floats)| offset + floats * 4)
        .max()
        .expect("sprite instance attributes");
    assert_eq!(
        instance_bytes,
        QuadInstance::BYTE_SIZE as u64,
        "sprite instance stride must cover the published 48-byte layout"
    );
}

#[test]
fn production_shaders_match_the_published_mesh_layout() {
    let module = parse_and_validate("mesh", MESH_WGSL);
    let expected: Vec<(u32, u64)> = MESH_VERTEX_ATTRIBUTES
        .iter()
        .map(|&(location, _, floats)| (location, floats))
        .collect();
    assert_eq!(vertex_inputs(&module), expected, "mesh input locations");
    let vertex_bytes: u64 = MESH_VERTEX_ATTRIBUTES
        .iter()
        .map(|&(_, offset, floats)| offset + floats * 4)
        .max()
        .expect("mesh vertex attributes");
    assert_eq!(vertex_bytes, 16, "mesh vertex stride");
}
