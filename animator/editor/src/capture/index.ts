// Clean capture path: an explicit camera, time and alpha on the shared Rust
// offscreen renderer, with no editor stage and no canvas snapshot.
//
// PNG workers use [`capturePreviewPng`]; video workers open one
// [`openCapture`] session and seek it; the MCP bridge adapters in `bridge.ts`
// speak the existing `onPreview` and screenshot envelopes.

export {
  CAPTURE_CLEAR_RGBA8,
  CAPTURE_FLIP_HEIGHT,
  CaptureRequestError,
  MAX_CAPTURE_SIDE,
  MIN_CAPTURE_SIDE,
  capturePlan,
  normalizeCaptureRequest,
  samePlan,
  type CaptureCamera,
  type CaptureRequest,
  type CaptureRequestInput,
} from "./request";
export { applyBackgroundAlpha, type AlphaResult } from "./alpha";
export {
  captureFrame,
  openCapture,
  type CaptureAssets,
  type CaptureFrame,
  type CaptureOptions,
  type CaptureReceipt,
  type CaptureSession,
  type CaptureSource,
} from "./frame";
export { composeSheet, sheetLayout, type SheetFrame, type SheetLayout } from "./sheet";
export { encodePngBase64, type RawImage } from "./png";
export {
  capturePreviewPng,
  previewLayout,
  type PreviewCapture,
  type PreviewCaptureRequest,
} from "./preview";
export {
  MAX_BRIDGE_CAPTURE_BASE64_CHARS,
  MAX_BRIDGE_CAPTURE_SIDE,
  bridgePreviewCapture,
  bridgeScreenshotResult,
  captureBridgePreview,
  centeredCamera,
} from "./bridge";
