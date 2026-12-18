import {
  SessionError,
  createAnimatorSession,
  type AnimatorSession,
  type AnimDocument,
  type Sample,
} from "../src/session/index";
import {
  PoseOpsError,
  capturePose,
  deletePose,
  poseDocumentCommand,
  renamePose,
  stampPose,
  type PoseOpsErrorCode,
} from "../src/poses/index";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function close(actual: number, expected: number, message: string) {
  check(
    Math.abs(actual - expected) < 1e-9,
    `${message}: ${actual} != ${expected}`,
  );
}

function cloneDocument(document: AnimDocument): AnimDocument {
  return JSON.parse(JSON.stringify(document));
}

function expectPoseError(
  operation: () => unknown,
  code: PoseOpsErrorCode,
): PoseOpsError {
  try {
    operation();
  } catch (error) {
    check(error instanceof PoseOpsError, `expected PoseOpsError for ${code}`);
    check(error.code === code, `expected ${code}, got ${error.code}`);
    check(error.message.length > 0, "pose error has a message");
    return error;
  }
  throw Error(`expected ${code} failure`);
}

function expectSessionError(
  operation: () => unknown,
  code: string,
): SessionError {
  try {
    operation();
  } catch (error) {
    check(error instanceof SessionError, `expected SessionError for ${code}`);
    check(error.code === code, `expected ${code}, got ${error.code}`);
    return error;
  }
  throw Error(`expected ${code} failure`);
}

function apply(session: AnimatorSession, next: AnimDocument) {
  const before = session.revision;
  const revision = session.apply(before, poseDocumentCommand(next));
  check(revision === before + 1, `replace_document advances one revision`);
  return revision;
}

function track(document: AnimDocument | undefined, clip: string, node: string) {
  check(document, `document for ${clip}/${node}`);
  const found = document.clips.find((item) => item.id === clip);
  check(found, `clip ${clip}`);
  return found.transform_tracks.find((item) => item.node === node);
}

function keyTimes(keys: { time_s: number }[]): number[] {
  return keys.map((key) => key.time_s);
}

function assertSorted(keys: { time_s: number }[], label: string) {
  for (let i = 1; i < keys.length; i += 1) {
    check(keys[i - 1].time_s < keys[i].time_s, `${label} stays sorted`);
  }
}

export async function test(orbitText: string, rigText: string) {
  // ---- Orbit: whole-rig and explicit capture from real sampled locals ----
  const orbit = await createAnimatorSession();
  check(orbit.loadJson(orbitText) === 0, "orbit loads");
  const orbitBase = orbit.snapshot();
  const originalOrbit = cloneDocument(orbitBase.document);
  const orbitSample: Sample = orbit.sample({
    clip: "wave",
    pose: null,
    skin: "orbit",
    time_s: 18 / 24,
  });
  const captured = capturePose(orbitBase.document, {
    name: "Wave 18",
    sample: orbitSample,
  });
  check(captured.poses.length === 1, "one captured pose");
  check(captured.poses[0].id === "wave-18", "derived pose id");
  check(captured.poses[0].name === "Wave 18", "captured name");
  check(
    captured.poses[0].nodes.length === orbitBase.document.skeleton.nodes.length,
    "whole rig captured",
  );
  check(
    captured.poses[0].nodes
      .map((entry) => entry.node)
      .join(",") === orbitBase.document.skeleton.nodes.map((node) => node.id).join(","),
    "whole rig follows skeleton order",
  );
  for (const entry of captured.poses[0].nodes) {
    const sampled = orbitSample.nodes.find((node) => node.id === entry.node);
    check(sampled, `sample node ${entry.node}`);
    close(entry.transform.translation.x, sampled.local.translation.x, `tx ${entry.node}`);
    close(entry.transform.translation.y, sampled.local.translation.y, `ty ${entry.node}`);
    close(entry.transform.rotation_rad, sampled.local.rotation_rad, `rot ${entry.node}`);
    close(entry.transform.scale.x, sampled.local.scale.x, `sx ${entry.node}`);
    close(entry.transform.scale.y, sampled.local.scale.y, `sy ${entry.node}`);
  }
  check(
    JSON.stringify(orbitBase.document) === JSON.stringify(originalOrbit),
    "capture leaves the source document untouched",
  );
  check(apply(orbit, captured) === 1, "capture applies as one replace_document");
  check(orbit.snapshot().document.poses.length === 1, "capture persisted");
  check(orbit.undo(orbit.revision) === 2, "capture undo revision");
  check(orbit.snapshot().document.poses.length === 0, "capture undo restored");
  check(orbit.redo(orbit.revision) === 3, "capture redo revision");
  check(orbit.snapshot().document.poses.length === 1, "capture redo restored");
  const allStamped = stampPose(orbit.snapshot().document, {
    pose: "wave-18",
    clip: "wave",
    time_s: 0.987654,
  });
  for (const entry of captured.poses[0].nodes) {
    const nodeTrack = track(allStamped, "wave", entry.node);
    check(nodeTrack, `whole-rig stamp track ${entry.node}`);
    for (const channel of [
      "translation",
      "rotation",
      "scale",
      "shear",
    ] as const) {
      check(
        nodeTrack[channel]!.some((key) => key.time_s === 0.987654),
        `whole-rig stamp ${entry.node}/${channel}`,
      );
      assertSorted(nodeTrack[channel]!, `whole-rig stamp ${entry.node}/${channel}`);
    }
  }
  check(apply(orbit, allStamped) === 4, "whole-rig stamp applies once");

  expectSessionError(
    () => orbit.apply(0, poseDocumentCommand(captured)),
    "stale_revision",
  );

  const subset = capturePose(orbit.snapshot().document, {
    name: "Right arm",
    id: "right_arm",
    nodes: ["forearm.R", "chest"],
    sample: orbitSample,
  });
  check(subset.poses.length === 2, "subset capture appended");
  check(
    subset.poses[1].nodes.map((entry) => entry.node).join(",") ===
      "forearm.R,chest",
    "explicit subset keeps caller order",
  );

  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "dupe",
        nodes: ["chest", "chest"],
        sample: orbitSample,
      }),
    "duplicate_node",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "missing",
        nodes: ["missing"],
        sample: orbitSample,
      }),
    "unknown_node",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "empty",
        nodes: [],
        sample: orbitSample,
      }),
    "invalid_argument",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "Bad id",
        id: "9bad",
        sample: orbitSample,
      }),
    "invalid_id",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "Same id",
        id: "wave-18",
        sample: orbitSample,
      }),
    "duplicate_pose_id",
  );
  expectPoseError(
    () => capturePose(orbit.snapshot().document, { name: "   ", sample: orbitSample }),
    "invalid_name",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "No sample",
        nodes: ["chest"],
      }),
    "invalid_argument",
  );
  expectPoseError(
    () =>
      capturePose(orbit.snapshot().document, {
        name: "Bad pre-solve",
        nodes: ["chest", "head"],
        preSolveLocals: {
          chest: orbitSample.nodes.find((node) => node.id === "chest")!.local,
        },
      }),
    "missing_sample_node",
  );

  // ---- Rig fixture: active constraints, existing poses, clip mask ----
  const rig = await createAnimatorSession();
  check(rig.loadJson(rigText) === 0, "rig loads");
  const rigBase = rig.snapshot();
  check(rigBase.document.poses.length === 2, "rig fixture has two poses");
  const rigSample = rig.sample({
    clip: "idle",
    pose: null,
    skin: "default",
    time_s: 0.5,
  });
  const constrained = expectPoseError(
    () =>
      capturePose(rigBase.document, {
        name: "Constrained",
        nodes: ["arm"],
        sample: rigSample,
      }),
    "active_constraints",
  );
  check(
    constrained.details.constraints?.join(",") === "upper_ik",
    "active constraint ids reported",
  );

  const armLocal = rigSample.nodes.find((node) => node.id === "arm")!.local;
  const preSolved = capturePose(rigBase.document, {
    name: "Pre-solved arm",
    id: "presolved",
    nodes: ["arm"],
    preSolveLocals: { arm: armLocal },
  });
  check(preSolved.poses.length === 3, "pre-solve capture bypasses guard");
  check(
    preSolved.poses[2].nodes[0].transform.rotation_rad === armLocal.rotation_rad,
    "pre-solve capture uses supplied locals",
  );

  // ---- Rename and delete guards ----
  const renamed = renamePose(rigBase.document, { pose: "rest", name: "Rest pose" });
  check(renamed.poses[0].name === "Rest pose", "rename updates the name");
  check(renamed.poses[0].id === "rest", "rename keeps the id");
  check(
    JSON.stringify(renamed.poses[0].nodes) ===
      JSON.stringify(rigBase.document.poses[0].nodes),
    "rename keeps pose entries",
  );
  check(
    renamePose(rigBase.document, { pose: "rest", name: "Rest" }) ===
      rigBase.document,
    "same-name rename is a no-op",
  );
  expectPoseError(
    () => renamePose(rigBase.document, { pose: "rest", name: "Aim" }),
    "duplicate_pose_name",
  );
  expectPoseError(
    () => renamePose(rigBase.document, { pose: "rest", name: "  " }),
    "invalid_name",
  );
  expectPoseError(
    () => renamePose(rigBase.document, { pose: "missing", name: "Name" }),
    "unknown_pose",
  );
  const deleted = deletePose(renamed, { pose: "aim" });
  check(deleted.poses.length === 1, "delete removes one pose");
  check(deleted.poses[0].id === "rest", "delete preserves order");
  check(deleted.poses[0].name === "Rest pose", "delete keeps the rename");
  expectPoseError(
    () => deletePose(rigBase.document, { pose: "missing" }),
    "unknown_pose",
  );

  const renamedApplied = apply(rig, renamed);
  check(renamedApplied === 1, "rename applies once");
  check(rig.snapshot().document.poses[0].name === "Rest pose", "rename persisted");

  // ---- Stamp: collision, replace, interpolation and exact time ----
  const stampBase = rig.snapshot();
  const beforeStamp = cloneDocument(stampBase.document);
  const collision = expectPoseError(
    () =>
      stampPose(stampBase.document, {
        pose: "rest",
        clip: "idle",
        time_s: 0.4,
      }),
    "key_collision",
  );
  check(collision.details.node === "arm", "collision names the node");
  check(collision.details.channel === "rotation", "collision names the channel");
  close(collision.details.time_s ?? -1, 0.4, "collision names the time");
  check(
    JSON.stringify(rig.snapshot().document) === JSON.stringify(beforeStamp),
    "failed stamp does not touch the session",
  );

  const replaced = stampPose(stampBase.document, {
    pose: "rest",
    clip: "idle",
    time_s: 0.4,
    collision: "replace",
  });
  const replacedArm = track(replaced, "idle", "arm");
  check(replacedArm, "replaced arm track");
  const replacedRotation = replacedArm.rotation.find((key) => key.time_s === 0.4);
  check(replacedRotation, "replaced rotation key exists");
  close(replacedRotation.value, 0, "replace writes the pose rotation");
  check(
    replacedRotation.interpolation.mode === "linear",
    "replace preserves existing interpolation",
  );
  check(
    replacedArm.translation.find((key) => key.time_s === 0.4)?.interpolation.mode ===
      "stepped",
    "new translation key is stepped",
  );
  check(
    replacedArm.scale.find((key) => key.time_s === 0.4)?.interpolation.mode ===
      "stepped",
    "new scale key is stepped",
  );
  assertSorted(replacedArm.rotation, "replaced rotation");
  check(
    JSON.stringify(track(beforeStamp, "idle", "body")) ===
      JSON.stringify(track(replaced, "idle", "body")),
    "unselected body track is preserved",
  );
  const replacedApplied = apply(rig, replaced);
  check(replacedApplied === 2, "stamp applies as one replace_document");
  check(rig.undo(rig.revision) === 3, "stamp undo revision");
  check(
    JSON.stringify(rig.snapshot().document.poses) ===
      JSON.stringify(beforeStamp.poses),
    "stamp undo restores poses",
  );
  check(
    track(rig.snapshot().document, "idle", "arm")!.rotation.some(
      (key) => key.time_s === 0.4 && key.interpolation.mode === "linear",
    ),
    "stamp undo restores authored interpolation",
  );
  check(rig.redo(rig.revision) === 4, "stamp redo revision");
  check(
    track(rig.snapshot().document, "idle", "arm")!.rotation.find(
      (key) => key.time_s === 0.4,
    )?.value === 0,
    "stamp redo restores replaced value",
  );

  // ---- Fractional exact time with a caller interpolation ----
  const fractional = stampPose(rig.snapshot().document, {
    pose: "aim",
    clip: "idle",
    time_s: 0.123456,
    interpolation: {
      mode: "cubic_bezier",
      control1: { x: 0.25, y: 0.1 },
      control2: { x: 0.75, y: 0.9 },
    },
  });
  const fractionalArm = track(fractional, "idle", "arm");
  check(fractionalArm, "fractional arm track");
  for (const channel of [
    "translation",
    "rotation",
    "scale",
    "shear",
  ] as const) {
    const key = fractionalArm[channel]!.find((item) => item.time_s === 0.123456);
    check(key, `fractional ${channel} key`);
    check(key.interpolation.mode === "cubic_bezier", `fractional ${channel} easing`);
    close(key.interpolation.control1.x, 0.25, `fractional ${channel} control1.x`);
    close(key.interpolation.control2.y, 0.9, `fractional ${channel} control2.y`);
  }
  check(
    fractionalArm.rotation.find((key) => key.time_s === 0.4)?.interpolation.mode ===
      "linear",
    "fractional stamp preserves the neighbouring interpolation",
  );
  assertSorted(fractionalArm.rotation, "fractional rotation");
  const fractionalApplied = apply(rig, fractional);
  check(fractionalApplied === 5, "fractional stamp applies once");

  // ---- Subset stamping leaves unselected tracks alone ----
  const subsetPose = capturePose(
    rig.snapshot().document,
    {
      name: "Body and arm",
      id: "body_arm",
      nodes: ["body", "arm"],
      preSolveLocals: {
        body: rigBase.document.skeleton.nodes.find((node) => node.id === "body")!.local,
        arm: armLocal,
      },
    },
  );
  const subsetStamped = stampPose(subsetPose, {
    pose: "body_arm",
    clip: "idle",
    time_s: 0.55,
    nodes: ["arm"],
  });
  check(
    track(subsetStamped, "idle", "body")!.translation.every(
      (key) => key.time_s !== 0.55,
    ),
    "subset stamp does not write unselected node",
  );
  check(
    track(subsetStamped, "idle", "arm")!.translation.some(
      (key) => key.time_s === 0.55,
    ),
    "subset stamp writes selected node",
  );

  // ---- Channel subset stamping preserves the other channels ----
  const channelStamped = stampPose(subsetPose, {
    pose: "body_arm",
    clip: "idle",
    time_s: 0.55,
    nodes: ["arm"],
    channels: ["rotation"],
  });
  const channelArm = track(channelStamped, "idle", "arm");
  check(channelArm, "channel subset arm track");
  check(
    channelArm.rotation.some((key) => key.time_s === 0.55),
    "channel subset stamps the selected channel",
  );
  check(
    channelArm.translation.every((key) => key.time_s !== 0.55),
    "channel subset preserves translation",
  );
  check(
    channelArm.scale.every((key) => key.time_s !== 0.55),
    "channel subset preserves scale",
  );
  check(
    (channelArm.shear ?? []).every((key) => key.time_s !== 0.55),
    "channel subset preserves shear",
  );
  const deduped = stampPose(subsetPose, {
    pose: "body_arm",
    clip: "idle",
    time_s: 0.55,
    nodes: ["arm"],
    channels: ["rotation", "rotation"],
  });
  check(
    track(deduped, "idle", "arm")!.rotation.filter(
      (key) => key.time_s === 0.55,
    ).length === 1,
    "a repeated channel is stamped once",
  );
  const allChannels = stampPose(subsetPose, {
    pose: "body_arm",
    clip: "idle",
    time_s: 0.55,
    nodes: ["arm"],
    channels: null,
  });
  for (const channel of [
    "translation",
    "rotation",
    "scale",
    "shear",
  ] as const)
    check(
      track(allChannels, "idle", "arm")![channel]!.some(
        (key) => key.time_s === 0.55,
      ),
      `null channels stamps ${channel}`,
    );
  expectPoseError(
    () =>
      stampPose(subsetPose, {
        pose: "body_arm",
        clip: "idle",
        time_s: 0.55,
        channels: [],
      }),
    "invalid_argument",
  );
  const shearPose = cloneDocument(subsetPose);
  const shearEntry = shearPose.poses
    .find((pose) => pose.id === "body_arm")!
    .nodes.find((entry) => entry.node === "arm")!;
  shearEntry.transform.shear = { x: 0.3, y: -0.2 };
  const shearedStamp = stampPose(shearPose, {
    pose: "body_arm",
    clip: "idle",
    time_s: 0.6,
    nodes: ["arm"],
    channels: ["shear"],
  });
  const shearKey = track(shearedStamp, "idle", "arm")!.shear!.find(
    (key) => key.time_s === 0.6,
  );
  check(shearKey, "shear-only stamp writes a shear key");
  close(shearKey.value.x, 0.3, "shear stamp x");
  close(shearKey.value.y, -0.2, "shear stamp y");
  const channelApplied = apply(rig, channelStamped);
  check(channelApplied === 6, "channel subset applies once");
  check(
    track(rig.snapshot().document, "idle", "arm")!.rotation.some(
      (key) => key.time_s === 0.55,
    ),
    "channel subset stamp persisted",
  );

  // ---- A stamped shear key stays protected by its key lock ----
  const lockSession = await createAnimatorSession();
  check(lockSession.loadJson(rigText) === 0, "lock fixture loads");
  const lockDoc = cloneDocument(lockSession.snapshot().document);
  lockDoc.poses.find((pose) => pose.id === "aim")!.nodes[0].transform.shear = {
    x: 0.15,
    y: 0.05,
  };
  check(apply(lockSession, lockDoc) === 1, "sheared aim pose applies once");
  const firstShear = stampPose(lockSession.snapshot().document, {
    pose: "aim",
    clip: "idle",
    time_s: 0.4,
    nodes: ["arm"],
    channels: ["shear"],
  });
  check(apply(lockSession, firstShear) === 2, "shear stamp applies once");
  const lockedRevision = lockSession.apply(2, {
    type: "set_locked_keys",
    keys: [
      { clip: "idle", node: "arm", channel: "shear", time_s: 0.4 },
    ],
  });
  check(lockedRevision === 3, "shear key lock applies once");
  const beforeLockedStamp = cloneDocument(lockSession.snapshot().document);
  const changedLockDoc = cloneDocument(lockSession.snapshot().document);
  changedLockDoc.poses.find((pose) => pose.id === "aim")!.nodes[0].transform.shear =
    { x: -0.4, y: 0.2 };
  const replacingStamp = stampPose(changedLockDoc, {
    pose: "aim",
    clip: "idle",
    time_s: 0.4,
    nodes: ["arm"],
    channels: ["shear"],
    collision: "replace",
  });
  expectSessionError(
    () =>
      lockSession.apply(
        lockSession.revision,
        poseDocumentCommand(replacingStamp),
      ),
    "invalid_argument",
  );
  check(
    JSON.stringify(lockSession.snapshot().document) ===
      JSON.stringify(beforeLockedStamp),
    "a locked shear stamp leaves the document untouched",
  );
  check(
    lockSession.snapshot().document.locked_keys?.length === 1,
    "the shear key lock survives the refused stamp",
  );
  lockSession.dispose();

  // ---- Time, id, interpolation and mask guards ----
  expectPoseError(
    () => stampPose(rig.snapshot().document, { pose: "aim", clip: "idle", time_s: -0.1 }),
    "invalid_time",
  );
  expectPoseError(
    () =>
      stampPose(rig.snapshot().document, {
        pose: "aim",
        clip: "idle",
        time_s: 1.1,
      }),
    "invalid_time",
  );
  expectPoseError(
    () =>
      stampPose(rig.snapshot().document, {
        pose: "aim",
        clip: "idle",
        time_s: Number.NaN,
      }),
    "invalid_time",
  );
  expectPoseError(
    () => stampPose(rig.snapshot().document, { pose: "missing", clip: "idle", time_s: 0 }),
    "unknown_pose",
  );
  expectPoseError(
    () => stampPose(rig.snapshot().document, { pose: "aim", clip: "missing", time_s: 0 }),
    "unknown_clip",
  );
  expectPoseError(
    () =>
      stampPose(rig.snapshot().document, {
        pose: "aim",
        clip: "idle",
        time_s: 0,
        nodes: ["body"],
      }),
    "unknown_node",
  );
  expectPoseError(
    () =>
      stampPose(rig.snapshot().document, {
        pose: "aim",
        clip: "idle",
        time_s: 0,
        nodes: [],
      }),
    "invalid_argument",
  );
  expectPoseError(
    () =>
      stampPose(rig.snapshot().document, {
        pose: "aim",
        clip: "idle",
        time_s: 0,
        interpolation: { mode: "bogus" } as never,
      }),
    "invalid_interpolation",
  );

  const maskedDoc = cloneDocument(rig.snapshot().document);
  maskedDoc.poses.push({
    id: "masked",
    name: "Masked",
    nodes: [
      {
        node: "root",
        transform: maskedDoc.skeleton.nodes.find((node) => node.id === "root")!.local,
      },
      {
        node: "arm",
        transform: maskedDoc.skeleton.nodes.find((node) => node.id === "arm")!.local,
      },
      {
        node: "ik_target",
        transform:
          maskedDoc.skeleton.nodes.find((node) => node.id === "ik_target")!.local,
      },
    ],
  });
  const masked = expectPoseError(
    () => stampPose(maskedDoc, { pose: "masked", clip: "idle", time_s: 0.7 }),
    "masked_node",
  );
  check(
    masked.details.nodes?.join(",") === "root,ik_target",
    "masked nodes reported",
  );
  const skipped = stampPose(maskedDoc, {
    pose: "masked",
    clip: "idle",
    time_s: 0.7,
    maskedNodes: "skip",
  });
  check(
    track(skipped, "idle", "arm")!.rotation.some((key) => key.time_s === 0.7),
    "mask skip stamps only allowed nodes",
  );
  check(!track(skipped, "idle", "root"), "mask skip leaves excluded root track absent");
  check(
    !track(skipped, "idle", "ik_target"),
    "mask skip leaves excluded target track absent",
  );

  const badMaskDoc = cloneDocument(rig.snapshot().document);
  badMaskDoc.clips[0].mask = "missing_mask";
  expectPoseError(
    () => stampPose(badMaskDoc, { pose: "aim", clip: "idle", time_s: 0 }),
    "unknown_mask",
  );

  // ---- Relative stamping starts from the evaluated current pose ----
  const relativeSession = await createAnimatorSession();
  check(relativeSession.loadJson(rigText) === 0, "relative fixture loads");
  const craftedBase = cloneDocument(relativeSession.snapshot().document);
  craftedBase.poses.push({
    id: "crafted",
    name: "Crafted",
    nodes: [
      {
        node: "arm",
        transform: {
          translation: { x: 1.25, y: -0.5 },
          rotation_rad: 0.8,
          scale: { x: 1.2, y: 0.5 },
        },
      },
    ],
  });
  check(apply(relativeSession, craftedBase) === 1, "crafted pose applies once");
  const relativeTime = 0.6;
  const baseSample = relativeSession.sample({
    clip: "idle",
    pose: null,
    skin: "default",
    time_s: relativeTime,
  });
  const armCurrent = baseSample.nodes.find((node) => node.id === "arm")!.local;
  const armRest = craftedBase.skeleton.nodes.find((node) => node.id === "arm")!.rest;
  const once = stampPose(relativeSession.snapshot().document, {
    pose: "crafted",
    clip: "idle",
    time_s: relativeTime,
    relative: true,
    sample: baseSample,
  });
  const onceKey = (channel: "translation" | "rotation" | "scale") =>
    track(once, "idle", "arm")![channel].find((key) => key.time_s === relativeTime);
  close(
    (onceKey("translation") as { value: { x: number } }).value.x,
    armCurrent.translation.x + 1.25 - armRest.translation.x,
    "relative translation adds the saved/rest offset to the baseline",
  );
  close(
    (onceKey("translation") as { value: { y: number } }).value.y,
    armCurrent.translation.y - 0.5 - armRest.translation.y,
    "relative translation keeps the baseline y",
  );
  close(
    (onceKey("rotation") as { value: number }).value,
    armCurrent.rotation_rad + 0.8 - armRest.rotation_rad,
    "relative rotation adds the saved/rest offset to the baseline",
  );
  close(
    (onceKey("scale") as { value: { x: number } }).value.x,
    armCurrent.scale.x * (1.2 / armRest.scale.x),
    "relative scale multiplies the baseline by the saved/rest ratio",
  );
  const absolute = stampPose(craftedBase, {
    pose: "crafted",
    clip: "idle",
    time_s: relativeTime,
  });
  const absoluteKey = track(absolute, "idle", "arm")!.rotation.find(
    (key) => key.time_s === relativeTime,
  );
  close(absoluteKey!.value, 0.8, "absolute stamp still writes saved locals");

  check(apply(relativeSession, once) === 2, "relative stamp applies once");
  const repeatedSample = relativeSession.sample({
    clip: "idle",
    pose: null,
    skin: "default",
    time_s: relativeTime,
  });
  const repeatedArm = repeatedSample.nodes.find(
    (node) => node.id === "arm",
  )!.local;
  const twice = stampPose(relativeSession.snapshot().document, {
    pose: "crafted",
    clip: "idle",
    time_s: relativeTime,
    relative: true,
    sample: repeatedSample,
    collision: "replace",
  });
  close(
    track(twice, "idle", "arm")!.rotation.find(
      (key) => key.time_s === relativeTime,
    )!.value,
    repeatedArm.rotation_rad + 0.8 - armRest.rotation_rad,
    "repeated relative rotation adds the offset to the newly evaluated pose",
  );
  close(
    track(twice, "idle", "arm")!.scale.find((key) => key.time_s === relativeTime)!
      .value.x,
    repeatedArm.scale.x * (1.2 / armRest.scale.x),
    "repeated relative scale multiplies the newly evaluated pose",
  );
  check(apply(relativeSession, twice) === 3, "repeated relative stamp applies once");
  check(relativeSession.undo(relativeSession.revision) === 4, "relative undo revision");
  check(
    JSON.stringify(relativeSession.snapshot().document) === JSON.stringify(once),
    "one undo removes exactly the repeated relative stamp",
  );
  expectPoseError(
    () =>
      stampPose(craftedBase, {
        pose: "crafted",
        clip: "idle",
        time_s: relativeTime,
        relative: true,
      }),
    "invalid_argument",
  );
  expectPoseError(
    () =>
      stampPose(craftedBase, {
        pose: "crafted",
        clip: "idle",
        time_s: relativeTime,
        relative: true,
        sample: {
          ...baseSample,
          nodes: baseSample.nodes.filter((node) => node.id !== "arm"),
        },
      }),
    "missing_sample_node",
  );
  const zeroScale = cloneDocument(craftedBase);
  zeroScale.skeleton.nodes.find((node) => node.id === "arm")!.rest.scale.x = 0;
  expectPoseError(
    () =>
      stampPose(zeroScale, {
        pose: "crafted",
        clip: "idle",
        time_s: relativeTime,
        relative: true,
        sample: baseSample,
      }),
    "invalid_transform",
  );
  expectPoseError(
    () =>
      stampPose(maskedDoc, {
        pose: "masked",
        clip: "idle",
        time_s: 0.7,
        relative: true,
        sample: baseSample,
      }),
    "masked_node",
  );
  relativeSession.dispose();

  // ---- Delete is its own single revisioned edit ----
  const deletedApplied = apply(
    rig,
    deletePose(rig.snapshot().document, { pose: "aim" }),
  );
  check(deletedApplied === 7, "delete applies once");
  const prunedApplied = apply(
    rig,
    deletePose(rig.snapshot().document, { pose: "body_arm" }),
  );
  check(prunedApplied === 8, "prune applies once");
  check(rig.snapshot().document.poses.length === 1, "delete persisted");

  // ---- RON reopen keeps the edited document ----
  const current = rig.snapshot();
  const ron = rig.exportRon();
  check(ron.revision === current.revision, "RON export revision");
  const reopened = await createAnimatorSession();
  check(reopened.loadRon(ron.document) === 0, "RON reopen load");
  check(
    JSON.stringify(reopened.snapshot().document) ===
      JSON.stringify(current.document),
    "RON reopen equals the edited document",
  );
  check(
    reopened.snapshot().document.poses.map((pose) => pose.id).join(",") ===
      "rest" && reopened.snapshot().document.poses[0].name === "Rest pose",
    "RON reopen keeps the renamed pose",
  );
  reopened.dispose();
  rig.dispose();
  orbit.dispose();

  return {
    orbitPoses: 2,
    rigPoses: current.document.poses.length,
    fractionalKeyTime: 0.123456,
    ronBytes: ron.document.length,
  };
}
