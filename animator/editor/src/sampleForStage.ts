import type { AnimatorSession, SampleRequest } from "./session";

// Keep ordinary samples and automation responses in their original wire shape.
// Resolve geometry only for frames containing meshes, with the same pose request.
export function sampleForStage(
  session: Pick<AnimatorSession, "sample" | "mesh">,
  request: SampleRequest,
) {
  const sample = session.sample(request);
  return sample.drawables.some(({ kind }) => kind.kind === "mesh")
    ? { ...sample, meshes: session.mesh(request) }
    : sample;
}
