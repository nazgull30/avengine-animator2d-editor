#!/usr/bin/env python3
"""Reusable three-archetype authoring fixtures for the acceptance pair.

One brief is handed to three rigs so biped, nonhuman and mechanical authoring
are exercised on the same operations instead of on one humanoid only:

* ``biped`` - a humanoid with hips, spine, chest, neck, head, two arms and two
  legs;
* ``nonhuman`` - a quadruped with a body, neck, head, tail and four two-bone
  legs, so no human limb is assumed;
* ``mechanical`` - a rigid hydraulic arm with a base, column, boom, elbow,
  wrist and two claw fingers.

Everything here is authored as plain numbers and composed with this file's own
affine math, so the checks compare what the shipped document store and sampler
report against arithmetic they do not share. Nothing imports a production
module, a browser or a model, and nothing is written outside the directory the
caller names.

Each project carries:

* one rest clip with no tracks (``hold``) and one authored clip (``swing``)
  whose keys move the rig's own moving bone;
* two art slots, each with two attachments that sample the *same* pixels two
  ways: an individual 8x8 PNG and a packed 24x8 page whose region starts at a
  non-zero offset. Switching the slot's default attachment therefore has to
  render identical pixels;
* one locked bone and one locked attachment, so a lock refusal and the
  browser's lock state are real document state.

Subcommands print one JSON object on stdout:

    build <dir>          write <dir>/<rig>/animator.ron, parts and expected.json
    document <rig>       the whole fixture document
    rest <rig>           independently composed rest worlds
    motion <rig> <time>  independently composed worlds with the swing keys applied
"""

import json
import math
import os
import shutil
import struct
import sys
import zlib

ARCHETYPES = ("biped", "nonhuman", "mechanical")

# --- independent affine math -------------------------------------------------


def trs(tx, ty, rotation_rad=0.0, sx=1.0, sy=1.0):
    return {
        "translation": {"x": tx, "y": ty},
        "rotation_rad": rotation_rad,
        "scale": {"x": sx, "y": sy},
    }


def matrix(transform):
    sin = math.sin(transform["rotation_rad"])
    cos = math.cos(transform["rotation_rad"])
    sx = transform["scale"]["x"]
    sy = transform["scale"]["y"]
    return {
        "m11": cos * sx,
        "m12": -sin * sy,
        "m21": sin * sx,
        "m22": cos * sy,
        "tx": transform["translation"]["x"],
        "ty": transform["translation"]["y"],
    }


def mul(left, right):
    return {
        "m11": left["m11"] * right["m11"] + left["m12"] * right["m21"],
        "m12": left["m11"] * right["m12"] + left["m12"] * right["m22"],
        "m21": left["m21"] * right["m11"] + left["m22"] * right["m21"],
        "m22": left["m21"] * right["m12"] + left["m22"] * right["m22"],
        "tx": left["m11"] * right["tx"] + left["m12"] * right["ty"] + left["tx"],
        "ty": left["m21"] * right["tx"] + left["m22"] * right["ty"] + left["ty"],
    }


def world_map(nodes, transform_of):
    by_id = {record["id"]: record for record in nodes}
    worlds = {}

    def world_of(node_id):
        if node_id in worlds:
            return worlds[node_id]
        record = by_id[node_id]
        parent = record["parent"]
        frame = world_of(parent) if parent is not None else None
        local = matrix(transform_of(record))
        worlds[node_id] = local if frame is None else mul(frame, local)
        return worlds[node_id]

    for record in nodes:
        world_of(record["id"])
    return worlds


# --- archetypes --------------------------------------------------------------


def node(node_id, parent, local, length=None):
    return {
        "id": node_id,
        "name": node_id,
        "parent": parent,
        "rest": local,
        "local": local,
        "length": length,
    }


HALF_PI = math.pi / 2.0


RIGS = {
    # A humanoid: one spine chain, two arms and two legs.
    "biped": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 6.0),
            node("hips", "root", trs(0.0, 0.0), 8.0),
            node("spine", "hips", trs(0.0, 8.0), 8.0),
            node("chest", "spine", trs(0.0, 8.0), 10.0),
            node("neck", "chest", trs(0.0, 10.0), 4.0),
            node("head", "neck", trs(0.0, 4.0), 8.0),
            node("upper_arm_l", "chest", trs(-3.0, 8.0, -2.2), 8.0),
            node("forearm_l", "upper_arm_l", trs(8.0, 0.0, -0.5), 7.0),
            node("upper_arm_r", "chest", trs(3.0, 8.0, 2.2), 8.0),
            node("forearm_r", "upper_arm_r", trs(8.0, 0.0, 0.5), 7.0),
            node("thigh_l", "hips", trs(-3.0, -1.0, -HALF_PI), 9.0),
            node("shin_l", "thigh_l", trs(9.0, 0.0, 0.2), 9.0),
            node("thigh_r", "hips", trs(3.0, -1.0, -HALF_PI), 9.0),
            node("shin_r", "thigh_r", trs(9.0, 0.0, -0.2), 9.0),
        ],
        "moving": "spine",
        "armor_on": "chest",
        "trim_on": "head",
        "locked_bone": "forearm_l",
    },
    # A quadruped: a horizontal body, one neck, a tail and four two-bone legs.
    "nonhuman": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 4.0),
            node("body", "root", trs(0.0, 10.0), 24.0),
            node("neck", "body", trs(24.0, 2.0, 0.5), 10.0),
            node("head", "neck", trs(10.0, 0.0, -0.3), 8.0),
            node("tail", "body", trs(0.0, 0.0, 2.7), 12.0),
            node("front_upper_l", "body", trs(18.0, 4.0, -1.4), 8.0),
            node("front_lower_l", "front_upper_l", trs(8.0, 0.0, 0.6), 7.0),
            node("front_upper_r", "body", trs(18.0, -4.0, -1.4), 8.0),
            node("front_lower_r", "front_upper_r", trs(8.0, 0.0, 0.6), 7.0),
            node("back_upper_l", "body", trs(5.0, 4.0, -1.5), 8.0),
            node("back_lower_l", "back_upper_l", trs(8.0, 0.0, -0.5), 7.0),
            node("back_upper_r", "body", trs(5.0, -4.0, -1.5), 8.0),
            node("back_lower_r", "back_upper_r", trs(8.0, 0.0, -0.5), 7.0),
        ],
        "moving": "neck",
        "armor_on": "body",
        "trim_on": "head",
        "locked_bone": "tail",
    },
    # A rigid hydraulic arm: base, column, boom, elbow, wrist and two fingers.
    "mechanical": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 4.0),
            node("base", "root", trs(0.0, 0.0, 0.2), 8.0),
            node("column", "base", trs(8.0, 0.0, 0.8), 18.0),
            node("boom", "column", trs(18.0, 0.0, -0.6), 16.0),
            node("elbow", "boom", trs(16.0, 0.0, 1.1), 10.0),
            node("wrist", "elbow", trs(10.0, 0.0, -0.4), 6.0),
            node("claw_l", "wrist", trs(6.0, 0.0, 0.35), 5.0),
            node("claw_r", "wrist", trs(6.0, 0.0, -0.35), 5.0),
        ],
        "moving": "column",
        "armor_on": "base",
        "trim_on": "boom",
        "locked_bone": "elbow",
    },
}

# Art: every tile is 8x8 solid pixels. The first two tiles are the two rig
# slots; the third stays unused so a region mistake lands on a visible colour.
TILES = {
    "armor": (198, 72, 72, 255),
    "trim": (72, 128, 214, 255),
    "spare": (86, 190, 104, 255),
}
TILE_SIZE = 8
PAGE_WIDTH = TILE_SIZE * len(TILES)
TILE_ORDER = ("armor", "trim", "spare")
CLIPS = (
    {"id": "hold", "name": "Hold", "duration_s": 1.0, "looping": False, "keys": []},
    {
        "id": "swing",
        "name": "Swing",
        "duration_s": 1.0,
        "looping": True,
        "keys": [(0.0, 0.0), (0.5, 0.35), (1.0, 0.0)],
    },
)


def rig(name):
    if name not in RIGS:
        raise SystemExit("unknown archetype %r" % (name,))
    return RIGS[name]


def slot_ids(name):
    return ("armor", "trim")


def pivot(offset, rotation_rad=0.0):
    return {"offset": {"x": offset[0], "y": offset[1]}, "rotation_rad": rotation_rad}


def attachment(attachment_id, kind, pivot_value, size):
    return {
        "id": attachment_id,
        "pivot": pivot_value,
        "kind": dict(kind, size={"x": size[0], "y": size[1]}),
    }


def attachments_of(name):
    spec = rig(name)
    rows = []
    for index, slot in enumerate(slot_ids(name)):
        bone = spec["armor_on"] if slot == "armor" else spec["trim_on"]
        pivot_value = pivot((TILE_SIZE / 2.0, -TILE_SIZE / 2.0), 0.15 if index else -0.1)
        rows.append(
            {
                "slot": slot,
                "bone": bone,
                "attachment": attachment(
                    "%s.individual" % slot,
                    {"kind": "image", "asset": slot, "region": [0, 0, TILE_SIZE, TILE_SIZE]},
                    pivot_value,
                    (TILE_SIZE, TILE_SIZE),
                ),
            }
        )
        offset = TILE_ORDER.index(slot) * TILE_SIZE
        rows.append(
            {
                "slot": slot,
                "bone": bone,
                "attachment": attachment(
                    "%s.packed" % slot,
                    {
                        "kind": "image",
                        "asset": "page",
                        "region": [offset, 0, TILE_SIZE, TILE_SIZE],
                    },
                    pivot_value,
                    (TILE_SIZE, TILE_SIZE),
                ),
            }
        )
    return rows


def document(name, variant="individual"):
    spec = rig(name)
    rows = attachments_of(name)
    moving = spec["moving"]
    return {
        "schema_version": 1,
        "name": "%s acceptance rig" % name.capitalize(),
        "units": {"pixels_per_unit": 1.0},
        "skeleton": {"nodes": spec["nodes"]},
        "slots": [
            {
                "id": slot,
                "name": slot.capitalize(),
                "bone": spec["armor_on"] if slot == "armor" else spec["trim_on"],
                "layer": "base",
                "default_attachment": "%s.%s" % (slot, variant),
                "draw_order": index,
            }
            for index, slot in enumerate(slot_ids(name))
        ],
        "skins": [
            {
                "id": "default",
                "name": "Default",
                "slots": [
                    {
                        "slot": slot,
                        "attachments": [
                            row["attachment"] for row in rows if row["slot"] == slot
                        ],
                    }
                    for slot in slot_ids(name)
                ],
            }
        ],
        "default_skin": "default",
        "layers": [{"id": "base", "name": "Base", "visible": True, "locked": False, "mask": None}],
        "masks": [],
        "constraints": [],
        "poses": [],
        "clips": [
            {
                "id": clip["id"],
                "name": clip["name"],
                "duration_s": clip["duration_s"],
                "looping": clip["looping"],
                "mask": None,
                "transform_tracks": (
                    [
                        {
                            "node": moving,
                            "translation": [],
                            "rotation": [
                                {"time_s": time_s, "value": value} for time_s, value in clip["keys"]
                            ],
                            "scale": [],
                        }
                    ]
                    if clip["keys"]
                    else []
                ),
                "attachment_tracks": [],
                "draw_order_tracks": [],
                "events": [],
            }
            for clip in CLIPS
        ],
        "textures": {"armor": "parts/armor.png", "trim": "parts/trim.png", "page": "parts/page.png"},
        "locked_bones": [spec["locked_bone"]],
        "locked_attachments": ["trim.individual"],
    }


# --- independent readings ----------------------------------------------------


def swing_rotation(name, time_s):
    spec = rig(name)
    for clip in CLIPS:
        if clip["id"] != "swing":
            continue
        keys = clip["keys"]
        for index in range(len(keys) - 1):
            (start_s, start_value), (end_s, end_value) = keys[index], keys[index + 1]
            if start_s <= time_s <= end_s:
                if end_s == start_s:
                    return end_value
                ratio = (time_s - start_s) / (end_s - start_s)
                return start_value + (end_value - start_value) * ratio
    raise SystemExit("time %r is outside the swing clip" % (time_s,))


def rest(name):
    spec = rig(name)
    return {
        "local": world_map(spec["nodes"], lambda record: record["local"]),
        "rest": world_map(spec["nodes"], lambda record: record["rest"]),
    }


def motion(name, time_s):
    """Worlds at `time_s` with the swing clip's rotation keys applied."""
    spec = rig(name)
    moving = spec["moving"]
    value = swing_rotation(name, time_s)

    def transform_of(record):
        local = dict(record["local"])
        if record["id"] == moving:
            local = dict(local, rotation_rad=value)
        return local

    return {"time_s": time_s, "moving": moving, "moving_value_rad": value, "worlds": world_map(spec["nodes"], transform_of)}


def tiles():
    return {
        name: {
            "rgba": list(rgba),
            "size": TILE_SIZE,
            "page_offset": [TILE_ORDER.index(name) * TILE_SIZE, 0],
        }
        for name, rgba in TILES.items()
    }


def expected(name):
    spec = rig(name)
    reading = rest(name)
    return {
        "archetype": name,
        "hierarchy": [[record["id"], record["parent"]] for record in spec["nodes"]],
        "moving": spec["moving"],
        "locked_bones": document(name)["locked_bones"],
        "locked_attachments": document(name)["locked_attachments"],
        "local": reading["local"],
        "rest": reading["rest"],
        "motion": {str(time_s): motion(name, time_s) for time_s in (0.0, 0.25, 0.5, 1.0)},
        "tiles": tiles(),
        "slots": {
            slot: {
                "bone": spec["armor_on"] if slot == "armor" else spec["trim_on"],
                "individual": "%s.individual" % slot,
                "packed": "%s.packed" % slot,
                "page_offset": tiles()[slot]["page_offset"],
            }
            for slot in slot_ids(name)
        },
        "clips": [clip["id"] for clip in CLIPS],
        "textures": document(name)["textures"],
        "variants": {
            "individual": {"defaults": {slot: "%s.individual" % slot for slot in slot_ids(name)}},
            "packed": {"defaults": {slot: "%s.packed" % slot for slot in slot_ids(name)}},
        },
    }


# --- RON encoding ------------------------------------------------------------

NON_FINITE = {float("inf"): "inf", float("-inf"): "-inf"}


def ron_number(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if value != value:
        return "NaN"
    if value in NON_FINITE:
        return NON_FINITE[value]
    text = repr(float(value))
    return text if "." in text or "e" in text else text + ".0"


# Keys the schema types as `Option`, so a value other than `None` is wrapped.
OPTION_KEYS = frozenset(
    {"parent", "length", "mask", "default_attachment", "region", "dark_tint", "time_map"}
)


MAP_KEYS = frozenset({"textures"})


def ron_value(value, indent, in_option=False):
    pad = "    " * indent
    inner_pad = "    " * (indent + 1)
    if value is None:
        return "None"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return ron_number(value)
    if isinstance(value, str):
        return json.dumps(value)
    if isinstance(value, list):
        if not value:
            return "[]"
        rows = [inner_pad + ron_value(item, indent + 1) + "," for item in value]
        return "[\n" + "\n".join(rows) + "\n" + pad + "]"
    if isinstance(value, dict):
        if not value:
            return "()"
        rows = []
        for key, item in value.items():
            if key in MAP_KEYS:
                entries = [
                    inner_pad + "    " + json.dumps(name) + ": " + ron_value(entry, indent + 2) + ","
                    for name, entry in item.items()
                ]
                encoded = "{\n" + "\n".join(entries) + "\n" + inner_pad + "}"
            else:
                encoded = ron_value(
                    item, indent + 1 + (1 if key in OPTION_KEYS and item is not None else 0)
                )
                if key in OPTION_KEYS and item is not None:
                    encoded = "Some(\n" + "    " * (indent + 2) + encoded + "\n" + inner_pad + ")"
            rows.append(inner_pad + "%s: %s," % (key, encoded))
        return "(\n" + "\n".join(rows) + "\n" + pad + ")"
    raise SystemExit("cannot encode %r" % (type(value),))


def ron_document(name, variant="individual"):
    return ron_value(document(name, variant), 0) + "\n"


# --- pixels ------------------------------------------------------------------


def chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path, width, height, pixels):
    rows = b"".join(
        b"\x00" + b"".join(bytes(pixels[(x, y)]) for x in range(width))
        for y in range(height)
    )
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    body = chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n" + body)


def write_art(directory):
    os.makedirs(directory, exist_ok=True)
    for name in ("armor", "trim"):
        rgba = TILES[name]
        write_png(
            os.path.join(directory, "%s.png" % name),
            TILE_SIZE,
            TILE_SIZE,
            {(x, y): rgba for x in range(TILE_SIZE) for y in range(TILE_SIZE)},
        )
    page = {}
    for tile, rgba in TILES.items():
        offset = TILE_ORDER.index(tile) * TILE_SIZE
        for x in range(TILE_SIZE):
            for y in range(TILE_SIZE):
                page[(offset + x, y)] = rgba
    write_png(os.path.join(directory, "page.png"), PAGE_WIDTH, TILE_SIZE, page)


# --- commands ----------------------------------------------------------------


def build(directory):
    os.makedirs(directory, exist_ok=True)
    write_art(os.path.join(directory, "parts"))
    readings = {}
    for name in ARCHETYPES:
        for variant in ("individual", "packed"):
            folder = name if variant == "individual" else "%s-%s" % (name, variant)
            root = os.path.join(directory, folder)
            os.makedirs(root, exist_ok=True)
            with open(os.path.join(root, "animator.ron"), "w", encoding="utf-8") as handle:
                handle.write(ron_document(name, variant))
            parts = os.path.join(root, "parts")
            if os.path.isdir(parts):
                shutil.rmtree(parts)
            shutil.copytree(os.path.join(directory, "parts"), parts)
        readings[name] = expected(name)
    with open(os.path.join(directory, "expected.json"), "w", encoding="utf-8") as handle:
        json.dump(readings, handle, indent=2, sort_keys=True)
        handle.write("\n")
    return {
        "archetypes": list(ARCHETYPES),
        "documents": {
            "%s/animator.ron" % name: {"archetype": name, "variant": "individual"}
            for name in ARCHETYPES
        }
        | {
            "%s-packed/animator.ron" % name: {"archetype": name, "variant": "packed"}
            for name in ARCHETYPES
        },
        "clips": [clip["id"] for clip in CLIPS],
        "skin": "default",
    }


def main(argv):
    if not argv:
        raise SystemExit(__doc__)
    command, rest_args = argv[0], argv[1:]
    if command == "build":
        return build(rest_args[0])
    if command == "document":
        return document(rest_args[0])
    if command == "rest":
        return rest(rest_args[0])
    if command == "motion":
        return motion(rest_args[0], float(rest_args[1]))
    raise SystemExit("unknown command %r" % (command,))


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:])))
