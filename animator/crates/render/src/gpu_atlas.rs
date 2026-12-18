//! `wgpu` upload for host-supplied textures, gated behind the `wgpu` feature.
//!
//! [`GpuAtlas`] borrows a host-owned [`Device`] and [`Queue`] and creates one
//! texture per stable asset id. It creates no device, queue, pipeline, bind
//! group or sampler; a host builds its own bind group from [`GpuTexture::view`]
//! and [`sampler_descriptor`], and may drop the atlas to release every texture.
//! [`GpuAtlas::replace`] swaps an edited image under its id, [`GpuAtlas::retain`]
//! evicts ids a project no longer names and [`GpuAtlas::clear`] releases all of
//! them; [`RenderResources`](crate::RenderResources) bundles those with the
//! device-generation invalidation a recreated device needs.
//!
//! Every upload uses [`UPLOAD_FORMAT`], which is `Rgba8Unorm` for both encoded
//! sRGB bytes and linear bytes. Upload never decodes or re-encodes a channel,
//! because the animator blends in encoded space, and it is deliberately
//! separate from the render target format [`TargetFormat`], which still rejects
//! an sRGB target. A host must not substitute `Rgba8UnormSrgb` here: that would
//! decode on sample and change alpha-edge values.
//!
//! [`TargetFormat`]: crate::TargetFormat

use std::collections::{BTreeMap, BTreeSet};

use wgpu::{
    AddressMode, Device, Extent3d, FilterMode, MipmapFilterMode, Queue, Sampler, SamplerDescriptor,
    TexelCopyTextureInfo, Texture, TextureDescriptor, TextureDimension, TextureFormat,
    TextureUsages, TextureView, TextureViewDescriptor,
};

use avengine_animator_schema::AssetId;

use super::{TextureColorSpace, TextureError, TextureImage};

/// Format every animator texture upload uses.
///
/// `Rgba8Unorm` keeps the host's encoded channels untouched; it is not the
/// sRGB variant and not the target format.
pub const UPLOAD_FORMAT: TextureFormat = TextureFormat::Rgba8Unorm;

/// Usages an animator texture is created with: sampled and written once.
pub const UPLOAD_USAGE: TextureUsages =
    TextureUsages::TEXTURE_BINDING.union(TextureUsages::COPY_DST);

/// The upload format for a given source channel space.
///
/// Both spaces stay `Rgba8Unorm`: the color space describes the bytes, not a
/// format conversion, and this function exists so that distinction is explicit
/// at call sites and in tests.
#[must_use]
pub const fn upload_format(_color_space: TextureColorSpace) -> TextureFormat {
    UPLOAD_FORMAT
}

/// A sampler descriptor matching the contract: linear filtering, no mips and
/// `ClampToEdge` on every axis, so an out-of-region read repeats the border
/// texel instead of wrapping into a neighbouring region.
#[must_use]
pub const fn sampler_descriptor() -> SamplerDescriptor<'static> {
    SamplerDescriptor {
        label: Some("animator texture sampler"),
        address_mode_u: AddressMode::ClampToEdge,
        address_mode_v: AddressMode::ClampToEdge,
        address_mode_w: AddressMode::ClampToEdge,
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Nearest,
        lod_min_clamp: 0.0,
        lod_max_clamp: 0.0,
        compare: None,
        anisotropy_clamp: 1,
        border_color: None,
    }
}

/// One texture uploaded for a stable asset id.
pub struct GpuTexture {
    color_space: TextureColorSpace,
    texture: Texture,
    view: TextureView,
}

impl GpuTexture {
    /// Source channel space of the uploaded bytes.
    #[must_use]
    pub const fn color_space(&self) -> TextureColorSpace {
        self.color_space
    }

    /// Texture size in source pixels.
    #[must_use]
    pub fn size(&self) -> [u32; 2] {
        [self.texture.width(), self.texture.height()]
    }

    /// The uploaded texture, for a host that owns its staging or views.
    #[must_use]
    pub const fn texture(&self) -> &Texture {
        &self.texture
    }

    /// A view a host bind group can sample.
    #[must_use]
    pub const fn view(&self) -> &TextureView {
        &self.view
    }
}

impl std::fmt::Debug for GpuTexture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GpuTexture")
            .field("color_space", &self.color_space)
            .field("size", &self.size())
            .finish_non_exhaustive()
    }
}

/// One uploaded texture per asset id, shared by every region of that asset.
///
/// Upload happens once per stable asset id: [`GpuAtlas::ensure`] returns the
/// existing entry for a second call, so two attachments that crop different
/// regions of one image upload one texture. [`GpuAtlas::remove`] drops the
/// texture and its view.
#[derive(Debug, Default)]
pub struct GpuAtlas {
    entries: BTreeMap<AssetId, GpuTexture>,
}

impl GpuAtlas {
    /// An empty atlas.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of uploaded textures, one per asset id.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether nothing is uploaded.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Upload an image once per asset id.
    ///
    /// Returns the entry and whether this call created it. A second image for
    /// an already uploaded asset id is ignored rather than re-uploaded, because
    /// a frame must sample one stable image per asset; call
    /// [`GpuAtlas::replace`] to upload edited bytes under the same id.
    ///
    /// Only `Device::create_texture` and `Queue::write_texture` are called.
    pub fn ensure(
        &mut self,
        device: &Device,
        queue: &Queue,
        image: &TextureImage,
    ) -> (&GpuTexture, bool) {
        let inserted = !self.entries.contains_key(image.asset());
        if inserted {
            let entry = upload(device, queue, image);
            self.entries.insert(image.asset().clone(), entry);
        }
        let entry = self
            .entries
            .get(image.asset())
            .expect("entry was inserted above");
        (entry, inserted)
    }

    /// Replace the texture of an asset id, keeping one texture per id.
    ///
    /// The old texture and its view are dropped before the new ones exist, so
    /// an edited image leaves no stale GPU bytes resident and the id never holds
    /// two generations at once. A host that shares the cache between instances
    /// must replace here rather than [`GpuAtlas::ensure`], which keeps the
    /// first image it saw.
    ///
    /// Only `Device::create_texture` and `Queue::write_texture` are called.
    pub fn replace(&mut self, device: &Device, queue: &Queue, image: &TextureImage) -> &GpuTexture {
        self.entries.remove(image.asset());
        let entry = upload(device, queue, image);
        self.entries.insert(image.asset().clone(), entry);
        self.entries
            .get(image.asset())
            .expect("entry was inserted above")
    }

    /// Asset ids currently uploaded, in stable order.
    pub fn assets(&self) -> impl Iterator<Item = &AssetId> {
        self.entries.keys()
    }

    /// Drop every texture whose asset id is not in `live`.
    ///
    /// Returns how many textures were released, so a host can prove a project
    /// reload evicted the previous project's assets instead of accumulating
    /// them.
    pub fn retain(&mut self, live: &BTreeSet<AssetId>) -> usize {
        let before = self.entries.len();
        self.entries.retain(|asset, _| live.contains(asset));
        before - self.entries.len()
    }

    /// Drop every uploaded texture, for a project close or a new device.
    ///
    /// Returns how many textures were released.
    pub fn clear(&mut self) -> usize {
        let released = self.entries.len();
        self.entries.clear();
        released
    }

    /// The uploaded texture for an asset id, if any.
    #[must_use]
    pub fn get(&self, asset: &AssetId) -> Option<&GpuTexture> {
        self.entries.get(asset)
    }

    /// The uploaded texture for an asset id, or a missing-asset error.
    ///
    /// # Errors
    ///
    /// Returns [`TextureError::MissingAsset`] instead of a fallback texture.
    pub fn require(&self, asset: &AssetId) -> Result<&GpuTexture, TextureError> {
        self.entries
            .get(asset)
            .ok_or_else(|| TextureError::MissingAsset {
                asset: asset.clone(),
            })
    }

    /// Drop and release one uploaded texture.
    pub fn remove(&mut self, asset: &AssetId) -> Option<GpuTexture> {
        self.entries.remove(asset)
    }

    /// Create the contract sampler on a host device.
    #[must_use]
    pub fn sampler(device: &Device) -> Sampler {
        device.create_sampler(&sampler_descriptor())
    }
}

/// Create and fill one uploaded texture.
///
/// This is the only place an upload happens, so [`GpuAtlas::ensure`] and
/// [`GpuAtlas::replace`] share one texture descriptor, one row pitch and one
/// view. It calls only `Device::create_texture` and `Queue::write_texture`.
fn upload(device: &Device, queue: &Queue, image: &TextureImage) -> GpuTexture {
    let texture = device.create_texture(&TextureDescriptor {
        label: Some("animator texture"),
        size: Extent3d {
            width: image.width(),
            height: image.height(),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: upload_format(image.color_space()),
        usage: UPLOAD_USAGE,
        view_formats: &[],
    });
    queue.write_texture(
        TexelCopyTextureInfo {
            texture: &texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        image.rgba(),
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(image.width() * super::RGBA8_TEXEL_BYTES as u32),
            rows_per_image: Some(image.height()),
        },
        Extent3d {
            width: image.width(),
            height: image.height(),
            depth_or_array_layers: 1,
        },
    );
    let view = texture.create_view(&TextureViewDescriptor::default());
    GpuTexture {
        color_space: image.color_space(),
        texture,
        view,
    }
}
