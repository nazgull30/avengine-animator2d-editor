use avengine_animator_image::{
    ImageDecodeError, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS, MAX_WEBP_BYTES, decode_webp,
};

const LOSSLESS_ALPHA: &[u8] = include_bytes!("fixtures/lossless_alpha.webp");
const LOSSLESS_OPAQUE: &[u8] = include_bytes!("fixtures/lossless_opaque.webp");
const LOSSY_ALPHA: &[u8] = include_bytes!("fixtures/lossy_alpha.webp");
const LOSSY_OPAQUE: &[u8] = include_bytes!("fixtures/lossy_opaque.webp");
const ANIMATED: &[u8] = include_bytes!("fixtures/animated.webp");
const OVERSIZED_HEADER: &[u8] = include_bytes!("fixtures/oversized_header.webp");
const OVERSIZED_PIXELS: &[u8] = include_bytes!("fixtures/oversized_pixels.webp");
const TRUNCATED_LOSSY: &[u8] = include_bytes!("fixtures/truncated_lossy.webp");

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn pixel(image: &avengine_animator_image::DecodedImage, x: usize, y: usize) -> [u8; 4] {
    let offset = (y * image.width as usize + x) * 4;
    image.rgba[offset..offset + 4].try_into().unwrap()
}

fn assert_close(actual: [u8; 4], expected: [u8; 4], tolerance: u8) {
    for channel in 0..4 {
        let difference = actual[channel].abs_diff(expected[channel]);
        assert!(
            difference <= tolerance,
            "channel {channel}: {actual:?} differs from {expected:?} by {difference}"
        );
    }
}

#[test]
fn lossless_alpha_is_exact_straight_rgba8() {
    let image = decode_webp(LOSSLESS_ALPHA).unwrap();
    assert_eq!((image.width, image.height), (4, 3));
    assert_eq!(image.rgba.len(), 4 * 3 * 4);
    let expected: [[u8; 4]; 12] = [
        [255, 0, 0, 255],
        [0, 255, 0, 128],
        [0, 0, 0, 0],
        [255, 255, 255, 255],
        [10, 20, 30, 40],
        [200, 100, 50, 200],
        [1, 2, 3, 4],
        [128, 128, 128, 255],
        [0, 0, 0, 0],
        [255, 255, 0, 255],
        [0, 255, 255, 255],
        [255, 0, 255, 255],
    ];
    let expected_bytes: Vec<u8> = expected.iter().flatten().copied().collect();
    assert_eq!(image.rgba, expected_bytes);
    assert_eq!(fnv1a(&image.rgba), 0x3077_198c_de21_12c8);
}

#[test]
fn lossless_opaque_expands_to_opaque_rgba8() {
    let image = decode_webp(LOSSLESS_OPAQUE).unwrap();
    assert_eq!((image.width, image.height), (3, 2));
    let expected: [[u8; 4]; 6] = [
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
        [0, 0, 0, 255],
        [255, 255, 255, 255],
    ];
    let expected_bytes: Vec<u8> = expected.iter().flatten().copied().collect();
    assert_eq!(image.rgba, expected_bytes);
    assert_eq!(fnv1a(&image.rgba), 0x65c8_7238_6391_3f83);
}

#[test]
fn lossy_opaque_decodes_with_opaque_alpha() {
    let image = decode_webp(LOSSY_OPAQUE).unwrap();
    assert_eq!((image.width, image.height), (8, 8));
    assert_eq!(image.rgba.len(), 8 * 8 * 4);
    assert!(image.rgba.chunks_exact(4).all(|rgba| rgba[3] == 255));
    assert_eq!(fnv1a(&image.rgba), 0xdf9f_9b2b_a03f_bc0e);
    assert_close(pixel(&image, 1, 1), [220, 30, 30, 255], 16);
    assert_close(pixel(&image, 6, 1), [30, 200, 40, 255], 16);
    assert_close(pixel(&image, 1, 6), [30, 50, 220, 255], 16);
    assert_close(pixel(&image, 6, 6), [240, 230, 40, 255], 24);
}

#[test]
fn lossy_alpha_is_straight_rgba8() {
    let image = decode_webp(LOSSY_ALPHA).unwrap();
    assert_eq!((image.width, image.height), (8, 8));
    assert_eq!(fnv1a(&image.rgba), 0xe158_fbb3_c3a5_744e);
    assert_eq!(pixel(&image, 1, 1)[3], 255);
    assert_eq!(pixel(&image, 6, 1)[3], 128);
    assert_eq!(pixel(&image, 1, 6)[3], 0);
    assert_eq!(pixel(&image, 6, 6)[3], 200);
    // Straight alpha keeps the RGB of transparent and semi-transparent pixels
    // instead of premultiplying it by the alpha channel.
    let transparent_blue = pixel(&image, 1, 6);
    assert!(transparent_blue[2] > 180, "{transparent_blue:?}");
    assert!(transparent_blue[0] < 80, "{transparent_blue:?}");
    let semi_green = pixel(&image, 6, 1);
    assert!(semi_green[1] > 150, "{semi_green:?}");
    assert!(semi_green[0] < 80, "{semi_green:?}");
}

#[test]
fn rejects_animated_webp() {
    assert_eq!(
        decode_webp(ANIMATED).unwrap_err(),
        ImageDecodeError::Animated
    );
}

#[test]
fn rejects_declared_dimensions_over_shared_limits() {
    assert_eq!(
        decode_webp(OVERSIZED_HEADER).unwrap_err(),
        ImageDecodeError::DimensionsTooLarge {
            width: MAX_IMAGE_DIMENSION + 1,
            height: 1,
        }
    );
    assert_eq!(
        decode_webp(OVERSIZED_PIXELS).unwrap_err(),
        ImageDecodeError::DimensionsTooLarge {
            width: MAX_IMAGE_DIMENSION,
            height: 2049,
        }
    );
    assert!(
        u64::from(MAX_IMAGE_DIMENSION) * u64::from(MAX_IMAGE_DIMENSION)
            > u64::from(MAX_IMAGE_PIXELS)
    );
}

#[test]
fn rejects_truncated_fixture_and_every_shorter_prefix() {
    assert_eq!(
        decode_webp(TRUNCATED_LOSSY).unwrap_err(),
        ImageDecodeError::Truncated
    );
    for fixture in [
        LOSSLESS_ALPHA,
        LOSSLESS_OPAQUE,
        LOSSY_ALPHA,
        LOSSY_OPAQUE,
        ANIMATED,
    ] {
        for end in 0..fixture.len() {
            let error = decode_webp(&fixture[..end]).unwrap_err();
            let expected = if end == 0 {
                ImageDecodeError::Empty
            } else {
                ImageDecodeError::Truncated
            };
            assert_eq!(error, expected, "prefix length {end}");
        }
    }
}

#[test]
fn rejects_empty_non_webp_and_oversized_inputs() {
    assert_eq!(decode_webp(&[]).unwrap_err(), ImageDecodeError::Empty);
    assert_eq!(
        decode_webp(b"NOPE").unwrap_err(),
        ImageDecodeError::Malformed
    );
    assert_eq!(
        decode_webp(b"RIFF\x04\x00\x00\x00NOPE").unwrap_err(),
        ImageDecodeError::Malformed
    );
    assert_eq!(decode_webp(b"RI").unwrap_err(), ImageDecodeError::Truncated);
    assert_eq!(
        decode_webp(b"RIFF").unwrap_err(),
        ImageDecodeError::Truncated
    );
    let oversized = vec![0u8; MAX_WEBP_BYTES + 1];
    assert_eq!(
        decode_webp(&oversized).unwrap_err(),
        ImageDecodeError::InputTooLarge {
            bytes: MAX_WEBP_BYTES + 1,
            limit: MAX_WEBP_BYTES,
        }
    );
}

fn riff_with(body: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(body.len() as u32).to_le_bytes());
    bytes.extend_from_slice(b"WEBP");
    bytes.extend_from_slice(body);
    bytes
}

#[test]
fn rejects_malformed_container_and_chunks() {
    // VP8X payload shorter than the 10-byte extended header.
    let mut short_vp8x = Vec::new();
    short_vp8x.extend_from_slice(b"VP8X");
    short_vp8x.extend_from_slice(&8u32.to_le_bytes());
    short_vp8x.extend_from_slice(&[0; 8]);
    assert_eq!(
        decode_webp(&riff_with(&short_vp8x)).unwrap_err(),
        ImageDecodeError::Malformed
    );

    // Static VP8X header with valid dimensions but no image data chunk.
    let mut header_only = Vec::new();
    header_only.extend_from_slice(b"VP8X");
    header_only.extend_from_slice(&10u32.to_le_bytes());
    header_only.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(
        decode_webp(&riff_with(&header_only)).unwrap_err(),
        ImageDecodeError::Malformed
    );

    // VP8L signature byte must be 0x2f.
    let mut bad_vp8l = Vec::new();
    bad_vp8l.extend_from_slice(b"VP8L");
    bad_vp8l.extend_from_slice(&5u32.to_le_bytes());
    bad_vp8l.extend_from_slice(&[0, 0, 0, 0, 0]);
    bad_vp8l.push(0);
    assert_eq!(
        decode_webp(&riff_with(&bad_vp8l)).unwrap_err(),
        ImageDecodeError::Malformed
    );

    // A chunk that declares more payload than the declared RIFF body holds.
    let mut overrun = Vec::new();
    overrun.extend_from_slice(b"VP8L");
    overrun.extend_from_slice(&100u32.to_le_bytes());
    overrun.extend_from_slice(&[0x2f, 0, 0, 0, 0]);
    assert_eq!(
        decode_webp(&riff_with(&overrun)).unwrap_err(),
        ImageDecodeError::Malformed
    );

    // An odd-sized chunk without its required pad byte.
    let mut missing_pad = Vec::new();
    missing_pad.extend_from_slice(b"VP8L");
    missing_pad.extend_from_slice(&5u32.to_le_bytes());
    missing_pad.extend_from_slice(&[0x2f, 0, 0, 0, 0]);
    assert_eq!(
        decode_webp(&riff_with(&missing_pad)).unwrap_err(),
        ImageDecodeError::Malformed
    );
}

#[test]
fn error_codes_are_stable() {
    assert_eq!(ImageDecodeError::Empty.code(), "empty");
    assert_eq!(
        ImageDecodeError::InputTooLarge { bytes: 1, limit: 0 }.code(),
        "input_too_large"
    );
    assert_eq!(
        ImageDecodeError::DimensionsTooLarge {
            width: 1,
            height: 1
        }
        .code(),
        "dimensions_too_large"
    );
    assert_eq!(ImageDecodeError::Animated.code(), "animated");
    assert_eq!(ImageDecodeError::Truncated.code(), "truncated");
    assert_eq!(ImageDecodeError::Malformed.code(), "malformed");
    assert_eq!(ImageDecodeError::Unsupported.code(), "unsupported");
}
