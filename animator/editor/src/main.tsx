/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { installTooltips } from "./tooltips";
import "./autoKey.css";
import { KeyToolbar, useMultiKeys } from "./MultiKeys";
import { resolveShortcut } from "./shortcuts";
import {
  Activity,
  Bone,
  Blend,
  Box,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Crosshair,
  Diamond,
  Focus,
  Gauge,
  Grid2X2,
  Ghost,
  Spline,
  Pin,
  Eye,
  EyeOff,
  Hand,
  Layers,
  Minus,
  MousePointer2,
  Pause,
  Play,
  Plus,
  Repeat2,
  Undo2,
  Redo2,
  ScanEye,
  Search,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  StepBack,
  StepForward,
  X,
  type LucideIcon,
} from "lucide-react";
import { zoomBy, type Camera } from "./editorCamera";
import { fitStageCamera } from "./stageFit";
import { stageGrid } from "./editorCamera";
import {
  RendererChoiceSelect,
  RendererStatusLine,
} from "./renderer/Status";
import { WebGpuStage } from "./renderer/WebGpuStage";
import { releaseStageHost } from "./renderer/stageHost";
import { StageOverlays } from "./renderer/overlays/StageOverlays";
import { MeshOverlays } from "./renderer/overlays/MeshOverlays";
import { blendedCorrectiveOffsets, deformVertices } from "./renderer/overlays/meshPreview";
import { MeshSetup } from "./MeshSetup";
import { MeshWeights, MeshWeightPick } from "./MeshWeightPanel";
import { weightParts } from "./meshWeights";
import { WeightBrush } from "./WeightBrush";
import {
  browserRendererStorage,
  queryRendererChoice,
  readRendererChoice,
  writeRendererChoice,
  type RendererStatus,
} from "./renderer/choice";
import { ReferenceControls, useReferenceMedia } from "./reference";
import { StageGuides } from "./renderer/reference/StageGuides";
import { AudioReferenceControls, useReferenceAudio } from "./audio";
import { fps, modes, type Mode } from "./model";
import { overlaySampler, speedPathSampler } from "./overlays";
import {
  pinPose,
  pinnedPoseLabel,
  type PinnedPose,
} from "./pinnedPose";
import { formatSpeed, speedGradientCss } from "./motionPath";
import {
  balanceRelationLabel,
  buildBalanceOverlay,
  formatBalanceDistance,
  formatOverlayPoint,
  sampleBounds,
  type RenderedSilhouette,
} from "./silhouetteBalance";
import { createAnimatorSession } from "./session";
import { influenceTargets, weightColors } from "./influence";
import { angleForStage, sampleForStage } from "./sampleForStage";
import { previewPosePlan } from "./video/capture/preview";
import { documentAssets } from "./capture/assets";
import { SilhouetteProbe } from "./capture/silhouette";
import { ProjectFiles, type PortableGuard, type Project } from "./ProjectFiles";
import type { AtlasHighlight } from "./projectUi/atlasPages";
import { SetupBones } from "./RigSetup";
import { SkeletonEdit } from "./skeleton/SkeletonEdit";
import { addNodeCommand, nextJointId, placementLocal } from "./skeleton/edit";
import { RigSemantics } from "./RigSemantics";
import { LandmarkProposalsPanel } from "./LandmarkProposals";
import { AutoRigPanel } from "./AutoRig";
import { ConstraintSetup } from "./modifiers/Host";
import { ImageAssets } from "./imageAssets";
import { createBundledPackAssets } from "./examples/bundledCharacters";
import { requiredImageIds } from "./assets/ImageBindings";
import { SlotSetup } from "./SlotSetup";
import { keyedTranslationHandles, previewGesture } from "./gizmo/pose";
import { deformBonePath } from "./pathDeform.ts";
import { SlotKeys } from "./SlotKeys";
import { TransformFields, timelineRows } from "./live";
import { channelKeys } from "./keyBatch";
import { CurveEditor } from "./Graph";
import { ClipLibrary } from "./ClipLibrary";
import { VariantsDialog } from "./VariantsDialog";
import { EditingLocks } from "./EditingLocks";
import { PoseLibrary } from "./PoseLibrary";
import { LayerManager } from "./LayerManager";
import { AssemblyPanel } from "./assembly/AssemblyPanel";
import { layerDocumentCommand } from "./layers";
import { poseDocumentCommand } from "./poses";
import { MotionPanel } from "./MotionPanel";
import { PoseChecks } from "./PoseChecksPanel";
import type { PosePart } from "./poseValidation";
import { Mixer, mixSample } from "./Mixer";
import {
  browserMixStorage,
  loadMix,
  pruneMix,
  saveMix,
  type MixState,
} from "./mixer/store";
import { LayoutMenu } from "./layout/LayoutMenu";
import {
  browserLayoutStorage,
  clampLayout,
  defaultLayout,
  loadLayout,
  saveLayout,
  type LayoutState,
  type PanelId,
} from "./layout/store";
import { AnglePanel, useAngle } from "./Angle";
import { KeyLabels, KeyLanes } from "./KeyLanes";
import { MaskHandles } from "./MaskHandles";
import { MaskKeyLane } from "./MaskKeyLane";
import { maskById } from "./maskKeys";
import {
  EventEditor,
  EventLabel,
  EventMarkers,
  RecentEvents,
  usePlayback,
} from "./Events";
import { NoteEditor, NoteLabel, NoteMarkers } from "./Notes";
import type {
  Command,
  MeshCorrectiveCommand,
  MeshVertexCommand,
  SetMeshVertexWeights,
  TransformChannel,
} from "./session/commands";
import type { AnimDocument } from "./session/types";
import orbit from "../demo/orbit.json?raw";
import "./style.css";
import { VideoExport } from "./video/VideoExport";
import { ReviewPlayerExport } from "./review/ReviewPlayerExport";
import { appVersion } from "./version";
import { ActivityConsole, ActivityFooter } from "./activity/ActivityConsole";
import { recordActivity } from "./activity/store";
import type { ActivityKey } from "./activity/types";

/** Comparable text of the framing an automatic fit installed on the camera. */
function cameraKey(camera: Camera) {
  return JSON.stringify([
    camera.x,
    camera.y,
    camera.zoom,
    camera.center?.x ?? null,
    camera.center?.y ?? null,
  ]);
}

function Tool({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className="tool"
      onClick={onClick}
    >
      <Icon size={16} />
    </button>
  );
}
function Split({
  axis,
  resize,
}: {
  axis: "x" | "y";
  resize: (delta: number) => void;
}) {
  const pos = useRef<number | null>(null);
  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      className={"split " + axis}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        pos.current = axis === "x" ? e.clientX : e.clientY;
      }}
      onLostPointerCapture={() => (pos.current = null)}
      onPointerMove={(e) => {
        if (pos.current !== null) {
          const n = axis === "x" ? e.clientX : e.clientY;
          resize(n - pos.current);
          pos.current = n;
        }
      }}
    />
  );
}
const origin: Camera = { x: 0, y: 0, zoom: 1, fit: "open" };
const clamp = (x: number, min: number, max: number) =>
  Math.max(min, Math.min(x, max));
const pad = (n: number) => String(n).padStart(2, "0");
const icons = [Box, Diamond, Activity, ScanEye];
// Channel order shared by the timeline lanes and the track summary dots.
const channelOrder: TransformChannel[] = [
  "translation",
  "rotation",
  "scale",
  "shear",
];
function displayLabels(items: readonly { name: string; id: string }[]) {
  const labels = items.map(item => item.name || item.id);
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  return labels.map((label, i) => repeated.has(label) ? `${label} · ${items[i].id}` : label);
}

function Workspace({ initial }: { initial: Project }) {
  const assetEpoch = useRef(0);
  const [{ project, generation }, setProject] = useState({
    project: initial,
    generation: 0,
  });
  const { session } = project;
  useEffect(() => () => session.dispose(), [session]);
  // A project switch remounts the workspace, so no editor state outlives it.
  return (
    <AnimatorEditor
      key={generation}
      assetEpoch={assetEpoch}
      project={project}
      opened={(next) =>
        flushSync(() =>
          setProject({ project: next, generation: generation + 1 }),
        )
      }
    />
  );
}
function AnimatorEditor({
  assetEpoch,
  project,
  opened,
}: {
  assetEpoch: React.RefObject<number>;
  project: Project;
  opened: (next: Project) => void;
}) {
  const { session } = project;
  const portableGuard = useRef<PortableGuard>(null);
  const media = useReferenceMedia();
  function invalidateAssets() { assetEpoch.current++; }
  const ghost = {
    ...media,
    select(file?: File) { invalidateAssets(); media.select(file); },
    fail: React.useCallback((url: string) => {
      assetEpoch.current++;
      media.fail(url);
    }, [assetEpoch, media.fail]),
  };
  const [autoKey, setAutoKey] = useState(true);
  const [snapshot, refresh] = useState(() => session.snapshot());
  const { document: doc, revision } = snapshot;
  const content = React.useMemo(() => JSON.stringify(doc), [doc]);
  const [saved, markSaved] = useState(project.fresh ? null : content);
  // Session-local baseline for the Versions comparison: captured once when this
  // editor mounts, which is one project open, kept across edits and replaced
  // only by an explicit user action. A project switch remounts the editor.
  const [baseline, setBaseline] = useState(() => ({
    label: "Opened",
    revision,
    text: content,
  }));
  const [images] = useState(() => project.images ?? new ImageAssets());
  // Carry the retired registry's load counter across swaps and workspace remounts,
  // even when an in-place document load resets the same session to revision zero.
  React.useLayoutEffect(() => () => {
    assetEpoch.current += images.loadStarts + 1;
  }, [assetEpoch, images]);
  const imageGeneration = React.useSyncExternalStore(
    React.useCallback((fn) => images.subscribe(fn), [images]),
    () => images.generation,
  );
  const [savedImages, markImagesSaved] = useState<number | null>(imageGeneration);
  const dirty = saved !== content || savedImages !== imageGeneration;
  // Renderer. The Rust renderer is the only stage and mounts its own isolated
  // canvas; WebGPU is tried first and WebGL2 on a canvas of its own is the
  // fallback. A failure only swaps the presentation, so the session, its
  // revision and unsaved edits stay exactly as they were.
  const rendererChoice = React.useMemo(
    () =>
      queryRendererChoice(window.location.search) ??
      readRendererChoice(browserRendererStorage()),
    [],
  );
  const [rendererStatus, setRendererStatus] = React.useState<RendererStatus>({
    kind: "loading",
  });
  // A retry remounts the stage without touching the document; the counter is
  // the only thing that changes, so nothing else re-renders a new generation.
  const [stageAttempt, setStageAttempt] = React.useState(0);
  const gpuStage = rendererStatus.kind !== "fallback";
  const gpuRon = React.useMemo(() => {
    if (!gpuStage) return "";
    try {
      return session.exportRon().document;
    } catch {
      return "";
    }
  }, [gpuStage, revision]);
  const [skinId, setSkin] = useState(doc.default_skin);
  // Undo can remove a duplicated skin. Never sample a missing ID.
  const skin = doc.skins.some(s => s.id === skinId) ? skinId : doc.default_skin;
  const skinLabels = React.useMemo(() => displayLabels(doc.skins), [doc.skins]);
  const [clipId, setClipId] = useState<string | undefined>(
    project.initialClip ?? doc.clips[0]?.id,
  );
  const clipIndex = Math.max(0, doc.clips.findIndex((c) => c.id === clipId));
  const clip = doc.clips[clipIndex],
    end = Math.ceil((clip?.duration_s ?? 0) * fps);
  const interval = Math.max(4, Math.ceil(end / 16));
  const rig = React.useMemo(
    () => timelineRows(doc.skeleton.nodes, clip),
    [doc, clip],
  );
  const nextJoint = useRef(1);
  const imageIds = React.useMemo(() => requiredImageIds(doc), [doc]);
  const missing = React.useSyncExternalStore(
    React.useCallback((fn) => images.subscribe(fn), [images]),
    () => imageIds.filter((id) => !images.file(id)).length,
  );
  useEffect(() => () => images.dispose(), [images]);
  const [error, setError] = useState(project.notice ?? "");
  const report = React.useCallback((message: string) => {
    setError(message);
    if (message) {
      recordActivity({
        severity: "error",
        text: message,
        dedupeKey: `report:${message}`,
        dedupeWindowMs: 5000,
      });
    }
  }, []);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(project.fresh ? "Setup" : "Animate"),
    [selectionId, setSelection] = useState(doc.skeleton.nodes[0]?.id ?? "");
  const selected = rig.has(selectionId) ? selectionId : doc.skeleton.nodes[0]?.id ?? "";
  // Geometry editing owns every selection entry point until the mesh editor
  // closes. A joint, artwork, hierarchy or keyboard pick would otherwise swap
  // the selected bone and the edited mesh under a live vertex drag.
  const [geometryEditing, setGeometryEditing] = useState(false);
  const geometryEditingRef = useRef(false);
  // Weight authoring is a mesh mode with the same isolation: while the weights
  // panel is open, stage and hierarchy picks must not swap the selected bone
  // under the inspected vertex or a paint stroke.
  const [weightOpen, setWeightOpen] = useState(false),
    [weightPart, setWeightPart] = useState(""),
    [weightVertex, setWeightVertex] = useState<number>();
  // The skeleton panel arms stage placement, so a click adds one joint under
  // the selected parent instead of selecting artwork.
  const [placing, setPlacing] = useState(false);
  const select = React.useCallback(
    (id: string) => {
      if (geometryEditing || (weightOpen && mode === "Setup")) return;
      setSelection(id);
    },
    [geometryEditing, weightOpen],
  );
  const [frame, setFrame] = useState(0),
    [loop, setLoop] = useState(clip?.looping ?? false);
  // Attachment ids the atlas viewer links to the current stage/hierarchy
  // selection, painted as an outline over the live sample. UI state only.
  const [atlasLinks, setAtlasLinks] = useState<AtlasHighlight | null>(null);
  const playback = usePlayback(session, revision, clip, loop, setFrame, report);
  const { playing, play } = playback;
  const pauseForHelp = React.useCallback(() => play(false), [play]);
  const [eventIndex, editEvent] = useState<number | null>(null);
  const [noteIndex, editNote] = useState<number | null>(null);
  // The mask whose polygon handles and timeline keys the editor addresses.
  const [maskId, selectMask] = useState<string>();
  const selectedMask = maskById(doc.slot_range_masks ?? [], maskId);
  React.useLayoutEffect(() => editEvent(null), [revision, clipIndex]);
  React.useLayoutEffect(() => editNote(null), [revision, clipIndex]);
  const [camera, setCamera] = useState(origin),
    [grid, setGrid] = useState(true),
    [bones, setBones] = useState(!project.images),
    [influence, showInfluence] = useState(false),
    [meshId, setMeshId] = useState(""),
    [painting, setPainting] = useState(false),
    [reduce, setReduce] = useState(false),
    [radius, setRadius] = useState(32),
    [strength, setStrength] = useState(20),
    [onion, setOnion] = useState(false),
    [legendCompact, setLegendCompact] = useState(false),
    [legendInset, setLegendInset] = useState(0),
    [trail, setTrail] = useState(false),
    [pinned, setPinned] = useState<PinnedPose>(),
    [pinnedShown, showPinned] = useState(true),
    [speedOn, setSpeedOn] = useState(false),
    [balanceOn, setBalanceOn] = useState(false),
    [pan, setPan] = useState(false);
  // The Rust pane measures itself, so a fit frames the box the canvas fills.
  const stagePane = useRef<HTMLDivElement>(null);
  const [paneSize, setPaneSize] = useState({ width: 0, height: 0 });
  // Pane the automatic fit produced; a pane that later loses room refits only
  // while that framing is untouched.
  const fittedArea = useRef<{ width: number; height: number } | null>(null);
  const fittedCamera = useRef<string | null>(null);
  useEffect(() => {
    const element = stagePane.current;
    if (!element) return;
    const measure = () =>
      setPaneSize({
        width: element.clientWidth,
        height: element.clientHeight,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [gpuStage]);
  // Grid cell, grid placement and world-axis offsets the stage chrome paints
  // in the DOM, so the Rust pane reproduces the stage grid.
  const stageChrome = stageGrid(camera, doc.units.pixels_per_unit);
  // An automatic camera keeps the whole live clip framed. Choosing another clip
  // refits once, while a manual zoom or pan leaves the view where the user put
  // it and keeps it there across clip switches.
  //
  // The fit measures the sampled artwork, and the skin decides which artwork the
  // live clip draws: another skin is another extent, so it refits on the same
  // terms. Without that, a skin whose frame draws nothing leaves the camera on
  // the extent of the clip before it instead of the one the user returns to.
  // Setup samples the rest pose rather than the live clip, so entering or
  // leaving it is a content change for the same reason another clip is: the
  // extent on stage differs and an automatic camera must refit once.
  const restPose = mode === "Setup";
  const followedContent = useRef(`${restPose ? "" : clipId}\u0000${skin}`);
  useEffect(() => {
    const content = `${restPose ? "" : clipId}\u0000${skin}`;
    if (followedContent.current === content) return;
    followedContent.current = content;
    if (camera.follow) setCamera((current) => ({ ...current, fit: "request" }));
  }, [restPose, clipId, skin, camera.follow]);
  const [layout, setLayout] = useState<LayoutState>(() =>
    loadLayout(browserLayoutStorage(), {
      width: innerWidth,
      height: innerHeight,
    }),
  );
  const { left, right, bottom } = layout;
  const fitLayout = (next: LayoutState) =>
    clampLayout(next, { width: innerWidth, height: innerHeight });
  const togglePanel = (panel: PanelId) =>
    setLayout((current) =>
      fitLayout({
        ...current,
        hidden: current.hidden.includes(panel)
          ? current.hidden.filter((id) => id !== panel)
          : [...current.hidden, panel],
      }),
    );
  const resetLayout = () =>
    setLayout(defaultLayout({ width: innerWidth, height: innerHeight }));
  // Placement is editor state, not project data: persist it and shrink it when
  // the window becomes smaller than the sizes it was saved with.
  React.useEffect(() => saveLayout(browserLayoutStorage(), layout), [layout]);
  React.useEffect(() => {
    const fit = () =>
      setLayout((current) =>
        clampLayout(current, { width: innerWidth, height: innerHeight }),
      );
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);
  const [query, search] = useState(""),
    [collapsed, fold] = useState<string[]>([]);
  const preview = mode === "Preview",
    setup = mode === "Setup",
    graph = mode === "Graph",
    j = rig.get(selected);
  // The weights panel is a Setup mesh mode; leaving Setup releases stage
  // selection and the paint brush.
  React.useEffect(() => {
    if (!setup) setWeightOpen(false);
  }, [setup]);
  const [active, activate] = useState<TransformChannel>("rotation");
  // The transport steps in frames; a selected source key may be between them.
  const [exact, setExact] = useState<number | null>(null);
  // History can remove the selected clip or restore a shorter duration.
  React.useLayoutEffect(() => {
    setFrame(0);
    setExact(null);
  }, [clip?.id, clip?.duration_s]);
  // A pinned pose belongs to one opened rig, so another project starts clean.
  React.useLayoutEffect(() => setPinned(undefined), [project.filename]);
  React.useLayoutEffect(() => setLoop(clip?.looping ?? false), [clip?.id, clip?.looping]);
  const time_s = clip ? Math.min(exact ?? frame / fps, clip.duration_s) : 0;
  const guideAudio = useReferenceAudio({
    clip: clip?.id,
    clips: doc.clips,
    time_s,
    playing,
    clip_duration_s: clip?.duration_s ?? 0,
  });
  const clipLabels = React.useMemo(() => displayLabels(doc.clips), [doc.clips]);
  const [variantsOpen, openVariants] = React.useState(false);
  // Light and dark tint keys of the selected node's slots, for the timeline
  // strip. Editing stays in the Slot keys panel; a marker seeks to its time.
  const tintLanes = React.useMemo(
    () =>
      (clip?.color_tracks ?? []).flatMap((track) =>
        doc.slots.some(
          (slot) => slot.id === track.slot && slot.bone === selected,
        )
          ? track.keys.map((key) => ({
              slot: track.slot,
              layer: track.layer ?? ("Light" as const),
              time_s: key.time_s,
              interpolation: key.interpolation.mode,
            }))
          : [],
      ),
    [clip, doc.slots, selected],
  );
  const library = (
    <ClipLibrary
      key={JSON.stringify([revision, clip?.id, selected, skin])}
      target={{ session, snapshot, images, skin }}
      clips={doc.clips}
      clip={clip}
      pause={() => play(false)}
      variants={() => openVariants(true)}
      commit={(clips, selectedId, schema_version = doc.schema_version) => {
        session.apply(revision, {
          type: "replace_document",
          document: { ...doc, schema_version, clips },
        });
        setClipId(selectedId);
        if (setup) setMode("Animate");
        report("");
        refresh(session.snapshot());
      }}
    />
  );
  const [pathId, selectPath] = useState<string | null>(null);
  const pathKind = doc.constraints.find(c => c.id === pathId)?.kind;
  const [poseId, setPoseId] = useState("");
  // The animation layer stack is preview-only editor data: it persists per
  // project in browser storage and never enters the document or its history.
  const mixStorage = React.useMemo(browserMixStorage, []);
  const [mix, setMix] = React.useState<MixState>(() =>
    loadMix(mixStorage, project.filename, doc),
  );
  const angle = useAngle(doc, clip?.id, preview);
  React.useLayoutEffect(() => {
    // A layer whose clip or mask disappeared (undo, delete, another project)
    // is dropped instead of asking the runtime for an unknown id.
    const next = pruneMix(mix, doc);
    if (next !== mix) setMix(next);
  }, [doc, mix]);
  React.useLayoutEffect(() => {
    saveMix(mixStorage, project.filename, mix);
  }, [mixStorage, project.filename, mix]);

  // The Rust stage evaluates the committed Preview mix through one plan.
  // The plan carries no time: the transport alone advances the playhead, so
  // the stage never runs a second clock and never double-advances one frame.
  const gpuPlan = React.useMemo(() => {
    const primary = setup ? null : clip?.id ?? null;
    const visible =
      preview && !angle.active && primary
        ? mix.layers.filter((layer) => layer.enabled)
        : [];
    const crossfade =
      visible.length === 1 && visible[0].mode === "crossfade"
        ? {
            clip: visible[0].clip,
            offset_s: visible[0].offset,
            weight: visible[0].weight,
            mask: visible[0].mask || null,
          }
        : null;
    return JSON.stringify({
      skin,
      pose: null,
      clip: primary,
      layers: crossfade
        ? []
        : visible.map((layer) => ({
            clip: layer.clip,
            offset_s: layer.offset,
            weight: layer.weight,
            mode: layer.mode === "additive" ? "additive" : "override",
            mask: layer.mask || null,
            enabled: layer.enabled,
          })),
      crossfade,
    });
  }, [skin, setup, clip?.id, preview, angle.active, mix]);
  // Scrubbing and export share this render's immutable Preview settings. Only
  // the sample time, the chosen skin and the stage plan vary; stage overlays
  // are not pose inputs.
  const previewPose = React.useMemo(() => {
    if (!preview || !clip) return undefined;
    const { id } = clip;
    const { active, preset } = angle;
    const { degrees, mirrored } = angle.view;
    return {
      clip: id,
      mirrored: active && mirrored,
      /** Capture plan for one exported skin, so an export renders this pose. */
      plan(skin: string) {
        return previewPosePlan({
          clip: id,
          skin,
          stagePlan: gpuPlan,
          angle: preset?.joints.length
            ? { preset, angle_deg: degrees }
            : undefined,
        });
      },
      sample(skin: string, time_s: number) {
        const request = { clip: id, pose: null, skin, time_s };
        if (preset?.joints.length)
          return angleForStage(session, request, preset, degrees);
        if (!active && mix.layers.length) return mixSample(session, id, skin, time_s, mix);
        return sampleForStage(session, request);
      },
    };
  }, [
    session,
    preview,
    clip,
    mix,
    gpuPlan,
    angle.active,
    angle.preset,
    angle.view.degrees,
    angle.view.mirrored,
  ]);
  const [meshPreview, showMeshPreview] = React.useState<ReturnType<typeof sampleForStage>>();
  /** Draft document the Rust stage presents while a gizmo drag is live. */
  const [stageDraft, setStageDraft] = React.useState<{ ron: string }>();
  const { sample, sampleError } = React.useMemo(() => {
    try {
      if (previewPose) return { sample: previewPose.sample(skin, time_s) };
      return {
        sample: sampleForStage(session, {
          clip: setup ? null : clip?.id ?? null,
          pose: null,
          skin,
          time_s: setup ? 0 : time_s,
        }),
      };
    } catch (error) {
      // A different skin, clip or frame can exercise unsupported sampler features.
      return { sampleError: String(error) };
    }
  }, [session, snapshot, clip, skin, time_s, setup, previewPose]);
  const neighbors = React.useMemo(
    () => clip && overlaySampler(session, clip, skin),
    [session, snapshot, clip, skin],
  );
  const speedPath = React.useMemo(() => {
    if (mode !== "Animate" || !speedOn || !clip || sampleError)
      return undefined;
    try {
      return speedPathSampler(session, clip, skin)(selected);
    } catch (error) {
      return {
        points: [],
        min_speed_units_per_s: 0,
        max_speed_units_per_s: 0,
        peak_time_s: 0,
        stationary: true,
        error: `Motion path: ${String(error)}`,
      };
    }
  }, [mode, speedOn, clip, skin, selected, session, snapshot, sampleError]);
  // Direct path points for authored keys away from the playhead. Dragging one
  // writes that key at its own time and leaves the current pose alone.
  const pathPoints = React.useMemo(() => {
    if (mode !== "Animate" || !speedOn || !clip || sampleError || !sample || playing)
      return undefined;
    return keyedTranslationHandles(
      { session, snapshot, clip, skin, time_s, autoKey, mutate },
      selected,
      (keyTime) => sampleForStage(session, { clip: clip.id, skin, pose: null, time_s: keyTime }),
    );
  }, [mode, speedOn, clip, skin, selected, session, snapshot, time_s, autoKey, playing, sampleError, sample]);
  // The live canvas refuses a readback, so the balance silhouette is traced
  // from a clean offscreen render of the same plan and playhead. The device
  // exists only while the overlay is on, and no frame asks for a readback
  // while it is off or while the transport is playing.
  const silhouetteProbe = useRef<SilhouetteProbe | null>(null);
  // The probe owns one offscreen device across edits, so it reads the document
  // and its assets from a ref that every edit refreshes instead of from the
  // render that first opened it.
  const silhouetteHost = useRef({
    ron: gpuRon,
    assets: documentAssets(images, imageIds),
    revision,
    clip: clip?.id ?? null,
    skin,
  });
  useEffect(() => {
    silhouetteHost.current = {
      ron: gpuRon,
      assets: documentAssets(images, imageIds),
      revision,
      clip: clip?.id ?? null,
      skin,
    };
  }, [gpuRon, images, imageIds, revision, clip?.id, skin]);
  const [renderedSilhouette, setRenderedSilhouette] = useState<{
    key: string;
    silhouette: RenderedSilhouette;
  }>();
  const balancePixelKey = JSON.stringify([
    revision,
    gpuPlan,
    setup ? 0 : time_s,
  ]);
  useEffect(() => {
    if (
      mode !== "Animate" ||
      !balanceOn ||
      playing ||
      preview ||
      !gpuStage ||
      !sample ||
      sampleError
    )
      return;
    const bounds = sampleBounds(sample);
    if (!bounds) return;
    const probe = (silhouetteProbe.current ??= new SilhouetteProbe({
      source: () => ({
        ron: silhouetteHost.current.ron,
        assets: silhouetteHost.current.assets,
      }),
      revision: () => silhouetteHost.current.revision,
      current: () => ({
        clip: silhouetteHost.current.clip,
        skin: silhouetteHost.current.skin,
      }),
    }));
    let live = true;
    probe
      .request({
        bounds,
        pixels_per_unit: doc.units.pixels_per_unit,
        plan: gpuPlan,
        skin,
        time_s: setup ? 0 : time_s,
      })
      .then((result) => {
        if (!live) return;
        setRenderedSilhouette({
          key: balancePixelKey,
          silhouette: {
            contours: result.contours,
            ...(result.error === undefined ? {} : { error: result.error }),
          },
        });
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRenderedSilhouette({
          key: balancePixelKey,
          silhouette: { contours: [], error: String(error) },
        });
      });
    return () => {
      live = false;
    };
  }, [
    mode,
    balanceOn,
    balancePixelKey,
    playing,
    preview,
    gpuStage,
    sample,
    sampleError,
    gpuRon,
    gpuPlan,
    skin,
    time_s,
    setup,
    revision,
    images,
    imageIds,
    clip?.id,
    doc.units.pixels_per_unit,
  ]);
  useEffect(() => {
    if (balanceOn) return;
    // Turning the overlay off releases the portrait device and drops the last
    // traced frame; the next enable opens a fresh one.
    silhouetteProbe.current?.close();
    silhouetteProbe.current = null;
    setRenderedSilhouette(undefined);
  }, [balanceOn]);
  useEffect(
    () => () => {
      silhouetteProbe.current?.close();
      silhouetteProbe.current = null;
    },
    [],
  );
  const balanceOverlay = React.useMemo(() => {
    if (mode !== "Animate" || !balanceOn || !sample || sampleError)
      return undefined;
    return buildBalanceOverlay(
      sample,
      () =>
        session.balance(
          clip
            ? { clip: clip.id, pose: null, skin, time_s }
            : { pose: null, skin },
        ),
      // A traced frame from an earlier playhead is not this pose: keep the
      // geometric approximation until the matching portrait arrives.
      renderedSilhouette?.key === balancePixelKey
        ? renderedSilhouette.silhouette
        : undefined,
    );
  }, [
    mode,
    balanceOn,
    sample,
    sampleError,
    session,
    clip,
    skin,
    time_s,
    snapshot,
    renderedSilhouette,
    balancePixelKey,
  ]);
  const overlays = React.useMemo(() => {
    if (mode !== "Animate" || !sample) return undefined;
    const base =
      onion || trail ? neighbors?.(frame, loop, onion, trail) : undefined;
    const result =
      base ??
      (speedPath || balanceOverlay
        ? { past: [], future: [], onion, trail }
        : undefined);
    if (!result) return undefined;
    return {
      ...result,
      ...(speedPath ? { path: speedPath } : {}),
      ...(balanceOverlay ? { balance: balanceOverlay } : {}),
    };
  }, [
    mode,
    onion,
    trail,
    sample,
    neighbors,
    frame,
    loop,
    speedPath,
    balanceOverlay,
  ]);
  // One guide plan drives the reference media, the onion window and the pin on
  // the isolated layer; preview and export hand it a clean surface.
  const guideGhosts = React.useCallback(
    (at: number) =>
      clip
        ? sampleForStage(session, {
            clip: clip.id,
            skin,
            pose: null,
            time_s: at,
          })
        : undefined,
    [session, clip?.id, skin],
  );
  const guideProps = {
    source: ghost.source,
    settings: ghost.settings,
    time_s,
    frame,
    frame_count: Math.ceil((clip?.duration_s ?? 0) * fps),
    loop,
    onion,
    ghosts: guideGhosts,
    pinned: pinnedShown ? pinned : undefined,
    preview,
    camera,
    pixelsPerUnit: doc.units.pixels_per_unit,
    mirrored: angle.active && angle.view.mirrored,
    selected,
    fail: ghost.fail,
  };
  const weighted = React.useMemo(() => influenceTargets(doc, skin), [doc, skin]);
  const target = weighted.find(a => a.id === meshId) ?? weighted[0];
  const influenceMesh = !preview && influence ? target : undefined;
  const visibleMesh = influenceMesh && sample?.meshes?.find(m => m.attachment === influenceMesh.id &&
    sample.slots.some(s => s.id === m.slot && s.visible));
  const editableMesh = visibleMesh && !doc.layers.some(l => l.id === visibleMesh.layer && l.locked) && !playing
    ? visibleMesh : undefined;
  // The influence legend is a stage overlay anchored to the top of the pane, and
  // its expanded brush toolbar covers the vertices under it. A fit reserves the
  // height the toolbar really occupies, while a collapsed or closed legend
  // reserves nothing; collapsing it is also how a manual framing gets the whole
  // pane back without a fit moving the camera.
  const legendRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const legend = legendRef.current, pane = stagePane.current;
    if (!legend || !pane) {
      setLegendInset(0);
      return;
    }
    const measure = () => {
      const box = legend.getBoundingClientRect();
      const frame = pane.getBoundingClientRect();
      setLegendInset(Math.max(0, Math.round(box.bottom - frame.top + 6)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(legend);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [influenceMesh, painting, legendCompact]);
  const onGeometryEditing = React.useCallback((editing: boolean) => {
    if (geometryEditingRef.current !== editing) {
      geometryEditingRef.current = editing;
      recordActivity({
        key: editing ? "geometryOpened" : "geometryClosed",
        severity: "info",
      });
    }
    setGeometryEditing(editing);
    // Geometry editing and the weight brush are exclusive stage modes;
    // leaving paint on would keep the expanded brush toolbar over the stage.
    if (editing) setPainting(false);
  }, []);
  const meshEditing = setup && !pathId && sample ? {
    sample, revision, layers: doc.layers,
    // The overlay shows the influenced mesh; its vertices are the ones the
    // user can see, so the geometry editor starts there instead of at the
    // first mesh in the skin.
    preferred: visibleMesh
      ? JSON.stringify([skin, visibleMesh.slot, visibleMesh.attachment])
      : undefined,
    apply(command: MeshVertexCommand | MeshCorrectiveCommand) {
      play(false);
      try {
        session.apply(revision, command);
        const next = session.snapshot();
        refresh(next);
        report("");
        recordActivity({
          key: "geometryEdit",
          severity: "success",
          params: { revision: String(next.revision) },
        });
        return next.revision;
      } catch (failure) {
        recordActivity({
          severity: "error",
          text: failure instanceof Error ? failure.message : String(failure),
          dedupeKey: "geometry-edit-error",
          dedupeWindowMs: 3000,
        });
        throw failure;
      }
    },
  } : undefined;
  const meshBrush = painting && editableMesh && target?.kind.kind === "mesh" ? {
    identity: JSON.stringify([revision, mode, clip?.id, time_s, skin, target?.id, selected]),
    mesh: editableMesh, kind: target.kind, bone: selected, radius,
    delta: (reduce ? -strength : strength) / 100,
    commit: (command: SetMeshVertexWeights) => mutate(() => session.apply(revision, command)),
  } : undefined;
  // The weights panel resolves its part once per document, then hands the same
  // mesh, vertex and command path to the panel and the stage picker.
  const weightPanelPart = React.useMemo(() => {
    const parts = weightParts(doc, skin);
    return parts.find((entry) => entry.key === weightPart) ?? parts[0];
  }, [doc, skin, weightPart]);
  const weightDraw = weightPanelPart && sample
    ? sample.meshes?.find((mesh) =>
        mesh.slot === weightPanelPart.slot &&
        mesh.attachment === weightPanelPart.attachment)
    : undefined;
  const weightEditing = setup && weightOpen && !!weightPanelPart && !pathId;
  /** Apply one weight command against the live revision and return its snapshot. */
  function applyWeight(command: Command) {
    play(false);
    try {
      session.apply(session.snapshot().revision, command);
      const next = session.snapshot();
      refresh(next);
      report("");
      recordActivity({
        key: "weightEdit",
        severity: "success",
        params: { revision: String(next.revision) },
      });
      return next;
    } catch (failure) {
      recordActivity({
        severity: "error",
        text: failure instanceof Error ? failure.message : String(failure),
        dedupeKey: "weight-edit-error",
        dedupeWindowMs: 3000,
      });
      refresh(session.snapshot());
      throw failure;
    }
  }
  /**
   * Stage a conversion and its weighting, then commit both as one revision.
   *
   * The plan reads the document the conversion produces on a throwaway copy, so
   * a weighting that cannot be built refuses before anything is written and the
   * batch below is the only mutation: one undo restores the image part and one
   * redo brings the weighted mesh back.
   */
  function applyStagedWeight(
    first: Command,
    plan: (document: AnimDocument) => Command[] | { error: string },
  ) {
    play(false);
    try {
      const base = session.snapshot().revision;
      const staged = session.stagePlan(base, first, plan);
      if (!staged.ok) throw Error(staged.error.message);
      session.batch(base, staged.commands as Command[]);
      const next = session.snapshot();
      refresh(next);
      report("");
      recordActivity({
        key: "meshConverted",
        severity: "success",
        params: { revision: String(next.revision) },
      });
      return next;
    } catch (failure) {
      recordActivity({
        severity: "error",
        text: failure instanceof Error ? failure.message : String(failure),
        dedupeKey: "mesh-convert-error",
        dedupeWindowMs: 3000,
      });
      refresh(session.snapshot());
      throw failure;
    }
  }
  // Mesh and weight overlay data for the Rust stage: one sampled mesh, its
  // document weights and the preview accents the current pose drives.
  const stageMesh = React.useMemo(() => {
    const geometry = influenceMesh && sample?.meshes?.find(m =>
      m.attachment === influenceMesh.id && m.source_attachment === influenceMesh.source);
    if (!influenceMesh || !sample || !geometry) return undefined;
    const { kind } = influenceMesh;
    const drawable = sample.drawables.find(d => d.slot === geometry.slot &&
      d.attachment_id === geometry.attachment);
    return {
      positions: geometry.positions,
      triangles: kind.triangles,
      weights: kind,
      corrective: kind.corrective_shapes?.length && drawable
        ? blendedCorrectiveOffsets(kind.corrective_shapes, sample.nodes, drawable.attachment_world)
        : undefined,
      deform: deformVertices(
        clip?.mesh_deform_tracks?.find(t => t.attachment === influenceMesh.source),
        time_s,
      ),
    };
  }, [influenceMesh, sample, clip, time_s]);
  const local = sample?.nodes.find((n) => n.id === selected)?.local;
  function mutate(
    action: () => void,
    refusalHint = "",
    activityKey: ActivityKey = "editApplied",
  ) {
    play(false);
    const before = session.snapshot().revision;
    try {
      action();
      report("");
      const next = session.snapshot().revision;
      if (next !== before || activityKey !== "editApplied") {
        recordActivity({
          key: activityKey,
          severity:
            activityKey === "undo" || activityKey === "redo"
              ? "info"
              : "success",
          params: { revision: String(next) },
        });
      }
    } catch (e) {
      report(refusalHint + (e instanceof Error ? e.message : String(e)));
    }
    refresh(session.snapshot());
  }
  const undo = () => mutate(() => session.undo(revision), "", "undo");
  const redo = () => mutate(() => session.redo(revision), "", "redo");
  /** Open or close Mesh weights, keeping the inspector reachable for the shortcut. */
  function toggleMeshWeights(open: boolean) {
    if (open === weightOpen) return;
    if (open && layout.hidden.includes("inspector")) {
      setLayout((current) =>
        current.hidden.includes("inspector")
          ? {
              ...current,
              hidden: current.hidden.filter((id) => id !== "inspector"),
            }
          : current,
      );
    }
    setWeightOpen(open);
    if (!open) setPainting(false);
    recordActivity({
      key: open ? "meshWeightsOpened" : "meshWeightsClosed",
      severity: "info",
    });
    if (open) {
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLButtonElement>("[data-mesh-weights-toggle]")
          ?.focus();
      });
    }
  }
  /**
   * Add one joint under the selected parent at a stage point.
   *
   * The point arrives in rig units from the stage's own projection, so a
   * placement lands under the pointer and binds its rest pose where it is
   * drawn. One `add_node` command keeps the edit atomic, and the document
   * refuses a locked parent or a singular parent frame without moving the
   * revision.
   */
  function placeJoint(world: { x: number; y: number }) {
    const parent = doc.skeleton.nodes.find((entry) => entry.id === selected);
    const parentWorld = sample?.nodes.find((entry) => entry.id === selected)?.world;
    if (!parent || !parentWorld) {
      report("Select a parent joint before placing a joint.");
      return;
    }
    const spot = placementLocal(parentWorld, world);
    if (!spot) {
      report("That point coincides with the parent joint origin.");
      return;
    }
    const joint = nextJointId(doc, nextJoint.current);
    mutate(() => {
      session.apply(
        revision,
        addNodeCommand({
          id: joint.id,
          name: `Joint ${joint.id.replace("joint_", "")}`,
          parent: parent.id,
          local: spot.local,
          length: spot.length,
          inherit_rotation: parent.inherit_rotation ?? true,
          inherit_scale: parent.inherit_scale ?? true,
        }),
      );
      nextJoint.current = joint.next;
      setSelection(joint.id);
      setPlacing(false);
      search("");
      fold([]);
    }, "Placement refused. A locked parent protects the joints below it. ");
  }
  const seek = (f: number) => {
    playback.reset();
    setExact(null);
    setFrame(clamp(f, 0, end));
  };
  const toggle = () => {
    if (!end) return;
    setExact(null);
    playback.toggle(time_s);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        eventIndex !== null ||
        noteIndex !== null ||
        document.querySelector(".helpGuide[open], .shortcutGuide[open], .videoDialog[open]") ||
        (e.target instanceof Element && e.target.closest(".helpLaunch, .shortcutLaunch, .videoLaunch, .ghostControls")) ||
        e.target instanceof Element &&
        e.target.closest(
          ".motionPanel, .poseChecks, .clipLibrary dialog, .poseLibrary, .layerManager, .layerLaunch, .assemblyPanel, .assemblyLaunch, .atlasViewer",
        ) ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      )
        return;
      const action = resolveShortcut(e);
      if (action === "undo" || action === "redo") {
        e.preventDefault();
        if (action === "redo") redo();
        else undo();
        return;
      }
      if (
        setup ||
        !clip ||
        (e.target instanceof Element && e.target.closest(".modifier-stack, .constraintToggle, .ikSetup")) ||
        (action === "playPause" &&
          e.target instanceof Element &&
          e.target.closest(
            ".multiKeys, .keyLabel, .curves button, .eventLane button, .eventLabel button, .recentEvents, .analyze, .clipLibrary button, .slotKeys button, .poseLaunch, .previewTools button",
          )) ||
        (e.target instanceof Element && e.target.closest(".project"))
      )
        return;
      if ((mode === "Animate" || graph) && multi.shortcut(e)) return;
      if (action === "playPause") {
        e.preventDefault();
        if (!e.repeat) toggle();
      }
      if (action === "frameForward") seek(frame + 1);
      if (action === "frameBack") seek(frame - 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const tracks = [
    selected,
    ...Array.from(rig.keys()).filter((id) => id !== selected),
  ];
  // Reparenting must not reorder the stored nodes or split a displayed subtree.
  const hierarchy = React.useMemo(() => {
    const rows = Array.from(rig.values());
    const children = new Map<string | null, typeof rows>();
    for (const row of rows) {
      if (!children.has(row.parent)) children.set(row.parent, []);
      children.get(row.parent)!.push(row);
    }
    const ordered: typeof rows = [];
    const stack = (children.get(null) ?? []).reverse();
    while (stack.length) {
      const row = stack.pop()!;
      ordered.push(row);
      stack.push(...(children.get(row.id) ?? []).reverse());
    }
    return ordered;
  }, [rig]);
  const matches = hierarchy.filter((node) =>
    query
      ? node.name.toLowerCase().includes(query.toLowerCase())
      : !node.ancestors.some((id) => collapsed.includes(id)),
  );
  const clock = (f: number) => `${pad(Math.floor(f / fps))}:${pad(f % fps)}`;
  const keyFrame = (seconds: number) =>
    seconds === clip.duration_s ? end : seconds * fps;
  const at = (f: number) => `${(100 * f) / (end || 1)}%`;
  function selectEvent(index: number) {
    playback.reset();
    editEvent(index);
    if (index >= 0) {
      const time = clip.events[index].time_s;
      setFrame(Math.round(keyFrame(time)));
      setExact(time);
    }
  }
  const clipNotes = React.useMemo(
    () => (doc.clip_notes ?? []).filter((note) => note.clip === clip?.id),
    [doc.clip_notes, clip?.id],
  );
  function selectNote(index: number) {
    playback.reset();
    editNote(index);
    if (index >= 0) {
      const time = clipNotes[index].time_s;
      setFrame(Math.round(keyFrame(time)));
      setExact(time);
    }
  }
  function choose(channel: TransformChannel, time: number) {
    playback.reset();
    activate(channel);
    setFrame(Math.round(keyFrame(time)));
    setExact(time);
    report("");
  }
  // A track row's summary dot stands for every channel keyed at that time,
  // so selecting one selects the joint and opens its channel lanes.
  function pickTrackKey(
    node: string,
    time: number,
    modifiers?: Pick<MouseEvent, "ctrlKey" | "metaKey">,
  ) {
    const track = rig.get(node);
    if (!track) return;
    const channel =
      channelOrder.find((name) =>
        channelKeys(track.track, name).some((key) => key.time_s === time),
      ) ?? active;
    select(node);
    choose(channel, time);
    multi.pickTime(node, time, modifiers);
  }
  const multi = useMultiKeys({
    doc, session, revision, mutate, fps, choose, node: selected, time_s,
    clip: mode === "Animate" || graph ? clip?.id : undefined,
  });
  const selection = {
    track: j?.track,
    active,
    time: time_s,
    choose,
    remove(channel: TransformChannel, time_s: number) {
      mutate(() => {
        session.removeKeyframe(revision, {
          clip: clip.id,
          node: selected,
          channel,
          time_s,
        });
        choose(channel, time_s);
      });
    },
  };
  function insert(channel: TransformChannel) {
    if (!local || channelKeys(j?.track, channel).some((k) => k.time_s === time_s)) return;
    const edit =
      channel === "rotation"
        ? ({ channel, value: local.rotation_rad } as const)
        : ({ channel, value: local[channel] ?? { x: 0, y: 0 } } as const);
    mutate(() => {
      const next = session.setKeyframe(revision, {
        ...edit,
        clip: clip.id,
        node: selected,
        time_s,
        interpolation: { mode: "stepped" },
      });
      multi.single(channel, time_s, next);
      choose(channel, time_s);
    });
  }
  function move(
    channel: TransformChannel,
    from_time_s: number,
    target: number,
  ) {
    const to_time_s = Math.min(target / fps, clip.duration_s);
    choose(channel, from_time_s);
    if (from_time_s === to_time_s) return;
    if (channelKeys(j?.track, channel).some((k) => k.time_s === to_time_s)) {
      report(`Cannot move: ${channel} key already at frame ${target}.`);
      return;
    }
    mutate(() => {
      const next = session.moveKeyframe(revision, {
        clip: clip.id,
        node: selected,
        channel,
        from_time_s,
        to_time_s,
      });
      multi.single(channel, to_time_s, next);
      choose(channel, to_time_s);
    });
  }
  function scrub(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    seek(Math.round((end * (e.clientX - rect.left)) / rect.width));
  }
  // The Rust canvas and the overlay layer share one pose.
  const pathKindIsPath =
    pathKind?.kind === "bone_path" || pathKind?.kind === "weighted_path";
  // Keyed deformation authoring needs a clip: in Animate the stage edits the
  // sparse knots and handles of the playhead key, while Setup keeps editing the
  // shared rest curve that every clip reads.
  const deformKeys =
    pathId && clip
      ? clip.path_tracks?.find(track => track.constraint === pathId)?.deform?.keys
      : undefined;
  const stagePosing =
    pathId && pathKindIsPath && pathKind && !playing && (setup || mode === "Animate")
      ? { session, snapshot, clip: setup ? null : clip ?? null, skin,
          time_s: setup ? 0 : time_s, autoKey, mutate, pathId, constraint: pathKind,
          ...(setup || !clip ? {}
            : { deform: { clip: clip.id, time_s, keys: deformKeys ?? [] } }) }
      : mode === "Animate" && clip && !playing
        ? { session, snapshot, clip, skin, time_s, autoKey, mutate }
        : undefined;
  // A fit request frames the playhead pose, the whole live clip and the edited
  // guides, then leaves the camera alone until the next zoom, pan or clip.
  useEffect(() => {
    if (!camera.fit || !sample || !paneSize.width || !paneSize.height) return;
    let next: Camera | null;
    try {
      next = fitStageCamera({
        sample: meshPreview ?? sample,
        live: stagePosing?.clip
          ? {
              session,
              clip: stagePosing.clip,
              skin,
              time_s: stagePosing.time_s,
            }
          : undefined,
        posing: bones && !preview ? stagePosing : undefined,
        width: paneSize.width,
        height: paneSize.height,
        pixelsPerUnit: doc.units.pixels_per_unit,
        preserveOrbit: camera.fit === "open",
        // The expanded brush toolbar sits on top of the pane; a fit keeps the
        // artwork below the height it really occupies. A collapsed legend or a
        // closed one reserves nothing, so a fit never frames for a bar that is
        // not there and an appearing legend never moves the camera by itself.
        insetTop: painting ? legendInset : 0,
      });
    } catch {
      next = null;
    }
    // A frame with no extent to frame, or one the stage cannot read, keeps the
    // current view; the camera stays automatic so the next frame fits again.
    // The automatic camera remembers the view and the pane this fit measured, so
    // a pane that settles later asks for one more fit instead of keeping stale
    // geometry, while a manual zoom or pan ends the automatic framing for good.
    fittedArea.current = { width: paneSize.width, height: paneSize.height };
    const fitted = next ?? { ...camera, fit: undefined };
    fittedCamera.current = cameraKey(fitted);
    setCamera(fitted);
  }, [
    camera,
    sample,
    meshPreview,
    stagePosing,
    bones,
    preview,
    paneSize.width,
    paneSize.height,
    legendInset,
    doc.units.pixels_per_unit,
    paneSize.height,
    session,
    skin,
    setCamera,
  ]);
  // A fit is measured against the pane it ran in, and panes change when an
  // inspector opens or a splitter moves. An automatic camera that loses room
  // refits, because the framing it chose no longer fits the pane; gaining room
  // keeps that framing, and a camera a zoom or pan has moved is never replaced.
  // The brush toolbar is not a pane: it reserves its height inside the next fit
  // instead of re-framing the stage the moment it opens.
  useEffect(() => {
    if (camera.fit || !camera.follow) return;
    if (!paneSize.width || !paneSize.height) return;
    const fitted = fittedArea.current;
    if (!fitted) return;
    if (fitted.width === paneSize.width && fitted.height === paneSize.height) return;
    const roomier = paneSize.width >= fitted.width && paneSize.height >= fitted.height;
    fittedArea.current = { width: paneSize.width, height: paneSize.height };
    if (roomier) return;
    if (fittedCamera.current !== cameraKey(camera)) return;
    setCamera((current) => ({ ...current, fit: "request" }));
  }, [camera, paneSize.width, paneSize.height, setCamera]);
  return (
    <main
      onBlurCapture={(event) => {
        // Opening Help must not commit an unfinished inspector field.
        if (
          event.currentTarget.querySelector(".helpGuide[open]") &&
          !event.target.closest(".helpGuide")
        ) event.stopPropagation();
      }}
      style={
        {
          "--left": left + "px",
          "--right": right + "px",
          "--bottom": (graph ? Math.max(292, bottom) : bottom) + "px",
        } as React.CSSProperties
      }
    >
      <header>
        <div className="brand">
          <svg width="27" height="26" viewBox="0 0 27 26" fill="none">
            <path
              d="M2 22 13 3l11 19H2Z"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            <path d="m7 22 7-10 5 10" fill="currentColor" />
          </svg>
          Avengine <span className="appName">Animator</span>
          <span className="appVersion" title={`Version ${appVersion}`}>
            v{appVersion}
          </span>
        </div>
        <div className="headerModes">
          <nav>
            {modes.map((m, i) => {
              const Icon = icons[i];
              return (
                <button
                  key={m}
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m);
                    if (m === "Setup") seek(0);
                  }}
                >
                  <Icon size={15} />
                  {m}
                </button>
              );
            })}
          </nav>
          <LayoutMenu
            hidden={layout.hidden}
            toggle={togglePanel}
            reset={resetLayout}
          />
        </div>
        <ProjectFiles
          portableGuard={portableGuard}
          onFileWork={invalidateAssets}
          project={project}
          dirty={dirty}
          pauseForHelp={pauseForHelp}
          images={images}
          selected={selected}
          skin={skin}
          select={select}
          onAtlasHighlight={setAtlasLinks}
          video={
            <>
              <VideoExport
                key={revision}
                project={project}
                images={images}
                clips={doc.clips}
                clipLabels={clipLabels}
                clip={clip?.id}
                previewPose={previewPose}
                skin={skin}
                skins={doc.skins}
                skinLabels={skinLabels}
                pause={pauseForHelp}
              />
              <ReviewPlayerExport
                key={`review-${revision}`}
                session={session}
                images={images}
                filename={project.filename}
                name={doc.name}
                clips={doc.clips}
                currentClip={clip?.id}
                pause={pauseForHelp}
              />
            </>
          }
          opened={opened}
          saved={(portable) => {
            markSaved(content);
            if (portable) markImagesSaved(imageGeneration);
          }}
          report={report}
        />
      </header>
      <div className="workspace">
        {!preview && !layout.hidden.includes("hierarchy") && (
          <>
            <aside className="hierarchy">
              <h2>
                <Layers />
                Hierarchy <small>{rig.size}</small>
                {mode === "Animate" && (
                  <PoseLibrary
                    key={JSON.stringify([revision, clip?.id, skin, selected, time_s])}
                    doc={doc}
                    sample={sample}
                    selected={selected}
                    clip={clip}
                    time={time_s}
                    poseId={poseId}
                    pause={() => play(false)}
                    commit={(next, id) => {
                      session.apply(snapshot.revision, poseDocumentCommand(next));
                      setPoseId(id);
                      report("");
                      refresh(session.snapshot());
                    }}
                  />
                )}
              </h2>
              <label className="search">
                <Search size={14} />
                <input
                  aria-label="Search joints"
                  placeholder="Search joints"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {query && (
                  <Tool
                    icon={X}
                    label="Clear search"
                    onClick={() => search("")}
                  />
                )}
              </label>
              <div className="tree">
                {matches.map((joint) => {
                  const i = joint.id;
                  return (
                    <div
                      className={"row " + (selected === i ? "selected" : "")}
                      key={i}
                      style={{
                        paddingLeft:
                          10 + (query ? 0 : joint.ancestors.length * 14),
                      }}
                    >
                      {joint.hasChildren ? (
                        <Tool
                          label={
                            (collapsed.includes(i) ? "Expand " : "Collapse ") +
                            joint.name
                          }
                          icon={
                            collapsed.includes(i) ? ChevronRight : ChevronDown
                          }
                          onClick={() =>
                            fold(
                              collapsed.includes(i)
                                ? collapsed.filter((k) => k !== i)
                                : [...collapsed, i],
                            )
                          }
                        />
                      ) : (
                        <b />
                      )}
                      <button
                        onClick={() => select(i)}
                        aria-pressed={selected === i}
                      >
                        {joint.parent !== null ? (
                          <Bone color={joint.color} />
                        ) : (
                          <Crosshair color={joint.color} />
                        )}
                        {joint.name}
                      </button>
                    </div>
                  );
                })}
                {!matches.length && <p>No matching joints</p>}
              </div>
            </aside>
            <Split
              axis="x"
              resize={(n) =>
                setLayout((current) =>
                  fitLayout({ ...current, left: current.left + n }))
              }
            />
          </>
        )}
        <section className={"viewport" + (gpuStage ? " webgpu" : "")}>
          <div className="toolbar">
            {!preview && (
              <>
                <Tool
                  label="Select joint"
                  icon={MousePointer2}
                  active={!pan && !painting}
                  onClick={() => { setPan(false); setPainting(false); }}
                />
                <Tool
                  label="Pan"
                  icon={Hand}
                  active={pan}
                  onClick={() => { setPan(true); setPainting(false); }}
                />
                <em />
                <Tool label="Undo" icon={Undo2} onClick={undo} />
                <Tool label="Redo" icon={Redo2} onClick={redo} />
                <LayerManager
                  doc={doc}
                  revision={revision}
                  clip={setup ? undefined : clip}
                  pause={() => play(false)}
                  commit={(next) => {
                    session.apply(revision, layerDocumentCommand(next));
                    report("");
                    refresh(session.snapshot());
                  }}
                />
                <AssemblyPanel
                  doc={doc}
                  revision={revision}
                  skin={skin}
                  images={images}
                  imageIds={imageIds}
                  clip={setup ? null : (clip ?? null)}
                  time_s={setup ? 0 : time_s}
                  snapshot={snapshot}
                  pause={() => play(false)}
                  onPreview={(ron) =>
                    setStageDraft(ron ? { ron } : undefined)
                  }
                  apply={(command) => {
                    play(false);
                    try {
                      session.apply(revision, command);
                      report("");
                      refresh(session.snapshot());
                      return { ok: true };
                    } catch (failure) {
                      const message =
                        failure instanceof Error ? failure.message : String(failure);
                      report(message);
                      return { ok: false, message };
                    }
                  }}
                />
                <em />
                <Tool
                  label="Show grid"
                  active={grid}
                  icon={Grid2X2}
                  onClick={() => setGrid(!grid)}
                />
                <Tool
                  label="Show skeleton"
                  active={bones}
                  icon={Bone}
                  onClick={() => setBones(!bones)}
                />
                {target && <Tool label="Bone influence" icon={Blend} active={influence}
                  onClick={() => { showInfluence(!influence); setPainting(false); }} />}
                {mode === "Animate" && clip && (
                  <>
                    <Tool
                      label="Onion skin"
                      icon={Ghost}
                      active={onion}
                      onClick={() => setOnion(!onion)}
                    />
                    <Tool
                      label="Motion trail"
                      icon={Spline}
                      active={trail}
                      onClick={() => setTrail(!trail)}
                    />
                    <Tool
                      label="Motion path"
                      icon={Gauge}
                      active={speedOn}
                      onClick={() => setSpeedOn(!speedOn)}
                    />
                    <Tool
                      label="Silhouette and balance"
                      icon={ScanEye}
                      active={balanceOn}
                      onClick={() => setBalanceOn(!balanceOn)}
                    />
                    <Tool
                      label="Pin reference pose"
                      icon={Pin}
                      active={!!pinned}
                      onClick={() => {
                        if (!sample || sampleError) return;
                        setPinned(pinPose(sample, clip.id, skin, time_s));
                        showPinned(true);
                      }}
                    />
                    {pinned && (
                      <>
                        <Tool
                          label="Show pinned pose"
                          icon={pinnedShown ? Eye : EyeOff}
                          active={pinnedShown}
                          onClick={() => showPinned(!pinnedShown)}
                        />
                        <Tool
                          label="Clear pinned pose"
                          icon={X}
                          onClick={() => setPinned(undefined)}
                        />
                      </>
                    )}
                  </>
                )}
              </>
            )}
            <div className="space" />
            <select
              aria-label="Skin"
              value={skin}
              onChange={(e) => setSkin(e.target.value)}
            >
              {doc.skins.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {skinLabels[i]}
                </option>
              ))}
            </select>
            <RendererChoiceSelect
              value={rendererChoice}
              onChange={() => {
                writeRendererChoice(browserRendererStorage());
              }}
            />
            <em />
            <Tool
              icon={Minus}
              label="Zoom out"
              onClick={() => setCamera({ ...zoomBy(camera, 1 / 1.1), follow: false })}
            />
            <code>{Number((camera.zoom * 100).toPrecision(3))}%</code>
            <Tool
              icon={Plus}
              label="Zoom in"
              onClick={() => setCamera({ ...zoomBy(camera, 1.1), follow: false })}
            />
            <em />
            <Tool
              icon={Focus}
              label="Fit"
              onClick={() => setCamera({ ...camera, fit: "request" })}
            />
          </div>
          <RendererStatusLine
            status={rendererStatus}
            onRetry={() => {
              setRendererStatus({ kind: "loading" });
              setStageAttempt((attempt) => attempt + 1);
            }}
          />
          {gpuStage && (
            <div
              ref={stagePane}
              className={"rustStagePane" + (grid && !preview ? " grid" : "")}
              style={
                grid && !preview
                  ? {
                      backgroundSize: stageChrome.backgroundSize,
                      backgroundPosition: stageChrome.backgroundPosition,
                    }
                  : undefined
              }
            >
            <StageGuides {...guideProps} />
            {setup && bones && sample && (
              <SetupBones doc={doc} camera={camera} nodes={sample.nodes} selected={selected} />
            )}
            {!preview && grid && (
              <div className="stageAxes" aria-hidden="true">
                <i
                  className="axis x"
                  style={{ top: `calc(50% + ${stageChrome.axisX}px)` }}
                />
                <i
                  className="axis y"
                  style={{ left: `calc(50% + ${stageChrome.axisY}px)` }}
                />
              </div>
            )}
            <WebGpuStage
              key={stageAttempt}
              ron={gpuRon}
              plan={gpuPlan}
              time_s={setup ? 0 : time_s}
              assets={images}
              assets_generation={imageGeneration}
              camera={camera}
              setCamera={setCamera}
              pixels_per_unit={doc.units.pixels_per_unit}
              mirrored={angle.active && angle.view.mirrored}
              pan={pan || preview}
              preview={preview}
              sample={meshPreview ?? sample}
              draftRon={stageDraft?.ron}
              revision={revision}
              skeleton={doc.skeleton.nodes}
              boneTargets={setup && bones && !pan && !preview && !painting && !weightEditing}
              place={setup && placing && !pan && !preview ? placeJoint : undefined}
              select={select}
              onStatus={setRendererStatus}
              onFallback={(failure, detail) => {
                // A failure ends this presentation, not the preference: the
                // next project open mounts the Rust stage again and the banner
                // keeps the retry. The renderer's own message travels with the
                // sentence instead of being dropped, so the status line can show
                // what actually happened and a browser check can read it.
                setRendererStatus({ kind: "fallback", failure, detail });
                recordActivity({
                  key: "rendererFallback",
                  severity: "error",
                  params: { failure },
                  dedupeKey: `renderer:${failure}`,
                  dedupeWindowMs: 4000,
                });
                releaseStageHost();
              }}
            />
            {sample && (
              <StageOverlays
                sample={meshPreview ?? sample}
                skeleton={doc.skeleton.nodes}
                selected={selected}
                bones={
                  preview
                    ? !!(angle.active && angle.view.bones)
                    : bones
                }
                atlas={atlasLinks}
                camera={camera}
                pixelsPerUnit={doc.units.pixels_per_unit}
                mirrored={angle.active && angle.view.mirrored}
                preview={preview}
                motion={preview ? undefined : overlays?.path}
                balance={preview ? undefined : overlays?.balance}
                path={
                  stagePosing &&
                  "constraint" in stagePosing &&
                  stagePosing.constraint?.kind === "bone_path"
                    ? stagePosing.deform
                      ? deformBonePath(
                          stagePosing.constraint.path,
                          stagePosing.deform.keys.find(
                            (key) => key.time_s === stagePosing.deform!.time_s,
                          ),
                        )
                      : stagePosing.constraint.path
                    : undefined
                }
                posing={
                  !pan && !preview && !painting && bones
                    ? stagePosing
                    : undefined
                }
                pathPoints={pathPoints}
                onDraft={(next) => setStageDraft(next ? { ron: next.ron } : undefined)}
                select={select}
              />
            )}
            {sample && (
              <MeshOverlays
                camera={camera}
                pixelsPerUnit={doc.units.pixels_per_unit}
                mirrored={angle.active && angle.view.mirrored}
                preview={preview}
                mesh={stageMesh}
                corrective={stageMesh?.corrective}
                bone={influenceMesh ? selected : undefined}
                painting={!!influenceMesh && painting && !!editableMesh}
                selected={weightEditing ? weightVertex : undefined}
              >
                {(view) => (
                  <>
                    {meshEditing && (
                      <MeshSetup {...meshEditing} view={view} pan={pan || !!camera.fit}
                        legendInset={legendInset}
                        onEditingChange={onGeometryEditing}
                        onOpenWeights={() => toggleMeshWeights(true)} />
                    )}
                    {weightEditing && weightDraw && !geometryEditing && !painting && (
                      <MeshWeightPick
                        mesh={weightDraw}
                        view={view}
                        pan={pan || !!camera.fit}
                        vertex={weightVertex}
                        select={(index: number) => setWeightVertex(index)}
                      />
                    )}
                    {meshBrush && (
                      <WeightBrush
                        key={JSON.stringify([
                          meshBrush.identity,
                          view.x,
                          view.y,
                          view.scale,
                        ])}
                        brush={meshBrush}
                        x={view.x}
                        y={view.y}
                        scale={view.scale}
                      />
                    )}
                  </>
                )}
              </MeshOverlays>
            )}
            {!preview && sample && selectedMask && (
              <MaskHandles
                camera={camera}
                pixelsPerUnit={doc.units.pixels_per_unit}
                mirrored={angle.active && angle.view.mirrored}
                mask={selectedMask}
                nodes={sample.nodes}
                clip={setup ? undefined : clip?.id}
                time_s={setup ? 0 : time_s}
                setup={setup}
                apply={(command) => mutate(() => session.apply(revision, command))}
              />
            )}
            </div>
          )}
          {influenceMesh && (
            <div className="influenceLegend" ref={legendRef}>
              <select aria-label="Influence mesh" value={influenceMesh.id} onChange={e => setMeshId(e.target.value)}>
                {weighted.map(a => <option key={a.id} value={a.id}>{a.name} · {a.id}</option>)}
              </select>
              <strong>{j?.name} · {selected}</strong>
              {!visibleMesh
                ? <span>Mesh hidden or inactive</span>
                : !influenceMesh.kind.bone_influences.some(row => row.bone === selected)
                ? <span>No influence for this bone</span>
                : <><span>0%</span><i style={{ background: `linear-gradient(to right, ${weightColors.join(",")})` }} /><span>100%</span><span>□ Locked</span></>}
              <button aria-pressed={painting} disabled={!editableMesh && !painting}
                onClick={() => { setPan(false); setPainting(!painting); }}>Paint weights</button>
              {/* A manual framing is never reset, so the legend itself gives the
                  stage back: collapsing it hides the brush settings and leaves
                  every vertex reachable without touching the camera. */}
              <button
                className="legendToggle"
                aria-expanded={!legendCompact}
                aria-label={legendCompact ? "Expand brush controls" : "Collapse brush controls"}
                title={legendCompact
                  ? "Show the brush settings again"
                  : "Hide the brush settings to see the whole stage"}
                onClick={() => setLegendCompact(!legendCompact)}
              >
                {legendCompact ? "▾" : "▴"}
              </button>
              {painting && !legendCompact && <div className="brushControls">
                <select aria-label="Brush operation" value={reduce ? "reduce" : "add"}
                  onChange={e => setReduce(e.target.value === "reduce")}>
                  <option value="add">Add</option><option value="reduce">Reduce</option>
                </select>
                <label>Radius <input type="range" min="2" max="200" value={radius}
                  onChange={e => setRadius(e.target.valueAsNumber)} /> {radius}px</label>
                <label>Strength <input type="range" min="1" max="100" value={strength}
                  onChange={e => setStrength(e.target.valueAsNumber)} /> {strength}%</label>
                {editableMesh && target?.kind.kind === "mesh" && target.kind.bone_influences.length === 1 &&
                  target.kind.bone_influences[0].bone === selected &&
                  <span role="status">Only one influence. Paint another bone first to redistribute weight.</span>}
                {visibleMesh && !editableMesh && <span>{playing ? "Pause to paint" : "Layer locked"}</span>}
                {editableMesh && target && target.source !== target.id &&
                  <span role="status">Linked mesh. Painting edits source {target.source} on slot {editableMesh.slot}.</span>}
              </div>}
            </div>
          )}
          {!sample && <p role="alert">{sampleError}</p>}
          {!preview && pinned && pinnedShown && (
            <div className="pinnedLegend" role="group" aria-label="Pinned pose">
              {pinnedPoseLabel(pinned)}
            </div>
          )}
          {!preview && j && speedPath && (
            <div
              className="speedLegend"
              role="group"
              aria-label="Motion path speed"
            >
              <strong>{j.name} · Speed</strong>
              {speedPath.error ? (
                <span role="alert">{speedPath.error}</span>
              ) : speedPath.stationary ? (
                <span>Stationary · 0 u/s</span>
              ) : (
                <>
                  <span>0 u/s</span>
                  <i
                    aria-hidden="true"
                    style={{ background: speedGradientCss }}
                  />
                  <span>
                    {formatSpeed(speedPath.max_speed_units_per_s)} u/s
                  </span>
                </>
              )}
            </div>
          )}
          {!preview && balanceOverlay && (
            <div
              className="balanceLegend"
              role="group"
              aria-label="Silhouette and balance"
              data-relation={balanceOverlay.report?.relation ?? "unavailable"}
            >
              <strong>Silhouette and balance</strong>
              {balanceOverlay.report ? (
                <>
                  <span>{balanceRelationLabel(balanceOverlay.report.relation)}</span>
                  <span>
                    COM {formatOverlayPoint(balanceOverlay.report.center_of_mass.center)}
                  </span>
                  <span>
                    {balanceOverlay.report.support_points.length} support
                    {balanceOverlay.report.support_points.length === 1 ? "" : "s"}
                  </span>
                  <span>{formatBalanceDistance(balanceOverlay.report)}</span>
                  {balanceOverlay.silhouetteError && (
                    <span role="alert">{balanceOverlay.silhouetteError}</span>
                  )}
                </>
              ) : (
                <>
                  {balanceOverlay.balanceError && (
                    <span role="alert">{balanceOverlay.balanceError}</span>
                  )}
                  {balanceOverlay.silhouetteError && (
                    <span role="alert">{balanceOverlay.silhouetteError}</span>
                  )}
                </>
              )}
            </div>
          )}
          {!preview && j && (
            <div className="legend">
              <CircleDot size={13} color={j.color} />
              {j.name}
            </div>
          )}
        </section>
        {preview && (
          <div className="previewTools">
            <div className="previewChoice" role="group" aria-label="Preview tools">
              <button aria-pressed={!angle.active} onClick={() => angle.enable(false)}>Mixer</button>
              <button disabled={!clip} aria-pressed={angle.active} onClick={() => angle.enable(true)}>Angle</button>
            </div>
            {angle.active ? (
              <AnglePanel key={JSON.stringify([revision, clip.id])} angle={angle} nodes={doc.skeleton.nodes} />
            ) : (
              <Mixer
                session={session}
                images={images}
                skin={skin}
                pause={pauseForHelp}
                revision={revision}
                clips={doc.clips}
                primary={clip}
                masks={doc.masks}
                mix={mix}
                change={setMix}
                time={time_s}
                versions={{
                  current: { label: "Current", revision, text: content },
                  baseline,
                  replaceBaseline: () =>
                    setBaseline({ label: "Baseline", revision, text: content }),
                }}
              />
            )}
            <ReferenceControls controller={ghost} />
          </div>
        )}
        {!preview && !layout.hidden.includes("inspector") && (
          <>
            <Split
              axis="x"
              resize={(n) =>
                setLayout((current) =>
                  fitLayout({ ...current, right: current.right - n }))
              }
            />
            <aside className="inspector">
              <h2>
                <SlidersHorizontal />
                Inspector
                {!setup && (
                  <button
                    className="autoKeyToggle"
                    aria-label="Auto Key"
                    aria-pressed={autoKey}
                    title={autoKey
                      ? "Transform edits add keys at the playhead"
                      : "Edit existing keys only. Use Key to add a sampled channel."}
                    onClick={() => setAutoKey(!autoKey)}
                  >
                    Auto Key · {autoKey ? "On" : "Off"}
                  </button>
                )}
              </h2>
              {j && (
                <div className="identity">
                  <div style={{ color: j.color }}>
                    <Bone size={21} />
                  </div>
                  <div>
                    <strong>{j.name}</strong>
                    <small>{selected}</small>
                  </div>
                </div>
              )}
              <ReferenceControls controller={ghost} />
              <AudioReferenceControls
                guide={guideAudio}
                clipName={clipLabels[clipIndex]}
                time_s={time_s}
                duration_s={clip?.duration_s ?? 0}
                snap={mode === "Animate" || graph ? { keys: multi.count, snap: multi.snap } : undefined}
              />
              {(setup || mode === "Animate") && j && (
                <ConstraintSetup
                  selectPath={selectPath}
                  key={mode}
                  doc={doc}
                  selected={selected}
                  revision={revision}
                  clipId={clip?.id ?? null}
                  playhead={time_s}
                  pause={() => play(false)}
                  seek={(time) => {
                    if (setup) setMode("Animate");
                    choose(active, time);
                  }}
                  commit={(command) => mutate(() => session.apply(revision, command),
                    command.type === "switch_two_bone_fk_to_ik" ? "Check the pole, target keys and clip mask. " :
                    command.type === "switch_two_bone_ik_to_fk" ? "Check influence keys and the clip mask. " : "")}
                >
                  {setup && <SlotSetup
                    key={selected}
                    doc={doc}
                    skinId={skin}
                    bone={selected}
                    revision={revision}
                    images={images}
                    imageIds={imageIds}
                    applyMask={(command) => mutate(() => session.apply(revision, command))}
                    mask={maskId}
                    selectMask={selectMask}
                    commit={(document, done, active = skin) => mutate(() => {
                      session.apply(revision, { type: "replace_document", document });
                      setSkin(active);
                      done?.();
                    })}
                  >
                    <SkeletonEdit
                      doc={doc}
                      selected={selected}
                      skin={skin}
                      world={{
                        x: sample?.nodes.find((n) => n.id === selected)?.world.tx ?? 0,
                        y: sample?.nodes.find((n) => n.id === selected)?.world.ty ?? 0,
                      }}
                      placing={placing}
                      onPlacing={setPlacing}
                      place={placeJoint}
                      report={report}
                      apply={(command, refusal) => mutate(() => {
                        session.apply(revision, command);
                        search("");
                        fold([]);
                      }, refusal)}
                      onDelete={(parent) => {
                        setSelection(parent);
                        search("");
                        fold([]);
                      }}
                    />
                    <RigSemantics
                      key={`${selected}:${revision}`}
                      doc={doc}
                      selected={selected}
                      apply={(command) => mutate(() => session.apply(revision, command))}
                    />
                    <LandmarkProposalsPanel
                      doc={doc}
                      revision={revision}
                      propose={(request) => session.landmarkProposals(request)}
                      apply={(command) => mutate(() => session.apply(revision, command))}
                    />
                    <AutoRigPanel
                      doc={doc}
                      revision={revision}
                      world={(id) => {
                        const world = sample?.nodes.find((node) => node.id === id)?.world;
                        return world ? { x: world.tx, y: world.ty } : null;
                      }}
                      propose={(request) => session.landmarkProposals(request)}
                      preview={(request) => session.rigFromLandmarksPreview(request)}
                      apply={(request) => {
                        try {
                          play(false);
                          const result = session.rigFromLandmarksApply(request);
                          report("");
                          refresh(session.snapshot());
                          return result;
                        } catch (caught) {
                          report(caught instanceof Error ? caught.message : String(caught));
                          throw caught;
                        }
                      }}
                    />
                    <div className="meshWeightPanel">
                      <button
                        aria-pressed={weightOpen}
                        data-mesh-weights-toggle
                        title="Author mesh weights for one part"
                        onClick={() => toggleMeshWeights(!weightOpen)}
                      >
                        {weightOpen ? "Close mesh weights" : "Mesh weights"}
                      </button>
                      {weightOpen && (
                        <MeshWeights
                          doc={doc}
                          skin={skin}
                          revision={revision}
                          bone={selected}
                          part={weightPanelPart?.key ?? ""}
                          selectPart={setWeightPart}
                          vertex={weightVertex}
                          selectVertex={setWeightVertex}
                          apply={applyWeight}
                          applyStaged={applyStagedWeight}
                          images={images}
                          painting={painting}
                          paint={(value: boolean) => {
                            if (value) showInfluence(true);
                            setPan(false);
                            setPainting(value);
                          }}
                          focusMesh={(attachment: string) => setMeshId(attachment)}
                        />
                      )}
                    </div>
                  </SlotSetup>}
                </ConstraintSetup>
              )}
              {!setup && clip && j && (
                <EditingLocks
                  key={`${clip.id}:${selected}`}
                  doc={doc}
                  clip={clip}
                  selected={selected}
                  time_s={time_s}
                  apply={(command) =>
                    mutate(() => session.apply(revision, command))
                  }
                />
              )}
              {!clip && <p>No clips · showing base pose</p>}
              {(!clip || !j) && library}
              {!setup && clip && local && j && (
                <TransformFields
                  key={`${clip.id}:${selected}:${time_s}:${revision}`}
                  local={local}
                  track={j.track}
                  autoKey={autoKey}
                  insert={insert}
                  time_s={time_s}
                  frame={frame}
                  pause={() => play(false)}
                  commit={(edit, interpolation) =>
                    mutate(() =>
                      session.setKeyframe(revision, {
                        ...edit,
                        clip: clip.id,
                        node: selected,
                        time_s,
                        interpolation,
                      }),
                    )
                  }
                />
              )}
              {mode === "Animate" && clip && sample && j && (
                <SlotKeys
                  key={JSON.stringify([selected, clip.id])}
                  doc={doc}
                  clip={clip}
                  bone={selected}
                  skin={skin}
                  samples={sample.slots}
                  time={time_s}
                  revision={revision}
                  pause={() => play(false)}
                  seek={(time) => choose(active, time)}
                  previewMesh={(command) => {
                    if (!command) return showMeshPreview(undefined);
                    const scratch = previewGesture({ snapshot, clip, skin, time_s });
                    try {
                      showMeshPreview(scratch.sample(command));
                    } finally {
                      scratch.dispose();
                    }
                  }}
                  apply={(command) => mutate(() => session.apply(revision, command))}
                  editMesh={(command) => mutate(() => {
                    session.apply(revision, command);
                    if (command.type === "move_mesh_deform_key") choose(active, command.to_time_s);
                  })}
                  commit={(next) => mutate(() => {
                    session.apply(revision, {
                      type: "replace_document",
                      document: {
                        ...doc,
                        schema_version:
                          next.color_tracks?.length && doc.schema_version < 7 ? 7 : doc.schema_version,
                        clips: doc.clips.map(c => c === clip ? next : c),
                      },
                    });
                  })}
                />
              )}
              {!setup && j && (
                <div className="properties">
                  <h3>Joint details</h3>
                  <dl>
                    <dt>Parent</dt>
                    <dd>
                      {j.parent === null ? "None" : rig.get(j.parent)?.name}
                    </dd>
                    <dt>Length</dt>
                    <dd>
                      {j.length === null ? "—" : `${Math.abs(j.length)} u`}
                    </dd>
                  </dl>
                </div>
              )}
            </aside>
          </>
        )}
      </div>
      {!setup && clip && j && !layout.hidden.includes("timeline") && (
        <>
          <Split
            axis="y"
            resize={(n) =>
              setLayout((current) =>
                fitLayout({ ...current, bottom: current.bottom - n }))
            }
          />
          <section className={"timeline " + (preview ? "preview" : "")}>
            <div className="transport">
              <strong>
                <Diamond size={15} />
                <select
                  aria-label="Clip"
                  value={clip.id}
                  onChange={(event) => {
                    setClipId(event.target.value);
                  }}
                >
                  {doc.clips.map((c, i) => (
                    <option key={c.id} value={c.id}>
                      {clipLabels[i]}
                    </option>
                  ))}
                </select>
              </strong>
              {!preview && library}
              <small>{fps} fps</small>
              {mode === "Animate" && <RecentEvents recent={playback.recent} />}
              {!preview && (
                <MotionPanel
                  key={JSON.stringify(["motion", revision, clip.id, skin])}
                  session={session}
                  revision={revision}
                  clip={clip}
                  skin={skin}
                  joints={Array.from(rig.keys())}
                  selected={selected}
                  pause={() => play(false)}
                  jump={(node, time) => {
                    select(node);
                    choose("rotation", time);
                  }}
                />
              )}
              {!preview && (
                <PoseChecks
                  key={JSON.stringify(["poseChecks", revision, clip.id, skin])}
                  session={session}
                  revision={revision}
                  clip={clip}
                  skin={skin}
                  doc={doc}
                  images={images}
                  pause={() => play(false)}
                  seek={(time: number) => {
                    playback.reset();
                    setFrame(Math.round(keyFrame(time)));
                    setExact(time);
                  }}
                  openPart={(part: PosePart, time: number) => {
                    // The part is resolved through the weight tools' own key, so
                    // a linked mesh hands over the attachment it draws.
                    const entry = weightParts(doc, skin).find(
                      (candidate) =>
                        candidate.slot === part.slot &&
                        (candidate.attachment === part.attachment ||
                          candidate.source === part.attachment),
                    );
                    playback.reset();
                    setFrame(Math.round(keyFrame(time)));
                    setExact(time);
                    const bone = doc.slots.find((slot) => slot.id === part.slot)?.bone;
                    if (bone && rig.has(bone)) setSelection(bone);
                    if (!entry) return;
                    setWeightPart(entry.key);
                    setMeshId(entry.attachment);
                    if (part.vertex !== undefined) setWeightVertex(part.vertex);
                    showInfluence(true);
                  }}
                />
              )}
              <div className="space" />
              <div className="controls">
                <Tool
                  label="First frame"
                  icon={SkipBack}
                  onClick={() => seek(0)}
                />
                <Tool
                  label="Previous frame"
                  icon={StepBack}
                  onClick={() => seek(frame - 1)}
                />
                <Tool
                  label={playing ? "Pause" : "Play"}
                  icon={playing ? Pause : Play}
                  onClick={toggle}
                />
                <Tool
                  label="Next frame"
                  icon={StepForward}
                  onClick={() => seek(frame + 1)}
                />
                <Tool
                  label="Last frame"
                  icon={SkipForward}
                  onClick={() => seek(end)}
                />
                <Tool
                  label="Loop"
                  icon={Repeat2}
                  active={loop}
                  onClick={() => setLoop(!loop)}
                />
              </div>
              <div className="space" />
              {exact !== null &&
                exact !== Math.min(frame / fps, clip.duration_s) && (
                  <small className="exactTime" title={`${exact}s`}>
                    {exact}s
                  </small>
                )}
              <output title="Seconds : frames">{clock(frame)}</output>
              <small> / {clock(end)}</small>
              <em />
              <code>F {pad(frame)}</code>
            </div>
            {(mode === "Animate" || graph) && <KeyToolbar multi={multi} />}
            {graph ? (
              <CurveEditor
                {...selection}
                activate={activate}
                name={j.name}
                multi={multi}
                fps={fps}
                duration={clip.duration_s}
                identity={JSON.stringify([revision, clip.id, selected])}
                pause={() => play(false)}
                scrub={(t) => seek(Math.round(t * fps))}
                commit={(channel, index, interpolation) => {
                  const track = j.track!;
                  const key =
                    channel === "rotation"
                      ? { channel, ...track.rotation[index] }
                      : { channel, ...channelKeys(track, channel)[index] };
                  mutate(() =>
                    session.setKeyframe(revision, {
                      ...key,
                      clip: clip.id,
                      node: selected,
                      interpolation,
                    }),
                  );
                }}
              />
            ) : (
              <div className="sheet">
                <div className="trackNames">
                  <h4>Joint tracks</h4>
                  {!preview && (
                    <EventLabel events={clip.events} select={selectEvent} />
                  )}
                  {!preview && (
                    <NoteLabel notes={clipNotes} select={selectNote} />
                  )}
                  {!preview &&
                    tracks.map((i) => (
                      <React.Fragment key={i}>
                        <button
                          className={selected === i ? "selected" : ""}
                          onClick={() => select(i)}
                        >
                          <Bone size={14} color={rig.get(i)!.color} />
                          {rig.get(i)!.name}
                          {multi.byNode.has(i) && (
                            <span className="pickedCount">{multi.byNode.get(i)!.length}</span>
                          )}
                        </button>
                        {i === selected && (
                          <KeyLabels
                            {...selection}
                            insert={insert}
                            sampled={!!local}
                          />
                        )}
                      </React.Fragment>
                    ))}
                  {!preview && tintLanes.length > 0 && (
                    <div
                      className="slotTintLaneLabel"
                      title="Light and dark tint keys of the selected node's slots"
                    >
                      Slot tint
                      <span className="pickedCount">{tintLanes.length}</span>
                    </div>
                  )}
                </div>
                <div
                  className="lanes"
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    scrub(e);
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      scrub(e);
                  }}
                >
                  <div
                    className="ruler"
                    role="slider"
                    tabIndex={0}
                    aria-label="Frame"
                    aria-valuemin={0}
                    aria-valuemax={end}
                    aria-valuenow={frame}
                  >
                    {Array.from(
                      { length: Math.floor(end / interval) + 1 },
                      (_, i) => (
                        <span key={i} style={{ left: at(i * interval) }}>
                          {i * interval}
                        </span>
                      ),
                    )}
                  </div>
                  {!preview && (
                    <EventMarkers
                      events={clip.events}
                      position={(t) => at(keyFrame(t))}
                      select={selectEvent}
                    />
                  )}
                  {!preview && (
                    <NoteMarkers
                      notes={clipNotes}
                      position={(t) => at(keyFrame(t))}
                      select={selectNote}
                    />
                  )}
                  {!preview &&
                    tracks.map((i) => (
                      <React.Fragment key={i}>
                        <div
                          className={
                            "lane " + (selected === i ? "selected" : "")
                          }
                        >
                          {rig.get(i)!.times.map((k) => {
                            const track = rig.get(i)!;
                            const channelsAtKey = channelOrder.filter((channel) =>
                              channelKeys(track.track, channel).some((key) => key.time_s === k),
                            );
                            const picked = multi.byNode.get(i)?.includes(k);
                            const detail =
                              channelsAtKey.length > 1
                                ? `${channelsAtKey.length} channels`
                                : channelsAtKey[0] ?? "no channel";
                            return (
                              <button
                                key={k}
                                type="button"
                                className={
                                  "trackDot" + (picked ? " pickedTime" : "")
                                }
                                style={{
                                  left: at(keyFrame(k)),
                                  background: track.color,
                                }}
                                aria-pressed={!!picked}
                                aria-label={`${track.name} keys at ${k}s`}
                                title={`${track.name} · ${k}s · ${detail} · Select this joint and its keys`}
                                onPointerDown={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  if (e.code === "Space") e.stopPropagation();
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  pickTrackKey(i, k, e);
                                }}
                              />
                            );
                          })}
                        </div>
                        {i === selected && (
                          <KeyLanes
                            key={`${revision}:${clip.id}`}
                            {...selection}
                            position={(t) => at(keyFrame(t))}
                            multi={multi}
                            frameOf={keyFrame}
                            end={end}
                            move={move}
                          />
                        )}
                      </React.Fragment>
                    ))}
                  {!preview && !!doc.slot_range_masks?.length && (
                    <div className="lane maskPicker">
                      <select
                        aria-label="Animate mask"
                        value={selectedMask?.id ?? ""}
                        onChange={(e) => selectMask(e.target.value || undefined)}
                      >
                        <option value="">No mask keys</option>
                        {doc.slot_range_masks.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name || entry.id}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {!preview && clip && selectedMask && (
                    <MaskKeyLane
                      key={`${revision}:${clip.id}:${selectedMask.id}`}
                      mask={selectedMask}
                      clip={clip.id}
                      time_s={time_s}
                      end={end}
                      position={(f) => at(f)}
                      frameOf={keyFrame}
                      choose={(id, time) => {
                        selectMask(id);
                        playback.reset();
                        setFrame(Math.round(keyFrame(time)));
                        setExact(time);
                      }}
                      apply={(command) =>
                        mutate(() =>
                          session.apply(revision, command),
                          "Mask key refused. Unlock the protected time range first. ",
                        )
                      }
                    />
                  )}
                  {!preview && tintLanes.length > 0 && (
                    <div
                      className="lane tintLane"
                      aria-label="Slot tint keys"
                    >
                      {tintLanes.map((key) => (
                        <button
                          key={`${key.slot}:${key.layer}:${key.time_s}`}
                          type="button"
                          className="timelineKey tintKey"
                          style={{
                            left: at(keyFrame(key.time_s)),
                            color: key.layer === "Dark" ? "#89b6ff" : "#fac371",
                          }}
                          title={`${key.slot} · ${key.layer} tint · ${key.interpolation} · ${key.time_s}s`}
                          aria-label={`${key.layer} tint key for ${key.slot} at ${key.time_s}s`}
                          onClick={() => choose(active, key.time_s)}
                        />
                      ))}
                    </div>
                  )}
                  <div
                    className="playhead"
                    style={{ left: at(keyFrame(time_s)) }}
                  >
                    <b>{frame}</b>
                  </div>
                </div>
              </div>
            )}
          </section>
        </>
      )}
      {noteIndex !== null && clip && (
        <NoteEditor
          key={`note:${noteIndex}`}
          clip={clip}
          notes={clipNotes}
          index={noteIndex}
          time={time_s}
          select={selectNote}
          close={() => editNote(null)}
          save={(note) => {
            const all = (doc.clip_notes ?? []).slice();
            const positions = all.flatMap((entry, i) =>
              entry.clip === clip.id ? [i] : [],
            );
            const target = noteIndex >= 0 ? positions[noteIndex] : -1;
            if (!note) all.splice(target, 1);
            else if (target < 0) all.push(note);
            else all[target] = note;
            session.apply(revision, {
              type: "replace_document",
              document: { ...doc, clip_notes: all.length ? all : undefined },
            });
            if (note) {
              setFrame(Math.round(keyFrame(note.time_s)));
              setExact(note.time_s);
            }
            editNote(null);
            report("");
            refresh(session.snapshot());
          }}
        />
      )}

      {eventIndex !== null && clip && (
        <EventEditor
          key={eventIndex}
          clip={clip}
          index={eventIndex}
          time={time_s}
          select={selectEvent}
          close={() => editEvent(null)}
          save={(key) => {
            const events = clip.events.slice();
            if (!key) events.splice(eventIndex, 1);
            else if (eventIndex < 0) events.push(key);
            else events[eventIndex] = key;
            const clips = doc.clips.slice();
            clips[clipIndex] = { ...clip, events };
            session.apply(revision, {
              type: "replace_document",
              document: { ...doc, clips },
            });
            if (key) {
              setFrame(Math.round(keyFrame(key.time_s)));
              setExact(key.time_s);
            }
            editEvent(null);
            report("");
            refresh(session.snapshot());
          }}
        />
      )}
      {variantsOpen && !preview && (
        <VariantsDialog
          session={session}
          revision={revision}
          doc={doc}
          clip={clip}
          skin={skin}
          apply={(command) => {
            play(false);
            const { metrics } = session.applyWithMetrics(revision, command);
            refresh(session.snapshot());
            return metrics;
          }}
          close={() => openVariants(false)}
        />
      )}
      <ActivityConsole open={consoleOpen} setOpen={setConsoleOpen} />
      <footer>
        <span className={dirty ? "dirty" : ""} />
        {dirty ? "Unsaved changes" : "In memory"} <em />
        <div className="documentName" title={project.filename}>
          {doc.name}
        </div>{" "}
        · {rig.size} joints · r{revision}
        {!!missing && (
          <button
            className="missing"
            onClick={() => {
              setMode("Setup");
              seek(0);
            }}
          >
            {missing} missing {missing === 1 ? "image" : "images"} · Setup
          </button>
        )}
        {error && (
          <strong role="alert" title={error}>
            {error}
          </strong>
        )}
        <ActivityFooter
          open={consoleOpen}
          onOpen={() => setConsoleOpen(true)}
        />
        <div className="space" />
        Wheel to zoom <em /> Alt + drag to pan{" "}
        {!setup && clip && (
          <>
            <em />
            Space to play
          </>
        )}
      </footer>
    </main>
  );
}
const container = document.getElementById("root")!;
installTooltips(container);
const root = createRoot(container);
createAnimatorSession()
  .then(async (session) => {
    try {
      // Orbit's illustration ships as portable artwork in the `orbit` example
      // pack, so the demo and the example draw the same document art instead of
      // a renderer-owned painter. A build without the example tree, or a failed
      // fetch, still opens the rig: unbound parts stay reported and nothing
      // throws, exactly like a project with missing artwork.
      let images: ImageAssets | undefined;
      try {
        images = await createBundledPackAssets(JSON.parse(orbit), "orbit");
      } catch {
        images = undefined;
      }
      session.loadJson(orbit);
      recordActivity({
        key: "sessionStarted",
        severity: "info",
        params: { name: "Orbit" },
      });
      root.render(
        <Workspace initial={{ session, filename: "orbit.json", images }} />,
      );
    } catch (error) {
      session.dispose();
      throw error;
    }
  })
  .catch((error) =>
    root.render(<p role="alert">Cannot open Orbit: {String(error)}</p>),
  );
