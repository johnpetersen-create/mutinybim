// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, lengthText, levelOf, lineMeetingsOf, wallBaseAtMm, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm } from "../bodies";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { inputDigest } from "../json-parts";
import { isWallFooting, overFooting, supportsStrip } from "../stem-walls";
import { otherWallMaterial } from "../wall-material";
import { openingsOf } from "../wood-framing/wall-framing-from-model";
import { isComplete, type FramingFinding, type FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { readArching, type ArchingRead } from "./masonry-arching";
import { masonrySection, rebarOf } from "./masonry-units";
import { footingRead, type MasonryFootingRead } from "./masonry-foundation";
import { designMasonryWall, type FootingUnder, type JunctionRead, type MasonryDesignRead, type MasonryDesignRow, type MasonryOpenItem, type WallAbove, type WallBelow } from "./masonry-wall-design";
import { courseLines, courseWithTop, sameCourses } from "./masonry-coursing";
import { meanTop, shapeOf, topAt, type MasonryShape } from "./masonry-profile";
import { adviseJoints, type JointAdvice } from "./masonry-joint-advice";
import { layVeneer, type VeneerRead } from "./masonry-veneer";
import { horizontalSteelOf } from "./masonry-stack-bond";
import type { TeeTie } from "./masonry-junctions";
import { barLaps, endReach, layMasonryWall, type MasonryEnd, type MasonryPiece, type MasonryWallInputs, type MasonryWallResult } from "./masonry-wall-layout";
import { isMasonryWall, masonryWallIndex, readMasonryWallSettings, type MasonryStoredLayout, type MasonryWallSettings } from "./masonry-wall-settings";

/** A masonry wall set read against its model: blocks, bars, support, checks and what is open. Every view goes through here. */

type Elements = Readonly<Record<string, BimElement>>;
type Wall = BimElement & { kind: "wall" };

export const TMS402_RULE = "struct.masonry";
export const TMS402_IMPLEMENTED = [{ family: "tms402", edition: "2013", rule: TMS402_RULE }, { family: "tms402", edition: "2016", rule: TMS402_RULE }, { family: "tms402", edition: "2022", rule: TMS402_RULE }] as const;

/** Where the wall stands. Geometry only: whether what is under it is strong enough is that element's own check. */
export interface MasonrySupport { readonly id: string | null; readonly state: "supported" | "not_supported" | "unknown"; readonly why: string }
export interface MasonryQuantities {
  readonly units: readonly { readonly kind: string; readonly sizeIn: string; readonly pieces: number; readonly toOrder: number }[];
  readonly bars: readonly { readonly size: number; readonly pieces: number; readonly lengthFt: number; readonly laps: number; readonly lapFt: number; readonly weightLb: number; readonly toOrderFt: number }[];
  readonly mortarFt3: number; readonly mortarToOrderFt3: number;
  readonly groutFt3: number; readonly groutToOrderFt3: number;
  readonly anchors: number;
  /** Movement joints, their length up the wall, and the sleeves on bars that run through them. */
  readonly joints: { readonly count: number; readonly lengthFt: number; readonly sleeves: number };
  /** Bed joint wire, net and with its laps. Null where none is stated. */
  readonly jointReinforcement: { readonly beds: number; readonly pieces: number; readonly lengthFt: number; readonly laps: number; readonly lapFt: number; readonly toOrderFt: number } | null;
  /** Service weight of the laid wall, when the unit's and the grout's densities are stated. */
  readonly weightLb: number | null;
  readonly facePsf: number | null;
}
export interface MasonryWallRead extends MasonryWallResult {
  readonly id: string;
  readonly wallId: string | null;
  readonly settings: MasonryWallSettings;
  readonly code: CodeRecordRead;
  readonly design: readonly MasonryDesignRow[];
  readonly support: MasonrySupport;
  readonly quantities: MasonryQuantities;
  /** What this can't work out, each open or stated. */
  readonly items: readonly MasonryOpenItem[];
  readonly engineering: MasonryDesignRead["engineering"];
  /** The veneer on its side, apart from everything structural. Null where none is stated or laid. */
  readonly veneer: VeneerRead | null;
  /** Where a published guide would have movement joints. Advice: it lays nothing. Null where nothing is laid. */
  readonly jointAdvice: JointAdvice | null;
  /** Whether the masonry over each lintel could arch. Advice: no lintel's load is reduced by it. */
  readonly arching: readonly ArchingRead[];
  /** Everything an acceptance has to answer for. */
  readonly unresolved: readonly string[];
  readonly choice: "none" | "current" | "stale";
  readonly despite: string | null;
  readonly digest: string;
  readonly dependsOn: readonly string[];
  readonly openings: readonly FramingOpeningInput[];
  /** The wall's base over its level. */
  readonly baseMm: number;
  readonly lengthMm: number;
  readonly toPlan: (u: number, v: number) => Vec2;
}

const memo = new WeakMap<BimElement, { elements: Elements; units: UnitSystem | undefined; read: MasonryWallRead }>();
export function masonryWallOf(elements: Elements, el: BimElement, units?: UnitSystem): MasonryWallRead | null {
  if (!isMasonryWall(el)) return null;
  const hit = memo.get(el);
  if (hit && hit.elements === elements && hit.units === units) return hit.read;
  const read = compute(elements, el, units);
  memo.set(el, { elements, units, read });
  return read;
}

const dirOf = (w: Wall) => { const x = w.end.x - w.start.x, y = w.end.y - w.start.y, l = Math.hypot(x, y); return l > 0 ? { x: x / l, y: y / l, l } : null; };
const wallAt = (elements: Elements, id: string | null | undefined): Wall | null => { const w = id ? elements[id] : undefined; return w?.kind === "wall" ? (w as Wall) : null; };

interface Heights { readonly baseMm: number; readonly topMm: number; readonly flat: boolean }
/** A wall's base and top over its own level. */
function heightsOf(wall: Wall): Heights {
  const p = wallBodyProfile(wall);
  const first = p?.[0];
  if (!p || !first) return { baseMm: 0, topMm: wall.height, flat: true };
  return { baseMm: first.baseMm, topMm: first.topMm, flat: p.every((q) => Math.abs(q.baseMm - first.baseMm) <= 0.5 && Math.abs(q.topMm - first.topMm) <= 0.5) };
}
const levelMm = (elements: Elements, el: BimElement): number => levelOf(elements, el)?.elevationMm ?? 0;

const SQUARE = Math.sin(Math.PI / 180);

/** The layout without its lintels' marks: naming a lintel changes nothing that was accepted. */
const unmarked = (l: NonNullable<MasonryWallSettings["layout"]>) => (Object.values(l.openings).some((o) => o.lintelMark !== undefined)
  ? { ...l, openings: Object.fromEntries(Object.entries(l.openings).flatMap(([id, { lintelMark, ...o }]) => (lintelMark !== undefined && !Object.keys(o).length ? [] : [[id, o]]))) } : l);

type Tee = MasonryWallInputs["tees"][number];
const layoutOf = (elements: Elements, wallId: string) => { const set = masonryWallIndex(elements).get(wallId)?.[0]; return set ? readMasonryWallSettings(set).settings.layout : null; };

/** The wall's shape where it isn't one level box, with its lowest base and highest top over its level. Steps are stated from its first face. */
function shapedOf(wall: Wall, layout: MasonryWallSettings["layout"], firstIn: number): { shape: MasonryShape; lowMm: number; highMm: number } | { refused: string } | null {
  if (heightsOf(wall).flat && !layout?.steps) return null;
  const l = dirOf(wall)?.l ?? 0;
  const body = wallBodyProfile(wall) ?? [{ atMm: 0, baseMm: 0, topMm: wall.height }, { atMm: l, baseMm: 0, topMm: wall.height }];
  return shapeOf({ body, steps: (layout?.steps ?? []).map((s) => ({ atIn: s.atIn + firstIn, riseIn: s.riseIn })) });
}
/** Openings as the layout reads them: a sill is measured from the base under the opening, and the layout works from the lowest base. */
const openingsIn = (elements: Elements, wall: Wall, lowMm: number): FramingOpeningInput[] => { const h = heightsOf(wall); return openingsOf(elements, wall).map((o) => (h.flat ? o : { ...o, sillMm: o.sillMm + wallBaseAtMm(wall, o.centerMm) - lowMm })); };
/** Within this of a corner both walls have to stand level, so their courses can turn about. */
const CORNER_LEVEL_IN = 40;
/** A wall at one of its ends, over its own level: its lowest base, its base there, and its top there. Null where it isn't level there. */
function atEnd(wall: Wall, layout: MasonryWallSettings["layout"], which: "start" | "end"): { lowMm: number; baseMm: number; topMm: number } | null {
  const h = heightsOf(wall);
  const s = shapedOf(wall, layout, -wall.thickness / 50.8);
  if (!s) return { lowMm: h.baseMm, baseMm: h.baseMm, topMm: h.topMm };
  if ("refused" in s) return null;
  const l = (dirOf(wall)?.l ?? 0) / 25.4, u = which === "start" ? 0 : l, v = which === "start" ? Math.min(CORNER_LEVEL_IN, l) : Math.max(0, l - CORNER_LEVEL_IN);
  const [a, b] = [Math.min(u, v), Math.max(u, v)];
  const on = s.shape.base.filter((x) => x.from < b && x.to > a), zs = [u, v, ...s.shape.top.filter(([x]) => x >= a && x <= b).flatMap(([x, z]) => [z, topAt(s.shape.top, x)])].map((z, i) => (i < 2 ? topAt(s.shape.top, z) : z));
  const base = on[0]?.zIn ?? 0, top = zs[0] ?? 0;
  if (on.some((x) => Math.abs(x.zIn - base) > 0.02) || zs.some((z) => Math.abs(z - top) > 0.02)) return null;
  return { lowMm: s.lowMm, baseMm: s.lowMm + base * 25.4, topMm: s.lowMm + top * 25.4 };
}

/** The largest bar standing in a wall's cells, inches. */
const standing = (l: MasonryWallSettings["layout"] | undefined) => Math.max(0, ...[l?.vertical?.size, l?.dowels?.size].map((n) => (n === undefined ? 0 : rebarOf(n)?.diameterIn ?? 0)));

/**
 * Masonry walls that meet at a point with two of them in line. The two in line
 * are kept apart by the joint stated between them, and a third that ends there
 * by its own, since it would otherwise bridge that joint. Null where nobody
 * states those joints or the walls stand some other way.
 */
function inLineAt(elements: Elements, wall: Wall, which: "start" | "end", others: readonly string[], findings: FramingFinding[]): MasonryEnd | null {
  const node = which === "start" ? wall.start : wall.end;
  /** The way a wall runs from the point they share. */
  const from = (w: Wall) => { const d = dirOf(w); if (!d) return null; const k = Math.hypot(w.start.x - node.x, w.start.y - node.y) <= Math.hypot(w.end.x - node.x, w.end.y - node.y) ? 1 : -1; return { w, x: d.x * k, y: d.y * k }; };
  const mine = from(wall), all = others.flatMap((id) => { const w = wallAt(elements, id), f = w ? from(w) : null; return f ? [f] : []; });
  if (!mine || all.length !== others.length || all.length < 1 || all.length > 2) return null;
  type From = NonNullable<ReturnType<typeof from>>;
  const line = (a: From, b: From) => a.x * b.x + a.y * b.y < 0 && Math.abs(a.x * b.y - a.y * b.x) <= SQUARE, square = (a: From, b: From) => Math.abs(a.x * b.x + a.y * b.y) <= SQUARE;
  const jointOf = (a: string, b: string) => { const j = layoutOf(elements, a)?.junctions[b]; return j?.how === "isolated" ? j.jointIn : undefined; };
  const pairJoint = (a: Wall, b: Wall) => jointOf(a.id, b.id) ?? jointOf(b.id, a.id);
  const mate = all.find((o) => line(mine, o)), third = all.find((o) => o !== mate);
  if (mate) {
    const gapIn = pairJoint(wall, mate.w);
    if (gapIn === undefined || (third && !square(mine, third))) return null;
    if (third) findings.push({ code: "junction", severity: "info", subject: `tee:${third.w.id}`, message: `Wall ${third.w.id} ends on the joint between this wall and ${mate.w.id}.` });
    // One of the two gives the joint its whole width.
    return wall.id < mate.w.id ? { kind: "stop", otherId: mate.w.id, trimIn: 0, joint: false, gapIn } : { kind: "stop", otherId: mate.w.id, trimIn: 0, joint: false, inLine: true };
  }
  const [a, b] = all;
  if (!a || !b || !line(a, b) || !square(mine, a) || pairJoint(a.w, b.w) === undefined) return null;
  const gapIn = jointOf(wall.id, a.w.id) ?? jointOf(wall.id, b.w.id);
  return gapIn === undefined ? null : { kind: "stop", otherId: a.w.id, trimIn: Math.max(a.w.thickness, b.w.thickness) / 2 / 25.4, joint: false, gapIn };
}

/** What each end meets. Two masonry walls at a square corner interlock; anything else stops at a face. */
function endsOf(elements: Elements, wall: Wall, findings: FramingFinding[], say: (mm: number) => string, alone = false): { start: MasonryEnd; end: MasonryEnd; tees: Tee[]; met: string[] } {
  const meetings = lineMeetingsOf(elements, wall.id);
  const index = masonryWallIndex(elements);
  const me = dirOf(wall);
  const met = [...(meetings?.atEnds ?? []), ...(meetings?.onFace ?? [])].map((m) => m.otherId);
  const out: Record<"start" | "end", MasonryEnd> = { start: { kind: "free" }, end: { kind: "free" } };
  if (!me) return { ...out, tees: [], met };
  const square = (o: Wall) => { const d = dirOf(o); return d !== null && Math.abs(me.x * d.x + me.y * d.y) <= SQUARE; };
  for (const which of ["start", "end"] as const) {
    const at = (meetings?.atEnds ?? []).filter((m) => m.end === which);
    // Where one other wall is masonry, the two make their corner and the framed ones stop at it.
    const stone = at.filter((x) => index.has(x.otherId));
    const m = at.length > 1 && stone.length === 1 ? stone[0] : at[0];
    if (!m) continue;
    const other = wallAt(elements, m.otherId);
    if (at.length > 1 && stone.length === 1) for (const x of at) if (x !== m) findings.push({ code: "junction-other", severity: "warning", subject: `tee:${x.otherId}`, message: `Wall ${x.otherId}, which isn't masonry, also ends where this wall meets ${m.otherId}. The masonry is laid without it. How it is fixed there is not worked out.` });
    const lined = stone.length === at.length ? inLineAt(elements, wall, which, stone.map((x) => x.otherId), findings) : null;
    if (lined) out[which] = lined;
    else if (at.length > 1 && stone.length !== 1) out[which] = { kind: "unsupported", reason: `${at.length} walls meet there (${at.map((x) => x.otherId).join(", ")}). Where two of them are in line, draw the two in line as one wall, so the third ends on its face, or state them kept apart by a joint, with jointIn, in junctions, and the third kept apart from them` };
    else if (!other || !square(other)) out[which] = { kind: "unsupported", reason: `it meets ${m.otherId} at something other than a square corner` };
    else {
      const masonry = index.has(other.id);
      const half = other.thickness / 2 / 25.4;
      if (m.otherEnd === null) {
        const o = dirOf(other), p = which === "start" ? wall.start : wall.end, into = which === "start" ? 1 : -1;
        // How far short of the other wall's centre line this one is drawn. Its units still reach that wall's face.
        const short = o ? (Math.abs((p.x - other.start.x) * o.y - (p.y - other.start.y) * o.x) * (((p.x - other.start.x) * o.y - (p.y - other.start.y) * o.x) * (me.x * o.y - me.y * o.x) * into > 0 ? 1 : -1)) / 25.4 : 0;
        const said = layoutOf(elements, wall.id)?.junctions[other.id];
        const tie = said?.bars && masonry && !alone ? tieInto(elements, wall, other, p, said.bars.legIn) : undefined;
        if (said?.bars && !masonry) findings.push({ code: "tie", severity: "error", subject: which, message: `Bent bars are stated into ${other.id}, which is not in masonry. None are laid.` });
        out[which] = { kind: "stop", otherId: other.id, trimIn: Math.abs(short) > 0.02 ? half - short : half, joint: masonry, ...(said?.jointIn === undefined ? {} : { gapIn: said.jointIn }), ...(tie ? { tie } : {}) };
      }
      else if (other.thickness <= 0) out[which] = { kind: "unsupported", reason: `${other.id} has no thickness` };
      else if (!masonry) out[which] = { kind: "over", otherId: other.id, extendIn: half };
      else {
        const open = layoutOf(elements, wall.id)?.junctions[other.id] ?? layoutOf(elements, other.id)?.junctions[wall.id];
        if (open?.jointIn !== undefined) {
          out[which] = { kind: "corner", otherId: other.id, otherThicknessIn: (layoutOf(elements, other.id)?.unit.nominalThicknessIn ?? other.thickness / 25.4 + 0.375) - 0.375, leads: wall.id < other.id, apartIn: open.jointIn };
          continue;
        }
        const [mineAt, theirsAt] = [atEnd(wall, layoutOf(elements, wall.id), which), atEnd(other, layoutOf(elements, other.id), m.otherEnd)];
        if (!mineAt || !theirsAt) { out[which] = { kind: "unsupported", reason: `${mineAt ? other.id : "this wall"} steps or slopes within ${CORNER_LEVEL_IN} in of the corner, so the courses can't turn about there` }; continue; }
        const step = levelMm(elements, other) + theirsAt.baseMm - levelMm(elements, wall) - mineAt.baseMm;
        if (Math.abs(step) > 0.5) { out[which] = { kind: "unsupported", reason: `masonry wall ${other.id} starts ${say(Math.abs(step))} ${step > 0 ? "higher" : "lower"}, so their courses can't be interlocked` }; continue; }
        if (Math.abs(levelMm(elements, other) + theirsAt.lowMm - levelMm(elements, wall) - mineAt.lowMm) > 0.5) { out[which] = { kind: "unsupported", reason: `${other.id}'s lowest base is at another height, and the bond of the two is counted from there` }; continue; }
        const set = index.get(other.id)?.[0];
        const theirs = set ? readMasonryWallSettings(set).settings.layout : null;
        const mine = index.get(wall.id)?.[0];
        const ours = mine ? readMasonryWallSettings(mine).settings.layout : null;
        // The engineer can state how a corner that doesn't interlock cleanly is made.
        const stated = ours?.junctions[other.id] ?? theirs?.junctions[wall.id];
        if (stated?.how === "isolated") findings.push({ code: "junction-open", severity: "warning", subject: which, message: `The corner with ${other.id} is stated as kept apart, and its units still interlock. Give the joint's width, in jointIn, to lay it open.` });
        else if (stated?.bars) findings.push({ code: "tie", severity: "warning", subject: which, message: `Bent bars are stated for the corner with ${other.id} in junctions. At a corner cornerBars lays them: none come from junctions.` });
        if (stated) findings.push({ code: "junction", severity: "info", subject: which, message: `The corner with ${other.id}, as stated: ${stated.detail}. The parts are not laid out or counted.` });
        else if (theirs && ours && theirs.unit.nominalThicknessIn !== ours.unit.nominalThicknessIn) findings.push({ code: "corner-units", severity: "warning", subject: which, message: `The corner with ${other.id} joins ${ours.unit.nominalThicknessIn} in and ${theirs.unit.nominalThicknessIn} in units: the pieces there are cut. State how that corner is made, in junctions.` });
        const linesOf = (h: { lowMm: number; topMm: number }, layout: MasonryWallSettings["layout"]) => courseLines((h.topMm - h.lowMm) / 25.4, layout?.halfHigh).lines;
        const [mineLines, theirLines] = [linesOf(mineAt, ours), linesOf(theirsAt, theirs)];
        const uneven = [[wall, ours, mineAt, mineLines], [other, theirs, theirsAt, theirLines]].some((x) => { const [w, layout, h, z] = x as [Wall, MasonryWallSettings["layout"], NonNullable<typeof mineAt>, readonly number[]]; return shapedOf(w, layout, 0) !== null && Math.abs((h.topMm - h.lowMm) / 25.4 - (z[z.length - 1] ?? 0)) > 0.05; });
        if (uneven) { out[which] = { kind: "unsupported", reason: `the top of one of the two is off a course line at the corner with ${other.id}` }; continue; }
        if (!sameCourses(mineLines, theirLines)) { out[which] = { kind: "unsupported", reason: `the half-high courses of ${other.id} are at other heights, so their courses can't be interlocked` }; continue; }
        const [mineHigh, theirsHigh] = [mineLines.length - 1, theirLines.length - 1];
        if (ours && theirs && ours.bond !== theirs.bond) { out[which] = { kind: "unsupported", reason: `one of the two is in stack bond and ${other.id}'s corner can't be both. Lay both in one bond, or keep them apart with a joint` }; continue; }
        const butt = ours?.bond === "stack" && theirs?.bond === "stack";
        // Which face of this wall the other one runs away from.
        const away = m.otherEnd === "start" ? { x: other.end.x - other.start.x, y: other.end.y - other.start.y } : { x: other.start.x - other.end.x, y: other.start.y - other.end.y };
        const side = -me.y * away.x + me.x * away.y > 0 ? 1 as const : -1 as const;
        const otherBeams = (theirs?.bondBeams ?? []).map((b) => (b.at === "top" ? theirsHigh - 1 : courseWithTop(theirLines, b.at))).filter((k) => k >= 0);
        const leads = mineHigh === theirsHigh ? wall.id < other.id : mineHigh > theirsHigh;
        const bent = ((leads ? ours : theirs)?.cornerBars) !== undefined;
        const myBeams = (ours?.bondBeams ?? []).map((b) => (b.at === "top" ? mineHigh - 1 : courseWithTop(mineLines, b.at))).filter((k) => k >= 0);
        const shared = Math.min(mineHigh, theirsHigh);
        // Over the lower wall's top a beam has nothing to meet.
        const alone = [...myBeams.filter((k) => !otherBeams.includes(k)), ...otherBeams.filter((k) => !myBeams.includes(k))].filter((k) => k < shared).sort((a, b) => a - b);
        if (mineHigh !== theirsHigh) findings.push({ code: "corner-heights", severity: "info", subject: which, message: `The corner with ${other.id} is shared for ${shared} courses: the higher wall carries on alone.` });
        if (theirs && ours && alone.length && !stated) findings.push({ code: "corner-beams", severity: "warning", subject: which, message: `A bond beam in course ${alone.map((k) => k + 1).join(", ")} meets none in the other wall at the corner with ${other.id}. Match them, or state how they are tied, in junctions.` });
        if (!bent && myBeams.some((k) => otherBeams.includes(k))) findings.push({ code: "corner-bars", severity: "warning", subject: which, message: `No bent bars carry the bond beams round the corner with ${other.id}: state cornerBars on ${leads ? "this wall, which owns it" : `${other.id}, which owns it`}. The bars are not counted at that end.` });
        const leg = leads ? ours?.cornerBars?.legIn : undefined;
        if (leg !== undefined && ours?.lapIn !== undefined && leg < ours.lapIn) findings.push({ code: "corner-leg", severity: "warning", subject: which, message: `The bent bars at the corner with ${other.id} run ${leg} in each way, less than the ${ours.lapIn} in lap stated.` });
        out[which] = { kind: "corner", otherId: other.id, otherThicknessIn: (theirs?.unit.nominalThicknessIn ?? other.thickness / 25.4 + 0.375) - 0.375, leads, otherCourses: theirsHigh, side, otherBeams, bent, ...(standing(theirs) > standing(ours) ? { otherBarIn: standing(theirs) } : {}), ...(butt ? { butt } : {}) };
      }
    }
  }
  const tees = (meetings?.onFace ?? []).flatMap((f) => {
    const other = wallAt(elements, f.otherId);
    if (!other) return [];
    const p = f.otherEnd === "start" ? other.start : other.end;
    const masonry = index.has(other.id);
    const said = masonry ? layoutOf(elements, other.id)?.junctions[wall.id] : undefined, mine = layoutOf(elements, wall.id)?.junctions[other.id];
    if (masonry && (mine?.bars || mine?.jointIn !== undefined)) findings.push({ code: "tie", severity: "error", subject: `tee:${other.id}`, message: `How ${other.id} is ${mine.bars ? "tied to" : "kept apart from"} this wall is stated here. Wall ${other.id} ends at it and lays that: state it there.` });
    return [{ otherId: other.id, atMm: (p.x - wall.start.x) * me.x + (p.y - wall.start.y) * me.y, masonry, thicknessMm: other.thickness, ...(said?.bars ? { tied: true } : said?.jointIn === undefined ? {} : { isolated: said.detail }) }];
  }).sort((a, b) => a.atMm - b.atMm);
  return { ...out, tees, met };
}

/** A masonry wall laid by itself: where its beams and joints are, for a wall that ties into it. */
const plain = new WeakMap<object, Map<string, MasonryWallResult | null>>();
function laidAlone(elements: Elements, wall: Wall): MasonryWallResult | null {
  const known = plain.get(elements) ?? new Map<string, MasonryWallResult | null>();
  plain.set(elements, known);
  const hit = known.get(wall.id);
  if (hit !== undefined) return hit;
  const l = layoutOf(elements, wall.id), dir = dirOf(wall);
  const ends = l && dir ? endsOf(elements, wall, [], String, true) : null;
  const s = l && ends ? shapedOf(wall, l, -endReach(ends.start, l.jointIn).lead) : null;
  const h = s && !("refused" in s) ? { baseMm: s.lowMm, topMm: s.highMm } : heightsOf(wall);
  const out = l && dir && ends && !(s && "refused" in s) ? layMasonryWall({ ...(s ? { shape: s.shape } : {}), lengthMm: dir.l, heightMm: h.topMm - h.baseMm, thicknessMm: wall.thickness, openings: openingsIn(elements, wall, h.baseMm), start: ends.start, end: ends.end, tees: ends.tees, layout: l, junctions: l.junctions }) : null;
  known.set(wall.id, out);
  return out;
}
/** What the wall it stops at offers a bent bar: its bond beams over this wall's base, and where they are masonry, across this wall. */
function tieInto(elements: Elements, wall: Wall, other: Wall, at: Vec2, legIn: number): TeeTie | undefined {
  const [mine, theirs, me, o] = [layoutOf(elements, wall.id), layoutOf(elements, other.id), dirOf(wall), dirOf(other)];
  const laid = laidAlone(elements, other);
  if (!mine || !theirs || !me || !o || !laid) return undefined;
  const low = (w: Wall, x: typeof mine) => { const s = shapedOf(w, x, 0); return levelMm(elements, w) + (s && !("refused" in s) ? s.lowMm : heightsOf(w).baseMm); };
  const up = (low(other, theirs) - low(wall, mine)) / 25.4;
  const along = ((at.x - other.start.x) * o.x + (at.y - other.start.y) * o.y) / 25.4;
  // The other wall's direction against this wall's own across direction.
  const way = o.x * -me.y + o.y * me.x > 0 ? 1 : -1;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    legIn, halfIn: (theirs.unit.nominalThicknessIn - 0.375) / 2, shellIn: theirs.unit.faceShellIn, verticalIn: standing(theirs), ...(mine.lapIn === undefined ? {} : { lapIn: mine.lapIn }),
    beams: laid.bondBeams.map((b) => ({ topIn: r3((laid.courseLinesIn[b.course] ?? 0) + up), runs: b.runs.map(([s, e]) => { const [x, y] = [(s / 25.4 - along) * way, (e / 25.4 - along) * way]; return [r3(Math.min(x, y)), r3(Math.max(x, y))] as const; }) })),
  };
}

interface SupportRead extends MasonrySupport { /** Lengths of the base it carries, mm along the wall. Null while nothing says what is there. */ readonly runs: (readonly [number, number])[] | null; readonly ids: readonly string[] }
/** The most a footing's outline is stepped along. The verdict itself is taken from its whole outline. */
const SAMPLE_MM = 100;
function supportOf(elements: Elements, wall: Wall, h: Heights, id: string | undefined, startMm: number, endMm: number, halfMm: number, toPlan: (u: number, v: number) => Vec2, say: (mm: number) => string): SupportRead {
  if (!id) return { id: null, state: "unknown", why: "No footing or wall under it is declared.", runs: null, ids: [] };
  const no = (why: string, state: "unknown" | "not_supported" = "not_supported", ids: readonly string[] = []): SupportRead => ({ id, state, why, runs: state === "unknown" ? null : [], ids });
  const under = elements[id];
  if (!under) return no(`${id}, declared under it, is not in the model.`);
  const base = levelMm(elements, wall) + h.baseMm;
  const footing = isWallFooting(under);
  const lower = wallAt(elements, id);
  if (!footing && !lower) return no(`${id} is a ${under.kind.replace(/_/g, " ")}: only a footing or a wall is read as its support.`, "unknown");
  const lowH = lower ? heightsOf(lower) : null;
  const holes = lower ? openingsOf(elements, lower) : [];
  const ids = [...holes.map((o) => o.id), ...(masonryWallIndex(elements).get(id) ?? []).map((e) => e.id)];
  if (lowH && !lowH.flat) return no(`${id}'s top slopes or steps, so what it carries can't be read.`, "unknown", ids);
  const top = footing ? footingTopMm(elements, under) : lower && lowH ? levelMm(elements, lower) + lowH.topMm : null;
  if (top === null) return no(`The top of ${id} can't be read.`, "unknown", ids);
  if (Math.abs(base - top) > 2) return no(`The wall's base is ${say(Math.abs(base - top))} ${base > top ? "above" : "below"} the top of ${id}.`, "not_supported", ids);
  const outline = footing ? footingPlanOutline(under) : null;
  const d = lower ? dirOf(lower) : null;
  // An opening that runs to the lower wall's top leaves nothing to stand on.
  const gaps = lower && lowH ? holes.filter((o) => o.sillMm + o.heightMm >= lowH.topMm - lowH.baseMm - 1) : [];
  const inside = (p: Vec2): boolean => {
    if (footing) return outline ? overFooting(outline, p) : false;
    if (!lower || !d) return false;
    const dx = p.x - lower.start.x, dy = p.y - lower.start.y;
    const along = dx * d.x + dy * d.y, across = Math.abs(dy * d.x - dx * d.y);
    return across <= lower.thickness / 2 + 1 && along >= -halfMm - 1 && along <= d.l + halfMm + 1 && !gaps.some((o) => Math.abs(along - o.centerMm) < o.widthMm / 2 - 1);
  };
  const n = Math.max(2, Math.ceil((endMm - startMm) / SAMPLE_MM));
  const at = (i: number) => startMm + ((endMm - startMm) * i) / n;
  const ok = Array.from({ length: n + 1 }, (_, i) => inside(toPlan(at(i), -halfMm)) && inside(toPlan(at(i), halfMm)));
  const runs: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!ok[i] || !ok[i + 1]) continue;
    const tail = runs[runs.length - 1];
    if (tail && Math.abs(tail[1] - at(i)) < 0.01) tail[1] = at(i + 1); else runs.push([at(i), at(i + 1)]);
  }
  const whole = ok.every(Boolean) && (!outline || supportsStrip(outline, toPlan(startMm, 0), toPlan(endMm, 0), 2 * halfMm));
  if (!whole) return { id, state: "not_supported", why: gaps.length ? `An opening in ${id} runs to its top under part of the wall.` : `Part of the wall runs past ${id}.`, runs, ids };
  return { id, state: "supported", why: `Stands on ${id} over its whole length. The strength of ${id} is not checked here.`, runs, ids };
}

/** The level lengths of a stepped base, along the wall in mm, and what each is declared to stand on. */
function baseLengths(shape: MasonryShape, l: NonNullable<MasonryWallSettings["layout"]>, startMm: number, endMm: number): { from: number; to: number; zIn: number; id: string | undefined }[] {
  const J = l.jointIn, stated = [...(l.steps ?? [])].sort((a, b) => a.atIn - b.atIn);
  return shape.base.map((b, i) => {
    const [before, after] = [shape.base[i - 1], shape.base[i + 1]];
    // The lower side of a step stops a joint short of its face.
    const from = Math.max(startMm, (b.from + (before && before.zIn > b.zIn ? J : 0)) * 25.4), to = Math.min(endMm, (b.to - (after && after.zIn > b.zIn ? J : 0)) * 25.4);
    const id = stated.length ? [...stated].reverse().find((s) => Math.abs(s.riseIn - b.zIn) < 0.02 && s.atIn * 25.4 + startMm <= b.from * 25.4 + 1)?.supportId ?? (i === 0 ? l.supportId : undefined) : l.supportId;
    return { from, to, zIn: b.zIn, id };
  }).filter((x) => x.to - x.from > 1);
}

/** What carries each level length of a stepped base, taken together. */
function supportsOf(elements: Elements, wall: Wall, h: Heights, shape: MasonryShape | null, l: NonNullable<MasonryWallSettings["layout"]>, startMm: number, endMm: number, halfMm: number, toPlan: (u: number, v: number) => Vec2, say: (mm: number) => string): SupportRead {
  if (!shape || shape.base.length < 2) return supportOf(elements, wall, h, l.supportId, startMm, endMm, halfMm, toPlan, say);
  const J = l.jointIn;
  const reads = baseLengths(shape, l, startMm, endMm).map(({ from, to, zIn, id }) => ({ from, to, r: supportOf(elements, wall, { ...h, baseMm: h.baseMm + zIn * 25.4 }, id, from, to, halfMm, toPlan, say) }));
  const state = reads.some((x) => x.r.state === "not_supported") ? "not_supported" : reads.some((x) => x.r.state === "unknown") ? "unknown" : "supported";
  const bad = reads.filter((x) => x.r.state === state);
  const runs = reads.flatMap((x) => x.r.runs ?? [[x.from, x.to] as const]).reduce<[number, number][]>((out, [a, b]) => { const tail = out[out.length - 1]; if (tail && a - tail[1] < J * 25.4 + 0.1) tail[1] = b; else out.push([a, b]); return out; }, []);
  return {
    id: reads[0]?.r.id ?? null, state, runs: reads.every((x) => x.r.runs === null) ? null : runs, ids: reads.flatMap((x) => [...x.r.ids, ...(x.r.id ? [x.r.id] : [])]),
    why: state === "supported" ? `Stands on ${[...new Set(reads.map((x) => x.r.id))].join(", ")}, each level length over its own. Their strength is not checked here.` : bad.map((x) => `From ${say(x.from - startMm)} to ${say(x.to - startMm)}: ${x.r.why}`).join(" "),
  };
}

/** An element under or over the wall as an acceptance remembers it: where it is against this wall, its size, and what it is made of. */
function neighbourWords(elements: Elements, id: string | undefined, local: (p: Vec2) => readonly [number, number], topMm: number): unknown {
  const el = id ? elements[id] : undefined;
  if (!id || !el) return id ?? null;
  const own = Object.entries("values" in el ? el.values ?? {} : {}).filter(([k]) => k.startsWith("struct.")).sort(([a], [b]) => (a < b ? -1 : 1));
  if (el.kind === "wall") {
    const w = el as Wall;
    const h = heightsOf(w);
    const built = (masonryWallIndex(elements).get(id) ?? []).map((e) => readMasonryWallSettings(e).settings.layout);
    return [id, local(w.start), local(w.end), w.thickness, levelMm(elements, w) + h.baseMm - topMm, levelMm(elements, w) + h.topMm - topMm, openingsOf(elements, w), own, built];
  }
  const outline = isWallFooting(el) ? footingPlanOutline(el) : null;
  const top = isWallFooting(el) ? footingTopMm(elements, el) : null;
  return [id, outline?.map(local) ?? null, top === null ? null : top - topMm, own];
}

/** Findings an acceptance has to answer for, beside every error and anything incomplete. */
const OPEN_CODES: ReadonlySet<string> = new Set(["support-unknown", "preliminary", "unit-unverified", "tee", "corner-bars", "corner-leg", "corner-units", "corner-beams", "tie-beams", "tie-lap", "tie-cell", "junction-open", "junction-other", "above-off", "above-past", "no-anchors", "anchor-deep", "dowel-embed", "dowel-short", "precast-over-bars", "thickness", "top-wedge", "step-off-module"]);

const NO_QUANTITIES: MasonryQuantities = { units: [], bars: [], mortarFt3: 0, mortarToOrderFt3: 0, groutFt3: 0, groutToOrderFt3: 0, anchors: 0, joints: { count: 0, lengthFt: 0, sleeves: 0 }, jointReinforcement: null, weightLb: null, facePsf: null };

function wireOf(r: MasonryWallResult, l: NonNullable<MasonryWallSettings["layout"]>, wastePct: number): MasonryQuantities["jointReinforcement"] {
  const s = l.jointReinforcement;
  if (!s) return null;
  const long = r.jointReinforcement.flatMap((b) => b.runs.map(([a, b2]) => b2 - a));
  const laps = long.reduce((n, x) => n + barLaps(x, s.lengthIn, s.lapIn), 0);
  const [lengthFt, lapFt] = [long.reduce((n, x) => n + x, 0) / 12, (laps * s.lapIn) / 12];
  return { beds: r.jointReinforcement.length, pieces: long.length + laps, lengthFt, laps, lapFt, toOrderFt: (lengthFt + lapFt) * (1 + wastePct / 100) };
}

/** A raked unit's middle height, inches. */
const rakedHigh = (u: MasonryPiece): number | undefined => (u.rake ? meanTop(u.rake.map(([a, z]) => [a / 25.4, (z - u.z0) / 25.4] as const)) : undefined);

function quantitiesOf(r: MasonryWallResult, s: MasonryWallSettings): MasonryQuantities {
  const l = s.layout;
  if (!l || !r.units.length) return NO_QUANTITIES;
  const waste = l.wastePct ?? { units: 0, mortar: 0, grout: 0, bars: 0 };
  const more = (n: number, pct: number) => n * (1 + pct / 100);
  const t = l.unit.nominalThicknessIn;
  const groups = new Map<string, { kind: string; sizeIn: string; pieces: number }>();
  const add = (kind: string, sizeIn: string) => { const k = `${kind}|${sizeIn}`; const was = groups.get(k); groups.set(k, { kind, sizeIn, pieces: (was?.pieces ?? 0) + 1 }); };
  for (const u of r.units) {
    const half = u.lengthIn < 8;
    if (u.kind === "precast_lintel") { add("precast lintel", `${t} x ${Math.round((u.z1 - u.z0) / 203.2) * 8} x ${Math.round(u.lengthIn * 1000) / 1000} long`); continue; }
    // A cut piece takes a whole unit: what is left of it is not counted as another piece.
    if (u.cutMark) add(`raked, cut from a ${u.cutFrom === "half" ? "half" : "standard"} unit: ${u.cutMark} in`, `${t} x 8 x ${u.cutFrom === "half" ? 8 : 16}`);
    else if (u.kind === "cut") add(`cut from a ${u.trough ? "trough" : u.cutFrom === "half" ? "half" : "standard"}${u.nominalHighIn ? ", half-high" : ""} unit`, `${t} x ${u.nominalHighIn ?? 8} x ${u.cutFrom === "half" ? 8 : 16}`);
    else add(u.kind.replace(/_/g, " "), `${t} x ${u.nominalHighIn ?? 8} x ${half ? 8 : 16}`);
  }
  const bySize = new Map<number, { size: number; pieces: number; lengthFt: number; laps: number; lapFt: number; weightLb: number }>();
  for (const b of r.bars) {
    const bar = b.size === null ? null : rebarOf(b.size);
    if (!bar) continue;
    const laps = l.longestBarFt && l.lapIn && l.lapIn < l.longestBarFt * 12 ? barLaps(b.lengthIn, l.longestBarFt * 12, l.lapIn) : 0;
    const lapFt = (laps * (l.lapIn ?? 0)) / 12;
    const was = bySize.get(bar.size) ?? { size: bar.size, pieces: 0, lengthFt: 0, laps: 0, lapFt: 0, weightLb: 0 };
    bySize.set(bar.size, { size: bar.size, pieces: was.pieces + 1 + laps, lengthFt: was.lengthFt + b.lengthIn / 12, laps: was.laps + laps, lapFt: was.lapFt + lapFt, weightLb: was.weightLb + bar.weightLbPerFt * (b.lengthIn / 12 + lapFt) });
  }
  const groutFt3 = r.grout.reduce((n, g) => n + g.ft3, 0);
  const core = t - 0.375 - 2 * l.unit.faceShellIn;
  const precast = r.lintels.filter((p) => p.made.type === "precast");
  // A precast piece weighs what its maker says. Without that the wall's weight isn't known.
  const precastLb = precast.reduce<number | null>((n, p) => (n === null || p.made.type !== "precast" || p.made.weightPlf === undefined ? null : n + (p.made.weightPlf * (p.u1 - p.u0)) / 304.8), 0);
  const unitFt3 = r.units.reduce((n, u) => {
    if (u.kind === "precast_lintel") return n;
    const high = rakedHigh(u) ?? (u.nominalHighIn ?? 8) - l.jointIn;
    const webs = Math.min(3, Math.max(2, Math.round((u.lengthIn / 16) * 3))) * l.unit.webIn * core * (u.trough ? high / 2 : high);
    return n + (2 * l.unit.faceShellIn * high * u.lengthIn + webs) / 1728;
  }, 0);
  const weightLb = l.unit.densityPcf && l.groutPcf && precastLb !== null ? unitFt3 * l.unit.densityPcf + (r.mortarFt3 + groutFt3) * l.groutPcf + precastLb : null;
  const faceFt2 = r.units.reduce((n, u) => n + ((u.lengthIn + l.jointIn) * (u.rake ? (rakedHigh(u) ?? 0) + l.jointIn : u.nominalHighIn ?? Math.round((u.z1 - u.z0) / 203.2) * 8)) / 144, 0);
  return {
    units: [...groups.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.sizeIn.localeCompare(b.sizeIn)).map((g) => ({ ...g, toOrder: Math.ceil(more(g.pieces, waste.units) - 1e-9) })),
    bars: [...bySize.values()].sort((a, b) => a.size - b.size).map((b) => ({ ...b, toOrderFt: more(b.lengthFt + b.lapFt, waste.bars) })),
    mortarFt3: r.mortarFt3, mortarToOrderFt3: more(r.mortarFt3, waste.mortar), groutFt3, groutToOrderFt3: more(groutFt3, waste.grout), anchors: r.bars.filter((b) => b.role === "anchor").length,
    joints: { count: r.joints.filter((j) => j.kind === "movement").length, lengthFt: r.joints.filter((j) => j.kind === "movement").reduce((n, j) => n + (j.z1 - j.z0) / 304.8, 0), sleeves: r.parts.filter((p) => p.kind === "sleeve").length },
    jointReinforcement: wireOf(r, l, waste.bars),
    weightLb, facePsf: weightLb === null || !(faceFt2 > 0) ? null : weightLb / faceFt2,
  };
}

/** The masonry wall this one stands on: its strength, its standing bars and how deep its grout runs under each dowel. */
function wallBelow(elements: Elements, id: string | undefined, laid: MasonryWallResult, local: (p: Vec2) => readonly [number, number]): WallBelow | string {
  const wall = wallAt(elements, id), l = wall ? layoutOf(elements, wall.id) : null, dir = wall ? dirOf(wall) : null;
  const read = wall && l ? laidAlone(elements, wall) : null;
  if (!wall || !l || !dir || !read?.units.length) return `${id ?? "What is under the wall"} is not a masonry wall that can be read.`;
  if (read.shaped) return `${wall.id}'s base or top steps or slopes, and a wall is read under a level base only.`;
  const set = masonryWallIndex(elements).get(wall.id)?.[0], design = set ? readMasonryWallSettings(set).settings.design : undefined;
  // Along the lower wall in mm, at a point along this one.
  const [a, b] = [local(wall.start)[0], local(wall.end)[0]], way = b >= a ? 1 : -1, theirs = (u: number) => way * (u - a), mine = (u: number) => (a + way * u) / 25.4;
  const top = Math.max(...read.units.map((u) => u.z1));
  const standing = read.bars.filter((x) => ["vertical", "jamb", "end", "corner"].includes(x.role) && x.size !== null && x.z1 > top - 2 * 203.2);
  const deep = (u: number) => {
    let z = read.courseLinesIn.length ? (read.courseLinesIn[read.courseLinesIn.length - 1] ?? 0) * 25.4 : top;
    const from = z;
    for (;;) { const g = read.grout.find((x) => x.u0 < u - 5 && x.u1 > u + 5 && x.z1 > z - 1 && x.z0 < z - 1 && x.v0 < 0 && x.v1 > 0); if (!g) break; z = g.z0; }
    return (from - z) / 25.4;
  };
  return {
    id: wall.id, fmPsi: design?.material.fmPsi ?? null, method: design?.method ?? null, unit: l.unit, netAreaIn2: masonrySection(l.unit, l.grout === "solid" ? "solid" : l.vertical?.spacingIn ?? null).netAreaIn2,
    bars: standing.map((x) => ({ atIn: mine((x.u0 + x.u1) / 2), size: x.size ?? 0 })), groutDeep: laid.bars.filter((x) => x.role === "dowel").map((x) => { const u = (x.u0 + x.u1) / 2; return { atIn: u / 25.4, deepIn: deep(theirs(u)) }; }),
  };
}
/** The masonry wall on top of this one, with the loads its own design states. Nothing for a framed one. */
function wallAbove(elements: Elements, above: Wall | null): WallAbove | undefined {
  const set = above ? masonryWallIndex(elements).get(above.id)?.[0] : undefined;
  if (!above || !set) return undefined;
  const design = readMasonryWallSettings(set).settings.design, h = heightsOf(above);
  return { id: above.id, method: design?.method ?? null, axialPlf: design?.wall?.axialPlf ?? null, wallPsf: design?.wall?.wallPsf ?? null, heightFt: (h.topMm - h.baseMm) / 304.8 };
}
/** Where the base of the wall above misses a top that steps or slopes by the most, and by how much. Null where it follows it all along. */
function missesTop(elements: Elements, wall: Wall, above: Wall, shape: MasonryShape, lowMm: number, along: (p: Vec2) => number): { atMm: number; gapMm: number } | null {
  const [s, e] = [along(above.start), along(above.end)], way = e >= s ? 1 : -1, l = dirOf(above)?.l ?? 0;
  const from = levelMm(elements, wall) + lowMm;
  // Both sides of every step of either, and between.
  const own = [0, l, ...(wallBodyProfile(above) ?? []).map((p) => p.atMm)], marks = [...shape.top.map(([u]) => u * 25.4), ...own.map((x) => s + way * x)].flatMap((u) => [u - 1, u + 1]);
  const at = [...marks, ...Array.from({ length: 9 }, (_, i) => Math.min(s, e) + (Math.abs(e - s) * (i + 0.5)) / 9)].filter((u) => u > Math.min(s, e) && u < Math.max(s, e) && u > (shape.top[0]?.[0] ?? 0) * 25.4 && u < (shape.top[shape.top.length - 1]?.[0] ?? 0) * 25.4);
  const gaps = at.map((u) => ({ atMm: u, gapMm: levelMm(elements, above) + wallBaseAtMm(above, way * (u - s)) - from - topAt(shape.top, u / 25.4) * 25.4 })).sort((x, y) => Math.abs(y.gapMm) - Math.abs(x.gapMm));
  return gaps[0] && Math.abs(gaps[0].gapMm) > 2 ? gaps[0] : null;
}
/** Where the wall above has a plate, mm along this wall: its length, less the doorways that cut it. */
function plateOf(elements: Elements, above: Wall, along: (p: Vec2) => number): (readonly [number, number])[] {
  const [s, e] = [along(above.start), along(above.end)];
  const way = Math.sign(e - s) || 1;
  const doors = openingsOf(elements, above).filter((o) => o.sillMm <= 1).map((o) => [s + way * o.centerMm - o.widthMm / 2, s + way * o.centerMm + o.widthMm / 2] as const).sort((a, b) => a[0] - b[0]);
  const out: (readonly [number, number])[] = [];
  let from = Math.min(s, e);
  for (const [a, b] of doors) { if (a > from) out.push([from, a]); from = Math.max(from, b); }
  if (Math.max(s, e) > from) out.push([from, Math.max(s, e)]);
  return out;
}

/** The bond beams a wall that works with this one shares with it, where they meet. */
function junctionOf(elements: Elements, wall: Wall, h: Heights, id: string, laid: MasonryWallResult, l: MasonryStoredLayout, local: (p: Vec2) => readonly [number, number]): JunctionRead | string {
  const other = wallAt(elements, id), set = masonryWallIndex(elements).get(id)?.[0];
  const theirs = set ? readMasonryWallSettings(set).settings.layout : null;
  if (!other || !theirs) return `Wall ${id} is not built in masonry, so nothing here says what is in it.`;
  if (l.junctions[id]?.how === "isolated") return `The junction with ${id} is stated as kept apart, so it carries no shear.`;
  const o = heightsOf(other), step = levelMm(elements, other) + o.baseMm - levelMm(elements, wall) - h.baseMm;
  if (!o.flat || Math.abs(step) > 2) return `${id} starts at another height or has a sloped top, so their bond beams can't be matched.`;
  if (theirs.steps?.length || theirs.halfHigh?.at.length || l.halfHigh?.at.length) return `${id} or this wall has a stepped base or a half-high course, so their bond beams can't be matched here.`;
  const theirCourses = Math.floor((o.topMm - o.baseMm) / 203.2 + 1e-3), shared = Math.min(laid.courses, theirCourses);
  const beams = new Set(theirs.bondBeams.map((b) => (b.at === "top" ? theirCourses : Math.round(b.at / 8))));
  // Where the other wall lands along this one, clear of an opening that breaks the beam there.
  const reach = wall.thickness / 2 + other.thickness / 2 + 60;
  const at = [local(other.start), local(other.end)].sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]))[0]?.[0] ?? 0;
  const mine = laid.bondBeams.filter((b) => b.course <= shared && beams.has(b.course) && b.runs.some(([a, z]) => at >= a - reach && at <= z + reach));
  const thin = theirs.unit.nominalThicknessIn < l.unit.nominalThicknessIn ? theirs : l;
  return { heightIn: shared * 8, beamsAtIn: mine.map((b) => (b.course - 0.5) * 8), unit: thin.unit, grout: l.grout === "solid" && theirs.grout === "solid" ? "solid" : "partial" };
}

function compute(elements: Elements, el: BimElement, units: UnitSystem | undefined): MasonryWallRead {
  const { settings, problems } = readMasonryWallSettings(el);
  const say = (mm: number) => lengthText(mm, units ?? "imperial");
  const code = codeRecordFor(elements, "tms402", TMS402_RULE, TMS402_IMPLEMENTED);
  const findings: FramingFinding[] = problems.map((p, i) => ({ code: "bad-setting", severity: "error", subject: String(i), message: `A stored masonry setting can't be read: ${p}.` }));
  const base = {
    id: el.id, wallId: settings.wallId, settings, code, design: [], support: { id: null, state: "unknown" as const, why: "" }, quantities: NO_QUANTITIES, items: [], engineering: "none" as const, unresolved: ["the wall is not laid"], despite: null, choice: "none" as const, digest: "", openings: [], baseMm: 0, lengthMm: 0,
    units: [], bars: [], grout: [], lintels: [], bondBeams: [], joints: [], junctions: [], parts: [], jointReinforcement: [], mortarFt3: 0, courses: 0, courseLinesIn: [], shaped: false, veneer: null, jointAdvice: null, arching: [], startMm: 0, endMm: 0,
    toPlan: (u: number, v: number): Vec2 => ({ x: u, y: v }), dependsOn: [...(settings.wallId ? [settings.wallId] : []), ...codeRecordIds(elements, "tms402")],
  };
  const fail = (why: string, message: string, more: readonly string[] = []): MasonryWallRead => {
    const all: FramingFinding[] = [...findings, { code: why, severity: "error", message }];
    return { ...base, findings: all, complete: false, dependsOn: [...base.dependsOn, ...more] };
  };
  const l = settings.layout;
  if (!settings.wallId) return fail("no-wall", "This masonry names no wall.");
  const wall = wallAt(elements, settings.wallId);
  if (!wall) return fail("wall-missing", `Wall ${settings.wallId} is not in the model. Delete this masonry or point it at a wall.`);
  if (!l) return fail("no-layout", "State the masonry's units, grouting, bars and bearing classification.");
  const conflict = otherWallMaterial(elements, wall.id, "masonry");
  if (conflict) return fail("framed-wall", `Not laid: ${conflict.words}.`, conflict.setIds);
  const first = masonryWallIndex(elements).get(wall.id)?.[0];
  if (first && first.id !== el.id) return fail("duplicate-set", `Wall ${wall.id} is already built by ${first.id}. This set lays nothing: delete it.`, [first.id]);
  const dir = dirOf(wall);
  if (!dir || (wall.placement && wall.placement.kind !== "line")) return fail("unsupported-wall", `Wall ${wall.id} is not a straight wall: not laid.`);
  const drawn = heightsOf(wall);
  const ends = endsOf(elements, wall, findings, say);
  const firstIn = -endReach(ends.start, l.jointIn).lead;
  const shaped = shapedOf(wall, l, firstIn);
  if (shaped && "refused" in shaped) return fail("unsupported-profile", `Wall ${wall.id} is not laid: ${shaped.refused}.`);
  const h: Heights = shaped ? { baseMm: shaped.lowMm, topMm: shaped.highMm, flat: false } : drawn;

  const openings = openingsIn(elements, wall, h.baseMm);
  const known = new Set(openings.map((o) => o.id));
  for (const id of new Set([...Object.keys(l.openings), ...Object.keys(settings.design?.lintels ?? {})])) {
    if (id !== "*" && !known.has(id)) findings.push({ code: "orphan-override", severity: "warning", openingId: id, message: `The masonry names opening ${id}, which is no longer in wall ${wall.id}.` });
  }
  const heightMm = h.topMm - h.baseMm;
  const toPlan = (u: number, v: number): Vec2 => ({ x: wall.start.x + dir.x * u - dir.y * v, y: wall.start.y + dir.y * u + dir.x * v });
  const local = (p: Vec2): readonly [number, number] => { const dx = p.x - wall.start.x, dy = p.y - wall.start.y; return [Math.round((dx * dir.x + dy * dir.y) * 10) / 10, Math.round((dy * dir.x - dx * dir.y) * 10) / 10]; };
  const above = wallAt(elements, l.aboveId);
  // Bolts hold a plate, so they go only where one is: under the wall above and never in its doorways.
  const plateRuns = above ? plateOf(elements, above, (p) => local(p)[0]) : l.anchors?.for === "plate" ? undefined : [];
  const input = { lengthMm: dir.l, heightMm, thicknessMm: wall.thickness, openings, start: ends.start, end: ends.end, tees: ends.tees, layout: l, junctions: l.junctions, ...(shaped ? { shape: shaped.shape } : {}), ...(plateRuns ? { plateRuns } : {}), ...(units ? { unitSystem: units } : {}) };
  const ran = layMasonryWall(input);
  const half = ((l.unit.nominalThicknessIn - 0.375) * 25.4) / 2;
  const support = ran.units.length ? supportsOf(elements, wall, h, shaped?.shape ?? null, l, ran.startMm, ran.endMm, half, toPlan, say) : { ...base.support, runs: null, ids: [] };
  const laid = support.runs && l.dowels && support.state !== "supported" ? layMasonryWall({ ...input, baseRuns: support.runs }) : ran;
  findings.push(...laid.findings);
  if (l.unit.status === "unverified") findings.push({ code: "unit-unverified", severity: "info", message: `The unit's shells and webs are not verified against its maker: ${l.unit.source}.` });
  if (l.preliminary) findings.push({ code: "preliminary", severity: "warning", message: `PRELIMINARY BARS: No. ${l.vertical?.size} at ${say((l.vertical?.spacingIn ?? 0) * 25.4)} is a default to price and coordinate from. Nobody chose it for wall ${wall.id}.` });
  if (support.state === "not_supported") findings.push({ code: "support", severity: "error", message: `The masonry of wall ${wall.id} is not on its support. ${support.why}` });
  else if (support.state === "unknown") findings.push({ code: "support-unknown", severity: "warning", message: `What carries the masonry of wall ${wall.id} is not established. ${support.why}` });
  if (l.dowels) {
    const thicks = [l.supportId, ...(l.steps ?? []).map((s) => s.supportId)].flatMap((id) => { const footing = id ? elements[id] : undefined; const mm = footing && isWallFooting(footing) ? drawnFootingThicknessMm(elements, footing) : null; return mm === null ? [] : [mm]; });
    const deep = thicks.length ? Math.min(...thicks) : null;
    // 3 in of cover where concrete is cast against earth.
    if (deep !== null && !settings.design?.base && l.dowels.embedIn * 25.4 > deep - 76.2 + 0.5) findings.push({ code: "dowel-embed", severity: "warning", message: `The dowels go ${say(l.dowels.embedIn * 25.4)} into a footing ${say(deep)} thick, which leaves less than 3 in under them.` });
    if (l.lapIn !== undefined && l.dowels.projectIn < l.lapIn - 0.01) findings.push({ code: "dowel-short", severity: "warning", message: `The dowels stand ${say(l.dowels.projectIn * 25.4)} over the base, less than the ${say(l.lapIn * 25.4)} lap stated.` });
  }

  const inch = (mm: number) => mm / 25.4;
  if (l.veneer && shaped) findings.push({ code: "veneer-shape", severity: "error", message: "Veneer is laid only on a wall with a level base and top. None is laid here." });
  const veneer = !l.veneer || shaped || !laid.units.length ? null : layVeneer({
    spec: l.veneer, face: [inch(laid.startMm), inch(laid.endMm)], thicknessIn: l.unit.nominalThicknessIn - 0.375, heightIn: inch(heightMm), backingJointIn: l.jointIn, beds: laid.courseLinesIn, wasteUnitsPct: l.wastePct?.units ?? 0,
    openings: openings.map((o) => ({ id: o.id, mark: o.mark, span: [inch(o.centerMm - o.widthMm / 2), inch(o.centerMm + o.widthMm / 2)], z: [inch(o.sillMm), inch(o.sillMm + o.heightMm)] })),
    backingJoints: laid.joints.filter((j) => j.kind === "movement").map((j) => [inch(j.u0), inch(j.u1)]), precast: laid.lintels.filter((p) => p.made.type === "precast").map((p) => ({ span: [inch(p.u0), inch(p.u1)], z: [inch(p.z0), inch(p.z1)] })), corner: { start: ends.start.kind === "corner" || ends.start.kind === "over", end: ends.end.kind === "corner" || ends.end.kind === "over" }, say: (n) => fineLengthText(n * 25.4, units ?? "imperial"), findings,
  });

  const wire = l.jointReinforcement;
  const jointAdvice = !laid.units.length ? null : adviseJoints({
    face: [inch(laid.startMm), inch(laid.endMm)], heightIn: inch(heightMm), shape: shaped?.shape, joints: laid.joints.filter((j) => j.kind === "movement").map((j) => [inch(j.u0), inch(j.u1)]),
    nominalThicknessIn: l.unit.nominalThicknessIn, halfHigh: l.halfHigh !== undefined, settled: l.movementJoints !== undefined || settings.design?.separately.movement_joints !== undefined,
    // Two side wires every so many 8 in courses, and the bond beams.
    steelIn2PerFt: horizontalSteelOf(laid, l).areaIn2PerFt + (wire && laid.jointReinforcement.length ? (2 * Math.PI * wire.wireIn ** 2) / 4 / ((wire.everyCourses * 8) / 12) : 0), say: (n) => fineLengthText(n * 25.4, units ?? "imperial"), findings,
  });

  // The framed wall above, declared, meets the masonry's top.
  if (l.anchors && !l.aboveId && !l.anchors.for) findings.push({ code: "anchor-nothing-above", severity: "warning", incomplete: true, message: "Anchor bolts are stated and no wall above is, so none are laid. Name it in aboveId, or state for: \"plate\" when a plate alone goes there." });
  if (l.aboveId) {
    if (!above) findings.push({ code: "above-missing", severity: "error", subject: "above", message: `Wall ${l.aboveId}, declared on top of the masonry, is not in the model.` });
    else {
      const gap = levelMm(elements, above) + heightsOf(above).baseMm - (levelMm(elements, wall) + h.topMm);
      const a = dirOf(above);
      const off = (p: Vec2) => Math.abs((p.y - wall.start.y) * dir.x - (p.x - wall.start.x) * dir.y);
      const missed = shaped ? missesTop(elements, wall, above, shaped.shape, h.baseMm, (p) => local(p)[0]) : null;
      if (missed) findings.push({ code: "above-gap", severity: "error", subject: "above", message: `The base of wall ${above.id} doesn't follow the masonry's top: ${say(missed.atMm - laid.startMm)} along it is ${say(Math.abs(missed.gapMm))} ${missed.gapMm > 0 ? "above" : "below"} it.` });
      else if (!shaped && Math.abs(gap) > 2) findings.push({ code: "above-gap", severity: "error", subject: "above", message: `Wall ${above.id} is ${say(Math.abs(gap))} ${gap > 0 ? "above" : "below"} the top of the masonry it stands on.` });
      if (!a || Math.max(off(above.start), off(above.end)) + above.thickness / 2 > wall.thickness / 2 + 1) findings.push({ code: "above-off", severity: "warning", subject: "above", message: `Wall ${above.id} overhangs the masonry under it. Verify its bearing.` });
      const ends2 = [local(above.start)[0], local(above.end)[0]].sort((x, y) => x - y);
      if ((ends2[0] ?? 0) < laid.startMm - 1 || (ends2[1] ?? 0) > laid.endMm + 1) findings.push({ code: "above-past", severity: "warning", subject: "above", message: `Wall ${above.id} runs past the end of the masonry under it. State what carries it there.` });
      for (const low of openings) if ((low.sillMm + low.heightMm) >= heightMm - 1) for (const high of openingsOf(elements, above)) {
        const at = a ? (above.start.x + a.x * high.centerMm - wall.start.x) * dir.x + (above.start.y + a.y * high.centerMm - wall.start.y) * dir.y : 0;
        if (high.sillMm <= 1 && Math.abs(at - low.centerMm) < (low.widthMm + high.widthMm) / 2) findings.push({ code: "opening-crosses", severity: "warning", incomplete: true, openingId: low.id, message: `Opening ${low.mark || low.id} runs up through the joint between the masonry and wall ${above.id}. Verify that detail.` });
      }
      for (const j of laid.joints) if (j.kind === "movement" && plateRuns?.some(([s, e]) => s < j.u0 && e > j.u1)) findings.push({ code: "above-joint", severity: "info", subject: `above:${j.key}`, message: `The plate of wall ${above.id} runs over the masonry's movement joint ${say((j.u0 + j.u1) / 2 - laid.startMm)} along. Say whether it is cut there or lets the joint move.` });
      // A plate is bolted down. A masonry wall up there has dowels, which are its own.
      if (!l.anchors && !masonryWallIndex(elements).has(above.id)) findings.push({ code: "no-anchors", severity: "warning", subject: "above", message: `Wall ${above.id} stands on the masonry and no anchor bolts are stated.` });
    }
  }

  const wants = settings.design?.base;
  const readFooting = (id: string | undefined): MasonryFootingRead | string => {
    const under = id ? elements[id] : undefined;
    return !under ? "No footing is declared under the wall." : !isWallFooting(under) ? `${under.id} is not a footing. For a masonry wall there, state base: { masonry: true }.`
      : support.state !== "supported" ? `The wall is not established on ${under.id}.` : footingRead(elements, under, local) ?? `${under.id}'s outline or top can't be read.`;
  };
  const onConcrete = wants !== undefined && "concrete" in wants, stepsDown = shaped !== null && shaped.shape.base.length > 1;
  const footing = !onConcrete || stepsDown ? undefined : readFooting(l.supportId);
  const footings: FootingUnder[] = !onConcrete || !stepsDown || !shaped ? [] : baseLengths(shaped.shape, l, laid.startMm, laid.endMm).map((x) => ({ over: [inch(x.from), inch(x.to)] as const, baseIn: x.zIn, footing: readFooting(x.id) }));
  const below = wants === undefined || onConcrete ? undefined : stepsDown ? "The base steps, and a wall below is read under a level base only." : support.state !== "supported" ? `The wall is not established on ${l.supportId ?? "a wall"}.` : wallBelow(elements, l.supportId, laid, local);
  const over = settings.design?.wall ? wallAbove(elements, above) : undefined;
  const junctions = Object.fromEntries(Object.keys(settings.design?.junctions ?? {}).filter((id) => ends.met.includes(id)).map((id) => [id, junctionOf(elements, wall, h, id, laid, l, local)]));
  if (code.ok && code.record.edition === "2022" && settings.design) findings.push({ code: "edition-basis", severity: "info", message: "TMS 402-22: the checks follow The Masonry Society's published handout on that edition's changes and its public draft. The published text was not compared. Compare what governs with it." });

  const designed = designMasonryWall({ ...(units ? { units } : {}), settings, laid, openings, heightMm, code, start: ends.start, end: ends.end, ...(footing === undefined ? {} : { footing }), ...(footings.length ? { footings } : {}), ...(below === undefined ? {} : { below }), ...(over ? { above: over } : {}), junctions });
  const design = designed.rows;
  // Everything the drawing and the checks come from: this wall, what it meets, what is under it and what is over it.
  const topMm = levelMm(elements, wall) + h.topMm;
  const digest = inputDigest([
    unmarked(l), { ...settings.design, acceptedFor: undefined, acceptedDespite: undefined }, dir.l, heightMm, wall.thickness, topMm, openings, ends.start, ends.end, ends.tees.map(({ otherId, atMm, masonry }) => ({ otherId, atMm, masonry })), code.ok ? code.record.edition : code.state,
    support.state, neighbourWords(elements, l.supportId, local, topMm - heightMm), neighbourWords(elements, l.aboveId, local, topMm),
    ...(shaped ? [shaped.shape, (l.steps ?? []).map((s) => neighbourWords(elements, s.supportId, local, topMm - heightMm))] : []),
    // Only where they are used, so a wall without them keeps its digest.
    ...(laid.joints.length ? [laid.joints.map((j) => [j.key, j.widthIn])] : []), ...(ends.tees.some((t) => t.tied || t.isolated !== undefined) ? [ends.tees.map((t) => [t.otherId, t.tied ?? null, t.isolated ?? null])] : []),
    // Only where the design reads them, so a wall that doesn't keeps its acceptance.
    ...(typeof footing === "object" ? [footing.thicknessMm, footing.stepped, footing.rods, ...(footing.stepped ? [footing.depths] : [])] : []), ...(footings.length ? [footings] : []), ...(typeof below === "object" ? [below] : []), ...(over ? [over] : []), ...(Object.keys(junctions).length ? [junctions] : []),
  ]);
  const accepted = settings.design?.acceptedFor;
  const choice = !accepted ? "none" : accepted === digest ? "current" : "stale";
  if (choice === "stale") findings.push({ code: "choice-stale", severity: "warning", message: `The masonry of wall ${wall.id} was accepted for other loads or geometry. Check it again.` });
  for (const row of design) {
    if (row.status === "over") findings.push({ code: "design-over", severity: "error", subject: row.target, message: `${row.target} does not meet a check: ${row.why}.` });
    else if (row.status === "not_checked") findings.push({ code: "design-open", severity: "warning", subject: row.target, message: `${row.target} is not fully checked: ${row.why}` });
  }
  if (!settings.design) findings.push({ code: "no-loads", severity: "info", message: `No loads are stated for wall ${wall.id}'s masonry, so its strength is not checked.` });
  const openItems = designed.items.filter((i) => i.status === "open");
  if (settings.design && openItems.length) findings.push({ code: "design-separate", severity: "warning", subject: "separately", message: `Not worked out here, and nobody says where it is: ${openItems.map((i) => i.label.toLowerCase()).join("; ")}.` });
  const unresolved = [
    ...findings.filter((f) => (f.severity === "error" && f.code !== "design-over") || f.incomplete === true || OPEN_CODES.has(f.code)).map((f) => f.message),
    ...design.filter((r) => r.status !== "ok").map((r) => `${r.target}: ${r.why}`), ...(settings.design ? [] : ["No loads are stated"]), ...openItems.map((i) => `${i.label}: ${i.why}`),
  ];
  const despite = settings.design?.acceptedDespite ?? null;
  if (choice === "current" && unresolved.length) findings.push({ code: "accepted-open", severity: "warning", message: `Accepted with ${unresolved.length} items open. Reason given: ${despite ?? "none"}` });
  const neighbours = ends.met.flatMap((id) => [id, ...(masonryWallIndex(elements).get(id) ?? []).map((e) => e.id)]);
  // A bent bar's leg has to stay in the other wall's masonry, so that wall's openings count too.
  for (const e of [ends.start, ends.end]) if (e.kind === "stop" && e.tie) neighbours.push(...openingsOf(elements, wallAt(elements, e.otherId) ?? wall).map((o) => o.id));
  const quantities = quantitiesOf(laid, settings);
  const arching = laid.lintels.map((p) => readArching({
    lintel: { openingId: p.openingId, clearIn: p.clearIn, bearingIn: p.bearingIn, span: [inch(p.u0), inch(p.u1)], topIn: inch(p.z1) }, bond: l.bond, face: [inch(laid.startMm), inch(laid.endMm)], heightIn: inch(heightMm), shape: shaped?.shape, facePsf: quantities.facePsf, say: (n) => fineLengthText(n * 25.4, units ?? "imperial"),
    holes: openings.map((o) => ({ id: o.id, span: [inch(o.centerMm - o.widthMm / 2), inch(o.centerMm + o.widthMm / 2)] as const, z: [inch(o.sillMm), inch(o.sillMm + o.heightMm)] as const })), joints: laid.joints.map((j) => [inch(j.u0), inch(j.u1)] as const),
  }));
  return {
    ...base, ...laid, findings, complete: isComplete(findings.filter((f) => f.code !== "design-over")), design, items: designed.items, engineering: designed.engineering === "complete" && unresolved.length ? "open" : designed.engineering, unresolved, despite,
    veneer, jointAdvice, arching, support: { id: support.id, state: support.state, why: support.why }, quantities, choice, digest, openings, baseMm: h.baseMm, lengthMm: dir.l, toPlan,
    dependsOn: [...new Set([...base.dependsOn, ...openings.map((o) => o.id), ...neighbours, ...(l.supportId ? [l.supportId] : []), ...(l.steps ?? []).flatMap((s) => (s.supportId ? [s.supportId] : [])), ...support.ids, ...[footing, ...footings.map((f) => f.footing)].flatMap((f) => (typeof f === "object" ? f.rods.map((b) => b.id) : [])), ...[...(typeof below === "object" && l.supportId ? [l.supportId] : []), ...(over && l.aboveId ? [l.aboveId] : [])].flatMap((id) => (masonryWallIndex(elements).get(id) ?? []).map((e) => e.id)), ...(l.aboveId ? [l.aboveId, ...openingsOf(elements, wallAt(elements, l.aboveId) ?? wall).map((o) => o.id)] : [])])].filter((id) => id !== el.id),
  };
}

const IN = 25.4;
/** What the wall is made of as boxes in its own frame: shells and webs, grout, and bars. */
export function masonrySolids(read: MasonryWallRead): { readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number; readonly key: string; readonly part: "unit" | "grout" | "bar" | "veneer"; /** A raked top: z1 is its height at `at`. */ readonly tilt1?: { readonly at: Vec2; readonly rise: Vec2 } }[] {
  const l = read.settings.layout;
  if (!l) return [];
  const [shell, web] = [l.unit.faceShellIn * IN, l.unit.webIn * IN];
  const at = (u0: number, u1: number, v0: number, v1: number): Vec2[] => [read.toPlan(u0, v0), read.toPlan(u1, v0), read.toPlan(u1, v1), read.toPlan(u0, v1)];
  const out: { outline: Vec2[]; z0: number; z1: number; key: string; part: "unit" | "grout" | "bar" | "veneer"; tilt1?: { at: Vec2; rise: Vec2 } }[] = [];
  const put = (key: string, part: "unit" | "grout" | "bar" | "veneer", u0: number, u1: number, v0: number, v1: number, z0: number, z1: number) => out.push({ key, part, outline: at(u0, u1, v0, v1), z0: read.baseMm + z0, z1: read.baseMm + z1 });
  // Under a raked top, one block for each straight length of it.
  const x0 = read.toPlan(0, 0), x1 = read.toPlan(1, 0);
  const raked = (b: MasonryPiece, u0: number, u1: number, v0: number, v1: number) => {
    for (const [i, [e, ze]] of (b.rake ?? []).entries()) {
      const [s, zs] = b.rake?.[i - 1] ?? [e, ze];
      const [from, to] = [Math.max(s, u0), Math.min(e, u1)];
      if (to - from < 0.1) continue;
      const slope = (ze - zs) / (e - s);
      out.push({ key: b.key, part: "unit", outline: at(from, to, v0, v1), z0: read.baseMm + b.z0, z1: read.baseMm + zs + slope * (from - s), ...(Math.abs(ze - zs) > 0.01 ? { tilt1: { at: read.toPlan(from, 0), rise: { x: (x1.x - x0.x) * slope, y: (x1.y - x0.y) * slope } } } : {}) });
    }
  };
  for (const b of read.units) {
    if (b.rake) {
      raked(b, b.u0, b.u1, b.v0, b.v0 + shell);
      raked(b, b.u0, b.u1, b.v1 - shell, b.v1);
      const mid = (b.u0 + b.u1) / 2;
      for (const u of b.lengthIn > 12 ? [b.u0, mid - web / 2, b.u1 - web] : [b.u0, b.u1 - web]) raked(b, u, u + web, b.v0 + shell, b.v1 - shell);
      continue;
    }
    if (b.kind === "precast_lintel") { put(b.key, "unit", b.u0, b.u1, b.v0, b.v1, b.z0, b.z1); continue; }
    put(b.key, "unit", b.u0, b.u1, b.v0, b.v0 + shell, b.z0, b.z1);
    put(b.key, "unit", b.u0, b.u1, b.v1 - shell, b.v1, b.z0, b.z1);
    if (b.trough) continue;
    const mid = (b.u0 + b.u1) / 2;
    for (const u of b.lengthIn > 12 ? [b.u0, mid - web / 2, b.u1 - web] : [b.u0, b.u1 - web]) put(b.key, "unit", u, u + web, b.v0 + shell, b.v1 - shell, b.z0, b.z1);
  }
  for (const p of read.parts) put(p.key, "bar", p.u0, p.u1, p.v0, p.v1, p.z0, p.z1);
  for (const p of [...(read.veneer?.units ?? []), ...(read.veneer?.ties ?? []), ...(read.veneer?.flashing ?? [])]) put(p.key, "veneer", p.u0, p.u1, p.v0, p.v1, p.z0, p.z1);
  for (const g of read.grout) put(g.key, "grout", g.u0, g.u1, g.v0, g.v1, g.z0, g.z1);
  for (const b of read.bars) for (const x of [b, ...(b.legs ?? [])]) put(b.key, "bar", x.u0, x.u1, x.v0, x.v1, x.z0, x.z1);
  return out;
}
