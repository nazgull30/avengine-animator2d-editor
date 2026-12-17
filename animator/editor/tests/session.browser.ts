import {
  SessionError,
  createAnimatorSession,
  toStageSample,
  type BreathingRequest,
  type Command,
  type MotionDiagnosticsRequest,
  type RetargetRequest,
  type SampleRequest,
  type SessionErrorCode,
  type WalkCycleRequest,
} from "../src/session/index";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function close(actual: number, expected: number, message: string) {
  check(Math.abs(actual - expected) < 1e-5, `${message}: ${actual}`);
}

function expectError(
  operation: () => unknown,
  code: SessionErrorCode,
  revision: number,
): SessionError {
  try {
    operation();
  } catch (error) {
    check(error instanceof SessionError, `expected SessionError for ${code}`);
    check(error.code === code, `expected ${code}, got ${error.code}`);
    check(error.revision === revision, `error revision ${error.revision}`);
    return error;
  }
  throw Error(`expected ${code} failure`);
}

export async function test(orbitText: string, rigText: string) {
  const session = await createAnimatorSession();
  check(!session.disposed, "session starts live");
  check(!session.loaded, "fresh session is unloaded");
  check(session.revision === 0, "fresh revision is 0");
  expectError(() => session.snapshot(), "not_loaded", 0);

  const request: SampleRequest = {
    clip: "wave",
    pose: null,
    skin: "orbit",
    time_s: 18 / 24,
  };
  check(session.loadJson(orbitText) === 0, "loadJson returns revision 0");
  check(session.loaded, "document loaded");
  const snapshot = session.snapshot();
  check(snapshot.revision === 0, "snapshot revision 0");
  check(snapshot.document.clips[0].id === "wave", "typed clip id");
  const forearmTrack = snapshot.document.clips[0].transform_tracks.find(
    (track) => track.node === "forearm.R",
  );
  check(
    forearmTrack?.rotation.length === 9 &&
      snapshot.document.clips[0].transform_tracks.reduce(
        (sum, track) => sum + track.rotation.length,
        0,
      ) === 71,
    "typed Orbit rotation tracks hold 71 keys total",
  );

  const frame18 = session.sample(request);
  close(frame18.time_s, 0.75, "frame 18 normalized time");
  check(frame18.drawables.length === 11, "frame 18 drawable count");
  const forearm = frame18.nodes.find((node) => node.id === "forearm.R");
  check(forearm, "forearm.R sampled");
  close(forearm.world.tx, 100.991776, "frame 18 forearm world tx");
  close(forearm.world.ty, 177.94243, "frame 18 forearm world ty");
  const stageSample = toStageSample(frame18);
  check(
    stageSample.drawables.every(
      (drawable) => typeof drawable.attachment_world.tx === "number",
    ),
    "sample is usable as StageSample",
  );

  const editedRevision = session.setKeyframe(0, {
    clip: "wave",
    node: "forearm.R",
    channel: "rotation",
    time_s: 0.75,
    value: 0.5,
    interpolation: { mode: "linear" },
  });
  check(editedRevision === 1, "key edit revision 1");
  check(session.revision === 1, "session revision 1");
  const edited = session.sample(request);
  check(
    edited.nodes.find((node) => node.id === "forearm.R")?.local.rotation_rad ===
      0.5,
    "edited key samples as 0.5 rad",
  );

  const stale = expectError(
    () =>
      session.setKeyframe(0, {
        clip: "wave",
        node: "forearm.R",
        channel: "rotation",
        time_s: 0.75,
        value: 0.9,
      }),
    "stale_revision",
    1,
  );
  check(stale.expected === 0 && stale.actual === 1, "stale expected/actual");
  check(session.revision === 1, "stale edit leaves revision unchanged");
  check(
    session.sample(request).nodes.find((node) => node.id === "forearm.R")
      ?.local.rotation_rad === 0.5,
    "stale edit leaves sampled document unchanged",
  );

  check(session.undo(1) === 2, "undo revision 2");
  check(
    session.sample(request).nodes.find((node) => node.id === "forearm.R")
      ?.local.rotation_rad !== 0.5,
    "undo restores original key",
  );
  check(session.redo(2) === 3, "redo revision 3");
  check(
    session.sample(request).nodes.find((node) => node.id === "forearm.R")
      ?.local.rotation_rad === 0.5,
    "redo restores edited key",
  );

  const parseFailure = expectError(
    () => session.loadJson("{not json"),
    "parse_error",
    3,
  );
  check(parseFailure.code === "parse_error", "malformed JSON error code");
  const invalidDocument = JSON.parse(orbitText);
  invalidDocument.schema_version = 999;
  const versionFailure = expectError(
    () => session.loadJson(JSON.stringify(invalidDocument)),
    "unsupported_schema_version",
    3,
  );
  check(
    versionFailure.variant === "UnsupportedVersion",
    "unsupported version variant",
  );
  const invalidParent = JSON.parse(orbitText);
  invalidParent.skeleton.nodes[1].parent = "missing.parent";
  expectError(
    () => session.loadJson(JSON.stringify(invalidParent)),
    "invalid_document",
    3,
  );
  expectError(() => session.loadRon("invalid ron ("), "parse_error", 3);
  const preserved = session.snapshot();
  check(preserved.revision === 3, "invalid loads preserve revision 3");
  check(
    session.sample(request).nodes.find((node) => node.id === "forearm.R")
      ?.local.rotation_rad === 0.5,
    "invalid loads preserve edits",
  );

  const batchCommands: Command[] = [
    {
      type: "set_keyframe",
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.7,
      interpolation: { mode: "linear" },
    },
    {
      type: "set_keyframe",
      clip: "wave",
      node: "upper_arm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.2,
      interpolation: { mode: "linear" },
    },
  ];
  check(session.batch(3, batchCommands) === 4, "batch revision 4");
  const afterBatch = session.sample(request);
  check(
    afterBatch.nodes.find((node) => node.id === "forearm.R")?.local
      .rotation_rad === 0.7 &&
      afterBatch.nodes.find((node) => node.id === "upper_arm.R")?.local
        .rotation_rad === 0.2,
    "batch applied both keys",
  );

  const rollback = expectError(
    () =>
      session.batch(4, [
        {
          type: "set_keyframe",
          clip: "wave",
          node: "forearm.R",
          channel: "rotation",
          time_s: 0.75,
          value: 0.9,
        },
        {
          type: "remove_keyframe",
          clip: "wave",
          node: "missing.node",
          channel: "rotation",
          time_s: 9.5,
        },
      ]),
    "unknown_id",
    4,
  );
  check(rollback.actual === undefined, "rollback error has no stale actual");
  check(session.revision === 4, "failed batch preserves revision 4");
  check(
    session.sample(request).nodes.find((node) => node.id === "forearm.R")?.local
      .rotation_rad === 0.7,
    "failed batch rolled back first command",
  );

  const exportedRon = session.exportRon();
  check(exportedRon.revision === 4, "RON export revision");
  check(exportedRon.format === "ron", "RON export format");
  check(
    exportedRon.document.includes("time_s: 0.75"),
    "RON export contains edited key",
  );
  const fromRon = await createAnimatorSession();
  check(fromRon.loadRon(exportedRon.document) === 0, "RON reimport revision 0");
  check(
    JSON.stringify(fromRon.snapshot().document) ===
      JSON.stringify(session.snapshot().document),
    "RON reimport document matches",
  );
  check(
    JSON.stringify(fromRon.sample(request)) === JSON.stringify(afterBatch),
    "RON reimport sample matches",
  );

  const exportedJson = session.exportJson();
  check(exportedJson.revision === 4, "JSON export revision");
  check(exportedJson.format === "json", "JSON export format");
  const fromJson = await createAnimatorSession();
  check(fromJson.loadJson(exportedJson.document) === 0, "JSON reimport");
  check(
    JSON.stringify(fromJson.snapshot().document) ===
      JSON.stringify(session.snapshot().document),
    "JSON reimport document matches",
  );
  check(
    JSON.stringify(fromJson.sample(request)) === JSON.stringify(afterBatch),
    "JSON reimport sample matches",
  );


  const eventDocument = JSON.parse(orbitText);
  eventDocument.clips[0].events = [
    { time_s: 0.5, id: "half_b", payload: {} },
    { time_s: 0.5, id: "half_c", payload: {} },
    { time_s: 0.25, id: "quarter", payload: {} },
    { time_s: 0.0, id: "zero_second", payload: { surface: "grass" } },
    { time_s: 0.0, id: "zero_first", payload: { surface: "stone" } },
  ];
  const eventSession = await createAnimatorSession();
  check(eventSession.loadJson(JSON.stringify(eventDocument)) === 0, "event load");
  const eventSnapshotBefore = eventSession.snapshot();

  const started = eventSession.startEvents({ clip: "wave", base_revision: 0 });
  check(started.revision === 0, "start events revision unchanged");
  check(
    JSON.stringify(started.batch.events.map((event) => event.id)) ===
      JSON.stringify(["zero_second", "zero_first"]),
    "start events tie order follows source event index",
  );
  check(
    JSON.stringify(started.batch.events.map((event) => event.event_index)) ===
      JSON.stringify([3, 4]),
    "start event indices",
  );
  check(
    started.batch.events[0].payload.surface === "grass",
    "start event payload",
  );

  const tied = eventSession.advanceEvents({
    clip: "wave",
    from_s: 0,
    to_s: 0.6,
    base_revision: 0,
  });
  check(tied.revision === 0, "tied advance revision unchanged");
  check(
    JSON.stringify(tied.batch.events.map((event) => event.id)) ===
      JSON.stringify(["quarter", "half_b", "half_c"]),
    "advance ties sorted by occurrence then source index",
  );
  check(
    JSON.stringify(tied.batch.events.map((event) => event.occurrence_s)) ===
      JSON.stringify([0.25, 0.5, 0.5]),
    "advance occurrence times",
  );

  const wrapped = eventSession.advanceEvents({
    clip: "wave",
    from_s: 0,
    to_s: 4.25,
  });
  check(
    JSON.stringify(wrapped.batch.events.map((event) => event.id)) ===
      JSON.stringify([
        "quarter",
        "half_b",
        "half_c",
        "zero_second",
        "zero_first",
        "quarter",
        "half_b",
        "half_c",
        "zero_second",
        "zero_first",
        "quarter",
      ]),
    "multiple wrap event order",
  );
  check(
    JSON.stringify(wrapped.batch.events.map((event) => event.occurrence_s)) ===
      JSON.stringify([0.25, 0.5, 0.5, 2, 2, 2.25, 2.5, 2.5, 4, 4, 4.25]),
    "multiple wrap absolute occurrence clock",
  );

  const stalePlayback = expectError(
    () =>
      eventSession.advanceEvents({
        clip: "wave",
        from_s: 0,
        to_s: 0.6,
        base_revision: 7,
      }),
    "stale_revision",
    0,
  );
  check(
    stalePlayback.expected === 7 && stalePlayback.actual === 0,
    "stale playback expected/actual",
  );
  expectError(
    () => eventSession.startEvents({ clip: "wave", base_revision: -1 }),
    "invalid_argument",
    0,
  );
  const unknownClip = expectError(
    () =>
      eventSession.advanceEvents({ clip: "missing", from_s: 0, to_s: 1 }),
    "playback_error",
    0,
  );
  check(unknownClip.kind === "unknown_clip", "unknown clip playback kind");
  const badRange = expectError(
    () => eventSession.advanceEvents({ clip: "wave", from_s: 1, to_s: 0.5 }),
    "playback_error",
    0,
  );
  check(
    badRange.kind === "invalid_time_range",
    "invalid range playback kind",
  );
  const nonFinite = expectError(
    () =>
      eventSession.advanceEvents({
        clip: "wave",
        from_s: Number.NaN,
        to_s: 1,
      }),
    "parse_error",
    0,
  );
  check(nonFinite.revision === 0, "non-finite JSON input parse error revision");
  check(eventSession.revision === 0, "playback calls leave revision 0");
  check(
    JSON.stringify(eventSession.snapshot()) ===
      JSON.stringify(eventSnapshotBefore),
    "playback calls leave snapshot unchanged",
  );

  check(
    eventSession.setKeyframe(0, {
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.5,
    }) === 1,
    "event session edit revision 1",
  );
  const afterEventEdit = eventSession.snapshot();
  const playbackAfterEdit = eventSession.advanceEvents({
    clip: "wave",
    from_s: 0,
    to_s: 0.6,
    base_revision: 1,
  });
  check(
    playbackAfterEdit.revision === 1,
    "playback after edit keeps revision 1",
  );
  check(
    JSON.stringify(eventSession.snapshot()) === JSON.stringify(afterEventEdit),
    "playback after edit leaves snapshot unchanged",
  );
  check(
    eventSession.undo(1) === 2,
    "playback did not add history; undo reverts the edit",
  );

  const motionSession = await createAnimatorSession();
  check(motionSession.loadJson(orbitText) === 0, "motion load revision 0");
  const motionSnapshotBefore = motionSession.snapshot();
  const motionRequest: MotionDiagnosticsRequest = {
    clip: "wave",
    pose: null,
    skin: "orbit",
    sample_count: 9,
    contact_windows: [
      { node: "forearm.R", start_s: 0, end_s: 1, max_slide_units: 0 },
    ],
    joint_limits: [{ node: "forearm.R", min_rad: -0.01, max_rad: 0.01 }],
    base_revision: 0,
  };
  const motion = motionSession.diagnoseMotion(motionRequest);
  check(motion.revision === 0, "motion revision unchanged");
  check(
    motion.report.clip === "wave" &&
      motion.report.looping === true &&
      motion.report.duration_s === 2 &&
      motion.report.sample_count === 9 &&
      motion.report.sample_dt_s === 0.25 &&
      motion.report.samples_evaluated === 11,
    "motion report header",
  );
  check(motion.report.nodes.length === 12, "motion node diagnostics count");
  const headMotion = motion.report.nodes.find((node) => node.node === "head");
  check(headMotion, "head motion diagnostic");
  check(
    headMotion.velocity_peak_units_per_s > 0 &&
      headMotion.velocity_peak_time_s >= 0 &&
      headMotion.velocity_bounds_units_per_s.min_x <=
        headMotion.velocity_bounds_units_per_s.max_x &&
      headMotion.velocity_bounds_units_per_s.min_y <=
        headMotion.velocity_bounds_units_per_s.max_y &&
      headMotion.acceleration_peak_units_per_s2 >= 0 &&
      headMotion.acceleration_bounds_units_per_s2.min_x <=
        headMotion.acceleration_bounds_units_per_s2.max_x &&
      headMotion.loop_gap !== null &&
      headMotion.loop_gap.world_rotation_rad >= 0,
    "motion peaks, bounds and loop gap",
  );
  check(
    headMotion.path_turn.max_turn_rad >= 0 &&
      headMotion.path_turn.max_turn_time_s >= 0 &&
      headMotion.path_turn.total_turn_rad >=
        headMotion.path_turn.max_turn_rad &&
      headMotion.path_turn.corner_ratio >= 0 &&
      headMotion.path_turn.corner_ratio <= 1,
    "motion path turn diagnostic",
  );
  check(
    motion.report.contacts.length === 1 &&
      motion.report.contacts[0].node === "forearm.R" &&
      motion.report.contacts[0].window_index === 0 &&
      motion.report.contacts[0].tolerance_units === 0 &&
      motion.report.contacts[0].exceeds_tolerance === true &&
      motion.report.contacts[0].max_slide_units > 0 &&
      typeof motion.report.contacts[0].anchor_units.x === "number",
    "motion contact slip diagnostic",
  );
  check(
    motion.report.joint_limits.length === 1 &&
      motion.report.joint_limits[0].node === "forearm.R" &&
      motion.report.joint_limits[0].violated === true &&
      motion.report.joint_limits[0].max_deviation_rad > 0 &&
      motion.report.joint_limits[0].worst_angle_rad > 0.01,
    "motion joint limit violation diagnostic",
  );

  const motionBudget = expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: 4095,
        contact_windows: [
          {
            node: "forearm.R",
            start_s: 0,
            end_s: 0.5,
            max_slide_units: null,
          },
        ],
      }),
    "motion_error",
    0,
  );
  check(
    motionBudget.kind === "sample_budget_exceeded" &&
      motionBudget.required_samples === 4097 &&
      motionBudget.max_samples === 4096,
    "motion invalid budget structured error",
  );
  const motionCount = expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: 2,
      }),
    "motion_error",
    0,
  );
  check(
    motionCount.kind === "invalid_sample_count" &&
      motionCount.min_samples === 3 &&
      motionCount.max_samples === 4096 &&
      motionCount.sample_count === 2,
    "motion invalid sample count structured error",
  );
  const motionWindow = expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: 3,
        contact_windows: [
          {
            node: "forearm.R",
            start_s: 1,
            end_s: 0.5,
            max_slide_units: 0,
          },
        ],
      }),
    "motion_error",
    0,
  );
  check(
    motionWindow.kind === "invalid_contact_window" &&
      motionWindow.window_index === 0,
    "motion invalid contact window structured error",
  );
  const motionUnknown = expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "missing",
        pose: null,
        skin: "orbit",
        sample_count: 3,
      }),
    "motion_error",
    0,
  );
  check(
    motionUnknown.kind === "unknown_clip" &&
      motionUnknown.clip === "missing",
    "motion unknown clip structured error",
  );
  const motionStale = expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: 3,
        base_revision: 7,
      }),
    "stale_revision",
    0,
  );
  check(
    motionStale.expected === 7 && motionStale.actual === 0,
    "motion stale expected/actual",
  );
  expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: 3,
        base_revision: -1,
      }),
    "invalid_argument",
    0,
  );
  expectError(
    () =>
      motionSession.diagnoseMotion({
        clip: "wave",
        pose: null,
        skin: "orbit",
        sample_count: Number.NaN,
      }),
    "parse_error",
    0,
  );
  check(motionSession.revision === 0, "motion calls keep revision 0");
  check(
    JSON.stringify(motionSession.snapshot()) ===
      JSON.stringify(motionSnapshotBefore),
    "motion calls leave snapshot unchanged",
  );
  check(
    motionSession.setKeyframe(0, {
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.5,
    }) === 1,
    "motion session edit revision 1",
  );
  const afterMotionEdit = motionSession.snapshot();
  const motionAfterEdit = motionSession.diagnoseMotion({
    clip: "wave",
    pose: null,
    skin: "orbit",
    sample_count: 3,
    base_revision: 1,
  });
  check(
    motionAfterEdit.revision === 1,
    "motion after edit keeps revision 1",
  );
  check(
    JSON.stringify(motionSession.snapshot()) ===
      JSON.stringify(afterMotionEdit),
    "motion after edit leaves snapshot unchanged",
  );
  check(
    motionSession.undo(1) === 2,
    "motion did not add history; undo reverts the edit",
  );
  motionSession.dispose();

  const mixDocument = JSON.parse(rigText);
  mixDocument.constraints[0].enabled = false;
  mixDocument.masks.push({
    id: "body_only",
    name: "Body Only",
    nodes: ["body"],
    slots: [],
    invert: false,
  });
  const otherClip = JSON.parse(JSON.stringify(mixDocument.clips[0]));
  otherClip.id = "other";
  otherClip.name = "Other";
  otherClip.mask = null;
  otherClip.transform_tracks = [
    {
      node: "arm",
      translation: [],
      rotation: [
        { time_s: 0.0, value: 0.75, interpolation: { mode: "linear" } },
        { time_s: 1.0, value: 0.75, interpolation: { mode: "linear" } },
      ],
      scale: [],
    },
    {
      node: "body",
      translation: [
        {
          time_s: 0.0,
          value: { x: 0.1, y: 1.5 },
          interpolation: { mode: "linear" },
        },
        {
          time_s: 1.0,
          value: { x: 0.1, y: 1.5 },
          interpolation: { mode: "linear" },
        },
      ],
      rotation: [],
      scale: [],
    },
  ];
  otherClip.attachment_tracks = [];
  otherClip.draw_order_tracks = [];
  otherClip.events = [];
  const altClip = JSON.parse(JSON.stringify(otherClip));
  altClip.id = "alt_clip";
  altClip.name = "Alt Clip";
  altClip.transform_tracks = [];
  altClip.attachment_tracks = [
    {
      slot: "arm_slot",
      keys: [
        { time_s: 0.0, attachment: "arm_rect" },
        { time_s: 0.5, attachment: null },
      ],
    },
  ];
  altClip.draw_order_tracks = [
    {
      slot: "arm_slot",
      keys: [
        { time_s: 0.0, draw_order: -1 },
        { time_s: 0.5, draw_order: 5 },
      ],
    },
  ];
  mixDocument.clips.push(otherClip, altClip);

  const mixSession = await createAnimatorSession();
  check(
    mixSession.loadJson(JSON.stringify(mixDocument)) === 0,
    "mix fixture load revision 0",
  );
  const mixBefore = mixSession.snapshot();
  const mixLocal = (sample: import("../src/session/index").Sample, id: string) =>
    sample.nodes.find((node) => node.id === id)?.local;
  const mixSlot = (
    sample: import("../src/session/index").Sample,
    id: string,
  ) => sample.slots.find((slot) => slot.id === id);

  const mixedHalf = mixSession.mix({
    pose: null,
    skin: "default",
    discrete_policy: "topmost_active_layer",
    layers: [{ clip: "idle", time_s: 0.4, weight: 0.5, mode: "override" }],
    base_revision: 0,
  });
  check(mixedHalf.revision === 0, "mix revision unchanged");
  check(
    mixedHalf.sample.clip === null && mixedHalf.sample.time_s === 0,
    "mix sample metadata",
  );
  check(
    toStageSample(mixedHalf.sample) === mixedHalf.sample,
    "mixed sample is Stage-compatible",
  );
  close(mixLocal(mixedHalf.sample, "arm")!.rotation_rad, 0.125, "mix arm rotation");
  close(mixLocal(mixedHalf.sample, "arm")!.scale.x, 1.02, "mix arm scale");
  close(
    mixLocal(mixedHalf.sample, "body")!.translation.x,
    0.01,
    "mix body x",
  );
  check(
    mixLocal(mixedHalf.sample, "body")!.translation.y === 1.5,
    "mix preserves unkeyed channel",
  );

  const mixedMasked = mixSession.mix({
    pose: "aim",
    skin: "default",
    discrete_policy: "topmost_active_layer",
    layers: [
      {
        clip: "other",
        time_s: 0.0,
        weight: 0.5,
        mode: "additive",
        mask: "body_only",
      },
    ],
  });
  close(
    mixLocal(mixedMasked.sample, "arm")!.rotation_rad,
    0.5,
    "additive mask leaves arm at aim base",
  );
  close(
    mixLocal(mixedMasked.sample, "body")!.translation.x,
    0.05,
    "additive body delta",
  );

  const mixedTop = mixSession.mix({
    pose: null,
    skin: "default",
    discrete_policy: "topmost_active_layer",
    layers: [
      { clip: "idle", time_s: 0.6, weight: 1.0, mode: "override" },
      { clip: "alt_clip", time_s: 0.1, weight: 1.0, mode: "override" },
    ],
  });
  check(
    mixSlot(mixedTop.sample, "arm_slot")!.attachment_id === "arm_rect" &&
      mixSlot(mixedTop.sample, "arm_slot")!.draw_order === -1,
    "topmost discrete policy",
  );
  const mixedBottom = mixSession.mix({
    pose: null,
    skin: "default",
    discrete_policy: "bottommost_active_layer",
    layers: [
      { clip: "idle", time_s: 0.6, weight: 1.0, mode: "override" },
      { clip: "alt_clip", time_s: 0.1, weight: 1.0, mode: "override" },
    ],
  });
  check(
    mixSlot(mixedBottom.sample, "arm_slot")!.attachment_id === "hand_circle" &&
      mixSlot(mixedBottom.sample, "arm_slot")!.draw_order === 3,
    "bottommost discrete policy",
  );
  const mixedZeroWeight = mixSession.mix({
    pose: null,
    skin: "default",
    discrete_policy: "topmost_active_layer",
    layers: [
      { clip: "idle", time_s: 0.6, weight: 1.0, mode: "override" },
      { clip: "alt_clip", time_s: 0.1, weight: 0.0, mode: "override" },
    ],
  });
  check(
    mixSlot(mixedZeroWeight.sample, "arm_slot")!.attachment_id ===
      "hand_circle",
    "zero-weight layer does not select discrete track",
  );

  const mixInvalidWeight = expectError(
    () =>
      mixSession.mix({
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        layers: [{ clip: "idle", time_s: 0.4, weight: 1.5, mode: "override" }],
      }),
    "mix_error",
    0,
  );
  check(
    mixInvalidWeight.kind === "invalid_weight" &&
      mixInvalidWeight.layer === 0,
    "mix invalid weight structured error",
  );
  const mixUnknownMask = expectError(
    () =>
      mixSession.mix({
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        layers: [
          {
            clip: "idle",
            time_s: 0.4,
            weight: 0.5,
            mode: "override",
            mask: "missing_mask",
          },
        ],
      }),
    "mix_error",
    0,
  );
  check(
    mixUnknownMask.kind === "unknown_mask" &&
      mixUnknownMask.mask === "missing_mask" &&
      mixUnknownMask.layer === 0,
    "mix unknown mask structured error",
  );
  const mixUnknownClip = expectError(
    () =>
      mixSession.mix({
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        layers: [
          { clip: "missing", time_s: 0.4, weight: 0.5, mode: "override" },
        ],
      }),
    "mix_error",
    0,
  );
  check(
    mixUnknownClip.kind === "unknown_clip" &&
      mixUnknownClip.clip === "missing" &&
      mixUnknownClip.layer === 0,
    "mix unknown clip structured error",
  );
  const mixStale = expectError(
    () =>
      mixSession.mix({
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        layers: [],
        base_revision: 7,
      }),
    "stale_revision",
    0,
  );
  check(
    mixStale.expected === 7 && mixStale.actual === 0,
    "mix stale expected/actual",
  );
  expectError(
    () =>
      mixSession.mix({
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        layers: [],
        base_revision: -1,
      }),
    "invalid_argument",
    0,
  );
  check(mixSession.revision === 0, "mix calls keep revision 0");
  check(
    JSON.stringify(mixSession.snapshot()) === JSON.stringify(mixBefore),
    "mix calls leave snapshot unchanged",
  );
  check(
    mixSession.setKeyframe(0, {
      clip: "idle",
      node: "arm",
      channel: "rotation",
      time_s: 0.4,
      value: 0.5,
      interpolation: { mode: "linear" },
    }) === 1,
    "mix fixture edit revision 1",
  );
  const mixAfterEdit = mixSession.snapshot();
  const mixedAfterEdit = mixSession.mix({
    pose: null,
    skin: "default",
    discrete_policy: "topmost_active_layer",
    layers: [{ clip: "idle", time_s: 0.4, weight: 1.0, mode: "override" }],
    base_revision: 1,
  });
  check(mixedAfterEdit.revision === 1, "mix after edit keeps revision 1");
  check(
    JSON.stringify(mixSession.snapshot()) === JSON.stringify(mixAfterEdit),
    "mix after edit leaves snapshot unchanged",
  );
  check(
    mixSession.undo(1) === 2,
    "mix did not add history; undo reverts the edit",
  );

  const fadeBefore = mixSession.snapshot();
  const fade = (blend: number) =>
    mixSession.crossfade({
      from_clip: "idle",
      from_time_s: 0.4,
      to_clip: "other",
      to_time_s: 0.4,
      blend,
      mask: null,
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      base_revision: 2,
    });
  const fadeStart = fade(0.0);
  check(fadeStart.revision === 2, "crossfade revision unchanged");
  close(
    mixLocal(fadeStart.sample, "arm")!.rotation_rad,
    0.25,
    "crossfade from endpoint arm",
  );
  close(
    mixLocal(fadeStart.sample, "body")!.translation.x,
    0.02,
    "crossfade from endpoint body",
  );
  const fadeEnd = fade(1.0);
  close(
    mixLocal(fadeEnd.sample, "arm")!.rotation_rad,
    0.75,
    "crossfade to endpoint arm",
  );
  close(
    mixLocal(fadeEnd.sample, "body")!.translation.x,
    0.1,
    "crossfade to endpoint body",
  );
  const fadeMid = fade(0.5);
  close(
    mixLocal(fadeMid.sample, "arm")!.rotation_rad,
    0.5,
    "crossfade midpoint arm",
  );
  close(
    mixLocal(fadeMid.sample, "arm")!.scale.x,
    1.02,
    "crossfade midpoint scale",
  );
  close(
    mixLocal(fadeMid.sample, "body")!.translation.x,
    0.06,
    "crossfade midpoint body",
  );
  check(
    JSON.stringify(fade(0.5)) === JSON.stringify(fadeMid),
    "crossfade deterministic",
  );
  const fadeInvalid = expectError(
    () => fade(1.5),
    "mix_error",
    2,
  );
  check(
    fadeInvalid.kind === "invalid_blend",
    "crossfade invalid blend structured error",
  );
  const fadeStale = expectError(
    () =>
      mixSession.crossfade({
        from_clip: "idle",
        from_time_s: 0.4,
        to_clip: "other",
        to_time_s: 0.4,
        blend: 0.5,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        base_revision: 7,
      }),
    "stale_revision",
    2,
  );
  check(
    fadeStale.expected === 7 && fadeStale.actual === 2,
    "crossfade stale expected/actual",
  );
  check(mixSession.revision === 2, "crossfade calls keep revision 2");
  check(
    JSON.stringify(mixSession.snapshot()) === JSON.stringify(fadeBefore),
    "crossfade calls leave snapshot unchanged",
  );
  check(
    mixSession.redo(2) === 3,
    "crossfade did not alter history; redo still restores the edit",
  );
  mixSession.dispose();

  const retargetTarget: import("../src/session/index").AnimDocument =
    JSON.parse(rigText);
  for (const constraint of retargetTarget.constraints) constraint.enabled = false;
  {
    const body = retargetTarget.skeleton.nodes.find(
      (node) => node.id === "body",
    )!;
    body.rest.translation = { x: 0.25, y: 3.0 };
    body.rest.scale = { x: 2.0, y: 2.0 };
    body.local = JSON.parse(JSON.stringify(body.rest));
    const arm = retargetTarget.skeleton.nodes.find(
      (node) => node.id === "arm",
    )!;
    arm.rest.translation = { x: 1.5, y: 0.5 };
    arm.rest.rotation_rad = 0.5;
    arm.rest.scale = { x: 2.0, y: 4.0 };
    arm.local = JSON.parse(JSON.stringify(arm.rest));
  }
  const retargetSource: import("../src/session/index").AnimDocument =
    JSON.parse(rigText);
  for (const constraint of retargetSource.constraints) {
    constraint.enabled = false;
  }
  {
    const clip = retargetSource.clips[0];
    const arm = clip.transform_tracks.find((track) => track.node === "arm")!;
    arm.rotation[0].time_s = 0.137;
    arm.rotation[1].time_s = 0.413;
    arm.rotation[2].time_s = 0.871;
    clip.events[0].time_s = 0.137;
    clip.events[1].time_s = 0.913;
  }
  const retargetSession = await createAnimatorSession();
  check(
    retargetSession.loadJson(JSON.stringify(retargetTarget)) === 0,
    "retarget target load revision 0",
  );
  const retargetBefore = retargetSession.snapshot();
  const retargetRequest = (
    source: string,
    format: "json" | "ron",
    targetClip: string,
    overrides: Partial<RetargetRequest> = {},
  ): RetargetRequest => ({
    source,
    source_format: format,
    source_clip: "idle",
    target_clip: targetClip,
    node_map: {
      root: "root",
      body: "body",
      arm: "arm",
      ik_target: "ik_target",
    },
    translation_scale: { x: 2.0, y: 0.5 },
    slot_map: { arm_slot: "arm_slot" },
    attachment_map: { arm_rect: "arm_rect", hand_circle: "hand_circle" },
    mask_map: {},
    ...overrides,
  });
  const retargetPreview = retargetSession.retarget(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      base_revision: 0,
    }),
  );
  check(retargetPreview.revision === 0, "retarget preview revision 0");
  const retargetClip = retargetPreview.clip;
  check(
    retargetClip.id === "idle_tall" &&
      retargetClip.name === "Idle" &&
      retargetClip.duration_s === 1.0 &&
      retargetClip.looping === true &&
      retargetClip.mask === "upper" &&
      retargetClip.events[0].time_s === 0.137 &&
      retargetClip.events[1].time_s === 0.913,
    "retarget clip metadata and events",
  );
  const retargetBody = retargetClip.transform_tracks.find(
    (track) => track.node === "body",
  )!;
  check(
    Math.abs(retargetBody.translation[0].value.x - 0.25) < 1e-12 &&
      Math.abs(retargetBody.translation[1].value.x - 0.35) < 1e-12 &&
      Math.abs(retargetBody.translation[0].value.y - 3.0) < 1e-12,
    "retarget body rest-relative deltas",
  );
  const retargetArm = retargetClip.transform_tracks.find(
    (track) => track.node === "arm",
  )!;
  check(
    retargetArm.rotation.length === 4 &&
      retargetArm.rotation[0].time_s === 0.137 &&
      retargetArm.rotation[1].time_s === 0.413 &&
      retargetArm.rotation[2].time_s === 0.871 &&
      retargetArm.rotation[1].interpolation.mode === "linear" &&
      retargetArm.rotation[2].interpolation.mode === "cubic_bezier" &&
      Math.abs(retargetArm.rotation[0].value - 0.5) < 1e-12 &&
      Math.abs(retargetArm.rotation[1].value - 0.75) < 1e-12 &&
      Math.abs(retargetArm.rotation[2].value - 0.35) < 1e-12,
    "retarget fractional keys and rotation deltas",
  );
  check(
    retargetClip.attachment_tracks[0].slot === "arm_slot" &&
      retargetClip.attachment_tracks[0].keys[0].attachment === "arm_rect" &&
      retargetClip.draw_order_tracks[0].slot === "arm_slot",
    "retarget discrete tracks",
  );
  check(
    retargetSession.revision === 0 &&
      JSON.stringify(retargetSession.snapshot()) ===
        JSON.stringify(retargetBefore),
    "retarget preview leaves revision, snapshot and history unchanged",
  );

  const retargetStale = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          base_revision: 7,
        }),
      ),
    "stale_revision",
    0,
  );
  check(
    retargetStale.expected === 7 && retargetStale.actual === 0,
    "retarget stale expected/actual",
  );
  expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          base_revision: -1,
        }),
      ),
    "invalid_argument",
    0,
  );
  const retargetBadMap = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          node_map: {
            root: "root",
            body: "body",
            arm: "ghost",
            ik_target: "ik_target",
          },
        }),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetBadMap.kind === "unknown_target_node" &&
      retargetBadMap.node === "ghost",
    "retarget bad node map structured error",
  );
  const retargetDuplicateMap = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          node_map: {
            root: "root",
            body: "body",
            arm: "arm",
            ik_target: "arm",
          },
        }),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetDuplicateMap.kind === "duplicate_target_node" &&
      retargetDuplicateMap.source === "ik_target" &&
      retargetDuplicateMap.target === "arm",
    "retarget duplicate map structured error",
  );
  const retargetUnmapped = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          node_map: { root: "root", body: "body", ik_target: "ik_target" },
        }),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetUnmapped.kind === "unmapped_track_node" &&
      retargetUnmapped.node === "arm",
    "retarget unmapped track structured error",
  );
  const retargetBadSlot = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
          slot_map: { ghost_slot: "arm_slot" },
        }),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetBadSlot.kind === "unknown_source_slot" &&
      retargetBadSlot.slot === "ghost_slot",
    "retarget bad slot map structured error",
  );
  const retargetBadSource = expectError(
    () =>
      retargetSession.retarget(
        retargetRequest("not a document", "json", "idle_tall"),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetBadSource.kind === "invalid_source_document",
    "retarget invalid source structured error",
  );
  const retargetSourceConstraint = expectError(
    () =>
      retargetSession.retarget(retargetRequest(rigText, "json", "idle_tall")),
    "retarget_error",
    0,
  );
  check(
    retargetSourceConstraint.kind === "unsupported_constraint" &&
      retargetSourceConstraint.document === "source" &&
      retargetSourceConstraint.constraint === "upper_ik",
    "retarget enabled source constraint structured error",
  );
  check(
    retargetSession.revision === 0 &&
      JSON.stringify(retargetSession.snapshot()) ===
        JSON.stringify(retargetBefore),
    "retarget failures leave revision and snapshot unchanged",
  );
  const targetEnabledSession = await createAnimatorSession();
  check(
    targetEnabledSession.loadJson(rigText) === 0,
    "target enabled constraint load",
  );
  const targetEnabledBefore = targetEnabledSession.snapshot();
  const retargetTargetConstraint = expectError(
    () =>
      targetEnabledSession.retarget(
        retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall"),
      ),
    "retarget_error",
    0,
  );
  check(
    retargetTargetConstraint.kind === "unsupported_constraint" &&
      retargetTargetConstraint.document === "target" &&
      retargetTargetConstraint.constraint === "upper_ik",
    "retarget enabled target constraint structured error",
  );
  check(
    JSON.stringify(targetEnabledSession.snapshot()) ===
      JSON.stringify(targetEnabledBefore),
    "retarget target constraint failure leaves snapshot unchanged",
  );
  targetEnabledSession.dispose();

  const ronSourceSession = await createAnimatorSession();
  check(
    ronSourceSession.loadJson(JSON.stringify(retargetSource)) === 0,
    "RON source session load",
  );
  const sourceRon = ronSourceSession.exportRon().document;
  ronSourceSession.dispose();
  const retargetRon = retargetSession.retarget(
    retargetRequest(sourceRon, "ron", "idle_ron", {
      translation_scale: { x: 1.0, y: 1.0 },
    }),
  );
  check(
    retargetRon.clip.id === "idle_ron" &&
      retargetRon.clip.transform_tracks.find((track) => track.node === "arm")!
        .rotation[1].time_s === 0.413,
    "retarget RON external source",
  );
  check(
    retargetSession.revision === 0 &&
      JSON.stringify(retargetSession.snapshot()) ===
        JSON.stringify(retargetBefore),
    "retarget RON preview leaves snapshot unchanged",
  );

  const retargetDocument = JSON.parse(
    JSON.stringify(retargetBefore.document),
  ) as import("../src/session/index").AnimDocument;
  retargetDocument.clips.push(retargetClip);
  const retargetInsert = retargetSession.apply(0, {
    type: "replace_document",
    document: retargetDocument,
  });
  check(retargetInsert === 1, "retarget inserted as one undoable edit");
  check(
    retargetSession.snapshot().document.clips.length === 2,
    "retarget clip inserted",
  );
  const retargetSample = retargetSession.sample({
    clip: "idle_tall",
    pose: null,
    skin: "default",
    time_s: 0.413,
  });
  close(
    retargetSample.nodes.find((node) => node.id === "arm")!.local.rotation_rad,
    0.75,
    "retargeted clip samples fractional key",
  );
  const retargetExport = retargetSession.exportRon();
  check(
    retargetExport.revision === 1 &&
      retargetExport.document.includes("idle_tall"),
    "retarget export contains inserted clip",
  );
  check(
    retargetSession.undo(1) === 2 &&
      JSON.stringify(retargetSession.snapshot().document) ===
        JSON.stringify(retargetBefore.document),
    "retarget insertion undo restores document",
  );
  retargetSession.dispose();

  const proceduralSession = await createAnimatorSession();
  check(
    proceduralSession.loadJson(orbitText) === 0,
    "procedural preview session load",
  );
  const proceduralBefore = proceduralSession.snapshot();
  const proceduralRest = proceduralSession.sample({
    clip: null,
    pose: null,
    skin: "orbit",
    time_s: 0,
  });
  const restLocal = (node: string) => {
    const found = proceduralRest.nodes.find((entry) => entry.id === node);
    check(found, `rest pose contains ${node}`);
    return found.local;
  };
  const easing = {
    control1: { x: 0.37, y: 0 },
    control2: { x: 0.63, y: 1 },
  };
  const breathingRequest: BreathingRequest = {
    clip: "breath_preview",
    name: "Breathing Preview",
    torso: "pelvis",
    duration_s: 2,
    torso_translation_units: { x: 0, y: 0.5 },
    torso_rotation_rad: 0.25,
    easing,
    base_revision: proceduralBefore.revision,
  };
  const breathingPreview = proceduralSession.generateBreathing(breathingRequest);
  check(
    breathingPreview.revision === 0 &&
      breathingPreview.clip.id === "breath_preview" &&
      breathingPreview.clip.name === "Breathing Preview" &&
      breathingPreview.clip.duration_s === 2 &&
      breathingPreview.clip.looping,
    "typed breathing preview clip",
  );
  const breathingTrack = breathingPreview.clip.transform_tracks.find(
    (track) => track.node === "pelvis",
  );
  check(breathingTrack, "breathing preview keyed torso");
  const restPelvis = restLocal("pelvis");
  check(
    breathingTrack.translation.length === 3 &&
      breathingTrack.rotation.length === 3 &&
      breathingTrack.translation[0].time_s === 0 &&
      breathingTrack.translation[1].time_s === 1 &&
      breathingTrack.translation[2].time_s === 2 &&
      breathingTrack.translation[0].value.y === restPelvis.translation.y &&
      breathingTrack.translation[1].value.y === restPelvis.translation.y + 0.5 &&
      breathingTrack.rotation[1].value === restPelvis.rotation_rad + 0.25 &&
      breathingTrack.rotation[0].interpolation.mode === "cubic_bezier",
    "breathing preview rest-relative peak and loop seam",
  );

  const walkRequest: WalkCycleRequest = {
    clip: "walk_preview",
    name: "Walk Preview",
    bindings: {
      left_leg: "thigh.L",
      right_leg: "thigh.R",
      left_arm: "upper_arm.L",
      right_arm: "upper_arm.R",
      torso: "pelvis",
    },
    duration_s: 1.2,
    leg_swing_rad: 0.5,
    arm_swing_rad: 0.3,
    torso_bob_units: { x: 0, y: 0.2 },
    phases: {
      leg_phase_offset_cycles: 0.5,
      arm_phase_offset_cycles: 0.5,
      torso_phase_offset_cycles: 0,
    },
    easing,
    base_revision: proceduralBefore.revision,
  };
  const walkPreview = proceduralSession.generateWalkCycle(walkRequest);
  check(
    walkPreview.revision === 0 &&
      walkPreview.clip.id === "walk_preview" &&
      walkPreview.clip.name === "Walk Preview" &&
      walkPreview.clip.duration_s === 1.2 &&
      walkPreview.clip.looping &&
      walkPreview.clip.transform_tracks.length === 5,
    "typed walk preview clip with torso bob",
  );
  check(
    JSON.stringify(proceduralSession.snapshot()) ===
      JSON.stringify(proceduralBefore) &&
      proceduralSession.revision === 0,
    "procedural previews leave revision and snapshot unchanged",
  );

  const proceduralStale = expectError(
    () =>
      proceduralSession.generateBreathing({
        ...breathingRequest,
        base_revision: 1,
      }),
    "stale_revision",
    0,
  );
  check(
    proceduralStale.expected === 1 && proceduralStale.actual === 0,
    "procedural stale expected/actual",
  );
  const proceduralParse = expectError(
    () =>
      proceduralSession.generateWalkCycle({
        ...walkRequest,
        unexpected_field: true,
      } as WalkCycleRequest),
    "parse_error",
    0,
  );
  check(
    proceduralParse.message.includes("unexpected_field"),
    "procedural parse error identifies unknown field",
  );
  const proceduralCollision = expectError(
    () =>
      proceduralSession.generateWalkCycle({ ...walkRequest, clip: "wave" }),
    "procedural_error",
    0,
  );
  check(
    proceduralCollision.kind === "duplicate_clip" &&
      proceduralCollision.clip === "wave",
    "procedural duplicate clip collision",
  );
  const proceduralUnknownBinding = expectError(
    () =>
      proceduralSession.generateBreathing({
        ...breathingRequest,
        torso: "missing_torso",
      }),
    "procedural_error",
    0,
  );
  check(
    proceduralUnknownBinding.kind === "unknown_binding_node" &&
      proceduralUnknownBinding.role === "torso" &&
      proceduralUnknownBinding.node === "missing_torso",
    "procedural unknown binding structured error",
  );
  const proceduralDuplicateBinding = expectError(
    () =>
      proceduralSession.generateWalkCycle({
        ...walkRequest,
        bindings: {
          ...walkRequest.bindings,
          right_leg: "thigh.L",
        },
      }),
    "procedural_error",
    0,
  );
  check(
    proceduralDuplicateBinding.kind === "duplicate_binding" &&
      proceduralDuplicateBinding.first === "left_leg" &&
      proceduralDuplicateBinding.second === "right_leg" &&
      proceduralDuplicateBinding.node === "thigh.L",
    "procedural duplicate binding structured error",
  );
  const proceduralTorsoBob = expectError(
    () =>
      proceduralSession.generateWalkCycle({
        ...walkRequest,
        bindings: { ...walkRequest.bindings, torso: null },
      }),
    "procedural_error",
    0,
  );
  check(
    proceduralTorsoBob.kind === "torso_bob_without_binding",
    "procedural torso bob without binding error",
  );
  const proceduralEasing = expectError(
    () =>
      proceduralSession.generateBreathing({
        ...breathingRequest,
        easing: { ...easing, control1: { x: 2, y: 0 } },
      }),
    "procedural_error",
    0,
  );
  check(
    proceduralEasing.kind === "invalid_easing" &&
      proceduralEasing.parameter === "easing.control1.x",
    "procedural invalid easing structured error",
  );
  const proceduralRange = expectError(
    () =>
      proceduralSession.generateWalkCycle({
        ...walkRequest,
        leg_swing_rad: 4,
      }),
    "procedural_error",
    0,
  );
  check(
    proceduralRange.kind === "parameter_out_of_range" &&
      proceduralRange.parameter === "leg_swing_rad" &&
      proceduralRange.value === 4 &&
      proceduralRange.min === -Math.PI &&
      proceduralRange.max === Math.PI,
    "procedural range structured error",
  );
  check(
    JSON.stringify(proceduralSession.snapshot()) ===
      JSON.stringify(proceduralBefore) &&
      proceduralSession.revision === 0,
    "procedural failures leave revision and snapshot unchanged",
  );

  const proceduralDocument = JSON.parse(
    JSON.stringify(proceduralBefore.document),
  ) as import("../src/session/index").AnimDocument;
  proceduralDocument.clips.push(breathingPreview.clip, walkPreview.clip);
  const proceduralInsert = proceduralSession.apply(0, {
    type: "replace_document",
    document: proceduralDocument,
  });
  check(proceduralInsert === 1, "procedural clips inserted as one edit");
  check(
    proceduralSession.snapshot().document.clips.length === 3,
    "procedural clips present after single replace_document",
  );
  const breathingSample = proceduralSession.sample({
    clip: "breath_preview",
    pose: null,
    skin: "orbit",
    time_s: 1,
  });
  const sampledPelvis = breathingSample.nodes.find(
    (node) => node.id === "pelvis",
  )!;
  close(
    sampledPelvis.local.translation.y,
    restPelvis.translation.y + 0.5,
    "breathing clip samples translation peak",
  );
  close(
    sampledPelvis.local.rotation_rad,
    restPelvis.rotation_rad + 0.25,
    "breathing clip samples rotation peak",
  );
  const walkSample = proceduralSession.sample({
    clip: "walk_preview",
    pose: null,
    skin: "orbit",
    time_s: 0,
  });
  const localRotation = (node: string) =>
    walkSample.nodes.find((entry) => entry.id === node)!.local.rotation_rad;
  close(
    localRotation("thigh.L"),
    restLocal("thigh.L").rotation_rad + 0.5,
    "walk clip samples left leg swing",
  );
  close(
    localRotation("thigh.R"),
    restLocal("thigh.R").rotation_rad - 0.5,
    "walk clip samples opposed right leg swing",
  );
  close(
    walkSample.nodes.find((entry) => entry.id === "pelvis")!.local.translation.y,
    restPelvis.translation.y + 0.2,
    "walk clip samples torso bob",
  );

  check(proceduralSession.undo(1) === 2, "procedural insert undo revision 2");
  check(
    JSON.stringify(proceduralSession.snapshot().document) ===
      JSON.stringify(proceduralBefore.document),
    "procedural undo restores document",
  );
  check(proceduralSession.redo(2) === 3, "procedural insert redo revision 3");
  check(
    proceduralSession.snapshot().document.clips.length === 3,
    "procedural redo restores inserted clips",
  );
  const proceduralJson = proceduralSession.exportJson();
  const proceduralRon = proceduralSession.exportRon();
  check(
    proceduralJson.revision === 3 &&
      proceduralJson.document.includes("breath_preview") &&
      proceduralJson.document.includes("walk_preview") &&
      proceduralRon.revision === 3 &&
      proceduralRon.document.includes("breath_preview") &&
      proceduralRon.document.includes("walk_preview"),
    "procedural export contains generated clips",
  );
  proceduralSession.dispose();

  const reopened = await createAnimatorSession();
  check(reopened.loadRon(proceduralRon.document) === 0, "procedural reopen RON");
  const reopenedSnapshot = reopened.snapshot();
  check(
    reopenedSnapshot.document.clips.length === 3,
    "procedural reopen keeps generated clips",
  );
  const reopenedBreathing = reopened.sample({
    clip: "breath_preview",
    pose: null,
    skin: "orbit",
    time_s: 1,
  });
  close(
    reopenedBreathing.nodes.find((node) => node.id === "pelvis")!.local
      .translation.y,
    restPelvis.translation.y + 0.5,
    "reopened breathing clip samples peak",
  );
  const reopenedWalk = reopened.sample({
    clip: "walk_preview",
    pose: null,
    skin: "orbit",
    time_s: 0,
  });
  close(
    reopenedWalk.nodes.find((node) => node.id === "thigh.L")!.local
      .rotation_rad,
    restLocal("thigh.L").rotation_rad + 0.5,
    "reopened walk clip samples swing",
  );
  reopened.dispose();

  session.dispose();
  check(session.disposed, "session disposed");
  session.dispose();
  expectError(() => session.snapshot(), "disposed", 4);
  fromRon.dispose();
  fromJson.dispose();
  eventSession.dispose();

  return {
    frame18: {
      time_s: frame18.time_s,
      drawables: frame18.drawables.length,
      forearm_tx: forearm.world.tx,
      forearm_ty: forearm.world.ty,
    },
    revisions: { edit: 1, undo: 2, redo: 3, batch: 4 },
    playback: { start_events: started.batch.events.length },
    motion: {
      nodes: motion.report.nodes.length,
      samples_evaluated: motion.report.samples_evaluated,
      contact_slide: motion.report.contacts[0].max_slide_units,
      joint_deviation: motion.report.joint_limits[0].max_deviation_rad,
    },
    mix: {
      levels: [
        fadeStart.revision,
        fadeEnd.revision,
        fadeMid.revision,
      ],
      mid_arm_rotation: mixLocal(fadeMid.sample, "arm")!.rotation_rad,
    },
  };
}
