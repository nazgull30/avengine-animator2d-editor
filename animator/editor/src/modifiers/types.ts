export type RigNode = { id: string; name: string; parent: string | null };
export type Point = { x: number; y: number };
export type LockWindow = { start_s: number; end_s: number };
export type Chain = { root: string; mid: string; tip: string };
export type Coefficients = {
  translation_x: number; translation_y: number; rotation: number; scale_x: number; scale_y: number;
};
export type ParameterChannel = keyof Coefficients;
export type ParameterDriver = {
  kind: "parameter_driver";
  driver: string; driver_channel: ParameterChannel; driver_from: number; driver_to: number;
  target: string; target_channel: ParameterChannel; target_from: number; target_to: number;
};
export type ModifierKind =
  | ParameterDriver
  | { kind: "look_at"; node: string; target: Point; offset_rad: number; max_angle_rad: number | null }
  | { kind: "rotation_limit"; node: string; min_rad: number; max_rad: number }
  | { kind: "spring_bone"; node: string; stiffness: number; damping: number; mass?: number; gravity: Point;
      max_offset: number; history: { capacity: number; samples: { time_s: number; offset: Point; velocity: Point }[] } }
  | { kind: "foot_lock"; node: string; anchor: Point; windows: LockWindow[] }
  | ({ kind: "two_bone_ik"; target: string; pole: Point | null; stretch_limit?: number; squash_limit?: number } & Chain)
  | WeightedPath
  | { kind: "copy_transform"; source: string; target: string; coefficients: Coefficients };


export type PathInfluence = { node: string; weight: number };
export type WeightedPoint = { point: Point; influences?: PathInfluence[] };
export type WeightedSegment =
  | { kind: "line"; to: WeightedPoint }
  | { kind: "cubic"; control1: WeightedPoint; control2: WeightedPoint; to: WeightedPoint };
export type PathMode = "tangent" | "chain_scale";
export type WeightedPath = {
  kind: "weighted_path";
  chain: string[];
  spacing: number;
  start: number;
  mode?: PathMode;
  path: { start: WeightedPoint; closed?: boolean; segments: WeightedSegment[] };
};
export type ModifierType = ModifierKind["kind"];
export interface ParametersProps {
  value: ModifierKind;
  nodes: readonly RigNode[];
  /** Longest clip in the document, in seconds. */
  duration: number;
  onChange: (next: ModifierKind) => void;
  disabled?: boolean;
}
