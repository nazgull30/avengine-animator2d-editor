//! Geometry and unit types shared by the animator contract.

use serde::{Deserialize, Serialize};

/// A 2D vector in rig units or a normalized parameter pair depending on use.
///
/// Document space is right-handed with +X right and +Y up. Lengths are rig
/// units; `Units::pixels_per_unit` maps one rig unit to presentation pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vec2 {
    pub x: f64,
    pub y: f64,
}

impl Vec2 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0 };

    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }

    /// Whether both components are exactly zero, so a serialized identity
    /// component can be omitted.
    #[must_use]
    pub fn is_zero(&self) -> bool {
        self.x == 0.0 && self.y == 0.0
    }
}

impl Default for Vec2 {
    fn default() -> Self {
        Self::ZERO
    }
}

/// A local 2D transform with the fixed composition order `T * R * Sh * S`.
///
/// A point is scaled, then sheared, then rotated, then translated:
///
/// ```text
/// p' = T * R * [[1, shear.x], [shear.y, 1]] * S * p
/// ```
///
/// `translation` is in rig units relative to the parent (or document space for
/// a skeleton root), `rotation_rad` is in radians counter-clockwise, and
/// `scale` is dimensionless. `shear` is dimensionless too and acts on the
/// already scaled local axes, before the rotation: `shear.x` displaces a point
/// along scaled local +X by `shear.x` times its scaled local Y, and `shear.y`
/// displaces it along scaled local +Y by `shear.y` times its scaled local X.
/// Zero shear (both components) is the identity slant, the composition order
/// every legacy document already means, and the value omitted from
/// serialization so such documents keep their exact bytes.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transform2d {
    pub translation: Vec2,
    pub rotation_rad: f64,
    pub scale: Vec2,
    #[serde(default, skip_serializing_if = "Vec2::is_zero")]
    pub shear: Vec2,
}

impl Transform2d {
    pub const IDENTITY: Self = Self {
        translation: Vec2::ZERO,
        rotation_rad: 0.0,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    };

    #[must_use]
    pub fn is_finite(self) -> bool {
        self.translation.is_finite()
            && self.rotation_rad.is_finite()
            && self.scale.is_finite()
            && self.shear.is_finite()
    }
}

impl Default for Transform2d {
    fn default() -> Self {
        Self::IDENTITY
    }
}

/// Attachment pivot: a slot-local offset and rotation applied around the
/// attachment origin before the slot bone transform.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pivot {
    pub offset: Vec2,
    pub rotation_rad: f64,
}

impl Pivot {
    pub const ZERO: Self = Self {
        offset: Vec2::ZERO,
        rotation_rad: 0.0,
    };

    #[must_use]
    pub fn is_finite(self) -> bool {
        self.offset.is_finite() && self.rotation_rad.is_finite()
    }
}

impl Default for Pivot {
    fn default() -> Self {
        Self::ZERO
    }
}

/// Document unit declaration.
///
/// All geometry and translation values are in rig units. Presentation divides
/// or multiplies by `pixels_per_unit`; time is always seconds and angles are
/// always radians.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Units {
    pub pixels_per_unit: f64,
}

impl Default for Units {
    fn default() -> Self {
        Self {
            pixels_per_unit: 1.0,
        }
    }
}
