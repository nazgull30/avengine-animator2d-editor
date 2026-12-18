// Renderer preference for the studio stage.
//
// The studio presents with the Rust renderer: WebGPU first, then the WebGL2
// generation of the same host on a canvas of its own when the browser offers no
// WebGPU. There is no second renderer to switch to, so this module owns only the
// durable preference, the migration of values written by older builds, the
// localized failure copy and the retry wording. The canvas itself lives in
// `WebGpuStage.tsx`.
//
// A preference is read once at startup and never changes the document; every
// failure path keeps unsaved edits, history and the current selection.

/** The renderer the stage presents with; the Rust host is the only one. */
export type RendererChoice = "webgpu";

/** Where the preference lives between sessions. */
export type RendererStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** One browser-wide key: the renderer is a preference, not project data. */
export const RENDERER_STORAGE_KEY = "avengine.animator.renderer";

/**
 * Why the Rust stage is not presenting.
 *
 * Every value maps to a localized sentence, so a failure never appears as a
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

/** Which Rust backend is presenting. */
export type RendererBackend = "webgpu" | "webgl2";

/** Where the renderer currently is. */
export type RendererStatus =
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
    en: "This browser offers neither WebGPU nor WebGL2, so no stage can start. Your edits are kept and you can retry.",
    ru: "Браузер не предоставляет ни WebGPU, ни WebGL2, поэтому сцена не запускается. Правки сохранены, можно попробовать снова.",
  },
  package: {
    en: "The Rust renderer package is not part of this build, so no stage can start. Your edits are kept and you can retry.",
    ru: "Пакет рендерера Rust не входит в эту сборку, поэтому сцена не запускается. Правки сохранены, можно попробовать снова.",
  },
  adapter: {
    en: "No usable WebGPU adapter was offered and the WebGL2 fallback did not start. Your edits are kept and you can retry.",
    ru: "Подходящий адаптер WebGPU не найден, резервный WebGL2 не запустился. Правки сохранены, можно попробовать снова.",
  },
  "device-lost": {
    en: "The GPU device was lost and the stage could not be rebuilt. Your edits are kept and you can retry.",
    ru: "GPU-устройство потеряно, сцену не удалось пересобрать. Правки сохранены, можно попробовать снова.",
  },
  "surface-lost": {
    en: "The canvas surface could not be restored, so no stage is presenting. Your edits are kept and you can retry.",
    ru: "Поверхность canvas не восстановлена, сцена не отображается. Правки сохранены, можно попробовать снова.",
  },
  exception: {
    en: "The Rust renderer stopped unexpectedly and no stage is presenting. Your edits are kept and you can retry.",
    ru: "Рендерер Rust неожиданно остановился, сцена не отображается. Правки сохранены, можно попробовать снова.",
  },
  timeout: {
    en: "The Rust renderer did not start in time, so no stage is presenting. Your edits are kept and you can retry.",
    ru: "Рендерер Rust не запустился вовремя, сцена не отображается. Правки сохранены, можно попробовать снова.",
  },
};

/** Localized label for one failure. */
export function failureText(failure: RendererFailure, language: "en" | "ru") {
  return RENDERER_FAILURES[failure][language];
}

/**
 * Read the remembered preference and migrate one written by an older build.
 *
 * An older build could store `pixi` for a stage this build no longer carries.
 * The value is not a choice any more, so it is rewritten to the Rust renderer
 * once, which keeps a later rollback from restoring a renderer that is gone. A
 * missing, blocked or unreadable value simply uses the Rust renderer.
 */
export function readRendererChoice(storage: RendererStorage | undefined): RendererChoice {
  try {
    const stored = storage?.getItem(RENDERER_STORAGE_KEY);
    if (stored !== null && stored !== undefined && stored !== "webgpu") {
      storage?.setItem(RENDERER_STORAGE_KEY, "webgpu");
    }
  } catch {
    // Blocked or failing storage keeps the default Rust renderer.
  }
  return "webgpu";
}

/** Remember the preference; a blocked storage keeps the session working. */
export function writeRendererChoice(
  storage: RendererStorage | undefined,
  choice: RendererChoice = "webgpu",
) {
  try {
    storage?.setItem(RENDERER_STORAGE_KEY, choice);
  } catch {
    // Best effort: the next reload uses the Rust renderer anyway.
  }
}

/**
 * An explicit `?renderer=webgpu` names the Rust renderer in a link or a test.
 *
 * `?renderer=pixi` is accepted as a legacy alias from earlier links and tests,
 * but it now resolves to the Rust renderer: the stage it named no longer exists,
 * and ignoring the parameter silently would leave a stale link looking broken.
 * The parameter is never written back to the stored preference.
 */
export function queryRendererChoice(search: string): RendererChoice | undefined {
  const value = new URLSearchParams(search).get("renderer");
  return value === "webgpu" || value === "pixi" ? "webgpu" : undefined;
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
 * The renderer the studio presents with, without opening a stage.
 *
 * Export paths use it to confirm they run on the same Rust capture the live
 * stage presents with; there is no second renderer to capture through.
 */
export function selectedRendererChoice(
  search: string | undefined = (globalThis as { location?: { search: string } }).location?.search,
  storage: RendererStorage | undefined = browserRendererStorage(),
): RendererChoice {
  if (search !== undefined && queryRendererChoice(search) !== undefined) return "webgpu";
  return readRendererChoice(storage);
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
