// Reference sprite shader for the animator draw list.
//
// The host owns this pipeline, its blend state and its bind groups; the shader
// is published as text so both reference hosts can use the same source instead
// of re-deriving the UV rules.
//
// Group 0 is one uniform per draw: the physical target size, the atlas region
// that draw samples in normalized texture coordinates, and one texel in the
// same units. Group 1 is the shared atlas texture and its clamp-to-edge
// sampler. Vertex locations match the 64-byte `QuadInstance` instance layout in
// vertex slot 1 plus the unit quad in slot 0.
//
// Positions arrive in physical pixels, so the camera projection, the mirroring
// and the single Y flip already happened on the CPU in the draw list. The
// vertex stage only maps pixels to clip space.
//
// The fragment stage maps the interpolated region-relative UV into the atlas
// and clamps it to the region's outer texel centres. Without that clamp a
// bilinear tap of a UV on an interior region edge reads the neighbouring
// region, because one texture holds every region of an asset. Clamping to texel
// centres keeps every tap inside the region and leaves the interior untouched;
// a region one texel wide collapses to that texel's centre.

struct SpriteFrame {
    target_px: vec2f,
    region_min: vec2f,
    region_max: vec2f,
    texel_size: vec2f,
};

@group(0) @binding(0) var<uniform> frame: SpriteFrame;

@group(1) @binding(0) var atlas: texture_2d<f32>;
@group(1) @binding(1) var atlas_sampler: sampler;

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) dark: vec4f,
};

fn to_clip(pixel: vec2f) -> vec4f {
    return vec4f(pixel / frame.target_px * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@vertex
fn vs_sprite(
    @location(0) corner: vec2f,
    @location(1) center: vec2f,
    @location(2) size: vec2f,
    @location(3) uv_rect: vec4f,
    @location(4) color: vec4f,
    @location(5) dark: vec4f,
) -> VertexOut {
    var out: VertexOut;
    out.position = to_clip(center + (corner - vec2f(0.5, 0.5)) * size);
    out.uv = mix(uv_rect.xy, uv_rect.zw, corner);
    out.color = color;
    out.dark = dark;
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
// RGBA. The source luminance weights the dark end at its darkest and the light
// end at its brightest, so identical ends reproduce the single tint exactly and
// the exact-equality branch keeps the legacy path bit-for-bit unchanged.
fn tint_gain(dark: vec4f, light: vec4f, source: vec3f) -> vec4f {
    if (all(dark == light)) {
        return light;
    }
    let luma = clamp(dot(source, vec3f(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    return mix(dark, light, luma);
}

// The sampled texel and the instance's two-color gain are applied once, then
// the straight result is premultiplied for the host's fixed-function blend
// state: every mode composites `rgb * alpha, alpha`.
@fragment
fn fs_sprite(in: VertexOut) -> @location(0) vec4f {
    let texel = textureSample(atlas, atlas_sampler, region_uv(in.uv));
    let gain = tint_gain(in.dark, in.color, texel.rgb);
    let straight = texel * gain;
    return vec4f(straight.rgb * straight.a, straight.a);
}
