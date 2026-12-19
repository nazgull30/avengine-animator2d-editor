// Renderer status line under the stage toolbar.
//
// It is the only place the studio explains the renderer: which Rust backend is
// live, which failure stopped the stage, and how to retry. Every sentence is
// localized in the editor's two languages and follows the Help language toggle
// while the editor is open.

import React from "react";
import {
  browserLanguage,
  failureText,
  subscribeLanguage,
  type RendererChoice,
  type RendererStatus,
} from "./choice";

export type RendererStatusLineProps = {
  status: RendererStatus;
  /** Try the Rust renderer again after a failure. */
  onRetry(): void;
};

const COPY = {
  loading: {
    en: "Starting the Rust renderer…",
    ru: "Запуск рендерера Rust…",
  },
  webgpu: {
    en: "WebGPU stage",
    ru: "Сцена WebGPU",
  },
  webgl2: {
    en: "WebGL2 stage",
    ru: "Сцена WebGL2",
  },
  recovered: {
    en: "recovered after a lost surface",
    ru: "восстановлен после потери поверхности",
  },
  retry: { en: "Try Rust", ru: "Попробовать Rust" },
  renderer: { en: "Stage renderer", ru: "Рендерер сцены" },
  webgpuOption: {
    en: "Rust (WebGPU, then WebGL2)",
    ru: "Rust (WebGPU, затем WebGL2)",
  },
};

function useLanguage() {
  const [language, setLanguage] = React.useState(browserLanguage);
  React.useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}

/**
 * Localized renderer label for the stage toolbar.
 *
 * The studio carries one renderer, so this only names it; the value stays
 * stable for automation that reads the control.
 */
export function RendererChoiceSelect({
  value,
  onChange,
}: {
  value: RendererChoice;
  onChange(choice: RendererChoice): void;
}) {
  const language = useLanguage();
  return (
    <select
      aria-label="Renderer"
      title={COPY.renderer[language]}
      value={value}
      onChange={() => onChange("webgpu")}
    >
      <option value="webgpu">{COPY.webgpuOption[language]}</option>
    </select>
  );
}

export function RendererStatusLine({ status, onRetry }: RendererStatusLineProps) {
  const language = useLanguage();
  const copy = (key: keyof typeof COPY) => COPY[key][language];
  // A live stage keeps one line whether or not it recovered, so a recovery
  // never resizes the pane it presents in; the full sentence stays available as
  // the element's title. A failure replaces the stage and may wrap freely.
  const message =
    status.kind === "fallback"
      ? failureText(status.failure, language)
      : status.kind === "loading"
        ? copy("loading")
        : `${copy(status.backend)}${
            status.kind === "recovered" ? ` · ${copy("recovered")}` : ""
          } · ${status.adapter || status.format}`;
  // The renderer's own message is what a person needs to tell a defect from a
  // device loss, so a failure carries it in the title and in a data attribute
  // for automation instead of discarding it behind the localized sentence.
  const detail = status.kind === "fallback" ? status.detail.trim() : "";
  const title = detail ? `${message} (${detail})` : message;
  return (
    <div
      className="rendererStatus"
      role="status"
      data-renderer-status={status.kind}
      data-renderer-backend={
        status.kind === "webgpu" || status.kind === "recovered"
          ? status.backend
          : undefined
      }
      data-renderer-detail={detail || undefined}
    >
      <span className="rendererDot" aria-hidden="true" />
      <span className="rendererMessage" title={title}>
        {message}
      </span>
      {status.kind === "fallback" && (
        <button type="button" onClick={onRetry}>
          {copy("retry")}
        </button>
      )}
    </div>
  );
}
