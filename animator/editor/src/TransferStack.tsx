import type { AnimDocument, Clip } from "./session/types";

// Match the transfer gate: even a disabled modifier's nonzero keyed
// influence cannot be copied to an unrelated stack by ID.
export function needsSourceBake(doc: AnimDocument, clip: Clip) {
  const tracks = clip.influence_tracks ?? [];
  return tracks.some(t => t.keys.some(k => k.value !== 0)) ||
    doc.constraints.some(c => c.enabled && c.blend !== 0 &&
      !tracks.some(t => t.constraint === c.id));
}

export function TransferStack({ sourceActive, targetActive, masked, bake, setBake, locked }: {
  sourceActive: boolean;
  targetActive: boolean;
  masked: boolean;
  bake: boolean;
  setBake: (value: boolean) => void;
  locked: boolean;
}) {
  if (!sourceActive && !targetActive) return null;
  return (
    <fieldset className="transferStack" disabled={locked}>
      <legend>Modifiers</legend>
      {sourceActive && <>
        <label className="bakeChoice">
          <input type="checkbox" checked={bake} onChange={e => setBake(e.target.checked)} />
          Bake source motion
        </label>
        {bake && <label>Source FPS
          <input name="sourceFps" type="number" min="1" max="120" required defaultValue="30" />
        </label>}
        <p>Required for active source motion. Samples all joints in a private copy.
          {masked && " The source mask is applied during baking; the new clip has no mask."}</p>
      </>}
      {targetActive && <>
        <label>Target modifiers
          <select aria-label="Target modifiers" name="targetStack" defaultValue="">
            <option value="">Choose to allow transfer</option>
            <option value="live">Live</option>
            <option value="suppress">Suppress on this clip</option>
          </select>
        </label>
        <p>Live applies the target stack even outside a mask. Suppress sets its influence to zero on this clip only.</p>
      </>}
    </fieldset>
  );
}
