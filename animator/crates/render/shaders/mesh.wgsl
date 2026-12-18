// Reference indexed-mesh shader for the animator draw list.
//
// This is the production mesh pass, published as text like the sprite pass. The
// host owns this pipeline, its primitive state, its blend state and its bind
// groups; the shader only maps uploaded triangle vertices to clip space and
// samples the clamped atlas region.
//
// Group 0 is one uniform per draw: the physical target size, the atlas region
// that draw samples in normalized texture coordinates, one texel in the same
// units, the draw's straight RGBA light tint and its dark tint end. It extends
// the sprite pass's 32-byte `SpriteUniforms` with those two ends, and reuses
// the same group 0 binding, so a host binds one 64-byte mesh uniform through
// the sprite uniform layout.
// Group 1 is the shared atlas texture and its clamp-to-edge sampler.
//
// Vertex slot 0 is the 16-byte indexed-mesh vertex: `Float32x2` position at
// offset 0 and `Float32x2` region-relative UV at offset 8, matching
// `MESH_VERTEX_ATTRIBUTES`. Indices are `Uint32` into the same slot.
//
// Positions arrive in physical pixels, so the camera projection, the mirroring
// and the single Y flip already happened on the CPU in the draw list. The
// vertex stage only maps pixels to clip space, which makes a document-space
// counter-clockwise triangle counter-clockwise in clip space.
//
// The fragment stage maps the interpolated region-relative UV into the atlas
// and clamps it to the region's outer texel centres. Without that clamp a
// bilinear tap of a UV on an interior region edge reads the neighbouring
// region, because one texture holds every region of an asset. Clamping to texel
// centres keeps every tap inside the region and leaves the interior untouched;
// a region one texel wide collapses to that texel's centre.
//
// `MeshFrame` extends the sprite pass's 32-byte region uniform with the two
// straight RGBA tint ends: the sampled texel and the draw's two-color gain are
// applied once, then premultiplied for the host's fixed-function blend state,
// exactly like the sprite pass. Identical ends reproduce the single tint.

struct MeshFrame {
    target_px: vec2f,
    region_min: vec2f,
    region_max: vec2f,
    texel_size: vec2f,
    tint: vec4f,
    dark: vec4f,
};

@group(0) @binding(0) var<uniform> frame: MeshFrame;

@group(1) @binding(0) var atlas: texture_2d<f32>;
@group(1) @binding(1) var atlas_sampler: sampler;

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
};

fn to_clip(pixel: vec2f) -> vec4f {
    return vec4f(pixel / frame.target_px * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@vertex
fn vs_mesh(
    @location(0) position_px: vec2f,
    @location(1) uv: vec2f,
) -> VertexOut {
    var out: VertexOut;
    out.position = to_clip(position_px);
    out.uv = uv;
    return out;
}

// Region-relative UV in `0..=1` to the atlas UV that samples the region's outer
// texel centres at its edges.
fn region_uv(uv: vec2f) -> vec2f {
    let inset = frame.texel_size * 0.5;
    let low = frame.region_min + inset;
    let high = max(frame.region_max - inset, low);
    return clamp(mix(frame.region_min, frame.region_max, uv), low, high);
}

// Two-color tint gain for one sampled texel, in straight non-premultiplied
// RGBA. Identical ends reproduce the single tint exactly, so the exact-
// equality branch keeps the legacy path bit-for-bit unchanged.
fn tint_gain(dark: vec4f, light: vec4f, source: vec3f) -> vec4f {
    if (all(dark == light)) {
        return light;
    }
    let luma = clamp(dot(source, vec3f(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    return mix(dark, light, luma);
}

@fragment
fn fs_mesh(in: VertexOut) -> @location(0) vec4f {
    let texel = textureSample(atlas, atlas_sampler, region_uv(in.uv));
    let gain = tint_gain(frame.dark, frame.tint, texel.rgb);
    let straight = texel * gain;
    return vec4f(straight.rgb * straight.a, straight.a);
}
