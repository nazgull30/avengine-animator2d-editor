// Texture atlas viewer: the project's existing pages and regions, without edits.
//
// A page is one texture asset. It is painted from the committed bitmap with a
// transparency checkerboard, the attachments that sample it are outlined and
// named, and selecting one shows its identity, source pixels, rig size and
// pivot. Panning, zooming, an alpha-only view and a cursor alpha readout answer
// the question "which pixels does this region actually use".
//
// Nothing here writes: no binding, no region change, no revision. The viewer
// reads the snapshot the editor already holds and the bytes the browser already
// decoded, so opening and closing it never enters undo history or meets a lock.
//
// `readAlphaPixels` is the one bounded allocation: a page above
// `ALPHA_VIEW_MAX_PIXELS` is reported instead of decoded.

import {
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Grid2X2,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  ScanSearch,
  Search,
  X,
} from "lucide-react";
import type { ImageAssets } from "../imageAssets";
import type { DecodedRgba } from "../decodedImage";
import { browserLanguage, subscribeLanguage } from "../renderer/choice";
import {
  atlasRegionKey,
  buildAtlasPages,
  filterRegions,
  linkReasons,
  regionIsUnused,
  regionsAtPixel,
  regionsForBone,
  unusedRegions,
  type AtlasHighlight,
  type AtlasLinkReason,
  type AtlasPage,
  type AtlasPageRegion,
  type AtlasSkin,
  type AtlasSlot,
} from "./atlasPages";
import { AtlasAuthoringPanel, type DraftRegion } from "./AtlasAuthoringPanel";
import { AtlasSuggestionPanel } from "./AtlasSuggestionPanel";
import {
  sameRect,
  suggestRegions,
  suggestionAttachmentIds,
  suggestionDeclarationIds,
  unionRect,
  type SuggestionCorrection,
  type SuggestionRect,
  type SuggestionRegion,
} from "./atlasSuggestions";
import type { DeclarationRow } from "./atlasDeclarations";
import {
  adjustCommand,
  densitySize,
  drawCommand,
  handlePoints,
  hitRegion,
  rectFromPoints,
  resizeRegion,
  type ExistingAttachment,
  type PageSize,
  type Rect,
  type RegionHandle,
} from "./atlasAuthoring";
import {
  lockedAssetFor,
  readLockedAssets,
  textureByteRefusal,
  toggleTextureLock,
  type TextureLockDocument,
} from "./atlasLocks";
import type {
  SavedAtlasRecord,
  SavedDeclaration,
} from "./atlasRecords";
import type { Command } from "../session/commands";
import type { Vec2 } from "../session/types";
import "./atlasViewer.css";

type Language = "en" | "ru";

/** Largest page the alpha view decodes: a 2048 × 2048 sheet exactly fits. */
export const ALPHA_VIEW_MAX_PIXELS = 4194304;

/** Region outline colour, matching the stage's mint accents. */
const OUTLINE = "#73e5c4";
const SELECTED = "#ffd166";
/** Colour of the rectangle being drawn or adjusted, and of its handles. */
const DRAFT = "#7cc4ff";
/** Rows linked to the selection: shared cell, same slot, same bone. */
const LINKED = "#8fd8ff";
/** Regions the current skin does not draw but the page still holds. */
const UNUSED = "#8a93a6";
/** Smallest magnification the zoom controls reach. */
const MIN_ZOOM = 0.02;
/** Largest magnification the zoom controls reach. */
const MAX_ZOOM = 32;
/** Fit never magnifies past this, so a 12 px page is not blown up 32 times. */
const FIT_MAX_ZOOM = 8;

/**
 * Revisioned write access the editor lends the viewer.
 *
 * Every authoring control leaves as exactly one document command, so a drag or
 * an import is one undo step and a refusal leaves the document, the revision
 * and both history stacks untouched. A viewer mounted without it stays the
 * read-only inspector it has always been.
 */
export type AtlasViewerEdit = {
  apply(command: Command): { ok: true } | { ok: false; message: string };
  undo(): void;
  redo(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
};

/**
 * Staging access for accepted regions with no slot.
 *
 * The viewer hands the declarations it accepted to the project, which merges
 * them into the atlas record the save and the ZIP already carry. Nothing is
 * attached, and a refusal leaves the staged records untouched.
 */
export type AtlasViewerDeclare = (rows: readonly DeclarationRow[], page: {
  readonly width: number;
  readonly height: number;
}) =>
  | { readonly ok: true; readonly path: string; readonly text: string; readonly added: number }
  | { readonly ok: false; readonly message: string };

/** Project state the viewer reads; opening it never mutates the document. */
export type AtlasViewerDocument = {
  readonly skins: readonly AtlasSkin[];
  readonly slots: readonly AtlasSlot[];
  /** Whole textures the document locks; every region of such a page is
   * refused by the store, and the viewer names the lock instead of hiding
   * the refusal. */
  readonly locked_assets?: readonly string[];
};

function useLanguage() {
  const [language, setLanguage] = useState<Language>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}

const COPY = {
  title: { en: "Texture atlas viewer", ru: "Просмотр текстурного атласа" },
  close: { en: "Close atlas viewer", ru: "Закрыть просмотр атласа" },
  compact: { en: "Minimize atlas viewer", ru: "Свернуть просмотр атласа" },
  restore: { en: "Restore atlas viewer", ru: "Развернуть просмотр атласа" },
  allTextures: { en: "All textures", ru: "Все текстуры" },
  allTexturesHint: {
    en: "Show every project texture file as a grid",
    ru: "Показать все файлы текстур проекта сеткой",
  },
  backToPage: {
    en: "Return to the packed page view",
    ru: "Вернуться к просмотру страницы",
  },
  allTexturesGrid: { en: "All project textures", ru: "Все текстуры проекта" },
  textureFiles: { en: "Texture files", ru: "Файлы текстур" },
  textureHint: {
    en: "Select a texture tile to inspect its page and regions.",
    ru: "Выберите плитку текстуры, чтобы открыть её страницу и области.",
  },
  textureCount: {
    en: "{count} textures",
    ru: "{count} текстур",
  },
  textureRegions: { en: "{count} regions", ru: "{count} регионов" },
  textureBones: { en: "Bones: {names}", ru: "Кости: {names}" },
  textureSlots: { en: "Slots: {names}", ru: "Слоты: {names}" },
  textureSharedFile: { en: "shared file", ru: "общий файл" },
  textureNoPath: { en: "No declared path", ru: "Путь не объявлен" },
  textureMissing: { en: "Missing image", ru: "Изображение отсутствует" },
  page: { en: "Atlas page", ru: "Страница атласа" },
  pageOption: {
    en: "{asset} — {size} · {count} regions",
    ru: "{asset} — {size} · {count} регионов",
  },
  pageOptionWhole: {
    en: "{asset} — full image · {count} regions",
    ru: "{asset} — целое изображение · {count} регионов",
  },
  search: { en: "Search regions", ru: "Поиск областей" },
  searchHint: {
    en: "Filter by attachment, slot, skin or size",
    ru: "Фильтр по вложению, слоту, скину или размеру",
  },
  zoomIn: { en: "Zoom in", ru: "Приблизить" },
  zoomOut: { en: "Zoom out", ru: "Отдалить" },
  fit: { en: "Fit page", ru: "Вписать страницу" },
  zoomTo: { en: "Zoom to region", ru: "Приблизить к области" },
  alpha: { en: "Alpha only", ru: "Только альфа" },
  outlines: { en: "Outlines", ru: "Контуры" },
  labels: { en: "Names", ru: "Названия" },
  zoomValue: { en: "Zoom {percent}%", ru: "Масштаб {percent}%" },
  regions: { en: "Regions", ru: "Области" },
  noMatch: {
    en: "No region matches this search.",
    ru: "Ни одна область не соответствует поиску.",
  },
  noRegions: {
    en: "No attachment samples this page yet.",
    ru: "Ни одно вложение пока не использует эту страницу.",
  },
  details: { en: "Region details", ru: "Сведения об области" },
  noSelection: {
    en: "Select a region in the list or on the page.",
    ru: "Выберите область в списке или на странице.",
  },
  attachment: { en: "Attachment", ru: "Вложение" },
  slot: { en: "Slot", ru: "Слот" },
  skin: { en: "Skin", ru: "Скин" },
  kind: { en: "Kind", ru: "Тип" },
  asset: { en: "Asset", ru: "Ассет" },
  path: { en: "Path", ru: "Путь" },
  source: { en: "Source pixels", ru: "Пиксели источника" },
  wholePage: { en: "whole page", ru: "вся страница" },
  pageSize: { en: "Page size", ru: "Размер страницы" },
  rigSize: { en: "Rig size", ru: "Размер в проекте" },
  pivot: { en: "Pivot offset", ru: "Смещение пивота" },
  rotation: { en: "Pivot rotation", ru: "Поворот пивота" },
  vertices: { en: "Mesh vertices", ru: "Вершины меша" },
  rectangles: { en: "Distinct rectangles", ru: "Различных прямоугольников" },
  probe: {
    en: "Page pixel {x}, {y}: alpha {alpha}",
    ru: "Пиксель страницы {x}, {y}: альфа {alpha}",
  },
  probeOut: {
    en: "Move the pointer over the page to read its alpha.",
    ru: "Наведите указатель на страницу, чтобы увидеть альфу.",
  },
  emptyTitle: { en: "No textures to show", ru: "Нет текстур для показа" },
  emptyBody: {
    en: "This project declares no textures and has no bound images. Bind an image in Setup or open the Spineboy example to see a packed sheet.",
    ru: "В проекте нет объявленных текстур и привязанных изображений. Привяжите изображение в Setup или откройте пример Spineboy, чтобы увидеть упакованный лист.",
  },
  missing: {
    en: "{asset} ({path}) has no readable image bytes; rebind the file in Setup.",
    ru: "{asset} ({path}) не имеет читаемых байтов изображения; привяжите файл заново в Setup.",
  },
  missingNoPath: {
    en: "{asset} is used by attachments but the project declares no path for it; add it under Setup → Images.",
    ru: "{asset} используется вложениями, но путь в проекте не объявлен; добавьте его в Setup → Images.",
  },
  alphaTooLarge: {
    en: "The alpha view is limited to {limit} pixels; this page is {size}.",
    ru: "Просмотр альфы ограничен {limit} пикселями; эта страница {size}.",
  },
  alphaUnavailable: {
    en: "The browser could not read this page's pixels; reopen the project to decode it again.",
    ru: "Браузер не смог прочитать пиксели этой страницы; откройте проект заново.",
  },
  count: {
    en: "{shown} of {total} regions · {rectangles} rectangles",
    ru: "{shown} из {total} регионов · {rectangles} прямоугольников",
  },
  applied: { en: "Written in one revision.", ru: "Записано одной ревизией." },
  noSlot: {
    en: "This project declares no slot to draw into.",
    ru: "В проекте нет слота, в который можно рисовать.",
  },
  links: { en: "Links", ru: "Связи" },
  linkedRectangle: { en: "shared rectangle", ru: "общий прямоугольник" },
  linkedAttachment: { en: "same attachment", ru: "то же вложение" },
  linkedSlot: { en: "same slot", ru: "тот же слот" },
  linkedBone: { en: "same bone", ru: "та же кость" },
  linkedCount: {
    en: "{count} matching regions",
    ru: "{count} совпадающих регионов",
  },
  noLinks: {
    en: "No other row on this page shares the region.",
    ru: "На этой странице нет других строк с этой областью.",
  },
  unused: { en: "unused in this skin", ru: "не используется в этом скине" },
  unusedCount: {
    en: "{count} unused in this skin",
    ru: "{count} не используется в этом скине",
  },
  following: {
    en: "Following {bone} from the stage and hierarchy",
    ru: "Слежение за {bone} со сцены и иерархии",
  },
  followHint: {
    en: "Select a joint, slot or attachment in the editor to highlight its regions here.",
    ru: "Выберите кость, слот или вложение в редакторе, чтобы подсветить их области здесь.",
  },
  lockTexture: { en: "Lock texture", ru: "Заблокировать текстуру" },
  unlockTexture: { en: "Unlock texture", ru: "Разблокировать текстуру" },
  lockedSuffix: { en: " · locked", ru: " · заблокировано" },
  lockedPage: {
    en: "This whole texture is locked: every region that samples {asset} keeps its pixels until you unlock it.",
    ru: "Вся текстура заблокирована: все области, использующие {asset}, сохраняют свои пиксели до разблокировки.",
  },
  lockedThroughAlias: {
    en: "{locked} locks the same file as {asset}; unlocking here removes that lock.",
    ru: "{locked} блокирует тот же файл, что и {asset}; разблокировка здесь снимет этот замок.",
  },
  lockRefusedReplace: {
    en: "Locked: {asset} keeps its pixels, so the new image was not applied and nothing changed.",
    ru: "Заблокировано: {asset} сохраняет свои пиксели, поэтому новое изображение не применено и ничего не изменилось.",
  },
  lockRefusedRemove: {
    en: "Locked: {asset} keeps its pixels, so its image was not dropped and nothing changed.",
    ru: "Заблокировано: {asset} сохраняет свои пиксели, поэтому изображение не удалено и ничего не изменилось.",
  },
  lockRefusedAlias: {
    en: "{locked} locks the same file as {asset}; unlock that texture to change this image.",
    ru: "{locked} блокирует тот же файл, что и {asset}; разблокируйте эту текстуру, чтобы изменить изображение.",
  },
  savedRecords: { en: "Saved atlas records", ru: "Сохранённые записи атласа" },
  savedNote: {
    en: "Read-only: the project carries these records beside its document. Nothing is imported and no attachment is created until you open a record yourself.",
    ru: "Только чтение: проект хранит эти записи рядом с документом. Ничего не импортируется и вложения не создаются, пока вы сами не откроете запись.",
  },
  savedPage: {
    en: "Page: {page} ({size})",
    ru: "Страница: {page} ({size})",
  },
  savedRegions: {
    en: "{count} region(s) in the record",
    ru: "{count} областей в записи",
  },
  savedUnplacedCount: {
    en: "{count} unplaced declaration(s)",
    ru: "{count} объявлений без области",
  },
  savedLocked: {
    en: "{locked} locks this page, so the record is only read here.",
    ru: "{locked} блокирует эту страницу, поэтому запись здесь только читается.",
  },
  savedUnknownPage: { en: "no matching texture", ru: "нет подходящей текстуры" },
  savedDeclare: { en: "{asset}: {status}", ru: "{asset}: {status}" },
  savedPlaced: { en: "placed", ru: "размещено" },
  unplaced: { en: "unplaced", ru: "не размещено" },
};

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function sizeText(size: { width: number; height: number } | null) {
  return size ? `${size.width}×${size.height}` : "?";
}

/** Trim float noise from rig units without claiming false precision. */
function unit(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** Union of the source rectangles of some regions, or null when none has one. */
function regionBounds(regions: readonly AtlasPageRegion[]) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const region of regions) {
    if (!region.source) continue;
    left = Math.min(left, region.source.x);
    top = Math.min(top, region.source.y);
    right = Math.max(right, region.source.x + region.source.width);
    bottom = Math.max(bottom, region.source.y + region.source.height);
  }
  if (left === Infinity) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function documentOf(document: AtlasViewerDocument | null | undefined) {
  return {
    skins: Array.isArray(document?.skins) ? document.skins : [],
    slots: Array.isArray(document?.slots) ? document.slots : [],
  };
}

/**
 * One page's straight-alpha texels, decoded once and cached by the caller.
 * The bound is checked before the decode so an oversized page allocates
 * nothing.
 */
async function readAlphaPixels(
  images: ImageAssets,
  page: AtlasPage,
): Promise<{ pixels?: DecodedRgba; problem?: string }> {
  const decoded = images.decoded(page.asset);
  if (!decoded) return { problem: "missing" };
  if (decoded.width * decoded.height > ALPHA_VIEW_MAX_PIXELS)
    return { problem: "too_large" };
  try {
    return { pixels: await decoded.rgba8() };
  } catch {
    return { problem: "unreadable" };
  }
}

function TextureThumb({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url ? <img src={url} alt="" draggable={false} /> : null;
}

/** Keyboard navigation between texture tiles in the scrollable grid. */
function handleGridKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
  const grid = event.currentTarget.closest(".atlasViewerGrid");
  const buttons = Array.from(
    grid?.querySelectorAll<HTMLButtonElement>("[data-texture-tile]") ?? [],
  );
  const current = event.currentTarget;
  const at = buttons.indexOf(current);
  if (at < 0) return;
  let next: HTMLButtonElement | undefined;
  switch (event.key) {
    case "ArrowRight":
      next = buttons[(at + 1) % buttons.length];
      break;
    case "ArrowLeft":
      next = buttons[(at - 1 + buttons.length) % buttons.length];
      break;
    case "Home":
      next = buttons[0];
      break;
    case "End":
      next = buttons[buttons.length - 1];
      break;
    case "ArrowDown":
    case "ArrowUp": {
      const down = event.key === "ArrowDown";
      const rect = current.getBoundingClientRect();
      const candidates = buttons.filter((button) => {
        if (button === current) return false;
        const other = button.getBoundingClientRect();
        return down ? other.top > rect.top + 4 : other.top < rect.top - 4;
      });
      if (candidates.length) {
        const rowTop = candidates.reduce((best, button) => {
          const top = button.getBoundingClientRect().top;
          return down ? Math.min(best, top) : Math.max(best, top);
        }, down ? Infinity : -Infinity);
        const row = candidates.filter(
          (button) => Math.abs(button.getBoundingClientRect().top - rowTop) <= 2,
        );
        next = row.reduce((best, button) =>
          Math.abs(button.getBoundingClientRect().left - rect.left) <
          Math.abs(best.getBoundingClientRect().left - rect.left)
            ? button
            : best,
        );
      }
      break;
    }
  }
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

export function AtlasViewer({
  images,
  textures,
  document: projectDocument,
  filename,
  close,
  edit,
  declare,
  onSelect,
  selectedBone,
  skin,
  selectBone,
  onHighlight,
  records = [],
}: {
  images: ImageAssets;
  textures: Readonly<Record<string, string>>;
  document: AtlasViewerDocument;
  filename: string;
  close: () => void;
  /** Omitted by read-only mounts, which then hide every authoring control. */
  edit?: AtlasViewerEdit;
  /** Omitted when the mount cannot stage a project record file. */
  declare?: AtlasViewerDeclare;
  /** Selection relay; the stage-links work listens instead of duplicating it. */
  onSelect?: (region: AtlasPageRegion | null, asset: string) => void;
  /** Bone the stage or hierarchy has selected, so the page can follow it. */
  selectedBone?: string;
  /** Skin the editor draws; regions from other skins are marked unused. */
  skin?: string;
  /** Select one bone in the editor when a region is picked here. */
  selectBone?: (bone: string) => void;
  /** Matching attachments and their bone, for the stage highlight. */
  onHighlight?: (highlight: AtlasHighlight | null) => void;
  /**
   * Saved record sidecars the project was opened with, summarised read-only.
   * Selecting a row reveals its page and rectangle; nothing is imported.
   */
  records?: readonly SavedAtlasRecord[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const language = useLanguage();
  const text = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(COPY).map(([key, value]) => [key, value[language]]),
      ) as Record<keyof typeof COPY, string>,
    [language],
  );
  const generation = useImageGeneration(images);
  const pages = useMemo(
    () =>
      buildAtlasPages({
        textures,
        bound: images.ids(),
        decoded: (asset) => {
          const view = images.view(asset);
          return typeof view === "string"
            ? view
            : { width: view.width, height: view.height };
        },
        skins: documentOf(projectDocument).skins,
        slots: documentOf(projectDocument).slots,
      }),
    // `generation` is the registry's publish counter, so a rebind rebuilds.
    [images, textures, projectDocument, generation],
  );
  const textureTiles = useMemo(() => {
    const pathCounts = new Map<string, number>();
    for (const page of pages) {
      if (!page.path) continue;
      pathCounts.set(page.path, (pathCounts.get(page.path) ?? 0) + 1);
    }
    return pages.map((page) => ({
      page,
      bones: [
        ...new Set(
          page.regions
            .map((region) => region.bone)
            .filter((bone): bone is string => !!bone),
        ),
      ],
      slots: [...new Set(page.regions.map((region) => region.slotName || region.slot))],
      sharedFile: !!page.path && (pathCounts.get(page.path) ?? 0) > 1,
      loaded: !!page.size && !!images.blob(page.asset),
    }));
  }, [pages, images]);
  const [asset, setAsset] = useState(() => pages[0]?.asset ?? "");
  const current = pages.find((page) => page.asset === asset) ?? pages[0];
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [allTextures, setAllTextures] = useState(false);
  /** Region to select after a grid tile navigates to another page. */
  const pendingTexture = useRef<{ asset: string; key: string } | null>(null);
  const [alpha, setAlpha] = useState(false);
  const [outlines, setOutlines] = useState(true);
  const [labels, setLabels] = useState(true);
  const [probe, setProbe] = useState<{ x: number; y: number; alpha: number } | null>(
    null,
  );
  const [pixels, setPixels] = useState<DecodedRgba | null>(null);
  const [pixelProblem, setPixelProblem] = useState<string | null>(null);
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  /** Collapsed to a corner chip, so the stage and hierarchy underneath stay clickable. */
  const [compact, setCompact] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(
    null,
  );
  const [editing, setEditing] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<DraftRegion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Alpha suggestions of an unmarked page. The preview is the decoded page
   * plus an explicit correction list, so merging, splitting, rejecting and
   * re-bounding a proposal stays declarative and never writes a document.
   */
  const [suggesting, setSuggesting] = useState(false);
  const [corrections, setCorrections] = useState<SuggestionCorrection[]>([]);
  const [activeHint, setActiveHint] = useState<SuggestionRect | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [suggestionSlot, setSuggestionSlot] = useState("");
  /** The record a batch of accepted regions was staged in, if any. */
  const [declaration, setDeclaration] = useState<{
    path: string;
    text: string;
    added: number;
  } | null>(null);
  /** `"applied"` is a code so the status follows the interface language. */
  const [message, setMessage] = useState<"applied" | null>(null);
  const [newSlot, setNewSlot] = useState("");
  const [newSize, setNewSize] = useState({ x: 1, y: 1 });
  /** One gesture at a time: drawing a rectangle or dragging the selection. */
  const regionDrag = useRef<{
    id: number;
    mode: "draw" | "adjust";
    handle: RegionHandle;
    start: { x: number; y: number };
    rect: Rect;
  } | null>(null);

  useLayoutEffect(() => {
    // Non-modal on purpose: the stage and the hierarchy stay usable, so a
    // region here and a joint there select each other while the page is open.
    dialog.current?.show();
  }, []);

  const regions = current?.regions ?? [];
  const skins = documentOf(projectDocument).skins.map((skin) => ({
    id: skin.id,
    name: skin.name,
  }));
  const slots = documentOf(projectDocument).slots;
  /** Attachments the document locks; every authoring control respects them. */
  const lockedAttachments = useMemo(() => {
    const declared = (projectDocument as { locked_attachments?: unknown })
      .locked_attachments;
    return Array.isArray(declared)
      ? declared.filter((id): id is string => typeof id === "string")
      : [];
  }, [projectDocument]);
  /**
   * The document's texture side: the declared file of every asset and the
   * whole textures it locks. A lock resolved here also covers an asset id
   * that declares the same file, so the button and the refusal name the lock
   * the document actually holds.
   */
  const lockDocument: TextureLockDocument = useMemo(
    () => ({ textures, locked_assets: projectDocument?.locked_assets }),
    [textures, projectDocument],
  );
  /** The lock that covers the page on screen, or `null` when it is free. */
  const pageLock = useMemo(
    () => (current ? lockedAssetFor(lockDocument, current.asset) : null),
    [lockDocument, current],
  );
  /**
   * A locked texture keeps its bytes in the browser too: the guard answers
   * before a replacement is decoded or a binding is dropped, so a refusal
   * leaves the image, the publish generation and the document untouched.
   */
  /**
   * The last byte change the lock refused on the page in view, and the lock
   * that refused it.
   *
   * The registry answers before a file is decoded, written or stamped, so this
   * notice is the whole trace of the attempt: a refusal the user cannot see
   * reads like a click that did nothing. It stays until the page changes, a
   * byte change publishes or a command applies.
   */
  const [refusal, setRefusal] = useState<{
    asset: string;
    locked: string;
    action: "replace" | "remove";
  } | null>(null);
  useEffect(() => {
    images.setByteGuard((id, action) => {
      const reason = textureByteRefusal(lockDocument, id, action);
      if (reason) {
        const locked = lockedAssetFor(lockDocument, id);
        if (locked) setRefusal({ asset: id, locked, action });
      }
      return reason;
    });
    return () => images.setByteGuard(null);
  }, [images, lockDocument]);
  // A refusal speaks about the page it refused, so leaving that page, unlocking
  // it, or any successful publish takes the notice away.
  useEffect(() => setRefusal(null), [current?.asset, generation, pageLock]);
  /** Every asset the document declares or an attachment samples. */
  const assets = useMemo(() => {
    const ids = new Set(Object.keys(textures));
    const documentSkins = projectDocument?.skins ?? [];
    for (const skin of documentSkins)
      for (const slotSkin of skin.slots)
        for (const attachment of slotSkin.attachments)
          if (
            attachment.kind.kind === "image" ||
            attachment.kind.kind === "mesh" ||
            attachment.kind.kind === "linked_mesh"
          )
            ids.add(attachment.kind.asset);
    return [...ids].sort();
    // `textures` and the document are the only inputs; the registry generation
    // rebuilds pages, not this list.
  }, [textures, projectDocument]);
  const shown = useMemo(() => filterRegions(regions, query), [regions, query]);
  const selectedRegion =
    regions.find((region) => atlasRegionKey(region) === selected) ?? null;
  /** The bone this viewer itself selected, so its own echo is not treated as an
   * external pick from the stage or hierarchy. */
  const sentBone = useRef<string | null>(null),
    appliedBone = useRef<string | undefined>(undefined);
  /** Regions the next measurable stage must reveal, kept while compacted. */
  const pendingReveal = useRef<{ asset: string; bone: string } | null>(null);
  /** Matching rows for the focused region, strongest reason first. */
  const linked = useMemo(
    () => (selectedRegion ? linkReasons(regions, selectedRegion) : new Map()),
    [regions, selectedRegion],
  );
  const linkedRows = useMemo(
    () =>
      selectedRegion
        ? [
            selectedRegion,
            ...regions.filter((region) =>
              linked.has(atlasRegionKey(region)),
            ),
          ]
        : [],
    [regions, selectedRegion, linked],
  );
  /**
   * A bone chosen on the stage or in the hierarchy highlights every region
   * bound to it, in every skin and on whichever page holds them. The same bone
   * is the subset a viewer pick sends back, so it is not followed twice.
   */
  const followedBone =
    selectedBone && selectedRegion?.bone !== selectedBone
      ? selectedBone
      : null;
  const followedRows = useMemo(
    () => regionsForBone(regions, followedBone),
    [regions, followedBone],
  );
  const followed = useMemo(
    () => new Set(followedRows.map(atlasRegionKey)),
    [followedRows],
  );
  const unused = useMemo(() => unusedRegions(regions, skin), [regions, skin]);
  const skinName = useMemo(
    () =>
      documentOf(projectDocument).skins.find((entry) => entry.id === skin)
        ?.name ?? skin ?? "",
    [projectDocument, skin],
  );
  // Rectangles shared by several attachments: their rows need the slot and
  // skin in the subtitle, because the name alone is ambiguous.
  const shared = useMemo(() => {
    const counts = new Map<string, number>();
    for (const region of regions) {
      const key = region.source
        ? `${region.source.x},${region.source.y},${region.source.width},${region.source.height}`
        : "unknown";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [regions]);
  const isShared = (region: AtlasPageRegion) =>
    (shared.get(
      region.source
        ? `${region.source.x},${region.source.y},${region.source.width},${region.source.height}`
        : "unknown",
    ) ?? 0) > 1;
  /**
   * A row's caption on the page. Aliases of one packed cell may share a name,
   * so a shared rectangle names its slot too: the painted label then matches
   * the row the list and the details show instead of the alias the document
   * lists first.
   */
  const rowCaption = (region: AtlasPageRegion) => {
    const name = region.name || region.attachment;
    return isShared(region) ? `${name} · ${region.slotName}` : name;
  };

  const fitted = useRef<{
    asset: string;
    width: number;
    height: number;
  } | null>(null);
  /** Set by a person's pan or zoom, so a resize keeps their view. */
  const handView = useRef(false);

  /** Fit the page inside the stage, centred, with a small margin. */
  const fit = useCallback(
    (page: AtlasPage | undefined = current, width = viewport.width, height = viewport.height) => {
      if (!page?.size || !width || !height) return;
      const zoom = Math.min(
        FIT_MAX_ZOOM,
        Math.max(
          MIN_ZOOM,
          Math.min(
            (width - 24) / page.size.width,
            (height - 24) / page.size.height,
          ),
        ),
      );
      setView({
        zoom,
        x: (width - page.size.width * zoom) / 2,
        y: (height - page.size.height * zoom) / 2,
      });
      fitted.current = { asset: page.asset, width, height };
      handView.current = false;
    },
    [current, viewport],
  );

  /**
   * Show one group of regions. A pick on the stage or in the hierarchy asks for
   * that bone's art: when its union already sits inside the current view the
   * user's pan and zoom stay exactly as they were, and only a group that left
   * the frame is fitted. Without this the viewer kept the 1552 % zoom of a
   * region picked earlier and the followed page looked blank.
   */
  const reveal = useCallback(
    (bounds: { x: number; y: number; width: number; height: number } | null) => {
      const { width, height } = viewport;
      if (!bounds || !width || !height) return;
      setView((previous) => {
        const pad = 8;
        const left = previous.x + bounds.x * previous.zoom;
        const top = previous.y + bounds.y * previous.zoom;
        const right = left + bounds.width * previous.zoom;
        const bottom = top + bounds.height * previous.zoom;
        if (
          left >= pad &&
          top >= pad &&
          right <= width - pad &&
          bottom <= height - pad
        )
          return previous;
        const zoom = Math.min(
          FIT_MAX_ZOOM,
          Math.max(
            MIN_ZOOM,
            Math.min(
              (width - 48) / Math.max(1, bounds.width),
              (height - 48) / Math.max(1, bounds.height),
            ),
          ),
        );
        return {
          zoom,
          x: width / 2 - (bounds.x + bounds.width / 2) * zoom,
          y: height / 2 - (bounds.y + bounds.height / 2) * zoom,
        };
      });
    },
    [viewport],
  );

  // Measure the stage so the canvas matches the space the layout gives it.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () =>
      setViewport({
        width: element.clientWidth,
        height: element.clientHeight,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [allTextures]);

  // A new page starts fitted, and a stale selection is dropped with it. The
  // alpha texels are reset by their own effect, so a later viewport measure
  // cannot drop a decode that already finished.
  //
  // The fit follows the stage instead of only the page: a stacked narrow viewer
  // or a resized window gives the stage another rectangle, and keeping the old
  // magnification would leave a fitted sheet as a blank strip. A person's own
  // pan or zoom wins and survives a resize, and collapsing to the corner chip
  // measures a zero stage, which is skipped until the restore measures again.
  useEffect(() => {
    if (!current?.asset || !viewport.width || !viewport.height) return;
    const previous = fitted.current;
    if (previous?.asset === current.asset) {
      if (handView.current) return;
      if (
        previous.width === viewport.width &&
        previous.height === viewport.height
      )
        return;
      fit(current, viewport.width, viewport.height);
      return;
    }
    setSelected(null);
    setProbe(null);
    setDraft(null);
    setDrawing(false);
    setSuggesting(false);
    setCorrections([]);
    setActiveHint(null);
    setActiveId(null);
    setCheckedIds([]);
    setDeclaration(null);
    const pending = pendingTexture.current;
    pendingTexture.current = null;
    fit(current, viewport.width, viewport.height);
    if (pending?.asset === current.asset) {
      const region = current.regions.find(
        (candidate) => atlasRegionKey(candidate) === pending.key,
      );
      if (region) choose(region);
    }
  }, [current, viewport.width, viewport.height, fit]);

  // A followed bone's art may be off screen, because the view kept the zoom of
  // the region picked before it. Reveal the followed rows once the stage has a
  // measurable size: a compact chip measures zero, so the reveal waits for the
  // restore instead of being dropped.
  useEffect(() => {
    const pending = pendingReveal.current;
    if (!pending || pending.asset !== current?.asset) return;
    if (!viewport.width || !viewport.height) return;
    pendingReveal.current = null;
    reveal(
      regionBounds(regions.filter((region) => region.bone === pending.bone)),
    );
  }, [current?.asset, regions, reveal, viewport]);

  // Alpha texels are decoded once per page; the alpha view and the cursor
  // readout share them. The bound is checked before the decode allocates.
  useEffect(() => {
    if (!current?.size) return;
    let live = true;
    setPixels(null);
    setPixelProblem(null);
    void readAlphaPixels(images, current).then((result) => {
      if (!live) return;
      setPixels(result.pixels ?? null);
      setPixelProblem(result.problem ?? null);
    });
    return () => {
      live = false;
    };
  }, [images, current?.asset, current?.size?.width, current?.size?.height]);

  /**
   * Segment the page with the shared alpha segmentation module. The proposal
   * set is a pure function of the decoded texels and the explicit corrections,
   * so the preview cannot drift from the apply: the same inputs always give the
   * same proposal ids in the same order, and a refusal keeps its stable code.
   */
  const suggestion = useMemo(() => {
    if (!suggesting || !pixels) return null;
    try {
      return {
        result: suggestRegions(pixels, corrections),
        problem: null as string | null,
      };
    } catch (failure) {
      return {
        result: null,
        problem: failure instanceof Error ? failure.message : String(failure),
      };
    }
  }, [suggesting, pixels, corrections]);
  const proposed = useMemo(
    () => suggestion?.result?.regions ?? [],
    [suggestion],
  );
  const activeProposal = useMemo(() => {
    if (!proposed.length) return null;
    if (activeHint) {
      const match = proposed.find((region) => sameRect(region.rect, activeHint));
      if (match) return match;
    }
    return proposed.find((region) => region.id === activeId) ?? null;
  }, [proposed, activeHint, activeId]);
  const checkedProposals = proposed.filter((region) =>
    checkedIds.includes(region.id),
  );

  // A joint picked outside the viewer may own regions on another page. Follow
  // it there and drop the row this viewer had focused, so the highlight is the
  // editor's selection and not a stale cell. A bone this viewer itself sent is
  // recorded first and does not clear its own row.
  useEffect(() => {
    if (!selectedBone || selectedBone === appliedBone.current) return;
    appliedBone.current = selectedBone;
    if (selectedBone === sentBone.current) {
      sentBone.current = null;
      return;
    }
    setSelected(null);
    const page = pages.find((candidate) =>
      candidate.regions.some((region) => region.bone === selectedBone),
    );
    if (page) {
      if (page.asset !== current?.asset) setAsset(page.asset);
      pendingReveal.current = { asset: page.asset, bone: selectedBone };
    }
  }, [selectedBone, pages, current?.asset]);

  // A pick on the page can select an alias row far down the list; keep the row
  // the details and the caption name inside the list's own scroll box.
  useEffect(() => {
    const element = list.current;
    if (!element || !selected) return;
    const row = element.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row) return;
    const outer = element.getBoundingClientRect();
    const inner = row.getBoundingClientRect();
    if (inner.top < outer.top) element.scrollTop += inner.top - outer.top;
    else if (inner.bottom > outer.bottom)
      element.scrollTop += inner.bottom - outer.bottom;
  }, [selected, shown]);

  // Publish the matching attachments to the stage. The bone alone is enough
  // for the skeleton highlight; the attachment ids outline the exact artwork
  // a region samples, including shared rectangles and other skins.
  useEffect(() => {
    if (!onHighlight) return;
    if (selectedRegion) {
      onHighlight({
        bone: selectedRegion.bone,
        attachments: [
          ...new Set(linkedRows.map((region) => region.attachment)),
        ],
      });
      return;
    }
    if (followedBone) {
      onHighlight({
        bone: followedBone,
        attachments: [
          ...new Set(followedRows.map((region) => region.attachment)),
        ],
      });
      return;
    }
    onHighlight(null);
  }, [onHighlight, selectedRegion, linkedRows, followedBone, followedRows]);

  // Closing the viewer or switching projects leaves no atlas highlight on the
  // stage; the editor's own selection stays where the user left it.
  useEffect(() => () => onHighlight?.(null), [onHighlight]);

  const zoomAt = useCallback(
    (next: number, anchorX: number, anchorY: number) => {
      handView.current = true;
      setView((previous) => {
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
        const scale = zoom / previous.zoom;
        return {
          zoom,
          x: anchorX - (anchorX - previous.x) * scale,
          y: anchorY - (anchorY - previous.y) * scale,
        };
      });
    },
    [],
  );

  const zoomTo = useCallback(
    (region: AtlasPageRegion) => {
      const source = region.source;
      if (!source || !viewport.width || !viewport.height) return;
      handView.current = true;
      const zoom = Math.min(
        MAX_ZOOM,
        Math.max(
          MIN_ZOOM,
          Math.min(
            (viewport.width - 48) / Math.max(1, source.width),
            (viewport.height - 48) / Math.max(1, source.height),
          ),
        ),
      );
      setView({
        zoom,
        x: viewport.width / 2 - (source.x + source.width / 2) * zoom,
        y: viewport.height / 2 - (source.y + source.height / 2) * zoom,
      });
    },
    [viewport],
  );

  function choose(region: AtlasPageRegion) {
    setSelected(atlasRegionKey(region));
    zoomTo(region);
    onSelect?.(region, region.kind === "image" ? "" : "");
    // Selecting a region selects its slot's bone in the hierarchy and on the
    // stage, so both directions read the same identity. A region whose slot
    // does not resolve leaves the editor selection alone.
    if (region.bone && selectBone) {
      sentBone.current = region.bone;
      selectBone(region.bone);
    }
  }
  /**
   * A click walks the aliases of one packed cell: the smallest match first,
   * then the next row under the same pixel, so a rectangle shared by two
   * attachments can reach both from the page and not only from the list.
   */
  function chooseAtPixel(x: number, y: number) {
    const hits = regionsAtPixel(regions, x, y);
    if (!hits.length) {
      setSelected(null);
      return;
    }
    const at = hits.findIndex((region) => atlasRegionKey(region) === selected);
    choose(hits[(at + 1) % hits.length]);
  }

  /** Open one texture's page and its first relevant region from the grid. */
  function openTexture(page: AtlasPage) {
    const target =
      (selectedBone &&
        page.regions.find((region) => region.bone === selectedBone)) ||
      page.regions[0] ||
      null;
    if (page.asset !== current?.asset) {
      pendingTexture.current = target
        ? { asset: page.asset, key: atlasRegionKey(target) }
        : null;
      setAsset(page.asset);
    } else if (target) {
      choose(target);
    } else {
      fit(page);
    }
    setAllTextures(false);
  }

  const writable = Boolean(edit);
  /** A page with no authored region: the only page alpha suggestions serve. */
  const unmarked = regions.length === 0;

  /** Page-space point of a pointer position, without clamping to the page. */
  function pagePoint(x: number, y: number) {
    return { x: (x - view.x) / view.zoom, y: (y - view.y) / view.zoom };
  }

  /** Rig-unit density of the first explicit region on the page, if any. */
  function densitySample(): { region: Rect; size: Vec2 } | null {
    for (const region of regions) {
      if (region.kind !== "image" || !region.source || !region.rigSize) continue;
      return {
        region: { ...region.source },
        size: { x: region.rigSize.width, y: region.rigSize.height },
      };
    }
    return null;
  }

  /** Attachment ids are document-wide, so a drawn id never collides. */
  function uniqueAttachmentId(slot: string) {
    const skins = documentOf(projectDocument).skins as readonly AtlasSkin[];
    const taken = new Set(
      skins.flatMap((skin) =>
        skin.slots.flatMap((slotSkin) =>
          slotSkin.attachments.map((attachment) => attachment.id),
        ),
      ),
    );
    const base = `${slot}.${current?.asset ?? "region"}`;
    if (!taken.has(base)) return base;
    let suffix = 2;
    while (taken.has(`${base}.${suffix}`)) suffix += 1;
    return `${base}.${suffix}`;
  }

  /** Attachments one slot already holds, so an import updates instead of adds. */
  function slotAttachments(slot: string): ExistingAttachment[] {
    const found: ExistingAttachment[] = [];
    for (const skin of documentOf(projectDocument).skins)
      for (const slotSkin of skin.slots)
        if (slotSkin.slot === slot)
          for (const attachment of slotSkin.attachments)
            found.push({
              id: attachment.id,
              name: attachment.name,
              kind: attachment.kind.kind,
              asset:
                attachment.kind.kind === "image" ||
                attachment.kind.kind === "mesh" ||
                attachment.kind.kind === "linked_mesh"
                  ? attachment.kind.asset
                  : "",
            });
    return found;
  }

  /**
   * Reveal one saved declaration without writing anything: a record is a
   * sidecar, so the page and the selected region change and the document,
   * its revision and the record bytes stay exactly as they were opened.
   * An unplaced declaration has no rectangle, so only its page is shown.
   */
  function revealSaved(
    record: SavedAtlasRecord,
    declaration: SavedDeclaration,
  ) {
    if (!record.page) return;
    const target = pages.find((page) => page.asset === record.page);
    if (!target) return;
    setAsset(record.page);
    const bounds = declaration.bounds;
    const match =
      bounds &&
      target.regions.find(
        (region) =>
          region.explicit &&
          region.source &&
          region.source.x === bounds.x &&
          region.source.y === bounds.y &&
          region.source.width === bounds.width &&
          region.source.height === bounds.height,
      );
    if (match) choose(match);
    else {
      setSelected(null);
      onSelect?.(null, "");
    }
  }

  /** The document's slots, in authored order, for the slot pickers. */
  function documentSlots() {
    return documentOf(projectDocument).slots;
  }

  /** Apply one command through the editor; a refusal is shown, never hidden. */
  function run(command: Command) {
    if (!edit) return false;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = edit.apply(command);
      if (!result.ok) {
        setError(result.message);
        return false;
      }
      setMessage("applied");
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  /**
   * Lock or unlock the whole page texture in one revision, through the
   * document's own asset lock list. A lock reached through an asset id that
   * declares the same file is removed here too, and every other lock is
   * kept, so the control never replaces the list with one entry.
   */
  function lockPage() {
    if (!current) return;
    const next = toggleTextureLock(lockDocument, current.asset);
    run(next.command);
  }

  /** Recognize the drawn or dragged rectangle as one atomic edit. */
  function applyDraft() {
    if (!draft || !current?.size) return;
    if (draft.source === "draw") {
      const slot = newSlot || documentSlots()[0]?.id;
      if (!slot) {
        setError(text.noSlot);
        return;
      }
      const attachment = uniqueAttachmentId(slot);
      const applied = run(
        drawCommand({
          slot,
          asset: current.asset,
          attachment,
          rect: draft.rect,
          size: newSize,
        }),
      );
      if (applied) setDraft(null);
      return;
    }
    if (!selectedRegion) return;
    const old = selectedRegion.source;
    const size =
      selectedRegion.kind === "image" && old && selectedRegion.rigSize
        ? densitySize(draft.rect, {
            region: { ...old },
            size: {
              x: selectedRegion.rigSize.width,
              y: selectedRegion.rigSize.height,
            },
          })
        : null;
    const applied = run(
      adjustCommand({
        slot: selectedRegion.slot,
        attachment: selectedRegion.attachment,
        rect: draft.rect,
        size,
      }),
    );
    if (applied) setDraft(null);
  }

  /** Start the preview from the already-decoded texels; nothing is written. */
  function startSuggestions() {
    setCorrections([]);
    setActiveHint(null);
    setActiveId(null);
    setCheckedIds([]);
    setDeclaration(null);
    setSuggesting(true);
  }

  function stopSuggestions() {
    setSuggesting(false);
    setCorrections([]);
    setActiveHint(null);
    setActiveId(null);
    setCheckedIds([]);
    setDeclaration(null);
  }

  function focusSuggestion(region: SuggestionRegion) {
    setActiveHint(region.rect);
    setActiveId(region.id);
  }

  /** Append one declarative correction and point at what it produced. */
  function correctSuggestion(
    correction: SuggestionCorrection,
    hint: SuggestionRect | null,
  ) {
    setCorrections((previous) => [...previous, correction]);
    setActiveHint(hint);
    setActiveId(null);
    setCheckedIds([]);
    setDeclaration(null);
  }

  function mergeSuggestions() {
    const chosen = proposed.filter((region) => checkedIds.includes(region.id));
    if (chosen.length < 2) return;
    correctSuggestion(
      { kind: "merge", ids: chosen.map((region) => region.id) },
      unionRect(chosen),
    );
  }

  /**
   * Apply every kept proposal as one atomic batch: one revision and one undo
   * step. Only new image attachments are created, so an existing, locked or
   * whole-page attachment of the page is never rewritten or unlocked.
   */
  function applySuggestions() {
    if (!edit || !current?.size || !proposed.length) return;
    const slot = suggestionSlot || documentSlots()[0]?.id;
    if (!slot) {
      setError(text.noSlot);
      return;
    }
    const taken = new Set(
      (documentOf(projectDocument).skins as readonly AtlasSkin[]).flatMap(
        (skin) =>
          skin.slots.flatMap((slotSkin) =>
            slotSkin.attachments.map((attachment) => attachment.id),
          ),
      ),
    );
    const ids = suggestionAttachmentIds(slot, current.asset, proposed.length, taken);
    const commands = proposed.map((region, index) =>
      drawCommand({
        slot,
        asset: current.asset,
        attachment: ids[index],
        rect: region.rect,
        // An unmarked page declares no density, so the explicit rig size is
        // its pixel rectangle. No pose, pivot or slot is inferred.
        size: { x: region.rect.width, y: region.rect.height },
      }),
    );
    if (run({ type: "batch", commands })) stopSuggestions();
  }

  /**
   * Keep every accepted proposal as an unplaced declaration.
   *
   * No slot is needed and none is invented: the rows go into the atlas record
   * the project already carries (or a fresh one) as regions the document does
   * not sample, so nothing is attached and no dummy placement is written. The
   * staging callback owns the merge, and the normal save and ZIP carry it.
   */
  function declareSuggestions() {
    if (!declare || !current?.size || !proposed.length) return;
    const ids = suggestionDeclarationIds(current.asset, proposed.length);
    const rows: DeclarationRow[] = proposed.map((region, index) => ({
      asset: ids[index],
      path: textures[current.asset] ?? null,
      rect: region.rect,
    }));
    const result = declare(rows, {
      width: current.size.width,
      height: current.size.height,
    });
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setDeclaration({
      path: result.path,
      text: result.text,
      added: result.added,
    });
  }

  /** The staged record as a file, for a project with no writable folder. */
  function downloadDeclaration() {
    if (!declaration) return;
    const blob = new Blob([declaration.text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = declaration.path.split("/").pop() ?? declaration.path;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  // Paint: checkerboard, page bitmap, outlines, labels and the selection.
  useEffect(() => {
    const element = canvas.current;
    if (!element || !current) return;
    const width = viewport.width;
    const height = viewport.height;
    if (!width || !height) return;
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    element.width = Math.round(width * ratio);
    element.height = Math.round(height * ratio);
    const context = element.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, element.width, element.height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    element.dataset.view = `${view.zoom},${view.x},${view.y}`;
    element.dataset.regions = String(regions.length);
    element.dataset.alpha = alpha ? "on" : "off";
    element.dataset.pixels = pixels ? "yes" : "no";
    element.dataset.selected = selected ?? "";
    element.dataset.links = String(linked.size);
    element.dataset.followed = String(followed.size);
    element.dataset.unused = String(unused.length);
    const followedBounds = regionBounds(followedRows);
    element.dataset.followedInView =
      followedBounds &&
      view.x + followedBounds.x * view.zoom >= 0 &&
      view.y + followedBounds.y * view.zoom >= 0 &&
      view.x + (followedBounds.x + followedBounds.width) * view.zoom <= width &&
      view.y + (followedBounds.y + followedBounds.height) * view.zoom <= height
        ? "yes"
        : "no";
    element.dataset.caption = selectedRegion ? rowCaption(selectedRegion) : "";
    element.dataset.textureLock = pageLock ?? "";

    const size = current.size;
    if (size) {
      const pageRect = {
        x: view.x,
        y: view.y,
        width: size.width * view.zoom,
        height: size.height * view.zoom,
      };
      // Transparency checkerboard, drawn in screen space so the cells keep
      // their size at every zoom level.
      context.save();
      context.beginPath();
      context.rect(pageRect.x, pageRect.y, pageRect.width, pageRect.height);
      context.clip();
      const cell = 8;
      context.fillStyle = "#1a1d24";
      context.fillRect(pageRect.x, pageRect.y, pageRect.width, pageRect.height);
      context.fillStyle = "#242832";
      const startX = Math.floor(pageRect.x / cell) * cell;
      const startY = Math.floor(pageRect.y / cell) * cell;
      for (let y = startY; y < pageRect.y + pageRect.height; y += cell)
        for (let x = startX; x < pageRect.x + pageRect.width; x += cell)
          if (((x / cell) | 0) % 2 === ((y / cell) | 0) % 2)
            context.fillRect(x, y, cell, cell);
      context.restore();

      // The bitmap is drawn in page space, so pan and zoom are the only
      // transform and a pixel never moves relative to a region outline.
      const pageView = images.view(current.asset);
      const source = typeof pageView === "string" ? null : pageView.bitmap;
      const alphaSource = alpha && pixels ? alphaCanvas(pixels) : null;
      const paint = (alphaSource ?? source) as CanvasImageSource | null;
      if (paint) {
        context.save();
        context.setTransform(
          ratio * view.zoom,
          0,
          0,
          ratio * view.zoom,
          ratio * view.x,
          ratio * view.y,
        );
        context.imageSmoothingEnabled = view.zoom < 1;
        context.drawImage(paint, 0, 0, size.width, size.height);
        context.restore();
      }
    }

    // Outlines stay one and a half screen pixels wide at every zoom. The
    // selected region is stroked last, so it is never hidden under an alias
    // that shares its packed rectangle.
    if (outlines && size) {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.lineWidth = 1.5;
      const order = selectedRegion
        ? [
            ...regions.filter(
              (region) => atlasRegionKey(region) !== atlasRegionKey(selectedRegion),
            ),
            selectedRegion,
          ]
        : regions;
      for (const region of order) {
        if (!region.source) continue;
        const x = view.x + region.source.x * view.zoom;
        const y = view.y + region.source.y * view.zoom;
        const w = region.source.width * view.zoom;
        const h = region.source.height * view.zoom;
        const key = atlasRegionKey(region);
        const active = key === selected;
        const isFollowed = followed.has(key);
        const isLinked = linked.has(key);
        const isUnused = regionIsUnused(region, skin);
        context.lineWidth = active || isFollowed ? 2 : 1.5;
        context.strokeStyle = active
          ? SELECTED
          : isFollowed
            ? LINKED
            : isLinked
              ? "#a9f0db"
              : isUnused
                ? UNUSED
                : OUTLINE;
        // Only the focused row and a followed bone fill: several aliases on one
        // packed cell must not stack their translucent fills into another colour.
        const fill = active
          ? "#ffd16622"
          : isFollowed
            ? "#8fd8ff1f"
            : null;
        if (fill) {
          context.fillStyle = fill;
          context.fillRect(x, y, w, h);
        }
        context.strokeRect(x + 0.75, y + 0.75, Math.max(1, w - 1.5), Math.max(1, h - 1.5));
      }
    }

    // Captions follow the same priority: the selected region's name is boxed
    // first, so a rectangle shared by two attachments is named for the row
    // the list and details show instead of the first alias in document order.
    if (labels && size) {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.font = "11px system-ui, sans-serif";
      context.textBaseline = "top";
      const drawn: { x: number; y: number; width: number; height: number }[] = [];
      const painted: string[] = [];
      const order = selectedRegion
        ? [
            selectedRegion,
            ...regions.filter(
              (region) => atlasRegionKey(region) !== atlasRegionKey(selectedRegion),
            ),
          ]
        : regions;
      for (const region of order) {
        if (!region.source) continue;
        const key = atlasRegionKey(region);
        const active = key === selected;
        const isFollowed = followed.has(key);
        const isLinked = linked.has(key);
        const x = view.x + region.source.x * view.zoom;
        const y = view.y + region.source.y * view.zoom;
        const w = region.source.width * view.zoom;
        const h = region.source.height * view.zoom;
        if (w < (active ? 16 : 26) || h < 11) continue;
        const label = fitCaption(context, rowCaption(region), w - 6);
        if (!label) continue;
        const textWidth = context.measureText(label).width + 6;
        const box = { x, y, width: textWidth, height: 14 };
        if (
          box.x > width ||
          box.y > height ||
          box.x + box.width < 0 ||
          box.y + box.height < 0
        )
          continue;
        if (
          drawn.some(
            (other) =>
              box.x < other.x + other.width &&
              box.x + box.width > other.x &&
              box.y < other.y + other.height &&
              box.y + box.height > other.y,
          )
        )
          continue;
        drawn.push(box);
        painted.push(label);
        context.fillStyle = "#101218cc";
        context.fillRect(box.x, box.y, box.width, box.height);
        context.fillStyle = active
          ? SELECTED
          : isFollowed
            ? LINKED
            : isLinked
              ? "#c9f5ea"
              : "#d9dce4";
        context.fillText(label, box.x + 3, box.y + 2);
      }
      element.dataset.captions = painted.join("|");
    } else {
      element.dataset.captions = "";
    }

    // The drawing draft and the selection's handles are painted last, above
    // every outline and caption, so a drag is never hidden by the sheet.
    const handles =
      editing && selectedRegion?.explicit && selectedRegion.source
        ? { rect: selectedRegion.source as Rect, solid: true }
        : null;
    if (editing && size && (draft || handles)) {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const paint = (rect: Rect, solid: boolean) => {
        const x = view.x + rect.x * view.zoom;
        const y = view.y + rect.y * view.zoom;
        const w = Math.max(1, rect.width * view.zoom);
        const h = Math.max(1, rect.height * view.zoom);
        context.strokeStyle = DRAFT;
        context.lineWidth = 1.5;
        context.setLineDash(solid ? [] : [5, 3]);
        context.strokeRect(x, y, w, h);
        context.setLineDash([]);
        for (const handle of handlePoints(rect)) {
          const hx = view.x + handle.x * view.zoom;
          const hy = view.y + handle.y * view.zoom;
          context.fillStyle = DRAFT;
          context.fillRect(hx - 3, hy - 3, 6, 6);
        }
      };
      if (handles) paint(handles.rect, true);
      if (draft) paint(draft.rect, false);
      context.setLineDash([]);
      element.dataset.draft = draft
        ? `${draft.rect.x},${draft.rect.y},${draft.rect.width},${draft.rect.height}`
        : "";
    } else {
      element.dataset.draft = "";
    }

    // Suggested regions of an unmarked page stay a preview: dashed, colour
    // coded by confidence and never written. The focused proposal fills, and
    // every rectangle is labelled with its own confidence.
    if (size && suggestion?.result) {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.font = "11px system-ui, sans-serif";
      context.textBaseline = "top";
      for (const region of suggestion.result.regions) {
        const x = view.x + region.rect.x * view.zoom;
        const y = view.y + region.rect.y * view.zoom;
        const w = Math.max(1, region.rect.width * view.zoom);
        const h = Math.max(1, region.rect.height * view.zoom);
        const active = activeProposal?.id === region.id;
        context.strokeStyle = active
          ? SELECTED
          : region.confidence >= 0.75
            ? OUTLINE
            : region.confidence >= 0.45
              ? "#e5c76b"
              : "#e88b8b";
        context.lineWidth = active ? 2 : 1.25;
        context.setLineDash([5, 3]);
        context.strokeRect(
          x + 0.75,
          y + 0.75,
          Math.max(1, w - 1.5),
          Math.max(1, h - 1.5),
        );
        if (active) {
          context.fillStyle = "#ffd16622";
          context.fillRect(x, y, w, h);
        }
        const label = `${Math.round(region.confidence * 100)}%`;
        const textWidth = context.measureText(label).width + 6;
        if (w >= textWidth && h >= 14) {
          context.fillStyle = "#101218cc";
          context.fillRect(x, y, textWidth, 14);
          context.fillStyle = active ? SELECTED : "#d9dce4";
          context.fillText(label, x + 3, y + 2);
        }
      }
      context.setLineDash([]);
      element.dataset.suggestions = String(suggestion.result.regions.length);
      element.dataset.suggestionActive = activeProposal?.id ?? "";
      element.dataset.suggestionChecked = String(checkedProposals.length);
    } else {
      element.dataset.suggestions = "";
      element.dataset.suggestionActive = "";
      element.dataset.suggestionChecked = "0";
    }
  }, [
    activeProposal,
    alpha,
    checkedProposals.length,
    current,
    draft,
    editing,
    followed,
    followedRows,
    images,
    labels,
    linked,
    outlines,
    pageLock,
    pixels,
    regions,
    selected,
    selectedRegion,
    skin,
    suggestion,
    unused.length,
    view,
    viewport,
  ]);

  /**
   * A caption that fits its rectangle instead of being squeezed into it: a
   * canvas `maxWidth` condenses glyphs, which is unreadable when zoomed out.
   * The name is shortened with an ellipsis, or dropped when nothing fits.
   */
  function fitCaption(
    context: CanvasRenderingContext2D,
    label: string,
    maxWidth: number,
  ) {
    if (maxWidth < 8) return "";
    if (context.measureText(label).width <= maxWidth) return label;
    const ellipsis = "…";
    for (let end = label.length - 1; end > 0; end -= 1) {
      const candidate = label.slice(0, end) + ellipsis;
      if (context.measureText(candidate).width <= maxWidth) return candidate;
    }
    return "";
  }

  /** Localized label of one match reason, shown beside a linked row. */
  function linkLabel(reason: AtlasLinkReason) {
    switch (reason) {
      case "rectangle":
        return text.linkedRectangle;
      case "attachment":
        return text.linkedAttachment;
      case "slot":
        return text.linkedSlot;
      case "bone":
        return text.linkedBone;
    }
  }

  function pointerPosition(event: {
    currentTarget: HTMLCanvasElement;
    clientX: number;
    clientY: number;
  }) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function pagePixel(x: number, y: number) {
    if (!current?.size) return null;
    const px = Math.floor((x - view.x) / view.zoom);
    const py = Math.floor((y - view.y) / view.zoom);
    if (px < 0 || py < 0 || px >= current.size.width || py >= current.size.height)
      return null;
    return { x: px, y: py };
  }

  function sample(x: number, y: number) {
    const point = pagePixel(x, y);
    if (!point || !pixels) return;
    const alphaValue = pixels.data[(point.y * pixels.width + point.x) * 4 + 3];
    setProbe((previous) =>
      previous && previous.x === point.x && previous.y === point.y
        ? previous
        : { ...point, alpha: alphaValue },
    );
  }

  const linkCounts = new Map<AtlasLinkReason, number>();
  for (const reason of linked.values())
    linkCounts.set(reason, (linkCounts.get(reason) ?? 0) + 1);
  const linkSummary = [...linkCounts]
    .map(([reason, count]) => `${count} ${linkLabel(reason)}`)
    .join(" · ");

  const pageLabel =
    pages.length === 0
      ? text.title
      : fill(
          current?.size ? text.pageOption : text.pageOptionWhole,
          {
            asset: current?.asset ?? "",
            size: sizeText(current?.size ?? null),
            count: regions.length,
          },
        ) + (pageLock ? text.lockedSuffix : "");

  return (
    <dialog
      ref={dialog}
      className={compact ? "atlasViewer compact" : "atlasViewer"}
      data-compact={compact ? "on" : "off"}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        // A non-modal dialog does not get a `cancel` event from Escape.
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
      onClose={close}
    >
      <header className="atlasViewerHeader">
        <ScanSearch size={16} aria-hidden="true" />
        <h2 id={heading}>{text.title}</h2>
        <span className="atlasViewerFile" title={filename}>
          {filename}
        </span>
        <button
          type="button"
          aria-label={compact ? text.restore : text.compact}
          title={compact ? text.restore : text.compact}
          aria-expanded={!compact}
          onClick={() => setCompact((value) => !value)}
        >
          {compact ? <Maximize2 size={15} /> : <Minimize2 size={15} />}
        </button>
        <button
          type="button"
          aria-label={text.close}
          title={text.close}
          onClick={close}
        >
          <X size={15} />
        </button>
      </header>
      {pages.length === 0 ? (
        <div className="atlasViewerEmpty" role="status">
          <p>
            <strong>{text.emptyTitle}</strong>
          </p>
          <p>{text.emptyBody}</p>
        </div>
      ) : (
        <>
          <div className="atlasViewerToolbar">
            <button
              type="button"
              className="atlasViewerAllToggle"
              aria-pressed={allTextures}
              aria-label={text.allTextures}
              title={allTextures ? text.backToPage : text.allTexturesHint}
              onClick={() => setAllTextures((value) => !value)}
            >
              <Grid2X2 size={14} aria-hidden="true" />
              {text.allTextures}
            </button>
            {allTextures ? (
              <span className="atlasViewerFile atlasViewerGridSummary" role="status">
                {fill(text.textureCount, { count: textureTiles.length })}
              </span>
            ) : (
              <>
            <select
              aria-label={text.page}
              title={text.page}
              value={current?.asset ?? ""}
              onChange={(event) => {
                pendingTexture.current = null;
                setAllTextures(false);
                setAsset(event.target.value);
              }}
            >
              {pages.map((page) => (
                <option key={page.asset} value={page.asset}>
                  {fill(page.size ? text.pageOption : text.pageOptionWhole, {
                    asset: page.asset,
                    size: sizeText(page.size),
                    count: page.regions.length,
                  }) + (pageLock === page.asset ? text.lockedSuffix : "")}
                </option>
              ))}
            </select>
            {/*
             * A whole-texture lock is one document command, so the store, not
             * the viewer, decides which edits of this page it protects.
             */}
            <button
              type="button"
              className="atlasViewerLockToggle"
              aria-pressed={pageLock !== null}
              aria-label={pageLock ? text.unlockTexture : text.lockTexture}
              title={pageLock ? text.unlockTexture : text.lockTexture}
              data-locked={pageLock ?? ""}
              disabled={!edit || busy || !current}
              onClick={lockPage}
            >
              {pageLock ? <Lock size={14} /> : <LockOpen size={14} />}
              {pageLock ? text.unlockTexture : text.lockTexture}
            </button>
            <label className="atlasViewerSearch">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                aria-label={text.search}
                placeholder={text.searchHint}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="atlasViewerZoom">
              <button
                type="button"
                aria-label={text.zoomOut}
                title={text.zoomOut}
                onClick={() =>
                  zoomAt(view.zoom / 1.4, viewport.width / 2, viewport.height / 2)
                }
              >
                <Minus size={14} />
              </button>
              <span
                aria-label={fill(text.zoomValue, {
                  percent: Math.round(view.zoom * 100),
                })}
              >
                {Math.round(view.zoom * 100)}%
              </span>
              <button
                type="button"
                aria-label={text.zoomIn}
                title={text.zoomIn}
                onClick={() =>
                  zoomAt(view.zoom * 1.4, viewport.width / 2, viewport.height / 2)
                }
              >
                <Plus size={14} />
              </button>
              <button
                type="button"
                aria-label={text.fit}
                title={text.fit}
                onClick={() => fit()}
              >
                <Maximize2 size={14} />
              </button>
            </div>
            <button
              type="button"
              aria-pressed={alpha}
              title={text.alpha}
              onClick={() => setAlpha((value) => !value)}
            >
              {text.alpha}
            </button>
            <button
              type="button"
              aria-pressed={outlines}
              title={text.outlines}
              onClick={() => setOutlines((value) => !value)}
            >
              {text.outlines}
            </button>
            <button
              type="button"
              aria-pressed={labels}
              title={text.labels}
              onClick={() => setLabels((value) => !value)}
            >
              {text.labels}
            </button>
              </>
            )}
          </div>
          {allTextures ? (
            <div
              className="atlasViewerGridScroll"
              role="region"
              aria-label={text.allTexturesGrid}
            >
              <p className="atlasViewerGridHint">{text.textureHint}</p>
              <ul className="atlasViewerGrid" aria-label={text.textureFiles}>
                {textureTiles.map(({ page, bones, slots, sharedFile, loaded }) => (
                  <li key={page.asset}>
                    <button
                      type="button"
                      className="atlasTextureTile"
                      data-texture-tile={page.asset}
                      data-texture-path={page.path ?? ""}
                      data-texture-state={loaded ? "ready" : "missing"}
                      data-texture-shared={sharedFile ? "on" : undefined}
                      title={page.problem ?? page.path ?? page.asset}
                      onKeyDown={handleGridKeyDown}
                      onClick={() => openTexture(page)}
                    >
                      <span
                        className="atlasTextureThumb"
                        data-texture-thumb={loaded ? "ready" : "missing"}
                      >
                        {loaded ? (
                          <TextureThumb blob={images.blob(page.asset) as Blob} />
                        ) : (
                          <span className="atlasTextureMissing">
                            {text.textureMissing}
                          </span>
                        )}
                      </span>
                      <span className="atlasTextureName">{page.asset}</span>
                      <span className="atlasTexturePath" title={page.path ?? undefined}>
                        {page.path ?? text.textureNoPath}
                      </span>
                      <span className="atlasTextureMeta">
                        {sizeText(page.size)} ·{" "}
                        {fill(text.textureRegions, { count: page.regions.length })}
                        {sharedFile ? ` · ${text.textureSharedFile}` : ""}
                      </span>
                      {(bones.length > 0 || slots.length > 0) && (
                        <span className="atlasTextureLinks">
                          {bones.length > 0 && (
                            <span title={bones.join(", ")}>
                              {fill(text.textureBones, { names: bones.join(", ") })}
                            </span>
                          )}
                          {slots.length > 0 && (
                            <span title={slots.join(", ")}>
                              {fill(text.textureSlots, { names: slots.join(", ") })}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
          <div className="atlasViewerBody">
            <div className="atlasViewerStage" ref={stage}>
              <canvas
                ref={canvas}
                tabIndex={0}
                aria-label={`${pageLabel}`}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  const point = pointerPosition(event);
                  const pixel = pagePoint(point.x, point.y);
                  if (editing && current?.size) {
                    const source =
                      selectedRegion?.explicit ? selectedRegion.source : null;
                    const handle =
                      !drawing && source
                        ? hitRegion(
                            source as Rect,
                            pixel,
                            6 / Math.max(view.zoom, MIN_ZOOM),
                          )
                        : null;
                    if (drawing || handle) {
                      const start = {
                        x: Math.max(0, Math.min(Math.floor(pixel.x), current.size.width - 1)),
                        y: Math.max(0, Math.min(Math.floor(pixel.y), current.size.height - 1)),
                      };
                      const rect: Rect =
                        handle && source
                          ? { ...(source as Rect) }
                          : { x: start.x, y: start.y, width: 1, height: 1 };
                      regionDrag.current = {
                        id: event.pointerId,
                        mode: handle ? "adjust" : "draw",
                        handle: handle ?? "se",
                        start,
                        rect,
                      };
                      setDraft({
                        rect,
                        source: handle ? "adjust" : "draw",
                      });
                      if (!handle) {
                        setNewSize(
                          densitySize(rect, densitySample()),
                        );
                      }
                      return;
                    }
                  }
                  drag.current = {
                    id: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    vx: view.x,
                    vy: view.y,
                  };
                }}
                onPointerMove={(event) => {
                  const region = regionDrag.current;
                  if (region && region.id === event.pointerId && current?.size) {
                    const point = pointerPosition(event);
                    const pixel = pagePoint(point.x, point.y);
                    const size = current.size as PageSize;
                    const dx = pixel.x - region.start.x;
                    const dy = pixel.y - region.start.y;
                    const rect =
                      region.mode === "draw"
                        ? rectFromPoints(region.start, pixel, size)
                        : resizeRegion(region.rect, region.handle, dx, dy, size);
                    if (rect)
                      setDraft({
                        rect,
                        source: region.mode === "draw" ? "draw" : "adjust",
                      });
                    return;
                  }
                  const active = drag.current;
                  if (active && active.id === event.pointerId) {
                    handView.current = true;
                    setView((previous) => ({
                      ...previous,
                      x: active.vx + (event.clientX - active.x),
                      y: active.vy + (event.clientY - active.y),
                    }));
                    return;
                  }
                  const point = pointerPosition(event);
                  sample(point.x, point.y);
                }}
                onPointerUp={(event) => {
                  const region = regionDrag.current;
                  if (region && region.id === event.pointerId) {
                    const point = pointerPosition(event);
                    const pixel = pagePoint(point.x, point.y);
                    if (!current?.size) return;
                    const size = current.size as PageSize;
                    const rect =
                      region.mode === "draw"
                        ? rectFromPoints(region.start, pixel, size)
                        : resizeRegion(
                            region.rect,
                            region.handle,
                            pixel.x - region.start.x,
                            pixel.y - region.start.y,
                            size,
                          );
                    regionDrag.current = null;
                    if (rect)
                      setDraft({
                        rect,
                        source: region.mode === "draw" ? "draw" : "adjust",
                      });
                    return;
                  }
                  if (drag.current?.id !== event.pointerId) return;
                  const moved =
                    Math.abs(event.clientX - drag.current.x) +
                    Math.abs(event.clientY - drag.current.y);
                  drag.current = null;
                  if (moved > 3) return;
                  const point = pointerPosition(event);
                  const pixel = pagePixel(point.x, point.y);
                  if (!pixel) return;
                  chooseAtPixel(pixel.x, pixel.y);
                }}
                onPointerCancel={() => {
                  drag.current = null;
                  regionDrag.current = null;
                }}
                onPointerLeave={() => setProbe(null)}
                onWheel={(event) => {
                  const point = pointerPosition(event);
                  zoomAt(
                    view.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15),
                    point.x,
                    point.y,
                  );
                }}
              />
              {refusal && (
                <p
                  className="atlasViewerError"
                  role="alert"
                  data-refusal={refusal.action}
                  data-refusal-asset={refusal.asset}
                >
                  {fill(
                    refusal.action === "replace"
                      ? text.lockRefusedReplace
                      : text.lockRefusedRemove,
                    { asset: refusal.asset },
                  ) +
                    (refusal.locked === refusal.asset
                      ? ""
                      : ` ${fill(text.lockRefusedAlias, {
                          locked: refusal.locked,
                          asset: refusal.asset,
                        })}`)}
                </p>
              )}
              {current.problem && !current.size && (
                <p className="atlasViewerError" role="alert">
                  {current.path
                    ? fill(text.missing, {
                        asset: current.asset,
                        path: current.path,
                      })
                    : fill(text.missingNoPath, { asset: current.asset })}
                </p>
              )}
              {pixelProblem === "too_large" && current.size && (
                <p className="atlasViewerNote" role="status">
                  {fill(text.alphaTooLarge, {
                    limit: ALPHA_VIEW_MAX_PIXELS,
                    size: sizeText(current.size),
                  })}
                </p>
              )}
              {pixelProblem === "unreadable" && (
                <p className="atlasViewerNote" role="status">
                  {text.alphaUnavailable}
                </p>
              )}
            </div>
            <aside className="atlasViewerSide">
              {records.length > 0 && (
                <section
                  className="atlasViewerSaved"
                  aria-label={text.savedRecords}
                >
                  <h3>{text.savedRecords}</h3>
                  <p className="atlasViewerNote">{text.savedNote}</p>
                  {records.map((record) => (
                    <div
                      key={record.path}
                      className="atlasViewerSavedRecord"
                      data-saved-record={record.path}
                      data-saved-page={record.page ?? ""}
                      data-saved-locked={record.locked ?? ""}
                    >
                      <p className="atlasViewerSavedPath" title={record.path}>
                        {record.path}
                      </p>
                      <p className="atlasViewerSavedMeta">
                        {fill(text.savedPage, {
                          page: record.page ?? record.image ?? text.savedUnknownPage,
                          size: sizeText(record.size),
                        })}
                        {" · "}
                        {fill(text.savedRegions, { count: record.regions })}
                        {record.unplaced > 0
                          ? ` · ${fill(text.savedUnplacedCount, {
                              count: record.unplaced,
                            })}`
                          : ""}
                      </p>
                      {record.locked && (
                        <p
                          className="atlasViewerNote"
                          data-saved-lock={record.locked}
                        >
                          {fill(text.savedLocked, { locked: record.locked })}
                        </p>
                      )}
                      {record.issues.map((issue, index) => (
                        <p className="atlasViewerNote" key={index}>
                          {issue.message}
                        </p>
                      ))}
                      {record.declarations.length > 0 && (
                        <ul className="atlasViewerSavedList">
                          {record.declarations.map((declaration) => (
                            <li key={declaration.asset}>
                              <button
                                type="button"
                                data-saved-asset={declaration.asset}
                                data-saved-status={declaration.status}
                                aria-label={fill(text.savedDeclare, {
                                  asset: declaration.asset,
                                  status:
                                    declaration.status === "unplaced"
                                      ? text.unplaced
                                      : text.savedPlaced,
                                })}
                                disabled={!record.page}
                                onClick={() => revealSaved(record, declaration)}
                              >
                                <span className="atlasViewerName">
                                  {declaration.asset}
                                </span>
                                <span className="atlasViewerMeta">
                                  {declaration.path ?? "—"} ·{" "}
                                  {declaration.status === "unplaced"
                                    ? text.unplaced
                                    : declaration.bounds
                                      ? `${declaration.bounds.x}, ${declaration.bounds.y}, ${declaration.bounds.width} × ${declaration.bounds.height}`
                                      : text.savedPlaced}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {pageLock && (
                <p className="atlasViewerNote atlasViewerLock" role="status">
                  {pageLock === current.asset
                    ? fill(text.lockedPage, { asset: current.asset })
                    : fill(text.lockedThroughAlias, {
                        locked: pageLock,
                        asset: current.asset,
                      })}
                </p>
              )}
              <p className="atlasViewerCount" role="status">
                {fill(text.count, {
                  shown: shown.length,
                  total: regions.length,
                  rectangles: current.rectangles,
                })}
              </p>
              {(followedBone || unused.length > 0) && (
                <p className="atlasViewerFollow" role="status">
                  {followedBone
                    ? fill(text.following, { bone: followedBone })
                    : ""}
                  {followedBone && unused.length > 0 ? " · " : ""}
                  {unused.length > 0
                    ? fill(text.unusedCount, { count: unused.length })
                    : ""}
                </p>
              )}
              {shown.length === 0 ? (
                <p className="atlasViewerNote">
                  {regions.length ? text.noMatch : text.noRegions}
                </p>
              ) : (
                <ul
                  ref={list}
                  className="atlasViewerList"
                  aria-label={text.regions}
                  role="listbox"
                >
                  {shown.map((region) => {
                    const key = atlasRegionKey(region);
                    const reason = key === selected ? null : linked.get(key) ?? null;
                    const isFollowed = followed.has(key);
                    const isUnused = regionIsUnused(region, skin);
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={key === selected}
                          data-link={reason ?? undefined}
                          data-followed={isFollowed ? "on" : undefined}
                          data-unused={isUnused ? "on" : undefined}
                          title={`${region.attachment} · ${region.slotName} · ${region.skinName} · ${region.name}`}
                          onClick={() => choose(region)}
                        >
                          <span className="atlasViewerName">
                            {region.name || region.attachment}
                          </span>
                          <span className="atlasViewerMeta">
                            {region.kind} · {sizeText(region.source)}
                            {isShared(region)
                              ? ` · ${region.slotName} · ${region.skinName}`
                              : ""}
                            {reason && ` · ${linkLabel(reason)}`}
                            {isUnused && ` · ${text.unused}`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selectedRegion ? (
                <dl className="atlasViewerDetails" aria-label={text.details}>
                  <dt>{text.attachment}</dt>
                  <dd title={selectedRegion.attachment}>
                    {selectedRegion.attachment}
                  </dd>
                  <dt>{text.slot}</dt>
                  <dd title={`${selectedRegion.slotName} (${selectedRegion.slot})`}>
                    {selectedRegion.slotName} ({selectedRegion.slot})
                  </dd>
                  <dt>{text.skin}</dt>
                  <dd title={`${selectedRegion.skinName} (${selectedRegion.skin})`}>
                    {selectedRegion.skinName} ({selectedRegion.skin})
                  </dd>
                  <dt>{text.kind}</dt>
                  <dd>{selectedRegion.kind}</dd>
                  <dt>{text.asset}</dt>
                  <dd>{current.asset}</dd>
                  {current.path && (
                    <>
                      <dt>{text.path}</dt>
                      <dd title={current.path}>{current.path}</dd>
                    </>
                  )}
                  <dt>{text.source}</dt>
                  <dd>
                    {selectedRegion.source
                      ? `${selectedRegion.source.x}, ${selectedRegion.source.y}, ${selectedRegion.source.width} × ${selectedRegion.source.height}`
                      : text.wholePage}
                    {!selectedRegion.explicit && ` (${text.wholePage})`}
                  </dd>
                  <dt>{text.pageSize}</dt>
                  <dd>{sizeText(current.size)}</dd>
                  {selectedRegion.rigSize && (
                    <>
                      <dt>{text.rigSize}</dt>
                      <dd>
                        {unit(selectedRegion.rigSize.width)} ×{" "}
                        {unit(selectedRegion.rigSize.height)} u
                      </dd>
                    </>
                  )}
                  <dt>{text.pivot}</dt>
                  <dd>
                    {unit(selectedRegion.pivot.x)}, {unit(selectedRegion.pivot.y)} u
                  </dd>
                  <dt>{text.rotation}</dt>
                  <dd>
                    {unit(
                      (selectedRegion.pivot.rotationRad * 180) / Math.PI,
                    )}
                    °
                  </dd>
                  <dt>{text.links}</dt>
                  <dd className="atlasViewerLinkSummary">
                    {linkSummary || text.noLinks}
                    {skinName &&
                      ` · ${text.skin}: ${skinName}${
                        regionIsUnused(selectedRegion, skin)
                          ? ` (${text.unused})`
                          : ""
                      }`}
                  </dd>
                  {selectedRegion.vertices > 0 && (
                    <>
                      <dt>{text.vertices}</dt>
                      <dd>{selectedRegion.vertices}</dd>
                    </>
                  )}
                </dl>
              ) : (
                <p className="atlasViewerNote">{text.noSelection}</p>
              )}
              {edit ? (
                <AtlasAuthoringPanel
                  language={language}
                  asset={current.asset}
                  assetPath={current.path}
                  pageSize={current.size}
                  skin={selectedRegion?.skin ?? skins[0]?.id ?? ""}
                  skins={skins}
                  slots={slots}
                  assets={assets}
                  selected={selectedRegion}
                  draft={draft}
                  editing={editing}
                  drawing={drawing}
                  busy={busy}
                  writable={writable}
                  canUndo={edit.canUndo}
                  canRedo={edit.canRedo}
                  message={message === "applied" ? text.applied : null}
                  error={error}
                  newSlot={newSlot || slots[0]?.id || ""}
                  newSize={newSize}
                  lockedAttachments={lockedAttachments}
                  lockedAssets={readLockedAssets(lockDocument)}
                  slotAttachments={slotAttachments}
                  onEditing={(value) => {
                    setEditing(value);
                    setError(null);
                    setMessage(null);
                    if (!value) {
                      setDraft(null);
                      setDrawing(false);
                      regionDrag.current = null;
                    }
                  }}
                  onDrawing={(value) => {
                    setDrawing(value);
                    if (!value) setDraft(null);
                  }}
                  onDraft={(rect, source) =>
                    setDraft(rect ? { rect, source: source ?? "adjust" } : null)
                  }
                  onApplyDraft={applyDraft}
                  onCancelDraft={() => setDraft(null)}
                  onNewSlot={setNewSlot}
                  onNewSize={setNewSize}
                  onCommand={run}
                  onUndo={() => {
                    // A history step replaces the document, so a draft drawn
                    // against the old one is dropped; the selection, the page
                    // and an opened record file stay.
                    setDraft(null);
                    setError(null);
                    setMessage(null);
                    edit.undo();
                  }}
                  onRedo={() => {
                    setDraft(null);
                    setError(null);
                    setMessage(null);
                    edit.redo();
                  }}
                />
              ) : null}
              {edit && unmarked && current.size ? (
                <AtlasSuggestionPanel
                  language={language}
                  asset={current.asset}
                  pageSize={current.size}
                  slots={slots}
                  slot={suggestionSlot || slots[0]?.id || ""}
                  onSlot={setSuggestionSlot}
                  unavailable={
                    pixelProblem ?? (pixels ? null : "missing")
                  }
                  open={suggesting}
                  result={suggestion?.result ?? null}
                  active={activeProposal}
                  checked={checkedIds}
                  corrections={corrections.length}
                  busy={busy}
                  error={suggestion?.problem ?? error ?? null}
                  onSuggest={startSuggestions}
                  onClose={stopSuggestions}
                  onActive={(id) => {
                    const region = proposed.find((entry) => entry.id === id);
                    if (region) focusSuggestion(region);
                  }}
                  onCheck={(id, checked) =>
                    setCheckedIds((previous) =>
                      checked
                        ? [...new Set([...previous, id])]
                        : previous.filter((entry) => entry !== id),
                    )
                  }
                  onMerge={mergeSuggestions}
                  onSplit={(axis, at) => {
                    if (!activeProposal) return;
                    correctSuggestion(
                      { kind: "split", ids: [activeProposal.id], axis, at },
                      null,
                    );
                  }}
                  onReject={() => {
                    if (!activeProposal) return;
                    correctSuggestion(
                      { kind: "reject", ids: [activeProposal.id] },
                      null,
                    );
                  }}
                  onBounds={(rect) => {
                    if (!activeProposal) return;
                    correctSuggestion(
                      { kind: "rect", ids: [activeProposal.id], rect },
                      rect,
                    );
                  }}
                  onReset={() => {
                    setCorrections([]);
                    setActiveHint(null);
                    setActiveId(null);
                    setCheckedIds([]);
                  }}
                  onApply={applySuggestions}
                  canDeclare={!!declare}
                  declaration={declaration}
                  onDeclare={declareSuggestions}
                  onDownloadDeclaration={downloadDeclaration}
                />
              ) : null}
            </aside>
          </div>
          )}
          {!allTextures && (
            <footer className="atlasViewerStatus" role="status">
              {probe
                ? fill(text.probe, {
                    x: probe.x,
                    y: probe.y,
                    alpha: probe.alpha,
                  })
                : text.probeOut}
            </footer>
          )}
        </>
      )}
    </dialog>
  );
}

// Alpha pages are rendered once per page and reused by every repaint, so
// panning a large sheet never reallocates a megabyte-scale ImageData.
const alphaCache = new WeakMap<
  DecodedRgba,
  HTMLCanvasElement | OffscreenCanvas
>();

function alphaCanvas(pixels: DecodedRgba): CanvasImageSource {
  const cached = alphaCache.get(pixels);
  if (cached) return cached as CanvasImageSource;
  const canvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(pixels.width, pixels.height)
      : Object.assign(document.createElement("canvas"), {
          width: pixels.width,
          height: pixels.height,
        });
  const context = canvas.getContext("2d") as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (context) {
    const image = context.createImageData(pixels.width, pixels.height);
    for (let at = 0; at < image.data.length; at += 4) {
      const value = pixels.data[at + 3];
      image.data[at] = value;
      image.data[at + 1] = value;
      image.data[at + 2] = value;
      image.data[at + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }
  alphaCache.set(pixels, canvas);
  return canvas as CanvasImageSource;
}

/** Publish counter of the image registry, so rebindings rebuild the pages. */
function useImageGeneration(images: ImageAssets) {
  const [generation, setGeneration] = useState(() => images.generation);
  useEffect(() => {
    setGeneration(images.generation);
    return images.subscribe(() => setGeneration(images.generation));
  }, [images]);
  return generation;
}
