// English and Russian copy for the activity console, footer summary and the
// edit-mesh warning. Messages are resolved at render time so switching the
// editor language updates existing entries too.

import { failureText, type RendererFailure } from "../renderer/choice";
import { formatActivityTime } from "./store";
import type { ActivityEntry, ActivityKey, ActivitySeverity, Language } from "./types";

const MESSAGES: Record<Language, Record<ActivityKey, string>> = {
  en: {
    sessionStarted: "Session started · {name}",
    exampleOpened: "Example opened · {name}",
    projectOpened: "Project opened · {name}",
    projectCreated: "New project created",
    editApplied: "Edit applied · r{revision}",
    weightEdit: "Mesh weights updated · r{revision}",
    geometryEdit: "Mesh geometry updated · r{revision}",
    meshConverted: "Mesh conversion applied · r{revision}",
    undo: "Undo · r{revision}",
    redo: "Redo · r{revision}",
    meshWeightsOpened: "Mesh weights opened",
    meshWeightsClosed: "Mesh weights closed",
    geometryOpened: "Mesh geometry editing opened",
    geometryClosed: "Mesh geometry editing closed",
    rigidSpritesWarning:
      "This skin uses rigid sprites, not mesh geometry. To edit geometry, open Mesh weights and press Make rigid contour mesh (Mesh weights → Make rigid contour mesh). Nothing is converted automatically.",
    noArtworkWarning:
      "This skin has no visible artwork. Pick another skin or add artwork in Setup.",
    rendererFallback: "Stage renderer stopped.",
  },
  ru: {
    sessionStarted: "Сессия запущена · {name}",
    exampleOpened: "Пример открыт · {name}",
    projectOpened: "Проект открыт · {name}",
    projectCreated: "Создан новый проект",
    editApplied: "Правка применена · r{revision}",
    weightEdit: "Веса меша обновлены · r{revision}",
    geometryEdit: "Геометрия меша обновлена · r{revision}",
    meshConverted: "Преобразование меша применено · r{revision}",
    undo: "Отмена · r{revision}",
    redo: "Повтор · r{revision}",
    meshWeightsOpened: "Веса меша открыты",
    meshWeightsClosed: "Веса меша закрыты",
    geometryOpened: "Редактирование геометрии меша открыто",
    geometryClosed: "Редактирование геометрии меша закрыто",
    rigidSpritesWarning:
      "В этом скине используются жёсткие спрайты, а не геометрия меша. Чтобы редактировать геометрию, откройте «Веса меша» и нажмите «Сделать жёсткий контурный меш» (Веса меша → Сделать жёсткий контурный меш). Автоматическая конвертация не выполняется.",
    noArtworkWarning:
      "В этом скине нет видимой графики. Выберите другой скин или добавьте графику в режиме «Setup».",
    rendererFallback: "Рендерер сцены остановлен.",
  },
};

const UI = {
  en: {
    consoleTitle: "Activity console",
    consoleLabel: "Activity console",
    openConsole: "Open activity console",
    collapse: "Collapse activity console",
    noActivity: "No activity yet",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Copy failed",
    clear: "Clear",
    openWindow: "Open in separate window",
    popupBlocked:
      "The browser blocked the separate window. The console stays available here.",
    popupTitle: "Activity log",
    popupHint: "Live session log. This window closes when the editor closes.",
    empty: "No activity yet",
    severityInfo: "Info",
    severitySuccess: "Done",
    severityWarning: "Warning",
    severityError: "Error",
    countOne: "1 entry",
    countMany: "{count} entries",
    dismiss: "Dismiss warning",
    openWeightsShortcut: "Mesh weights →",
    openWeightsAria: "Open Mesh weights to convert a part",
    rigidWarningEn:
      "This skin has no mesh attachments; its visible artwork is rigid sprites. To edit geometry, open Mesh weights and press Make rigid contour mesh (Mesh weights → Make rigid contour mesh). Nothing is converted automatically.",
    emptySkin:
      "This skin has no visible artwork. Pick another skin or add artwork in Setup.",
    linkedMesh: (source: string) =>
      `Linked mesh. Edit source attachment "${source}" in the skin that owns it, or pick another mesh.`,
  },
  ru: {
    consoleTitle: "Журнал действий",
    consoleLabel: "Журнал действий",
    openConsole: "Открыть журнал действий",
    collapse: "Свернуть журнал действий",
    noActivity: "Действий пока нет",
    copy: "Копировать",
    copied: "Скопировано",
    copyFailed: "Не удалось скопировать",
    clear: "Очистить",
    openWindow: "Открыть в отдельном окне",
    popupBlocked:
      "Браузер заблокировал отдельное окно. Журнал остаётся доступен здесь.",
    popupTitle: "Журнал действий",
    popupHint:
      "Живой журнал сессии. Окно закроется вместе с редактором.",
    empty: "Действий пока нет",
    severityInfo: "Инфо",
    severitySuccess: "Готово",
    severityWarning: "Внимание",
    severityError: "Ошибка",
    countOne: "1 запись",
    countMany: "Записей: {count}",
    dismiss: "Закрыть предупреждение",
    openWeightsShortcut: "Веса меша →",
    openWeightsAria: "Открыть «Веса меша», чтобы преобразовать часть",
    rigidWarningEn:
      "В этом скине нет мешей; видимая графика состоит из жёстких спрайтов. Чтобы редактировать геометрию, откройте «Веса меша» и нажмите «Сделать жёсткий контурный меш» (Веса меша → Сделать жёсткий контурный меш). Автоматическая конвертация не выполняется.",
    emptySkin:
      "В этом скине нет видимой графики. Выберите другой скин или добавьте графику в режиме «Setup».",
    linkedMesh: (source: string) =>
      `Связанный меш. Отредактируйте исходный аттачмент "${source}" в скине, которому он принадлежит, или выберите другой меш.`,
  },
} as const;

export type UiLanguage = keyof typeof UI;

function fill(template: string, params?: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (all, name: string) =>
    params && name in params ? params[name] : all,
  );
}

export function uiCopy(
  language: Language,
  key: Exclude<keyof (typeof UI)["en"], "rigidWarningEn" | "emptySkin" | "linkedMesh">,
  params?: Record<string, string>,
) {
  return fill(UI[language][key], params);
}

export function severityLabel(language: Language, severity: ActivitySeverity) {
  if (severity === "success") return UI[language].severitySuccess;
  if (severity === "warning") return UI[language].severityWarning;
  if (severity === "error") return UI[language].severityError;
  return UI[language].severityInfo;
}

export function resolveActivity(entry: ActivityEntry, language: Language) {
  if (entry.key === "rendererFallback") {
    const failure = entry.params?.failure as RendererFailure | undefined;
    const known = new Set([
      "unsupported",
      "package",
      "adapter",
      "device-lost",
      "surface-lost",
      "exception",
      "timeout",
    ]);
    return failure && known.has(failure)
      ? failureText(failure, language)
      : MESSAGES[language][entry.key];
  }
  if (entry.key) return fill(MESSAGES[language][entry.key], entry.params);
  return entry.text ?? "";
}

export function formatActivityLine(entry: ActivityEntry, language: Language) {
  return `[${formatActivityTime(entry.time)}] ${severityLabel(language, entry.severity)}: ${resolveActivity(entry, language)}`;
}

export function formatActivityText(entries: readonly ActivityEntry[], language: Language) {
  return entries.map((entry) => formatActivityLine(entry, language)).join("\n");
}

/** Copy used by the Edit mesh notice in MeshSetup. */
export function meshNoticeCopy(language: Language) {
  const copy = UI[language];
  return {
    rigid: copy.rigidWarningEn,
    empty: copy.emptySkin,
    linked: copy.linkedMesh,
    dismiss: copy.dismiss,
    shortcut: copy.openWeightsShortcut,
    shortcutAria: copy.openWeightsAria,
  };
}

export { UI };
