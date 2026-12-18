// Renderer status line under the stage toolbar.
//
// It is the only place the studio explains the renderer: which one is live, why
// WebGPU handed the stage back to PixiJS, and how to retry. Every sentence is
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
  /** Switch back to PixiJS explicitly. */
  onPixi(): void;
  /** Try WebGPU again after a fallback. */
  onRetry(): void;
};

const COPY = {
  loading: {
    en: "Starting the WebGPU renderer…",
    ru: "Запуск рендерера WebGPU…",
  },
  webgpu: {
    en: "WebGPU stage",
    ru: "Сцена WebGPU",
  },
  recovered: {
    en: "WebGPU recovered after a lost surface",
    ru: "WebGPU восстановлен после потери поверхности",
  },
  pixi: {
    en: "PixiJS stage",
    ru: "Сцена PixiJS",
  },
  retry: { en: "Try WebGPU", ru: "Попробовать WebGPU" },
  back: { en: "Use PixiJS", ru: "Перейти на PixiJS" },
  renderer: { en: "Stage renderer", ru: "Рендерер сцены" },
  pixiOption: { en: "PixiJS", ru: "PixiJS" },
  webgpuOption: { en: "WebGPU (preview)", ru: "WebGPU (предпросмотр)" },
};

function useLanguage() {
  const [language, setLanguage] = React.useState(browserLanguage);
  React.useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}

/** Localized renderer select; the values stay stable for automation. */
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
      onChange={(event) =>
        onChange(event.target.value === "webgpu" ? "webgpu" : "pixi")
      }
    >
      <option value="pixi">{COPY.pixiOption[language]}</option>
      <option value="webgpu">{COPY.webgpuOption[language]}</option>
    </select>
  );
}

export function RendererStatusLine({
  status,
  onPixi,
  onRetry,
}: RendererStatusLineProps) {
  const language = useLanguage();
  const copy = (key: keyof typeof COPY) => COPY[key][language];
  if (status.kind === "pixi") return null;
  return (
    <div className="rendererStatus" role="status" data-renderer-status={status.kind}>
      <span className="rendererDot" aria-hidden="true" />
      <span>
        {status.kind === "fallback"
          ? failureText(status.failure, language)
          : status.kind === "loading"
            ? copy("loading")
            : `${copy(status.kind)} · ${status.adapter || status.format}`}
      </span>
      {status.kind === "fallback" ? (
        <button type="button" onClick={onRetry}>
          {copy("retry")}
        </button>
      ) : (
        <button type="button" onClick={onPixi}>
          {copy("back")}
        </button>
      )}
    </div>
  );
}
