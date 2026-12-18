//! Per-slot RGBA tint and opacity (schema v7).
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
//!
//! ## Two-color dark tint
//!
//! A slot may also carry an optional dark end, `Slot::dark_tint`, which turns
//! the tint into a two-color palette map. The renderer weights each source
//! pixel by the pixel's own straight RGB channels and interpolates between the
//! dark end, at the darkest source, and the light end (`Slot::tint`), at the
//! brightest:
//!
//! ```text
//! luma = 0.2126 * src_r + 0.7152 * src_g + 0.0722 * src_b   // clamped 0..=1
//! gain = dark + (light - dark) * luma                       // per channel
//! src_rgb'   = src_rgb * gain.rgb
//! src_alpha' = src_alpha * gain.a
//! ```
//!
//! The weight uses Rec. 709 coefficients on the stored, non-premultiplied
//! sRGB-encoded values, the same straight channel space the single tint already
//! multiplies in: the dark tint is a stylized palette map, not a physically
//! linear-light composite, so neither end is gamma-converted and both
//! interpolate channel-wise. Alpha follows the same weight, so a transparent
//! dark end fades shadows out while highlights keep the light alpha, and equal
//! ends reproduce the single-tint result exactly. A slot without a dark end is
//! absent from the serialized document and keeps the behavior above unchanged.

use serde::{Deserialize, Serialize};

use crate::document::Interpolation;
use crate::id::SlotId;

/// Rec. 709 luminance coefficients used by the two-color dark tint.
pub const TINT_LUMINANCE_R: f64 = 0.2126;
/// Rec. 709 luminance coefficient of the green channel.
pub const TINT_LUMINANCE_G: f64 = 0.7152;
/// Rec. 709 luminance coefficient of the blue channel.
pub const TINT_LUMINANCE_B: f64 = 0.0722;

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

    /// Luminance weight of a straight source color in the tint working space.
    ///
    /// Rec. 709 coefficients over the stored, non-premultiplied sRGB-encoded
    /// channels, clamped to `0..=1`, so a black source maps to the dark end and
    /// a white source maps to the light end.
    #[must_use]
    pub fn luma(&self) -> f64 {
        (TINT_LUMINANCE_R * self.r + TINT_LUMINANCE_G * self.g + TINT_LUMINANCE_B * self.b)
            .clamp(0.0, 1.0)
    }

    /// Two-color tint gain for one source pixel: the dark end at `luma = 0`,
    /// the light end at `luma = 1`, interpolated channel-wise in straight RGBA.
    ///
    /// The result is the multiplier applied to that pixel, so identical ends
    /// reproduce the single-tint result exactly.
    #[must_use]
    pub fn two_color(dark: Self, light: Self, source: Self) -> Self {
        dark.lerp(light, source.luma())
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

/// Which end of the two-color tint a keyed color track drives.
///
/// `Light` is the legacy RGBA multiplier and the default, so a track written
/// without a layer keeps its exact serialized bytes and meaning. A slot may
/// carry at most one track per layer. The variant names stay capitalized
/// because that is the spelling earlier documents already serialize; the
/// lowercase aliases let JSON commands accept `light` and `dark` too.
#[derive(Clone, Copy, Debug, Default, Hash, PartialEq, Eq, Serialize, Deserialize)]
pub enum SlotTintLayer {
    /// Light end of the palette map, applied to the brightest pixels.
    #[default]
    #[serde(alias = "light")]
    Light,
    /// Dark end of the palette map, applied to the darkest pixels.
    #[serde(alias = "dark")]
    Dark,
}

impl SlotTintLayer {
    /// Whether this is the light layer, which is stored by omission.
    #[must_use]
    pub const fn is_light(&self) -> bool {
        matches!(self, Self::Light)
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

/// Continuous tint track for one slot and one tint layer in a clip.
///
/// At most one track may exist per slot and layer in a clip. Keys are ordered
/// by strictly increasing `time_s` inside `0..=duration_s`, exactly like a
/// scalar or vector channel, and use the same segment interpolation modes.
/// The light layer samples the same way as the dark layer; only the end it
/// feeds differs. A slot without a light track keeps its `Slot::tint` for the
/// whole clip and a slot without a dark track keeps its `Slot::dark_tint`,
/// so adding a track never changes an unkeyed end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotColorTrack {
    pub slot: SlotId,
    /// Which tint end this track keys; omitted for the default light end.
    #[serde(default, skip_serializing_if = "SlotTintLayer::is_light")]
    pub layer: SlotTintLayer,
    #[serde(default)]
    pub keys: Vec<SlotColorKey>,
}
