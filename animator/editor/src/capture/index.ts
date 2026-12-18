// Clean capture path: an explicit camera, time and alpha on the shared Rust
// offscreen renderer, with no editor stage and no canvas snapshot.
//
// PNG workers use [`capturePreviewPng`]; video workers open one
// [`openCapture`] session and seek it; the MCP bridge adapters in `bridge.ts`
// speak the existing `onPreview` and screenshot envelopes; the editor's PNG
// archive and sprite sheet actions use [`exportCapturePngZip`] and
// [`exportCaptureSheet`] when the studio presents with WebGPU.

export {
  CAPTURE_CLEAR_RGBA8,
  CAPTURE_FLIP_HEIGHT,
  CaptureRequestError,
  MAX_CAPTURE_SIDE,
  MIN_CAPTURE_SIDE,
  capturePlan,
  normalizeCaptureRequest,
  reelFrames,
  samePlan,
  type CaptureCamera,
  type CaptureReelFrame,
  type CaptureReelFramesInput,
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
export {
  MAX_SEQUENCE_FRAMES,
  capturePngSequence,
  decodePngBase64,
  encodePngBase64,
  planPngSequence,
  sequenceFrameNames,
  sequenceStem,
  type CapturedPngSequence,
  type PngSequenceEntry,
  type PngSequencePlan,
  type PngSequenceRequest,
  type RawImage,
} from "./png";
export {
  MAX_PADDING,
  MAX_SHEET_CELLS,
  MAX_SHEET_SIDE,
  captureSpriteSheet,
  composeSheet,
  composeSheetImage,
  planCaptureSheet,
  sheetBackground,
  sheetLayout,
  type CaptureSheet,
  type CaptureSheetPlan,
  type CaptureSheetRequest,
  type SheetFrame,
  type SheetLayout,
} from "./sheet";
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
export {
  captureOverlayDraws,
  paintCaptureOverlay,
  type CaptureOverlay,
  type CaptureOverlayHost,
} from "./overlay";
export {
  captureSelected,
  captureUnavailable,
  exportCapturePngZip,
  exportCaptureSheet,
  type CaptureExportOptions,
} from "./export";
