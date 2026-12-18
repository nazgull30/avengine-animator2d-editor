//! Mapping onto the host's `wgpu =30.0.1` pin, without creating anything.
//!
//! Nothing here builds an instance, adapter, device, queue, surface, pipeline,
//! shader or texture. The host owns all of those; this module only states the
//! fixed-function blend state, the conservative limits and the capability set
//! the animator's draw list assumes.

use avengine_animator_schema::BlendMode;

use crate::{BlendSupport, Capabilities};

/// Features the animator's draw list needs: none.
pub const REQUIRED_FEATURES: wgpu::Features = wgpu::Features::empty();

/// Fixed-function blend state for a declared mode.
///
/// `normal` is `src_alpha, 1-src_alpha` for colour and `one, 1-src_alpha` for
/// alpha; `additive` is `src_alpha, one` for colour and `zero, one` for alpha so
/// added light never creates coverage. `multiply` and `screen` have no
/// reference-host state and return `None`.
#[must_use]
pub fn blend_state(mode: BlendMode) -> Option<wgpu::BlendState> {
    use wgpu::{BlendComponent, BlendFactor, BlendOperation, BlendState};
    let add = |src_factor, dst_factor| BlendComponent {
        src_factor,
        dst_factor,
        operation: BlendOperation::Add,
    };
    match mode {
        BlendMode::Normal => Some(BlendState {
            color: add(BlendFactor::SrcAlpha, BlendFactor::OneMinusSrcAlpha),
            alpha: add(BlendFactor::One, BlendFactor::OneMinusSrcAlpha),
        }),
        BlendMode::Additive => Some(BlendState {
            color: add(BlendFactor::SrcAlpha, BlendFactor::One),
            alpha: add(BlendFactor::Zero, BlendFactor::One),
        }),
        BlendMode::Multiply | BlendMode::Screen => None,
    }
}

/// The limits an adapter requests: downlevel defaults widened only by the
/// adapter's own resolution, exactly as the contract fixes.
#[must_use]
pub fn downlevel_limits(adapter: &wgpu::Limits) -> wgpu::Limits {
    wgpu::Limits::downlevel_defaults().using_resolution(adapter.clone())
}

/// Capabilities implied by the host's accepted limits.
#[must_use]
pub fn capabilities_from_limits(limits: &wgpu::Limits) -> Capabilities {
    Capabilities {
        blends: BlendSupport::NORMAL_ADDITIVE,
        max_texture_dimension_2d: limits.max_texture_dimension_2d,
    }
}
