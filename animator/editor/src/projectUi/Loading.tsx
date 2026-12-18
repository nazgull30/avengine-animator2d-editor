import { useId } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, X } from "lucide-react";
import "./loading.css";

/** Stages one example open passes through while its artwork decodes. */
export type LoadStage = "document" | "rig" | "images" | "finish";

/** What the loading popup shows: the example name and the work done so far. */
export type LoadingState = {
  label: string;
  stage: LoadStage;
  completed?: number;
  total?: number;
};

type Language = "en" | "ru";

// The editor keeps one language choice for Help and its tooltips; the loader
// reads the same setting so a Russian session sees Russian progress strings.
function language(): Language {
  const current = document.documentElement.dataset.helpLanguage;
  if (current === "ru" || current === "en") return current;
  try {
    return localStorage.getItem("avengine.animator.help.language") === "ru"
      ? "ru"
      : "en";
  } catch {
    return "en";
  }
}

const stages: Record<Language, Record<LoadStage, string>> = {
  en: {
    document: "Reading animation data",
    rig: "Preparing rig",
    images: "Loading images",
    finish: "Finishing up",
  },
  ru: {
    document: "Чтение данных анимации",
    rig: "Подготовка rig",
    images: "Загрузка изображений",
    finish: "Завершение",
  },
};

/**
 * Non-modal loading popup for an example switch. It never blocks the editor,
 * so the page can paint while the document and its art are read, and it keeps
 * the progress bar indeterminate unless the document itself declares how many
 * images there are. No percentage is invented.
 */
export function ProjectLoading({
  state,
  onCancel,
}: {
  state: LoadingState;
  onCancel: () => void;
}) {
  const heading = useId();
  const ru = language() === "ru";
  const total = state.total ?? 0;
  const completed = Math.min(state.completed ?? 0, total);
  const title = ru ? `Открытие «${state.label}»` : `Opening ${state.label}`;
  const count = total
    ? ru
      ? `${completed} из ${total} изображений`
      : `${completed} of ${total} images`
    : "";
  const progressLabel = ru
    ? "Ход загрузки изображений"
    : "Image loading progress";
  return createPortal(
    <div
      className="loadingPopover"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      aria-busy="true"
    >
      <header>
        <LoaderCircle className="loadingSpinner" size={18} aria-hidden="true" />
        <h2 id={heading}>{title}</h2>
        <button
          aria-label={ru ? "Отменить загрузку" : "Cancel loading"}
          title={ru ? "Отменить загрузку" : "Cancel loading"}
          onClick={onCancel}
        >
          <X size={16} />
        </button>
      </header>
      <div className="loadingMeta" role="status" aria-live="polite">
        <span>{stages[ru ? "ru" : "en"][state.stage]}</span>
        {count && <span>{count}</span>}
      </div>
      {total ? (
        <progress aria-label={progressLabel} max={total} value={completed} />
      ) : (
        <progress aria-label={progressLabel} />
      )}
    </div>,
    document.body,
  );
}
