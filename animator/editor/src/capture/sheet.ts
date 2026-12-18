// Deterministic frame order for a captured sheet.
//
// A sheet is the PNG worker's output: exact cells, row-major by timestamp, no
// scaling, no labels and no padding. Compositing is plain byte copying so a
// Node check can assert frame order and cell placement without a GPU or a
// browser.

/** One captured frame as the compositor sees it. */
export type SheetFrame = {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
};

/** Cell geometry of one sheet. */
export type SheetLayout = {
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  readonly cell_width: number;
  readonly cell_height: number;
};

/** Cell geometry for `frames` laid out in at most `columns` columns. */
export function sheetLayout(
  frames: readonly Pick<SheetFrame, "width" | "height">[],
  columns: number,
): SheetLayout {
  if (frames.length === 0) throw Error("a sheet needs at least one frame");
  const first = frames[0];
  if (!first) throw Error("a sheet needs at least one frame");
  if (!Number.isInteger(columns) || columns < 1 || columns > frames.length) {
    throw Error(`columns must be an integer 1..${frames.length}`);
  }
  for (const frame of frames) {
    if (frame.width !== first.width || frame.height !== first.height) {
      throw Error("every sheet frame must have the same size");
    }
  }
  const rows = Math.ceil(frames.length / columns);
  return {
    columns,
    rows,
    width: columns * first.width,
    height: rows * first.height,
    cell_width: first.width,
    cell_height: first.height,
  };
}

/**
 * Copy frames into one row-major RGBA8 sheet.
 *
 * Frame `i` sits at column `i % columns` and row `floor(i / columns)`, which is
 * the order the caller requested its timestamps in.
 */
export function composeSheet(
  frames: readonly SheetFrame[],
  columns: number,
): { layout: SheetLayout; rgba: Uint8Array } {
  const layout = sheetLayout(frames, columns);
  const rgba = new Uint8Array(layout.width * layout.height * 4);
  frames.forEach((frame, index) => {
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    for (let y = 0; y < frame.height; y += 1) {
      const from = y * frame.width * 4;
      const to = ((row * frame.height + y) * layout.width + column * frame.width) * 4;
      rgba.set(frame.rgba.subarray(from, from + frame.width * 4), to);
    }
  });
  return { layout, rgba };
}
