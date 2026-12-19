#!/usr/bin/env python3
"""Independent assembly fixtures and bitmap metrics for the layered character
acceptance checks.

Standard library only: PNG encoding, PNG decoding, alpha bounds, quarter turns
and trim are implemented here so the checks never depend on the production PNG
writer, the editor bundle, a browser or an image model. Coordinates follow the
documented contract in `docs/character-assembly-atlas-audit.md`:

* a source image has a size and an opaque sub-rectangle (`trim`) measured inside
  that size;
* a packed cell holds the whole untrimmed source, rotated by `rotated` clockwise
  quarter turns;
* a record pivot is measured in source pixels from the source top-left;
* a placement offset is `(source.width / 2 - pivot.x, pivot.y - source.height / 2)`
  with the document's y-up flip, and a placement size is the visible cell extent.

Subcommands print one JSON object on stdout:

  build <dir>                      write the fixture tree and the atlas records
  layers <dir>                     the PSD-shaped layer manifest and its pivots
  placements <record.json>         expected placement per region
  verify <record.json> <sheet.png> <root>
                                   compare sheet pixels with the source pixels
  metrics <png>                    size, alpha bounds and opaque pixel count

Nothing here reads a document or touches a project.
"""

import json
import os
import struct
import sys
import zlib

# --------------------------------------------------------------------------- PNG


def write_png(path, width, height, pixels):
    """Write one 8-bit RGBA PNG; `pixels` is a bytearray of width*height*4."""
    raw = bytearray()
    row = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(pixels[y * row:(y + 1) * row])

    def chunk(kind, payload):
        body = kind + payload
        return (
            struct.pack(">I", len(payload))
            + body
            + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n")
        handle.write(chunk(b"IHDR", header))
        handle.write(chunk(b"IDAT", zlib.compress(bytes(raw), 9)))
        handle.write(chunk(b"IEND", b""))


def read_png(path):
    """Decode one non-interlaced 8-bit RGB/RGBA PNG into (w, h, bytearray)."""
    with open(path, "rb") as handle:
        data = handle.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise SystemExit(f"{path}: not a PNG")
    pos = 8
    width = height = None
    colour = None
    idat = bytearray()
    while pos < len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        payload = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, colour, _, _, interlace = struct.unpack(
                ">IIBBBBB", payload
            )
            if depth != 8 or interlace != 0 or colour not in (2, 6):
                raise SystemExit(f"{path}: unsupported PNG (depth {depth}, colour {colour})")
        elif kind == b"IDAT":
            idat.extend(payload)
        elif kind == b"IEND":
            break
    channels = 4 if colour == 6 else 3
    stride = width * channels
    raw = zlib.decompress(bytes(idat))
    out = bytearray(width * height * 4)
    previous = bytearray(stride)
    offset = 0
    for y in range(height):
        filter_type = raw[offset]
        offset += 1
        line = bytearray(raw[offset:offset + stride])
        offset += stride
        if filter_type == 1:
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                line[i] = (line[i] + previous[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + previous[i]) >> 1)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                b = previous[i]
                c = previous[i - channels] if i >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                predictor = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[i] = (line[i] + predictor) & 0xFF
        elif filter_type != 0:
            raise SystemExit(f"{path}: unknown filter {filter_type}")
        previous = line
        for x in range(width):
            src = x * channels
            dst = (y * width + x) * 4
            out[dst] = line[src]
            out[dst + 1] = line[src + 1]
            out[dst + 2] = line[src + 2]
            out[dst + 3] = line[src + 3] if channels == 4 else 255
    return width, height, out


def blank(width, height):
    return bytearray(width * height * 4)


def crop(image, x, y, width, height):
    source_width, _, pixels = image
    out = blank(width, height)
    for row in range(height):
        start = ((y + row) * source_width + x) * 4
        target = row * width * 4
        out[target:target + width * 4] = pixels[start:start + width * 4]
    return width, height, out


def paste(target, image, x, y):
    target_width, _, pixels = target
    width, height, source = image
    for row in range(height):
        start = row * width * 4
        into = ((y + row) * target_width + x) * 4
        pixels[into:into + width * 4] = source[start:start + width * 4]


def rotate_clockwise(image, turns):
    """Rotate an image by whole clockwise quarter turns, as packing does."""
    turns %= 4
    if turns == 0:
        return image
    width, height, pixels = image
    for _ in range(turns):
        out = blank(height, width)
        for y in range(height):
            for x in range(width):
                source = (y * width + x) * 4
                u = height - 1 - y
                v = x
                target = (v * height + u) * 4
                out[target:target + 4] = pixels[source:source + 4]
        width, height, pixels = height, width, out
    return width, height, pixels


def alpha_bounds(image):
    width, height, pixels = image
    left, top = width, height
    right = bottom = -1
    opaque = 0
    for y in range(height):
        for x in range(width):
            if pixels[(y * width + x) * 4 + 3] != 0:
                opaque += 1
                left = min(left, x)
                top = min(top, y)
                right = max(right, x)
                bottom = max(bottom, y)
    if right < left:
        return None, 0
    return [left, top, right - left + 1, bottom - top + 1], opaque


def differences(left, right):
    """Number of RGBA bytes that differ between two same-size images."""
    if left[0] != right[0] or left[1] != right[1]:
        return max(left[0] * left[1], right[0] * right[1]) * 4
    a = left[2]
    b = right[2]
    return sum(1 for index in range(0, len(a), 4) if a[index:index + 4] != b[index:index + 4])


# ----------------------------------------------------------------- fixture data

# Each part carries transparent margins, so a trim rectangle is never the whole
# source. `arm.R` is packed with one quarter turn and `leg.L` with three.
PARTS = [
    {"asset": "head", "size": (24, 20), "opaque": (4, 3, 16, 14), "pivot": (12, 10), "rotated": 0, "tint": (230, 180, 160)},
    {"asset": "torso", "size": (30, 28), "opaque": (2, 2, 26, 24), "pivot": (15, 14), "rotated": 0, "tint": (80, 120, 200)},
    {"asset": "arm.L", "size": (12, 26), "opaque": (2, 1, 8, 24), "pivot": (5, 13), "rotated": 0, "tint": (200, 90, 90)},
    {"asset": "arm.R", "size": (12, 26), "opaque": (2, 3, 8, 20), "pivot": (7, 12), "rotated": 90, "tint": (200, 120, 60)},
    {"asset": "leg.L", "size": (14, 30), "opaque": (2, 1, 10, 28), "pivot": (8, 15), "rotated": 270, "tint": (70, 160, 120)},
    {"asset": "leg.R", "size": (14, 30), "opaque": (3, 2, 8, 26), "pivot": (6, 16), "rotated": 0, "tint": (120, 110, 190)},
]

# The PSD-shaped fixture shares its canvas, layer bounds, stacking and opacity
# with `animator/editor/tests/psd-layered-import.mjs`: a 44x36 canvas with
# Ground, Ramp, Veil, Hidden and Cap, bottom-most first. The editor fixture
# keeps the authored alpha ramps; this one paints every visible pixel opaque
# so the standalone placement numbers compare without a PSD decoder.
PSD_CANVAS = (44, 36)
PSD_LAYERS = [
    {"id": "back", "name": "Ground", "bounds": (2, 26, 40, 8), "blend": "normal", "alpha": 255, "hidden": False, "tint": (70, 70, 90)},
    {"id": "middle", "name": "Ramp", "bounds": (8, 8, 16, 12), "blend": "normal", "alpha": 255, "hidden": False, "tint": (40, 120, 220)},
    {"id": "front", "name": "Veil", "bounds": (20, 2, 12, 10), "blend": "normal", "alpha": 255, "hidden": False, "tint": (30, 180, 90)},
    {"id": "hidden", "name": "Hidden", "bounds": (0, 0, 4, 4), "blend": "normal", "alpha": 255, "hidden": True, "tint": (9, 9, 9)},
    {"id": "odd", "name": "Cap", "bounds": (30, 18, 10, 6), "blend": "screen", "alpha": 255, "hidden": False, "tint": (240, 210, 40)},
]

SHEET_WIDTH = 64
PADDING = 1


def paint(width, height, opaque, tint, alpha=255):
    """One part canvas: transparent margins and a deterministic gradient inside."""
    pixels = blank(width, height)
    left, top, box_width, box_height = opaque
    for y in range(top, top + box_height):
        for x in range(left, left + box_width):
            index = (y * width + x) * 4
            pixels[index] = (tint[0] + x * 7) & 0xFF
            pixels[index + 1] = (tint[1] + y * 11) & 0xFF
            pixels[index + 2] = (tint[2] + x * 3 + y * 5) & 0xFF
            pixels[index + 3] = alpha
    return width, height, pixels


def part_image(part):
    return paint(part["size"][0], part["size"][1], part["opaque"], part["tint"])


def packed_extent(part):
    """The untrimmed cell size after the packing quarter turn."""
    width, height = part["size"]
    return (height, width) if (part["rotated"] // 90) % 2 else (width, height)


def source_rect_to_cell(source, turns, rect):
    """Map a source-pixel rectangle into its packed cell, per the record rules."""
    width, height = source
    left, top, box_width, box_height = rect
    right = left + box_width
    bottom = top + box_height

    turns %= 4

    def point(x, y, turns=turns):
        if turns == 1:
            return (height - y, x)
        if turns == 2:
            return (width - x, height - y)
        if turns == 3:
            return (y, width - x)
        return (x, y)

    corners = [point(left, top), point(right, top), point(left, bottom), point(right, bottom)]
    xs = [corner[0] for corner in corners]
    ys = [corner[1] for corner in corners]
    return [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]


def plan_sheet(parts):
    """Deterministic shelf packing with one transparent pixel of padding."""
    cursor_x = PADDING
    cursor_y = PADDING
    row_height = 0
    cells = {}
    for part in parts:
        width, height = packed_extent(part)
        if cursor_x + width + PADDING > SHEET_WIDTH:
            cursor_x = PADDING
            cursor_y += row_height + 2 * PADDING
            row_height = 0
        cells[part["asset"]] = (cursor_x, cursor_y, width, height)
        cursor_x += width + 2 * PADDING
        row_height = max(row_height, height)
    return cells, SHEET_WIDTH, cursor_y + row_height + PADDING


def record_for(parts, cells, size, trimmed, turned=True, image="character.png"):
    regions = []
    for part in parts:
        x, y, width, height = cells[part["asset"]]
        entry = {
            "asset": part["asset"],
            "path": part.get("path") or f"parts/{part['asset']}.png",
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "source": {"width": part["size"][0], "height": part["size"][1]},
            "pivot": {"x": part["pivot"][0], "y": part["pivot"][1]},
        }
        if turned and part["rotated"]:
            entry["rotated"] = part["rotated"]
        if trimmed:
            entry["trim"] = {
                "x": part["opaque"][0],
                "y": part["opaque"][1],
                "width": part["opaque"][2],
                "height": part["opaque"][3],
            }
        regions.append(entry)
    return {
        "format": "avengine.texture-atlas",
        "version": 2,
        "image": image,
        "size": {"width": size[0], "height": size[1]},
        "padding": PADDING,
        "regions": regions,
    }


def build_sheet(parts, cells, size, rotated):
    sheet = (size[0], size[1], blank(size[0], size[1]))
    for part in parts:
        image = part_image(part)
        if rotated:
            image = rotate_clockwise(image, part["rotated"] // 90)
        x, y, _, _ = cells[part["asset"]]
        paste(sheet, image, x, y)
    return sheet


def build(root):
    parts_dir = os.path.join(root, "parts")
    atlas_dir = os.path.join(root, "atlas")
    os.makedirs(parts_dir, exist_ok=True)
    os.makedirs(atlas_dir, exist_ok=True)
    for part in PARTS:
        write_png(
            os.path.join(parts_dir, f"{part['asset']}.png"),
            part["size"][0],
            part["size"][1],
            part_image(part)[2],
        )
    cells, width, height = plan_sheet(PARTS)
    sheet = build_sheet(PARTS, cells, (width, height), rotated=True)
    write_png(os.path.join(atlas_dir, "character.png"), width, height, sheet[2])
    with open(os.path.join(atlas_dir, "character.json"), "w") as handle:
        json.dump(record_for(PARTS, cells, (width, height), trimmed=True), handle, indent=2)
        handle.write("\n")
    flat_cells = {
        part["asset"]: (
            cells[part["asset"]][0],
            cells[part["asset"]][1],
            part["size"][0],
            part["size"][1],
        )
        for part in PARTS
    }
    flat_width = max(x + w + PADDING for x, _, w, _ in flat_cells.values())
    flat_height = max(y + h + PADDING for _, y, _, h in flat_cells.values())
    flat = build_sheet(PARTS, flat_cells, (flat_width, flat_height), rotated=False)
    write_png(os.path.join(atlas_dir, "character-flat.png"), flat_width, flat_height, flat[2])
    with open(os.path.join(atlas_dir, "character-flat.json"), "w") as handle:
        json.dump(
            record_for(PARTS, flat_cells, (flat_width, flat_height), trimmed=False, turned=False, image="character-flat.png"),
            handle,
            indent=2,
        )
        handle.write("\n")
    return {
        "root": root,
        "parts": [
            {
                "asset": part["asset"],
                "path": f"parts/{part['asset']}.png",
                "size": list(part["size"]),
                "opaque": list(part["opaque"]),
                "pivot": list(part["pivot"]),
                "rotated": part["rotated"],
                "trimmed": [list(part["opaque"])],
            }
            for part in PARTS
        ],
        "trimmed_sheet": {
            "path": "atlas/character.png",
            "record": "atlas/character.json",
            "size": [width, height],
            "trimmed": True,
            "rotated": True,
        },
        "flat_sheet": {
            "path": "atlas/character-flat.png",
            "record": "atlas/character-flat.json",
            "size": [flat_width, flat_height],
            "trimmed": False,
            "rotated": False,
        },
    }


def psd_artifacts(root):
    """Write the PSD-shaped layer PNGs and one packed record that places them.

    Each layer is its own opaque PNG of its bounds, exactly the shape a PSD
    import produces. The packed record expresses the same placement through the
    atlas contract, so the two paths can be compared pixel-for-pixel and
    pivot-for-pivot.
    """
    psd_dir = os.path.join(root, "psd")
    os.makedirs(psd_dir, exist_ok=True)
    layers = layer_manifest(root)["stacking"]
    items = []
    for layer in layers:
        width, height = layer["size"]
        pixels = paint(width, height, (0, 0, width, height), layer["tint"], layer["alpha"])
        write_png(os.path.join(psd_dir, f"{layer['id']}.png"), width, height, pixels[2])
        offset_x, offset_y = layer["pivot_offset"]
        items.append(
            {
                "asset": f"psd.{layer['id']}",
                "path": f"psd/{layer['id']}.png",
                "size": (width, height),
                "rotated": 0,
                "pivot": (width / 2 - offset_x, offset_y + height / 2),
            }
        )
    cells, width, height = plan_sheet(items)
    sheet = (width, height, blank(width, height))
    for item in items:
        layer_id = item["asset"].split(".", 1)[1]
        image = read_png(os.path.join(psd_dir, f"{layer_id}.png"))
        paste(sheet, image, cells[item["asset"]][0], cells[item["asset"]][1])
    write_png(os.path.join(psd_dir, "layers.png"), width, height, sheet[2])
    with open(os.path.join(psd_dir, "layers.json"), "w") as handle:
        json.dump(
            record_for(items, cells, (width, height), trimmed=False, turned=False, image="layers.png"),
            handle,
            indent=2,
        )
        handle.write("\n")
    return {
        "sheet": {
            "path": "psd/layers.png",
            "record": "psd/layers.json",
            "size": [width, height],
        },
        "images": [
            {"asset": f"psd.{layer['id']}", "path": f"psd/{layer['id']}.png", "size": layer["size"]}
            for layer in layers
        ],
    }


def layer_manifest(root):
    canvas_width, canvas_height = PSD_CANVAS
    layers = []
    for entry in PSD_LAYERS:
        left, top, width, height = entry["bounds"]
        layers.append(
            {
                **entry,
                "pivot_offset": [
                    left + width / 2 - canvas_width / 2,
                    canvas_height / 2 - top - height / 2,
                ],
                "size": [width, height],
            }
        )
    # Painter's order: the first declared layer is drawn first, a hidden layer is
    # dropped by the reader exactly as the audit records, and later layers stack
    # on top of earlier ones.
    visible = [entry for entry in layers if not entry["hidden"]]
    return {
        "canvas": [canvas_width, canvas_height],
        "layers": layers,
        "visible": [entry["id"] for entry in visible],
        "stacking": visible,
        "dropped": [entry["name"] for entry in layers if entry["hidden"]],
    }


def placements(record_path):
    with open(record_path) as handle:
        record = json.load(handle)
    size = record["size"]
    out = {}
    for region in record["regions"]:
        source = region.get("source") or {"width": region["width"], "height": region["height"]}
        turns = (int(region.get("rotated") or 0) // 90) % 4
        trim = region.get("trim") or {
            "x": 0,
            "y": 0,
            "width": source["width"],
            "height": source["height"],
        }
        cell = source_rect_to_cell((source["width"], source["height"]), turns, [
            trim["x"],
            trim["y"],
            trim["width"],
            trim["height"],
        ])
        # `cell` is relative to the untrimmed cell origin in the page.
        visible = [region["x"] + cell[0], region["y"] + cell[1], cell[2], cell[3]]
        if visible[0] < 0 or visible[1] < 0:
            raise SystemExit(f"{record_path}: {region['asset']} leaves the sheet")
        if visible[0] + visible[2] > size["width"] or visible[1] + visible[3] > size["height"]:
            raise SystemExit(f"{record_path}: {region['asset']} leaves the sheet")
        pivot = region.get("pivot") or {
            "x": source["width"] / 2,
            "y": source["height"] / 2,
        }
        out[region["asset"]] = {
            "region": visible,
            "size_px": [float(visible[2]), float(visible[3])],
            "offset_px": [
                source["width"] / 2 - pivot["x"],
                pivot["y"] - source["height"] / 2,
            ],
            "rotation_rad": turns * 90.0 * 3.141592653589793 / 180.0,
            "rotated": turns,
            "trimmed": bool(region.get("trim")),
        }
    return out


def verify(record_path, sheet_path, root):
    with open(record_path) as handle:
        record = json.load(handle)
    sheet = read_png(sheet_path)
    expected = placements(record_path)
    rows = []
    total = 0
    for region in record["regions"]:
        asset = region["asset"]
        placement = expected[asset]
        sampled = crop(sheet, *placement["region"])
        # Undo the packing turn so the sampled page pixels become source pixels.
        turns = (int(region.get("rotated") or 0) // 90) % 4
        sampled = rotate_clockwise(sampled, (4 - turns) % 4)
        source = read_png(os.path.join(root, region.get("path") or f"parts/{asset}.png"))
        trim = region.get("trim") or {
            "x": 0,
            "y": 0,
            "width": source[0],
            "height": source[1],
        }
        reference = crop(source, trim["x"], trim["y"], trim["width"], trim["height"])
        mismatches = differences(sampled, reference)
        total += mismatches
        bounds, opaque = alpha_bounds(reference)
        rows.append(
            {
                "asset": asset,
                "sampled_region": placement["region"],
                "rotation_rad": placement["rotation_rad"],
                "trimmed": placement["trimmed"],
                "mismatched_pixels": mismatches,
                "alpha_bounds": bounds,
                "opaque_pixels": opaque,
            }
        )
    return {"regions": rows, "mismatched_pixels": total}


def metrics(path):
    width, height, pixels = read_png(path)
    bounds, opaque = alpha_bounds((width, height, pixels))
    return {
        "size": [width, height],
        "alpha_bounds": bounds,
        "opaque_pixels": opaque,
        "transparent_pixels": width * height - opaque,
    }


def main(argv):
    if len(argv) < 2:
        raise SystemExit(__doc__)
    command = argv[1]
    if command == "build":
        result = build(argv[2])
        result["psd"] = psd_artifacts(argv[2])
    elif command == "layers":
        result = layer_manifest(argv[2])
    elif command == "placements":
        result = placements(argv[2])
    elif command == "verify":
        result = verify(argv[2], argv[3], argv[4])
    elif command == "metrics":
        result = metrics(argv[2])
    else:
        raise SystemExit(f"unknown subcommand {command}")
    json.dump(result, sys.stdout, sort_keys=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv)
