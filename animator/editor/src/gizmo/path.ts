import type { BonePath, Vec2 } from "../session/types";
import type { Handle } from "./pose";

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
