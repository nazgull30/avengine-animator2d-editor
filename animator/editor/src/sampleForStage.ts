import type {
  AnimatorSession,
  CrossfadeRequest,
  MixRequest,
  Sample,
  SampleRequest,
} from "./session";
import type { AnglePreset } from "./session/session";
import type { MeshDraw } from "./session/types";
import type { StageSample } from "./sampleStage";

type OrdinarySource = Pick<AnimatorSession, "sample" | "mesh">;
type AngleSource = Pick<AnimatorSession, "sampleAngle" | "meshAngle">;
type MixSource = Pick<
  AnimatorSession,
  "mix" | "crossfade" | "meshMix" | "meshCrossfade"
>;

// Skinning stays in Rust: every pose producer is paired with the mesh envelope
// that evaluates the same pose, so geometry follows mixed, angle and ordinary
// samples without a JavaScript skinning copy or a pose that disagrees with the
// sample it decorates.
//
// The result stays a full runtime `Sample` so non-mesh consumers keep their
// wire type, and the optional `meshes` field is exactly `StageSample`'s.
export type MeshPairedSample = Sample & StageSample;

function paired(sample: Sample, geometry: () => MeshDraw[]): MeshPairedSample {
  return sample.drawables.some(({ kind }) => kind.kind === "mesh" || kind.kind === "linked_mesh")
    ? { ...sample, meshes: geometry() }
    : sample;
}

// Keep ordinary samples and automation responses in their original wire shape.
// Resolve geometry only for frames containing meshes, with the same pose request.
export function sampleForStage(
  session: OrdinarySource,
  request: SampleRequest,
): MeshPairedSample {
  return paired(session.sample(request), () => session.mesh(request));
}

/**
 * Pair one angle-modifier pose with its own mesh geometry.
 *
 * The preset and angle are sent unchanged to both envelopes, so the geometry is
 * the modifier's evaluated pose rather than the plain clip sample.
 */
export function angleForStage(
  session: AngleSource,
  request: SampleRequest,
  preset: AnglePreset,
  angle_deg: number,
): MeshPairedSample {
  return paired(
    session.sampleAngle(request, preset, angle_deg),
    () => session.meshAngle(request, preset, angle_deg),
  );
}

/** Pair one composed mix or crossfade pose with its own mesh geometry. */
export function mixForStage(
  session: MixSource,
  request: MixRequest | CrossfadeRequest,
): MeshPairedSample {
  if ("layers" in request) {
    const mix: MixRequest = request;
    return paired(session.mix(mix).sample, () => session.meshMix(mix));
  }
  const crossfade: CrossfadeRequest = request;
  return paired(
    session.crossfade(crossfade).sample,
    () => session.meshCrossfade(crossfade),
  );
}
