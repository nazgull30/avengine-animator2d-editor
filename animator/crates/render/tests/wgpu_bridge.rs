//! Optional `wgpu` mapping tests. Skipped unless the feature is enabled.

#![cfg(feature = "wgpu")]

use avengine_animator_render::{
    BlendSupport, Capabilities, REQUIRED_FEATURES, blend_state, capabilities_from_limits,
    downlevel_limits,
};
use avengine_animator_schema::BlendMode;

#[test]
fn blend_states_match_the_contract() {
    use wgpu::{BlendFactor, BlendOperation, BlendState};

    let normal = blend_state(BlendMode::Normal).expect("normal is implemented");
    assert_eq!(normal.color.src_factor, BlendFactor::SrcAlpha);
    assert_eq!(normal.color.dst_factor, BlendFactor::OneMinusSrcAlpha);
    assert_eq!(normal.alpha.src_factor, BlendFactor::One);
    assert_eq!(normal.alpha.dst_factor, BlendFactor::OneMinusSrcAlpha);

    let additive = blend_state(BlendMode::Additive).expect("additive is implemented");
    assert_eq!(additive.color.src_factor, BlendFactor::SrcAlpha);
    assert_eq!(additive.color.dst_factor, BlendFactor::One);
    assert_eq!(additive.alpha.src_factor, BlendFactor::Zero);
    assert_eq!(additive.alpha.dst_factor, BlendFactor::One);
    assert_eq!(additive.color.operation, BlendOperation::Add);

    // Neither reference host has blend state for these, so the adapter must
    // reject the frame instead of drawing it as `normal`.
    assert_eq!(blend_state(BlendMode::Multiply), None);
    assert_eq!(blend_state(BlendMode::Screen), None);
    assert!(BlendState::ALPHA_BLENDING.color != additive.color);
}

#[test]
fn requested_limits_and_features_are_conservative() {
    assert_eq!(REQUIRED_FEATURES, wgpu::Features::empty());
    let adapter = wgpu::Limits {
        max_texture_dimension_2d: 4096,
        ..wgpu::Limits::downlevel_defaults()
    };
    let requested = downlevel_limits(&adapter);
    let expected = wgpu::Limits::downlevel_defaults().using_resolution(adapter);
    assert_eq!(requested, expected);
    assert_eq!(
        capabilities_from_limits(&requested),
        Capabilities {
            blends: BlendSupport::NORMAL_ADDITIVE,
            max_texture_dimension_2d: requested.max_texture_dimension_2d,
        }
    );
}
