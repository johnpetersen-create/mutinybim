// SPDX-License-Identifier: Apache-2.0
import { partDefinition, PartPlay, resolveDim, type ParamValue, type PartInteraction, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A door that works: a leaf on three butt hinges, a mortise lock, a cylinder
 * with a key in it and a surface closer, all one part with joints. The lock's
 * own works, `lockWorks`, are built twice: at full size inside the leaf, and
 * four times larger on a stand with a clear cover. One set of formulas
 * (`LOCK_FORMULAS`) moves both.
 *
 * Every size is made up. Nothing here is a product, a listing or a rating.
 */

type Axis = "x" | "y" | "z";
type Uv = readonly [number, number];
type Outline = readonly Uv[] | { readonly at: Uv; readonly r: number };

/** A flat shape pushed along an axis. Its outline is in the other two axes, in the order x, y, z. */
interface Solid {
  readonly axis: Axis;
  readonly from: number;
  readonly to: number;
  readonly outline: Outline;
  readonly holes?: readonly Outline[];
  readonly material: string;
  /** Takes this shape away from what the body has so far. */
  readonly cut?: true;
  /** More of it up the part's height. */
  readonly up?: { readonly count: number; readonly spacing: number };
}

type Joint = PartModel3["joints"][number];
type JointKind = Joint["kind"];

interface Body {
  readonly id: string;
  readonly name: string;
  readonly solids: readonly Solid[];
  /** The body it rides on. Absent: the frame. */
  readonly on?: string;
  readonly moves?: { readonly kind: Exclude<JointKind, "fixed">; readonly along: Axis; readonly at?: readonly [number, number, number]; /** Absent: a closure sets it. */ readonly by?: string };
}

const box = (u0: number, v0: number, u1: number, v1: number): Outline => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
const disc = (u: number, v: number, r: number): Outline => ({ at: [u, v], r });
const turn = (n: number) => Array.from({ length: n }, (_, i) => (2 * Math.PI * i) / n);

/** The tight outline round two discs: an arm, a paddle, a slot's end. */
function link([u0, v0]: Uv, r0: number, [u1, v1]: Uv, r1: number): Outline {
  const points = turn(48).flatMap((a): Uv[] => [[u0 + r0 * Math.cos(a), v0 + r0 * Math.sin(a)], [u1 + r1 * Math.cos(a), v1 + r1 * Math.sin(a)]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (sorted: readonly Uv[]) => {
    const out: Uv[] = [];
    for (const p of sorted) {
      for (let a = out.at(-2), b = out.at(-1); a && b && (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) <= 1e-9; a = out.at(-2), b = out.at(-1)) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(points), ...half([...points].reverse())];
}

/** The slot a pin of radius `r` sweeps along a bent way. */
function track(way: readonly Uv[], r: number): Outline {
  const side = (points: readonly Uv[]): Uv[] => points.map(([u, v], i) => {
    const heading = ([a, b]: readonly [Uv | undefined, Uv | undefined]) => (a && b ? Math.atan2(b[1] - a[1], b[0] - a[0]) : null);
    const before = heading([points[i - 1], points[i]]), after = heading([points[i], points[i + 1]]);
    const a = before ?? after ?? 0, b = after ?? before ?? 0, middle = (a + b) / 2, out = r / Math.cos((b - a) / 2);
    return [u + out * Math.sin(middle), v - out * Math.cos(middle)];
  });
  const cap = ([u, v]: Uv, [fromU, fromV]: Uv): Uv[] => {
    const heading = Math.atan2(v - fromV, u - fromU);
    return Array.from({ length: 11 }, (_, i) => heading - Math.PI / 2 + (Math.PI * (i + 1)) / 12).map((a) => [u + r * Math.cos(a), v + r * Math.sin(a)]);
  };
  const back = [...way].reverse();
  const [first, second] = way, [last, previous] = back;
  if (!first || !second || !last || !previous) throw new Error("A track needs two points");
  return [...side(way), ...cap(last, previous), ...side(back), ...cap(first, second)];
}

const PLANE = { x: "center_lr", y: "center_fb", z: "base" } as const;

/** The bodies as a part that moves. The first is the fixed piece. */
function mechanism(id: string, bodies: readonly Body[], closures: PartModel3["closures"]): PartModel3 {
  const sketches: PartModel3["sketches"] = [], profiles: PartModel3["profiles"] = [], features: PartModel3["features"] = [];
  const listed = bodies.map(({ id: body, name, solids }) => ({
    id: body, name,
    features: solids.flatMap((s, i) => {
      const key = `${body}_${i}`;
      const loops = [s.outline, ...(s.holes ?? [])];
      sketches.push({
        id: key, name: key, plane: PLANE[s.axis], constraints: [],
        points: loops.flatMap((loop, n) => ("r" in loop ? [loop.at] : loop).map(([u, v], p) => ({ id: `p${n}_${p}`, u, v }))),
        entities: loops.map((loop, n) => ("r" in loop ? { kind: "circle", id: `e${n}`, center: `p${n}_0`, radius: loop.r } : { kind: "polyline", id: `e${n}`, points: loop.map((_, p) => `p${n}_${p}`), closed: true })),
      });
      const [outer = "e0", ...holes] = loops.map((_, n) => `e${n}`);
      profiles.push({ id: `${key}_o`, name: key, sketch: key, outer: { edges: [outer] }, ...(holes.length > 0 ? { holes: holes.map((edge) => ({ edges: [edge] })) } : {}) });
      // The plane square to y faces its low side.
      const [start, end] = s.axis === "y" ? [-s.to, -s.from] : [s.from, s.to];
      features.push({ kind: "extrude", id: `${key}_s`, name: key, operation: s.cut ? "cut" : "join", profile: `${key}_o`, start, end, material: s.material });
      if (!s.up) return [`${key}_s`];
      features.push({ kind: "pattern", id: `${key}_n`, name: `${key} repeated`, features: [`${key}_s`], arrangement: { kind: "linear", axis: "z", count: s.up.count, spacing: s.up.spacing } });
      return [`${key}_s`, `${key}_n`];
    }),
  }));
  return {
    schema: 3, id, referencePlanes: [], sketches, profiles, features, symbols: [], planDisplay: "model", types: [],
    bodies: listed.slice(1),
    joints: bodies.slice(1).map(({ id: child, name, on = "ground", moves }): Joint => {
      const base = { id: `${child}_joint`, name, parent: on, child };
      if (!moves) return { ...base, kind: "fixed" };
      const [x, y, z] = moves.at ?? [0, 0, 0];
      return { ...base, kind: moves.kind, axis: { at: { x, y, z }, along: moves.along }, ...(moves.by === undefined ? {} : { value: { formula: moves.by } }) };
    }),
    closures,
  };
}

type Param = PartTypeDefinition["instanceParams"][number];
const share = (name: string, label: string, start = 0): Param => ({ name, label, kind: "number", min: 0, max: 1, default: start });
const worked = (name: string, label: string, kind: "length" | "angle" | "number", formula: string): Param => ({ name, label, kind, ...(kind === "length" ? { unit: "mm" as const } : {}), formula });

/** What the lock is worked from, millimetres at full size. */
export const LOCK_MM = { hubArm: 26.25, freePlay: 2, latchTravel: 19, liftArm: 31.25, plateTravel: 25, boltTravel: 25, thumbArm: 12.5 / Math.sin(Math.PI / 4), leverDeg: (Math.asin(0.8) * 180) / Math.PI } as const;
/** How far a lever goes down before it moves the latch. */
export const FREE_PLAY_DEG = (Math.asin(LOCK_MM.freePlay / LOCK_MM.hubArm) * 180) / Math.PI;

const within = (low: number, x: string, high: number) => `min(${high},max(${low},${x}))`;
/** 0 to 1. */
const part = (x: string) => within(0, x, 1);
const idle = LOCK_MM.plateTravel / 6;

/**
 * The lock's own movement, millimetres and degrees. A lever turns a hub whose
 * 26.25 mm arm travels 26.25 sin(turn), 21 at full turn: 2 of free play, then
 * 19 of latch. The inside hub has a second arm that lifts the plate, and the
 * plate's slot draws the bolt: nothing for the first and last sixth of its
 * travel, and half as fast again between. The lift is one way, so a thumbturn
 * moves the plate and leaves the lever alone. The outside hub has no such arm.
 *
 * `bolt` runs 0 to 1 as a key goes once round. The cylinder's cam has the
 * bolt's notch for the quarter turn in the middle, and the bolt goes as far as
 * the cam's tip does. `strike` is how far the strike holds the latch in.
 */
const LOCK_FORMULAS = (bolt: string, strike: string): readonly Param[] => [
  worked("latch_back", "Latch drawn", "length", within(0, `max(hand_back,${strike})`, LOCK_MM.latchTravel)),
  worked("cam_plate", "Bolt plate, from the thumbturn or the cam", "length", `${idle}+${LOCK_MM.boltTravel / 2}*(1-sin(${within(-45, `360*${bolt}-180`, 45)})/sin(45))/1.5+${idle}*(${part(`(0.375-${bolt})/0.125`)}-${part(`(${bolt}-0.625)/0.125`)})`),
  worked("plate", "Bolt plate lifted", "length", `max(cam_plate,${LOCK_MM.liftArm}*sin(${LOCK_MM.leverDeg}*inside))`),
  worked("bolt_back", "Bolt drawn", "length", within(0, `1.5*(plate-${idle})`, LOCK_MM.boltTravel)),
  worked("thumb_turn", "Thumbturn", "angle", `asin(${within(-1, `(plate/${LOCK_MM.plateTravel / 2}-1)*sin(45)`, 1)})`),
  // A throw goes only as far as the bolt is let out.
  worked("key_turn", "Key, turned", "angle", `360*if(key>0,min(key,${bolt}),key)`),
];
const HAND_FORMULA = worked("hand_back", "Latch drawn by a lever", "length", `max(0,${LOCK_MM.hubArm}*max(sin(${LOCK_MM.leverDeg}*inside),sin(${LOCK_MM.leverDeg}*outside))-${LOCK_MM.freePlay})`);

const FINISHES: NonNullable<PartTypeDefinition["materials"]> = [
  { id: "part.leaf", name: "Red paint", color: "#9e1b22", roughness: 0.42, metalness: 0.05, clearcoat: 0.35 },
  { id: "part.frame", name: "Charcoal paint", color: "#33383d", roughness: 0.55, metalness: 0.1 },
  { id: "part.satin", name: "Satin stainless", color: "#c9ced2", roughness: 0.3, metalness: 0.85 },
  { id: "part.brass", name: "Brass", color: "#d2a03f", roughness: 0.28, metalness: 0.85 },
  { id: "part.steel", name: "Zinc plate", color: "#9aa2a8", roughness: 0.45, metalness: 0.7 },
  { id: "part.closer", name: "Aluminum paint", color: "#b4b7b9", roughness: 0.45, metalness: 0.45 },
  { id: "part.inside", name: "Inside hub, red", color: "#c8352b", roughness: 0.5, metalness: 0.05 },
  { id: "part.outside", name: "Outside hub, blue", color: "#2f6fb5", roughness: 0.5, metalness: 0.05 },
  { id: "part.plate", name: "Bolt plate, green", color: "#3d8c56", roughness: 0.5, metalness: 0.05 },
  { id: "part.thumb", name: "Thumbturn hub, orange", color: "#dc8428", roughness: 0.5, metalness: 0.05 },
  { id: "part.cam", name: "Cylinder cam, violet", color: "#8a5cc2", roughness: 0.5, metalness: 0.05 },
  { id: "part.dark", name: "Dark steel", color: "#24272a", roughness: 0.7, metalness: 0.3 },
  { id: "part.glass", name: "Clear glass", color: "#dcebf0", roughness: 0.05, metalness: 0, opacity: 0.16 },
];

interface LockAt {
  /** The middle of the lever's hub, and the back of the case. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  /** What the lock is fixed to. */
  readonly on?: string;
  /** Where each side's trim sits, measured from the back of the case at full size. */
  readonly faces: { readonly outside: number; readonly inside: number };
  /** How far a lever's grip stands off that face. */
  readonly standOff: number;
  readonly cover: string;
  /** No roses and a thinner lever, to see the hubs past them. */
  readonly bare?: boolean;
  /** The key and the plug it turns, outside the case. */
  readonly key: readonly Solid[];
}

/** Height of the bolt, its thumbturn and the cylinder over the lever's hub. */
const BOLT_UP = 92;
/** Sizes of the case from the hub, full size: back, front (the faceplate's outside), bottom and top. */
const CASE = { back: -38, front: 70, bottom: -30, top: 132, deep: 26 } as const;

/** The lock, drawn latched and bolted. Sizes are at full size from the hub's middle and the back of its case. */
function lockWorks({ x, y, z, scale: k, on, faces, standOff, cover, bare = false, key }: LockAt): readonly Body[] {
  const home = { x, y, z };
  const other = { x: ["y", "z"], y: ["x", "z"], z: ["x", "y"] } as const;
  const placed = (axis: Axis, outline: Outline): Outline => {
    const [u, v] = other[axis];
    const move = ([a, b]: Uv): Uv => [home[u] + k * a, home[v] + k * b];
    return "r" in outline ? { at: move(outline.at), r: k * outline.r } : outline.map(move);
  };
  const solid = (axis: Axis, from: number, to: number, outline: Outline, material: string, holes: readonly Outline[] = []): Solid =>
    ({ axis, from: home[axis] + k * Math.min(from, to), to: home[axis] + k * Math.max(from, to), outline: placed(axis, outline), material, ...(holes.length > 0 ? { holes: holes.map((hole) => placed(axis, hole)) } : {}) });
  const across = (from: number, to: number, outline: Outline, material: string, holes?: readonly Outline[]) => solid("y", from, to, outline, material, holes);
  const at = (u: number, w: number): readonly [number, number, number] => [x + k * u, y, z + k * w];
  const ride = on === undefined ? {} : { on };
  const slide = (name: string) => `-${k}*${name}`;

  /** A side's trim: out is away from the case. */
  const side = (which: "outside" | "inside") => {
    const face = faces[which], out = which === "inside" ? 1 : -1;
    return (from: number, to: number, outline: Outline, material: string, holes?: readonly Outline[]) => across(face + out * from, face + out * to, outline, material, holes);
  };
  /** A round rose turns with what it carries: nobody sees it turn, and it is a larger thing to face. */
  const rose = (which: "outside" | "inside", w: number, r: number) => side(which)(0, 8, disc(0, w, r), "part.satin");
  const lever = (which: "outside" | "inside", hubSide: number): Solid[] => {
    const trim = side(which);
    return [
      across(hubSide, faces[which], disc(0, 0, 5), "part.steel"),
      trim(0, standOff + 2, disc(0, 0, bare ? 5 : 10), "part.satin"),
      trim(standOff, standOff + (bare ? 8 : 14), link([0, 0], bare ? 7 : 12, [-112, 0], bare ? 5 : 9.5), "part.satin"),
      // On a door the lever returns to the face, and has a rose.
      ...(bare ? [] : [rose(which, 0, 27), trim(12, standOff + 2, disc(-112, 0, 9), "part.satin")]),
    ];
  };
  const { back, front, bottom, top, deep } = CASE;
  const armUp = link([0, 0], 5, [0, LOCK_MM.hubArm], 4);

  return [
    {
      id: "case", name: "Lock case", ...ride,
      solids: [
        across(0, 1.5, box(back, bottom, front - 3, top), "part.dark", [disc(0, 0, 5.6), disc(0, BOLT_UP, 5.6)]),
        across(1.5, deep - 1.5, box(back, bottom, front - 3, bottom + 2), "part.dark"),
        across(1.5, deep - 1.5, box(back, top - 2, front - 3, top), "part.dark"),
        across(1.5, deep - 1.5, box(back, bottom + 2, back + 2, top - 2), "part.dark"),
        across(deep - 1.5, deep, box(back, bottom, front - 3, top), cover, [disc(0, 0, 5.6), disc(0, BOLT_UP, 5.6)]),
        // The faceplate, in the leaf's edge.
        solid("x", front - 3, front, box(-3, bottom - 10, 29, top + 14), "part.brass", [box(5.2, 6.7, 20.8, 29.3), box(5.2, 78.7, 20.8, 105.3)]),
        // The plate runs on two posts, and the latch's bar between two more.
        ...[45, 57].flatMap((w) => [across(1.5, 18.4, disc(24, w, 2.3), "part.steel"), across(18.4, 20, disc(24, w, 4.4), "part.steel")]),
        across(1.5, 7.5, disc(8, 39.7, 2.4), "part.steel"),
        across(1.5, 7.5, disc(30, 29.3, 2.4), "part.steel"),
      ],
    },
    {
      id: "latch", name: "Latch", ...ride, moves: { kind: "prismatic", along: "x", by: slide("latch_back") },
      solids: [
        solid("z", 7, 29, [[56, 5.5], [89, 5.5], [89, 7.5], [72.5, 20.5], [56, 20.5]], "part.brass"),
        // Its tail goes over the hubs' arms and down behind them.
        across(2.5, 7, box(56, 20, 64, 37), "part.brass"),
        across(2.5, 7, box(-14, 32, 64, 37), "part.brass"),
        across(2.5, 13, box(-14, 12, -LOCK_MM.freePlay - 4, 37), "part.brass"),
      ],
    },
    {
      id: "bolt", name: "Deadbolt", ...ride, moves: { kind: "prismatic", along: "x", by: slide("bolt_back") },
      solids: [
        across(5.5, 20.5, box(69, BOLT_UP - 13, 95, BOLT_UP + 13), "part.brass"),
        across(6.5, 12.5, box(28, BOLT_UP - 10, 70, BOLT_UP + 10), "part.brass"),
        across(12.5, 18.3, disc(37, BOLT_UP, 2.5), "part.steel"),
        across(18.3, 18.8, disc(37, BOLT_UP, 4.4), "part.steel"),
        // The tail the cylinder's cam moves it by: the cam's tip comes into the notch, goes 25 mm with it, and leaves.
        across(2, 5.4, ([[5.8, 14.5], [9.8, 14.5], [9.8, 20.7], [15.2, 20.7], [15.2, 14.5], [40, 14.5], [40, 25], [5.8, 25]] as const).map(([u, w]): Uv => [u, BOLT_UP + w]), "part.brass"),
        across(2, 6.6, box(30, BOLT_UP + 6, 40, BOLT_UP + 25), "part.brass"),
      ],
    },
    {
      id: "plate", name: "Bolt plate", ...ride, moves: { kind: "prismatic", along: "z", by: `${k}*plate` },
      solids: [
        across(14, 18, [[14, 4], [34, 4], [34, 62], [43, 62], [43, 98], [-25, 98], [-25, 58], [14, 58]], "part.plate", [
          link([24, 20], 2.6, [24, 57], 2.6),
          // The bolt's pin stays at one height and this slot climbs past it.
          track([[37, 92], [37, 92 - 25 / 6], [12, 92 - 125 / 6], [12, 67]], 2.75),
          link([-18, 79.5], 3, [-12.2, 79.5], 3),
        ]),
        across(8.5, 14, box(14, 4, 34, 9), "part.plate"),
      ],
    },
    {
      id: "lever_in", name: "Inside lever", ...ride, moves: { kind: "revolute", along: "y", at: at(0, 0), by: `-${LOCK_MM.leverDeg}*inside` },
      solids: [across(8.5, 12.5, disc(0, 0, 8.5), "part.inside"), across(8.5, 12.5, armUp, "part.inside"), across(8.5, 12.5, link([0, 0], 4, [LOCK_MM.liftArm, 0], 4), "part.inside"), ...lever("inside", 12.5)],
    },
    {
      id: "lever_out", name: "Outside lever", ...ride, moves: { kind: "revolute", along: "y", at: at(0, 0), by: `-${LOCK_MM.leverDeg}*outside` },
      solids: [across(3, 7, disc(0, 0, 8.5), "part.outside"), across(3, 7, armUp, "part.outside"), ...lever("outside", 3)],
    },
    {
      id: "thumb", name: "Thumbturn", ...ride, moves: { kind: "revolute", along: "y", at: at(0, BOLT_UP), by: "thumb_turn" },
      solids: [
        across(19, 23, disc(0, BOLT_UP, 8), "part.thumb"),
        across(19, 23, link([0, BOLT_UP], 5, [-LOCK_MM.thumbArm, BOLT_UP], 4), "part.thumb"),
        across(13.6, 19, disc(-LOCK_MM.thumbArm, BOLT_UP, 2.75), "part.steel"),
        across(23, faces.inside, disc(0, BOLT_UP, 5), "part.steel"),
        ...(bare ? [] : [rose("inside", BOLT_UP, 24)]),
        side("inside")(0, 12, disc(0, BOLT_UP, 6), "part.satin"),
        side("inside")(11, 24, link([-12, BOLT_UP + 12], 6.5, [12, BOLT_UP - 12], 6.5), "part.satin"),
      ],
    },
    {
      id: "key", name: "Key and cam", ...ride, moves: { kind: "revolute", along: "y", at: at(0, BOLT_UP), by: "key_turn" },
      solids: [
        ...key,
        across(-1.6, 5.4, disc(0, BOLT_UP, 5), "part.cam"),
        across(2, 5.4, link([0, BOLT_UP], 1.6, [0, BOLT_UP - LOCK_MM.thumbArm], 1.6), "part.cam"),
        across(2, 5.4, disc(0, BOLT_UP - LOCK_MM.thumbArm, 2.5), "part.cam"),
      ],
    },
  ];
}

/** The door, millimetres. Its frame is centered on x, its outside face is at y 0 and it opens that way. */
export const DOOR_MM = {
  leaf: { width: 915, height: 2134, thickness: 45, bottom: 10 },
  gap: 3, frameFace: 50, frameDepth: 150,
  /** The hinges' pin, in plan, proud of the outside face. */
  pin: { x: -459, y: -8 },
  leverHeight: 1000, backset: 70,
  /** The closer: its spindle on the leaf and its shoe on the frame, both in plan with the door shut, and the two arms. */
  closer: { spindle: { x: -279, y: 80 }, shoe: { x: -159, y: 82 }, mainArm: 280, forearm: 180, armsAt: 2122 },
  openDeg: 90,
} as const;

/** The hole in the wall that the frame fills. */
export const DOOR_HOLE = { width: DOOR_MM.leaf.width + 2 * (DOOR_MM.gap + DOOR_MM.frameFace), height: DOOR_MM.leaf.bottom + DOOR_MM.leaf.height + DOOR_MM.gap + DOOR_MM.frameFace } as const;

const EDGE = DOOR_MM.leaf.width / 2;
const JAMB = EDGE + DOOR_MM.gap;
const HEAD = DOOR_MM.leaf.bottom + DOOR_MM.leaf.height + DOOR_MM.gap;
/** The stop the leaf shuts against. */
const STOP = { from: 47, to: 112, deep: 16 } as const;
/** The back of the lock's case, inside the leaf. */
const CASE_Y = 9.5;

/** Three butt hinges of five knuckles. The frame has the outer two and the middle one. */
function hinge(which: "frame" | "leaf"): Solid[] {
  const high = 114, first = 250 - high / 2, each = high / 5, up = { count: 3, spacing: 825 };
  const { pin } = DOOR_MM;
  const [u0, u1] = which === "frame" ? [-JAMB, -JAMB + 1.3] : [-EDGE - 1.3, -EDGE];
  return [
    { axis: "z", from: first, to: first + high, outline: box(u0, 0, u1, 42), material: "part.steel", up },
    ...(which === "frame" ? [0, 2, 4] : [1, 3]).flatMap((n): Solid[] => {
      const span = { axis: "z" as const, from: first + n * each + 0.2, to: first + (n + 1) * each - 0.2, material: "part.steel", up };
      return [{ ...span, outline: disc(pin.x, pin.y, 6.5) }, { ...span, outline: box(u0, pin.y, u1, 0) }];
    }),
  ];
}

function frame(): Solid[] {
  const { frameDepth: deep, frameFace: face, closer: { shoe, armsAt }, leverHeight } = DOOR_MM;
  const jamb = (s: 1 | -1): Uv[] => ([[JAMB + face, 0], [JAMB, 0], [JAMB, STOP.from], [JAMB - STOP.deep, STOP.from], [JAMB - STOP.deep, STOP.to], [JAMB, STOP.to], [JAMB, deep], [JAMB + face, deep]] as const).map(([u, v]) => [s * u, v]);
  const latch = box(14, leverHeight + 5, 32, leverHeight + 31), bolt = box(14, leverHeight + BOLT_UP - 15, 32, leverHeight + BOLT_UP + 15);
  const [low, high] = [leverHeight - 55, leverHeight + 160];
  const pocket = (outline: Outline, deepest: number): Solid => ({ axis: "x", from: JAMB - 0.1, to: JAMB + deepest, outline, material: "part.dark", cut: true });
  return [
    { axis: "z", from: 0, to: HEAD, outline: jamb(-1), material: "part.frame" },
    { axis: "z", from: 0, to: HEAD, outline: jamb(1), material: "part.frame" },
    { axis: "z", from: HEAD, to: HEAD + face, outline: box(-JAMB - face, 0, JAMB + face, deep), material: "part.frame" },
    { axis: "z", from: HEAD - STOP.deep, to: HEAD, outline: box(-JAMB + STOP.deep, STOP.from, JAMB - STOP.deep, STOP.to), material: "part.frame" },
    pocket(latch, 20), pocket(bolt, 28), pocket(box(-1, low, 42, high), 1.5),
    // The strike, with a lip that meets the latch before the frame does.
    { axis: "x", from: JAMB, to: JAMB + 1.5, outline: [[0, low], [42, low], [42, high], [0, high], [0, leverHeight + 46], [-12, leverHeight + 46], [-12, leverHeight - 10], [0, leverHeight - 10]], holes: [latch, bolt], material: "part.brass" },
    { axis: "z", from: 0, to: 8, outline: box(-JAMB + STOP.deep, 0, JAMB - STOP.deep, deep), material: "part.steel" },
    ...hinge("frame"),
    // The closer's shoe, under the stop, and its pin.
    { axis: "z", from: HEAD - STOP.deep - 4, to: HEAD - STOP.deep, outline: box(shoe.x - 41, 58, shoe.x + 41, 106), material: "part.closer" },
    { axis: "z", from: armsAt - 3.4, to: HEAD - STOP.deep - 4, outline: disc(shoe.x, shoe.y, 5), material: "part.steel" },
  ];
}

function leafBody(): Solid[] {
  const { leaf: { thickness, bottom, height }, backset, leverHeight: z } = DOOR_MM;
  const hub = EDGE - backset;
  const lite = box(-150, 1300, 110, 1900);
  const cut = { material: "part.leaf", cut: true } as const;
  const bead = (from: number, to: number): Solid => ({ axis: "y", from, to, outline: box(-170, 1280, 130, 1920), holes: [lite], material: "part.frame" });
  return [
    { axis: "y", from: 0, to: thickness, outline: box(-EDGE, bottom, EDGE, bottom + height), holes: [lite], material: "part.leaf" },
    // The mortise, the faceplate's seat, and holes for the spindles and the cylinder.
    { ...cut, axis: "y", from: CASE_Y - 0.1, to: CASE_Y + CASE.deep + 0.1, outline: box(hub + CASE.back - 0.1, z + CASE.bottom - 0.1, EDGE + 1, z + CASE.top + 0.1) },
    { ...cut, axis: "x", from: EDGE - 3.1, to: EDGE + 1, outline: box(CASE_Y - 3.1, z + CASE.bottom - 10.1, CASE_Y + 29.1, z + CASE.top + 14.1) },
    { ...cut, axis: "y", from: -1, to: thickness + 1, outline: disc(hub, z, 9) },
    { ...cut, axis: "y", from: CASE_Y + 10, to: thickness + 1, outline: disc(hub, z + BOLT_UP, 9) },
    { ...cut, axis: "y", from: -1, to: CASE_Y, outline: disc(hub, z + BOLT_UP, 13.2) },
    bead(-6, 0), bead(thickness, thickness + 6),
    { axis: "y", from: 19, to: 26, outline: lite, material: "part.glass" },
    ...hinge("leaf"),
  ];
}

/** The way it opens, as a plan draws it. In short arcs: a plan draws each with a few straight lines. */
const SWING: PartTypeDefinition["symbol"] = [
  { kind: "line", from: [DOOR_MM.pin.x, DOOR_MM.pin.y], to: [DOOR_MM.pin.x, DOOR_MM.pin.y - DOOR_MM.leaf.width], pen: "medium" },
  ...Array.from({ length: 9 }, (_, i) => ({ kind: "arc" as const, center: [DOOR_MM.pin.x, DOOR_MM.pin.y] as [number, number], radius: DOOR_MM.leaf.width, startDeg: 270 + 10 * i, sweepDeg: 10, pen: "thin" as const })),
];

/** Where the leaf rests with the bolt out and caught on the strike's edge: 0.2 mm off it, in degrees. */
export const AJAR_DEG = (() => {
  const { pin } = DOOR_MM, over = JAMB - pin.x, inner = CASE_Y + 20.5 - pin.y + 0.2;
  return ((Math.asin(inner / Math.hypot(over, pin.y)) - Math.atan2(-pin.y, over)) * 180) / Math.PI;
})();

type States = NonNullable<PartInteraction["states"]>;
const drawn = { bolt: 0, missed: 0 }, thrown = { bolt: 1, missed: 0 }, caught = { bolt: 1, missed: 1 };

/**
 * What a hand does to the bolt. Using something finds the first state that
 * matches how things are and goes to the next one, so each state here that is
 * found is followed by what it leads to. With the leaf open a throw goes to
 * `caught`: the bolt comes out in front of the strike.
 */
const THUMBTURN_STATES: States = [
  { name: "Drawn", action: "Draw the bolt", values: { ...drawn, open: 0 } },
  { name: "Thrown", action: "Throw the bolt", values: thrown },
  { name: "Drawn, door open", action: "Draw the bolt", values: drawn },
  { name: "Thrown, door open", action: "Throw the bolt", values: caught },
  { name: "Drawn again", action: "Draw the bolt", values: drawn },
];
/** A key goes once round, one way to throw and the other to draw. `spun` is set back at once, so a state that turns it is never found. */
const turned = (key: 1 | -1) => ({ key, spun: 1 });
const KEY_STATES: States = [
  { name: "Thrown", action: "Throw the bolt", values: { bolt: 1 } },
  { name: "Turned to draw", action: "Draw the bolt", values: { ...drawn, ...turned(-1) } },
  { name: "Drawn", action: "Draw the bolt", values: { ...drawn, open: 0 } },
  { name: "Turned to throw", action: "Throw the bolt", values: { ...thrown, ...turned(1) } },
  { name: "Drawn, door open", action: "Draw the bolt", values: drawn },
  { name: "Turned to throw, door open", action: "Throw the bolt", values: { ...caught, ...turned(1) } },
];
/** A full turn looks like none, so once round it starts from nothing again. */
const keyHome = (seconds: number): PartInteraction =>
  ({ id: "key_home", name: "Key, once round", trigger: "signal", body: "key", seconds: 0, returnAfterSeconds: seconds + 0.1, states: [{ name: "Upright", values: { key: 0, spun: 0 } }, { name: "Turned", values: { spun: 0 } }] });
const spun = share("spun", "Key just turned");
const turnOfKey: Param = { name: "key", label: "Key: 1 is once round to throw, -1 to draw", kind: "number", min: -1, max: 1, default: 0 };

/**
 * The door. Its levers, thumbturn and key are four things to use. A lever
 * springs back while the leaf goes on, so each lever `moves` the leaf and the
 * closer of its own door, and no other. The leaf goes unless the bolt is in
 * the strike, and the closer brings it back.
 *
 * The lock holds the leaf. It turns only while a lever has the latch out of
 * the strike, or once it is `past` it. A bolt thrown in the strike holds it
 * whatever the lever does, because nothing answers. One thrown on an open door
 * is `missed`: the leaf comes back as far as the bolt lets it and rests there.
 * One thrown while the leaf is already on its way back waits until it is home.
 */
export function workingDoor(): PartTypeDefinition {
  const { leaf: { thickness }, backset, leverHeight: z, pin, openDeg, closer: { spindle, shoe, mainArm, forearm, armsAt } } = DOOR_MM;
  const hub = EDGE - backset;
  const on = "leaf";
  // The leaf's edge has gone this far when the latch's nose meets, rides over and leaves the strike's lip.
  const gone = "919*sin(leaf_turn)";
  const answer = { trigger: "signal", body: "leaf", seconds: 1.6, delaySeconds: 0.36 } as const;
  const away = { open: 1, past: 1 };
  const lever = { trigger: "use", moves: ["closer", "swing"], seconds: 0.3, returnAfterSeconds: 0.5 };
  const interactions: PartInteraction[] = [
    { ...lever, id: "inside_lever", name: "Inside lever", body: "lever_in", states: [{ name: "Level", action: "Let go", values: { inside: 0 } }, { name: "Turned", action: "Turn and push", values: { inside: 1, ...drawn } }] },
    { ...lever, id: "outside_lever", name: "Outside lever", body: "lever_out", states: [{ name: "Level", action: "Let go", values: { outside: 0 } }, { name: "Turned", action: "Turn and pull", values: { outside: 1 } }] },
    // Each turn of a lever starts its wait again, before the leaf answers. It holds back for anyone near.
    { ...answer, id: "closer", name: "Closer", returnAfterSeconds: 4, clearMm: 400, states: [{ name: "Shuts the door", values: { open: 0, past: 0, waits: 0 } }, { name: "Waits", values: { waits: 1 } }, { name: "Waits again", values: { waits: 1 } }] },
    { ...answer, id: "swing", name: "Door", states: [{ name: "Held by the bolt", values: { ...thrown, open: 0 } }, { name: "Shut", values: { open: 0 } }, { name: "Open", values: away }, { name: "Open still", values: away }] },
    { id: "thumbturn", name: "Thumbturn", trigger: "use", body: "thumb", seconds: 0.9, states: THUMBTURN_STATES },
    { id: "key", name: "Key", trigger: "use", body: "key", moves: ["key_home"], seconds: 0.7, states: KEY_STATES },
    keyHome(0.7),
  ];
  const elbow = spindle.x + mainArm;
  return partDefinition("Door hardware", {
    typeName: "Working door with mortise lock", category: "generic", description: "A hinged door whose lock, bolt and closer move together. Made-up sizes, no product.",
    typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: SWING, tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "door-hardware-1" }, materials: FINISHES,
    instanceParams: [
      share("inside", "Inside lever"), share("outside", "Outside lever"), share("bolt", "Deadbolt"), share("missed", "Deadbolt thrown with the door open"), turnOfKey, spun,
      share("open", "Pushed or pulled open"), share("past", "Latch already past the strike"), share("waits", "Closer waiting"),
      HAND_FORMULA,
      worked("free", "Latch out of the strike's way", "number", `max(${part(`(hand_back-${LOCK_MM.latchTravel - DOOR_MM.gap})/${DOOR_MM.gap}`)},${part("(past-0.02)/0.03")})`),
      worked("wish", "How far the leaf has gone", "number", "open*free"),
      worked("rests", "Bolt out in front of the strike", "number", "min(missed,bolt)"),
      worked("out", "Bolt, as far as the leaf lets it out", "number", `max(rests,(bolt-rests)*${part("1-20*wish")}*${part("1-20*rests")})`),
      worked("leaf_turn", "Leaf open", "angle", `max(${AJAR_DEG}*${part("(rests-0.06)/0.3")},${openDeg}*max(0,(open-0.05)/0.95)*free)`),
      ...LOCK_FORMULAS("out", `if(${gone}<0.8,0,17.2-1.27*max(0,${gone}-29))`),
    ],
    interactions,
    model: { ...mechanism("working_door", [
      { id: "ground", name: "Frame", solids: frame() },
      { id: "leaf", name: "Leaf", solids: leafBody(), moves: { kind: "revolute", along: "z", at: [pin.x, pin.y, 0], by: "-leaf_turn" } },
      ...lockWorks({ x: hub, y: CASE_Y, z, scale: 1, on, faces: { outside: -CASE_Y, inside: thickness - CASE_Y }, standOff: 38, cover: "part.dark", key: [
        { axis: "y", from: -8, to: 8, outline: disc(hub, z + BOLT_UP, 9), material: "part.satin" },
        { axis: "y", from: -6, to: 0, outline: disc(hub, z + BOLT_UP, 22), material: "part.brass" },
        { axis: "x", from: hub - 1.2, to: hub + 1.2, outline: box(-26, z + BOLT_UP - 4, -8, z + BOLT_UP + 4), material: "part.satin" },
        { axis: "x", from: hub - 1.2, to: hub + 1.2, outline: disc(-36, z + BOLT_UP, 13), holes: [disc(-42, z + BOLT_UP, 3.5)], material: "part.satin" },
      ] }),
      {
        id: "cylinder", name: "Cylinder and kick plate", on, solids: [
          { axis: "y", from: 0, to: CASE_Y, outline: disc(hub, z + BOLT_UP, 13), holes: [disc(hub, z + BOLT_UP, 9.6)], material: "part.brass" },
          { axis: "y", from: thickness, to: thickness + 1.2, outline: box(-420, 40, 420, 290), material: "part.satin" },
        ],
      },
      {
        id: "closer", name: "Closer body", on, solids: [
          { axis: "x", from: spindle.x - 56, to: spindle.x + 190, outline: [[thickness, 2047], [92, 2047], [103, 2058], [103, 2093], [92, 2104], [thickness, 2104]], material: "part.closer" },
          { axis: "z", from: 2104, to: armsAt - 11, outline: disc(spindle.x, spindle.y, 9), material: "part.steel" },
          { axis: "x", from: spindle.x + 190, to: spindle.x + 192, outline: disc(74, 2070, 4), material: "part.steel" },
          { axis: "x", from: spindle.x + 190, to: spindle.x + 192, outline: disc(74, 2084, 4), material: "part.steel" },
        ],
      },
      {
        id: "arm", name: "Closer main arm", on, moves: { kind: "revolute", along: "z", at: [spindle.x, spindle.y, 0] }, solids: [
          { axis: "z", from: armsAt - 11, to: armsAt - 4, outline: link([spindle.x, spindle.y], 13, [elbow, spindle.y], 10), material: "part.closer" },
          { axis: "z", from: armsAt - 4, to: armsAt - 3.2, outline: disc(spindle.x, spindle.y, 8), material: "part.steel" },
          { axis: "z", from: armsAt - 4, to: armsAt + 5, outline: disc(elbow, spindle.y, 5), material: "part.steel" },
          { axis: "z", from: armsAt + 4.4, to: armsAt + 6, outline: disc(elbow, spindle.y, 8), material: "part.steel" },
        ],
      },
      {
        id: "forearm", name: "Closer forearm", on: "arm", moves: { kind: "revolute", along: "z", at: [elbow, spindle.y, 0] }, solids: [
          { axis: "z", from: armsAt - 3, to: armsAt + 4, outline: link([elbow, spindle.y], 11, [elbow + forearm, spindle.y], 11), holes: [disc(elbow, spindle.y, 5.6), disc(elbow + forearm, spindle.y, 5.6)], material: "part.closer" },
        ],
      },
    ], [{
      id: "shoe_pin", name: "Forearm on its shoe", kind: "coincident", solve: { joints: ["arm_joint", "forearm_joint"], branch: 1 },
      a: { body: "forearm", at: { x: elbow + forearm, y: spindle.y, z: armsAt } }, b: { body: "ground", at: { x: shoe.x, y: shoe.y, z: armsAt } },
    }]), planDisplay: "both" },
  });
}

/** How much larger the lock on the stand is, and the height of its lever. */
export const BIG_LOCK = { scale: 4, hubHeight: 1150 } as const;

/** The same lock on a stand, larger, with a clear cover and half a jamb beside it. It starts bolted. */
export function bigLock(): PartTypeDefinition {
  const { scale: k, hubHeight: z } = BIG_LOCK;
  const y = -(CASE.deep / 2) * k;
  const shelf = z + k * (CASE.bottom - 10), up = z + k * BOLT_UP;
  const holes = [box(y + k * 4.5, z + k * 5, y + k * 22, z + k * 31), box(y + k * 4.5, z + k * 77, y + k * 22, z + k * 107)];
  return partDefinition("Door hardware", {
    typeName: "Mortise lock, four times size", category: "generic", description: "The working door's lock enlarged, with a clear cover. Made-up sizes, no product.",
    typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "door-hardware-1" }, materials: FINISHES,
    instanceParams: [share("inside", "Inside lever"), share("outside", "Outside lever"), share("bolt", "Deadbolt", 1), turnOfKey, spun, HAND_FORMULA, ...LOCK_FORMULAS("bolt", "0")],
    interactions: [
      { id: "inside_lever", name: "Inside lever", trigger: "use", body: "lever_in", seconds: 1.1, returnAfterSeconds: 0.9, states: [{ name: "Level", action: "Let go", values: { inside: 0 } }, { name: "Turned", action: "Turn", values: { inside: 1, bolt: 0 } }] },
      { id: "outside_lever", name: "Outside lever", trigger: "use", body: "lever_out", seconds: 1.1, returnAfterSeconds: 0.9, states: [{ name: "Level", action: "Let go", values: { outside: 0 } }, { name: "Turned", action: "Turn", values: { outside: 1 } }] },
      { id: "thumbturn", name: "Thumbturn", trigger: "use", body: "thumb", seconds: 1.2, states: [{ name: "Drawn", action: "Draw the bolt", values: { bolt: 0 } }, { name: "Thrown", action: "Throw the bolt", values: { bolt: 1 } }] },
      { id: "key", name: "Key", trigger: "use", body: "key", moves: ["key_home"], seconds: 1.6, states: [
        { name: "Thrown", action: "Throw the bolt", values: { bolt: 1 } }, { name: "Turned to draw", action: "Draw the bolt", values: { bolt: 0, ...turned(-1) } },
        { name: "Drawn", action: "Draw the bolt", values: { bolt: 0 } }, { name: "Turned to throw", action: "Throw the bolt", values: { bolt: 1, ...turned(1) } },
      ] },
      keyHome(1.6),
    ],
    model: mechanism("big_lock", [
      {
        id: "ground", name: "Stand and strike", solids: [
          { axis: "z", from: 0, to: 20, outline: box(-300, -260, 500, 260), material: "part.frame" },
          { axis: "z", from: 20, to: shelf - 20, outline: box(20, -45, 180, 45), material: "part.frame" },
          { axis: "z", from: shelf - 20, to: shelf, outline: box(k * CASE.back - 8, y - 14, k * 106, -y + 24), material: "part.frame" },
          { axis: "z", from: shelf, to: shelf + 10 * k, outline: box(k * CASE.back, y, k * 66, -y), material: "part.frame" },
          { axis: "x", from: k * 73, to: k * 74.5, outline: box(y - k * 3, shelf, y + k * 29, z + k * 146), holes, material: "part.brass" },
          // Half the jamb is cut away, so the latch and the bolt show in front of it.
          { axis: "x", from: k * 74.5, to: k * 106, outline: box(y - k * 3, shelf, y + k * 5, z + k * 146), material: "part.frame" },
        ],
      },
      ...lockWorks({ x: 0, y, z, scale: k, faces: { outside: 0, inside: CASE.deep }, standOff: 14, cover: "part.glass", bare: true, key: [
        { axis: "y", from: y - 14 * k, to: y - 1.6 * k, outline: disc(0, up, 9 * k), material: "part.brass" },
        { axis: "x", from: -1.2 * k, to: 1.2 * k, outline: box(y - 20 * k, up - 4 * k, y - 14 * k, up + 4 * k), material: "part.satin" },
        { axis: "x", from: -1.2 * k, to: 1.2 * k, outline: disc(y - 30 * k, up, 12 * k), holes: [disc(y - 36 * k, up, 3 * k)], material: "part.satin" },
      ] }),
    ], []),
  });
}

/** One of the type's worked values at these settings. */
export function workedValue(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, name: string): number {
  return resolveDim(def, values, { param: name });
}

export interface HardwareAnswer {
  readonly control: string;
  readonly bolted: boolean;
  /** Millimetres the latch and bolt are out of the leaf's edge, and degrees the leaf is open, once everything has gone as far as it goes. */
  readonly latchMm: number;
  readonly boltMm: number;
  readonly leafDeg: number;
}

/** What each lever does to the door, latched and bolted: used as in a walk, then the door's own formulas at where everything is on its way to. */
export function doorAnswers(definition: PartTypeDefinition = workingDoor()): readonly HardwareAnswer[] {
  const levers = (definition.interactions ?? []).filter(({ id }) => id.endsWith("_lever"));
  return levers.flatMap((use) => [false, true].map((bolted): HardwareAnswer => {
    const play = new PartPlay(() => ({ definition, values: { bolt: bolted ? 1 : 0 } }), () => ["door"]);
    play.use("door", use.id);
    const values = Object.fromEntries(definition.instanceParams.flatMap(({ name }) => {
      const goal = play.goalOf("door", name);
      return goal === undefined ? [] : [[name, goal]];
    }));
    const read = (name: string) => workedValue(definition, values, name);
    return { control: use.name, bolted, leafDeg: read("leaf_turn"), latchMm: LOCK_MM.latchTravel - read("latch_back"), boltMm: LOCK_MM.boltTravel - read("bolt_back") };
  }));
}
