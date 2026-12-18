//! Host-supplied RGBA8 textures, a shared asset atlas and cropped regions.
//!
//! The document names texture bytes but never reads or decodes them, so the
//! host decodes an image, hands this module a straight-alpha RGBA8 buffer and
//! keeps every file and network operation on its own side of the boundary.
//! Nothing here opens a path.
//!
//! The CPU half is always available and has no `wgpu` dependency:
//!
//! - [`TextureImage`] validates one host-supplied `Rgba8` image and samples it
//!   with clamp-to-edge bilinear filtering, in encoded or linear channel space;
//! - [`region_uv_rect`] and [`atlas_uv`] turn an attachment's
//!   `[x, y, width, height]` source-pixel region and its region-relative UV into
//!   atlas UV coordinates, so several cropped regions share one base image;
//! - [`TextureAtlas`] keeps one image per stable [`AssetId`] and reports a
//!   missing asset instead of substituting a placeholder.
//!
//! Upload never decodes sRGB: an image marked [`TextureColorSpace::Srgb`]
//! keeps its encoded bytes, because the animator blends in encoded channel
//! space. `sample_linear` exists for host diagnostics and is never used by the
//! upload path. The texture format is therefore always `Rgba8Unorm`, which is
//! deliberately separate from the target format: [`TargetFormat`] still
//! rejects an sRGB target.
//!
//! With the `wgpu` feature, [`GpuAtlas`](crate::GpuAtlas) uploads each image
//! once per asset id to a host-owned device and releases it on request. It
//! creates no device, queue, pipeline or bind group.
//!
//! [`TargetFormat`]: crate::TargetFormat

use std::collections::BTreeMap;
use std::fmt;

use avengine_animator_schema::AssetId;

use crate::DrawList;

/// Largest texture dimension an upload may use.
///
/// This mirrors the host resolver's `MAX_RESOURCE_DIMENSION` so the animator
/// rejects an oversized image before a device raises a validation error.
pub const MAX_TEXTURE_DIMENSION: u32 = 2048;

/// Bytes per texel in the only upload layout this module accepts.
pub const RGBA8_TEXEL_BYTES: usize = 4;

/// Channel space the host's RGBA8 bytes are already in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureColorSpace {
    /// sRGB-encoded bytes, as a decoded PNG or WebP delivers them.
    ///
    /// Upload and sampling keep the encoded values; nothing is decoded.
    Srgb,
    /// Linear bytes, for a host that already decoded its image.
    Linear,
}

/// One validated host-supplied straight-alpha RGBA8 image.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextureImage {
    asset: AssetId,
    width: u32,
    height: u32,
    color_space: TextureColorSpace,
    rgba: Vec<u8>,
}

impl TextureImage {
    /// Validate and take ownership of one decoded RGBA8 image.
    ///
    /// # Errors
    ///
    /// Returns [`TextureError::ZeroDimension`] for a zero width or height,
    /// [`TextureError::DimensionTooLarge`] above [`MAX_TEXTURE_DIMENSION`], and
    /// [`TextureError::ByteLength`] when the buffer is not exactly
    /// `width * height * 4` bytes.
    pub fn from_rgba8(
        asset: impl Into<AssetId>,
        width: u32,
        height: u32,
        color_space: TextureColorSpace,
        rgba: Vec<u8>,
    ) -> Result<Self, TextureError> {
        if width == 0 || height == 0 {
            return Err(TextureError::ZeroDimension { width, height });
        }
        if width > MAX_TEXTURE_DIMENSION || height > MAX_TEXTURE_DIMENSION {
            return Err(TextureError::DimensionTooLarge {
                width,
                height,
                limit: MAX_TEXTURE_DIMENSION,
            });
        }
        let expected = width as usize * height as usize * RGBA8_TEXEL_BYTES;
        if rgba.len() != expected {
            return Err(TextureError::ByteLength {
                expected,
                actual: rgba.len(),
            });
        }
        Ok(Self {
            asset: asset.into(),
            width,
            height,
            color_space,
            rgba,
        })
    }

    /// Stable document asset id this image belongs to.
    #[must_use]
    pub const fn asset(&self) -> &AssetId {
        &self.asset
    }

    /// Image width in source pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.width
    }

    /// Image height in source pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.height
    }

    /// Source channel space of the bytes, unchanged by this module.
    #[must_use]
    pub const fn color_space(&self) -> TextureColorSpace {
        self.color_space
    }

    /// The straight-alpha RGBA8 bytes, exactly as the host supplied them.
    #[must_use]
    pub fn rgba(&self) -> &[u8] {
        &self.rgba
    }

    /// Size in source pixels as `[width, height]`.
    #[must_use]
    pub const fn size(&self) -> [u32; 2] {
        [self.width, self.height]
    }

    /// One texel, with `x` and `y` clamped to the image edges.
    ///
    /// Clamping rather than wrapping is the contract's `clamp-to-edge`
    /// addressing and keeps every out-of-range read on the border texel.
    #[must_use]
    pub fn texel(&self, x: u32, y: u32) -> [u8; 4] {
        let x = x.min(self.width - 1);
        let y = y.min(self.height - 1);
        let offset = (y as usize * self.width as usize + x as usize) * RGBA8_TEXEL_BYTES;
        [
            self.rgba[offset],
            self.rgba[offset + 1],
            self.rgba[offset + 2],
            self.rgba[offset + 3],
        ]
    }

    /// Clamp-to-edge bilinear sample in encoded channel space.
    ///
    /// `uv` is normalized within the whole image, Y down. Values outside
    /// `0..=1` clamp to the border texel instead of repeating, and an
    /// out-of-range or non-finite coordinate never panics. The result is
    /// straight alpha in `0..=1`; the caller premultiplies before blending.
    #[must_use]
    pub fn sample_encoded(&self, uv: [f32; 2]) -> [f32; 4] {
        let (taps, weights) = bilinear_taps(uv, self.size());
        let mut result = [0.0_f32; 4];
        for ((x, y), weight) in taps.into_iter().zip(weights) {
            if weight == 0.0 {
                continue;
            }
            let texel = self.texel(x, y);
            for channel in 0..4 {
                result[channel] += f32::from(texel[channel]) / 255.0 * weight;
            }
        }
        result
    }

    /// Clamp-to-edge bilinear sample with the same taps, decoded to linear.
    ///
    /// This is diagnostics only: upload and the animator's blend formulas stay
    /// in encoded space. An image already marked [`TextureColorSpace::Linear`]
    /// is returned as stored, so this function never guesses the source space.
    #[must_use]
    pub fn sample_linear(&self, uv: [f32; 2]) -> [f32; 4] {
        let (taps, weights) = bilinear_taps(uv, self.size());
        let mut result = [0.0_f32; 4];
        for ((x, y), weight) in taps.into_iter().zip(weights) {
            if weight == 0.0 {
                continue;
            }
            let texel = self.texel(x, y);
            for channel in 0..3 {
                let encoded = f32::from(texel[channel]) / 255.0;
                result[channel] += match self.color_space {
                    TextureColorSpace::Srgb => srgb_to_linear(encoded),
                    TextureColorSpace::Linear => encoded,
                } * weight;
            }
            result[3] += f32::from(texel[3]) / 255.0 * weight;
        }
        result
    }

    /// Sample one optional source-pixel region with a region-relative UV.
    ///
    /// `region` is the attachment's `[x, y, width, height]` in source pixels;
    /// `uv` is normalized within that region, as the draw list stores it.
    ///
    /// # Errors
    ///
    /// Returns [`RegionError`] for a zero-size or out-of-image region, or a
    /// non-finite or out-of-range region-relative UV.
    pub fn sample_region_encoded(
        &self,
        region: Option<[u16; 4]>,
        uv: [f32; 2],
    ) -> Result<[f32; 4], RegionError> {
        let atlas_uv = atlas_uv(region, self.size(), uv)?;
        Ok(self.sample_encoded(atlas_uv))
    }
}

/// One source-pixel region of a shared texture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextureRegion {
    /// Stable document asset id.
    pub asset: AssetId,
    /// Source-pixel rectangle `[x, y, width, height]`.
    pub rect: [u16; 4],
}

impl TextureRegion {
    /// A region covering the whole image.
    #[must_use]
    pub fn whole(image: &TextureImage) -> Self {
        Self {
            asset: image.asset.clone(),
            rect: [0, 0, image.width as u16, image.height as u16],
        }
    }

    /// A cropped region, validated against the image size.
    ///
    /// # Errors
    ///
    /// Returns [`RegionError`] for a zero width or height or a rectangle that
    /// leaves the image.
    pub fn cropped(image: &TextureImage, rect: [u16; 4]) -> Result<Self, RegionError> {
        region_uv_rect(Some(rect), image.size())?;
        Ok(Self {
            asset: image.asset.clone(),
            rect,
        })
    }

    /// Normalized `[u0, v0, u1, v1]` rectangle inside the base image.
    #[must_use]
    pub fn uv_rect(&self, image: &TextureImage) -> [f32; 4] {
        let [width, height] = image.size();
        let [x, y, w, h] = self.rect;
        let (x, y, w, h) = (u32::from(x), u32::from(y), u32::from(w), u32::from(h));
        [
            x as f32 / width as f32,
            y as f32 / height as f32,
            (x + w) as f32 / width as f32,
            (y + h) as f32 / height as f32,
        ]
    }

    /// Map one region-relative UV to a base-image UV.
    ///
    /// # Errors
    ///
    /// Returns [`RegionError`] when the UV is not finite or leaves `0..=1`.
    pub fn atlas_uv(&self, image: &TextureImage, uv: [f32; 2]) -> Result<[f32; 2], RegionError> {
        atlas_uv(Some(self.rect), image.size(), uv)
    }
}

/// Convert an attachment's optional source-pixel region into a normalized
/// `[u0, v0, u1, v1]` rectangle within the base image.
///
/// # Errors
///
/// Returns [`RegionError::ZeroSize`] for a region with no width or height and
/// [`RegionError::OutOfBounds`] when `x + width` or `y + height` exceeds the
/// image, so a cropped draw can never sample a different asset by accident.
pub fn region_uv_rect(region: Option<[u16; 4]>, size: [u32; 2]) -> Result<[f32; 4], RegionError> {
    let [width, height] = size;
    let Some([x, y, w, h]) = region else {
        return Ok([0.0, 0.0, 1.0, 1.0]);
    };
    let (x, y, w, h) = (u32::from(x), u32::from(y), u32::from(w), u32::from(h));
    if w == 0 || h == 0 {
        return Err(RegionError::ZeroSize {
            region: [x, y, w, h],
        });
    }
    if x + w > width || y + h > height {
        return Err(RegionError::OutOfBounds {
            region: [x, y, w, h],
            size,
        });
    }
    Ok([
        x as f32 / width as f32,
        y as f32 / height as f32,
        (x + w) as f32 / width as f32,
        (y + h) as f32 / height as f32,
    ])
}

/// Map a region-relative UV to a base-image UV through `region`.
///
/// # Errors
///
/// Returns [`RegionError`] for an invalid region, or a non-finite UV or one
/// outside `0..=1`.
pub fn atlas_uv(
    region: Option<[u16; 4]>,
    size: [u32; 2],
    uv: [f32; 2],
) -> Result<[f32; 2], RegionError> {
    let rect = region_uv_rect(region, size)?;
    if !uv.iter().all(|value| value.is_finite()) {
        return Err(RegionError::NonFiniteUv { uv });
    }
    if !(0.0..=1.0).contains(&uv[0]) || !(0.0..=1.0).contains(&uv[1]) {
        return Err(RegionError::UvOutOfRange { uv });
    }
    Ok([
        rect[0] + uv[0] * (rect[2] - rect[0]),
        rect[1] + uv[1] * (rect[3] - rect[1]),
    ])
}

/// One image per stable asset id, shared by every region that references it.
#[derive(Clone, Debug, Default)]
pub struct TextureAtlas {
    images: BTreeMap<AssetId, TextureImage>,
}

impl TextureAtlas {
    /// An empty atlas.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of stored images, one per asset id.
    #[must_use]
    pub fn len(&self) -> usize {
        self.images.len()
    }

    /// Whether no image is stored.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.images.is_empty()
    }

    /// Store an image, returning the previous one for the same asset id.
    ///
    /// A second image for one asset id replaces the first and leaves every
    /// region that names that asset pointing at the new bytes, which is what a
    /// hot-reloaded project expects.
    pub fn insert(&mut self, image: TextureImage) -> Option<TextureImage> {
        self.images.insert(image.asset.clone(), image)
    }

    /// The image for an asset id, if the host supplied one.
    #[must_use]
    pub fn get(&self, asset: &AssetId) -> Option<&TextureImage> {
        self.images.get(asset)
    }

    /// The image for an asset id, or a missing-asset error.
    ///
    /// # Errors
    ///
    /// Returns [`TextureError::MissingAsset`] instead of a placeholder image,
    /// so the caller can choose to skip the draw.
    pub fn require(&self, asset: &AssetId) -> Result<&TextureImage, TextureError> {
        self.images
            .get(asset)
            .ok_or_else(|| TextureError::MissingAsset {
                asset: asset.clone(),
            })
    }

    /// Remove and release one image.
    pub fn remove(&mut self, asset: &AssetId) -> Option<TextureImage> {
        self.images.remove(asset)
    }

    /// Sample one region of one asset with a region-relative UV.
    ///
    /// # Errors
    ///
    /// Returns [`TextureError::MissingAsset`] when the host supplied no image
    /// for the asset, or [`TextureError::Region`] for invalid region math.
    pub fn sample(
        &self,
        asset: &AssetId,
        region: Option<[u16; 4]>,
        uv: [f32; 2],
    ) -> Result<[f32; 4], TextureError> {
        let image = self.require(asset)?;
        Ok(image.sample_region_encoded(region, uv)?)
    }

    /// Asset ids a draw list references but this atlas does not hold.
    ///
    /// The result keeps draw order and lists each missing asset once. A host
    /// can skip exactly those items and draw the rest.
    #[must_use]
    pub fn missing_assets(&self, list: &DrawList) -> Vec<AssetId> {
        let mut missing: Vec<AssetId> = Vec::new();
        for item in &list.items {
            let Some(texture) = &item.texture else {
                continue;
            };
            if !self.images.contains_key(&texture.asset) && !missing.contains(&texture.asset) {
                missing.push(texture.asset.clone());
            }
        }
        missing
    }
}

/// Bilinear taps and weights for a clamp-to-edge sample.
///
/// The four taps are the clamped `(x, y)` pairs in `[top-left, top-right,
/// bottom-left, bottom-right]` order. Coordinates are offset by half a texel so
/// a UV of `0` and a UV of `1` both land exactly on the border texel, matching
/// GPU linear filtering with `ClampToEdge`.
fn bilinear_taps(uv: [f32; 2], size: [u32; 2]) -> ([(u32, u32); 4], [f32; 4]) {
    let [width, height] = size;
    let last_x = width - 1;
    let last_y = height - 1;
    let (u, v) = if uv.iter().all(|value| value.is_finite()) {
        (uv[0], uv[1])
    } else {
        (0.0, 0.0)
    };
    let x = u * width as f32 - 0.5;
    let y = v * height as f32 - 0.5;
    let x0 = x.floor();
    let y0 = y.floor();
    let tx = x - x0;
    let ty = y - y0;
    let clamp_x = |value: f32| (value.max(0.0) as u32).min(last_x);
    let clamp_y = |value: f32| (value.max(0.0) as u32).min(last_y);
    let left = clamp_x(x0);
    let right = clamp_x(x0 + 1.0);
    let top = clamp_y(y0);
    let bottom = clamp_y(y0 + 1.0);
    (
        [(left, top), (right, top), (left, bottom), (right, bottom)],
        [
            (1.0 - tx) * (1.0 - ty),
            tx * (1.0 - ty),
            (1.0 - tx) * ty,
            tx * ty,
        ],
    )
}

/// Decode one sRGB-encoded `0..=1` channel to linear `0..=1`.
#[must_use]
pub fn srgb_to_linear(encoded: f32) -> f32 {
    if encoded <= 0.040_45 {
        encoded / 12.92
    } else {
        ((encoded + 0.055) / 1.055).powf(2.4)
    }
}

/// Premultiply a straight-alpha RGBA colour, as a renderer must before
/// blending with the contract's `One`/`OneMinusSrcAlpha` state.
///
/// This never divides by alpha back to straight: a fully transparent texel
/// keeps its straight RGB here and contributes nothing after premultiplication.
#[must_use]
pub fn premultiply(rgba: [f32; 4]) -> [f32; 4] {
    [
        rgba[0] * rgba[3],
        rgba[1] * rgba[3],
        rgba[2] * rgba[3],
        rgba[3],
    ]
}

/// Why an image buffer was rejected before it reached a device.
#[derive(Clone, Debug, PartialEq)]
pub enum TextureError {
    /// Width or height is zero.
    ZeroDimension {
        /// Supplied width.
        width: u32,
        /// Supplied height.
        height: u32,
    },
    /// Width or height exceeds [`MAX_TEXTURE_DIMENSION`].
    DimensionTooLarge {
        /// Supplied width.
        width: u32,
        /// Supplied height.
        height: u32,
        /// Accepted limit per dimension.
        limit: u32,
    },
    /// The buffer is not `width * height * 4` bytes.
    ByteLength {
        /// Required byte length.
        expected: usize,
        /// Supplied byte length.
        actual: usize,
    },
    /// The host supplied no image for a referenced asset.
    MissingAsset {
        /// Asset the frame references.
        asset: AssetId,
    },
    /// A cropped region or its UV is invalid.
    Region(RegionError),
}

impl fmt::Display for TextureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroDimension { width, height } => {
                write!(
                    f,
                    "texture is {width}x{height}; both dimensions must be non-zero"
                )
            }
            Self::DimensionTooLarge {
                width,
                height,
                limit,
            } => write!(
                f,
                "texture is {width}x{height}; the host limit is {limit} per dimension"
            ),
            Self::ByteLength { expected, actual } => {
                write!(f, "texture needs {expected} RGBA8 bytes but got {actual}")
            }
            Self::MissingAsset { asset } => {
                write!(f, "no host image was supplied for asset {asset}")
            }
            Self::Region(error) => write!(f, "invalid texture region: {error}"),
        }
    }
}

impl std::error::Error for TextureError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Region(error) => Some(error),
            _ => None,
        }
    }
}

impl From<RegionError> for TextureError {
    fn from(error: RegionError) -> Self {
        Self::Region(error)
    }
}

/// Why a cropped region or its UV does not map into the base image.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum RegionError {
    /// The region has no width or height.
    ZeroSize {
        /// Rejected `[x, y, width, height]`.
        region: [u32; 4],
    },
    /// The region leaves the image.
    OutOfBounds {
        /// Rejected `[x, y, width, height]`.
        region: [u32; 4],
        /// Image `[width, height]`.
        size: [u32; 2],
    },
    /// A region-relative UV is not finite.
    NonFiniteUv {
        /// Rejected UV.
        uv: [f32; 2],
    },
    /// A region-relative UV is outside `0..=1`.
    UvOutOfRange {
        /// Rejected UV.
        uv: [f32; 2],
    },
}

impl fmt::Display for RegionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroSize { region } => {
                write!(f, "region {region:?} has no area")
            }
            Self::OutOfBounds { region, size } => {
                write!(f, "region {region:?} leaves image {size:?}")
            }
            Self::NonFiniteUv { uv } => write!(f, "region-relative UV {uv:?} is not finite"),
            Self::UvOutOfRange { uv } => {
                write!(f, "region-relative UV {uv:?} is outside 0..=1")
            }
        }
    }
}

impl std::error::Error for RegionError {}
