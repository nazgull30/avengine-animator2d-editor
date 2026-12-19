//! Bounded pure-Rust static WebP decoder for native hosts and the WASM adapter.
//!
//! This crate owns image decoding without depending on the renderer, runtime,
//! schema, browser or editor. It accepts only static WebP (lossless VP8L,
//! lossy VP8 and extended VP8X with alpha) and returns straight RGBA8 bytes in
//! row-major order.
//!
//! The input size, RIFF chunk bounds, animation state and image dimensions are
//! validated from headers before any pixel buffer is allocated. The shared
//! image limits are 8192 pixels per side and 16 777 216 pixels per image, with
//! an encoded input bound of 32 MiB. Animated, malformed, truncated and
//! oversized inputs return a stable [`ImageDecodeError`] code instead of
//! panicking or allocating an unbounded buffer.

use std::fmt;
use std::io::Cursor;

use image_webp::{DecodingError, WebPDecoder};

/// Longest accepted side of one decoded image, in pixels.
pub const MAX_IMAGE_DIMENSION: u32 = 8192;
/// Largest accepted pixel count of one decoded image.
pub const MAX_IMAGE_PIXELS: u32 = 16_777_216;
/// Largest accepted encoded WebP input, in bytes.
pub const MAX_WEBP_BYTES: usize = 32 * 1024 * 1024;

/// One decoded static WebP image as straight-alpha RGBA8 rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedImage {
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Straight-alpha RGBA8 bytes, exactly `width * height * 4` long.
    pub rgba: Vec<u8>,
}

/// Stable failure categories for one static WebP decode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImageDecodeError {
    /// The input contained no bytes.
    Empty,
    /// The encoded input exceeded [`MAX_WEBP_BYTES`].
    InputTooLarge {
        /// Actual encoded byte length.
        bytes: usize,
        /// Maximum accepted encoded byte length.
        limit: usize,
    },
    /// The declared image dimensions exceeded the shared image limits.
    DimensionsTooLarge {
        /// Declared image width in pixels.
        width: u32,
        /// Declared image height in pixels.
        height: u32,
    },
    /// The input is an animated WebP, which this decoder refuses.
    Animated,
    /// The RIFF container or its declared payload ended before the file did.
    Truncated,
    /// The WebP container, chunk structure or image bitstream is invalid.
    Malformed,
    /// The image uses a WebP feature the decoder does not support.
    Unsupported,
}

impl ImageDecodeError {
    /// Stable lowercase error code shared with the WASM adapter.
    pub const fn code(&self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::InputTooLarge { .. } => "input_too_large",
            Self::DimensionsTooLarge { .. } => "dimensions_too_large",
            Self::Animated => "animated",
            Self::Truncated => "truncated",
            Self::Malformed => "malformed",
            Self::Unsupported => "unsupported",
        }
    }
}

impl fmt::Display for ImageDecodeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => formatter.write_str("WebP input is empty"),
            Self::InputTooLarge { bytes, limit } => {
                write!(
                    formatter,
                    "WebP input is {bytes} bytes, over the {limit} byte limit"
                )
            }
            Self::DimensionsTooLarge { width, height } => write!(
                formatter,
                "WebP dimensions {width}x{height} exceed the {MAX_IMAGE_DIMENSION} pixel per-side or {MAX_IMAGE_PIXELS} pixel limit"
            ),
            Self::Animated => formatter.write_str("animated WebP images are not supported"),
            Self::Truncated => formatter.write_str("WebP input is truncated"),
            Self::Malformed => formatter.write_str("WebP input is malformed"),
            Self::Unsupported => formatter.write_str("WebP image uses an unsupported feature"),
        }
    }
}

impl std::error::Error for ImageDecodeError {}

/// Decode one static WebP image into dimensions and straight RGBA8 bytes.
///
/// Dimensions, animation and container bounds are checked before the output
/// bitmap is allocated. Inputs larger than [`MAX_WEBP_BYTES`] are rejected
/// immediately; inputs whose declared dimensions exceed [`MAX_IMAGE_DIMENSION`]
/// or [`MAX_IMAGE_PIXELS`] return [`ImageDecodeError::DimensionsTooLarge`].
///
/// # Errors
///
/// Returns [`ImageDecodeError`] with a stable [`ImageDecodeError::code`] for
/// empty, oversized, animated, truncated, malformed or unsupported WebP data.
pub fn decode_webp(bytes: &[u8]) -> Result<DecodedImage, ImageDecodeError> {
    let data = inspect_static_webp(bytes)?;
    let mut decoder = WebPDecoder::new(Cursor::new(data)).map_err(map_decoding_error)?;
    if decoder.is_animated() {
        return Err(ImageDecodeError::Animated);
    }

    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 {
        return Err(ImageDecodeError::Malformed);
    }
    check_dimensions(width, height)?;

    let pixels = usize::try_from(u64::from(width) * u64::from(height))
        .map_err(|_| ImageDecodeError::DimensionsTooLarge { width, height })?;
    let rgba_len = pixels
        .checked_mul(4)
        .ok_or(ImageDecodeError::DimensionsTooLarge { width, height })?;
    decoder.set_memory_limit(MAX_WEBP_BYTES);

    let rgba = if decoder.has_alpha() {
        let mut rgba = vec![0u8; rgba_len];
        decoder.read_image(&mut rgba).map_err(map_decoding_error)?;
        rgba
    } else {
        let rgb_len = pixels
            .checked_mul(3)
            .ok_or(ImageDecodeError::DimensionsTooLarge { width, height })?;
        let mut rgb = vec![0u8; rgb_len];
        decoder.read_image(&mut rgb).map_err(map_decoding_error)?;
        let mut rgba = vec![0u8; rgba_len];
        for (source, target) in rgb.chunks_exact(3).zip(rgba.chunks_exact_mut(4)) {
            target[..3].copy_from_slice(source);
            target[3] = 255;
        }
        rgba
    };

    Ok(DecodedImage {
        width,
        height,
        rgba,
    })
}

/// Validate the container, reject animation and check limits without allocating
/// a pixel buffer. Returns the exact RIFF slice to decode.
fn inspect_static_webp(bytes: &[u8]) -> Result<&[u8], ImageDecodeError> {
    if bytes.is_empty() {
        return Err(ImageDecodeError::Empty);
    }
    if bytes.len() > MAX_WEBP_BYTES {
        return Err(ImageDecodeError::InputTooLarge {
            bytes: bytes.len(),
            limit: MAX_WEBP_BYTES,
        });
    }
    if bytes.len() < 4 {
        return Err(if b"RIFF".starts_with(bytes) {
            ImageDecodeError::Truncated
        } else {
            ImageDecodeError::Malformed
        });
    }
    if &bytes[..4] != b"RIFF" {
        return Err(ImageDecodeError::Malformed);
    }
    if bytes.len() < 12 {
        return Err(ImageDecodeError::Truncated);
    }
    if &bytes[8..12] != b"WEBP" {
        return Err(ImageDecodeError::Malformed);
    }

    let riff_size = u64::from(read_u32(&bytes[4..8]));
    if riff_size < 4 {
        return Err(ImageDecodeError::Malformed);
    }
    let expected = 8 + riff_size;
    if (bytes.len() as u64) < expected {
        return Err(ImageDecodeError::Truncated);
    }
    let data = &bytes[..expected as usize];
    let end = data.len();
    let mut position = 12usize;
    if position == end {
        return Err(ImageDecodeError::Malformed);
    }

    let mut first_chunk: Option<(&[u8], &[u8])> = None;
    let mut animated = false;
    while position < end {
        if end - position < 8 {
            return Err(ImageDecodeError::Malformed);
        }
        let fourcc = &data[position..position + 4];
        let size = read_u32(&data[position + 4..position + 8]) as usize;
        let payload_start = position + 8;
        let payload_end = payload_start
            .checked_add(size)
            .ok_or(ImageDecodeError::Malformed)?;
        if payload_end > end {
            return Err(ImageDecodeError::Malformed);
        }
        let padded_end = payload_end
            .checked_add(size & 1)
            .ok_or(ImageDecodeError::Malformed)?;
        if padded_end > end {
            return Err(ImageDecodeError::Malformed);
        }
        let payload = &data[payload_start..payload_end];
        if position == 12 {
            first_chunk = Some((fourcc, payload));
        }
        match fourcc {
            b"VP8X" => {
                if payload.len() < 10 {
                    return Err(ImageDecodeError::Malformed);
                }
                if payload[0] & 0x02 != 0 {
                    animated = true;
                }
            }
            b"VP8 " => {
                if payload.len() < 10 {
                    return Err(ImageDecodeError::Malformed);
                }
            }
            b"VP8L" => {
                if payload.len() < 5 {
                    return Err(ImageDecodeError::Malformed);
                }
            }
            b"ANIM" | b"ANMF" => animated = true,
            _ => {}
        }
        position = padded_end;
    }

    if animated {
        return Err(ImageDecodeError::Animated);
    }
    let (fourcc, payload) = first_chunk.ok_or(ImageDecodeError::Malformed)?;
    let (width, height) = match fourcc {
        b"VP8X" => (read_u24(&payload[4..7]) + 1, read_u24(&payload[7..10]) + 1),
        b"VP8 " => (
            u32::from(read_u16(&payload[6..8]) & 0x3fff),
            u32::from(read_u16(&payload[8..10]) & 0x3fff),
        ),
        b"VP8L" => {
            if payload[0] != 0x2f {
                return Err(ImageDecodeError::Malformed);
            }
            let packed = read_u32(&payload[1..5]);
            if packed >> 29 != 0 {
                return Err(ImageDecodeError::Malformed);
            }
            ((packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1)
        }
        _ => return Err(ImageDecodeError::Malformed),
    };

    if width == 0 || height == 0 {
        return Err(ImageDecodeError::Malformed);
    }
    check_dimensions(width, height)?;
    Ok(data)
}

fn check_dimensions(width: u32, height: u32) -> Result<(), ImageDecodeError> {
    if width > MAX_IMAGE_DIMENSION
        || height > MAX_IMAGE_DIMENSION
        || u64::from(width) * u64::from(height) > u64::from(MAX_IMAGE_PIXELS)
    {
        return Err(ImageDecodeError::DimensionsTooLarge { width, height });
    }
    Ok(())
}

fn map_decoding_error(error: DecodingError) -> ImageDecodeError {
    match error {
        DecodingError::IoError(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
            ImageDecodeError::Truncated
        }
        DecodingError::NotEnoughInitData => ImageDecodeError::Truncated,
        DecodingError::UnsupportedFeature(_) => ImageDecodeError::Unsupported,
        _ => ImageDecodeError::Malformed,
    }
}

fn read_u16(bytes: &[u8]) -> u16 {
    u16::from_le_bytes([bytes[0], bytes[1]])
}

fn read_u24(bytes: &[u8]) -> u32 {
    u32::from(bytes[0]) | (u32::from(bytes[1]) << 8) | (u32::from(bytes[2]) << 16)
}

fn read_u32(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}
