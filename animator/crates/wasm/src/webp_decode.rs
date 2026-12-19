//! Bounded static WebP decode export for the browser and Node package.

use avengine_animator_image::{ImageDecodeError, decode_webp as decode_webp_image};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const DECODED_WEBP_TYPES: &'static str = r#"
export interface DecodedWebp {
  width: number;
  height: number;
  rgba: Uint8Array;
}
"#;

/// Decode one static WebP buffer into dimensions and straight RGBA8 bytes.
///
/// Returns `{ width, height, rgba }` on success. Invalid, animated, truncated
/// or oversized inputs throw an `Error` whose `code` property is the stable
/// [`ImageDecodeError::code`] value.
#[wasm_bindgen(unchecked_return_type = "DecodedWebp")]
pub fn decode_webp(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let decoded = decode_webp_image(bytes).map_err(webp_error_to_js)?;
    let object = js_sys::Object::new();
    set_property(
        &object,
        "width",
        &JsValue::from_f64(f64::from(decoded.width)),
    )?;
    set_property(
        &object,
        "height",
        &JsValue::from_f64(f64::from(decoded.height)),
    )?;
    let rgba = js_sys::Uint8Array::from(decoded.rgba.as_slice());
    set_property(&object, "rgba", &rgba.into())?;
    Ok(object.into())
}

fn set_property(object: &js_sys::Object, name: &str, value: &JsValue) -> Result<(), JsValue> {
    match js_sys::Reflect::set(object, &JsValue::from_str(name), value) {
        Ok(true) => Ok(()),
        Ok(false) => Err(JsError::new("WebP decode result property was not set").into()),
        Err(error) => Err(error),
    }
}

fn webp_error_to_js(error: ImageDecodeError) -> JsValue {
    let js_error = js_sys::Error::new(&error.to_string());
    let target: &JsValue = js_error.as_ref();
    let _ = js_sys::Reflect::set(
        target,
        &JsValue::from_str("code"),
        &JsValue::from_str(error.code()),
    );
    js_error.into()
}
