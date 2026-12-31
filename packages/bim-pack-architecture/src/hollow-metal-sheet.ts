// SPDX-License-Identifier: Apache-2.0
import type { Command, Vec2, WalkProfile } from "@permitzip/bim-kernel";

import { hollowMetalDetail, hollowMetalKeySide, type HollowMetalDetail, type HollowMetalFitting, type HollowMetalMember, type HollowMetalOpening, type HollowMetalPrep } from "./hollow-metal";
import { hollowMetalApartType, hollowMetalOpeningType } from "./hollow-metal-part";
import { HOLLOW_METAL_CUT_LIST, hollowMetalFlatScale, hollowMetalPieceTypes, scaleToFit } from "./hollow-metal-pieces";

/**
 * The shop drawing of one hollow metal opening: the frame and its steel laid flat, and the views, dimensions and
 * tables worked from the same detail. Making a sheet and changing the wall of one already made
 * (`hollow-metal-follow.ts`) both read the commands from here, so a drawing has one source.
 */

/** Where a drawing goes in the model, and what its ids start with. */
export interface HollowMetalSheetPlace {
  /** In the id of every view, viewport and note: `view-<key>-jamb`. */
  readonly key: string;
  /** Before the id of every part: `<stem>-opening`. */
  readonly stem: string;
  /** Mid-opening, on the wall's center line. The wall runs along x, with the pull side toward -y. */
  readonly wall: Vec2;
  readonly levelId: string;
  /** The level's name, for the plans. */
  readonly level: string;
  /** Hidden everywhere but on these views. */
  readonly groupId: string;
}

export interface HollowMetalSheetCommands {
  /** The opening, the frame drawn apart, then every piece flat. */
  readonly parts: readonly Extract<Command, { type: "place_part" }>[];
  /** The views and what is drawn on them. */
  readonly views: readonly Command[];
  /** What goes on the sheet, once the sheet is there. */
  readonly sheet: readonly Command[];
}

export const hollowMetalSheetId = (key: string) => `sheet-${key}-hollow-metal`;
export const hollowMetalViewIds = (key: string) => ({
  elevation: `view-${key}-elevation`, jamb: `view-${key}-jamb`, head: `view-${key}-head`, plan: `view-${key}-plan`,
  hinge: `view-${key}-hinge`, walk: `view-${key}-walk`, flat: `view-${key}-flat`, cut: `view-${key}-cut-list`,
});
type ViewIds = ReturnType<typeof hollowMetalViewIds>;
type At = (x: number, y: number) => Vec2;

/** From here to the wall's center line, everything but the frame is laid out: a thicker wall moves the frame's pull face and leaves the rest. It is the pull face in a 124 wall. */
const SCENE_TO_WALL = 77;
/** A deeper frame than this has blanks that run off the sheet and off the floor they lie on. */
export const HOLLOW_METAL_SHEET_DEEPEST = 350;
/** Where the frame drawn apart stands, along the wall. */
export const HOLLOW_METAL_APART_X = 3500;
/** Walking and looking is all this needs. */
const ON_FOOT: WalkProfile = { abilities: { sprint: false, fly: false, changeSpeed: false, jump: false, climb: false } };
/** Half the length the elevation is cut along, so mid-opening is at this x on it. */
const ELEVATION_HALF = 600;
/** The steel laid flat. The rows of dimensions, a blank's name and the loose pieces keep these gaps, in paper millimeters. `letter` is about how wide one is. It is kept `lift` millimeters off the floor, because thin sheet flickers in 3D against a slab it touches. */
const FLAT = { x: 1500, top: -1980, row: 6, name: 6, clear: 8, pieces: 24, letter: 1.8, lift: 12 } as const;
/** The head is cut here, through the closer's plate. */
const HEAD_CUT = -110;
/** The section through the top hinge's seat: how far back from the pull face, and what it shows about the seat's top corner. */
const HINGE_CUT = { y: 20, up: 38, down: 16, behind: 42, front: 13 } as const;
const MEMBERS = ["HJ", "SJ", "HD"] as const;
const HINGE_HALF = 600;
const words = (n: number, digits = 2) => String(Number(n.toFixed(digits)) + 0);

type Direction = "horizontal" | "vertical";
/** Shop sizes are millimeters whatever this model's units are. The dimension still measures its own points. */
const SHOP_MM = { units: "mm", roundTo: 0.01, fixedUnits: true } as const;
/** A dimension on a view. Paper offset from `a`: + is down for a horizontal one and left for a vertical one. */
type MmDim = (a: Vec2, b: Vec2, direction: Direction, offsetMm: number, prefix?: string) => Command;
function mmDims(viewId: string): MmDim {
  let n = 0;
  return (a, b, direction, offsetMm, prefix) => ({
    type: "add_drawing_item", itemId: `dim-${viewId.replace("view-", "")}-${++n}`, ownerId: viewId, shape: "dimension", points: [a, b],
    dim: { kind: "linear", direction, offsetMm, ...(prefix ? { prefix: `${prefix} ` } : {}), style: SHOP_MM },
  });
}
const viewText = (viewId: string, key: string, point: Vec2, text: string): Command => ({ type: "add_drawing_item", itemId: `text-${viewId.replace("view-", "")}-${key}`, ownerId: viewId, shape: "text", points: [point], text, textSize: 2.4 });

// ── Where the steel lies ─────────────────────────────────────────────────────

interface Laid { readonly mark: string; readonly x: number; readonly y: number }

/** Whether a blank's pull-side edge is at the top, and how many rows of dimensions it has over and under it. */
function flatRows(detail: HollowMetalDetail, id: HollowMetalMember["id"]) {
  const { preps } = detail.members[id], count = (kind: "rect" | "circle") => preps.filter(({ hole }) => hole?.kind === kind).length;
  const pullAtTop = (id === "SJ") === (detail.h === -1);
  // The two steps of the mitered end are measured on the hinge jamb and the head, on the pull side.
  const seats = count("rect"), pull = id === "SJ" ? seats : Math.max(seats, 2), far = 1 + (seats > 1 ? 1 : count("circle"));
  return pullAtTop ? { pullAtTop, over: pull, under: far } : { pullAtTop, over: far, under: pull };
}

/** The three blanks one under another, and the loose pieces in columns beside the head. */
function layFlat(detail: HollowMetalDetail): { readonly blanks: Readonly<Record<HollowMetalMember["id"], Vec2>>; readonly loose: readonly Laid[]; readonly names: readonly { readonly x: number; readonly y: number; readonly text: string }[] } {
  const width = detail.profile.blankWidth, { HD } = detail.members, scale = hollowMetalFlatScale(detail);
  const between = (upper: HollowMetalMember["id"], lower: HollowMetalMember["id"]) =>
    (FLAT.row * (flatRows(detail, upper).under + flatRows(detail, lower).over) + FLAT.name + FLAT.clear) * scale;
  const hinge = FLAT.top - width, strike = hinge - between("HJ", "SJ") - width, head = strike - between("SJ", "HD") - width;
  // Each kind under its own name, in the first column with room for all of it, or a new one that goes on into the next.
  const loose: Laid[] = [], names: { x: number; y: number; text: string }[] = [], columns: { x: number; y: number; wide: number }[] = [];
  const top = head + width, apart = scale * 2, name = scale * 4.5, gap = 35, abreastWide = 280;
  const another = () => {
    const last = columns.at(-1), made = { x: last ? last.x + last.wide + gap : FLAT.x + HD.length + FLAT.pieces * scale, y: top, wide: 0 };
    columns.push(made);
    return made;
  };
  for (const { mark, qty, widthMm, lengthMm } of detail.pieces.filter(({ member }) => member === null)) {
    // Short ones lie side by side.
    const step = lengthMm + gap, abreast = Math.max(1, Math.floor(abreastWide / step)), rows = Math.ceil(qty / abreast);
    const text = `${mark}, QTY ${qty}`, wide = Math.max(Math.min(qty, abreast) * step - gap, text.length * FLAT.letter * scale), high = name + rows * (widthMm + apart) - apart;
    let column = columns.find((one, i) => one.y - high >= head && (i === columns.length - 1 || wide <= one.wide)) ?? another();
    column.y -= name;
    names.push({ x: column.x, y: column.y + scale, text });
    for (let n = 0; n < qty; n += abreast) {
      if (column.y - widthMm < head) column = another();
      column.y -= widthMm;
      for (let i = 0; i < Math.min(abreast, qty - n); i++) loose.push({ mark, x: column.x + i * step, y: column.y });
      column.y -= apart;
      column.wide = Math.max(column.wide, wide);
    }
  }
  return { blanks: { HJ: { x: FLAT.x, y: hinge }, SJ: { x: FLAT.x, y: strike }, HD: { x: FLAT.x, y: head } }, loose, names };
}

// ── Dimensions ───────────────────────────────────────────────────────────────

function elevationDims({ size, members, opening, h }: HollowMetalDetail, view: ViewIds): Command[] {
  const dim = mmDims(view.elevation);
  const p = (x: number, z: number): Vec2 => ({ x: ELEVATION_HALF + x, y: z });
  const { halfRabbet: J, rabbetHeight: H, frameHeight } = size, outer = size.frameWidth / 2;
  const seats = members.HJ.preps.filter(({ hole }) => hole?.kind === "rect").map(({ centreFromFloor }) => centreFromFloor).sort((a, b) => b - a);
  const strike = members.SJ.preps.find(({ hole }) => hole?.kind === "rect");
  // Down the hinge side from the head's rabbet, then each to the next. The strike and the lever are across from them.
  const hingeSide = -h * outer, strikeSide = h * outer, out = h;
  return [
    ...[H, ...seats].slice(0, -1).map((z, i) => dim(p(hingeSide, z), p(hingeSide, seats[i] ?? 0), "vertical", out * 9)),
    dim(p(hingeSide, seats.at(-1) ?? 0), p(hingeSide, 0), "vertical", out * 9),
    dim(p(hingeSide, 0), p(hingeSide, H), "vertical", out * 22),
    dim(p(hingeSide, 0), p(hingeSide, frameHeight), "vertical", out * 35),
    ...(strike ? [
      dim(p(strikeSide, 0), p(strikeSide, strike.centreFromFloor), "vertical", -out * 9, "STRIKE"),
      dim(p(strikeSide, strike.centreFromFloor), p(strikeSide, H), "vertical", -out * 9),
    ] : []),
    dim(p(strikeSide, 0), p(strikeSide, opening.lock.leverMm), "vertical", -out * 35, "LEVER"),
    dim(p(-J, frameHeight), p(J, frameHeight), "horizontal", -7, "RABBET"),
    dim(p(-outer, frameHeight), p(outer, frameHeight), "horizontal", -15, "FRAME"),
  ];
}

/** The hinge jamb's section. */
function jambDims(detail: HollowMetalDetail, view: ViewIds, at: At, scale: number): Command[] {
  const dim = mmDims(view.jamb), { size: { depth, halfRabbet: J, wallY }, opening: { wall, steel, profile, gapMm, leaf }, profile: { blankWidth }, h } = detail;
  const p = (q: number, y: number): Vec2 => at(-h * (J + q), y);
  const F = profile.faceMm, R = profile.returnMm, S = profile.stopMm, back = depth - profile.rabbet2Mm;
  const wallSide = h, openSide = -h;
  /** A wall in tenths prints two more characters, so the next line out stands clear of them. */
  const more = Number.isInteger(wall.thicknessMm) ? 0 : 3;
  /** Words start here, whichever way it is handed: inside the hollow, or over the leaf when it is drawn too small to hold them. */
  const inside = (y: number) => (scale <= 1.5 ? p(h === 1 ? 31 : -S + 6, y) : p(-S - (h === 1 ? 4 : 28) * scale, y));
  return [
    dim(p(F, R), p(F, depth - R), "vertical", wallSide * 14, "THROAT"),
    dim(p(F, 0), p(F, R), "vertical", wallSide * 14),
    dim(p(F, depth - R), p(F, depth), "vertical", wallSide * 14),
    dim(p(F, wallY - wall.thicknessMm / 2), p(F, wallY + wall.thicknessMm / 2), "vertical", wallSide * (37 + more), "WALL"),
    dim(p(F, 0), p(F, depth), "vertical", wallSide * (58 + 2 * more), "DEPTH"),
    dim(p(0, 0), p(0, profile.rabbetMm), "vertical", openSide * 46, "RABBET"),
    dim(p(0, profile.rabbetMm), p(0, back), "vertical", openSide * 46, "SOFFIT"),
    dim(p(0, back), p(0, depth), "vertical", openSide * 46, "RABBET"),
    dim(p(F, depth), p(0, depth), "horizontal", -9, "FACE"),
    dim(p(0, depth), p(-S, depth), "horizontal", -9),
    ...[`STEEL ${words(steel.thicknessMm)}`, `INSIDE R ${words(steel.insideRadiusMm)}`, `BLANK ${words(blankWidth)}`].map((text, i) => viewText(view.jamb, `steel-${i + 1}`, inside(depth / 2 + (6 - 6 * i) * scale), text)),
    ...[`LEAF ${words(leaf.thicknessMm)}`, `GAP ${words(gapMm)}`].map((text, i) => viewText(view.jamb, `leaf-${i + 1}`, p(h === 1 ? -9 : -23 - 14 * scale, leaf.thicknessMm / 2 + (2 - 6 * i) * scale), text)),
  ];
}

/** Coordinates on the section are the same as the scene's: y through the wall, then height. */
function headDims({ size: { depth, rabbetHeight: H, frameHeight, holeHeight }, opening: { profile } }: HollowMetalDetail, view: ViewIds, from: number): Command[] {
  const dim = mmDims(view.head), p = (y: number, z: number): Vec2 => ({ x: y - from, y: z });
  return [
    dim(p(0, frameHeight), p(depth, frameHeight), "horizontal", -32, "DEPTH"),
    dim(p(0, H), p(0, frameHeight), "vertical", 9, "FACE"),
    dim(p(depth, H - profile.stopMm), p(depth, H), "vertical", -9, "STOP"),
    dim(p(depth, holeHeight), p(depth, frameHeight), "vertical", -9, "INTO FRAME"),
  ];
}

/** What stands behind the hinge's leaf, named from the hollow of the jamb. Each layer is too thin to hold a dimension. */
function hingeNames({ size: { halfRabbet: J }, fittings, opening: { steel, hinges }, h }: HollowMetalDetail, view: ViewIds, seatTop: number): Command[] {
  const layer = (kind: HollowMetalFitting["kind"]) => {
    const found = fittings.find((fitting) => fitting.kind === kind);
    if (!found) throw new Error(`The hollow metal detail has no ${kind}`);
    return { thick: found.to - found.from, middle: -(found.from + found.to) / 2 - J };
  };
  const shim = layer("shim"), plate = layer("hinge_plate"), p = (q: number, z: number): Vec2 => ({ x: HINGE_HALF - h * (J + q), y: seatTop + z });
  const seat = steel.thicknessMm + steel.insideRadiusMm, clear = 14;
  return ([
    [`RABBET ${words(steel.thicknessMm)}`, steel.thicknessMm / 2, 32], [`SHIM ${words(shim.thick)}`, shim.middle, 22], [`PLATE ${words(plate.thick)}`, plate.middle, 12],
    [`SEAT ${words(seat)} DEEP`, seat / 2, -2], [`HINGE ${words(hinges.leafMm)}`, hinges.leafMm / 2, -11],
  ] as const).flatMap(([text, q, z], i): Command[] => [
    viewText(view.hinge, `layer-${i + 1}`, p(h === 1 ? HINGE_CUT.behind - 1 : clear + 1, z - 1), text),
    { type: "add_drawing_item", itemId: `line-${view.hinge.replace("view-", "")}-${i + 1}`, ownerId: view.hinge, shape: "line", points: [p(clear, z), p(q, z)] },
  ]);
}

function planDims({ size, h }: HollowMetalDetail, view: ViewIds, at: At): Command[] {
  const dim = mmDims(view.plan), { depth } = size;
  return ([[size.rabbetWidth, "RABBET"], [size.holeWidth, "HOLE IN WALL"], [size.frameWidth, "FRAME"]] as const)
    .map(([width, name], i) => dim(at(-h * width / 2, depth), at(h * width / 2, depth), "horizontal", -(8 + 7.5 * i), name));
}

const holeBox = ({ hole }: HollowMetalPrep) => {
  if (hole === null) return null;
  const points = hole.kind === "rect" ? hole.drawn : [hole.drawn], xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return { round: hole.kind === "circle", x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

/** Every blank from the same two edges: its floor or hinge-side end, and the free edge of the pull-side return. */
function flatDims(detail: HollowMetalDetail, view: ViewIds, at: At, blanks: Readonly<Record<HollowMetalMember["id"], Vec2>>): Command[] {
  const dim = mmDims(view.flat), width = detail.profile.blankWidth;
  return MEMBERS.flatMap((id) => {
    const member = detail.members[id], corner = blanks[id];
    const p = (x: number, y: number): Vec2 => at(corner.x + x, corner.y + y);
    const boxes = member.preps.flatMap((prep) => holeBox(prep) ?? []);
    const seats = boxes.filter(({ round }) => !round), holes = boxes.filter(({ round }) => round).sort((a, b) => a.x0 - b.x0);
    const { pullAtTop } = flatRows(detail, id);
    const edge = pullAtTop ? width : 0, side = pullAtTop ? -1 : 1;
    const near = (y0: number, y1: number) => (pullAtTop ? [y1, y0] as const : [y0, y1] as const);
    const out: Command[] = [];
    // Along the piece: seats on the pull side, round holes and the whole length on the other.
    if (seats.length === 1 && seats[0]) out.push(dim(p(0, edge), p(seats[0].x0, edge), "horizontal", side * 6), dim(p(seats[0].x0, edge), p(seats[0].x1, edge), "horizontal", side * 6));
    else {
      out.push(...[...seats].sort((a, b) => a.x0 - b.x0).map((seat, i) => dim(p(0, edge), p((seat.x0 + seat.x1) / 2, edge), "horizontal", side * (6 + 6 * i))));
      // On the far side, where the lines to their centers don't cross the figures.
      out.push(...seats.map((seat) => dim(p(seat.x0, width - edge), p(seat.x1, width - edge), "horizontal", -side * 6)));
    }
    // Where the rabbet and the soffit stop at the mitered end. The strike jamb's is the same.
    const { faceMm, stopMm } = detail.opening.profile;
    if (id !== "SJ") out.push(...[faceMm, faceMm + stopMm].map((back, i) => dim(p(member.length - back, edge), p(member.length, edge), "horizontal", side * (6 + 6 * i))));
    const rows = seats.length > 1 ? 1 : holes.length;
    out.push(...holes.map((hole, i) => dim(p(0, width - edge), p(hole.x0, width - edge), "horizontal", -side * (6 + 6 * i))));
    out.push(dim(p(0, width - edge), p(member.length, width - edge), "horizontal", -side * (6 + 6 * rows)));
    // Across it, from the same free edge.
    const seat = seats[0], hole = holes[0];
    if (seat) {
      const [first, last] = near(seat.y0, seat.y1);
      out.push(dim(p(0, edge), p(0, first), "vertical", 6), dim(p(0, first), p(0, last), "vertical", 6));
    }
    if (hole) out.push(dim(p(0, edge), p(0, hole.y0), "vertical", 20));
    out.push(dim(p(0, 0), p(0, width), "vertical", 6 + 14 * ((seat ? 1 : 0) + (hole ? 1 : 0))));
    return out;
  });
}

// ── Tables ───────────────────────────────────────────────────────────────────

const row = (...cells: readonly (string | number)[]) => cells.map((cell) => (typeof cell === "number" ? words(cell) : cell)).join(" | ");
const spanWords = (a: number, b: number) => (Math.abs(b - a) < 0.005 ? words(a) : `${words(a)} to ${words(b)}`);

/** Each frame prep with the leaf's that it has to meet under it, so the same hinge's two measurements sit together. */
function prepRows(detail: HollowMetalDetail): string[] {
  const frame = MEMBERS.flatMap((id) => [...detail.members[id].preps].reverse());
  const pairs = frame.flatMap((prep) => [prep, ...detail.leafPreps.filter(({ id }) => id === prep.mate)]);
  const line = (prep: HollowMetalPrep) => row(prep.id, prep.on === "LEAF" ? "Leaf" : detail.members[prep.on].name, prep.centreFromFloor, prep.centreFromTop,
    prep.face === "skin" && prep.cut.kind === "drill" ? `${words(detail.opening.leaf.widthMm / 2 - prep.cut.x)} from lock edge` : spanWords(Math.max(0, prep.fromPullFace[0]), prep.fromPullFace[1]),
    prep.hole === null ? "-" : prep.hole.kind === "rect" ? spanWords(...prep.hole.u) : words(prep.hole.u), prep.height);
  return [...pairs, ...detail.leafPreps.filter((prep) => !pairs.includes(prep))].map(line);
}

const sameHoles = (a: HollowMetalDetail, b: HollowMetalDetail) => {
  const holes = (d: HollowMetalDetail) => JSON.stringify((["HJ", "SJ"] as const).map((id) => d.members[id].preps.map(({ hole }) => (hole === null ? null : hole.kind === "rect" ? [...hole.u, ...hole.s].map((n) => words(n)) : [words(hole.u), words(hole.s)]))));
  return holes(a) === holes(b);
};

/** Every loose piece of steel, and where it goes: one row for each kind on each member. */
function weldedRows({ fittings, pieces, members, size }: HollowMetalDetail): string[] {
  const spanOf = (list: readonly number[]) => [Math.min(...list), Math.max(...list)] as const;
  const middle = (list: readonly number[]) => { const [a, b] = spanOf(list); return (a + b) / 2; };
  return pieces.filter(({ member }) => member === null).flatMap((piece) => MEMBERS.flatMap((id) => {
    const here = fittings.filter((fitting) => fitting.piece === piece.mark && fitting.on === id), first = here[0];
    if (!first) return [];
    // Up a jamb from the floor. Along the head from its hinge-side end.
    const along = here.map(({ axis, from, to, outline }) => (id === "HD" ? middle(outline.map(([x]) => x)) + size.frameWidth / 2 : axis === "z" ? (from + to) / 2 : middle(outline.map(([, z]) => z))));
    const y = spanOf(first.outline.map(([a, b]) => (first.axis === "x" ? a : b)));
    return [row(piece.mark, piece.name, members[id].name, first.kind === "floor_clip" ? "On the floor" : `${along.sort((a, b) => a - b).map((n) => words(n)).join(", ")}${id === "HD" ? " from hinge-side end" : ""}`, spanWords(...y))];
  }));
}

function leafRows({ leaf, lock, hinges, hand }: HollowMetalOpening): string[] {
  return [
    row("Leaf", `${words(leaf.widthMm)} x ${words(leaf.heightMm)} x ${words(leaf.thicknessMm)}`),
    row("Undercut", leaf.undercutMm),
    row("Lock edge bevel", leaf.lockBevel > 0 ? `1 in ${words(1 / leaf.lockBevel, 1)}` : "Square"),
    row("Backset, pull face", lock.backsetMm),
    row("Hinge seat, deep", hinges.leafMm),
    row("Hand", hand),
    row("Key side", hollowMetalKeySide(hand) === "pull" ? "Pull" : "Push"),
  ];
}

/** The opening with one input changed at a time, worked again from the start. */
function changeRows(opening: HollowMetalOpening, base: HollowMetalDetail): string[] {
  const wall = opening.wall.thicknessMm === 190 ? 124 : 190, hand = base.h === 1 ? "RHR" : "LHR";
  const cases: readonly (readonly [string, Partial<HollowMetalOpening>])[] = [
    ["As drawn", {}],
    [`Wall ${wall}`, { wall: { ...opening.wall, thicknessMm: wall } }],
    [`Hand ${hand}`, { hand }],
    ["Depth typed 150, wall 130", { wall: { ...opening.wall, thicknessMm: 130 }, jamb: { by: "depth", depthMm: 150 } }],
  ];
  return cases.map(([name, change], i) => {
    const result = hollowMetalDetail({ ...opening, ...change });
    if (!result.ok) return row(name, "-", "-", "Refused", result.problems.join(" "));
    const { size, profile, h } = result.detail;
    const moved = i === 0 ? [`${opening.hand}, wall ${words(opening.wall.thicknessMm)}`].join("") : [
      ...(size.soffit === base.size.soffit ? [] : [`Soffit ${words(base.size.soffit)} to ${words(size.soffit)}`]),
      ...(h === base.h
        ? sameHoles(base, result.detail) ? ["every prep stays where it was on the flat"] : []
        : [`Hinges on the ${h === 1 ? "left" : "right"} from the pull side`, ...(sameHoles(base, result.detail) ? ["same distances from the pull-side edge, but every blank is mirrored"] : [])]),
    ].join("; ");
    return row(name, size.depth, size.throat, profile.blankWidth, `${moved.charAt(0).toUpperCase()}${moved.slice(1)}.`);
  });
}

function swingRows(opening: HollowMetalOpening, { mechanism: m }: HollowMetalDetail): string[] {
  const square = hollowMetalDetail({ ...opening, leaf: { ...opening.leaf, lockBevel: 0 } });
  return [
    row("Least gap as it opens", m.leastGap),
    ...(square.ok ? [row("The same with a square edge", square.detail.mechanism.leastGap)] : []),
    row("Clear width at 90°", m.clearAt90),
    row("Latch in the strike", m.latchEngaged),
    row("Latch must draw back", m.latchDraw),
  ];
}

const bendLines = ({ profile: { bends } }: HollowMetalDetail) => [
  row("Bend", ...bends.map(({ id, fold }) => (fold === "up" ? `${id} UP` : String(id)))),
  row("Center line, from edge", ...bends.map(({ centreU }) => centreU)),
];

// ── The drawing ──────────────────────────────────────────────────────────────

/** The drawing's text tables: a caption, then a line for each row. */
function table(sheetId: string, itemId: string, x: number, y: number, maxWidthMm: number, title: string, lines: readonly string[]): Command {
  // Leave room for wrapped cells between the prep and weld tables.
  return { type: "add_field_block", sheetId, itemId, at: { x, y }, textSize: 2.3, block: { title, graphics: { maxWidthMm }, template: lines.join("\n") } };
}

/** The opening, the frame drawn apart, its steel laid flat, and the drawings and lists worked from one detail. */
export function hollowMetalSheetCommands(detail: HollowMetalDetail, place: HollowMetalSheetPlace): HollowMetalSheetCommands {
  const { opening, size, profile, h } = detail, { key, stem, wall, levelId, level, groupId } = place;
  const J = size.halfRabbet, view = hollowMetalViewIds(key), sheetId = hollowMetalSheetId(key), piece = `${stem}-piece`, apartMark = `${opening.mark} APART`;
  /** From mid-opening on the frame's pull face. */
  const onFrame: At = (x, y) => ({ x: wall.x + x, y: wall.y - size.wallY + y });
  const onFloor: At = (x, y) => ({ x: wall.x + x, y: wall.y - SCENE_TO_WALL + y });
  const show = { discipline: "architecture", detailLevel: "fine", groupDisplay: { [groupId]: "show" } } as const;
  /** The sheet names each piece itself. */
  const plain = { ...show, hiddenCategories: ["part_marks"] satisfies ["part_marks"] };
  const { blanks, loose, names } = layFlat(detail);
  const types = hollowMetalPieceTypes(detail);
  const seen = new Set<string>();
  const flats = [...MEMBERS.map((id): Laid => ({ mark: detail.members[id].mark, ...blanks[id] })), ...loose].map((laid, i) => {
    const type = types.find(({ mark }) => mark === laid.mark);
    if (!type) throw new Error(`No piece type for ${laid.mark}`);
    const first = !seen.has(laid.mark);
    seen.add(laid.mark);
    return { type: "place_part" as const, partId: `${piece}-${i + 1}`, typeId: `${piece}-type-${laid.mark.toLowerCase()}`, ...(first ? { partType: type.definition } : {}), levelId, position: onFloor(laid.x, laid.y), offsetMm: FLAT.lift, mark: laid.mark };
  });
  const headFrom = -200;
  const { faceMm: face } = opening.profile, topHinge = Math.max(...opening.hinges.centresMm), seatTop = topHinge + opening.hinges.heightMm / 2;
  const scale = hollowMetalFlatScale(detail), paper = (mm: number) => mm * scale;
  const flatName = (id: HollowMetalMember["id"]): Command => {
    const { mark, name, length } = detail.members[id];
    return viewText(view.flat, id.toLowerCase(), onFloor(blanks[id].x, blanks[id].y - paper(FLAT.row * flatRows(detail, id).under + FLAT.name)), `${mark}  ${name.toUpperCase()}, VISIBLE SIDE UP. ${words(opening.steel.thicknessMm)} x ${words(profile.blankWidth)} x ${words(length)}`);
  };
  const jambX = -h * J;
  /** The biggest each section fits the top row of the sheet at. Those past full size have no feet-and-inches name, so each prints as a ratio. */
  const jambScale = scaleToFit([1, 1.5, 2.5], (one) => (size.depth + 15) / one <= 179), headScale = scaleToFit([2.5, 3.5], (one) => size.depth / one <= 96);
  /** Past the face into the wall, and over the leaf as far as the dimensions. */
  const inWall = 60, overLeaf = 40 * jambScale;
  const jambCrop = { min: onFrame(jambX - (h === 1 ? inWall : overLeaf), -7), max: onFrame(jambX + (h === 1 ? overLeaf : inWall), size.depth + 8) };
  const planCrop = { min: onFrame(-650, -940), max: onFrame(650, size.depth + 40) };
  const flatCrop = {
    min: onFloor(FLAT.x - paper(6), blanks.HD.y - paper(FLAT.row * flatRows(detail, "HD").under + FLAT.name + 3)),
    max: onFloor(Math.max(FLAT.x + size.frameHeight + paper(14), ...loose.map(({ mark, x }) => x + (detail.pieces.find((one) => one.mark === mark)?.lengthMm ?? 0) + paper(2))), FLAT.top + paper(2)),
  };
  /** A viewport's center, from where its top goes on the sheet. */
  const under = (top: number, { min, max }: { readonly min: Vec2; readonly max: Vec2 }, scale: number) => top + (max.y - min.y) / scale / 2;

  const parts: HollowMetalSheetCommands["parts"] = [
    { type: "place_part", partId: `${stem}-opening`, typeId: `${stem}-opening-type`, partType: hollowMetalOpeningType(detail), levelId, position: onFrame(0, 0), mark: opening.mark },
    { type: "place_part", partId: `${stem}-apart`, typeId: `${stem}-apart-type`, partType: hollowMetalApartType(detail), levelId, position: onFloor(HOLLOW_METAL_APART_X, 0), mark: apartMark },
    ...flats,
  ];
  const views: readonly Command[] = [
    {
      type: "create_view", viewId: view.elevation, name: `${opening.mark} ${opening.hand} elevation, pull side`, viewType: "elevation",
      crop: { min: { x: 60, y: -40 }, max: { x: 1140, y: size.frameHeight + 40 } },
      props: { ...plain, hiddenElementIds: [levelId], scale: 10, section: { start: onFrame(-ELEVATION_HALF, -1200), end: onFrame(ELEVATION_HALF, -1200), depthMm: 1200 + opening.steel.thicknessMm + opening.steel.insideRadiusMm + 0.1, direction: 1 } },
    },
    ...elevationDims(detail, view),
    {
      type: "create_view", viewId: view.jamb, name: "Hinge jamb in the wall", viewType: "floor_plan",
      crop: jambCrop, props: { ...plain, level, scale: jambScale },
    },
    ...jambDims(detail, view, onFrame, jambScale),
    {
      type: "create_view", viewId: view.head, name: "Head section", viewType: "section",
      crop: { min: { x: -headFrom - 15, y: size.rabbetHeight - 55 }, max: { x: -headFrom + size.depth + 15, y: size.frameHeight + 45 } },
      // Cut steel is hatched. The usual cross, over the whole height of the cut, puts one stray slanted line in this crop.
      props: { ...plain, scale: headScale, cutPattern: "hatch", section: { start: onFrame(HEAD_CUT * h, headFrom), end: onFrame(HEAD_CUT * h, 400), depthMm: 1, direction: 1 } },
    },
    ...headDims(detail, view, headFrom),
    {
      type: "create_view", viewId: view.hinge, name: "Hinge seat, cut", viewType: "section",
      crop: { min: { x: HINGE_HALF - h * J - (h === 1 ? HINGE_CUT.behind : HINGE_CUT.front), y: seatTop - HINGE_CUT.down }, max: { x: HINGE_HALF - h * J + (h === 1 ? HINGE_CUT.front : HINGE_CUT.behind), y: seatTop + HINGE_CUT.up } },
      props: { ...plain, scale: 1, cutPattern: "hatch", hiddenCategories: ["walls"], section: { start: onFrame(-HINGE_HALF, HINGE_CUT.y), end: onFrame(HINGE_HALF, HINGE_CUT.y), depthMm: 1, direction: 1, showInDisciplines: ["structure"] } },
    },
    ...hingeNames(detail, view, seatTop),
    {
      type: "create_view", viewId: view.plan, name: "Plan and swing", viewType: "floor_plan",
      crop: planCrop, props: { ...plain, level, scale: 10 },
    },
    ...planDims(detail, view, onFrame),
    {
      type: "create_view", viewId: view.flat, name: "Laid flat, visible side up", viewType: "floor_plan",
      crop: flatCrop,
      props: { ...plain, level, scale },
    },
    ...flatDims(detail, view, onFloor, blanks),
    ...MEMBERS.map(flatName),
    ...names.map(({ x, y, text }, i) => viewText(view.flat, `loose-${i + 1}`, onFloor(x, y), text)),
    {
      type: "create_3d_view", viewId: view.walk, name: "Take the frame apart", projection: "perspective", showCropBox: false,
      // A view's box cuts whatever leaves it, so the one to walk in goes past the floor.
      cropBox: { center: { ...onFloor(1550, -1600), z: 1400 }, halfSize: { x: 4300, y: 4000, z: 1900 }, rotationDeg: 0 },
      camera: { eye: { ...onFloor(1700, -4300), z: 1650 }, target: { ...onFloor(1700, 0), z: 900 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 3000 },
      walkProfile: ON_FOOT,
    },
    { type: "set_view_properties", viewId: view.walk, props: { ...show, visualStyle: "shaded_edges" } },
    { type: "create_view", viewId: view.cut, name: "Cut list", viewType: "schedule", props: { discipline: "architecture", scheduleV2: { ...HOLLOW_METAL_CUT_LIST, name: `CUT LIST, ONE ${opening.mark} FRAME`, filters: [...HOLLOW_METAL_CUT_LIST.filters, { path: "type_mark", op: "in", value: types.map(({ mark }) => mark) }] } } },
  ];
  const sheet: readonly Command[] = [
    { type: "place_viewport", viewportId: `vp-${key}-elevation`, sheetId, viewId: view.elevation, center: { x: h === 1 ? 114 : 131, y: 158 }, scale: 10 },
    { type: "place_viewport", viewportId: `vp-${key}-jamb`, sheetId, viewId: view.jamb, center: { x: h === 1 ? 360 - 30 / jambScale : 315 - 20 / jambScale, y: under(48, jambCrop, jambScale) }, scale: jambScale },
    { type: "place_viewport", viewportId: `vp-${key}-head`, sheetId, viewId: view.head, center: { x: 480, y: 70 }, scale: headScale },
    { type: "place_viewport", viewportId: `vp-${key}-hinge`, sheetId, viewId: view.hinge, center: { x: 569, y: 212 }, scale: 1 },
    { type: "place_viewport", viewportId: `vp-${key}-plan`, sheetId, viewId: view.plan, center: { x: 474, y: Math.min(203, 268 - (planCrop.max.y - planCrop.min.y) / 20) }, scale: 10 },
    { type: "place_viewport", viewportId: `vp-${key}-walk`, sheetId, viewId: view.walk, center: { x: 672, y: 88 }, scale: 38 },
    { type: "place_viewport", viewportId: `vp-${key}-flat`, sheetId, viewId: view.flat, center: { x: 258, y: under(313 + FLAT.row * Math.max(0, flatRows(detail, "HJ").over - 1), flatCrop, scale) }, scale },
    { type: "place_viewport", viewportId: `vp-${key}-cut-list`, sheetId, viewId: view.cut, center: { x: 700, y: 216 } },
    ...(["jamb", "plan", "flat"] as const).map((one): Command => ({ type: "set_viewport_north_arrow", viewportId: `vp-${key}-${one}`, show: false })),

    table(sheetId, `note-${key}-leaf`, 220, 240, 88, "THE LEAF (MILLIMETERS)", ["Size | As drawn", ...leafRows(opening)]),
    table(sheetId, `note-${key}-swing`, 318, 240, 84, "HOW IT SWINGS (MILLIMETERS)", ["Check | Size", ...swingRows(opening, detail)]),
    table(sheetId, `note-${key}-preps`, 486, 280, 298, "PREPS IN MILLIMETERS, FRAME AND LEAF TOGETHER. SEATS ARE NET", [
      "Prep | On | Center, from floor | From rabbet or leaf top | From pull face | On the flat, from edge | Height",
      ...prepRows(detail),
    ]),
    table(sheetId, `note-${key}-welded`, 486, 374, 298, "WELDED IN, AND WHERE (MILLIMETERS)", ["Mark | Piece | On | Centers, from floor | From pull face", ...weldedRows(detail)]),
    table(sheetId, `note-${key}-change`, 486, 442, 298, "CHANGE ONE INPUT, AND THE REST FOLLOWS (MILLIMETERS)", [
      "Input | Depth | Throat | Blank | What moved",
      ...changeRows(opening, detail),
    ]),
    table(sheetId, `note-${key}-bends`, 486, 492, 298, `BENDS, 90° EACH: INSIDE RADIUS ${words(opening.steel.insideRadiusMm)}, K ${words(opening.steel.kFactor)}, ALLOW ${words(profile.bendAllowance)} A BEND`, bendLines(detail)),
    {
      type: "create_text_note", itemId: `note-${key}-hollow-metal`, ownerId: sheetId, at: { x: 486, y: 518 }, width: 298, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: `Open the 3D view Take the frame apart and you are walking in it. Face the door and press E: it swings on its hinges. Face ${apartMark} and press E: the jambs, head, plates and clips come together. The post with the button isn't part of the frame. Its steel lies flat in front.` }] },
        { runs: [{ text: "ON THE BLANKS", bold: true }] },
        { runs: [{ text: `Thin lines are bends, numbered at the right-hand end. All fold down except the two marked UP. At a mitered end the rabbets stop ${words(face)} short and the soffit ${words(face + opening.profile.stopMm)}. A stud clip folds the same way at both its lines. Jambs measure from the floor end. Across, everything measures from the free edge of the pull-side return.` }] },
        { runs: [{ text: "CHECK WITH THE SHOP", bold: true }] },
        { runs: [{ text: detail.notes.join(" ") }] },
        { runs: [{ text: "HOW SURE", bold: true }] },
        { runs: [{ text: `Exact, for this steel, radius and k-factor: the three members' blank width, bend lines and prep places. Their mitered ends are exact on the flats and within about a millimeter across each bend. Rounded to 0.01 for checking, not as a tolerance. Typical, check with the shop: every size, plate, shim, clip, radius and the ${words(opening.steel.kFactor)} k-factor. Made up, no maker's. Not for fabrication until a shop checks it. No rating, listing or code approval is claimed. Left out: screw holes, weld sizes, the leaf's own blanks, forces.` }] },
      ],
    },
  ];
  return { parts, views, sheet };
}
