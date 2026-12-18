import type { BonePath, PathDeformKey, Vec2, WeightedPath } from "../session/types";
import type { Handle } from "./pose";
import { offsetMap, restPoints, withOffset } from "../pathDeform.ts";

// Keep the authored segments intact, including an implicit closing line.
export function pathOverlay(id: string, constraint: BonePath, screen: (p: Vec2) => Vec2,
  moving?: string, draft?: Vec2) {
  const items: Handle[] = [];
  const path = constraint.path;
  function handle(key: string, point: Vec2, update: (p: Vec2) => BonePath["path"], link?: Vec2) {
    items.push({ id: key, kind: link ? "control" : "anchor", point, link,
      label: `Path ${key} (all clips)`,
      command: p => ({ type: "update_constraint", id, kind: { ...constraint, path: update(p) } }),
    });
    return moving === key && draft ? draft : point;
  }
  function xy(point: Vec2) {
    const { x, y } = screen(point);
    return `${x} ${y}`;
  }
  let previous = handle("start", path.start, start => ({ ...path, start }));
  let curve = `M${xy(previous)}`;
  path.segments.forEach((segment, i) => {
    function vertex(field: "to" | "control1" | "control2", point: Vec2, link?: Vec2) {
      return handle(`${i + 1} ${field}`, point, p => ({ ...path,
        segments: path.segments.map((s, j) => j === i ? { ...s, [field]: p } : s),
      }), link);
    }
    const end = vertex("to", segment.to);
    if (segment.kind === "cubic") {
      const a = vertex("control1", segment.control1, previous);
      const b = vertex("control2", segment.control2, end);
      curve += ` C${xy(a)} ${xy(b)} ${xy(end)}`;
    } else curve += ` L${xy(end)}`;
    previous = end;
  });
  return { items, curve: curve + (path.closed ? " Z" : "") };
}

/**
 * Draggable knots and handles of one keyed path deformation.
 *
 * Each grip sits on the deformed point the playhead samples and writes that
 * point's displacement into the key at the exact authoring time. The command
 * carries the key's whole sparse offset list, so moving one knot or handle is
 * one revision and one undo step, and points the key does not mention keep
 * their zero offset instead of being dropped.
 */
export function deformOverlay(
  clip: string,
  id: string,
  constraint: BonePath | WeightedPath,
  time_s: number,
  key: PathDeformKey | undefined,
) {
  const items: Handle[] = [];
  const rest = restPoints(constraint);
  const current = offsetMap(key);
  rest.forEach((point, index) => {
    const offset = current.get(index) ?? { x: 0, y: 0 };
    const live = { x: point.x + offset.x, y: point.y + offset.y };
    const handle = `deform:${index}`;
    items.push({
      id: handle,
      kind: "point",
      point: live,
      label: `Path point ${index} deformation at ${time_s} s`,
      command: (p) => ({
        type: "set_path_deform_key",
        clip,
        constraint: id,
        time_s,
        offsets: withOffset(key, index, point, p),
        interpolation: key?.interpolation,
      }),
    });
  });
  return { items };
}
