//! Optional `wgpu` mapping tests. Skipped unless the feature is enabled.

#![cfg(feature = "wgpu")]

use avengine_animator_render::{
    BASELINE_LIMITS, BlendSupport, Capabilities, REQUIRED_FEATURES, blend_state,
    capabilities_from_limits, downlevel_limits,
};
use avengine_animator_schema::BlendMode;

#[test]
fn blend_states_match_the_contract() {
    use wgpu::{BlendFactor, BlendOperation, BlendState};

    // The shaders output premultiplied colour, so every mode is one Add of
    // `src * src_factor + dst * dst_factor`.
    let normal = blend_state(BlendMode::Normal).expect("normal is implemented");
    assert_eq!(normal.color.src_factor, BlendFactor::One);
    assert_eq!(normal.color.dst_factor, BlendFactor::OneMinusSrcAlpha);
    assert_eq!(normal.alpha.src_factor, BlendFactor::One);
    assert_eq!(normal.alpha.dst_factor, BlendFactor::OneMinusSrcAlpha);

    let additive = blend_state(BlendMode::Additive).expect("additive is implemented");
    assert_eq!(additive.color.src_factor, BlendFactor::One);
    assert_eq!(additive.color.dst_factor, BlendFactor::One);
    assert_eq!(additive.alpha.src_factor, BlendFactor::Zero);
    assert_eq!(additive.alpha.dst_factor, BlendFactor::One);
    assert_eq!(additive.color.operation, BlendOperation::Add);

    let multiply = blend_state(BlendMode::Multiply).expect("multiply is implemented");
    assert_eq!(multiply.color.src_factor, BlendFactor::Dst);
    assert_eq!(multiply.color.dst_factor, BlendFactor::OneMinusSrcAlpha);
    assert_eq!(multiply.alpha.src_factor, BlendFactor::One);
    assert_eq!(multiply.alpha.dst_factor, BlendFactor::OneMinusSrcAlpha);

    let screen = blend_state(BlendMode::Screen).expect("screen is implemented");
    assert_eq!(screen.color.src_factor, BlendFactor::One);
    assert_eq!(screen.color.dst_factor, BlendFactor::OneMinusSrc);
    assert_eq!(screen.alpha.src_factor, BlendFactor::One);
    assert_eq!(screen.alpha.dst_factor, BlendFactor::OneMinusSrc);

    for state in [normal, additive, multiply, screen] {
        assert_eq!(state.color.operation, BlendOperation::Add);
        assert_eq!(state.alpha.operation, BlendOperation::Add);
    }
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
    let expected = BASELINE_LIMITS.using_resolution(adapter.clone());
    assert_eq!(requested, expected);
    assert_eq!(
        requested.max_texture_dimension_2d,
        adapter.max_texture_dimension_2d
    );
    assert_eq!(
        capabilities_from_limits(&requested),
        Capabilities {
            blends: BlendSupport::ALL,
            max_texture_dimension_2d: requested.max_texture_dimension_2d,
        }
    );
}
