//! Host-device adapter tests: CPU planning plus a real host pass when a GPU is
//! available.
//!
//! The crate never creates an instance, adapter, device or window. These tests
//! do, because a test needs a host to stand in for the real one; every GPU test
//! returns early with a printed reason when no adapter is available.

#![cfg(feature = "wgpu")]

use std::future::Future;
use std::pin::pin;
use std::sync::{Arc, Condvar, Mutex};
use std::task::{Context, Poll, Wake, Waker};

use avengine_animator_render::{
    BatchKey, ClipError, ClipRegion, DrawItem, DrawKind, DrawList, FramePlan, Geometry,
    HostBatches, MeshVertex, PrepareError, PreparedFrame, QuadInstance, TargetError, TargetFormat,
    UNIT_QUAD_INDICES, UNIT_QUAD_VERTICES,
};
use avengine_animator_schema::{BlendMode, SlotColor};
use wgpu::TextureFormat;

const TARGET_SIZE: u32 = 8;

fn item(blend: BlendMode, geometry: Geometry, texture: Option<&str>) -> DrawItem {
    DrawItem {
        slot: "slot".into(),
        attachment: "attachment".into(),
        layer: "layer".into(),
        draw_order: 0,
        blend,
        tint: SlotColor::new(1.0, 0.0, 0.0, 1.0),
        dark_tint: None,
        texture: texture.map(|asset| avengine_animator_render::TextureBinding {
            asset: asset.into(),
            region: None,
        }),
        clip: None,
        geometry,
    }
}

fn quad() -> Geometry {
    Geometry::Quad {
        center_px: [4.0, 4.0],
        size_px: [8.0, 8.0],
        uv_rect: [0.0, 0.0, 1.0, 1.0],
    }
}

fn triangle() -> Geometry {
    Geometry::Mesh {
        positions_px: vec![[0.0, 0.0], [8.0, 0.0], [0.0, 8.0]],
        uvs: vec![[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
        indices: vec![0, 1, 2],
    }
}

fn quad_list() -> DrawList {
    DrawList {
        items: vec![item(BlendMode::Normal, quad(), Some("body"))],
        clips: Vec::new(),
    }
}

#[test]
fn plan_merges_only_adjacent_items_sharing_key_and_kind() {
    let list = DrawList {
        items: vec![
            item(BlendMode::Normal, quad(), Some("body")),
            item(BlendMode::Normal, quad(), Some("body")),
            item(BlendMode::Additive, quad(), Some("body")),
            item(BlendMode::Normal, quad(), Some("body")),
            item(BlendMode::Normal, triangle(), Some("body")),
        ],
        clips: Vec::new(),
    };
    let plan = FramePlan::from_draw_list(&list).expect("plan");

    assert_eq!(plan.quad_instances.len(), 4);
    assert_eq!(plan.mesh_indices, vec![0, 1, 2]);
    assert_eq!(
        plan.draws.iter().map(|draw| draw.kind).collect::<Vec<_>>(),
        vec![
            DrawKind::InstancedQuads,
            DrawKind::InstancedQuads,
            DrawKind::InstancedQuads,
            DrawKind::Triangles,
        ]
    );
    assert_eq!(plan.draws[0].instances, 0..2);
    assert_eq!(plan.draws[1].instances, 2..3);
    assert_eq!(plan.draws[3].indices, 0..3);
    assert_eq!(plan.draws[0].key.blend, BlendMode::Normal);
    assert_eq!(plan.draws[1].key.blend, BlendMode::Additive);

    // A geometry-kind change splits one key batch into two draws; the order is
    // still the draw list's, never a re-sort, and the first batch is unchanged.
    let batches = list.batches();
    assert_eq!(batches.len(), 3);
    assert_eq!(batches[0].range, 0..2);
    assert_eq!(batches[2].range, 3..5);
    assert_eq!(plan.draws[2].instances, 3..4);
    assert_eq!(plan.draws[3].indices, 0..3);
}

#[test]
fn plan_offsets_every_mesh_index_into_the_shared_vertex_buffer() {
    let list = DrawList {
        items: vec![
            item(BlendMode::Normal, triangle(), Some("a")),
            item(BlendMode::Normal, triangle(), Some("a")),
        ],
        clips: Vec::new(),
    };
    let plan = FramePlan::from_draw_list(&list).expect("plan");
    assert_eq!(plan.mesh_vertices.len(), 6);
    assert_eq!(plan.mesh_indices, vec![0, 1, 2, 3, 4, 5]);
    assert_eq!(plan.mesh_vertices[3].position_px, [0.0, 0.0]);
    assert_eq!(plan.draws.len(), 1);
    assert_eq!(plan.draws[0].indices, 0..6);
}

#[test]
fn clipped_items_are_planned_as_triangles() {
    // The mask keeps the top four rows of the 8x8 quad.
    let region = ClipRegion {
        id: "clip_body".into(),
        invert: false,
        polygon_px: vec![[0.0, 0.0], [24.0, 0.0], [24.0, 4.0], [0.0, 4.0]],
    };
    let clipped = DrawItem {
        clip: Some("clip_body".into()),
        ..item(BlendMode::Normal, quad(), None)
    };
    let list = DrawList {
        items: vec![clipped],
        clips: vec![region],
    };
    let plan = FramePlan::from_draw_list(&list).expect("plan");
    assert!(plan.quad_instances.is_empty(), "a clipped quad is a mesh");
    assert_eq!(plan.draws.len(), 1);
    assert_eq!(plan.draws[0].kind, DrawKind::Triangles);
    assert_eq!(
        plan.draws[0].key.clip.as_ref().map(|clip| clip.as_str()),
        Some("clip_body")
    );
    assert_eq!(plan.mesh_vertices.len(), plan.mesh_indices.len());
    assert!(
        plan.mesh_indices.len() >= 6,
        "the kept band is triangulated"
    );
    let area = plan
        .mesh_indices
        .chunks_exact(3)
        .map(|triangle| {
            let a = plan.mesh_vertices[triangle[0] as usize].position_px;
            let b = plan.mesh_vertices[triangle[1] as usize].position_px;
            let c = plan.mesh_vertices[triangle[2] as usize].position_px;
            ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() * 0.5
        })
        .sum::<f32>();
    assert!(
        (area - 32.0).abs() < 1.0e-4,
        "8x4 pixels stay covered: {area}"
    );
    for vertex in &plan.mesh_vertices {
        assert!(
            vertex.position_px[1] <= 4.0,
            "{:?} stays inside the mask",
            vertex
        );
    }
}

#[test]
fn a_missing_mask_is_rejected_instead_of_drawn_unclipped() {
    let clipped = DrawItem {
        clip: Some("clip_body".into()),
        ..item(BlendMode::Normal, quad(), None)
    };
    let list = DrawList {
        items: vec![clipped],
        clips: Vec::new(),
    };
    assert_eq!(
        FramePlan::from_draw_list(&list),
        Err(PrepareError::Clip {
            index: 0,
            error: ClipError::Missing {
                clip: "clip_body".into()
            },
        })
    );
}

#[test]
fn inconsistent_mesh_topology_is_rejected_before_upload() {
    let list = DrawList {
        items: vec![item(
            BlendMode::Normal,
            Geometry::Mesh {
                positions_px: vec![[0.0, 0.0], [1.0, 0.0]],
                uvs: vec![[0.0, 0.0]],
                indices: vec![0, 1],
            },
            None,
        )],
        clips: Vec::new(),
    };
    assert_eq!(
        FramePlan::from_draw_list(&list),
        Err(PrepareError::InconsistentMesh { index: 0 })
    );
}

#[test]
fn target_format_rejects_srgb_and_depth_formats() {
    assert_eq!(
        TargetFormat::new(TextureFormat::Rgba8UnormSrgb),
        Err(TargetError::Srgb {
            format: TextureFormat::Rgba8UnormSrgb
        })
    );
    assert_eq!(
        TargetFormat::new(TextureFormat::Depth32Float),
        Err(TargetError::DepthStencil {
            format: TextureFormat::Depth32Float
        })
    );
    let accepted = TargetFormat::new(TextureFormat::Rgba8Unorm).expect("encoded target");
    assert_eq!(accepted.format(), TextureFormat::Rgba8Unorm);
}

#[test]
fn uploaded_layouts_match_the_documented_byte_sizes() {
    assert_eq!(QuadInstance::BYTE_SIZE, 64);
    assert_eq!(MeshVertex::BYTE_SIZE, 16);
    assert_eq!(UNIT_QUAD_VERTICES.len(), 4);
    assert_eq!(UNIT_QUAD_INDICES.len(), 6);
    let vertex = MeshVertex {
        position_px: [1.0, -2.0],
        uv: [0.5, 0.25],
    };
    assert_eq!(vertex.to_le_bytes()[0..4], 1.0_f32.to_le_bytes());
    assert_eq!(vertex.to_le_bytes()[12..16], 0.25_f32.to_le_bytes());
    let instance = QuadInstance {
        center_px: [1.0, 2.0],
        size_px: [3.0, 4.0],
        uv_rect: [0.0, 0.0, 1.0, 1.0],
        color: [0.5, 0.5, 0.5, 1.0],
        dark: [0.25, 0.25, 0.25, 1.0],
    };
    assert_eq!(instance.to_le_bytes().len(), QuadInstance::BYTE_SIZE);
}

/// The unit quad a host instancing pipeline binds in vertex slot 0.
fn unit_quad_layout() -> wgpu::VertexBufferLayout<'static> {
    const ATTRIBUTES: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x2];
    wgpu::VertexBufferLayout {
        array_stride: 8,
        step_mode: wgpu::VertexStepMode::Vertex,
        attributes: &ATTRIBUTES,
    }
}

/// The 64-byte `QuadInstance` layout a host binds in vertex slot 1.
fn quad_instance_layout() -> wgpu::VertexBufferLayout<'static> {
    const ATTRIBUTES: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![
        1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4
    ];
    wgpu::VertexBufferLayout {
        array_stride: QuadInstance::BYTE_SIZE as u64,
        step_mode: wgpu::VertexStepMode::Instance,
        attributes: &ATTRIBUTES,
    }
}

/// The 16-byte `MeshVertex` layout a host triangle pipeline binds in slot 0.
fn mesh_vertex_layout() -> wgpu::VertexBufferLayout<'static> {
    const ATTRIBUTES: [wgpu::VertexAttribute; 2] =
        wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2];
    wgpu::VertexBufferLayout {
        array_stride: MeshVertex::BYTE_SIZE as u64,
        step_mode: wgpu::VertexStepMode::Vertex,
        attributes: &ATTRIBUTES,
    }
}

const SHADER: &str = r"
struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) color: vec4f,
};

fn to_clip(pixel: vec2f) -> vec4f {
    return vec4f(pixel / vec2f(8.0, 8.0) * 2.0 - vec2f(1.0, 1.0), 0.0, 1.0);
}

@vertex
fn vs_quad(
    @location(0) corner: vec2f,
    @location(1) center: vec2f,
    @location(2) size: vec2f,
    @location(4) color: vec4f,
) -> VertexOut {
    var out: VertexOut;
    out.position = to_clip(center + (corner - vec2f(0.5, 0.5)) * size);
    out.color = color;
    return out;
}

@vertex
fn vs_mesh(
    @location(0) position_px: vec2f,
    @location(1) uv: vec2f,
) -> VertexOut {
    var out: VertexOut;
    out.position = to_clip(position_px);
    out.color = vec4f(0.0, 1.0, 0.0, 1.0);
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
    return in.color;
}
";

/// Pipelines and bindings a host would own; the adapter records through this.
struct HostPipelines {
    quad: wgpu::RenderPipeline,
    mesh: wgpu::RenderPipeline,
}

impl HostBatches for HostPipelines {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        _key: &BatchKey,
        kind: DrawKind,
        _tint: [f32; 4],
        _dark: [f32; 4],
    ) {
        pass.set_pipeline(match kind {
            DrawKind::InstancedQuads => &self.quad,
            DrawKind::Triangles => &self.mesh,
        });
    }
}

#[derive(Default)]
struct Parker {
    ready: Mutex<bool>,
    signal: Condvar,
}

impl Wake for Parker {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let mut ready = self.ready.lock().expect("parker lock");
        *ready = true;
        self.signal.notify_one();
    }
}

impl Parker {
    fn park(&self) {
        let mut ready = self.ready.lock().expect("parker lock");
        while !*ready {
            ready = self.signal.wait(ready).expect("parker wait");
        }
        *ready = false;
    }
}

fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let parker = Arc::new(Parker::default());
    let waker = Waker::from(Arc::clone(&parker));
    let mut context = Context::from_waker(&waker);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => parker.park(),
        }
    }
}

/// The only device creation in this repository: a test host standing in for a
/// real one. The crate under test never creates one.
fn host_device() -> Option<(wgpu::Device, wgpu::Queue)> {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter =
        block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default())).ok()?;
    let info = adapter.get_info();
    println!(
        "test host adapter: {} ({:?}), driver {}",
        info.name, info.backend, info.driver
    );
    block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        label: Some("animator adapter test device"),
        required_features: wgpu::Features::empty(),
        required_limits: wgpu::Limits::downlevel_webgl2_defaults(),
        ..Default::default()
    }))
    .ok()
}

fn target(device: &wgpu::Device) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("animator adapter test target"),
        size: wgpu::Extent3d {
            width: TARGET_SIZE,
            height: TARGET_SIZE,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::COPY_SRC
            | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    })
}

fn pipelines(device: &wgpu::Device) -> HostPipelines {
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("animator adapter test shader"),
        source: wgpu::ShaderSource::Wgsl(SHADER.into()),
    });
    let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("animator adapter test layout"),
        bind_group_layouts: &[],
        immediate_size: 0,
    });
    let make = |entry: &str, buffers: &[Option<wgpu::VertexBufferLayout<'_>>]| {
        device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(entry),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some(entry),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers,
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: TextureFormat::Rgba8Unorm,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        })
    };
    HostPipelines {
        quad: make(
            "vs_quad",
            &[Some(unit_quad_layout()), Some(quad_instance_layout())],
        ),
        mesh: make("vs_mesh", &[Some(mesh_vertex_layout()), None]),
    }
}

fn begin_pass<'a>(
    encoder: &'a mut wgpu::CommandEncoder,
    view: &'a wgpu::TextureView,
    load: wgpu::LoadOp<wgpu::Color>,
) -> wgpu::RenderPass<'a> {
    encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
        label: Some("host pass"),
        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
            view,
            resolve_target: None,
            depth_slice: None,
            ops: wgpu::Operations {
                load,
                store: wgpu::StoreOp::Store,
            },
        })],
        depth_stencil_attachment: None,
        timestamp_writes: None,
        occlusion_query_set: None,
        multiview_mask: None,
    })
}

fn read_target(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
) -> Vec<[u8; 4]> {
    let bytes_per_row = 256_u32;
    let staging = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("animator adapter test readback"),
        size: u64::from(bytes_per_row) * u64::from(TARGET_SIZE),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("animator adapter test readback"),
    });
    encoder.copy_texture_to_buffer(
        wgpu::TexelCopyTextureInfo {
            texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        wgpu::TexelCopyBufferInfo {
            buffer: &staging,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(bytes_per_row),
                rows_per_image: Some(TARGET_SIZE),
            },
        },
        wgpu::Extent3d {
            width: TARGET_SIZE,
            height: TARGET_SIZE,
            depth_or_array_layers: 1,
        },
    );
    queue.submit([encoder.finish()]);

    let (sender, receiver) = std::sync::mpsc::channel();
    staging
        .slice(..)
        .map_async(wgpu::MapMode::Read, move |result| {
            let _ = sender.send(result);
        });
    device
        .poll(wgpu::PollType::wait_indefinitely())
        .expect("poll readback");
    receiver
        .recv()
        .expect("map callback")
        .expect("map readback");
    let mapped = staging.slice(..).get_mapped_range().expect("map readback");
    let pixels = mapped
        .chunks_exact(bytes_per_row as usize)
        .take(TARGET_SIZE as usize)
        .flat_map(|row| {
            row[..(TARGET_SIZE as usize) * 4]
                .chunks_exact(4)
                .map(|pixel| [pixel[0], pixel[1], pixel[2], pixel[3]])
                .collect::<Vec<_>>()
        })
        .collect();
    drop(mapped);
    staging.unmap();
    pixels
}

#[test]
fn two_instances_share_a_device_and_one_caller_pass() {
    let Some((device, queue)) = host_device() else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let host = pipelines(&device);
    let texture = target(&device);
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    let format = TargetFormat::new(TextureFormat::Rgba8Unorm).expect("encoded target");

    // A host-owned pass fills the target with a sentinel the adapter must not
    // touch outside its own draws, and must never clear.
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("host prefill"),
    });
    drop(begin_pass(
        &mut encoder,
        &view,
        wgpu::LoadOp::Clear(wgpu::Color {
            r: 0.1,
            g: 0.2,
            b: 0.3,
            a: 1.0,
        }),
    ));
    queue.submit([encoder.finish()]);
    let sentinel = read_target(&device, &queue, &texture);

    // Two independently prepared frames from one host device and queue.
    let quads = PreparedFrame::prepare(&device, &queue, format, &quad_list()).expect("quad frame");
    let meshes = PreparedFrame::prepare(
        &device,
        &queue,
        format,
        &DrawList {
            items: vec![item(BlendMode::Normal, triangle(), None)],
            clips: Vec::new(),
        },
    )
    .expect("mesh frame");
    assert_eq!(quads.target_format(), TextureFormat::Rgba8Unorm);
    assert_eq!(quads.plan().draws.len(), 1);
    assert_eq!(meshes.plan().draws[0].kind, DrawKind::Triangles);

    // Recording into a caller-owned pass is not a submission: a dropped
    // encoder leaves the host target byte for byte unchanged.
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("discarded host pass"),
    });
    {
        let mut pass = begin_pass(&mut encoder, &view, wgpu::LoadOp::Load);
        quads.draw(&mut pass, &host);
        meshes.draw(&mut pass, &host);
    }
    drop(encoder);
    device
        .poll(wgpu::PollType::wait_indefinitely())
        .expect("poll discarded encoder");
    assert_eq!(
        read_target(&device, &queue, &texture),
        sentinel,
        "preparation and recording must not submit or clear"
    );

    // The same two frames, submitted once by the host, reach the target.
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("host pass"),
    });
    {
        let mut pass = begin_pass(&mut encoder, &view, wgpu::LoadOp::Load);
        quads.draw(&mut pass, &host);
        meshes.draw(&mut pass, &host);
    }
    queue.submit([encoder.finish()]);
    let drawn = read_target(&device, &queue, &texture);
    assert_ne!(drawn, sentinel, "recorded draws must reach the target");
    assert!(
        drawn.iter().any(|pixel| pixel[0] > 200 && pixel[1] < 50),
        "the quad instance colour reaches the target"
    );
    assert!(
        drawn.iter().any(|pixel| pixel[1] > 200 && pixel[0] < 50),
        "the mesh pipeline colour reaches the target"
    );
}

#[test]
fn an_empty_frame_performs_no_draw_and_no_clear() {
    let Some((device, queue)) = host_device() else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let host = pipelines(&device);
    let texture = target(&device);
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    let format = TargetFormat::new(TextureFormat::Rgba8Unorm).expect("encoded target");

    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("host prefill"),
    });
    drop(begin_pass(
        &mut encoder,
        &view,
        wgpu::LoadOp::Clear(wgpu::Color {
            r: 0.4,
            g: 0.5,
            b: 0.6,
            a: 1.0,
        }),
    ));
    queue.submit([encoder.finish()]);
    let sentinel = read_target(&device, &queue, &texture);

    let empty =
        PreparedFrame::prepare(&device, &queue, format, &DrawList::default()).expect("empty frame");
    assert!(empty.plan().draws.is_empty());
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("host pass"),
    });
    {
        let mut pass = begin_pass(&mut encoder, &view, wgpu::LoadOp::Load);
        empty.draw(&mut pass, &host);
    }
    queue.submit([encoder.finish()]);
    assert_eq!(read_target(&device, &queue, &texture), sentinel);
}

#[test]
fn prepare_accepts_every_declared_blend_mode() {
    let Some((device, queue)) = host_device() else {
        println!("skipped: no wgpu adapter is available on this host");
        return;
    };
    let format = TargetFormat::new(TextureFormat::Rgba8Unorm).expect("encoded target");
    // The adapter declares all four modes, so none is rejected before upload.
    for mode in [
        BlendMode::Normal,
        BlendMode::Additive,
        BlendMode::Multiply,
        BlendMode::Screen,
    ] {
        let list = DrawList {
            items: vec![item(mode, quad(), None)],
            clips: Vec::new(),
        };
        PreparedFrame::prepare(&device, &queue, format, &list)
            .unwrap_or_else(|error| panic!("{mode:?} prepares: {error:?}"));
    }
}
