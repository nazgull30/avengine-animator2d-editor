//! Long-lived texture resources for one animator project on one host device.
//!
//! [`RenderResources`] wraps [`GpuAtlas`] with the lifecycle a host needs across
//! edits and resets, and still creates nothing: no instance, adapter, device,
//! queue, pipeline, pass or submission. The host owns all of those and passes
//! them in.
//!
//! The cache answers four events:
//!
//! - **edited texture** — [`RenderResources::replace`] drops the old texture for
//!   an asset id before the new bytes are written, so a shared instance never
//!   samples stale GPU data;
//! - **repeated project loads** — [`RenderResources::load`] evicts every id the
//!   new project does not name and uploads the ones it does, so loading projects
//!   in a loop leaves no accumulated textures;
//! - **target resize** — nothing is cached per target, so a host resizes its
//!   colour target and keeps the same cache; viewport and pass stay the host's;
//! - **device recreation** — [`RenderResources::rebind`] releases every texture
//!   that belongs to the previous device before new uploads, because a texture
//!   handle is invalid once its device is gone.
//!
//! Geometry is deliberately not cached. [`PreparedFrame`](crate::PreparedFrame)
//! owns one frame's buffers and is replaced when the rig changes, so an edited
//! mesh or clip never reuses a previous frame's vertex or index data.
//!
//! The cache keeps no pass, no load or store operation and no submission: a
//! host records its own pass exactly as it does for a bare [`GpuAtlas`].

use std::collections::BTreeSet;

use wgpu::{Device, Queue};

use avengine_animator_schema::AssetId;

use super::{GpuAtlas, GpuTexture, TextureError, TextureImage};

/// Cached uploads and the lifecycle counters that explain them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ResourceStats {
    /// Textures resident now.
    pub live: usize,
    /// Uploads that created a texture.
    pub uploads: u64,
    /// Uploads that replaced an existing asset id.
    pub replacements: u64,
    /// Textures released by eviction, a project close or a device rebind.
    pub evictions: u64,
}

/// Uploaded textures for one project, keyed to one host device generation.
///
/// A generation is the host's ticket for a device: a host that recreates its
/// device calls [`RenderResources::rebind`] with the new generation, and the
/// cache releases everything it uploaded for the old one. Nothing here can read
/// a device's identity, so the host states it once instead of the crate guessing.
#[derive(Debug, Default)]
pub struct RenderResources {
    device_generation: u64,
    atlas: GpuAtlas,
    uploads: u64,
    replacements: u64,
    evictions: u64,
}

impl RenderResources {
    /// An empty cache bound to one host device generation.
    #[must_use]
    pub fn new(device_generation: u64) -> Self {
        Self {
            device_generation,
            atlas: GpuAtlas::new(),
            uploads: 0,
            replacements: 0,
            evictions: 0,
        }
    }

    /// The host device generation this cache was last bound to.
    #[must_use]
    pub const fn device_generation(&self) -> u64 {
        self.device_generation
    }

    /// Bind the cache to a new host device generation.
    ///
    /// A different generation releases every resident texture, because a
    /// `wgpu::Texture` from a dropped device cannot be sampled by the new one.
    /// Returns whether the bind invalidated the cache; rebinding the current
    /// generation keeps every texture and returns `false`.
    pub fn rebind(&mut self, device_generation: u64) -> bool {
        if device_generation == self.device_generation {
            return false;
        }
        self.device_generation = device_generation;
        self.clear();
        true
    }

    /// Load one project's images, returning how many stale ids were evicted.
    ///
    /// Every id named in `images` stays resident: an id that is already uploaded
    /// is shared rather than uploaded twice, and two images for one id keep the
    /// first, exactly as [`GpuAtlas::ensure`] does. Every other id is evicted, so
    /// a project that reuses an id from the previous project still replaces it
    /// through [`RenderResources::replace`] instead of silently keeping the
    /// previous project's pixels.
    pub fn load<'a>(
        &mut self,
        device: &Device,
        queue: &Queue,
        images: impl IntoIterator<Item = &'a TextureImage>,
    ) -> usize {
        let images: Vec<&TextureImage> = images.into_iter().collect();
        let live: BTreeSet<AssetId> = images.iter().map(|image| image.asset().clone()).collect();
        let evicted = self.atlas.retain(&live);
        self.evictions += evicted as u64;
        for image in images {
            let (_, created) = self.atlas.ensure(device, queue, image);
            self.uploads += u64::from(created);
        }
        evicted
    }

    /// Upload an edited image, replacing whatever the asset id held.
    ///
    /// The previous texture and view are dropped first, so no stale bytes stay
    /// resident under the same id and no second generation of it is bound.
    pub fn replace(&mut self, device: &Device, queue: &Queue, image: &TextureImage) -> &GpuTexture {
        self.replacements += 1;
        self.atlas.replace(device, queue, image)
    }

    /// Release one asset id.
    pub fn release(&mut self, asset: &AssetId) -> bool {
        let released = self.atlas.remove(asset).is_some();
        if released {
            self.evictions += 1;
        }
        released
    }

    /// Release every resident texture, for a project close.
    ///
    /// Returns how many textures were released.
    pub fn clear(&mut self) -> usize {
        let released = self.atlas.clear();
        self.evictions += released as u64;
        released
    }

    /// Number of resident textures, one per asset id.
    #[must_use]
    pub fn len(&self) -> usize {
        self.atlas.len()
    }

    /// Whether no texture is resident.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.atlas.is_empty()
    }

    /// The uploaded texture for an asset id, if it is still resident.
    #[must_use]
    pub fn get(&self, asset: &AssetId) -> Option<&GpuTexture> {
        self.atlas.get(asset)
    }

    /// The uploaded texture for an asset id, or a missing-asset error.
    ///
    /// # Errors
    ///
    /// Returns [`TextureError::MissingAsset`] for an id that was never loaded,
    /// was evicted, or belonged to a previous device generation.
    pub fn require(&self, asset: &AssetId) -> Result<&GpuTexture, TextureError> {
        self.atlas.require(asset)
    }

    /// The texture a host binds for one textured batch.
    ///
    /// A document may name an `AssetId` the host never uploaded: an artwork
    /// pack without that file, a decode that failed, an image edited away. The
    /// PixiJS stage draws such an attachment as an untextured silhouette rather
    /// than dropping the slot, so a host asks this instead of [`Self::require`]
    /// and binds its own placeholder texel for [`BatchTexture::Missing`]. Treating an
    /// absent upload as an error instead turned one missing file into a trapped
    /// frame and a silent fallback to PixiJS.
    #[must_use]
    pub fn batch_texture<'a>(&'a self, asset: &'a AssetId) -> BatchTexture<'a> {
        match self.get(asset) {
            Some(texture) => BatchTexture::Resident(texture),
            None => BatchTexture::Missing(asset),
        }
    }

    /// Resident count and lifecycle counters.
    #[must_use]
    pub fn stats(&self) -> ResourceStats {
        ResourceStats {
            live: self.atlas.len(),
            uploads: self.uploads,
            replacements: self.replacements,
            evictions: self.evictions,
        }
    }
}

/// How one textured batch resolves against the host's resident textures.
#[derive(Clone, Copy, Debug)]
pub enum BatchTexture<'a> {
    /// The asset is resident: bind its upload.
    Resident(&'a GpuTexture),
    /// The asset was never uploaded: bind the host's placeholder texel, not an error.
    Missing(&'a AssetId),
}
