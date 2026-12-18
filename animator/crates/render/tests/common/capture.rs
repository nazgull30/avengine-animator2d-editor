//! Window-free offscreen capture, row-padding stripping and PNG readback.
//!
//! A capture host owns the device, the offscreen target, the pass, the copy and
//! the submission, exactly as a real host does. The crate adapter still records
//! its draws into the host's own pass, so capture never takes ownership of the
//! caller's pass or starts a second one.
//!
//! `wgpu` pads every copied texture row to a 256-byte boundary. [`tight_rows`]
//! drops that padding and keeps the rows in target order: row zero is the top of
//! the image, which is also the first row a PNG stores. Straight-alpha RGBA8
//! bytes pass through unchanged, so a transparent clear stays `[0, 0, 0, 0]` and
//! a partially transparent pixel keeps its exact alpha.
//!
//! Evidence files go to the ignored `runs/native-capture/` directory of the
//! worktree that runs the tests, so a capture never lands in a commit.

use std::path::{Path, PathBuf};

/// Bytes per RGBA8 source pixel.
pub const RGBA8_BYTES: u32 = 4;

/// Row alignment `wgpu` requires for a texture-to-buffer copy.
pub const COPY_BYTES_PER_ROW_ALIGNMENT: u32 = 256;

/// Padded row stride of a texture-to-buffer copy for one width.
#[must_use]
pub fn padded_bytes_per_row(width: u32) -> u32 {
    (width * RGBA8_BYTES).div_ceil(COPY_BYTES_PER_ROW_ALIGNMENT) * COPY_BYTES_PER_ROW_ALIGNMENT
}

/// Drop the alignment padding from mapped rows, keeping top-down order.
///
/// # Panics
///
/// Panics when `mapped` is not exactly `height` padded rows, because a short or
/// over-long readback means the layout, not the image, disagrees.
#[must_use]
pub fn tight_rows(mapped: &[u8], width: u32, height: u32) -> Vec<u8> {
    let stride = padded_bytes_per_row(width) as usize;
    let row_bytes = (width * RGBA8_BYTES) as usize;
    assert_eq!(
        mapped.len(),
        stride * height as usize,
        "mapped readback size for {width}x{height}"
    );
    let mut tight = Vec::with_capacity(row_bytes * height as usize);
    for row in mapped.chunks_exact(stride).take(height as usize) {
        tight.extend_from_slice(&row[..row_bytes]);
    }
    tight
}

/// One decoded or captured straight-alpha RGBA8 image, top row first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CaptureImage {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Tight RGBA8 bytes, `width * height * 4`, top row first.
    pub rgba: Vec<u8>,
}

impl CaptureImage {
    /// Size as `(width, height)` in pixels.
    #[must_use]
    pub const fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }
}

impl CaptureImage {
    /// Wrap tight RGBA8 bytes.
    ///
    /// # Panics
    ///
    /// Panics when the byte length is not exactly `width * height * 4`.
    #[must_use]
    pub fn new(width: u32, height: u32, rgba: Vec<u8>) -> Self {
        assert_eq!(
            rgba.len(),
            width as usize * height as usize * RGBA8_BYTES as usize,
            "tight RGBA8 size for {width}x{height}"
        );
        Self {
            width,
            height,
            rgba,
        }
    }

    /// One pixel as `[r, g, b, a]`, straight alpha.
    ///
    /// # Panics
    ///
    /// Panics outside the image, so a probe coordinate is never silently clamped.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        assert!(x < self.width && y < self.height, "pixel {x},{y} in bounds");
        let offset = (y as usize * self.width as usize + x as usize) * RGBA8_BYTES as usize;
        [
            self.rgba[offset],
            self.rgba[offset + 1],
            self.rgba[offset + 2],
            self.rgba[offset + 3],
        ]
    }

    /// Encode to PNG bytes with the same deterministic settings every time.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, self.width, self.height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::Balanced);
            let mut writer = encoder.write_header().expect("png header");
            writer.write_image_data(&self.rgba).expect("png data");
        }
        bytes
    }

    /// Decode a PNG back into tight top-down straight-alpha RGBA8 bytes.
    ///
    /// # Panics
    ///
    /// Panics when the bytes are not a PNG or do not decode to 8-bit RGBA,
    /// because the capture checks assume one layout.
    #[must_use]
    pub fn decode(bytes: &[u8]) -> Self {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
        decoder.set_transformations(
            png::Transformations::EXPAND
                | png::Transformations::ALPHA
                | png::Transformations::STRIP_16,
        );
        let mut reader = decoder.read_info().expect("png info");
        let mut buffer = vec![0_u8; reader.output_buffer_size().expect("png output size")];
        let info = reader.next_frame(&mut buffer).expect("png frame");
        buffer.truncate(info.buffer_size());
        assert_eq!(
            (info.color_type, info.bit_depth),
            (png::ColorType::Rgba, png::BitDepth::Eight),
            "expected 8-bit RGBA PNG output"
        );
        Self::new(info.width, info.height, buffer)
    }

    /// Write this image as ignored evidence and return its path.
    #[must_use]
    pub fn write_evidence(&self, name: &str) -> PathBuf {
        let path = evidence_path(name);
        std::fs::write(&path, self.encode()).expect("evidence png");
        println!("capture evidence: {}", path.display());
        path
    }
}

/// Directory for ignored capture evidence in this worktree.
#[must_use]
pub fn evidence_dir() -> PathBuf {
    // `CARGO_MANIFEST_DIR` is `animator/crates/render`; the repository root is
    // three ancestors up, so evidence always lands in the testing worktree.
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("repository root")
        .to_path_buf();
    root.join("runs").join("native-capture")
}

/// Path of one evidence PNG, with its directory created.
#[must_use]
pub fn evidence_path(name: &str) -> PathBuf {
    let directory = evidence_dir();
    std::fs::create_dir_all(&directory).expect("evidence directory");
    directory.join(format!("{name}.png"))
}

/// The test capture host: its own offscreen target, pass and submission.
#[cfg(feature = "wgpu")]
pub mod host {
    use std::sync::Mutex;

    use avengine_animator_render::{
        BatchKey, DrawKind, DrawList, GpuAtlas, HostBatches, PreparedFrame, TargetFormat,
        TextureImage,
    };
    use wgpu::{Device, Queue, Texture, TextureView};

    use super::{CaptureImage, padded_bytes_per_row, tight_rows};
    use crate::common::host_device_info;
    use crate::common::mesh_host::{MeshHost, MeshPipelines};
    use crate::common::sprite_host::{SpriteHost, SpritePipeline};

    /// Host stand-in that selects the published sprite pipeline for quad
    /// batches and the triangle pipeline for indexed mesh batches, recording one
    /// shared draw log so the interleaved order stays observable.
    struct InterleavedHost<'a> {
        sprite: SpriteHost<'a>,
        mesh: MeshHost<'a>,
        draws: &'a Mutex<Vec<(BatchKey, DrawKind)>>,
    }

    impl HostBatches for InterleavedHost<'_> {
        fn begin_batch(
            &self,
            pass: &mut wgpu::RenderPass<'_>,
            key: &BatchKey,
            kind: DrawKind,
            tint: [f32; 4],
            dark: [f32; 4],
        ) {
            self.draws
                .lock()
                .expect("draw log")
                .push((key.clone(), kind));
            match kind {
                DrawKind::InstancedQuads => self.sprite.begin_batch(pass, key, kind, tint, dark),
                DrawKind::Triangles => self.mesh.begin_batch(pass, key, kind, tint, dark),
            }
        }
    }

    /// An offscreen `Rgba8Unorm` target a host can capture any number of times.
    pub struct CaptureHost {
        device: Device,
        queue: Queue,
        adapter: wgpu::AdapterInfo,
        size: [u32; 2],
        texture: Texture,
        view: TextureView,
        pipeline: SpritePipeline,
        mesh: MeshPipelines,
        sampler: wgpu::Sampler,
        atlas: GpuAtlas,
        cull: Option<bool>,
        draws: Vec<(BatchKey, DrawKind)>,
    }

    impl CaptureHost {
        /// Create the host device and an offscreen target of `size` pixels.
        ///
        /// Returns `None` when no adapter exists, so a GPU test can skip.
        #[must_use]
        pub fn new(size: [u32; 2]) -> Option<Self> {
            let (device, queue, adapter) = host_device_info()?;
            let pipeline = SpritePipeline::new(&device);
            let mesh = MeshPipelines::new(&device);
            let sampler = GpuAtlas::sampler(&device);
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("animator capture target"),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::COPY_SRC
                    | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            Some(Self {
                device,
                queue,
                adapter,
                size,
                texture,
                view,
                pipeline,
                mesh,
                sampler,
                atlas: GpuAtlas::new(),
                cull: None,
                draws: Vec::new(),
            })
        }

        /// Adapter this capture host runs on.
        #[must_use]
        pub fn adapter(&self) -> &wgpu::AdapterInfo {
            &self.adapter
        }

        /// Target size in physical pixels.
        #[must_use]
        pub fn size(&self) -> [u32; 2] {
            self.size
        }

        /// Select a culling triangle pipeline instead of the draw-both one.
        ///
        /// `Some(true)` names `Cw` as front-facing, `Some(false)` names `Ccw`.
        /// A document-space counter-clockwise triangle reaches clip space
        /// counter-clockwise, because the presentation Y flip is undone by the
        /// pixel-to-clip flip, so `Ccw` draws it and `Cw` culls it.
        pub fn set_cull(&mut self, cull: Option<bool>) {
            self.cull = cull;
        }

        /// Batch keys and geometry shapes recorded by the last capture, in draw
        /// order.
        #[must_use]
        pub fn draws(&self) -> &[(BatchKey, DrawKind)] {
            &self.draws
        }

        /// Record `list` into the host's own pass, submit, map the target back
        /// and return tight top-down RGBA8 bytes.
        ///
        /// The host owns the clear, the pass, the copy and the submission; the
        /// adapter only records draws inside the pass this method opens.
        ///
        /// # Panics
        ///
        /// Panics when the frame cannot be prepared, the pass is invalid or the
        /// buffer cannot be mapped: these are host bugs, not skips.
        pub fn capture(
            &mut self,
            list: &DrawList,
            image: &TextureImage,
            clear: wgpu::Color,
        ) -> Vec<u8> {
            let Self {
                device,
                queue,
                size,
                texture,
                view,
                pipeline,
                mesh,
                sampler,
                atlas,
                cull,
                draws,
                ..
            } = self;
            let (entry, _) = atlas.ensure(device, queue, image);
            let format = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm).expect("format");
            let prepared =
                PreparedFrame::prepare(device, queue, format, list).expect("prepared frame");
            let log = Mutex::new(Vec::new());
            let host = InterleavedHost {
                sprite: SpriteHost {
                    device,
                    pipeline,
                    view: entry.view(),
                    sampler,
                    atlas_px: entry.size(),
                    target_px: [size[0] as f32, size[1] as f32],
                    draws: Mutex::new(Vec::new()),
                },
                mesh: MeshHost {
                    device,
                    pipelines: mesh,
                    view: entry.view(),
                    sampler,
                    atlas_px: entry.size(),
                    target_px: [size[0] as f32, size[1] as f32],
                    cull: *cull,
                    draws: Mutex::new(Vec::new()),
                },
                draws: &log,
            };

            let stride = padded_bytes_per_row(size[0]);
            let staging = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("animator capture readback"),
                size: u64::from(stride) * u64::from(size[1]),
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });

            let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("animator capture"),
            });
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("animator capture pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view,
                        resolve_target: None,
                        depth_slice: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(clear),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                prepared.draw(&mut pass, &host);
            }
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
                        bytes_per_row: Some(stride),
                        rows_per_image: Some(size[1]),
                    },
                },
                wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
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
            let tight = tight_rows(&mapped, size[0], size[1]);
            drop(mapped);
            staging.unmap();
            *draws = log.into_inner().expect("draw log");
            tight
        }

        /// [`Self::capture`] wrapped as a PNG-ready image.
        pub fn capture_image(
            &mut self,
            list: &DrawList,
            image: &TextureImage,
            clear: wgpu::Color,
        ) -> CaptureImage {
            let rgba = self.capture(list, image, clear);
            CaptureImage::new(self.size[0], self.size[1], rgba)
        }
    }
}
