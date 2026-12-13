//! F005 screenshots: decode + re-encode of uploads (no original bytes or metadata are kept)
//! and the on-disk file helpers for `data/screenshots/{id}.{png|jpg}` + `{id}_t.jpg`.
//!
//! Memory budget (L3): one decode holds at most [`DECODE_BUDGET`] (80 MiB) of pixel and decoder
//! buffers. Before any pixel is decoded, [`decode_cost`] estimates the peak from the header
//! (decoded buffer + the larger of the decoder's own full-image buffers and the RGB8 conversion)
//! and rejects the image when it is over the budget. The conversion to RGB8 reuses the decoded
//! buffer where it can (RGB8 as is, RGBA8 composited in place). With `IMAGE_SLOTS = 2`, image
//! processing needs at most ~2 × 80 MiB plus the encoded outputs (a few MiB each).
//!
//! F038: [`process_post_image`] reuses the same decode path for post images, plus the EXIF
//! orientation and a downscale to 2,048 px; files live in `data/post-images` and are written
//! with the shared [`write_image_set`] / [`remove_image_set`] helpers.

use std::io::Cursor;
use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder};
use image::metadata::Orientation;
use image::{
    ColorType, DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat,
    ImageReader, Limits, Rgb, RgbImage, RgbaImage, imageops,
};

use crate::error::AppError;
use crate::storage::Storage;

pub const MIN_SIDE: u32 = 64;
pub const MAX_SIDE: u32 = 4096;
pub const THUMB_MAX: u32 = 480;
/// Peak bytes of pixel + decoder buffers for one decode (L3). Fits an 8-bit RGBA 4096²
/// image (64 MiB) and an 8-bit gray + alpha 4096² image converted to RGB (32 + 48 MiB).
pub const DECODE_BUDGET: u64 = 80 * 1024 * 1024;
pub const FULL_JPEG_QUALITY: u8 = 90;
pub const THUMB_JPEG_QUALITY: u8 = 80;
/// F028 banners: minimum crop, output size (when wider) and JPEG quality.
pub const BANNER_MIN_W: u32 = 600;
pub const BANNER_MIN_H: u32 = 200;
pub const BANNER_W: u32 = 1500;
pub const BANNER_H: u32 = 500;
pub const BANNER_JPEG_QUALITY: u8 = 85;
/// F038 post images: the longer side of the stored full image (scaled down when larger).
pub const POST_IMAGE_MAX_SIDE: u32 = 2048;
/// F038 post image thumbnails fit inside this square (never upscaled).
pub const POST_THUMB_MAX: u32 = 960;
/// F038: a PNG re-encode larger than this is stored as JPEG quality 90 instead.
pub const POST_IMAGE_PNG_MAX_BYTES: usize = 4 * 1024 * 1024;

/// A re-encoded screenshot, ready to be written.
#[derive(Debug)]
pub struct Processed {
    /// `"png"` (PNG input) or `"jpg"` (JPEG/WebP input).
    pub ext: &'static str,
    pub full: Vec<u8>,
    pub thumb: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

fn dims_error() -> AppError {
    AppError::validation(format!(
        "image must be between {MIN_SIDE} and {MAX_SIDE} pixels per side"
    ))
}

fn decode_error() -> AppError {
    AppError::validation("image could not be decoded")
}

fn budget_error() -> AppError {
    AppError::validation("image is too large to process; use fewer pixels or 8-bit color")
}

/// Extra full-image buffers the JPEG decoder allocates: a progressive JPEG keeps every DCT
/// coefficient (`i16` per padded sample per component) until the last scan; a baseline JPEG
/// decodes one MCU row at a time (0). `None` when no frame header is found.
fn jpeg_decoder_extra(bytes: &[u8]) -> Option<u64> {
    let mut i = 2usize; // after SOI
    loop {
        while bytes.get(i) == Some(&0xFF) && bytes.get(i + 1) == Some(&0xFF) {
            i += 1; // fill bytes
        }
        if *bytes.get(i)? != 0xFF {
            return None;
        }
        let marker = *bytes.get(i + 1)?;
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            i += 2;
            continue;
        }
        if marker == 0xD9 || marker == 0xDA {
            return None; // EOI / SOS before any frame header
        }
        let len = usize::from(u16::from_be_bytes([*bytes.get(i + 2)?, *bytes.get(i + 3)?]));
        let is_sof = (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_sof {
            let seg = bytes.get(i + 4..i + 2 + len)?;
            let height = u64::from(u16::from_be_bytes([*seg.get(1)?, *seg.get(2)?]));
            let width = u64::from(u16::from_be_bytes([*seg.get(3)?, *seg.get(4)?]));
            let n = usize::from(*seg.get(5)?);
            let comps = seg.get(6..6 + 3 * n)?;
            if !matches!(marker, 0xC2 | 0xC6 | 0xCA | 0xCE) {
                return Some(0);
            }
            let factors: Vec<(u64, u64)> = comps
                .chunks_exact(3)
                .map(|c| (u64::from(c[1] >> 4).max(1), u64::from(c[1] & 0x0F).max(1)))
                .collect();
            let hmax = factors.iter().map(|f| f.0).max()?;
            let vmax = factors.iter().map(|f| f.1).max()?;
            let mcus_x = width.div_ceil(8 * hmax);
            let mcus_y = height.div_ceil(8 * vmax);
            let samples: u64 = factors
                .iter()
                .map(|(h, v)| mcus_x * 8 * h * mcus_y * 8 * v)
                .sum();
            return Some(samples * 2);
        }
        i += 2 + len;
    }
}

/// Extra full-image buffers of the WebP decoder: lossless images without alpha decode to an
/// RGBA scratch buffer (4 B/px); lossy images keep YUV planes + alpha (≤ 2.5 B/px); animated
/// images also compose a frame buffer (≤ 7 B/px in total).
fn webp_decoder_extra(bytes: &[u8], pixels: u64) -> u64 {
    let animated = bytes.get(12..16) == Some(b"VP8X".as_slice())
        && bytes.get(20).is_some_and(|f| f & 0x02 != 0);
    pixels * if animated { 7 } else { 4 }
}

/// Estimated peak bytes of decoding and converting this image to RGB8: the decoded buffer,
/// plus the larger of the decoder's own full-image buffers and the conversion's new buffer.
pub fn decode_cost(
    format: ImageFormat,
    bytes: &[u8],
    width: u32,
    height: u32,
    color: ColorType,
    total_bytes: u64,
) -> u64 {
    let px = u64::from(width) * u64::from(height);
    let decoder_extra = match format {
        ImageFormat::Jpeg => jpeg_decoder_extra(bytes).unwrap_or(px * 4 * 2),
        ImageFormat::WebP => webp_decoder_extra(bytes, px),
        _ => 0,
    };
    let convert_extra = match color {
        // Used as is / composited in place.
        ColorType::Rgb8 | ColorType::Rgba8 => 0,
        // A new RGB8 buffer next to the gray one.
        ColorType::L8 | ColorType::La8 => px * 3,
        // 16-bit / float: a new RGBA8 buffer, then composited in place.
        _ => px * 4,
    };
    total_bytes.saturating_add(decoder_extra.max(convert_extra))
}

fn reader(bytes: &[u8]) -> Result<ImageReader<Cursor<&[u8]>>, AppError> {
    ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| decode_error())
}

/// Alpha composited on black: `c * a / 255`, rounded.
fn mul_alpha(c: u8, a: u8) -> u8 {
    ((u16::from(c) * u16::from(a) + 127) / 255) as u8
}

/// RGBA8 → RGB8 with alpha composited on black, in the same allocation.
fn rgba_into_rgb(img: RgbaImage) -> RgbImage {
    let (w, h) = img.dimensions();
    let mut buf = img.into_raw();
    let n = buf.len() / 4;
    for i in 0..n {
        // Pixel i is read from 4i.. before 3i..3i+3 is written; 3i + 2 < 4(i + 1), so no
        // unread byte is overwritten.
        let s = i * 4;
        let a = buf[s + 3];
        let (r, g, b) = (
            mul_alpha(buf[s], a),
            mul_alpha(buf[s + 1], a),
            mul_alpha(buf[s + 2], a),
        );
        let d = i * 3;
        buf[d] = r;
        buf[d + 1] = g;
        buf[d + 2] = b;
    }
    buf.truncate(n * 3);
    RgbImage::from_raw(w, h, buf).expect("RGB buffer has w*h*3 bytes")
}

/// Any decoded image → RGB8 with alpha composited on black, with at most one extra buffer
/// (accounted for in [`decode_cost`]).
fn flatten(img: DynamicImage) -> RgbImage {
    match img {
        DynamicImage::ImageRgb8(rgb) => rgb,
        DynamicImage::ImageRgba8(rgba) => rgba_into_rgb(rgba),
        DynamicImage::ImageLuma8(l) => RgbImage::from_fn(l.width(), l.height(), |x, y| {
            let v = l.get_pixel(x, y).0[0];
            Rgb([v, v, v])
        }),
        DynamicImage::ImageLumaA8(la) => RgbImage::from_fn(la.width(), la.height(), |x, y| {
            let [v, a] = la.get_pixel(x, y).0;
            let v = mul_alpha(v, a);
            Rgb([v, v, v])
        }),
        other => rgba_into_rgb(other.into_rgba8()),
    }
}

/// Steps 1-3 shared by the screenshot, banner and (F038) post image pipelines: validate
/// dimensions and the memory budget from the header, decode (with limits) and flatten alpha on
/// black. Returns the RGB8 image, the input format and (F038) the decoder's EXIF orientation
/// (`NoTransforms` when there is none or it can't be read). Screenshots and banners ignore the
/// orientation, so their output is unchanged. CPU-bound.
fn decode_rgb(bytes: &[u8]) -> Result<(RgbImage, ImageFormat, Orientation), AppError> {
    // 1. Header only: format, dimensions, color type, before any pixel decoding.
    let mut r = reader(bytes)?;
    let format = match r.format() {
        Some(f @ (ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP)) => f,
        _ => return Err(decode_error()),
    };
    r.no_limits(); // dimensions are checked below with the specific message
    let mut dec = r.into_decoder().map_err(|_| decode_error())?;
    let (w, h) = dec.dimensions();
    let ok = |s: u32| (MIN_SIDE..=MAX_SIDE).contains(&s);
    if !ok(w) || !ok(h) {
        return Err(dims_error());
    }
    let total = dec.total_bytes();
    if decode_cost(format, bytes, w, h, dec.color_type(), total) > DECODE_BUDGET {
        return Err(budget_error());
    }
    // F038: read before `from_decoder` consumes the decoder. Metadata only (a header parse).
    let orientation = dec.orientation().unwrap_or(Orientation::NoTransforms);

    // 2. Decode with limits: the output buffer is reserved, the decoder's own allocations
    // (where it reports them) get the rest. Animated inputs yield their first frame.
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(DECODE_BUDGET);
    limits.reserve(total).map_err(|_| budget_error())?;
    dec.set_limits(limits).map_err(|_| budget_error())?;
    let img = DynamicImage::from_decoder(dec).map_err(|_| decode_error())?;
    let (w, h) = (img.width(), img.height());
    if !ok(w) || !ok(h) {
        return Err(dims_error());
    }

    // 3. RGB8 with alpha composited on black (reusing the decoded buffer where possible).
    Ok((flatten(img), format, orientation))
}

/// Validate dimensions and the memory budget from the header, decode (with limits), flatten
/// alpha on black and re-encode. CPU-bound: run inside `spawn_blocking`.
pub fn process_screenshot(bytes: &[u8]) -> Result<Processed, AppError> {
    let (rgb, format, _) = decode_rgb(bytes)?;
    let (w, h) = rgb.dimensions();

    // 4. Encode. The encoders write pixels only: no EXIF, XMP, text chunks or ICC. The
    // thumbnail uses the integer area sampler, which allocates only the output.
    let (tw, th) = thumb_size(w, h);
    let thumb = if (tw, th) == (w, h) {
        encode_jpeg(&rgb, THUMB_JPEG_QUALITY)?
    } else {
        let small = image::imageops::thumbnail(&rgb, tw, th);
        encode_jpeg(&small, THUMB_JPEG_QUALITY)?
    };
    let (ext, full) = if format == ImageFormat::Png {
        let mut out = Vec::new();
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, PngFilter::Adaptive)
            .write_image(rgb.as_raw(), w, h, ExtendedColorType::Rgb8)
            .map_err(|e| AppError::Internal(format!("png encode: {e}")))?;
        ("png", out)
    } else {
        ("jpg", encode_jpeg(&rgb, FULL_JPEG_QUALITY)?)
    };

    Ok(Processed {
        ext,
        full,
        thumb,
        width: w,
        height: h,
    })
}

/// F028: the centred 3:1 crop `(x, y, cw, ch)` of a `w`×`h` image (integer division).
pub fn banner_crop(w: u32, h: u32) -> (u32, u32, u32, u32) {
    if u64::from(w) >= 3 * u64::from(h) {
        let cw = 3 * h;
        ((w - cw) / 2, 0, cw, h)
    } else {
        let ch = w / 3;
        (0, (h - ch) / 2, w, ch)
    }
}

/// F028: decode (F005 rules), centre-crop to 3:1, require at least 600×200, scale down to
/// 1500×500 when wider, and encode as a metadata-free JPEG. CPU-bound: run inside
/// `spawn_blocking`.
pub fn process_banner(bytes: &[u8]) -> Result<Vec<u8>, AppError> {
    let (rgb, _, _) = decode_rgb(bytes)?;
    let (x, y, cw, ch) = banner_crop(rgb.width(), rgb.height());
    if cw < BANNER_MIN_W || ch < BANNER_MIN_H {
        return Err(AppError::validation(format!(
            "banner must be at least {BANNER_MIN_W}×{BANNER_MIN_H} pixels after cropping to 3:1"
        )));
    }
    let cropped = image::imageops::crop_imm(&rgb, x, y, cw, ch).to_image();
    drop(rgb);
    let out = if cw > BANNER_W {
        image::imageops::resize(
            &cropped,
            BANNER_W,
            BANNER_H,
            image::imageops::FilterType::Triangle,
        )
    } else {
        cropped
    };
    encode_jpeg(&out, BANNER_JPEG_QUALITY)
}

/// F038: apply an EXIF orientation to an RGB image (the `DynamicImage::apply_orientation`
/// composition), so phone photos stand upright.
fn orient(img: RgbImage, orientation: Orientation) -> RgbImage {
    match orientation {
        Orientation::NoTransforms => img,
        Orientation::Rotate90 => imageops::rotate90(&img),
        Orientation::Rotate180 => {
            let mut img = img;
            imageops::rotate180_in_place(&mut img);
            img
        }
        Orientation::Rotate270 => imageops::rotate270(&img),
        Orientation::FlipHorizontal => {
            let mut img = img;
            imageops::flip_horizontal_in_place(&mut img);
            img
        }
        Orientation::FlipVertical => {
            let mut img = img;
            imageops::flip_vertical_in_place(&mut img);
            img
        }
        Orientation::Rotate90FlipH => {
            let mut out = imageops::rotate90(&img);
            imageops::flip_horizontal_in_place(&mut out);
            out
        }
        Orientation::Rotate270FlipH => {
            let mut out = imageops::rotate270(&img);
            imageops::flip_horizontal_in_place(&mut out);
            out
        }
    }
}

fn encode_png(img: &RgbImage) -> Result<Vec<u8>, AppError> {
    let mut out = Vec::new();
    PngEncoder::new_with_quality(&mut out, CompressionType::Fast, PngFilter::Adaptive)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgb8,
        )
        .map_err(|e| AppError::Internal(format!("png encode: {e}")))?;
    Ok(out)
}

/// F038 (spec § 0.2): decode with the F005 rules ([`decode_rgb`]), scale down to fit
/// [`POST_IMAGE_MAX_SIDE`] with the integer area sampler (`imageops::thumbnail`, which
/// allocates only its output; `resize`'s float intermediate could exceed the budget), apply the
/// EXIF orientation, then encode: PNG input → PNG (JPEG quality 90 when that PNG is over
/// [`POST_IMAGE_PNG_MAX_BYTES`]), JPEG/WebP input → JPEG quality 90; the thumbnail is JPEG
/// quality 80 within [`POST_THUMB_MAX`]. The encoders write pixels only: no EXIF (so no GPS),
/// XMP, text chunks or ICC profile survive. CPU-bound: run inside `spawn_blocking`.
pub fn process_post_image(bytes: &[u8]) -> Result<Processed, AppError> {
    let (rgb, format, orientation) = decode_rgb(bytes)?;
    let (w, h) = rgb.dimensions();
    let (sw, sh) = fit_size(w, h, POST_IMAGE_MAX_SIDE);
    let scaled = if (sw, sh) == (w, h) {
        rgb
    } else {
        let small = imageops::thumbnail(&rgb, sw, sh);
        drop(rgb);
        small
    };
    let full_img = orient(scaled, orientation);
    let (w, h) = full_img.dimensions();

    let (tw, th) = fit_size(w, h, POST_THUMB_MAX);
    let thumb = if (tw, th) == (w, h) {
        encode_jpeg(&full_img, THUMB_JPEG_QUALITY)?
    } else {
        encode_jpeg(&imageops::thumbnail(&full_img, tw, th), THUMB_JPEG_QUALITY)?
    };
    let (ext, full) = if format == ImageFormat::Png {
        let png = encode_png(&full_img)?;
        if png.len() > POST_IMAGE_PNG_MAX_BYTES {
            drop(png);
            ("jpg", encode_jpeg(&full_img, FULL_JPEG_QUALITY)?)
        } else {
            ("png", png)
        }
    } else {
        ("jpg", encode_jpeg(&full_img, FULL_JPEG_QUALITY)?)
    };
    Ok(Processed {
        ext,
        full,
        thumb,
        width: w,
        height: h,
    })
}

fn encode_jpeg(img: &RgbImage, quality: u8) -> Result<Vec<u8>, AppError> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, quality)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgb8,
        )
        .map_err(|e| AppError::Internal(format!("jpeg encode: {e}")))?;
    Ok(out)
}

/// Fit inside `max`×`max`, keeping the aspect ratio; never upscaled.
pub fn fit_size(w: u32, h: u32, max: u32) -> (u32, u32) {
    if w <= max && h <= max {
        return (w, h);
    }
    let scale = f64::from(max) / f64::from(w.max(h));
    let fit = |s: u32| ((f64::from(s) * scale).round() as u32).clamp(1, max);
    (fit(w), fit(h))
}

/// Fit inside `THUMB_MAX`×`THUMB_MAX`, keeping the aspect ratio; never upscaled.
pub fn thumb_size(w: u32, h: u32) -> (u32, u32) {
    fit_size(w, h, THUMB_MAX)
}

pub fn image_url(id: &str, ext: &str) -> String {
    format!("/media/screenshots/{id}.{ext}")
}

pub fn thumb_url(id: &str) -> String {
    format!("/media/screenshots/{id}_t.jpg")
}

/// F038: a post image's full-size URL (no `?v=`: an id's bytes never change).
pub fn post_image_url(id: &str, ext: &str) -> String {
    format!("/media/post-images/{id}.{ext}")
}

/// F038: a post image's thumbnail URL.
pub fn post_thumb_url(id: &str) -> String {
    format!("/media/post-images/{id}_t.jpg")
}

async fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
    if let Err(e) = tokio::fs::write(&tmp, bytes).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    if let Err(e) = tokio::fs::rename(&tmp, dir.join(name)).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    Ok(())
}

/// Write `{id}.{ext}` and `{id}_t.jpg` into `dir` (temp file + rename). On failure nothing is
/// left. Shared by screenshots and (F038) post images.
pub async fn write_image_set(dir: &Path, id: &str, p: &Processed) -> std::io::Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    let res = async {
        write_atomic(dir, &format!("{id}_t.jpg"), &p.thumb).await?;
        write_atomic(dir, &format!("{id}.{}", p.ext), &p.full).await
    }
    .await;
    if res.is_err() {
        remove_image_set(dir, id).await;
    }
    res
}

/// Remove `{id}.png`, `{id}.jpg` and `{id}_t.jpg` from `dir` (best effort).
pub async fn remove_image_set(dir: &Path, id: &str) {
    for name in [
        format!("{id}.png"),
        format!("{id}.jpg"),
        format!("{id}_t.jpg"),
    ] {
        let _ = tokio::fs::remove_file(dir.join(name)).await;
    }
}

/// Write a screenshot's `{id}.{ext}` and `{id}_t.jpg` (temp file + rename). On failure nothing
/// is left.
pub async fn write_screenshot_files(
    storage: &Storage,
    id: &str,
    p: &Processed,
) -> std::io::Result<()> {
    write_image_set(&storage.screenshots_dir(), id, p).await
}

/// Remove a screenshot's `{id}.png`, `{id}.jpg` and `{id}_t.jpg` (best effort).
pub async fn remove_screenshot_files(storage: &Storage, id: &str) {
    remove_image_set(&storage.screenshots_dir(), id).await;
}

/// The screenshot (or F038 post image) id a stored file belongs to (`{id}.png`, `{id}.jpg`,
/// `{id}_t.jpg`).
pub fn id_of_file(name: &str) -> Option<&str> {
    let stem = name
        .strip_suffix("_t.jpg")
        .or_else(|| name.strip_suffix(".png"))
        .or_else(|| name.strip_suffix(".jpg"))?;
    (!stem.is_empty()).then_some(stem)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumb_fit() {
        assert_eq!(thumb_size(64, 64), (64, 64));
        assert_eq!(thumb_size(480, 480), (480, 480));
        assert_eq!(thumb_size(1280, 720), (480, 270));
        assert_eq!(thumb_size(720, 1280), (270, 480));
        assert_eq!(thumb_size(4096, 64), (480, 8));
    }

    #[test]
    fn file_ids() {
        assert_eq!(id_of_file("abc.png"), Some("abc"));
        assert_eq!(id_of_file("abc.jpg"), Some("abc"));
        assert_eq!(id_of_file("abc_t.jpg"), Some("abc"));
        assert_eq!(id_of_file("abc.webp"), None);
        assert_eq!(id_of_file(".png"), None);
    }

    #[test]
    fn f028_banner_crop() {
        assert_eq!(banner_crop(3000, 500), (750, 0, 1500, 500));
        assert_eq!(banner_crop(900, 900), (0, 300, 900, 300));
        assert_eq!(banner_crop(600, 200), (0, 0, 600, 200));
        assert_eq!(banner_crop(1000, 301), (48, 0, 903, 301));
    }

    fn png_of(w: u32, h: u32) -> Vec<u8> {
        let img = RgbImage::from_fn(w, h, |x, y| Rgb([(x % 256) as u8, (y % 256) as u8, 90]));
        let mut out = Vec::new();
        DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        out
    }

    #[test]
    fn f028_process_banner_sizes() {
        let dims = |w, h| {
            let jpeg = process_banner(&png_of(w, h)).unwrap();
            assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
            let img = image::load_from_memory_with_format(&jpeg, ImageFormat::Jpeg).unwrap();
            (img.width(), img.height())
        };
        assert_eq!(dims(1800, 600), (1500, 500));
        assert_eq!(dims(700, 700), (700, 233));
        assert_eq!(dims(600, 200), (600, 200));
        let err = process_banner(&png_of(500, 500)).unwrap_err();
        assert_eq!(
            message(err),
            "banner must be at least 600×200 pixels after cropping to 3:1"
        );
        let err = process_banner(&png_of(50, 50)).unwrap_err();
        assert_eq!(message(err), message(dims_error()));
        let err = process_banner(b"not an image").unwrap_err();
        assert_eq!(message(err), message(decode_error()));
    }

    const MIB: u64 = 1024 * 1024;

    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &b in data {
            crc ^= u32::from(b);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xEDB8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }

    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut typed = kind.to_vec();
        typed.extend_from_slice(data);
        let mut out = (data.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(&typed);
        out.extend_from_slice(&crc32(&typed).to_be_bytes());
        out
    }

    /// A PNG whose IHDR says `w`×`h` at `depth` bits, colour type `ct`, followed by a tiny
    /// (invalid) IDAT: only header-level checks can pass on it.
    pub(crate) fn png_header_only(w: u32, h: u32, depth: u8, ct: u8) -> Vec<u8> {
        let mut ihdr = w.to_be_bytes().to_vec();
        ihdr.extend_from_slice(&h.to_be_bytes());
        ihdr.extend_from_slice(&[depth, ct, 0, 0, 0]);
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        out.extend(chunk(b"IHDR", &ihdr));
        out.extend(chunk(b"IDAT", &[0x78, 0x9C, 0x03, 0x00]));
        out.extend(chunk(b"IEND", &[]));
        out
    }

    fn message(e: AppError) -> String {
        match e {
            AppError::Validation(m) => m,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn l3_sixteen_bit_4096_png_is_rejected_before_decoding() {
        // 4096² RGBA16 = 128 MiB decoded (+ 64 MiB RGBA8): over the 80 MiB budget.
        let png = png_header_only(4096, 4096, 16, 6);
        assert!(png.len() < 100);
        let err = process_screenshot(&png).unwrap_err();
        assert_eq!(message(err), message(budget_error()));
        // RGB16 4096² (96 MiB) too.
        let err = process_screenshot(&png_header_only(4096, 4096, 16, 2)).unwrap_err();
        assert_eq!(message(err), message(budget_error()));
        // 8-bit RGBA 4096² is within the budget: it gets as far as the (broken) pixel data.
        let err = process_screenshot(&png_header_only(4096, 4096, 8, 6)).unwrap_err();
        assert_eq!(message(err), message(decode_error()));
    }

    #[test]
    fn l3_decode_cost_budget() {
        let cost = |ct, bpp: u64, w: u32, h: u32| {
            decode_cost(
                ImageFormat::Png,
                &[],
                w,
                h,
                ct,
                u64::from(w) * u64::from(h) * bpp,
            )
        };
        assert_eq!(cost(ColorType::Rgba8, 4, 4096, 4096), 64 * MIB);
        assert_eq!(cost(ColorType::Rgb8, 3, 4096, 4096), 48 * MIB);
        assert_eq!(cost(ColorType::L8, 1, 4096, 4096), 64 * MIB);
        assert_eq!(cost(ColorType::La8, 2, 4096, 4096), 80 * MIB);
        assert!(cost(ColorType::Rgba16, 8, 4096, 4096) > DECODE_BUDGET);
        assert!(cost(ColorType::Rgb16, 6, 4096, 4096) > DECODE_BUDGET);
        // Small 16-bit images still fit (decoded + RGBA8 copy).
        assert_eq!(cost(ColorType::Rgba16, 8, 2048, 2048), 48 * MIB);
        // WebP: decoder scratch buffers count.
        let webp = decode_cost(
            ImageFormat::WebP,
            b"RIFF\0\0\0\0WEBPVP8L",
            4096,
            4096,
            ColorType::Rgb8,
            48 * MIB,
        );
        assert_eq!(webp, 112 * MIB);
    }

    /// A minimal JPEG header: SOI, SOFn with the given sampling factors, SOS.
    fn jpeg_header(marker: u8, w: u16, h: u16, factors: &[u8]) -> Vec<u8> {
        let mut sof = vec![8];
        sof.extend_from_slice(&h.to_be_bytes());
        sof.extend_from_slice(&w.to_be_bytes());
        sof.push(factors.len() as u8);
        for (i, f) in factors.iter().enumerate() {
            sof.extend_from_slice(&[i as u8 + 1, *f, 0]);
        }
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0]; // SOI + short APP0
        out.extend_from_slice(&[0xFF, marker]);
        out.extend_from_slice(&((sof.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&sof);
        out.extend_from_slice(&[0xFF, 0xDA]);
        out
    }

    #[test]
    fn l3_progressive_jpeg_coefficients_count() {
        // Baseline: decoded one MCU row at a time.
        assert_eq!(
            jpeg_decoder_extra(&jpeg_header(0xC0, 4096, 4096, &[0x22, 0x11, 0x11])),
            Some(0)
        );
        // Progressive 4:2:0: Y full size + 2 quarter-size chroma planes, i16 each.
        assert_eq!(
            jpeg_decoder_extra(&jpeg_header(0xC2, 4096, 4096, &[0x22, 0x11, 0x11])),
            Some((4096 * 4096 + 2 * 2048 * 2048) * 2)
        );
        // Progressive 4:4:4, padded to whole MCUs.
        assert_eq!(
            jpeg_decoder_extra(&jpeg_header(0xC2, 100, 10, &[0x11, 0x11, 0x11])),
            Some(3 * 104 * 16 * 2)
        );
        assert_eq!(jpeg_decoder_extra(&[0xFF, 0xD8, 0xFF, 0xDA]), None);
        assert_eq!(jpeg_decoder_extra(&[0xFF, 0xD8]), None);
    }

    #[test]
    fn l3_flatten_in_place_and_sixteen_bit() {
        let rgba = RgbaImage::from_fn(70, 65, |x, y| {
            image::Rgba([x as u8, y as u8, 200, if x % 2 == 0 { 255 } else { 0 }])
        });
        let rgb = rgba_into_rgb(rgba.clone());
        assert_eq!(rgb.dimensions(), (70, 65));
        for (x, y, p) in rgb.enumerate_pixels() {
            let want = if x % 2 == 0 {
                [x as u8, y as u8, 200]
            } else {
                [0, 0, 0]
            };
            assert_eq!(p.0, want, "{x},{y}");
        }
        // A real 16-bit PNG within the budget is accepted and converted to 8 bits.
        let src = image::ImageBuffer::<image::Rgba<u16>, Vec<u16>>::from_pixel(
            80,
            64,
            image::Rgba([65535, 0, 32896, 65535]),
        );
        let mut png = Vec::new();
        DynamicImage::ImageRgba16(src)
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .unwrap();
        let p = process_screenshot(&png).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("png", 80, 64));
        let out = image::load_from_memory(&p.full).unwrap().into_rgb8();
        assert_eq!(out.get_pixel(5, 5).0, [255, 0, 128]);
        // Gray + alpha.
        let la = image::GrayAlphaImage::from_fn(64, 64, |x, _| {
            image::LumaA([100, if x < 32 { 255 } else { 0 }])
        });
        let mut png = Vec::new();
        DynamicImage::ImageLumaA8(la)
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .unwrap();
        let out = image::load_from_memory(&process_screenshot(&png).unwrap().full)
            .unwrap()
            .into_rgb8();
        assert_eq!(out.get_pixel(0, 0).0, [100, 100, 100]);
        assert_eq!(out.get_pixel(40, 0).0, [0, 0, 0]);
    }

    // -----------------------------------------------------------------------------------------
    // F038 post images
    // -----------------------------------------------------------------------------------------

    #[test]
    fn f038_fit_size() {
        assert_eq!(fit_size(4096, 1024, 2048), (2048, 512));
        assert_eq!(fit_size(1024, 4096, 2048), (512, 2048));
        assert_eq!(fit_size(2048, 2048, 2048), (2048, 2048));
        // Never upscaled.
        assert_eq!(fit_size(100, 64, 2048), (100, 64));
        assert_eq!(fit_size(3000, 1500, 960), (960, 480));
        // `thumb_size` is `fit_size` at 480.
        assert_eq!(thumb_size(1280, 720), fit_size(1280, 720, THUMB_MAX));
    }

    fn jpeg_of(img: &RgbImage) -> Vec<u8> {
        encode_jpeg(img, 95).unwrap()
    }

    /// A big-endian EXIF block: IFD0 with Orientation = `orientation` and a GPS IFD pointer,
    /// the GPS IFD with `GPSLatitudeRef = "N"` and an ASCII `GPSMapDatum` marker.
    pub(crate) fn exif_block(orientation: u16) -> Vec<u8> {
        let mut t = b"MM\0\x2A\0\0\0\x08".to_vec();
        // IFD0 at 8: 2 entries (12 bytes each) + next-IFD offset → GPS IFD at 8 + 2 + 24 + 4 = 38.
        t.extend_from_slice(&2u16.to_be_bytes());
        t.extend_from_slice(&[0x01, 0x12, 0, 3, 0, 0, 0, 1]);
        t.extend_from_slice(&orientation.to_be_bytes());
        t.extend_from_slice(&[0, 0]);
        t.extend_from_slice(&[0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38]);
        t.extend_from_slice(&[0, 0, 0, 0]);
        // GPS IFD at 38: 2 entries; the datum string follows at 38 + 2 + 24 + 4 = 68.
        t.extend_from_slice(&2u16.to_be_bytes());
        t.extend_from_slice(&[0, 1, 0, 2, 0, 0, 0, 2, b'N', 0, 0, 0]);
        let datum = b"GPSSECRET-WGS84\0";
        t.extend_from_slice(&[0, 0x12, 0, 2, 0, 0, 0, datum.len() as u8, 0, 0, 0, 68]);
        t.extend_from_slice(&[0, 0, 0, 0]);
        t.extend_from_slice(datum);
        let mut out = b"Exif\0\0".to_vec();
        out.extend_from_slice(&t);
        out
    }

    /// `jpeg` with an APP1 EXIF segment inserted right after SOI.
    pub(crate) fn with_exif(jpeg: &[u8], orientation: u16) -> Vec<u8> {
        let exif = exif_block(orientation);
        let mut out = jpeg[..2].to_vec();
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&exif);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    fn contains(hay: &[u8], needle: &[u8]) -> bool {
        hay.windows(needle.len()).any(|w| w == needle)
    }

    /// No EXIF/XMP/ICC in a JPEG (no APP1/APP2 segment, no `Exif` marker) and no metadata
    /// chunk in a PNG.
    fn assert_no_metadata(bytes: &[u8]) {
        for needle in [
            b"Exif".as_slice(),
            b"eXIf",
            b"tEXt",
            b"iTXt",
            b"zTXt",
            b"iCCP",
            b"GPSSECRET",
            b"http://ns.adobe.com",
        ] {
            assert!(
                !contains(bytes, needle),
                "{:?}",
                String::from_utf8_lossy(needle)
            );
        }
        if bytes.starts_with(&[0xFF, 0xD8]) {
            assert!(!contains(bytes, &[0xFF, 0xE1]), "APP1");
            assert!(!contains(bytes, &[0xFF, 0xE2]), "APP2");
        }
    }

    fn dims_of(bytes: &[u8]) -> (u32, u32) {
        let img = image::load_from_memory(bytes).unwrap();
        (img.width(), img.height())
    }

    #[test]
    fn f038_png_is_scaled_and_stays_png() {
        let p = process_post_image(&png_of(3000, 1500)).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("png", 2048, 1024));
        assert!(p.full.starts_with(b"\x89PNG"));
        assert_eq!(dims_of(&p.full), (2048, 1024));
        assert!(p.thumb.starts_with(&[0xFF, 0xD8, 0xFF]));
        assert_eq!(dims_of(&p.thumb), (960, 480));
        assert_no_metadata(&p.full);
        assert_no_metadata(&p.thumb);

        // Small: kept as is, and the thumbnail is never upscaled.
        let p = process_post_image(&png_of(300, 200)).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("png", 300, 200));
        assert_eq!(dims_of(&p.thumb), (300, 200));
    }

    #[test]
    fn f038_jpeg_becomes_jpg() {
        let img = RgbImage::from_fn(640, 480, |x, y| Rgb([x as u8, y as u8, 7]));
        let p = process_post_image(&jpeg_of(&img)).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("jpg", 640, 480));
        assert!(p.full.starts_with(&[0xFF, 0xD8, 0xFF]));
        assert_eq!(dims_of(&p.thumb), (640, 480));
    }

    #[test]
    fn f038_large_png_falls_back_to_jpeg() {
        // Noise doesn't compress: the PNG re-encode of 1500² RGB is ~6.4 MiB.
        let mut s = 0x1234_5678u32;
        let img = RgbImage::from_fn(1500, 1500, |_, _| {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            Rgb([s as u8, (s >> 8) as u8, (s >> 16) as u8])
        });
        let p = process_post_image(&encode_png(&img).unwrap()).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("jpg", 1500, 1500));
        assert!(p.full.starts_with(&[0xFF, 0xD8, 0xFF]));
    }

    #[test]
    fn f038_exif_orientation_is_applied_and_metadata_dropped() {
        // Left half red, right half blue; orientation 6 = rotate 90° clockwise to display,
        // so the left half ends up on top.
        let img = RgbImage::from_fn(200, 100, |x, _| {
            if x < 100 {
                Rgb([250, 0, 0])
            } else {
                Rgb([0, 0, 250])
            }
        });
        let src = with_exif(&jpeg_of(&img), 6);
        assert!(contains(&src, b"GPSSECRET"));
        let p = process_post_image(&src).unwrap();
        assert_eq!((p.ext, p.width, p.height), ("jpg", 100, 200));
        let out = image::load_from_memory(&p.full).unwrap().into_rgb8();
        assert_eq!(out.dimensions(), (100, 200));
        let top = out.get_pixel(50, 20).0;
        let bottom = out.get_pixel(50, 180).0;
        assert!(top[0] > 200 && top[2] < 50, "{top:?}");
        assert!(bottom[2] > 200 && bottom[0] < 50, "{bottom:?}");
        assert_eq!(dims_of(&p.thumb), (100, 200));
        assert_no_metadata(&p.full);
        assert_no_metadata(&p.thumb);

        // Orientation 1 / none: unchanged.
        let p = process_post_image(&with_exif(&jpeg_of(&img), 1)).unwrap();
        assert_eq!((p.width, p.height), (200, 100));
        // Screenshots ignore the orientation (their output is unchanged).
        let s = process_screenshot(&src).unwrap();
        assert_eq!((s.width, s.height), (200, 100));
    }

    #[test]
    fn f038_orientation_variants() {
        let img = RgbImage::from_fn(3, 2, |x, y| Rgb([x as u8, y as u8, 0]));
        let at = |o, x, y| orient(img.clone(), o).get_pixel(x, y).0;
        assert_eq!(
            orient(img.clone(), Orientation::Rotate90).dimensions(),
            (2, 3)
        );
        // Rotate 90° clockwise: the bottom-left pixel (0, 1) goes to the top-left.
        assert_eq!(at(Orientation::Rotate90, 0, 0), [0, 1, 0]);
        assert_eq!(at(Orientation::Rotate270, 0, 0), [2, 0, 0]);
        assert_eq!(at(Orientation::Rotate180, 0, 0), [2, 1, 0]);
        assert_eq!(at(Orientation::FlipHorizontal, 0, 0), [2, 0, 0]);
        assert_eq!(at(Orientation::FlipVertical, 0, 0), [0, 1, 0]);
        assert_eq!(at(Orientation::Rotate90FlipH, 0, 0), [0, 0, 0]);
        assert_eq!(at(Orientation::Rotate270FlipH, 0, 0), [2, 1, 0]);
        assert_eq!(at(Orientation::NoTransforms, 2, 1), [2, 1, 0]);
    }

    #[test]
    fn f038_errors_match_the_f005_rules() {
        let err = process_post_image(&png_of(63, 100)).unwrap_err();
        assert_eq!(message(err), message(dims_error()));
        let err = process_post_image(&png_header_only(4096, 4096, 16, 6)).unwrap_err();
        assert_eq!(message(err), message(budget_error()));
        let err = process_post_image(b"\x89PNG\r\n\x1a\nnope").unwrap_err();
        assert_eq!(message(err), message(decode_error()));
    }
}
