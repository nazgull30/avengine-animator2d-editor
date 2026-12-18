// Renderer choice for the studio stage.
//
// The studio presents with the Rust renderer by default: WebGPU first, then the
// WebGL2 generation of the same host when the browser offers no WebGPU. PixiJS
// is the explicit fallback the user can still choose, and the last resort when
// neither Rust backend starts. The choice is read once at startup, it never
// changes the document, and every failure path keeps unsaved edits, history and
// the current selection. This module owns the durable shape and the localized
// messages; the canvas itself lives in `WebGpuStage.tsx`.

/** Renderer the stage presents with. */
export type RendererChoice = "pixi" | "webgpu";

/** Where the choice lives between sessions. */
export type RendererStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** One browser-wide key: the renderer is a preference, not project data. */
export const RENDERER_STORAGE_KEY = "avengine.animator.renderer";

/**
 * Why the WebGPU stage is not presenting.
 *
 * Every value maps to a localized sentence, so a fallback never appears as a
 * bare code and never blocks the editor.
 */
export type RendererFailure =
  | "unsupported"
  | "package"
  | "adapter"
  | "device-lost"
  | "surface-lost"
  | "timeout"
  | "exception";

/** Which Rust backend is presenting; PixiJS has no backend of its own. */
export type RendererBackend = "webgpu" | "webgl2";

/** Where the renderer currently is. */
export type RendererStatus =
  | { kind: "pixi" }
  | { kind: "loading" }
  | { kind: "webgpu"; adapter: string; format: string; backend: RendererBackend }
  | { kind: "recovered"; adapter: string; format: string; backend: RendererBackend }
  | { kind: "fallback"; failure: RendererFailure; detail: string };

/** Localized copy for one failure, in the editor's two languages. */
export const RENDERER_FAILURES: Record<
  RendererFailure,
  { en: string; ru: string }
> = {
  unsupported: {
    en: "This browser offers neither WebGPU nor WebGL2. The stage stays on PixiJS and your edits are kept.",
    ru: "Браузер не предоставляет ни WebGPU, ни WebGL2. Сцена остаётся на PixiJS, правки сохранены.",
  },
  package: {
    en: "The Rust renderer package is not part of this build. The stage stays on PixiJS.",
    ru: "Пакет рендерера Rust не входит в эту сборку. Сцена остаётся на PixiJS.",
  },
  adapter: {
    en: "No usable WebGPU adapter was offered. The stage stays on PixiJS.",
    ru: "Подходящий адаптер WebGPU не найден. Сцена остаётся на PixiJS.",
  },
  "device-lost": {
    en: "The GPU device was lost. The stage fell back to PixiJS and your edits are kept.",
    ru: "GPU-устройство потеряно. Сцена перешла на PixiJS, правки сохранены.",
  },
  "surface-lost": {
    en: "The canvas surface could not be restored. The stage fell back to PixiJS.",
    ru: "Поверхность canvas не восстановлена. Сцена перешла на PixiJS.",
  },
  exception: {
    en: "The WebGPU renderer stopped unexpectedly. The stage fell back to PixiJS.",
    ru: "Рендерер WebGPU неожиданно остановился. Сцена перешла на PixiJS.",
  },
  timeout: {
    en: "The Rust renderer did not start in time. The stage moved to PixiJS; your edits are kept and you can retry.",
    ru: "Рендерер Rust не запустился вовремя. Сцена перешла на PixiJS, правки сохранены; можно попробовать снова.",
  },
};

/** Localized label for one failure. */
export function failureText(failure: RendererFailure, language: "en" | "ru") {
  return RENDERER_FAILURES[failure][language];
}

/**
 * Read the remembered choice.
 *
 * Only an explicit `pixi` opts the stage out of the Rust renderer. A missing,
 * blocked or unreadable value keeps the default, so a preference written by an
 * older build still means what it said and a corrupted entry never pins the
 * stage to the wrong renderer.
 */
export function readRendererChoice(storage: RendererStorage | undefined): RendererChoice {
  try {
    return storage?.getItem(RENDERER_STORAGE_KEY) === "pixi" ? "pixi" : "webgpu";
  } catch {
    return "webgpu";
  }
}

/** Remember the choice; a blocked storage keeps the session working. */
export function writeRendererChoice(
  storage: RendererStorage | undefined,
  choice: RendererChoice,
) {
  try {
    storage?.setItem(RENDERER_STORAGE_KEY, choice);
  } catch {
    // Best effort: the next reload falls back to the default Rust renderer.
  }
}

/**
 * An explicit `?renderer=webgpu|pixi` wins over the stored choice.
 *
 * It is the only way to exercise the choice in a link or a test without
 * touching the user's stored preference, and it is not written back.
 */
export function queryRendererChoice(search: string): RendererChoice | undefined {
  const value = new URLSearchParams(search).get("renderer");
  return value === "webgpu" || value === "pixi" ? value : undefined;
}

/** The browser's storage surface, or `undefined` when it is blocked. */
export function browserRendererStorage(): RendererStorage | undefined {
  try {
    return (globalThis as { localStorage?: RendererStorage }).localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The renderer the studio is presenting with, without opening a stage.
 *
 * It resolves the same way startup does: an explicit query wins, then the
 * remembered choice, and a missing or unreadable value is the Rust renderer.
 * Export paths use it to pick the capture the live stage uses, so a stage the
 * user deliberately put back on PixiJS also exports through PixiJS.
 */
export function selectedRendererChoice(
  search: string | undefined = (globalThis as { location?: { search: string } }).location?.search,
  storage: RendererStorage | undefined = browserRendererStorage(),
): RendererChoice {
  return (search === undefined ? undefined : queryRendererChoice(search)) ?? readRendererChoice(storage);
}

/** Storage key the Help language choice already owns; the editor shares it. */
const LANGUAGE_STORAGE_KEY = "avengine.animator.help.language";

/** Current interface language, without changing the Help language. */
export function browserLanguage(): "en" | "ru" {
  try {
    const stored = (globalThis as { localStorage?: Storage }).localStorage?.getItem(
      LANGUAGE_STORAGE_KEY,
    );
    if (stored === "ru" || stored === "en") return stored;
  } catch {
    // Blocked storage keeps the default language.
  }
  return typeof navigator !== "undefined" && /^ru\b/i.test(navigator.language ?? "")
    ? "ru"
    : "en";
}

/** Follow the Help language toggle while the editor is open. */
export function subscribeLanguage(listener: (language: "en" | "ru") => void) {
  const handler = (event: Event) => {
    listener((event as CustomEvent<string>).detail === "ru" ? "ru" : "en");
  };
  globalThis.addEventListener?.("animator-help-language", handler);
  return () => globalThis.removeEventListener?.("animator-help-language", handler);
}
