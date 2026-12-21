# Avengine Animator 2D Editor

Turn layered artwork into an animated character in your browser. Build a skeleton, attach PNG or WebP parts, then pose the rig and fine-tune the timing of each movement. Preview the result as you work and export an animated GIF or WebP, a video or a PNG sequence to share.

**[Launch Online Editor](https://nazgull30.github.io/avengine-animator2d-editor/)** — no installation needed. Use a desktop browser with WebGPU; the editor falls back to WebGL2 when WebGPU is missing.

| Feature | Online (GitHub Pages) | Local |
| --- | :---: | :---: |
| Rigging, posing and keyframe editing | ✅ | ✅ |
| Orbit example and in-app Help | ✅ | ✅ |
| Project files, GIF, WebP, video, PNG sequence and sprite sheet export | ✅ | ✅ |
| Interactive Review Player HTML export | ✅ | ✅ |
| MCP and AI assistant control | ❌ | ✅ |

GitHub Pages serves static files without the local MCP server. The standalone stdio server, project and asset file access and native previews need a [local run](#quick-start); the static site keeps the interactive editor.

[Quick start](#quick-start) · [AI-assisted editing](#ai-assisted-editing) · [Try Orbit](#try-orbit) · [Rust in an engine](#use-the-rust-libraries-in-an-engine) · [Editor guide](animator/editor/README.md) · [Developer tools](#developer-tools)

![Orbit’s robot rig on the editor stage with the joint hierarchy, inspector and animation timeline](docs/images/editor.png)

## Quick start

For MCP, install **Git LFS** and **Node.js 22.12+** with npm. Clone the repository with Git LFS, install the editor dependencies and start the local editor:

```sh
git lfs install
git clone https://github.com/nazgull30/avengine-animator2d-editor.git animator-editor
cd animator-editor
git lfs pull
npm run animator
```

The studio is Node-only: the editor, the launcher and the local MCP server need no Rust toolchain, because the WebAssembly package in `animator/crates/wasm/pkg` ships prebuilt. The first launch runs `npm ci` in `animator/editor` when its dependencies are missing, builds the editor and opens a browser tab. Later launches reuse up-to-date builds. Keep the terminal open while editing. Press **Ctrl+C** there to stop the server.

Rust is only needed to change the document store, sampler or batch CLI: rebuild the WebAssembly package with `animator/crates/wasm/build.sh` and the CLI with Cargo. See the [MCP guide](animator/mcp/README.md) and the [developer guide](AGENTS.md) for those commands.

PNG and static WebP textures (lossy or lossless, with straight alpha) load in the editor; native previews decode the same formats and refuse animated WebP. Image bindings and the shared image validation bound textures to 8192 pixels per side and 16,777,216 pixels; shared WebP decoding also caps encoded input at 32 MiB. Malformed, truncated or oversized files report a format or limit error and leave any previous binding intact. The renderer uploads textures only up to 2048 px per side, so larger images cannot be rendered or previewed even when the decoder accepts them; MCP asset files and atlas sheets are separately capped at 16 MiB. Native previews need a locally built Rust sidecar (`cargo build --offline --manifest-path consumers/native-preview/Cargo.toml`); no prebuilt native binary is downloaded.

### Build the static site

Run these commands from the repository root instead of starting the launcher:

```sh
npm --prefix animator/editor ci
npm run build:pages
```

Serve the contents of `animator/editor/dist/` over HTTP or HTTPS, including `.nojekyll`. The Pages build type-checks the editor, uses relative asset URLs (`./`) and omits the MCP connection controls and bridge startup. No application server is needed.

To package that build as a versioned static ZIP for a nested path such as
`/releases/v0.1.0/`, run `node scripts/pack-web.mjs`; the archive carries the
third-party notices and the exact `license.txt` of every licensed example pack.
Use `docs/releasing.md` for the release procedure.

### Run it without Rust or npm

[`scripts/pack-editor.mjs`](scripts/portable.md) turns a built checkout into one portable ZIP folder that runs offline with Node 22.12 alone: no `npm install`, no Rust toolchain, no registry or network access.

```sh
node scripts/pack-editor.mjs /absolute/path/animator-portable.zip
unzip animator-portable.zip && cd avengine-animator-portable
node start.mjs --no-open
```

The same folder carries the standalone MCP server, so an agent needs no checkout either:

```sh
node animator/mcp/server.mjs
```

## AI-assisted editing

Bring your own AI assistant with Model Context Protocol (MCP) support. The **standalone stdio server** (`node animator/mcp/server.mjs`, or `npm run mcp`) edits and analyzes a document in its own session; no browser or running launcher is involved. With `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` set it also opens and saves project files and binds their textures, keeps a file-backed motion library and, with the native sidecar, renders preview PNGs.

Try this with [Orbit](#try-orbit) and a connected assistant. Ask it to analyze **Reach** for acceleration peaks, show the wrist poses around the sharpest change and move one keyframe to soften the motion. Compare the same frames again with `animator_native_preview`. If you prefer the original timing, ask the assistant to undo the edit with `animator_undo`.

The server and its files stay on this machine. That does not make a session private — whatever the assistant reads, documents and preview images included, goes to its own provider, so check that before opening private artwork. See the [MCP guide](animator/mcp/README.md) for the stdio server, project roots and available tools. Agents working in this repository can start with the [animator MCP skill](.agents/skills/animator-mcp/SKILL.md).

Edits can also be addressed by target: `animator_select` reads named nodes, clips, slots, layers and events, and `animator_patch` applies one atomic batch at a `base_revision`, so a stale or refused patch writes nothing. See [targeted editing](animator/mcp/tests/targets.md).

A project folder is the agent handoff: set `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to it, open `animator.ron` with `animator_project`, bind textures with `animator_assets` and save with the same tool. Previews return base64 PNGs inside the tool result; besides guarded project, asset and review outputs, nothing writes PNG or video bytes to a path. In-tab GIF, WebP, video and PNG sequence export and portable ZIP transfers stay browser features. The [retirement record](docs/bridge-retirement-audit.md) lists every limitation and the standalone alternatives.

With a configured project root, the standalone MCP tool `animator_export_html` publishes an interactive Review Player HTML file to a relative output path. The browser editor exports only the current character with one, many or all clips, while the standalone MCP tool also exports ordered multiple characters from relative project files. Both play live through the embedded Rust WASM runtime with WebGL2 required in the recipient browser, and both warn that interactive HTML embeds rig data and textures that recipients can extract. Existing GIF, WebP, video and PNG sequence exports stay separate editor features. See [Review Player HTML export](animator/mcp/README.md#review-player-html-export).

## Try Orbit

1. Press **F1** and choose **Help > Orbit > Open Orbit example**.
2. In **Animate**, press **Play** to watch **Wave**.
3. Pause, choose **Reach** above the timeline and play again. Select **Upper arm.R** and turn on **Show skeleton** to see how the elbow follows the wrist.

![Animated GIF of Orbit raising one arm and waving](docs/images/orbit-wave.gif)

*Wave, exported from the editor.*

Try [changing the first curve in Reach](examples/README.md) to make the hand move sooner. You can also open [Orbit as a ZIP](examples/orbit.zip) with **Project > Open Package**.

## Make your own animation

- **Set up the rig.** Choose **New**, add joints in **Setup** and attach artwork in slots. Use skins to swap parts while keeping the same skeleton.
- **Shape the motion.** Create a clip, set keyframes and adjust easing in **Graph**. Use inverse kinematics to guide a limb or add spring motion to a chain of joints.
- **Share a preview.** Export an animated GIF or WebP, or choose a video format supported by your browser. For compositing or frame-by-frame work, export a PNG sequence as one ZIP with transparent RGBA frames, or a sprite sheet as one padded PNG grid of the same frames. Available video encoders vary by browser and device.
- **Share an interactive review.** Choose **Export → Review Player (.html)** to publish the current character with one, many or all clips as one autonomous HTML file that plays live through the embedded Rust WASM runtime (WebGL2 required). It works offline and embeds the rig document and bound textures, so recipients can extract the character, its animations and artwork; share it only with trusted recipients. The browser editor exports only the current character; multi-character decks stay in the standalone MCP tool. Existing GIF, WebP, video and PNG sequence export stays separate.
- **Inspect and assemble artwork.** **Project > Inspect texture atlas…** opens the texture atlas viewer, where **All textures** shows every project texture as a thumbnail grid before jumping to a page and region. **Layered assembly** previews the current slot and attachment with its cropped artwork and pivot while you place separate parts; see the [assembly workflows](docs/character-assembly-workflows.md).
- **Follow each change.** The footer shows the latest session activity. Open the [activity console](animator/editor/README.md#activity-console) to review, copy or clear recent edits, renders and refused actions, or detach it into a live separate window; unavailable **Edit mesh** states explain the next step in place.

### Save the editable project

Choose **Project > Save Project As…** to keep `animator.ron` and its textures together in a folder. Use **Export Package ZIP** for a portable copy with the same layout. If your browser opens folders read-only, save a ZIP and reopen it with **Open Package**.

Loose RON and JSON files store image references only. Rebind the artwork when you reopen one. Recovery drafts and saved motions live in the current browser profile, so keep a separate project copy.

See the [editor guide](animator/editor/README.md) for the full workflow, including [image bindings](animator/editor/src/assets/README.md), [layers and masks](animator/editor/src/layers/README.md), [poses](animator/editor/src/poses/README.md) and [portable projects](animator/editor/src/portable/README.md).

## Use the Rust libraries in an engine

The document format, sampler and edit store are plain Rust crates, so a game or engine can load a saved project and evaluate its poses without WebAssembly, React or a browser renderer in the build. No crate here is published to a registry: use a checkout or a pinned Git revision.

Place your crate next to this checkout inside the same parent folder:

```text
my-game/                     # your crate
avengine-animator2d-editor/  # this checkout, sibling of my-game
```

Then point Cargo at the two crates a loader and sampler need:

```toml
# my-game/Cargo.toml
[dependencies]
avengine-animator-runtime = { path = "../avengine-animator2d-editor/animator/crates/runtime" }
avengine-animator-schema = { path = "../avengine-animator2d-editor/animator/crates/schema" }
```

`avengine-animator-schema` parses and validates the document; `avengine-animator-runtime` samples a clip, resolves slots and orders the drawables. This program loads either saved format, samples **Wave** from Orbit at 0.75 seconds and prints the world position of the head joint:

```rust
// my-game/src/main.rs
use std::path::Path;

use avengine_animator_runtime::{SampleRequest, sample};
use avengine_animator_schema::AnimDocument;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args().nth(1).ok_or("pass a project document path")?;
    let text = std::fs::read_to_string(&path)?;
    let document = if Path::new(&path).extension().is_some_and(|ext| ext == "ron") {
        AnimDocument::from_ron(&text)?
    } else {
        AnimDocument::from_json(&text)?
    };

    let pose = sample(&document, &SampleRequest::clip("wave", "orbit", 0.75))?;
    let head = pose
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "head")
        .ok_or("the project has no head joint")?;

    println!(
        "{:.2}s: {} nodes, {} drawables, head at ({:.1}, {:.1})",
        pose.time_s,
        pose.nodes.len(),
        pose.drawables.len(),
        head.world.tx,
        head.world.ty
    );
    Ok(())
}
```

```sh
cargo run -- ../avengine-animator2d-editor/animator/editor/demo/orbit.json
# 0.75s: 12 nodes, 11 drawables, head at (0.0, 199.0)
```

Sampling is a pure function of the validated document, clip, pose, skin and time in seconds, so the engine keeps its own playback clock and asks for a pose whenever a frame needs one. The sample carries node locals and world matrices, concrete pivots and a resolved draw order; loading textures, building meshes and drawing them stay in your renderer. The runtime opens no window and needs no graphics device.

Editing is optional. Add `avengine-animator-document` only when an engine writes animation data: its `DocumentStore` applies each command to a staged clone behind a revision check and keeps undo and redo. For a fixed build, replace both path dependencies with one Git revision:

```toml
[dependencies]
avengine-animator-runtime = { git = "https://github.com/nazgull30/avengine-animator2d-editor.git", rev = "<commit>" }
avengine-animator-schema = { git = "https://github.com/nazgull30/avengine-animator2d-editor.git", rev = "<commit>" }
```

Both entries need the same `rev`: one dependency at a different revision compiles a second copy of the schema types. Commit the resulting `Cargo.lock` so every build resolves that same commit.

Read the [sampling contract](animator/README.md#sampling-contract), the [runtime guide](animator/crates/runtime/README.md#api) and the [document guide](animator/crates/document/README.md#api); `cargo doc --open -p avengine-animator-runtime` builds the API reference from the checkout.

### Draw the frame with the wgpu renderer

`avengine-animator-render` turns a `Frame` into a draw list in target pixels and, behind its optional `wgpu` feature, into the buffers and draws for one pass. It creates no instance, adapter, device, queue, surface, pipeline, shader module, bind group or submission: the engine keeps every one of those and asks the animator only what to draw. The same path feeds a windowed surface attachment and an offscreen target.

Add the renderer beside the loader and sampler, and pin the host's own `wgpu` to the same release the renderer maps types onto:

```toml
# my-game/Cargo.toml
[dependencies]
avengine-animator-render = { path = "../avengine-animator2d-editor/animator/crates/render", features = ["wgpu"] }
avengine-animator-runtime = { path = "../avengine-animator2d-editor/animator/crates/runtime" }
avengine-animator-schema = { path = "../avengine-animator2d-editor/animator/crates/schema" }
# The host chooses the backend and the shader front end; the renderer only maps
# blend, limit and capability types and never requests a device itself.
wgpu = { version = "=30.0.1", default-features = false, features = ["std", "metal", "wgsl"] }
futures-lite = "2"
```

`=30.0.1` is the compatible release: the renderer pins the same version with `default-features = false` and only `std`, so Cargo unifies the two and your own feature list is what enables a backend, `wgsl` and anything else you need. `REQUIRED_FEATURES` is `Features::empty()`, so the renderer requests no adapter feature of its own. For a fixed build, pin the three crates to one Git `rev` as above and commit the resulting `Cargo.lock`.

The whole host fits in one file: the engine owns the device, the target, the pipelines built from the published WGSL and the pass, and the renderer supplies the per-frame geometry and the per-batch uniform.

<details>
<summary>Complete host example: creating the device, building the published pipelines and preparing a frame</summary>

```rust
// my-game/src/main.rs
use avengine_animator_render::{
    BatchKey, BatchTexture, DrawKind, Frame, GpuAtlas, HostBatches, MESH_VERTEX_ATTRIBUTES,
    MESH_VERTEX_BYTES, MESH_WGSL, MeshUniforms, PreparedFrame, Presentation, QuadInstance,
    RenderResources, SPRITE_WGSL, SpriteUniforms, TargetFormat, TextureColorSpace, TextureImage,
    batch_texture_inputs, blend_state, placeholder_texel,
};
use avengine_animator_runtime::SampleRequest;
use avengine_animator_schema::{AnimDocument, BlendMode};
use wgpu::util::DeviceExt;

const WIDTH: u32 = 800;
const HEIGHT: u32 = 600;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 1. The host owns the instance, adapter, device, queue and colour target.
    let instance = wgpu::Instance::default();
    let adapter = futures_lite::future::block_on(
        instance.request_adapter(&wgpu::RequestAdapterOptions::default()),
    )?;
    let (device, queue) = futures_lite::future::block_on(adapter.request_device(
        &wgpu::DeviceDescriptor {
            required_limits: wgpu::Limits::downlevel_defaults(),
            ..Default::default()
        },
    ))?;
    let target = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("game target"),
        size: wgpu::Extent3d { width: WIDTH, height: HEIGHT, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target_view = target.create_view(&wgpu::TextureViewDescriptor::default());

    // 2. The host decodes its own artwork and uploads straight-alpha RGBA8.
    let image = TextureImage::from_rgba8("fabric", 2, 2, TextureColorSpace::Srgb, vec![255; 16])?;
    let mut resources = RenderResources::new(1);
    resources.load(&device, &queue, [&image]);
    let pipelines = Pipelines::new(&device, &queue);
    let sampler = GpuAtlas::sampler(&device);

    // 3. Load the project, sample one clip and build this frame's draw list.
    let text = std::fs::read_to_string("examples/fabric/animator.ron")?;
    let document = AnimDocument::from_ron(&text)?;
    let request = SampleRequest::clip("breeze", document.skins[0].id.clone(), 0.5);
    let presentation = Presentation::new(
        document.units.pixels_per_unit,
        0.5,
        [f64::from(WIDTH) / 2.0, f64::from(HEIGHT) / 2.0],
        f64::from(HEIGHT),
    );
    let frame = Frame::from_document(&document, &request, presentation)?;

    // 4. Prepare the frame's buffers, then record them into the host's pass.
    let prepared =
        PreparedFrame::prepare(&device, &queue, TargetFormat::new(FORMAT)?, &frame.list)?;
    let batches = Batches {
        device: &device,
        pipelines: &pipelines,
        sampler: &sampler,
        resources: &resources,
        size_px: [WIDTH as f32, HEIGHT as f32],
    };
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("game pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &target_view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        prepared.draw(&mut pass, &batches);
    }
    queue.submit([encoder.finish()]);
    println!("{} draws prepared", prepared.plan().draws.len());
    Ok(())
}

/// One pipeline per draw kind and blend mode. This host builds the default
/// mode and repeats `blend_state` for additive, multiply and screen.
struct Pipelines {
    uniform: wgpu::BindGroupLayout,
    atlas: wgpu::BindGroupLayout,
    sprite: wgpu::RenderPipeline,
    mesh: wgpu::RenderPipeline,
    white: wgpu::TextureView,
}

impl Pipelines {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let uniform = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("uniform layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let texture = wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable: true },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        };
        let atlas = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("atlas layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: texture,
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("pipeline layout"),
            bind_group_layouts: &[Some(&uniform), Some(&atlas)],
            immediate_size: 0,
        });
        let shader = |source: &str| {
            device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: None,
                source: wgpu::ShaderSource::Wgsl(source.into()),
            })
        };
        const CORNER: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x2];
        const INSTANCE: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![
            1 => Float32x2, 2 => Float32x2, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4
        ];
        let vertex: [wgpu::VertexAttribute; 2] = MESH_VERTEX_ATTRIBUTES.map(
            |(shader_location, offset, _components)| wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x2,
                offset,
                shader_location,
            },
        );
        let sprite = pipeline(
            device,
            &layout,
            (&shader(SPRITE_WGSL), "vs_sprite", "fs_sprite"),
            &[
                Some(wgpu::VertexBufferLayout {
                    array_stride: 8,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &CORNER,
                }),
                Some(wgpu::VertexBufferLayout {
                    array_stride: QuadInstance::BYTE_SIZE as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &INSTANCE,
                }),
            ],
        );
        let mesh = pipeline(
            device,
            &layout,
            (&shader(MESH_WGSL), "vs_mesh", "fs_mesh"),
            &[Some(wgpu::VertexBufferLayout {
                array_stride: MESH_VERTEX_BYTES as u64,
                step_mode: wgpu::VertexStepMode::Vertex,
                attributes: &vertex,
            })],
        );
        let white = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("placeholder texel"),
            size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: FORMAT,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &white,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &placeholder_texel(FORMAT),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4),
                rows_per_image: Some(1),
            },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );
        Self {
            uniform,
            atlas,
            sprite,
            mesh,
            white: white.create_view(&wgpu::TextureViewDescriptor::default()),
        }
    }
}

fn pipeline(
    device: &wgpu::Device,
    layout: &wgpu::PipelineLayout,
    (shader, vertex_entry, fragment_entry): (&wgpu::ShaderModule, &str, &str),
    buffers: &[Option<wgpu::VertexBufferLayout<'_>>],
) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: None,
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some(vertex_entry),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            buffers,
        },
        primitive: wgpu::PrimitiveState::default(),
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        fragment: Some(wgpu::FragmentState {
            module: shader,
            entry_point: Some(fragment_entry),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format: FORMAT,
                blend: blend_state(BlendMode::Normal),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        multiview_mask: None,
        cache: None,
    })
}

/// The host's answer to the renderer's per-batch request: bind the pipeline,
/// the per-draw uniform and the atlas view that batch needs.
struct Batches<'a> {
    device: &'a wgpu::Device,
    pipelines: &'a Pipelines,
    sampler: &'a wgpu::Sampler,
    resources: &'a RenderResources,
    size_px: [f32; 2],
}

impl HostBatches for Batches<'_> {
    fn begin_batch(
        &self,
        pass: &mut wgpu::RenderPass<'_>,
        key: &BatchKey,
        kind: DrawKind,
        tint: [f32; 4],
        dark: [f32; 4],
    ) {
        let (view, inputs) = match &key.texture {
            Some(asset) => match self.resources.batch_texture(asset) {
                BatchTexture::Resident(texture) => {
                    (texture.view(), batch_texture_inputs(key.region, Some(texture.size())))
                }
                BatchTexture::Missing(_) => {
                    (&self.pipelines.white, batch_texture_inputs(key.region, None))
                }
            },
            None => (&self.pipelines.white, batch_texture_inputs(key.region, None)),
        };
        let (pipeline, bytes) = match kind {
            DrawKind::InstancedQuads => (
                &self.pipelines.sprite,
                SpriteUniforms::new(self.size_px, inputs.region, inputs.texture_px)
                    .expect("valid sprite uniform")
                    .to_le_bytes()
                    .to_vec(),
            ),
            DrawKind::Triangles => (
                &self.pipelines.mesh,
                MeshUniforms::new(self.size_px, inputs.region, inputs.texture_px, tint, dark)
                    .expect("valid mesh uniform")
                    .to_le_bytes()
                    .to_vec(),
            ),
        };
        let buffer = self
            .device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: None,
                contents: &bytes,
                usage: wgpu::BufferUsages::UNIFORM,
            });
        let uniforms = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.pipelines.uniform,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.as_entire_binding(),
            }],
        });
        let atlas = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.pipelines.atlas,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view) },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(self.sampler),
                },
            ],
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &uniforms, &[]);
        pass.set_bind_group(1, &atlas, &[]);
    }
}
```

</details>

The pieces a host has to get right:

- **Target format.** `TargetFormat::new` takes a non-sRGB colour format, here `Rgba8Unorm`, and rejects an sRGB, depth or stencil format, because the document and the editor preview blend in encoded channel space. The pipelines' `ColorTargetState::format` must be that same format. Texture uploads are always `Rgba8Unorm` too; substituting `Rgba8UnormSrgb` would decode on sample and change alpha-edge values.
- **Textures.** The renderer never opens a file. A host decodes its PNG or WebP and passes straight-alpha RGBA8 to `TextureImage::from_rgba8`, which rejects a zero or above-2048 dimension and a buffer of the wrong length. `RenderResources::load` uploads one texture per stable asset id, `replace` swaps edited bytes under the same id, `release` and `clear` drop them, and `rebind` drops every texture after the host recreates its device. The sampler is linear, one mip level and `ClampToEdge` on every axis.
- **Frame lifecycle.** `Frame::from_document` samples, resolves the meshes and builds the draw list in one call. `PreparedFrame::prepare` validates that list against the device's capabilities and limits, creates the frame's vertex, index, instance and uniform buffers and fills them with `Queue::write_buffer`; it submits nothing, so the writes flush with your next submit. `PreparedFrame::draw` records the batches into a pass you opened and never clears, ends or submits it. Prepare a new frame whenever the sampled time or the project changes and drop the previous one; textures and the atlas stay resident across frames.
- **Host responsibilities.** Device and queue, the colour target and its view, the sprite and mesh pipelines built from `SPRITE_WGSL` and `MESH_WGSL` with the layouts `SPRITE_INSTANCE_ATTRIBUTES` and `MESH_VERTEX_ATTRIBUTES` publish, one pipeline per blend mode from `blend_state`, the per-batch bind groups `HostBatches::begin_batch` asks for, the load operation, viewport and scissor, the submission and the present or readback. A second animator instance in the same engine shares that device rather than creating another.
- **Limits.** The renderer opens no window, creates no device and submits nothing, so it cannot stall or pick a backend. Everything before `PreparedFrame` is pure CPU work on `f64`, clipping included. Fragment output is premultiplied, which is why every mode is one fixed-function blend state. `Capabilities` and `DrawList::validate` reject a frame that needs an undeclared blend mode or an atlas region above the device limit, and `check_adapter` with `BASELINE_LIMITS` reports a mobile adapter's shortfall before you request a device.

Read the [render guide](animator/crates/render/README.md) for the draw list, the sprite and mesh passes, the resource lifecycle and the mobile baseline, and the [native render contract](docs/native-render-contract.md) for the division of work. The executable end of that contract is the [native host](consumers/native-render-host/README.md), which samples a real project, renders two clips through one caller-owned device, verifies the readback pixels and rebinds after recreating the device.

## Developer tools

The editor, the local MCP server and the batch command line share one document store and animation sampler: the Rust crates, compiled to WebAssembly for the first two. Start with the [format and sampling contract](animator/README.md) or the [development guide](AGENTS.md), and read the [release readiness audit](docs/release-readiness.md) for what this release delivers, what blocks it and the checks behind those claims.

The [native rendering contract](docs/native-render-contract.md) maps one sampled frame to an engine-neutral draw list and records the Avengine and VFX host conventions, the backend matrix, the reference fixtures and the measured and proposed performance budgets. The optional [render crate](animator/crates/render/README.md) implements the draw-list half, with `wgpu` off by default and no device or pipeline. Measured hosts, devices and untested platforms are consolidated in the [native platform support](docs/native-platform-support.md) evidence page.

The [motion authoring baseline](docs/motion-mcp-baseline.md) records what a real MCP session measured on a biped, a nonhuman and a mechanical rig: which semantics, diagnostics, corrections, generators and previews a private session reaches, what each step costs in milliseconds and bytes, and the gaps that remain in retargeting, key reads and motion feedback.

See the [changelog](CHANGELOG.md) for what each released version contains and [releasing](docs/releasing.md) for the repeatable tag and GitHub Release procedure.

<details>
<summary>Launcher options and troubleshooting</summary>

The launcher serves the production bundle on loopback. It builds the editor with `npm ci` in the editor package when needed and never runs Cargo; the agent server is the separate stdio process.

```sh
npm run animator -- --no-open
npm run animator -- --port 4310
npm run animator -- --help
```

- Use `--port 0` for an automatically selected port. Use `--no-build` to serve existing artifacts. Override the build location with `--dist` or `AVENGINE_ANIMATOR_DIST_DIR`.
- Set `AVENGINE_ANIMATOR_BROWSER` to choose a browser or `AVENGINE_ANIMATOR_NO_OPEN=1` to print the URL without opening a tab.
- `CARGO_TARGET_DIR` and `AVENGINE_BUILD_SLOTS` are read only by the Rust build scripts, not by the launcher.
- If artwork is missing, run `git lfs pull`. If `../crates/wasm/pkg` is missing, the plan names the path it looked for: unpack a release ZIP over the repository root, or, in a checkout with the Rust sources, rebuild the package once with `bash animator/crates/wasm/build.sh animator/crates/wasm/pkg`.

</details>

<details>
<summary>Validate, sample and convert documents from the command line</summary>

These commands use the Rust batch CLI and need the Rust toolchain described in the [format contract](animator/README.md#prerequisites).

```sh
export CARGO_TARGET_DIR="$PWD/runs/animator/target"
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-cli
BIN="$CARGO_TARGET_DIR/debug/avengine-animator-cli"
DOC=animator/editor/demo/orbit.json
"$BIN" validate "$DOC"
"$BIN" inspect "$DOC"
"$BIN" sample "$DOC" --skin orbit --time 0.75 --clip wave
"$BIN" convert "$DOC" --to ron --output orbit.ron
```

Use `apply` with `--commands batch.json --output next.json` to apply an atomic command batch. The CLI protects input files and requires `--force` to replace an existing output. See the [CLI reference](animator/crates/cli/README.md) for command formats and diagnostics.

</details>

<details>
<summary>Start the standalone MCP server</summary>

For a standalone stdio client, run the bundled Node server directly. No build step is required.

```sh
node animator/mcp/server.mjs
npm run mcp                        # same entry point
```

The WebAssembly package it loads is committed; rebuild it only after changing the Rust crates. See the [MCP guide](animator/mcp/README.md).

Set `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` to an absolute project folder to use `animator_project`, `animator_assets`, `animator_psd` and `animator_motion_library`; without it those tools answer `project_unavailable`.

</details>

## Acknowledgements

See [Third-party notices](THIRD_PARTY_NOTICES.md) for the components used by the editor.
