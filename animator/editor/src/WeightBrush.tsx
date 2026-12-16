import { useEffect, useRef, useState } from "react";
import { influenceColor } from "./influence";
import { weightStroke, type Brush } from "./weightStroke";

export function WeightBrush({ brush, x, y, scale }: {
  brush: Brush; x: number; y: number; scale: number;
}) {
  const active = useRef<{ id: number; stroke: ReturnType<typeof weightStroke> } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number }>();
  function cancel() {
    active.current = null;
    setCursor(undefined);
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  function move(e: React.PointerEvent<SVGSVGElement>) {
    if (active.current && active.current.id !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    setCursor({ x: px, y: py });
    active.current?.stroke.sweep({ x: (px - rect.width / 2 - x) / scale, y: -(py - rect.height / 2 - y) / scale });
  }
  const draft = active.current?.stroke;
  return <svg className="weightBrush" aria-label="Weight brush"
    onPointerDown={e => {
      if (e.button !== 0 || e.altKey || active.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      active.current = { id: e.pointerId, stroke: weightStroke({ ...brush, radius: brush.radius / scale }) };
      move(e);
    }}
    onPointerMove={move}
    onPointerLeave={() => { if (!active.current) setCursor(undefined); }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onPointerUp={e => {
      if (active.current?.id !== e.pointerId) return;
      move(e);
      const { command } = active.current.stroke;
      cancel();
      if (command.vertices.length) brush.commit(command);
    }}>
    {draft?.command.vertices.map((index, i) => {
      const point = brush.mesh.positions[index];
      return <circle key={index} cx="50%" cy="50%" r={5} stroke="#10141b"
        transform={`translate(${x + point.x * scale} ${y - point.y * scale})`}
        fill={`#${influenceColor(draft.weights[i]).toString(16).padStart(6, "0")}`} />;
    })}
    {cursor && <circle cx={cursor.x} cy={cursor.y} r={brush.radius} stroke="white"
      fill={brush.delta > 0 ? "#56ffc42b" : "#ff56742b"} />}
  </svg>;
}
