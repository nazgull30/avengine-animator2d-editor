export type Language = "en" | "ru";

export type ActivitySeverity = "info" | "success" | "warning" | "error";

export type ActivityKey =
  | "sessionStarted"
  | "exampleOpened"
  | "projectOpened"
  | "projectCreated"
  | "editApplied"
  | "weightEdit"
  | "geometryEdit"
  | "meshConverted"
  | "undo"
  | "redo"
  | "meshWeightsOpened"
  | "meshWeightsClosed"
  | "geometryOpened"
  | "geometryClosed"
  | "rigidSpritesWarning"
  | "noArtworkWarning"
  | "rendererFallback";

export type ActivityInput = {
  severity: ActivitySeverity;
  key?: ActivityKey;
  /** Raw, already-composed message; sanitized before it enters the log. */
  text?: string;
  params?: Record<string, string>;
  dedupeKey?: string;
  dedupeWindowMs?: number;
};

export type ActivityEntry = {
  id: number;
  time: number;
  severity: ActivitySeverity;
  key?: ActivityKey;
  text?: string;
  params?: Record<string, string>;
};
