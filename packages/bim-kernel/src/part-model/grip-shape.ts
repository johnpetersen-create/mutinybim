import type { Mat4Tuple, Vec3Tuple } from "@permitzip/bim-geometry";
import type { PartGrip } from "./grips";
import { applyMat4 } from "./mat4";

/**
 * How a person would take hold of something nobody has described: from the
 * boxes it is drawn with, the way it goes, and where they stand. Everything is
 * in one frame, in millimetres with Z up, and what comes back is the same
 * `PartGrip` a script can write by hand. A door's leaf, a scripted cupboard
 * and an add-on's crank go through these same rules.
 */

export interface GripBox {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

export interface GripShape {
  /** What moves, piece by piece. */
  readonly pieces: readonly GripBox[];
  /** From where it is to where using it takes it (column-major 4×4, a rigid move). */
  readonly travel: Mat4Tuple;
  readonly eye: Vec3Tuple;
  /** The point they face. Absent: the middle of it. */
  readonly facing?: Vec3Tuple;
}

/** A point being worked out. */
type Point = [number, number, number];
type Axis = 0 | 1 | 2;
const AXES: readonly Axis[] = [0, 1, 2];
const others = (axis: Axis): readonly [Axis, Axis] => (axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1]);

/** The most a hand closes round, half of it, and the longest thing that still reads as a handle. */
const BAR = 52;
const MAX_RADIUS = 26;
const HANDLE = 800;
/** Anything smaller than this all round is worked with a finger or pinched. */
const SMALL = 140;
/** A leaf taller than this is a person's height: its hardware is where hands work it, between these heights off its foot. */
const TALL = 1500;
const LOW = 700;
const HIGH = 1600;
const HELD = 1050;
/** One that lifts is taken as low as this. */
const LIFT = 150;

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);
const sizeOf = (b: GripBox, axis: Axis) => b.max[axis] - b.min[axis];
const middleOf = (b: GripBox): Point => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const unit = (axis: Axis, sign: number): Point => [axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0];
const moved = (p: Vec3Tuple, by: Vec3Tuple, times = 1): Point => [p[0] + by[0] * times, p[1] + by[1] * times, p[2] + by[2] * times];
const less = (a: Vec3Tuple, b: Vec3Tuple): Point => moved(a, b, -1);
const dot = (a: Vec3Tuple, b: Vec3Tuple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (v: Vec3Tuple) => Math.hypot(...v);
const scaled = (v: Vec3Tuple, by: number): Point => [v[0] * by, v[1] * by, v[2] * by];
/** The axis on which something is most. */
const most = (of: (axis: Axis) => number): Axis => AXES.reduce((best, axis) => (of(axis) > of(best) ? axis : best), 0);

/** The long axis of a thing a hand can close round: long one way and slim the other two. */
function barAxis(box: GripBox): Axis | null {
  for (const axis of AXES) {
    const [a, b] = others(axis);
    const thick = Math.max(sizeOf(box, a), sizeOf(box, b));
    const long = sizeOf(box, axis);
    if (long >= 55 && long <= HANDLE && thick <= BAR && long > 1.6 * thick) return axis;
  }
  return null;
}

/** Closing round a bar, where the person points at it and with the whole palm on it. */
function onBar(kind: "lever" | "bar", box: GripBox, axis: Axis, out: Point, facing: Vec3Tuple): PartGrip {
  const at = middleOf(box);
  const room = Math.max(0, sizeOf(box, axis) / 2 - 50);
  at[axis] = clamp(facing[axis], at[axis] - room, at[axis] + room);
  const [a, b] = others(axis);
  return { kind, at, out, along: unit(axis, 1), thicknessMm: 2 * clamp((sizeOf(box, a) + sizeOf(box, b)) / 4, 3, MAX_RADIUS) };
}

/** One face of a leaf, a lid or a drawer front, and what is fixed to it. */
export interface GripFace {
  readonly leaf: GripBox;
  /** What is on it. Null: not on this face. */
  readonly fixed: readonly (GripBox | null)[];
  /** Which way the face looks: its axis, and 1 or -1 along it. */
  readonly axis: Axis;
  readonly side: 1 | -1;
  /** Its free edge, away from the hinge: that axis, and 1 or -1 along it. Null: it slides or lifts. */
  readonly free: { readonly axis: Axis; readonly side: 1 | -1 } | null;
  /** It goes away from the person, so they can also just push. */
  readonly away: boolean;
  readonly facing?: Vec3Tuple;
}

export interface FixedGrip {
  readonly grip: PartGrip;
  /** Which of `fixed` it is. */
  readonly piece: number;
  /** The point a lever turns about. */
  readonly pivot?: Point;
}

/** What of the things fixed to a face a person there would take: a lever, a pull, a knob, a push bar or a push plate. Null when nothing there is for a hand. */
export function gripOnFace({ leaf, fixed, axis, side, free, away, facing }: GripFace): FixedGrip | null {
  // Across: toward the free edge. Up: the other way along the face.
  const [first, second] = others(axis);
  const across = free?.axis ?? (first === 2 ? second : first);
  const up = across === first ? second : first;
  const surface = side > 0 ? leaf.max[axis] : -leaf.min[axis];
  const tall = sizeOf(leaf, 2) > TALL;
  const out = unit(axis, side);
  const toward = free ? { free: unit(across, free.side) } : {};
  const found = new Map<string, FixedGrip>();
  fixed.forEach((box, piece) => {
    if (!box) return;
    const outer = side > 0 ? box.max[axis] : -box.min[axis];
    const proud = outer - surface;
    if (proud < 1) return;
    if (tall && (box.max[2] - leaf.min[2] < (free ? LOW : LIFT) || box.min[2] - leaf.min[2] > HIGH)) return;
    const w = sizeOf(box, across), h = sizeOf(box, up);
    // Off the face: only its outer part, when what holds it on is drawn with it in one piece.
    const deep = Math.min(sizeOf(box, axis), proud);
    const middle = middleOf(box);
    const held = (name: string, kind: PartGrip["kind"], along: Axis, thick: number, inward: number, more: { readonly pivot?: Point; readonly at?: Point } = {}) => {
      if (found.has(name)) return;
      const at = more.at ?? middle;
      at[axis] = side * (outer - inward);
      found.set(name, { grip: { kind, at, out, along: unit(along, 1), thicknessMm: clamp(thick, 4, 2 * MAX_RADIUS), ...toward }, piece, ...(more.pivot ? { pivot: more.pivot } : {}) });
    };
    const round = (thin: number) => Math.min(30, (thin + Math.min(deep, 40)) / 2);
    if (!free) {
      const long = w >= h ? across : up;
      const thin = Math.min(w, h);
      if (Math.max(w, h) > 60 && Math.max(w, h) > 1.6 * thin && thin <= 60 && deep >= 8) held("pull", "bar", long, round(thin), Math.min(deep / 2, thin));
    } else if (w >= 70 && w <= 260 && h <= 75 && w > 1.6 * h && deep >= 12) {
      const end = free.side > 0 ? box.max[across] : box.min[across];
      const pivot = middleOf(box);
      pivot[across] = end - free.side * Math.min(20, w * 0.12);
      const thick = round(h);
      held("lever", "lever", across, thick, deep > 46 ? thick / 2 : deep / 2, { pivot });
    } else if (w > 260 && h <= 170 && deep >= 20) {
      const at = middleOf(box);
      at[across] = (free.side > 0 ? box.max[across] : box.min[across]) - free.side * Math.min(240, w / 2);
      held("push bar", "push", across, 20, 0, { at });
    } else if (h >= 60 && w <= 60 && h > 1.6 * w && deep >= 12) {
      const at = middleOf(box);
      const want = facing?.[up] ?? (tall ? leaf.min[up] + HELD : at[up]);
      const room = Math.max(0, h / 2 - 60);
      at[up] = clamp(want, at[up] - room, at[up] + room);
      held("pull", "bar", up, (w + Math.min(deep, 1.5 * w)) / 2, Math.min(deep, w) / 2, { at });
    } else if (Math.max(w, h) <= 90 && Math.min(w, h) >= 20 && deep >= 15) {
      held("knob", "knob", across, Math.min(w, h), Math.min(12, deep / 2));
    } else if (h >= 120 && w >= 60 && w <= 400 && deep < 12) {
      const at = middleOf(box);
      if (tall) at[up] = clamp(leaf.min[up] + 1150, box.min[up], box.max[up]);
      held("plate", "push", across, 5, 0, { at });
    }
  });
  for (const name of away ? ["lever", "push bar", "plate", "knob", "pull"] : ["lever", "pull", "knob", "push bar"]) {
    const grip = found.get(name);
    if (grip) return grip;
  }
  return null;
}

/** How a hand would use a body, from its shape and the way it goes. */
export function gripFromShape({ pieces, travel, eye, facing: faced }: GripShape): PartGrip | null {
  const [firstPiece] = pieces;
  if (!firstPiece) return null;
  const volume = (b: GripBox) => sizeOf(b, 0) * sizeOf(b, 1) * sizeOf(b, 2);
  const main = pieces.reduce((big, piece) => (volume(piece) > volume(big) ? piece : big), firstPiece);
  const whole = pieces.reduce<GripBox>((box, piece) => ({
    min: [Math.min(box.min[0], piece.min[0]), Math.min(box.min[1], piece.min[1]), Math.min(box.min[2], piece.min[2])],
    max: [Math.max(box.max[0], piece.max[0]), Math.max(box.max[1], piece.max[1]), Math.max(box.max[2], piece.max[2])],
  }), firstPiece);
  const centre = middleOf(whole);
  const facing = faced ?? centre;
  const goes = (p: Vec3Tuple) => less(applyMat4(travel, [p[0], p[1], p[2]]), p);
  const turned = Math.acos(clamp((travel[0] + travel[5] + travel[10] - 1) / 2, -1, 1));
  // The turn's axis, by its largest part. A half turn's comes from the diagonal.
  const spin: Point = turned > 3 ? [travel[0], travel[5], travel[10]] : [Math.abs(travel[6] - travel[9]), Math.abs(travel[8] - travel[2]), Math.abs(travel[1] - travel[4])];
  const flat = most((axis) => -sizeOf(main, axis));
  // Its face is the flat side the person is on.
  const looks = (axis: Axis): 1 | -1 => (eye[axis] < centre[axis] ? -1 : 1);
  const out = unit(flat, looks(flat));
  /** The side of it the eye is furthest out from. */
  const gap = AXES.map((axis) => eye[axis] - clamp(eye[axis], whole.min[axis], whole.max[axis]));
  const nearAxis = most((axis) => Math.abs(gap[axis] ?? 0));
  const near = unit(nearAxis, (gap[nearAxis] ?? 0) < 0 ? -1 : 1);

  if (Math.max(sizeOf(whole, 0), sizeOf(whole, 1), sizeOf(whole, 2)) <= SMALL) {
    const extent = (way: Vec3Tuple) => Math.abs(way[0]) * sizeOf(whole, 0) + Math.abs(way[1]) * sizeOf(whole, 1) + Math.abs(way[2]) * sizeOf(whole, 2);
    const move = goes(centre);
    const far = length(move);
    if (turned > 0.15 && far < 0.35 * Math.hypot(sizeOf(whole, 0), sizeOf(whole, 1), sizeOf(whole, 2))) {
      const axis = most((a) => Math.abs(spin[a]));
      const [a, b] = others(axis);
      const across = [sizeOf(whole, a), sizeOf(whole, b)] as const;
      const front = unit(axis, looks(axis));
      if (Math.max(...across) < 1.7 * Math.min(...across)) return { kind: "knob", at: centre, out: front, along: unit(a, 1), thicknessMm: clamp((across[0] + across[1]) / 2, 10, 90) };
      return onBar("lever", whole, across[0] > across[1] ? a : b, front, facing);
    }
    const way = far > 0.01 ? scaled(move, 1 / far) : scaled(near, -1);
    const sight = less(eye, centre);
    // It goes straight in under a finger, or over to one side.
    if (far <= 0.01 || dot(way, sight) < -0.3 * length(sight)) {
      const top = scaled(way, -1);
      return { kind: "press", at: moved(centre, top, extent(top) / 2), out: top, along: unit(flat, 1) };
    }
    const square = moved(near, way, -dot(near, way));
    const front = length(square) > 0.3 ? scaled(square, 1 / length(square)) : out;
    const depth = extent(front);
    // The side it leaves, near its front: a fingertip is 15 mm thick and must not go into what is behind.
    const at = moved(moved(centre, way, -extent(way) / 2), front, depth / 2 - Math.min(depth / 2, 8));
    return { kind: "flick", at, out: front, along: way, free: scaled(way, -1) };
  }

  const long = barAxis(whole);
  if (long !== null) return onBar(turned > 0.15 ? "lever" : "bar", whole, long, nearAxis === long ? out : near, facing);

  // Something broad: by what is fixed to it, or by its free edge when it comes toward the person, or with the palm when it goes away.
  const heart = middleOf(main);
  const sides = others(flat).flatMap((axis) => ([1, -1] as const).map((side) => {
    const edge = moved(heart, unit(axis, side), sizeOf(main, axis) / 2);
    // Where two edges go as far, the upper one is easier to reach.
    return { axis, side, edge, far: length(goes(edge)) + (axis === 2 ? side * 0.1 : 0) };
  }));
  const free = sides.reduce((best, s) => (s.far > best.far + 1e-3 ? s : best));
  const move = goes(free.edge);
  const comes = dot(move, out) > 0.15 * length(move);
  const own = pieces.length > 1 && gripOnFace({
    leaf: main, fixed: pieces.map((piece) => (piece === main ? null : piece)), axis: flat, side: looks(flat),
    free: turned > 0.05 ? free : null, away: !comes, ...(faced ? { facing: faced } : {}),
  });
  if (own) return own.grip;
  const along = others(flat).find((axis) => axis !== free.axis) ?? flat;
  const at = free.edge;
  // Along the edge, as near as it runs to where the person points.
  const half = Math.max(0, sizeOf(main, along) / 2 - 80);
  at[along] = clamp(facing[along], at[along] - half, at[along] + half);
  const outward = unit(free.axis, free.side);
  const thick = sizeOf(main, flat);
  if (comes && thick <= 60) return { kind: "hook", at, out, along: unit(along, 1), thicknessMm: Math.max(4, thick), free: outward };
  const palm = moved(moved(at, outward, -Math.min(110, sizeOf(main, free.axis) / 2)), out, thick / 2);
  return { kind: "push", at: palm, out, along: outward, free: outward };
}

/** Something that stays where it is, and where on it a hand would go. */
export interface StillGripShape {
  readonly piece: GripBox;
  readonly eye: Vec3Tuple;
  /** Where the hand would be with nothing there. */
  readonly near: Vec3Tuple;
}

/** The middle of a flat hand is this far in from an edge it goes over. */
const PALM = 65;
const HALF_HAND = 45;

/**
 * How a hand holds on to something that doesn't move, to pull the body along
 * it: round anything slim enough, with the fingers over a small ledge, flat on
 * the top of anything broad, and otherwise flat against its face.
 */
export function gripStill({ piece, eye, near }: StillGripShape): PartGrip {
  const out = most((axis) => (axis === 2 ? -1 : Math.max(piece.min[axis] - eye[axis], eye[axis] - piece.max[axis])));
  const side = eye[out] < (piece.min[out] + piece.max[out]) / 2 ? -1 : 1;
  const front = unit(out, side);
  const across: Axis = out === 0 ? 1 : 0;
  const slim = AXES.find((axis) => axis !== out && others(axis).every((a) => sizeOf(piece, a) <= BAR) && sizeOf(piece, axis) > 1.6 * Math.max(...others(axis).map((a) => sizeOf(piece, a))));
  if (slim !== undefined) return onBar("bar", piece, slim, front, near);
  const at = middleOf(piece);
  // The whole width of the hand on it, or its middle.
  const room = Math.max(0, sizeOf(piece, across) / 2 - HALF_HAND);
  at[across] = clamp(near[across], at[across] - room, at[across] + room);
  const deep = sizeOf(piece, out);
  const edge = side > 0 ? piece.max[out] : piece.min[out];
  if (deep <= SMALL && sizeOf(piece, 2) <= SMALL) {
    at[out] = edge - side * Math.min(deep / 2, MAX_RADIUS);
    at[2] = piece.max[2];
    return { kind: "hook", at, out: front, along: unit(across, 1), free: [0, 0, 1], thicknessMm: Math.min(deep, 2 * MAX_RADIUS) };
  }
  if (near[2] >= piece.max[2] - PALM) {
    at[out] = edge - side * Math.min(PALM, deep / 2);
    at[2] = piece.max[2];
    return { kind: "push", at, out: [0, 0, 1], along: unit(across, 1) };
  }
  at[out] = edge;
  at[2] = Math.max(near[2], piece.min[2]);
  return { kind: "push", at, out: front, along: unit(across, 1) };
}

/** Where a hand near a point takes a grip that runs along something: anywhere on that piece, with the whole palm on it. */
export function gripAlong(grip: PartGrip, piece: GripBox, near: Vec3Tuple, at: Vec3Tuple): Point {
  if (!grip.along) return [at[0], at[1], at[2]];
  const way = scaled(grip.along, 1 / length(grip.along));
  let from = -Infinity, to = Infinity;
  for (const axis of AXES) {
    if (Math.abs(way[axis]) < 0.05) continue;
    const ends = [(piece.min[axis] - at[axis]) / way[axis], (piece.max[axis] - at[axis]) / way[axis]] as const;
    from = Math.max(from, Math.min(...ends) + 50);
    to = Math.min(to, Math.max(...ends) - 50);
  }
  return moved(at, way, from < to ? clamp(dot(less(near, at), way), from, to) : 0);
}
