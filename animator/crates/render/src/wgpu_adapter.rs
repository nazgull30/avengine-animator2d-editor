//! Adapter for a host-owned `wgpu` device, queue, colour target and pass.
//!
//! The host creates the instance, adapter, device, queue, pipeline, shader and
//! colour target, and owns the render pass. This module borrows them:
//! preparation uploads one frame's geometry into vertex and index buffers, and
//! drawing only records batch draws into the caller's pass.
//!
//! What this module deliberately never does:
//!
//! - no `Instance`, `Adapter`, `Device`, `Queue`, `Surface` or window is
//!   created, and no struct here owns a device or a queue;
//! - no pass is begun, ended or submitted, so [`Queue::submit`] is never called
//!   and the host keeps control of presentation;
//! - no load operation, clear or store is set: the caller opens the pass with
//!   its own [`wgpu::LoadOp`], and the adapter only draws inside it;
//! - no texture, bind group, pipeline or shader is created; the host selects
//!   them through [`HostBatches`].
//!
//! Preparation is split from drawing on purpose. [`FramePlan`] is pure CPU
//! work, [`PreparedFrame::prepare`] additionally creates and fills buffers with
//! `Queue::write_buffer` only, and [`PreparedFrame::draw`] records draws. Two
//! prepared frames may come from the same device and be recorded into the same
//! caller-owned pass, because neither one creates or owns the device.

use std::fmt;
use std::ops::Range;

use avengine_animator_schema::ClipMaskId;
use wgpu::{Buffer, BufferUsages, Device, Queue, RenderPass, TextureFormat};

use crate::{
    BatchKey, Capabilities, CapabilityError, DrawList, Geometry, QuadInstance,
    capabilities_from_limits,
};

/// Corner positions of the unit quad a [`DrawKind::InstancedQuads`] draw
/// instances, in normalised quad space.
///
/// Vertex buffer slot 0 of the host's instancing pipeline must read these as
/// `Float32x2`; the instance buffer in slot 1 is the 48-byte
/// [`QuadInstance`] layout.
pub const UNIT_QUAD_VERTICES: [[f32; 2]; 4] = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];

/// Triangle list over [`UNIT_QUAD_VERTICES`], uploaded as `Uint32` indices.
pub const UNIT_QUAD_INDICES: [u32; 6] = [0, 1, 2, 0, 2, 3];

/// One mesh vertex: presentation pixels and region-relative UV.
///
/// Vertex buffer slot 0 of the host's triangle pipeline must read
/// `Float32x2` position at offset 0 and `Float32x2` UV at offset 8.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MeshVertex {
    /// Position in presentation pixels.
    pub position_px: [f32; 2],
    /// Region-relative UV, `0..=1`, Y down.
    pub uv: [f32; 2],
}

impl MeshVertex {
    /// Uploaded vertex size in bytes: two `f32` pairs, no padding.
    pub const BYTE_SIZE: usize = 16;

    /// Little-endian bytes of the vertex, in field order.
    #[must_use]
    pub fn to_le_bytes(self) -> [u8; Self::BYTE_SIZE] {
        let mut bytes = [0_u8; Self::BYTE_SIZE];
        bytes[0..4].copy_from_slice(&self.position_px[0].to_le_bytes());
        bytes[4..8].copy_from_slice(&self.position_px[1].to_le_bytes());
        bytes[8..12].copy_from_slice(&self.uv[0].to_le_bytes());
        bytes[12..16].copy_from_slice(&self.uv[1].to_le_bytes());
        bytes
    }
}

/// Colour target the host renders into.
///
/// Only the format is needed here. The host keeps the texture, its size, its
/// sample count and every load and store operation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TargetFormat {
    format: TextureFormat,
}

impl TargetFormat {
    /// Accept a target the animator's blend formulas reproduce.
    ///
    /// # Errors
    ///
    /// Returns [`TargetError::Srgb`] for an sRGB format, because the contract
    /// states the formulas and the editor preview blend in encoded channel
    /// space and an sRGB target would blend in linear space. Returns
    /// [`TargetError::DepthStencil`] for a format without colour channels.
    pub fn new(format: TextureFormat) -> Result<Self, TargetError> {
        if format.is_srgb() {
            return Err(TargetError::Srgb { format });
        }
        if format.is_depth_stencil_format() {
            return Err(TargetError::DepthStencil { format });
        }
        Ok(Self { format })
    }

    /// The accepted format.
    #[must_use]
    pub const fn format(self) -> TextureFormat {
        self.format
    }

    /// Capability set the accepted device can draw into this target.
    #[must_use]
    pub fn capabilities(self, device: &Device) -> Capabilities {
        capabilities_from_limits(&device.limits())
    }
}

/// Why a host target was rejected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetError {
    /// The format applies an sRGB transfer function while blending.
    Srgb {
        /// Rejected format.
        format: TextureFormat,
    },
    /// The format has no colour channels.
    DepthStencil {
        /// Rejected format.
        format: TextureFormat,
    },
}

impl fmt::Display for TargetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Srgb { format } => write!(
                f,
                "target format {format:?} is sRGB; the animator blends in encoded space"
            ),
            Self::DepthStencil { format } => {
                write!(f, "target format {format:?} has no colour channels")
            }
        }
    }
}

impl std::error::Error for TargetError {}

/// Which pipeline shape the host must select for a batch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrawKind {
    /// One instanced draw: unit quad in vertex slot 0, [`QuadInstance`]s in
    /// vertex slot 1, shared `Uint32` index buffer, no culling.
    InstancedQuads,
    /// One indexed triangle draw: [`MeshVertex`]es and `Uint32` indices.
    Triangles,
}

/// One contiguous draw the adapter records into the host pass.
///
/// `key` carries the texture, atlas region, blend mode and clip every item in
/// the run shares, so a host can select one pipeline and one region uniform per
/// draw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedDraw {
    /// Texture, blend mode and clip every item in the run shares.
    pub key: BatchKey,
    /// Geometry shape, and therefore the host pipeline shape.
    pub kind: DrawKind,
    /// Instance range for [`DrawKind::InstancedQuads`], empty for triangles.
    pub instances: Range<u32>,
    /// Index range for [`DrawKind::Triangles`], empty for quads.
    pub indices: Range<u32>,
}

/// CPU-only geometry and draw ranges for one frame.
///
/// Item order is the draw list's order and is never re-sorted; only adjacent
/// items sharing `(texture, region, blend, clip)` and geometry shape merge into
/// one [`PlannedDraw`].
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FramePlan {
    /// Quad instances in draw order.
    pub quad_instances: Vec<QuadInstance>,
    /// Mesh vertices in draw order.
    pub mesh_vertices: Vec<MeshVertex>,
    /// Mesh indices, already offset into [`FramePlan::mesh_vertices`].
    pub mesh_indices: Vec<u32>,
    /// Draws in draw order.
    pub draws: Vec<PlannedDraw>,
}

impl FramePlan {
    /// Build the plan for a draw list without touching a GPU.
    ///
    /// # Errors
    ///
    /// Returns [`PrepareError::Clipped`] for an item that still needs CPU
    /// clipping, which this adapter does not apply yet, and
    /// [`PrepareError::InconsistentMesh`] when vertex positions, UVs and
    /// indices disagree.
    pub fn from_draw_list(list: &DrawList) -> Result<Self, PrepareError> {
        let mut quad_instances: Vec<QuadInstance> = Vec::new();
        let mut mesh_vertices: Vec<MeshVertex> = Vec::new();
        let mut mesh_indices: Vec<u32> = Vec::new();
        let mut draws: Vec<PlannedDraw> = Vec::new();
        for (index, item) in list.items.iter().enumerate() {
            if let Some(clip) = &item.clip {
                return Err(PrepareError::Clipped {
                    index,
                    clip: clip.clone(),
                });
            }
            let key = BatchKey {
                texture: item.texture.as_ref().map(|texture| texture.asset.clone()),
                region: item.texture.as_ref().and_then(|texture| texture.region),
                blend: item.blend,
                clip: item.clip.clone(),
            };
            let (kind, instance_range, index_range) = match &item.geometry {
                Geometry::Quad {
                    center_px,
                    size_px,
                    uv_rect,
                } => {
                    let start = quad_instances.len() as u32;
                    quad_instances.push(QuadInstance {
                        center_px: *center_px,
                        size_px: *size_px,
                        uv_rect: *uv_rect,
                        color: item.straight_rgba(),
                    });
                    (DrawKind::InstancedQuads, start..start + 1, 0..0)
                }
                Geometry::Mesh {
                    positions_px,
                    uvs,
                    indices,
                } => {
                    if positions_px.len() != uvs.len()
                        || indices.is_empty()
                        || indices.len() % 3 != 0
                        || indices
                            .iter()
                            .any(|index| *index as usize >= positions_px.len())
                    {
                        return Err(PrepareError::InconsistentMesh { index });
                    }
                    let base = mesh_vertices.len() as u32;
                    let start = mesh_indices.len() as u32;
                    mesh_vertices.extend(positions_px.iter().zip(uvs).map(|(position_px, uv)| {
                        MeshVertex {
                            position_px: *position_px,
                            uv: *uv,
                        }
                    }));
                    mesh_indices.extend(indices.iter().map(|index| index + base));
                    (
                        DrawKind::Triangles,
                        0..0,
                        start..start + indices.len() as u32,
                    )
                }
            };
            match draws.last_mut() {
                Some(draw) if draw.key == key && draw.kind == kind => match kind {
                    DrawKind::InstancedQuads => draw.instances.end += 1,
                    DrawKind::Triangles => {
                        draw.indices.end = index_range.end;
                    }
                },
                _ => draws.push(PlannedDraw {
                    key,
                    kind,
                    instances: instance_range,
                    indices: index_range,
                }),
            }
        }
        Ok(Self {
            quad_instances,
            mesh_vertices,
            mesh_indices,
            draws,
        })
    }
}

/// Why a frame could not be prepared for a host device.
#[derive(Clone, Debug, PartialEq)]
pub enum PrepareError {
    /// The frame needs a blend mode or texture size the device does not offer.
    Capability(CapabilityError),
    /// The item is clipped on the CPU, which this adapter does not implement.
    Clipped {
        /// Item position in [`DrawList::items`].
        index: usize,
        /// Mask the item needs.
        clip: ClipMaskId,
    },
    /// Mesh positions, UVs and indices disagree.
    InconsistentMesh {
        /// Item position in [`DrawList::items`].
        index: usize,
    },
    /// The device is below the conservative envelope the adapter targets.
    Device(DeviceError),
    /// One frame buffer exceeds the device's `max_buffer_size`.
    BufferTooLarge {
        /// Buffer that would exceed the limit.
        buffer: &'static str,
        /// Required bytes.
        bytes: u64,
        /// Device limit.
        limit: u64,
    },
}

/// How a device falls short of the adapter's declared envelope.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceError {
    /// Instanced quads need two vertex buffer slots.
    VertexBuffers {
        /// Slots the adapter binds.
        required: u32,
        /// Slots the device allows.
        available: u32,
    },
    /// The quad instance layout uses four vertex attributes.
    VertexAttributes {
        /// Attributes the adapter binds.
        required: u32,
        /// Attributes the device allows.
        available: u32,
    },
}

impl fmt::Display for PrepareError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Capability(error) => {
                write!(f, "frame exceeds the device capability set: {error}")
            }
            Self::Clipped { index, clip } => write!(
                f,
                "item {index} needs CPU clipping by mask {clip:?}, which this adapter does not apply"
            ),
            Self::InconsistentMesh { index } => {
                write!(f, "item {index} has inconsistent mesh topology")
            }
            Self::Device(error) => write!(f, "device is below the adapter envelope: {error}"),
            Self::BufferTooLarge {
                buffer,
                bytes,
                limit,
            } => write!(
                f,
                "{buffer} needs {bytes} bytes above the device's {limit} byte buffer limit"
            ),
        }
    }
}

impl std::error::Error for PrepareError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Capability(error) => Some(error),
            _ => None,
        }
    }
}

impl From<CapabilityError> for PrepareError {
    fn from(error: CapabilityError) -> Self {
        Self::Capability(error)
    }
}

impl fmt::Display for DeviceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::VertexBuffers {
                required,
                available,
            } => write!(
                f,
                "needs {required} vertex buffers but the device offers {available}"
            ),
            Self::VertexAttributes {
                required,
                available,
            } => write!(
                f,
                "needs {required} vertex attributes but the device offers {available}"
            ),
        }
    }
}

impl std::error::Error for DeviceError {}

/// Host-owned pipeline and resource selection for one batch.
///
/// The adapter records the vertex buffers, index buffer and draw call; the
/// host sets the pipeline and bind groups that match [`DrawKind`], the
/// [`BatchKey`] blend mode and the sampled texture. `wgpu` validates the
/// combination at the draw call, exactly as it would for host-recorded draws.
pub trait HostBatches {
    /// Set the pipeline and bind groups for one batch.
    fn begin_batch(&self, pass: &mut RenderPass<'_>, key: &BatchKey, kind: DrawKind);
}

/// One prepared frame: host-device buffers plus the CPU plan.
///
/// The struct owns only `wgpu::Buffer` handles and plain data. It never owns a
/// device, queue, surface, encoder or pass, so several frames from different
/// animator instances can share one host device and one host pass.
pub struct PreparedFrame {
    format: TextureFormat,
    plan: FramePlan,
    quad_vertices: Option<Buffer>,
    quad_indices: Option<Buffer>,
    quad_instances: Option<Buffer>,
    mesh_vertices: Option<Buffer>,
    mesh_indices: Option<Buffer>,
}

impl PreparedFrame {
    /// Validate a frame against the device and upload its geometry.
    ///
    /// Only `Device::create_buffer` and `Queue::write_buffer` are called. The
    /// queued writes are flushed by the host's next submit; this function never
    /// submits, begins a pass or touches the target.
    ///
    /// # Errors
    ///
    /// Returns [`PrepareError`] for a frame the device cannot draw, a clipped
    /// item, inconsistent mesh topology or a buffer above `max_buffer_size`.
    pub fn prepare(
        device: &Device,
        queue: &Queue,
        target: TargetFormat,
        list: &DrawList,
    ) -> Result<Self, PrepareError> {
        let limits = device.limits();
        if limits.max_vertex_buffers < 2 {
            return Err(PrepareError::Device(DeviceError::VertexBuffers {
                required: 2,
                available: limits.max_vertex_buffers,
            }));
        }
        if limits.max_vertex_attributes < 4 {
            return Err(PrepareError::Device(DeviceError::VertexAttributes {
                required: 4,
                available: limits.max_vertex_attributes,
            }));
        }
        list.validate(&target.capabilities(device))?;
        let plan = FramePlan::from_draw_list(list)?;
        let quad_vertices = if plan.quad_instances.is_empty() {
            None
        } else {
            Some(upload(
                device,
                queue,
                "animator quad vertices",
                &unit_quad_vertex_bytes(),
                BufferUsages::VERTEX,
            )?)
        };
        let quad_indices = if quad_vertices.is_some() {
            Some(upload(
                device,
                queue,
                "animator quad indices",
                &index_bytes(&UNIT_QUAD_INDICES),
                BufferUsages::INDEX,
            )?)
        } else {
            None
        };
        let quad_instances = if plan.quad_instances.is_empty() {
            None
        } else {
            Some(upload(
                device,
                queue,
                "animator quad instances",
                &quad_instance_bytes(&plan.quad_instances),
                BufferUsages::VERTEX,
            )?)
        };
        let mesh_vertices = if plan.mesh_vertices.is_empty() {
            None
        } else {
            Some(upload(
                device,
                queue,
                "animator mesh vertices",
                &mesh_vertex_bytes(&plan.mesh_vertices),
                BufferUsages::VERTEX,
            )?)
        };
        let mesh_indices = if plan.mesh_indices.is_empty() {
            None
        } else {
            Some(upload(
                device,
                queue,
                "animator mesh indices",
                &index_bytes(&plan.mesh_indices),
                BufferUsages::INDEX,
            )?)
        };
        Ok(Self {
            format: target.format(),
            plan,
            quad_vertices,
            quad_indices,
            quad_instances,
            mesh_vertices,
            mesh_indices,
        })
    }

    /// The plan this frame was prepared from.
    #[must_use]
    pub const fn plan(&self) -> &FramePlan {
        &self.plan
    }

    /// Target format the host accepted.
    #[must_use]
    pub const fn target_format(&self) -> TextureFormat {
        self.format
    }

    /// Record this frame's batches into the caller-owned pass.
    ///
    /// The pass keeps the caller's load, store, viewport, scissor and sample
    /// count. The adapter sets vertex buffers, the index buffer and the draws,
    /// and asks `host` for the pipeline and bind groups of each batch. It does
    /// not submit, clear or end anything.
    pub fn draw(&self, pass: &mut RenderPass<'_>, host: &impl HostBatches) {
        for draw in &self.plan.draws {
            match draw.kind {
                DrawKind::InstancedQuads => {
                    let (Some(vertices), Some(indices), Some(instances)) = (
                        &self.quad_vertices,
                        &self.quad_indices,
                        &self.quad_instances,
                    ) else {
                        continue;
                    };
                    pass.set_vertex_buffer(0, vertices.slice(..));
                    pass.set_vertex_buffer(1, instances.slice(..));
                    pass.set_index_buffer(indices.slice(..), wgpu::IndexFormat::Uint32);
                    host.begin_batch(pass, &draw.key, draw.kind);
                    pass.draw_indexed(0..UNIT_QUAD_INDICES.len() as u32, 0, draw.instances.clone());
                }
                DrawKind::Triangles => {
                    let (Some(vertices), Some(indices)) = (&self.mesh_vertices, &self.mesh_indices)
                    else {
                        continue;
                    };
                    pass.set_vertex_buffer(0, vertices.slice(..));
                    pass.set_index_buffer(indices.slice(..), wgpu::IndexFormat::Uint32);
                    host.begin_batch(pass, &draw.key, draw.kind);
                    pass.draw_indexed(draw.indices.clone(), 0, 0..1);
                }
            }
        }
    }
}

impl fmt::Debug for PreparedFrame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PreparedFrame")
            .field("format", &self.format)
            .field("draws", &self.plan.draws.len())
            .field("quad_instances", &self.plan.quad_instances.len())
            .field("mesh_indices", &self.plan.mesh_indices.len())
            .finish_non_exhaustive()
    }
}

fn unit_quad_vertex_bytes() -> Vec<u8> {
    let mut bytes = Vec::with_capacity(UNIT_QUAD_VERTICES.len() * 8);
    for vertex in UNIT_QUAD_VERTICES {
        bytes.extend_from_slice(&vertex[0].to_le_bytes());
        bytes.extend_from_slice(&vertex[1].to_le_bytes());
    }
    bytes
}

fn quad_instance_bytes(instances: &[QuadInstance]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(instances.len() * QuadInstance::BYTE_SIZE);
    for instance in instances {
        bytes.extend_from_slice(&instance.to_le_bytes());
    }
    bytes
}

fn mesh_vertex_bytes(vertices: &[MeshVertex]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vertices.len() * MeshVertex::BYTE_SIZE);
    for vertex in vertices {
        bytes.extend_from_slice(&vertex.to_le_bytes());
    }
    bytes
}

fn index_bytes(indices: &[u32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(indices.len() * 4);
    for index in indices {
        bytes.extend_from_slice(&index.to_le_bytes());
    }
    bytes
}

fn upload(
    device: &Device,
    queue: &Queue,
    label: &'static str,
    bytes: &[u8],
    usage: BufferUsages,
) -> Result<Buffer, PrepareError> {
    let size = bytes.len() as u64;
    let limit = device.limits().max_buffer_size;
    if size > limit {
        return Err(PrepareError::BufferTooLarge {
            buffer: label,
            bytes: size,
            limit,
        });
    }
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size,
        usage: usage | BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    queue.write_buffer(&buffer, 0, bytes);
    Ok(buffer)
}
