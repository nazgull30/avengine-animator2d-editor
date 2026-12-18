//! Static mobile-baseline checks that need `wgpu` types but no adapter.
//!
//! The values here come from the two specifications the baseline claims to fit:
//! the Vulkan 1.0 required-limit table and the GLES 3.0 minimum table. They are
//! checked against [`BASELINE_DEMANDS`] and the limits
//! [`avengine_animator_render::downlevel_limits`] requests, so a future edit
//! cannot quietly demand more than either floor. Device checks live in
//! `adapter_baseline.rs`.

#![cfg(feature = "wgpu")]

use avengine_animator_render::{
    BASELINE_DEMANDS, BASELINE_LIMITS, GLES_MIN_VERSION, REQUIRED_FEATURES,
    VULKAN_1_0_DEVICE_EXTENSIONS, VULKAN_1_0_INSTANCE_EXTENSIONS, VULKAN_MIN_API_VERSION,
    VULKAN_PREFERRED_API_VERSION, check_adapter, downlevel_limits,
};

/// Vulkan 1.0 required limit table (`VkPhysicalDeviceLimits`).
const VULKAN_1_0_MINIMUMS: [(&str, u64); 12] = [
    ("maxImageDimension2D", 4096),
    ("maxBoundDescriptorSets", 4),
    ("maxPerStageDescriptorSamplers", 16),
    ("maxPerStageDescriptorSampledImages", 16),
    ("maxVertexInputAttributes", 16),
    ("maxVertexInputBindings", 16),
    ("maxVertexInputAttributeOffset", 2047),
    ("maxVertexInputBindingStride", 2048),
    ("maxUniformBufferRange", 16384),
    ("maxVertexOutputComponents", 64),
    ("maxFragmentInputComponents", 128),
    ("maxColorAttachments", 8),
];

/// GLES 3.0 required state minimums (`GL_MAX_*`).
const GLES_3_0_MINIMUMS: [(&str, u64); 9] = [
    ("MAX_TEXTURE_SIZE", 2048),
    ("MAX_TEXTURE_IMAGE_UNITS", 16),
    ("MAX_COMBINED_TEXTURE_IMAGE_UNITS", 32),
    ("MAX_VERTEX_ATTRIBS", 16),
    ("MAX_VERTEX_UNIFORM_BLOCKS", 12),
    ("MAX_FRAGMENT_UNIFORM_BLOCKS", 12),
    ("MAX_UNIFORM_BLOCK_SIZE", 16384),
    ("MAX_VARYING_VECTORS", 15),
    ("MAX_VERTEX_UNIFORM_VECTORS", 256),
];

fn minimum(minimums: &[(&str, u64)], name: &str) -> u64 {
    minimums
        .iter()
        .find(|&&(candidate, _)| candidate == name)
        .unwrap_or_else(|| panic!("missing {name} from the specification table"))
        .1
}

#[test]
fn baseline_limits_are_the_gles30_and_webgl2_floor() {
    assert_eq!(BASELINE_LIMITS, wgpu::Limits::downlevel_webgl2_defaults());
    assert_eq!(BASELINE_LIMITS.max_texture_dimension_2d, 2048);
    assert_eq!(BASELINE_LIMITS.max_storage_buffers_per_shader_stage, 0);
    assert_eq!(BASELINE_LIMITS.max_storage_textures_per_shader_stage, 0);
    assert_eq!(BASELINE_LIMITS.max_compute_workgroup_storage_size, 0);
    assert_eq!(
        BASELINE_LIMITS.max_dynamic_storage_buffers_per_pipeline_layout,
        0
    );
    let adapter = wgpu::Limits {
        max_texture_dimension_2d: 4096,
        ..wgpu::Limits::default()
    };
    assert_eq!(
        downlevel_limits(&adapter),
        BASELINE_LIMITS.using_resolution(adapter),
        "requested limits must stay on the GLES 3.0 floor and follow only resolution"
    );
}

#[test]
fn baseline_demands_fit_vulkan_10_and_gles_30_minimums() {
    let vulkan = [
        (
            "maxImageDimension2D",
            u64::from(BASELINE_DEMANDS.max_texture_dimension_2d),
        ),
        (
            "maxBoundDescriptorSets",
            u64::from(BASELINE_DEMANDS.max_bind_groups),
        ),
        (
            "maxPerStageDescriptorSamplers",
            u64::from(BASELINE_DEMANDS.max_samplers_per_shader_stage),
        ),
        (
            "maxPerStageDescriptorSampledImages",
            u64::from(BASELINE_DEMANDS.max_sampled_textures_per_shader_stage),
        ),
        (
            "maxVertexInputAttributes",
            u64::from(BASELINE_DEMANDS.max_vertex_attributes),
        ),
        (
            "maxVertexInputBindings",
            u64::from(BASELINE_DEMANDS.max_vertex_buffers),
        ),
        (
            "maxVertexInputBindingStride",
            u64::from(BASELINE_DEMANDS.max_vertex_buffer_array_stride),
        ),
        (
            "maxUniformBufferRange",
            BASELINE_DEMANDS.max_uniform_buffer_binding_size,
        ),
        // UV and tint are at most three 32-bit locations; the position builtin
        // is not counted, so even a conservative component count fits.
        (
            "maxVertexOutputComponents",
            u64::from(BASELINE_DEMANDS.max_inter_stage_shader_variables) * 4,
        ),
        (
            "maxFragmentInputComponents",
            u64::from(BASELINE_DEMANDS.max_inter_stage_shader_variables) * 4,
        ),
        (
            "maxColorAttachments",
            u64::from(BASELINE_DEMANDS.max_color_attachments),
        ),
    ];
    for (name, required) in vulkan {
        let floor = minimum(&VULKAN_1_0_MINIMUMS, name);
        assert!(
            required <= floor,
            "{name}: baseline needs {required}, Vulkan 1.0 guarantees {floor}"
        );
    }

    let gles = [
        (
            "MAX_TEXTURE_SIZE",
            u64::from(BASELINE_DEMANDS.max_texture_dimension_2d),
        ),
        (
            "MAX_TEXTURE_IMAGE_UNITS",
            u64::from(BASELINE_DEMANDS.max_sampled_textures_per_shader_stage),
        ),
        (
            "MAX_COMBINED_TEXTURE_IMAGE_UNITS",
            u64::from(BASELINE_DEMANDS.max_sampled_textures_per_shader_stage),
        ),
        (
            "MAX_VERTEX_ATTRIBS",
            u64::from(BASELINE_DEMANDS.max_vertex_attributes),
        ),
        (
            "MAX_UNIFORM_BLOCK_SIZE",
            BASELINE_DEMANDS.max_uniform_buffer_binding_size,
        ),
        (
            "MAX_VARYING_VECTORS",
            u64::from(BASELINE_DEMANDS.max_inter_stage_shader_variables),
        ),
    ];
    for (name, required) in gles {
        let floor = minimum(&GLES_3_0_MINIMUMS, name);
        assert!(
            required <= floor,
            "{name}: baseline needs {required}, GLES 3.0 guarantees {floor}"
        );
    }
    // One vertex and one fragment uniform block are all the passes bind.
    assert!(u64::from(BASELINE_DEMANDS.max_uniform_buffers_per_shader_stage) <= 12);
}

#[test]
fn baseline_accepts_its_own_limits_and_empty_features() {
    assert_eq!(REQUIRED_FEATURES, wgpu::Features::empty());
    assert_eq!(
        check_adapter(&BASELINE_LIMITS, wgpu::Features::empty()),
        Ok(())
    );
}

#[test]
fn adapter_check_names_every_unmet_limit_in_order() {
    let below = wgpu::Limits {
        max_texture_dimension_2d: BASELINE_DEMANDS.max_texture_dimension_2d - 1,
        max_texture_array_layers: BASELINE_DEMANDS.max_texture_array_layers - 1,
        max_bind_groups: BASELINE_DEMANDS.max_bind_groups - 1,
        max_bindings_per_bind_group: BASELINE_DEMANDS.max_bindings_per_bind_group - 1,
        max_uniform_buffers_per_shader_stage: BASELINE_DEMANDS.max_uniform_buffers_per_shader_stage
            - 1,
        max_uniform_buffer_binding_size: BASELINE_DEMANDS.max_uniform_buffer_binding_size - 1,
        max_sampled_textures_per_shader_stage: BASELINE_DEMANDS
            .max_sampled_textures_per_shader_stage
            - 1,
        max_samplers_per_shader_stage: BASELINE_DEMANDS.max_samplers_per_shader_stage - 1,
        max_vertex_buffers: BASELINE_DEMANDS.max_vertex_buffers - 1,
        max_vertex_attributes: BASELINE_DEMANDS.max_vertex_attributes - 1,
        max_vertex_buffer_array_stride: BASELINE_DEMANDS.max_vertex_buffer_array_stride - 1,
        max_inter_stage_shader_variables: BASELINE_DEMANDS.max_inter_stage_shader_variables - 1,
        max_color_attachments: BASELINE_DEMANDS.max_color_attachments - 1,
        ..BASELINE_LIMITS
    };
    let shortfalls = BASELINE_DEMANDS.shortfalls(&below);
    let names: Vec<&str> = shortfalls.iter().map(|shortfall| shortfall.limit).collect();
    assert_eq!(
        names,
        [
            "max_texture_dimension_2d",
            "max_texture_array_layers",
            "max_bind_groups",
            "max_bindings_per_bind_group",
            "max_uniform_buffers_per_shader_stage",
            "max_uniform_buffer_binding_size",
            "max_sampled_textures_per_shader_stage",
            "max_samplers_per_shader_stage",
            "max_vertex_buffers",
            "max_vertex_attributes",
            "max_vertex_buffer_array_stride",
            "max_inter_stage_shader_variables",
            "max_color_attachments",
        ]
    );
    let error = check_adapter(&below, wgpu::Features::empty()).expect_err("below the baseline");
    let message = error.to_string();
    assert!(
        message.contains("max_texture_dimension_2d needs 2048"),
        "{message}"
    );
    assert!(
        message.contains("max_color_attachments needs 1"),
        "{message}"
    );
}

#[test]
fn backend_version_floors_match_the_pinned_backends() {
    assert_eq!(VULKAN_MIN_API_VERSION, (1, 0));
    assert_eq!(VULKAN_PREFERRED_API_VERSION, (1, 1));
    assert_eq!(GLES_MIN_VERSION, (3, 0));
    assert_eq!(
        VULKAN_1_0_INSTANCE_EXTENSIONS,
        [
            "VK_KHR_surface",
            "VK_KHR_android_surface",
            "VK_KHR_get_physical_device_properties2",
        ]
    );
    assert_eq!(
        VULKAN_1_0_DEVICE_EXTENSIONS,
        [
            "VK_KHR_swapchain",
            "VK_KHR_maintenance1",
            "VK_KHR_storage_buffer_storage_class",
        ]
    );
}
