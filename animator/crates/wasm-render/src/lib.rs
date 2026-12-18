//! Optional browser WebGPU host for the animator renderer.
//!
//! The crate is the browser twin of the isolated native render host: it owns
//! one `wgpu` instance, adapter, device, colour target, pipelines and pass,
//! borrows the render crate's [`PreparedFrame`] for geometry, and records the
//! shared sprite and mesh WGSL. The renderer still creates no device and
//! publishes no pipeline.
//!
//! The bindings are deliberately narrow. JavaScript loads a document once and
//! uploads decoded RGBA8 texels once per asset; a frame is requested with a
//! clip id, a time and presentation numbers, and answered with integer counts.
//! Mesh positions, UVs, indices and draw lists stay in Rust/WASM memory and are
//! never serialized as JSON per frame. Pixels come back as a flat RGBA buffer
//! for the harness and its tests.
//!
//! Everything here is behind `doc(hidden)`-free, opt-in code: the crate is a
//! separate module so a browser without WebGPU never fetches or instantiates it,
//! and the JSON [`Animator`](../avengine_animator_wasm/index.html) adapter keeps
//! loading no GPU code on that path.

pub mod recipe;

#[cfg(target_arch = "wasm32")]
mod browser;

#[cfg(target_arch = "wasm32")]
pub use browser::{BrowserRenderer, FrameReceipt, webgpu_available};
