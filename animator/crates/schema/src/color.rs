//! Per-slot RGBA tint and opacity (schema v6).
//!
//! A tint is a straight (non-premultiplied) RGBA multiplier applied to the
//! source pixels of one slot before compositing:
//!
//! ```text
//! src_rgb'   = src_rgb * tint.rgb
//! src_alpha' = src_alpha * tint.a
//! ```
//!
//! The multiplier is clamped channel-by-channel to `0..=1`. `r`, `g` and `b`
//! are independent color gains, so an image keeps its relative shading while
//! it is tinted, and `a` is an opacity multiplier. White with alpha 1 is the
//! identity, so a slot that omits the field draws exactly as before and a
//! document without any tint round-trips byte-compatibly. The tint is applied
//! in straight color before the renderer premultiplies, which keeps a
//! premultiplied pipeline consistent: `(src_rgb * tint.rgb) * (src_alpha *
//! tint.a)`. Per-slot blend modes are unchanged and compose with the tinted
//! straight source exactly as documented for [`BlendMode`](crate::BlendMode).

use serde::{Deserialize, Serialize};

use crate::document::Interpolation;
use crate::id::SlotId;

/// Straight RGBA multiplier applied to one slot's source pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotColor {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

impl SlotColor {
    /// The identity multiplier: white, fully opaque.
    pub const WHITE: Self = Self {
        r: 1.0,
        g: 1.0,
        b: 1.0,
        a: 1.0,
    };

    /// Fully transparent black, the multiplicative zero.
    pub const TRANSPARENT: Self = Self {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 0.0,
    };

    #[must_use]
    pub const fn new(r: f64, g: f64, b: f64, a: f64) -> Self {
        Self { r, g, b, a }
    }

    /// Whether this is the identity multiplier, which is stored by omission.
    #[must_use]
    pub fn is_white(&self) -> bool {
        *self == Self::WHITE
    }

    #[must_use]
    pub fn is_finite(&self) -> bool {
        self.r.is_finite() && self.g.is_finite() && self.b.is_finite() && self.a.is_finite()
    }

    /// Whether every channel lies inside the accepted `0..=1` range.
    #[must_use]
    pub fn is_unit_range(&self) -> bool {
        [self.r, self.g, self.b, self.a]
            .into_iter()
            .all(|channel| (0.0..=1.0).contains(&channel))
    }

    /// Channel-wise linear blend: `(1 - t) * self + t * other`, with `t` in
    /// `0..=1`. Stepped and eased interpolation both reduce to this once the
    /// segment parameter is resolved.
    #[must_use]
    pub fn lerp(self, other: Self, t: f64) -> Self {
        Self {
            r: self.r + (other.r - self.r) * t,
            g: self.g + (other.g - self.g) * t,
            b: self.b + (other.b - self.b) * t,
            a: self.a + (other.a - self.a) * t,
        }
    }

    /// Channel-wise addition of `weight` times the per-channel difference from
    /// `base`, used by additive clip mixing. The result is clamped to
    /// `0..=1`, matching the accepted tint range.
    #[must_use]
    pub fn add_delta_from(self, other: Self, base: Self, weight: f64) -> Self {
        let channel = |current: f64, next: f64, base: f64| {
            (current + weight * (next - base)).clamp(0.0, 1.0)
        };
        Self {
            r: channel(self.r, other.r, base.r),
            g: channel(self.g, other.g, base.g),
            b: channel(self.b, other.b, base.b),
            a: channel(self.a, other.a, base.a),
        }
    }
}

impl Default for SlotColor {
    fn default() -> Self {
        Self::WHITE
    }
}

/// One keyed slot tint at a clip-local time.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotColorKey {
    pub time_s: f64,
    pub color: SlotColor,
    #[serde(default)]
    pub interpolation: Interpolation,
}

/// Continuous tint track for one slot in one clip.
///
/// At most one track may exist per slot in a clip. Keys are ordered by
/// strictly increasing `time_s` inside `0..=duration_s`, exactly like a
/// scalar or vector channel, and use the same segment interpolation modes.
/// A slot without a track keeps its `Slot::tint` for the whole clip, so
/// adding a track never changes the static color of an unkeyed slot.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotColorTrack {
    pub slot: SlotId,
    #[serde(default)]
    pub keys: Vec<SlotColorKey>,
}
