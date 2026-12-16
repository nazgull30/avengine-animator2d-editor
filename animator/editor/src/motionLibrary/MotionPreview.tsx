import { useEffect, useState } from "react";
import { imageHeaderPixels } from "../imageHeader";
import { createAnimatorSession, type AnimatorSession } from "../session";
import type { Sample } from "../session/types";
import type { MotionSource } from "./catalog";

async function artwork(
  load: NonNullable<MotionSource["texture"]>,
  textures: Record<string, string>,
  assets: Set<string>,
  signal: AbortSignal,
) {
  const urls = new Map<string, HTMLImageElement>();
  await Promise.all(
    [...assets].map(async (id) => {
      if (!Object.hasOwn(textures, id)) return;
      const source = await load(id, textures[id]);
      if (!source || signal.aborted) return;
      if (typeof source !== "string") {
        // Bound untrusted ZIP bytes before the browser decodes them. Missing or
        // invalid art falls back to joints, like an absent texture.
        const header = new Uint8Array(await source.slice(0, 30).arrayBuffer());
        try {
          imageHeaderPixels(header);
        } catch {
          return;
        }
      }
      const url =
        typeof source === "string" ? source : URL.createObjectURL(source);
      if (typeof source !== "string")
        signal.addEventListener("abort", () => URL.revokeObjectURL(url), {
          once: true,
        });
      const image = new Image();
      image.src = url;
      await image.decode();
      urls.set(id, image);
    }),
  );
  return urls.size === assets.size ? urls : undefined;
}

function sprites(sample: Sample) {
  const visible = new Set(
    sample.slots.filter((s) => s.visible).map((s) => s.id),
  );
  return sample.drawables.flatMap(({ slot, kind, attachment_world: m }) =>
    visible.has(slot) && kind.kind === "image"
      ? [
          {
            m,
            width: kind.size.x,
            height: kind.size.y,
            asset: kind.asset,
            region: kind.region,
          },
        ]
      : [],
  );
}

// One union for the entire loop keeps jumps and root motion in stage space.
function fit(samples: Sample[], art: boolean) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  function include(x: number, y: number) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  for (const sample of samples) {
    if (!art) {
      for (const { world } of sample.nodes) include(world.tx, -world.ty);
    } else
      for (const { m, width, height } of sprites(sample)) {
        const dx = (Math.abs(m.m11 * width) + Math.abs(m.m12 * height)) / 2;
        const dy = (Math.abs(m.m21 * width) + Math.abs(m.m22 * height)) / 2;
        include(m.tx - dx, -m.ty - dy);
        include(m.tx + dx, -m.ty + dy);
      }
  }
  const padding = Math.max(right - left, bottom - top, 1) * 0.09;
  return `${left - padding} ${top - padding} ${right - left + 2 * padding} ${bottom - top + 2 * padding}`;
}

type Frame = {
  sample: Sample;
  parents: Map<string, string | null>;
  images?: Map<string, HTMLImageElement>;
  box: string;
};

export function MotionPreview({ motion }: { motion: MotionSource }) {
  const [frame, show] = useState<Frame>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let stopped = false,
      request = 0;
    let session: AnimatorSession | undefined;
    function dispose() {
      stopped = true;
      cancelAnimationFrame(request);
      session?.dispose();
      session = undefined;
    }
    function error() {
      if (!stopped) fail(true);
      dispose();
    }
    async function start() {
      const ron = await motion.read();
      if (stopped) return;
      const scratch = await createAnimatorSession();
      if (stopped) {
        scratch.dispose();
        return;
      }
      session = scratch;
      scratch.loadRon(ron);
      const doc = scratch.snapshot().document;
      const clip = motion.clipId
        ? doc.clips.find((c) => c.id === motion.clipId)
        : doc.clips[0];
      if (!clip || !doc.skeleton.nodes.length) throw Error("No preview");
      const sample = (time_s: number) =>
        scratch.sample({
          clip: clip.id,
          pose: null,
          skin: doc.default_skin,
          time_s,
        });
      const duration = clip.duration_s;
      const poses = Array.from({ length: 25 }, (_, i) =>
        sample((duration * i) / 24),
      );
      const assets = new Set(
        poses.flatMap((s) => sprites(s).map((part) => part.asset)),
      );
      const images =
        motion.texture && assets.size
          ? await artwork(
              motion.texture,
              doc.textures ?? {},
              assets,
              controller.signal,
            ).catch(() => undefined)
          : undefined;
      if (stopped) return;
      const parents = new Map(doc.skeleton.nodes.map((n) => [n.id, n.parent]));
      const box = fit(poses, !!images);
      const start = performance.now();
      let previous = -Infinity;
      function draw(now: number) {
        if (stopped) return;
        try {
          if (now - previous >= 1000 / 30 || reduced.matches) {
            previous = now;
            const time =
              duration && !reduced.matches
                ? ((now - start) / 1000) % duration
                : 0;
            show({ sample: sample(time), images, box, parents });
          }
          if (!reduced.matches && duration)
            request = requestAnimationFrame(draw);
        } catch {
          error();
        }
      }
      function restart() {
        cancelAnimationFrame(request);
        draw(performance.now());
      }
      reduced.addEventListener("change", restart, {
        signal: controller.signal,
      });
      draw(start);
    }
    const controller = new AbortController();
    void start().catch(error);
    return () => {
      controller.abort();
      dispose();
    };
  }, [motion]);

  if (failed || !frame)
    return <span>{failed ? "Preview unavailable" : "Loading…"}</span>;
  const { sample, parents, images, box } = frame;
  const points = new Map(sample.nodes.map((n) => [n.id, n.world]));
  const radius = Math.max(...box.split(" ").slice(2).map(Number)) * 0.024;
  return (
    <svg viewBox={box} role="img" aria-label={`${motion.label} preview`}>
      {images ? (
        sprites(sample).map(({ m, asset, width, height, region }, i) => {
          const image = images.get(asset);
          if (!image) return null;
          const placement = {
            width,
            height,
            x: -width / 2,
            y: -height / 2,
            preserveAspectRatio: "none",
            transform: `matrix(${m.m11} ${-m.m21} ${-m.m12} ${m.m22} ${m.tx} ${-m.ty})`,
          };
          if (!region) return <image key={i} href={image.src} {...placement} />;
          return (
            <svg
              key={i}
              {...placement}
              viewBox={region.join(" ")}
              overflow="hidden"
            >
              <image
                href={image.src}
                width={image.naturalWidth}
                height={image.naturalHeight}
              />
            </svg>
          );
        })
      ) : (
        <>
          {sample.nodes.map(({ id, world }) => {
            const parent = points.get(parents.get(id) ?? "");
            return (
              parent && (
                <line
                  key={id}
                  x1={parent.tx}
                  y1={-parent.ty}
                  x2={world.tx}
                  y2={-world.ty}
                  stroke="var(--mint)"
                  strokeWidth={radius * 1.25}
                />
              )
            );
          })}
          {sample.nodes.map(({ id, world }) => (
            <circle
              key={id}
              cx={world.tx}
              cy={-world.ty}
              r={radius}
              fill="#ffbc78"
            />
          ))}
        </>
      )}
    </svg>
  );
}
