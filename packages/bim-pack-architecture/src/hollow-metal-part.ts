// SPDX-License-Identifier: Apache-2.0
import { OPENING_WRAP_OFFSET, OPENING_WRAP_PARAMS, partDefinition, type PartInteraction, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";

import { hollowMetalDetail, hollowMetalKeySide, hollowMetalLatch, type FoldedCut, type HollowMetalDetail, type HollowMetalFitting, type HollowMetalPrep, type HollowMetalResult, type MemberId, type Pt } from "./hollow-metal";

/**
 * One hollow metal opening in 3D: three folded frame members, what is fixed to
 * them, and a leaf that swings on its pins. Every size is read from the same
 * detail as the flat blanks, so a prep in the frame is the hole in the blank.
 *
 * Everything is worked with the hinges on the left (-x) and mirrored once, by
 * `handed`, for the other hand.
 */

export const HOLLOW_METAL_FRAME_GROUP = "Hollow metal frame";
/** The opening as JSON, on the opening's type. */
export const HOLLOW_METAL_DATA_PARAM = "hm_data";
/** How far apart the drawn-apart frame stands, 0 to 1. */
const HOLLOW_METAL_APART_PARAM = "apart";
/** The drawn-apart frame's model id. No form shows it, so only this add-on's own type has it. */
export const HOLLOW_METAL_APART_MODEL = "hollow_metal_apart";
export const HOLLOW_METAL_OPENING_MODEL = "hollow_metal_opening";
/** The hinge jamb is the piece that stands still: everything else is fixed to it or swings from it. */
export const HOLLOW_METAL_BODY = { hingeJamb: "ground", leaf: "leaf" } as const;

type Axis = "x" | "y" | "z";
type Joint = PartModel3["joints"][number];
type Sketch = PartModel3["sketches"][number];
/** A closed line, or a circle. */
type Loop = readonly Pt[] | { readonly at: Pt; readonly r: number };

/** A flat shape pushed along an axis. Its outline is in the other two axes, in the order x, y, z. */
interface Solid {
  readonly axis: Axis;
  readonly from: number;
  readonly to: number;
  readonly outline: Loop;
  readonly holes?: readonly Loop[];
  readonly material: string;
  /** Takes this shape away from what its body has so far. */
  readonly cut?: true;
}

interface Body {
  readonly id: string;
  readonly name: string;
  readonly solids: readonly Solid[];
  /** The body it rides on. Absent: the fixed piece. */
  readonly on?: string;
  readonly moves?: { readonly kind: "revolute" | "prismatic"; readonly along: Axis; readonly at?: Pt; readonly value: NonNullable<Extract<Joint, { kind: "revolute" }>["value"]> };
}

const MATERIALS: NonNullable<PartTypeDefinition["materials"]> = [
  { id: "part.frame", name: "Frame paint, charcoal", color: "#4d565e", roughness: 0.5, metalness: 0.15 },
  { id: "part.primer", name: "Shop primer, gray", color: "#b3babd", roughness: 0.6, metalness: 0.2 },
  { id: "part.leaf", name: "Leaf paint, red", color: "#9e1b22", roughness: 0.42, metalness: 0.05, clearcoat: 0.35 },
  { id: "part.plate", name: "Reinforcement, zinc", color: "#9aa2a8", roughness: 0.45, metalness: 0.7 },
  { id: "part.anchor", name: "Anchors, galvanized", color: "#7fa3b5", roughness: 0.5, metalness: 0.55 },
  { id: "part.satin", name: "Satin stainless", color: "#c9ced2", roughness: 0.3, metalness: 0.85 },
  { id: "part.brass", name: "Brass", color: "#d2a03f", roughness: 0.28, metalness: 0.85 },
];

const FITTING_MATERIAL: Readonly<Record<HollowMetalFitting["kind"], string>> = {
  hinge_plate: "part.plate", shim: "part.plate", strike_plate: "part.plate", closer_plate: "part.plate", stud_clip: "part.anchor", floor_clip: "part.anchor", strike: "part.brass",
};

/** The hinges' and lock's own shapes, typical. The working lock is another part: this one shows where it goes. */
const KNUCKLE = { r: 6.5, count: 5, clear: 0.2 } as const;
/** The latch runs this far back into the leaf, and this loose in it. */
const LATCH = { tail: 22, clear: 0.5 } as const;
/** The latch is drawn in over this much of the swing, before its edge has crossed the clearance in its hole. */
const LATCH_IN_DEG = 0.05;
const LEVER = { spindle: 7.5, rose: 26, roseDeep: 8, hub: 9, standOff: 40, thick: 12, length: 112, half: 9.5 } as const;
const CYLINDER = { r: 12, collar: 21, collarDeep: 6, turn: [4, 14], turnDeep: 16 } as const;
/** Where a person looks to put the frame together: a post in the middle of the empty opening, with a button on both sides. */
const POST = { half: 18, sign: [110, 14, 1180, 1480], button: 42, buttonOut: 12, buttonUp: 1330 } as const;
/** How far each piece of the drawn-apart frame goes. */
const APART = { jamb: 350, head: 300, fittings: 200, strike: 120 } as const;

const box = (u0: number, v0: number, u1: number, v1: number): readonly Pt[] => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
/** A round bar, in enough flats to look round at any size, the same either way up or over. */
const round = (u: number, v: number, r: number): readonly Pt[] => Array.from({ length: 24 }, (_, i): Pt => [u + r * Math.cos((Math.PI * i) / 12), v + r * Math.sin((Math.PI * i) / 12)]);
const tidy = (n: number) => Math.round(n * 1e4) / 1e4 + 0;

/** A bar with round ends, level, from one centre to another. */
function capsule(u0: number, u1: number, v: number, r: number): readonly Pt[] {
  const end = (u: number, start: number) => Array.from({ length: 9 }, (_, i): Pt => {
    const a = start + (Math.PI * i) / 8;
    return [u + r * Math.cos(a), v + r * Math.sin(a)];
  });
  return [...end(Math.max(u0, u1), -Math.PI / 2), ...end(Math.min(u0, u1), Math.PI / 2)];
}

/** The one mirror: hinges on the left as worked, or on the right. */
function handed(h: 1 | -1, s: Solid): Solid {
  if (h === 1) return s;
  if (s.axis === "x") return { ...s, from: -s.to, to: -s.from };
  const over = (loop: Loop): Loop => ("r" in loop ? { ...loop, at: [-loop.at[0], loop.at[1]] } : loop.map(([u, v]): Pt => [-u, v]));
  return { ...s, outline: over(s.outline), ...(s.holes ? { holes: s.holes.map(over) } : {}) };
}

const PLANE = { x: "center_lr", y: "center_fb", z: "base" } as const;

function sketchOf(id: string, plane: string, loops: readonly Loop[], open: readonly (readonly Pt[])[] = []): Sketch {
  const all = [...loops, ...open];
  return {
    id, name: id, plane, constraints: [],
    points: all.flatMap((loop, n) => ("r" in loop ? [loop.at] : loop).map(([u, v], p) => ({ id: `p${n}_${p}`, u: tidy(u), v: tidy(v) }))),
    entities: all.map((loop, n) => ("r" in loop
      ? { kind: "circle", id: `e${n}`, center: `p${n}_0`, radius: loop.r }
      : { kind: "polyline", id: `e${n}`, points: loop.map((_, p) => `p${n}_${p}`), closed: n < loops.length })),
  };
}

/** The bodies as a part that moves. The first is the fixed piece. */
function mechanism(id: string, h: 1 | -1, bodies: readonly Body[], drawn: Pick<PartModel3, "symbols" | "sketches" | "planDisplay">): PartModel3 {
  const sketches: Sketch[] = [], profiles: PartModel3["profiles"] = [], features: PartModel3["features"] = [];
  const listed = bodies.map(({ id: body, name, solids }) => ({
    id: body, name,
    features: solids.map((solid, i) => {
      const s = handed(h, solid), key = `${body}_${i}`, holes = s.holes ?? [];
      sketches.push(sketchOf(key, PLANE[s.axis], [s.outline, ...holes]));
      profiles.push({ id: `${key}_o`, name: key, sketch: key, outer: { edges: ["e0"] }, ...(holes.length > 0 ? { holes: holes.map((_, n) => ({ edges: [`e${n + 1}`] })) } : {}) });
      // The plane square to y faces its low side.
      const [start, end] = s.axis === "y" ? [-s.to, -s.from] : [s.from, s.to];
      features.push({ kind: "extrude", id: `${key}_s`, name: key, operation: s.cut ? "cut" : "join", profile: `${key}_o`, start: tidy(start), end: tidy(end), material: s.material });
      return `${key}_s`;
    }),
  }));
  return {
    schema: 3, id, referencePlanes: [], types: [], closures: [], profiles, features,
    sketches: [...sketches, ...drawn.sketches], symbols: drawn.symbols, planDisplay: drawn.planDisplay,
    bodies: listed.slice(1),
    joints: bodies.slice(1).map(({ id: child, name, on = "ground", moves }): Joint => {
      const base = { id: `${child}_joint`, name, parent: on, child };
      if (!moves) return { ...base, kind: "fixed" };
      const [x, y] = moves.at ?? [0, 0];
      return { ...base, kind: moves.kind, axis: { at: { x: tidy(h * x), y: tidy(y), z: 0 }, along: moves.along }, value: moves.value };
    }),
  };
}

/** A prep as the shape it takes away. */
function cutSolid(cut: FoldedCut, material: string): Solid {
  const [from, to] = cut.y;
  const outline = cut.kind === "box" ? box(cut.x[0], cut.z[0], cut.x[1], cut.z[1]) : { at: [cut.x, cut.z], r: cut.r } as const;
  return { axis: "y", from, to, outline, material, cut: true };
}

/**
 * A frame member: the folded profile run its whole length, cut at 45 degrees
 * where it meets its neighbour, then its preps. Each member has to be a body
 * of its own: a cut takes from everything already in its body.
 */
function memberSolids({ size, profile, members, opening }: HollowMetalDetail, id: MemberId, material: string): readonly Solid[] {
  const { halfRabbet: J, rabbetHeight: H, depth } = size, { faceMm: face, stopMm: stop } = opening.profile;
  const past = 10, inner = -(stop + past), outer = face + past;
  const mitre = (side: 1 | -1, spare: "above" | "beside"): Solid => ({
    axis: "y", from: -1, to: depth + 1, material, cut: true,
    outline: [[side * (J + inner), H + inner], [side * (J + outer), H + outer], spare === "above" ? [side * (J + inner), H + outer] : [side * (J + outer), H + inner]],
  });
  const preps = members[id].preps.map(({ cut }) => cutSolid(cut, material));
  if (id === "HD") return [{ axis: "x", from: -J - face, to: J + face, outline: profile.outline.map(([q, y]): Pt => [y, H + q]), material }, mitre(-1, "beside"), mitre(1, "beside"), ...preps];
  const side = id === "HJ" ? -1 : 1;
  return [{ axis: "z", from: 0, to: H + face, outline: profile.outline.map(([q, y]): Pt => [side * (J + q), y]), material }, mitre(side, "above"), ...preps];
}

const fittingSolid = ({ axis, from, to, outline, holes, kind }: HollowMetalFitting): Solid =>
  ({ axis, from, to, outline, ...(holes.length > 0 ? { holes } : {}), material: FITTING_MATERIAL[kind] });

/** Where a prep's box starts, across the opening. */
function seatX(preps: readonly HollowMetalPrep[], id: string): readonly [number, number] {
  const cut = preps.find((p) => p.id === id)?.cut;
  if (cut?.kind !== "box") throw new Error(`The hollow metal detail has no ${id}`);
  return cut.x;
}

/** One half of every hinge: its leaf in its seat, notched round the other half's knuckles, and its own knuckles on the pin. */
function hingeHalf({ opening: { hinges }, members, leafPreps, mechanism: { pin } }: HollowMetalDetail, half: "frame" | "leaf"): readonly Solid[] {
  const each = hinges.heightMm / KNUCKLE.count, clear = pin.y + KNUCKLE.r + 0.3, material = "part.satin";
  const own = Array.from({ length: KNUCKLE.count }, (_, i) => i).filter((i) => (i % 2 === 0) === (half === "frame"));
  return hinges.centresMm.flatMap((centre, i) => {
    const low = centre - hinges.heightMm / 2;
    const [x0, x1] = half === "frame" ? seatX(members.HJ.preps, `HJ-hinge-${i + 1}`) : seatX(leafPreps, `LEAF-hinge-${i + 1}`);
    // Each leaf lies on the bottom of its seat.
    const [from, to] = half === "frame" ? [x0, x0 + hinges.leafMm] : [x1 - hinges.leafMm, x1];
    const knuckles = own.map((n) => [low + n * each + KNUCKLE.clear, low + (n + 1) * each - KNUCKLE.clear] as const);
    const notched: Pt[] = [
      [hinges.seatMm, low], [hinges.seatMm, low + hinges.heightMm], [clear, low + hinges.heightMm],
      ...[...knuckles].reverse().flatMap(([a, b]): Pt[] => [[clear, b], [pin.y, b], [pin.y, a], [clear, a]]),
      [clear, low],
    ];
    return [
      { axis: "x", from, to, outline: notched, material } satisfies Solid,
      ...knuckles.map(([a, b]): Solid => ({ axis: "z", from: a, to: b, outline: round(pin.x, pin.y, KNUCKLE.r), material })),
    ];
  });
}

/** The leaf, the hardware that rides on it, and the latch. */
function leafBodies(detail: HollowMetalDetail): readonly Body[] {
  const { opening: { leaf, lock, gapMm }, size, leafPreps, mechanism: { pin, turnSign, leafPlan }, h } = detail;
  const edge = size.halfRabbet - gapMm, hub = edge - lock.backsetMm, thick = leaf.thicknessMm, lever = lock.leverMm, key = lever + lock.boltUpMm;
  const { out, y: [y0, y1], z: [z0, z1], slope, slopeFromY } = hollowMetalLatch(detail.opening), loose = LATCH.clear, tip = edge + out;
  const face = leafPreps.find(({ id }) => id === "LEAF-lock-edge")?.cut;
  if (face?.kind !== "box") throw new Error("The hollow metal detail has no LEAF-lock-edge");
  const keySide = hollowMetalKeySide(detail.opening.hand);
  const paint = "part.leaf", satin = "part.satin", brass = "part.brass";
  /** The trim on one side of the leaf, `d` out from its face. */
  const side = (which: "pull" | "push") => (d0: number, d1: number, outline: Loop, material: string): Solid => {
    const [a, b] = which === "pull" ? [-d1, -d0] : [thick + d0, thick + d1];
    return { axis: "y", from: a, to: b, outline, material };
  };
  const trim = (which: "pull" | "push"): readonly Solid[] => {
    const at = side(which);
    return [
      at(0, LEVER.roseDeep, round(hub, lever, LEVER.rose), satin),
      at(0, LEVER.standOff, round(hub, lever, LEVER.hub), satin),
      at(LEVER.standOff, LEVER.standOff + LEVER.thick, capsule(hub - LEVER.length, hub, lever, LEVER.half), satin),
      at(0, CYLINDER.collarDeep, round(hub, key, CYLINDER.collar), satin),
    ];
  };
  return [
    {
      id: HOLLOW_METAL_BODY.leaf, name: "Leaf",
      solids: [
        { axis: "z", from: leaf.undercutMm, to: leaf.undercutMm + leaf.heightMm, outline: leafPlan, material: paint },
        ...leafPreps.map(({ cut }) => cutSolid(cut, paint)),
        // Room for the latch to slide in.
        { axis: "x", from: edge - LATCH.tail - out - 2, to: face.x[1], outline: box(y0 - loose, z0 - loose, y1 + loose, z1 + loose), material: paint, cut: true },
      ],
      moves: { kind: "revolute", along: "z", at: [pin.x, pin.y], value: { param: "open_deg", scale: turnSign } },
    },
    {
      id: "leaf_hardware", name: "Lever, cylinder and hinge halves", on: HOLLOW_METAL_BODY.leaf,
      solids: [
        // The faceplate is square, so on a bevelled edge it is flush at the low side.
        {
          axis: "x", from: face.x[0], to: edge - leaf.lockBevel * face.y[1], material: brass,
          outline: box(face.y[0] + 0.1, face.z[0] + 0.1, face.y[1] - 0.1, face.z[1] - 0.1), holes: [box(y0 - loose, z0 - loose, y1 + loose, z1 + loose)],
        },
        ...hingeHalf(detail, "leaf"),
        { axis: "y", from: 0, to: thick, outline: round(hub, lever, LEVER.spindle), material: satin },
        { axis: "y", from: 0, to: thick, outline: round(hub, key, CYLINDER.r), material: satin },
        ...trim("pull"), ...trim("push"),
        // The key's end of the cylinder on the outside, and a thumbturn on the other.
        side(keySide)(0, CYLINDER.collarDeep + 2, round(hub, key, CYLINDER.r), brass),
        side(keySide === "pull" ? "push" : "pull")(CYLINDER.collarDeep, CYLINDER.collarDeep + CYLINDER.turnDeep, box(hub - CYLINDER.turn[0], key - CYLINDER.turn[1], hub + CYLINDER.turn[0], key + CYLINDER.turn[1]), satin),
      ],
    },
    {
      id: "latch", name: "Latch", on: HOLLOW_METAL_BODY.leaf,
      solids: [{ axis: "z", from: z0, to: z1, outline: [[edge - LATCH.tail, y0], [tip, y0], [tip, slopeFromY], [tip - slope * (y1 - slopeFromY), y1], [edge - LATCH.tail, y1]], material: brass }],
      moves: { kind: "prismatic", along: "x", value: { formula: `${-h * out}*min(1,open_deg/${LATCH_IN_DEG})` } },
    },
  ];
}

const ALL_LEVELS: PartModel3["symbols"][number]["detailLevels"] = ["coarse", "medium", "fine"];

/** What a plan draws: both jambs cut through, the leaf shut, and the path of its lock edge to 90 degrees. A plan of the solid would draw the head over the jambs. */
function planSymbol({ h, size, profile, mechanism: { pin, leafPlan } }: HollowMetalDetail): Pick<PartModel3, "symbols" | "sketches" | "planDisplay"> {
  const over = (points: readonly Pt[]) => points.map(([x, y]): Pt => [h * x, y]);
  const jamb = (side: 1 | -1) => over(profile.outline.map(([q, y]): Pt => [side * (size.halfRabbet + q), y]));
  const turned = ([x, y]: Pt, deg: number): Pt => {
    const a = (-deg * Math.PI) / 180, dx = x - pin.x, dy = y - pin.y;
    return [pin.x + dx * Math.cos(a) - dy * Math.sin(a), pin.y + dx * Math.sin(a) + dy * Math.cos(a)];
  };
  const pull = leafPlan.filter(([, y]) => Math.abs(y) < 1e-6).map(([x]) => x);
  const hinge: Pt = [Math.min(...pull), 0], lock: Pt = [Math.max(...pull), 0];
  const arc = Array.from({ length: 46 }, (_, i) => turned(lock, 2 * i));
  return {
    planDisplay: "symbol",
    sketches: [sketchOf("plan_hinge_jamb", "base", [jamb(-1)]), sketchOf("plan_strike_jamb", "base", [jamb(1)]), sketchOf("plan_leaf", "base", [over(leafPlan)], [over(arc), over([turned(hinge, 90), turned(lock, 90)])])],
    symbols: [
      { id: "plan_hinge_jamb", name: "Hinge jamb, cut", view: "plan", detailLevels: ALL_LEVELS, sketch: "plan_hinge_jamb", pen: "thin", filled: true },
      { id: "plan_strike_jamb", name: "Strike jamb, cut", view: "plan", detailLevels: ALL_LEVELS, sketch: "plan_strike_jamb", pen: "thin", filled: true },
      { id: "plan_leaf", name: "Leaf and swing", view: "plan", detailLevels: ALL_LEVELS, sketch: "plan_leaf", pen: "medium" },
    ],
  };
}

const definition = (fields: Pick<PartTypeDefinition, "typeName" | "description" | "instanceParams" | "interactions" | "model"> & Partial<Pick<PartTypeDefinition, "typeParams" | "typeValues">>): PartTypeDefinition =>
  partDefinition(HOLLOW_METAL_FRAME_GROUP, {
    typeParams: [], typeValues: {}, ...fields,
    category: "generic", connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "hollow-metal-1" }, materials: MATERIALS,
  });

/** The frame and its door, set up: the leaf swings with `open_deg`. */
export function hollowMetalOpeningType(detail: HollowMetalDetail): PartTypeDefinition {
  const { h, size, opening } = detail;
  /** The hole and the wall it is made for, so a check asks for that hole and not one as big as the frame. */
  const wrap = { opening_wrap_width: size.holeWidth, opening_wrap_height: size.holeHeight, opening_wrap_throat: size.throat, opening_wrap_offset: size.wallY };
  const states: PartInteraction["states"] = [{ name: "Closed", action: "Close", values: { open_deg: 0 } }, { name: "Open", action: "Open", values: { open_deg: 90 } }];
  const door = { name: "Door", trigger: "use", seconds: 1.2, states } as const;
  return definition({
    typeName: opening.mark,
    description: `A hollow metal frame and leaf worked from one set of inputs, kept in ${HOLLOW_METAL_DATA_PARAM}. To change a size, work it again from new inputs: editing that text here doesn't redraw it. Sizes are typical, to check with the shop.`,
    typeParams: [{ name: HOLLOW_METAL_DATA_PARAM, label: "Opening inputs", kind: "text", maxLength: 65_536 }, ...OPENING_WRAP_PARAMS, OPENING_WRAP_OFFSET],
    typeValues: { [HOLLOW_METAL_DATA_PARAM]: JSON.stringify(opening), ...wrap },
    instanceParams: [{ name: "open_deg", label: "Leaf open", kind: "angle", min: 0, max: 90, default: 0 }],
    // The lever is what people face, and it is a body of its own.
    interactions: [{ id: "leaf", body: HOLLOW_METAL_BODY.leaf, ...door }, { id: "lever", body: "leaf_hardware", ...door }],
    model: mechanism(HOLLOW_METAL_OPENING_MODEL, h, [
      { id: HOLLOW_METAL_BODY.hingeJamb, name: "Hinge jamb", solids: memberSolids(detail, "HJ", "part.frame") },
      { id: "SJ", name: "Strike jamb", solids: memberSolids(detail, "SJ", "part.frame") },
      { id: "HD", name: "Head", solids: memberSolids(detail, "HD", "part.frame") },
      // Each a body of its own, so a section shows the line between a hinge, its shims and its plate.
      { id: "fittings", name: "Plates, anchors and strike", solids: detail.fittings.filter(({ kind }) => kind !== "shim").map(fittingSolid) },
      { id: "shims", name: "Shims", solids: detail.fittings.filter(({ kind }) => kind === "shim").map(fittingSolid) },
      { id: "hinges", name: "Hinge halves on the frame", solids: hingeHalf(detail, "frame") },
      ...leafBodies(detail),
    ], planSymbol(detail)),
  });
}

/** The same frame drawn apart, in the primer it leaves the shop in: each member out from the opening, and what is fixed to it further out. */
export function hollowMetalApartType(detail: HollowMetalDetail): PartTypeDefinition {
  const { h, size: { depth }, opening, fittings } = detail, middle = depth / 2, [signHalf, signDeep, signLow, signHigh] = POST.sign;
  const slide = (along: Axis, by: number): Body["moves"] => ({ kind: "prismatic", along, value: { param: HOLLOW_METAL_APART_PARAM, scale: by } });
  const member = (id: MemberId, name: string, along: Axis, way: 1 | -1, by: number): readonly Body[] => {
    const on = fittings.filter((f) => f.on === id), strike = on.filter((f) => f.kind === "strike"), behind = on.filter((f) => f.kind !== "strike");
    return [
      { id, name, solids: memberSolids(detail, id, "part.primer"), moves: slide(along, way * by) },
      ...(behind.length > 0 ? [{ id: `${id}_fittings`, name: `${name}, plates and anchors`, on: id, solids: behind.map(fittingSolid), moves: slide(along, way * APART.fittings) }] : []),
      // Fitted from the front, so it comes off into the opening.
      ...(strike.length > 0 ? [{ id: `${id}_strike`, name: "Strike", on: id, solids: strike.map(fittingSolid), moves: slide(along, -way * APART.strike) }] : []),
    ];
  };
  const left: 1 | -1 = h === 1 ? -1 : 1, right: 1 | -1 = h;
  return definition({
    typeName: `${opening.mark} APART`,
    description: "The members, reinforcement, anchors and strike of the same frame, drawn apart and put together again. Sizes are typical, to check with the shop.",
    instanceParams: [{ name: HOLLOW_METAL_APART_PARAM, label: "Drawn apart", kind: "number", min: 0, max: 1, default: 1 }],
    interactions: [{ id: "apart", name: "Frame", trigger: "use", seconds: 1.6, states: [{ name: "Apart", action: "Take it apart", values: { [HOLLOW_METAL_APART_PARAM]: 1 } }, { name: "Together", action: "Put it together", values: { [HOLLOW_METAL_APART_PARAM]: 0 } }] }],
    model: mechanism(HOLLOW_METAL_APART_MODEL, h, [
      {
        id: "ground", name: "Post with a button, not part of the frame",
        solids: [
          { axis: "z", from: 0, to: signLow, outline: box(-POST.half, middle - signDeep, POST.half, middle + signDeep), material: "part.anchor" },
          { axis: "z", from: signLow, to: signHigh, outline: box(-signHalf, middle - signDeep, signHalf, middle + signDeep), material: "part.satin" },
          { axis: "y", from: middle - signDeep - POST.buttonOut, to: middle + signDeep + POST.buttonOut, outline: round(0, POST.buttonUp, POST.button), material: "part.leaf" },
        ],
      },
      ...member("HJ", "Hinge jamb", "x", left, APART.jamb),
      ...member("SJ", "Strike jamb", "x", right, APART.jamb),
      ...member("HD", "Head", "z", 1, APART.head),
    ], { symbols: [], sketches: [], planDisplay: "model" }),
  });
}

/** The opening a type was worked from, worked again. Plain words when it isn't one. */
export function readHollowMetal(definition: PartTypeDefinition): HollowMetalResult {
  const stored = definition.typeValues[HOLLOW_METAL_DATA_PARAM];
  if (typeof stored !== "string") return { ok: false, problems: [`${definition.typeName} isn't a hollow metal opening: it has no ${HOLLOW_METAL_DATA_PARAM}.`] };
  let input: unknown;
  try {
    input = JSON.parse(stored);
  } catch {
    return { ok: false, problems: [`${definition.typeName}: its opening inputs (${HOLLOW_METAL_DATA_PARAM}) aren't readable JSON.`] };
  }
  return hollowMetalDetail(input);
}
