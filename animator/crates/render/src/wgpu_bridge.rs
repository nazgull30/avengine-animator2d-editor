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
/// Both reference shaders multiply the sampled texel by the draw's straight
/// RGBA tint once and output premultiplied colour (`rgb * alpha`, `alpha`), as
/// the document formulas premultiply before compositing. Every mode below is
/// then one fixed-function `Add` of `src * src_factor + dst * dst_factor`, with
/// no per-mode shader:
///
/// - `normal`: `one, 1-src_alpha` colour and alpha (source-over);
/// - `additive`: `one, one` colour and `zero, one` alpha, so added light never
///   creates coverage and the destination alpha is kept;
/// - `multiply`: `dst, 1-src_alpha` colour and `one, 1-src_alpha` alpha, which
///   evaluates `dst * (src * alpha + 1 - alpha)`;
/// - `screen`: `one, 1-src` colour and `one, 1-src` alpha, which evaluates
///   `1 - (1 - dst) * (1 - src * alpha)`.
///
/// `multiply` and `screen` need no reference-host state any more, because the
/// per-channel `dst` and `1-src` factors express both formulas exactly. The
/// premultiplied output is what the schema formulas and the contract already
/// require, so no mode returns `None`.
#[must_use]
pub fn blend_state(mode: BlendMode) -> Option<wgpu::BlendState> {
    use wgpu::{BlendComponent, BlendFactor, BlendOperation, BlendState};
    let add = |src_factor, dst_factor| BlendComponent {
        src_factor,
        dst_factor,
        operation: BlendOperation::Add,
    };
    let source_over = BlendState {
        color: add(BlendFactor::One, BlendFactor::OneMinusSrcAlpha),
        alpha: add(BlendFactor::One, BlendFactor::OneMinusSrcAlpha),
    };
    Some(match mode {
        BlendMode::Normal => source_over,
        BlendMode::Additive => BlendState {
            color: add(BlendFactor::One, BlendFactor::One),
            alpha: add(BlendFactor::Zero, BlendFactor::One),
        },
        BlendMode::Multiply => BlendState {
            color: add(BlendFactor::Dst, BlendFactor::OneMinusSrcAlpha),
            alpha: add(BlendFactor::One, BlendFactor::OneMinusSrcAlpha),
        },
        BlendMode::Screen => BlendState {
            color: add(BlendFactor::One, BlendFactor::OneMinusSrc),
            alpha: add(BlendFactor::One, BlendFactor::OneMinusSrc),
        },
    })
}

/// The limits an adapter requests: downlevel defaults widened only by the
/// adapter's own resolution, exactly as the contract fixes.
#[must_use]
pub fn downlevel_limits(adapter: &wgpu::Limits) -> wgpu::Limits {
    wgpu::Limits::downlevel_defaults().using_resolution(adapter.clone())
}

/// Capabilities implied by the host's accepted limits.
///
/// Every schema blend mode is declared, because [`blend_state`] maps all four
/// onto fixed-function state; only the texture dimension follows the device.
#[must_use]
pub fn capabilities_from_limits(limits: &wgpu::Limits) -> Capabilities {
    Capabilities {
        blends: BlendSupport::ALL,
        max_texture_dimension_2d: limits.max_texture_dimension_2d,
    }
}
