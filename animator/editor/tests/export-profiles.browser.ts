// Browser-side checks for persisted export profiles.
//
// The point of these checks is the recovery path: a stored payload can be
// damaged, written by an older build or name a format this build does not know,
// and the dialog must still open on the documented defaults. Nothing here
// touches the DOM; the sibling Playwright script drives the real dialog.
import {
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_FORMATS,
  EXPORT_PROFILES_STORAGE_KEY,
  EXPORT_PROFILES_STORAGE_VERSION,
  MAX_EXPORT_PROFILES,
  MAX_PROFILE_NAME,
  deleteExportProfile,
  exportProfiles,
  normalizeExportProfile,
  normalizeExportProfilesState,
  saveExportProfile,
} from "../src/video/profiles";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
  );
}

/** The stored payload exactly as written, or `null` when nothing was saved. */
function stored(): unknown {
  const raw = localStorage.getItem(EXPORT_PROFILES_STORAGE_KEY);
  return raw === null ? null : JSON.parse(raw);
}

export function validation() {
  equal(
    EXPORT_FORMATS,
    ["mp4", "webm", "gif", "webp", "png", "sheet"],
    "known formats",
  );
  equal(
    DEFAULT_EXPORT_SETTINGS,
    {
      format: "mp4",
      preset: "compact",
      background: "#20242c",
      alpha: false,
      repeats: 1,
      limitKb: 300,
      sheet: { cellWidth: 360, cellHeight: 360, padding: 0, columns: null },
    },
    "documented defaults",
  );

  // A profile from a build that adds a format keeps every other setting.
  const future = normalizeExportProfile({
    name: "Future",
    format: "avif",
    preset: "high",
    background: "#FFEEDD",
    alpha: true,
    repeats: 4,
    limitKb: 250,
    sheet: { cellWidth: 100, cellHeight: 90, padding: 4, columns: 5 },
  });
  equal(future?.format, "mp4", "unknown format falls back");
  equal(
    [future?.preset, future?.background, future?.alpha, future?.repeats],
    ["high", "#ffeedd", true, 4],
    "unknown format keeps the rest",
  );
  assert(future !== null && !("clip" in future) && !("skin" in future), "no clip or skin");

  // WebP ships in this build, so a stored WebP profile keeps its format on
  // reload instead of silently falling back to MP4.
  const webp = normalizeExportProfile({ name: "Reel", format: "webp", preset: "high" });
  equal([webp?.format, webp?.preset], ["webp", "high"], "webp profile round trips");

  // Out-of-range numbers are clamped to the dialog's own bounds.
  const clamped = normalizeExportProfile({
    name: "  Spaced   name ",
    format: "sheet",
    preset: "nope",
    repeats: 99,
    limitKb: -5,
    sheet: { cellWidth: 5, cellHeight: 9000, padding: 999, columns: 0 },
  });
  equal(
    [
      clamped?.name,
      clamped?.preset,
      clamped?.repeats,
      clamped?.limitKb,
      clamped?.sheet,
    ],
    [
      "Spaced name",
      "compact",
      10,
      null,
      { cellWidth: 32, cellHeight: 2160, padding: 128, columns: 1 },
    ],
    "clamped profile",
  );

  // Usable-but-odd fields survive; unusable ones fall back one at a time.
  const partial = normalizeExportProfile({
    name: "Partial",
    alpha: "yes",
    limitKb: 67108.864,
    sheet: { columns: Number.NaN },
  });
  equal(
    [partial?.alpha, partial?.limitKb, partial?.sheet.columns, partial?.sheet.cellWidth],
    [false, 67108.864, null, 360],
    "partial profile",
  );

  const nameless = normalizeExportProfile({ name: "   ", format: "gif" });
  const longName = normalizeExportProfile({ name: "x".repeat(MAX_PROFILE_NAME + 1) });
  equal([nameless, longName], [null, null], "unusable names are dropped");

  // Payload recovery: garbage, foreign shape, duplicates, cap and selection.
  equal(normalizeExportProfilesState(null), { profiles: [], selected: null }, "null payload");
  equal(
    normalizeExportProfilesState({ version: 99, profiles: "nope" }),
    { profiles: [], selected: null },
    "foreign payload",
  );
  const duplicates = normalizeExportProfilesState({
    profiles: [
      { name: "Sheet", format: "sheet" },
      { name: "sheet", format: "gif" },
      { name: "" },
      "string",
    ],
    selected: "Missing",
  });
  equal(
    [duplicates.profiles.length, duplicates.profiles[0].format, duplicates.selected],
    [1, "sheet", null],
    "duplicates collapse and a missing selection clears",
  );
  const many = normalizeExportProfilesState({
    profiles: Array.from({ length: MAX_EXPORT_PROFILES + 3 }, (_, index) => ({
      name: `P${index}`,
    })),
    selected: "P3",
  });
  equal([many.profiles.length, many.selected], [MAX_EXPORT_PROFILES, "P3"], "cap and selection");

  // Round trip through the real store and its JSON payload.
  localStorage.removeItem(EXPORT_PROFILES_STORAGE_KEY);
  const before = stored();
  const saved = saveExportProfile("Sheet 96", {
    format: "sheet",
    preset: "compact",
    background: "#101010",
    alpha: true,
    repeats: 2,
    limitKb: null,
    sheet: { cellWidth: 96, cellHeight: 72, padding: 6, columns: 7 },
  });
  const payload = stored() as { version: number; profiles: unknown[]; selected: string };
  const reloaded = normalizeExportProfilesState(payload);
  equal(
    [payload.version, payload.selected, reloaded.profiles.length],
    [EXPORT_PROFILES_STORAGE_VERSION, "Sheet 96", 1],
    "saved payload",
  );
  equal(
    reloaded.profiles[0],
    {
      name: "Sheet 96",
      format: "sheet",
      preset: "compact",
      background: "#101010",
      alpha: true,
      repeats: 2,
      limitKb: null,
      sheet: { cellWidth: 96, cellHeight: 72, padding: 6, columns: 7 },
    },
    "reloaded profile",
  );
  assert(!JSON.stringify(payload).includes("clip"), "payload has no clip id");

  // Damaged storage is ignored as a whole, and the next save repairs it.
  localStorage.setItem(EXPORT_PROFILES_STORAGE_KEY, "{ not json");
  equal(
    normalizeExportProfilesState(
      fallback(localStorage.getItem(EXPORT_PROFILES_STORAGE_KEY)),
    ),
    { profiles: [], selected: null },
    "damaged payload",
  );
  saveExportProfile("After damage", DEFAULT_EXPORT_SETTINGS);
  equal(
    (stored() as { selected: string }).selected,
    "After damage",
    "save repairs the payload",
  );
  deleteExportProfile("Sheet 96");
  equal(
    [exportProfiles().profiles.length, exportProfiles().selected],
    [1, "After damage"],
    "deleting another profile keeps the selection",
  );
  deleteExportProfile("After damage");
  equal(exportProfiles(), { profiles: [], selected: null }, "delete empties the list");
  localStorage.removeItem(EXPORT_PROFILES_STORAGE_KEY);

  return { saved: saved?.name, defaults: DEFAULT_EXPORT_SETTINGS };
}

/** Mirrors the store's own JSON parse guard for a deliberately broken entry. */
function fallback(raw: string | null): unknown {
  try {
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}
