//! Mapping onto the host's `wgpu =30.0.1` pin, without creating anything.
//!
//! Nothing here builds an instance, adapter, device, queue, surface, pipeline,
//! shader or texture. The host owns all of those; this module only states the
//! fixed-function blend state, the conservative limits, the backend version
//! floors, the capability set the animator's draw list assumes and an explicit
//! adapter check a host runs before creating a device.

use std::fmt;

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

/// The conservative limits the mobile baseline requests.
///
/// `wgpu::Limits::downlevel_webgl2_defaults()` is the set wgpu documents as
/// guaranteed on GLES 3.0 and WebGL2, so it is the only request that can also
/// succeed on the GLES fallback. Storage buffers, storage textures and compute
/// stay at zero because the baseline does not use them; the texture dimension
/// then follows the adapter resolution in [`downlevel_limits`].
pub const BASELINE_LIMITS: wgpu::Limits = wgpu::Limits::downlevel_webgl2_defaults();

/// Lowest Vulkan API version the pinned `wgpu-hal` opens.
///
/// `wgpu-hal 30.0.2` reads the instance version with
/// `vkEnumerateInstanceVersion`, falls back to `VK_API_VERSION_1_0` when the
/// entry point is missing, and passes `VK_API_VERSION_1_0` to
/// `VkApplicationInfo` for a 1.0 instance. Android hosts should still prefer
/// Vulkan 1.1 ([`VULKAN_PREFERRED_API_VERSION`]).
pub const VULKAN_MIN_API_VERSION: (u8, u8) = (1, 0);

/// Vulkan version an Android host should prefer when it offers both.
pub const VULKAN_PREFERRED_API_VERSION: (u8, u8) = (1, 1);

/// Lowest GLES context the pinned `wgpu-hal` accepts.
///
/// `wgpu-hal 30.0.2` rejects a returned ES context below 3.0 and emits
/// `#version 300 es` for it, so GLES 3.0 is the fallback floor. The baseline
/// envelope below is a strict subset of the GLES 3.0 minimums.
pub const GLES_MIN_VERSION: (u8, u8) = (3, 0);

/// Instance extensions `wgpu-hal 30.0.2` requests for a Vulkan 1.0 Android
/// instance, from `wgpu-hal/src/vulkan/instance.rs` (`desired_extensions`).
///
/// `VK_KHR_get_physical_device_properties2` is requested even though Vulkan 1.1
/// promotes it. `wgpu-hal` keeps only the extensions the loader reports, so a
/// host that pre-checks capabilities should confirm they are present rather
/// than assume the list was enabled.
pub const VULKAN_1_0_INSTANCE_EXTENSIONS: [&str; 3] = [
    "VK_KHR_surface",
    "VK_KHR_android_surface",
    "VK_KHR_get_physical_device_properties2",
];

/// Device extensions `wgpu-hal 30.0.2` requests for a Vulkan 1.0 logical
/// device, from `wgpu-hal/src/vulkan/adapter.rs` (`get_required_extensions`).
///
/// `wgpu-hal` drops extensions the physical device does not report, so a Vulkan
/// 1.0 driver missing `VK_KHR_maintenance1` or
/// `VK_KHR_storage_buffer_storage_class` can still create a device but is not
/// covered by this baseline's verification. `VK_KHR_swapchain` belongs to the
/// present path; the crate itself never creates a surface.
pub const VULKAN_1_0_DEVICE_EXTENSIONS: [&str; 3] = [
    "VK_KHR_swapchain",
    "VK_KHR_maintenance1",
    "VK_KHR_storage_buffer_storage_class",
];

/// The limits the baseline pipeline actually consumes.
///
/// A host compares these against `Adapter::limits()` before creating a device.
/// Everything not listed here is unused by the sprite and mesh passes: one
/// uniform, one sampled texture and one sampler in two bind groups, up to two
/// vertex buffers, one colour attachment, no storage, no compute, one sample.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BaselineDemands {
    /// Largest atlas dimension the animator accepts.
    pub max_texture_dimension_2d: u32,
    /// One texture layer per atlas image.
    pub max_texture_array_layers: u32,
    /// Group 0 carries the per-draw uniform, group 1 the atlas.
    pub max_bind_groups: u32,
    /// Group 1 binds one texture and one sampler.
    pub max_bindings_per_bind_group: u32,
    /// One per-draw uniform buffer.
    pub max_uniform_buffers_per_shader_stage: u32,
    /// The larger of the 32-byte sprite and 64-byte mesh uniforms.
    pub max_uniform_buffer_binding_size: u64,
    /// One atlas texture.
    pub max_sampled_textures_per_shader_stage: u32,
    /// One clamp-to-edge sampler.
    pub max_samplers_per_shader_stage: u32,
    /// Unit quad plus instances, or one indexed mesh vertex buffer.
    pub max_vertex_buffers: u32,
    /// Sprite locations 0 to 5 are the largest input set.
    pub max_vertex_attributes: u32,
    /// 64-byte instance stride, or 16-byte mesh stride.
    pub max_vertex_buffer_array_stride: u32,
    /// UV, light tint and dark tint at most; `@builtin(position)` is not
    /// counted.
    pub max_inter_stage_shader_variables: u32,
    /// One colour target, no depth or stencil.
    pub max_color_attachments: u32,
}

/// The baseline consumption stated by [`BaselineDemands`].
pub const BASELINE_DEMANDS: BaselineDemands = BaselineDemands {
    max_texture_dimension_2d: crate::MAX_TEXTURE_DIMENSION,
    max_texture_array_layers: 1,
    max_bind_groups: 2,
    max_bindings_per_bind_group: 2,
    max_uniform_buffers_per_shader_stage: 1,
    max_uniform_buffer_binding_size: crate::MESH_UNIFORM_BYTES as u64,
    max_sampled_textures_per_shader_stage: 1,
    max_samplers_per_shader_stage: 1,
    max_vertex_buffers: 2,
    max_vertex_attributes: 6,
    max_vertex_buffer_array_stride: crate::QuadInstance::BYTE_SIZE as u32,
    max_inter_stage_shader_variables: 3,
    max_color_attachments: 1,
};

/// One adapter limit the baseline needs but the adapter does not report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BaselineShortfall {
    /// `wgpu::Limits` field name.
    pub limit: &'static str,
    /// Value the baseline needs.
    pub required: u64,
    /// Value the adapter reports.
    pub available: u64,
}

/// Why an adapter cannot draw the baseline envelope.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnsupportedAdapter {
    /// Unmet limits, in [`BaselineDemands`] declaration order.
    pub shortfalls: Vec<BaselineShortfall>,
    /// Required features the adapter does not support.
    pub missing_features: wgpu::Features,
}

impl BaselineDemands {
    /// Every demand the adapter limits do not meet.
    #[must_use]
    pub fn shortfalls(self, limits: &wgpu::Limits) -> Vec<BaselineShortfall> {
        let mut shortfalls = Vec::new();
        macro_rules! check {
            ($field:ident) => {
                if u64::from(limits.$field) < u64::from(self.$field) {
                    shortfalls.push(BaselineShortfall {
                        limit: stringify!($field),
                        required: u64::from(self.$field),
                        available: u64::from(limits.$field),
                    });
                }
            };
        }
        check!(max_texture_dimension_2d);
        check!(max_texture_array_layers);
        check!(max_bind_groups);
        check!(max_bindings_per_bind_group);
        check!(max_uniform_buffers_per_shader_stage);
        if limits.max_uniform_buffer_binding_size < self.max_uniform_buffer_binding_size {
            shortfalls.push(BaselineShortfall {
                limit: "max_uniform_buffer_binding_size",
                required: self.max_uniform_buffer_binding_size,
                available: limits.max_uniform_buffer_binding_size,
            });
        }
        check!(max_sampled_textures_per_shader_stage);
        check!(max_samplers_per_shader_stage);
        check!(max_vertex_buffers);
        check!(max_vertex_attributes);
        check!(max_vertex_buffer_array_stride);
        check!(max_inter_stage_shader_variables);
        check!(max_color_attachments);
        shortfalls
    }
}

impl fmt::Display for UnsupportedAdapter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut first = true;
        if !self.missing_features.is_empty() {
            write!(f, "missing features {:?}", self.missing_features)?;
            first = false;
        }
        for shortfall in &self.shortfalls {
            if !first {
                f.write_str("; ")?;
            }
            write!(
                f,
                "{} needs {} but the adapter reports {}",
                shortfall.limit, shortfall.required, shortfall.available
            )?;
            first = false;
        }
        if first {
            f.write_str("adapter meets the baseline")?;
        }
        Ok(())
    }
}

impl std::error::Error for UnsupportedAdapter {}

/// Check an adapter's limits and features before a host creates a device.
///
/// # Errors
///
/// Returns [`UnsupportedAdapter`] naming every unmet limit and missing
/// feature, so a host can report an unsupported adapter instead of drawing a
/// frame the device cannot composite.
pub fn check_adapter(
    limits: &wgpu::Limits,
    features: wgpu::Features,
) -> Result<(), UnsupportedAdapter> {
    let shortfalls = BASELINE_DEMANDS.shortfalls(limits);
    let missing_features = REQUIRED_FEATURES - features;
    if shortfalls.is_empty() && missing_features.is_empty() {
        Ok(())
    } else {
        Err(UnsupportedAdapter {
            shortfalls,
            missing_features,
        })
    }
}

/// The limits an adapter requests: the GLES 3.0 baseline widened only by the
/// adapter's own resolution, exactly as the contract fixes.
#[must_use]
pub fn downlevel_limits(adapter: &wgpu::Limits) -> wgpu::Limits {
    BASELINE_LIMITS.using_resolution(adapter.clone())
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
