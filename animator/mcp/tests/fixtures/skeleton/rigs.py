#!/usr/bin/env python3
"""Independent skeleton-editing fixtures and their expected numbers.

Nothing here imports a production module, a browser, a launcher or a model.
The three rig families are authored as plain numbers and composed with this
file's own affine math, so the checked-in standalone checks can compare what the
shipped document store and sampler report against arithmetic they do not share.

Rig families:

* ``rigid`` - four straight, axis-aligned joints, the shape a mechanical limb
  editor produces first;
* ``organic`` - a curved spine with non-uniform scale and one joint that drops
  rotation inheritance, so composition is not a plain product;
* ``asymmetric`` - left and right limbs with different lengths, angles and
  artwork, plus a rotated and non-uniformly scaled head.

Every rig carries image attachments with non-zero pivots, one document clip with
no tracks (the rest pose), and a deterministic lock proposal.

Subcommands print one JSON object on stdout:

    build <dir>                     write the rig documents and one source PNG
    document <rig>                  the whole fixture document
    rest <rig>                      independently composed local and rest worlds
    reparent <rig> <node> <parent>  subtree ids and the worlds a move keeps
    place <rig> <parent> <x> <y> <length>
                                    one new child joint and every world
    edit <rig> <node> <x> <y> <deg> <sx> <sy> <bind>
                                    one joint edit and every world
    mirror <rig> <x|y>              mirrored node records and every world
    pivot <rig> <attachment> <dx> <dy> <deg>
                                    the attachment world after a pivot edit
    bind <rig> <slot> <dx> <dy> <deg> <sx> <sy>
                                    the attachment world a new part binds to
    locks <rig>                     the bones and attachments to lock
"""

import json
import math
import os
import struct
import sys
import zlib

def trs(tx, ty, rotation_rad=0.0, sx=1.0, sy=1.0, shx=0.0, shy=0.0):
    return {
        "translation": {"x": tx, "y": ty},
        "rotation_rad": rotation_rad,
        "scale": {"x": sx, "y": sy},
        "shear": {"x": shx, "y": shy},
    }


def node(node_id, parent, local, length=None, inherit_rotation=True, inherit_scale=True):
    return {
        "id": node_id,
        "name": node_id,
        "parent": parent,
        "rest": local,
        "local": local,
        "length": length,
        "inherit_rotation": inherit_rotation,
        "inherit_scale": inherit_scale,
    }


# --- independent affine math -------------------------------------------------


def matrix(transform):
    """Build T * R * Sh * S exactly as the documented matrix layout says."""
    sin = math.sin(transform["rotation_rad"])
    cos = math.cos(transform["rotation_rad"])
    sx = transform["scale"]["x"]
    sy = transform["scale"]["y"]
    hx = transform["shear"]["x"]
    hy = transform["shear"]["y"]
    return {
        "m11": (cos - sin * hy) * sx,
        "m12": (cos * hx - sin) * sy,
        "m21": (sin + cos * hy) * sx,
        "m22": (sin * hx + cos) * sy,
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


def pivot_matrix(offset, rotation_rad):
    return matrix(trs(offset[0], offset[1], rotation_rad))


def decompose(world):
    """Split a finite affine matrix into the T * R * S parts it came from."""
    scale_x = math.hypot(world["m11"], world["m21"])
    determinant = world["m11"] * world["m22"] - world["m12"] * world["m21"]
    scale_y = determinant / scale_x if scale_x else 1.0
    rotation_rad = math.atan2(world["m21"], world["m11"])
    return rotation_rad, (scale_x, scale_y)


def inherited_frame(parent_world, record):
    if record.get("inherit_rotation", True) and record.get("inherit_scale", True):
        return parent_world
    rotation_rad, scale = decompose(parent_world)
    return matrix(
        trs(
            parent_world["tx"],
            parent_world["ty"],
            0.0 if not record.get("inherit_rotation", True) else rotation_rad,
            1.0 if not record.get("inherit_scale", True) else scale[0],
            1.0 if not record.get("inherit_scale", True) else scale[1],
        )
    )


def compose(parent_world, record, field="local"):
    local = matrix(record[field])
    if parent_world is None:
        return local
    return mul(inherited_frame(parent_world, record), local)


def world_map(nodes, field="local"):
    by_id = {record["id"]: record for record in nodes}
    worlds = {}

    def world_of(node_id):
        if node_id in worlds:
            return worlds[node_id]
        record = by_id[node_id]
        parent = record["parent"]
        value = compose(world_of(parent) if parent is not None else None, record, field)
        worlds[node_id] = value
        return value

    for record in nodes:
        world_of(record["id"])
    return worlds


# --- rig documents -----------------------------------------------------------


def attachment(attachment_id, pivot, size):
    return {
        "id": attachment_id,
        "pivot": {"offset": {"x": pivot[0], "y": pivot[1]}, "rotation_rad": pivot[2]},
        "kind": {
            "kind": "image",
            "asset": "part",
            "region": [0, 0, 8, 8],
            "size": {"x": size[0], "y": size[1]},
        },
    }


RIGS = {
    "rigid": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 1.6),
            node("upper", "root", trs(0.0, 2.0), 1.6),
            node("fore", "upper", trs(1.6, 0.0), 1.2),
            node("hand", "fore", trs(1.2, 0.0), 0.5),
        ],
        "slots": {
            "palm": ("hand", [attachment("palm.art", (0.2, -0.1, 0.3), (1.0, 0.6))]),
            "tip": ("fore", [attachment("tip.art", (-0.15, 0.25, -0.5), (0.5, 0.4))]),
        },
        "locks": {"bones": ["fore"], "attachments": ["tip.art"]},
    },
    "organic": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 0.9),
            node("pelvis", "root", trs(0.0, 0.5, 0.12), 0.8),
            node("spine", "pelvis", trs(0.8, 0.0, -0.3), 0.9),
            node("chest", "spine", trs(0.9, 0.0, 0.25, 1.1, 0.9), 0.7),
            node("neck", "chest", trs(0.7, 0.0, -0.4), 0.4, inherit_rotation=False),
            node("head", "neck", trs(0.4, 0.0, 0.15), 0.5),
        ],
        "slots": {
            "chest": ("chest", [attachment("chest.art", (0.3, 0.2, 0.6), (1.4, 0.9))]),
            "head": ("head", [attachment("head.art", (0.0, -0.3, -0.2), (1.0, 1.0))]),
        },
        "locks": {"bones": ["neck"], "attachments": ["head.art"]},
    },
    "asymmetric": {
        "nodes": [
            node("root", None, trs(0.0, 0.0), 1.0),
            node("hip", "root", trs(0.0, 1.0, 0.05), None),
            node("thigh.L", "hip", trs(-0.25, 0.0, 1.3), 0.9),
            node("shin.L", "thigh.L", trs(0.9, 0.0, -0.5), 0.8),
            node("thigh.R", "hip", trs(0.3, 0.0, 1.15), 1.05),
            node("shin.R", "thigh.R", trs(1.05, 0.0, -0.2), 0.95),
            node("arm.L", "hip", trs(-0.4, 0.1, 2.2), 0.7),
            node("arm.R", "hip", trs(0.45, 0.12, 2.0), 0.75),
            node("head", "hip", trs(0.05, 0.3, 0.05, 1.05, 0.95), 0.5),
        ],
        "slots": {
            "thigh.L": ("thigh.L", [attachment("thigh.L.art", (0.4, 0.05, 0.1), (0.9, 0.5))]),
            "shin.L": ("shin.L", [attachment("shin.L.art", (0.2, 0.1, -0.25), (0.8, 0.45))]),
            "thigh.R": ("thigh.R", [attachment("thigh.R.art", (0.45, -0.05, -0.15), (1.0, 0.55))]),
            "arm.R": ("arm.R", [attachment("arm.R.art", (0.3, 0.1, 1.2), (0.7, 0.4))]),
        },
        "locks": {"bones": ["shin.L", "thigh.R"], "attachments": ["shin.L.art"]},
    },
}


def rig(name):
    if name not in RIGS:
        raise SystemExit("unknown rig %r" % (name,))
    return RIGS[name]


def document(name):
    spec = rig(name)
    slots = []
    skins = []
    for index, (slot_id, (bone, attachments)) in enumerate(spec["slots"].items()):
        slots.append(
            {
                "id": slot_id,
                "name": slot_id,
                "bone": bone,
                "layer": "base",
                "default_attachment": attachments[0]["id"],
                "draw_order": index,
            }
        )
        skins.append({"slot": slot_id, "attachments": attachments})
    return {
        "schema_version": 1,
        "name": "Skeleton editing %s rig" % name,
        "units": {"pixels_per_unit": 1},
        "skeleton": {"nodes": spec["nodes"]},
        "slots": slots,
        "skins": [{"id": "default", "name": "Default", "slots": skins}],
        "default_skin": "default",
        "layers": [{"id": "base", "name": "Base", "visible": True, "locked": False, "mask": None}],
        "masks": [],
        "constraints": [],
        "poses": [],
        "clips": [
            {
                "id": "hold",
                "name": "Hold",
                "duration_s": 1,
                "looping": False,
                "mask": None,
                "transform_tracks": [],
                "attachment_tracks": [],
                "draw_order_tracks": [],
                "events": [],
            }
        ],
        "textures": {"part": "parts/part.png"},
    }


def attachment_of(attachment_id):
    for name, spec in RIGS.items():
        for slot_id, (bone, attachments) in spec["slots"].items():
            for item in attachments:
                if item["id"] == attachment_id:
                    return {
                        "rig": name,
                        "slot": slot_id,
                        "bone": bone,
                        "pivot": item["pivot"],
                        "size": item["kind"]["size"],
                    }
    raise SystemExit("unknown attachment %r" % (attachment_id,))



def rest(name):
    spec = rig(name)
    local_worlds = world_map(spec["nodes"])
    rest_worlds = world_map(spec["nodes"], field="rest")
    attachments = {}
    for slot_id, (bone, items) in spec["slots"].items():
        for item in items:
            pivot = item["pivot"]
            attachments[item["id"]] = {
                "slot": slot_id,
                "bone": bone,
                "pivot": pivot,
                "size": item["kind"]["size"],
                "world": mul(
                    local_worlds[bone],
                    pivot_matrix(
                        (pivot["offset"]["x"], pivot["offset"]["y"]), pivot["rotation_rad"]
                    ),
                ),
                "rest_world": mul(
                    rest_worlds[bone],
                    pivot_matrix(
                        (pivot["offset"]["x"], pivot["offset"]["y"]), pivot["rotation_rad"]
                    ),
                ),
            }
    return {"local": local_worlds, "rest": rest_worlds, "attachments": attachments}


def descendants(nodes, root_id):
    children = {}
    for record in nodes:
        children.setdefault(record["parent"], []).append(record["id"])
    ordered = []
    stack = [root_id]
    while stack:
        current = stack.pop()
        ordered.append(current)
        stack.extend(children.get(current, []))
    return ordered


def reparent(name, node_id, parent_id):
    spec = rig(name)
    ids = {record["id"] for record in spec["nodes"]}
    if node_id not in ids:
        raise SystemExit("unknown node %r" % (node_id,))
    if parent_id not in (None, *ids):
        raise SystemExit("unknown parent %r" % (parent_id,))
    moved = descendants(spec["nodes"], node_id)
    original = world_map(spec["nodes"])
    return {"moved": moved, "worlds": {item: original[item] for item in moved}}


def place(name, parent_id, x, y, length):
    spec = rig(name)
    if parent_id not in {record["id"] for record in spec["nodes"]}:
        raise SystemExit("unknown parent %r" % (parent_id,))
    local = trs(x, y)
    child = node("joint_placed", parent_id, local, length)
    nodes = spec["nodes"] + [child]
    worlds = world_map(nodes)
    return {"node": child, "worlds": worlds}


def edit(name, node_id, x, y, degrees, sx, sy, bind):
    spec = rig(name)
    target = next((record for record in spec["nodes"] if record["id"] == node_id), None)
    if target is None:
        raise SystemExit("unknown node %r" % (node_id,))
    local = trs(x, y, degrees * math.pi / 180.0, sx, sy)
    updated = dict(target)
    updated["local"] = local
    if bind:
        updated["rest"] = local
    nodes = [updated if record["id"] == node_id else record for record in spec["nodes"]]
    return {"node": updated, "local": world_map(nodes), "rest": world_map(nodes, "rest")}


def mirror(name, axis):
    if axis not in ("x", "y"):
        raise SystemExit("axis must be x or y")
    spec = rig(name)
    worlds = world_map(spec["nodes"])
    collapsed = {
        record["id"]
        for record in spec["nodes"]
        for world in [worlds[record["id"]]]
        if world["m11"] == 0.0 and world["m21"] == 0.0
    }
    records = []
    for record in spec["nodes"]:
        parent = record["parent"]
        inherit_rotation = record.get("inherit_rotation", True)
        inherit_scale = record.get("inherit_scale", True)
        # A root is its own reference frame; only a parented node can follow a
        # reflected parent instead of taking its own local reflection.
        if parent is not None and inherit_rotation and inherit_scale:
            records.append(dict(record))
            continue
        x = -1.0 if axis == "x" else 1.0
        y = -x
        if parent is not None and parent not in collapsed:
            if inherit_rotation:
                x, y = 1.0, -1.0
            elif inherit_scale:
                y = -y
        if x == 1.0 and y == 1.0:
            records.append(dict(record))
            continue
        local = record["local"]
        mirrored = {
            "translation": {"x": x * local["translation"]["x"], "y": y * local["translation"]["y"]},
            "rotation_rad": x * y * local["rotation_rad"],
            "scale": {"x": x * local["scale"]["x"], "y": y * local["scale"]["y"]},
            "shear": {
                "x": x * y * local.get("shear", {}).get("x", 0.0),
                "y": x * y * local.get("shear", {}).get("y", 0.0),
            },
        }
        updated = dict(record)
        updated["local"] = mirrored
        records.append(updated)
    return {"nodes": records, "worlds": world_map(records)}


def pivot(name, attachment_id, dx, dy, degrees):
    spec = rig(name)
    found = attachment_of(attachment_id)
    if found["rig"] != name:
        raise SystemExit("attachment %r is not on rig %r" % (attachment_id, name))
    worlds = world_map(spec["nodes"])
    attachment_world = mul(
        worlds[found["bone"]],
        pivot_matrix((dx, dy), degrees * math.pi / 180.0),
    )
    return {
        "slot": found["slot"],
        "bone": found["bone"],
        "node_worlds": worlds,
        "attachment_world": attachment_world,
        "pivot": {"offset": {"x": dx, "y": dy}, "rotation_rad": degrees * math.pi / 180.0},
    }


def bind(name, slot_id, dx, dy, degrees, sx, sy):
    spec = rig(name)
    entry = next((item for item in document(name)["slots"] if item["id"] == slot_id), None)
    if entry is None:
        raise SystemExit("unknown slot %r" % (slot_id,))
    worlds = world_map(spec["nodes"])
    attachment_world = mul(
        worlds[entry["bone"]],
        pivot_matrix((dx, dy), degrees * math.pi / 180.0),
    )
    return {
        "slot": slot_id,
        "bone": entry["bone"],
        "node_worlds": worlds,
        "attachment_world": attachment_world,
        "pivot": {"offset": {"x": dx, "y": dy}, "rotation_rad": degrees * math.pi / 180.0},
        "size": {"x": sx, "y": sy},
    }


# --- fixture files -----------------------------------------------------------


def _chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path, size=8, rgba=(90, 140, 200, 255)):
    rows = b"".join(b"\x00" + bytes(rgba) * size for _ in range(size))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    body = _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(rows, 9)) + _chunk(b"IEND", b"")
    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n" + body)


def build(directory):
    os.makedirs(directory, exist_ok=True)
    os.makedirs(os.path.join(directory, "parts"), exist_ok=True)
    write_png(os.path.join(directory, "parts", "part.png"))
    for name in RIGS:
        with open(os.path.join(directory, "%s.json" % name), "w", encoding="utf-8") as handle:
            json.dump(document(name), handle, indent=2)
            handle.write("\n")
    return {
        "rigs": list(RIGS),
        "documents": {"%s.json" % name: name for name in RIGS},
        "clip": "hold",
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
    if command == "reparent":
        return reparent(rest_args[0], rest_args[1], None if rest_args[2] == "null" else rest_args[2])
    if command == "place":
        return place(rest_args[0], rest_args[1], float(rest_args[2]), float(rest_args[3]), float(rest_args[4]))
    if command == "edit":
        return edit(
            rest_args[0],
            rest_args[1],
            float(rest_args[2]),
            float(rest_args[3]),
            float(rest_args[4]),
            float(rest_args[5]),
            float(rest_args[6]),
            rest_args[7] == "1",
        )
    if command == "mirror":
        return mirror(rest_args[0], rest_args[1])
    if command == "pivot":
        return pivot(
            rest_args[0],
            rest_args[1],
            float(rest_args[2]),
            float(rest_args[3]),
            float(rest_args[4]),
        )
    if command == "bind":
        return bind(
            rest_args[0],
            rest_args[1],
            float(rest_args[2]),
            float(rest_args[3]),
            float(rest_args[4]),
            float(rest_args[5]),
            float(rest_args[6]),
        )
    if command == "locks":
        return rig(rest_args[0])["locks"]
    raise SystemExit("unknown command %r" % (command,))


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:])))
