//! CPU-only camera and coordinate transforms for the native draw list.
//!
//! The module fixes the axes and units a host maps through, so an adapter can
//! project, unproject, frame, zoom and pan without a device:
//!
//! | Space | Axes | Units | Origin |
//! | --- | --- | --- | --- |
//! | World / document | [`WORLD_X_AXIS`] right, [`WORLD_Y_AXIS`] up | rig units | rig origin |
//! | Attachment | [`ATTACHMENT_X_AXIS`], [`ATTACHMENT_Y_AXIS`], then the bone and pivot rotation | rig units | attachment pivot |
//! | Viewport | [`VIEWPORT_X_AXIS`] right, [`VIEWPORT_Y_AXIS`] down | physical framebuffer pixels | top-left |
//!
//! The world-to-viewport conversion is
//!
//! ```text
//! unit  = zoom * pixel_ratio                    # physical pixels per rig unit
//! axis  = (+unit, -unit)                        # one Y flip, overridable per axis
//! pixel = pivot_px + (world - origin) * axis
//! ```
//!
//! so the single Y flip the render contract allows lives here and nowhere
//! earlier in the pipeline. `zoom` is logical pixels per rig unit, `pixel_ratio`
//! is physical pixels per logical pixel, and `pivot` is a normalized viewport
//! anchor in `0..=1`. `origin` is the world point placed on that pivot, not the
//! viewport origin: a camera framed on a rig has its origin at the rig centre.
//!
//! Mirroring is explicit and independent per axis. The default `(false, false)`
//! is the presentation mapping above; `mirror_x` negates the viewport X
//! direction and `mirror_y` negates Y, which turns the world `+Y` up mapping
//! into down. [`Camera::presentation`] carries both mirrors as the
//! [`Presentation`]'s own axis signs, so a mirrored frame keeps the same
//! conversion path and the draw list keeps a positive quad instead of falling
//! back to a mesh.
//!
//! Attachment geometry is resolved before projection: one point is
//! `bone_world * T(pivot.offset) * R(pivot.rotation_rad) * local`, exactly the
//! matrix the runtime publishes in `attachment_world`. [`AttachmentAxes`]
//! keeps that matrix and exposes its origin and unit axes, and
//! [`Camera::project_attachment`] applies it in one step.
//!
//! Every constructor validates its inputs and returns a [`CameraError`], and
//! [`Camera::project`] / [`Camera::unproject`] return `None` rather than `NaN`
//! for a non-finite point. No `wgpu` type is involved.

use std::fmt;

use avengine_animator_runtime::Affine2;
use avengine_animator_schema::{Pivot, Vec2};

use crate::Presentation;

/// World-space `+X` direction: right, in rig units.
pub const WORLD_X_AXIS: Vec2 = Vec2::new(1.0, 0.0);
/// World-space `+Y` direction: up, in rig units.
pub const WORLD_Y_AXIS: Vec2 = Vec2::new(0.0, 1.0);

/// Attachment-local `+X` direction before the bone and pivot transform.
pub const ATTACHMENT_X_AXIS: Vec2 = WORLD_X_AXIS;
/// Attachment-local `+Y` direction before the bone and pivot transform.
pub const ATTACHMENT_Y_AXIS: Vec2 = WORLD_Y_AXIS;

/// Viewport `+X` direction: right, in physical pixels.
pub const VIEWPORT_X_AXIS: [f64; 2] = [1.0, 0.0];
/// Viewport `+Y` direction: down, in physical pixels.
pub const VIEWPORT_Y_AXIS: [f64; 2] = [0.0, 1.0];

/// Logical viewport size and its device pixel ratio.
///
/// The framebuffer is `width_px * pixel_ratio` by `height_px * pixel_ratio`
/// physical pixels. A ratio of `1.0` is the identity mapping; a matrix of
/// `2.0`, `1.5` or `2.625` is normal on a scaled display and is kept as `f64`
/// so no rounding happens before presentation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Viewport {
    width_px: f64,
    height_px: f64,
    pixel_ratio: f64,
}

impl Viewport {
    /// Build a viewport, rejecting a non-finite or non-positive size or ratio.
    ///
    /// # Errors
    ///
    /// [`CameraError::NonFiniteViewport`], [`CameraError::EmptyViewport`],
    /// [`CameraError::NonFinitePixelRatio`] or
    /// [`CameraError::NonPositivePixelRatio`].
    pub fn new(width_px: f64, height_px: f64, pixel_ratio: f64) -> Result<Self, CameraError> {
        if !width_px.is_finite() || !height_px.is_finite() {
            return Err(CameraError::NonFiniteViewport);
        }
        if width_px <= 0.0 || height_px <= 0.0 {
            return Err(CameraError::EmptyViewport);
        }
        if !pixel_ratio.is_finite() {
            return Err(CameraError::NonFinitePixelRatio);
        }
        if pixel_ratio <= 0.0 {
            return Err(CameraError::NonPositivePixelRatio);
        }
        Ok(Self {
            width_px,
            height_px,
            pixel_ratio,
        })
    }

    /// A `1x1` logical viewport at pixel ratio `1.0`, useful as a test base.
    #[must_use]
    pub const fn unit() -> Self {
        Self {
            width_px: 1.0,
            height_px: 1.0,
            pixel_ratio: 1.0,
        }
    }

    /// Logical width in pixels.
    #[must_use]
    pub const fn width_px(self) -> f64 {
        self.width_px
    }

    /// Logical height in pixels.
    #[must_use]
    pub const fn height_px(self) -> f64 {
        self.height_px
    }

    /// Physical pixels per logical pixel.
    #[must_use]
    pub const fn pixel_ratio(self) -> f64 {
        self.pixel_ratio
    }

    /// Physical framebuffer size `[width, height]`.
    #[must_use]
    pub fn framebuffer_size(self) -> [f64; 2] {
        [
            self.width_px * self.pixel_ratio,
            self.height_px * self.pixel_ratio,
        ]
    }
}

impl Default for Viewport {
    fn default() -> Self {
        Self::unit()
    }
}

/// One attachment's world matrix, origin and axes in document space.
///
/// The matrix is `bone_world * T(pivot.offset) * R(pivot.rotation_rad)`, the
/// same value the runtime publishes as `attachment_world`. A degenerate bone
/// or pivot (a zero determinant) is rejected, because its axes have no
/// direction and its inverse does not exist.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AttachmentAxes {
    to_document: Affine2,
}

impl AttachmentAxes {
    /// Resolve `bone_world * from_pivot(pivot)`, or `None` when non-finite or
    /// singular.
    #[must_use]
    pub fn from_bone(bone_world: Affine2, pivot: Pivot) -> Option<Self> {
        if !bone_world.is_finite() || !pivot.is_finite() {
            return None;
        }
        let to_document = bone_world.mul(Affine2::from_pivot(pivot));
        let determinant = to_document.m11 * to_document.m22 - to_document.m12 * to_document.m21;
        if !determinant.is_finite() || determinant == 0.0 {
            return None;
        }
        Some(Self { to_document })
    }

    /// The attachment-to-document matrix.
    #[must_use]
    pub const fn to_document(self) -> Affine2 {
        self.to_document
    }

    /// The attachment origin in document space.
    #[must_use]
    pub fn origin(self) -> Vec2 {
        self.to_document.transform_point(Vec2::ZERO)
    }

    /// The attachment-local `+X` direction in document space, normalized.
    #[must_use]
    pub fn x_axis(self) -> [f64; 2] {
        unit_axis(self.to_document.m11, self.to_document.m21)
    }

    /// The attachment-local `+Y` direction in document space, normalized.
    #[must_use]
    pub fn y_axis(self) -> [f64; 2] {
        unit_axis(self.to_document.m12, self.to_document.m22)
    }
}

/// CPU camera: world origin, normalized pivot, zoom, pixel ratio and mirroring.
///
/// The camera never owns a device, target or swapchain. It is pure `f64` math
/// so a host can project input events, debug overlays and draw-list geometry
/// with the same numbers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Camera {
    viewport: Viewport,
    origin: Vec2,
    pivot: [f64; 2],
    zoom: f64,
    mirror_x: bool,
    mirror_y: bool,
}

impl Camera {
    /// Build a camera whose world `origin` sits on the normalized `pivot`.
    ///
    /// `zoom` is logical pixels per rig unit and must be finite and positive.
    /// `pivot` must be finite and inside `0..=1` on both axes; a value outside
    /// the viewport is rejected instead of silently framing off-screen.
    ///
    /// # Errors
    ///
    /// [`CameraError::NonFiniteOrigin`], [`CameraError::NonFinitePivot`],
    /// [`CameraError::PivotOutOfRange`], [`CameraError::NonFiniteZoom`] or
    /// [`CameraError::NonPositiveZoom`].
    pub fn new(
        viewport: Viewport,
        origin: Vec2,
        pivot: [f64; 2],
        zoom: f64,
    ) -> Result<Self, CameraError> {
        if !origin.is_finite() {
            return Err(CameraError::NonFiniteOrigin);
        }
        if !pivot.iter().all(|value| value.is_finite()) {
            return Err(CameraError::NonFinitePivot);
        }
        if !(0.0..=1.0).contains(&pivot[0]) || !(0.0..=1.0).contains(&pivot[1]) {
            return Err(CameraError::PivotOutOfRange);
        }
        if !zoom.is_finite() {
            return Err(CameraError::NonFiniteZoom);
        }
        if zoom <= 0.0 {
            return Err(CameraError::NonPositiveZoom);
        }
        Ok(Self {
            viewport,
            origin,
            pivot,
            zoom,
            mirror_x: false,
            mirror_y: false,
        })
    }

    /// The fixed contain fit of `min..max` into the viewport.
    ///
    /// The zoom is the smaller of the two axis fits in logical pixels per rig
    /// unit, the origin is the bound centre and the pivot is `(0.5, 0.5)`.
    /// There is no padding, matching the contract's `contain` fit; a caller
    /// that wants padding shrinks its bounds first. One zero-width or
    /// zero-height extent is rejected rather than dividing by zero.
    ///
    /// # Errors
    ///
    /// [`CameraError::InvalidBounds`] for a non-finite or empty box, or any
    /// [`CameraError`] from [`Camera::new`].
    pub fn framed(min: Vec2, max: Vec2, viewport: Viewport) -> Result<Self, CameraError> {
        Self::framed_with(min, max, viewport, false, false)
    }

    /// [`Camera::framed`] with explicit mirroring for the two axes.
    ///
    /// # Errors
    ///
    /// As [`Camera::framed`].
    pub fn framed_with(
        min: Vec2,
        max: Vec2,
        viewport: Viewport,
        mirror_x: bool,
        mirror_y: bool,
    ) -> Result<Self, CameraError> {
        if !min.is_finite() || !max.is_finite() {
            return Err(CameraError::InvalidBounds);
        }
        let width = max.x - min.x;
        let height = max.y - min.y;
        if width <= 0.0 || height <= 0.0 {
            return Err(CameraError::InvalidBounds);
        }
        let zoom = (viewport.width_px() / width).min(viewport.height_px() / height);
        let origin = Vec2::new(min.x + width * 0.5, min.y + height * 0.5);
        Ok(Self::new(viewport, origin, [0.5, 0.5], zoom)?.with_mirroring(mirror_x, mirror_y))
    }

    /// The same camera with explicit mirroring; no other field changes.
    #[must_use]
    pub const fn with_mirroring(mut self, mirror_x: bool, mirror_y: bool) -> Self {
        self.mirror_x = mirror_x;
        self.mirror_y = mirror_y;
        self
    }

    /// The viewport this camera maps into.
    #[must_use]
    pub const fn viewport(self) -> Viewport {
        self.viewport
    }

    /// The world point placed on [`Camera::pivot`].
    #[must_use]
    pub const fn origin(self) -> Vec2 {
        self.origin
    }

    /// The normalized viewport anchor in `0..=1`.
    #[must_use]
    pub const fn pivot(self) -> [f64; 2] {
        self.pivot
    }

    /// Logical pixels per rig unit.
    #[must_use]
    pub const fn zoom(self) -> f64 {
        self.zoom
    }

    /// Whether the viewport X direction is mirrored.
    #[must_use]
    pub const fn mirror_x(self) -> bool {
        self.mirror_x
    }

    /// Whether the viewport Y direction is mirrored.
    #[must_use]
    pub const fn mirror_y(self) -> bool {
        self.mirror_y
    }

    /// The pivot in physical framebuffer pixels.
    #[must_use]
    pub fn pivot_px(self) -> [f64; 2] {
        let [width, height] = self.viewport.framebuffer_size();
        [self.pivot[0] * width, self.pivot[1] * height]
    }

    /// The signed physical pixels per rig unit on each viewport axis.
    #[must_use]
    pub fn axis_scale(self) -> [f64; 2] {
        let unit = self.zoom * self.viewport.pixel_ratio();
        [
            if self.mirror_x { -unit } else { unit },
            if self.mirror_y { unit } else { -unit },
        ]
    }

    /// World-to-viewport matrix in physical pixels.
    #[must_use]
    pub fn world_to_viewport(self) -> Affine2 {
        let [axis_x, axis_y] = self.axis_scale();
        let [pivot_x, pivot_y] = self.pivot_px();
        Affine2 {
            m11: axis_x,
            m12: 0.0,
            m21: 0.0,
            m22: axis_y,
            tx: pivot_x - self.origin.x * axis_x,
            ty: pivot_y - self.origin.y * axis_y,
        }
    }

    /// Viewport-to-world matrix, or `None` if the conversion is singular.
    #[must_use]
    pub fn viewport_to_world(self) -> Option<Affine2> {
        self.world_to_viewport().try_inverse()
    }

    /// Project one world point to physical framebuffer pixels.
    ///
    /// Returns `None` when the input or the result is not finite.
    #[must_use]
    pub fn project(self, world: Vec2) -> Option<[f64; 2]> {
        if !world.is_finite() {
            return None;
        }
        let point = self.world_to_viewport().transform_point(world);
        (point.is_finite()).then_some([point.x, point.y])
    }

    /// Project one world point to presentation pixels as `f32`.
    ///
    /// This is the same result as [`Camera::project`] rounded to `f32`, for a
    /// host that fills the draw-list instance layout directly.
    #[must_use]
    pub fn project_f32(self, world: Vec2) -> Option<[f32; 2]> {
        self.project(world)
            .map(|point| [point[0] as f32, point[1] as f32])
    }

    /// Unproject one physical framebuffer pixel back to world space.
    ///
    /// Returns `None` for a non-finite input or a singular conversion; a
    /// validated camera is never singular.
    #[must_use]
    pub fn unproject(self, pixel: [f64; 2]) -> Option<Vec2> {
        if !pixel.iter().all(|value| value.is_finite()) {
            return None;
        }
        let point = self
            .viewport_to_world()?
            .transform_point(Vec2::new(pixel[0], pixel[1]));
        point.is_finite().then_some(point)
    }

    /// Project one attachment-local point through its axes to pixels.
    #[must_use]
    pub fn project_attachment(self, axes: AttachmentAxes, local: Vec2) -> Option<[f64; 2]> {
        if !local.is_finite() {
            return None;
        }
        self.project(axes.to_document.transform_point(local))
    }

    /// The world X and Y axes as normalized viewport directions.
    ///
    /// The default camera returns `(1, 0)` and `(0, -1)`: world `+X` stays to
    /// the right and world `+Y` up becomes viewport down. Mirroring flips the
    /// corresponding component.
    #[must_use]
    pub fn world_axes_to_viewport(self) -> ([f64; 2], [f64; 2]) {
        let [axis_x, axis_y] = self.axis_scale();
        ([axis_x.signum(), 0.0], [0.0, axis_y.signum()])
    }

    /// One normalized direction from document space to viewport space.
    ///
    /// The matrix linear part is applied without translation and the result is
    /// normalized, so a rotated attachment axis can be compared directly with
    /// the viewport axes. Returns `None` for a zero or non-finite direction.
    #[must_use]
    pub fn direction_to_viewport(self, direction: Vec2) -> Option<[f64; 2]> {
        if !direction.is_finite() {
            return None;
        }
        let [axis_x, axis_y] = self.axis_scale();
        let x = direction.x * axis_x;
        let y = direction.y * axis_y;
        let length = x.hypot(y);
        (length.is_finite() && length > 0.0).then_some([x / length, y / length])
    }

    /// Pan by a physical-pixel delta, moving the drawn content with it.
    ///
    /// # Errors
    ///
    /// [`CameraError::NonFinitePan`] for a non-finite delta or a resulting
    /// non-finite origin.
    pub fn panned(mut self, delta_px: [f64; 2]) -> Result<Self, CameraError> {
        if !delta_px.iter().all(|value| value.is_finite()) {
            return Err(CameraError::NonFinitePan);
        }
        let [axis_x, axis_y] = self.axis_scale();
        self.origin = Vec2::new(
            self.origin.x - delta_px[0] / axis_x,
            self.origin.y - delta_px[1] / axis_y,
        );
        if !self.origin.is_finite() {
            return Err(CameraError::NonFinitePan);
        }
        Ok(self)
    }

    /// Zoom by `factor` about the pivot; the origin and pivot stay fixed.
    ///
    /// # Errors
    ///
    /// [`CameraError::InvalidZoomFactor`] for a non-finite, non-positive or
    /// overflowing factor.
    pub fn zoomed(self, factor: f64) -> Result<Self, CameraError> {
        self.zoom_about(self.pivot_px(), factor)
    }

    /// Zoom by `factor` while keeping the world point under `anchor_px` fixed.
    ///
    /// This is the wheel or pinch gesture a host applies at the pointer: the
    /// content under the pointer does not move.
    ///
    /// # Errors
    ///
    /// [`CameraError::NonFiniteAnchor`] for a non-finite anchor,
    /// [`CameraError::InvalidZoomFactor`] for a non-finite, non-positive or
    /// overflowing factor, or [`CameraError::NonFiniteOrigin`] if the resulting
    /// origin is not finite.
    pub fn zoom_about(mut self, anchor_px: [f64; 2], factor: f64) -> Result<Self, CameraError> {
        if !anchor_px.iter().all(|value| value.is_finite()) {
            return Err(CameraError::NonFiniteAnchor);
        }
        if !factor.is_finite() || factor <= 0.0 {
            return Err(CameraError::InvalidZoomFactor);
        }
        let anchor = Vec2::new(anchor_px[0], anchor_px[1]);
        let world = self
            .unproject(anchor_px)
            .ok_or(CameraError::NonFiniteAnchor)?;
        self.zoom *= factor;
        if !self.zoom.is_finite() || self.zoom <= 0.0 {
            return Err(CameraError::InvalidZoomFactor);
        }
        let [axis_x, axis_y] = self.axis_scale();
        let [pivot_x, pivot_y] = self.pivot_px();
        self.origin = Vec2::new(
            world.x - (anchor.x - pivot_x) / axis_x,
            world.y - (anchor.y - pivot_y) / axis_y,
        );
        if !self.origin.is_finite() {
            return Err(CameraError::NonFiniteOrigin);
        }
        Ok(self)
    }

    /// The equivalent [`Presentation`] for this camera, mirrored axes included.
    ///
    /// The presentation height is the physical framebuffer height, so the one
    /// Y flip uses framebuffer pixels. Per-axis mirroring is carried by the
    /// presentation's own axis signs, so `presentation().to_pixels` matches
    /// [`Camera::project`] for all four mirror combinations and a mirrored
    /// frame stays a positive quad list instead of needing the
    /// [`Camera::world_to_viewport`] matrix.
    #[must_use]
    pub fn presentation(self) -> Presentation {
        let [_, frame_height] = self.viewport.framebuffer_size();
        let unit = self.zoom * self.viewport.pixel_ratio();
        let [pivot_x, pivot_y] = self.pivot_px();
        let sign_x = if self.mirror_x { -1.0 } else { 1.0 };
        let sign_y = if self.mirror_y { -1.0 } else { 1.0 };
        Presentation::new(
            1.0,
            unit,
            [
                pivot_x - sign_x * self.origin.x * unit,
                frame_height - pivot_y - sign_y * self.origin.y * unit,
            ],
            frame_height,
        )
        .with_mirroring(self.mirror_x, self.mirror_y)
    }
}

/// Why a camera or viewport input was rejected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CameraError {
    /// A viewport width or height is not finite.
    NonFiniteViewport,
    /// A viewport width or height is zero or negative.
    EmptyViewport,
    /// The pixel ratio is not finite.
    NonFinitePixelRatio,
    /// The pixel ratio is zero or negative.
    NonPositivePixelRatio,
    /// The world origin is not finite.
    NonFiniteOrigin,
    /// A pivot component is not finite.
    NonFinitePivot,
    /// A pivot component is outside `0..=1`.
    PivotOutOfRange,
    /// The zoom is not finite.
    NonFiniteZoom,
    /// The zoom is zero or negative.
    NonPositiveZoom,
    /// A framing box is non-finite or has no positive extent.
    InvalidBounds,
    /// A zoom anchor is not finite.
    NonFiniteAnchor,
    /// A pan delta is not finite or would make the origin non-finite.
    NonFinitePan,
    /// A zoom factor is not finite, is not positive or overflows.
    InvalidZoomFactor,
}

impl fmt::Display for CameraError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFiniteViewport => write!(f, "viewport size must be finite"),
            Self::EmptyViewport => write!(f, "viewport size must be positive"),
            Self::NonFinitePixelRatio => write!(f, "pixel ratio must be finite"),
            Self::NonPositivePixelRatio => write!(f, "pixel ratio must be positive"),
            Self::NonFiniteOrigin => write!(f, "camera origin must be finite"),
            Self::NonFinitePivot => write!(f, "camera pivot must be finite"),
            Self::PivotOutOfRange => write!(f, "camera pivot must be inside 0..=1"),
            Self::NonFiniteZoom => write!(f, "camera zoom must be finite"),
            Self::NonPositiveZoom => write!(f, "camera zoom must be positive"),
            Self::InvalidBounds => write!(f, "framing bounds must be finite and positive"),
            Self::NonFiniteAnchor => write!(f, "zoom anchor must be finite"),
            Self::NonFinitePan => write!(f, "pan delta must be finite"),
            Self::InvalidZoomFactor => write!(f, "zoom factor must be finite and positive"),
        }
    }
}

impl std::error::Error for CameraError {}

fn unit_axis(x: f64, y: f64) -> [f64; 2] {
    let length = x.hypot(y);
    if length > 0.0 && length.is_finite() {
        [x / length, y / length]
    } else {
        [0.0, 0.0]
    }
}
