// SPDX-License-Identifier: Apache-2.0
import { clipPolygonToConvex } from "../drawing/polygon-clip";
import { componentBaseMm, storedComponentHeightMm } from "../elements/component-box";
import { levelOf } from "../fields/providers/level-room";
import { componentPlanOutline, distanceToOutline, pointInOutline } from "../geometry";
import { signedArea } from "../propose/perimeter";
import { OutlineGrid } from "../outline-grid";
import { elementsOfKind } from "../store";
import type { BimElement, Component, ElementId, Vec2 } from "../types";

/**
 * Straight runs of casework: pieces that stand end to end on one line, with the same depth, height and base, and
 * their total length. Read from the boxes as placed. Nothing is drawn, created, priced or named after a product.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Pieces this close meet: positions are stored to the whole millimetre, so two exact neighbours can be 1 mm off. */
export const CASEWORK_TOUCH_MM = 2;
/** Two directions this close are one, degrees. */
const SAME_DIRECTION_DEG = 0.1;

export interface CaseworkRunOptions {
  /** Only these pieces. Absent: every piece of casework. */
  readonly elementIds?: readonly string[];
  /** Report a break between two neighbours on one line up to this wide, mm. Default 1000. A wider one is just two places. */
  readonly gapsUpToMm?: number;
}

export interface CaseworkRun {
  readonly levelId: ElementId;
  /** In order along the run. */
  readonly elementIds: readonly ElementId[];
  /** The pieces' widths added up, mm. */
  readonly lengthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  /** Bottom of the pieces above the level, mm: 0 stands on the floor, more hangs above it. */
  readonly baseMm: number;
  /** The way the run goes, degrees counter-clockwise from +x, as its pieces are turned. */
  readonly rotationDeg: number;
  /** The run's two ends on the pieces' centreline. */
  readonly start: Vec2;
  readonly end: Vec2;
}

export interface CaseworkGap {
  readonly after: ElementId;
  readonly before: ElementId;
  readonly gapMm: number;
}

export type CaseworkJointKind =
  /** They meet at an angle. Which one runs through the corner isn't known, so neither run is lengthened. */
  | "corner"
  /** End to end on one line, and turned to face opposite ways. */
  | "opposite_facing"
  /** End to end, and different in depth, height or base, or with fronts that don't line up. */
  | "step"
  /** Their boxes run into each other. Each keeps its full width. */
  | "overlap";

/** Two pieces that meet and aren't counted as one run. */
export interface CaseworkJoint {
  readonly kind: CaseworkJointKind;
  readonly a: ElementId;
  readonly b: ElementId;
  /** What differs, for a `step`. */
  readonly differs: readonly ("depth" | "height" | "base" | "alignment")[];
  /** The angle between them, 0 to 180 degrees. */
  readonly turnDeg: number;
}

export type CaseworkNotMeasured = "no_height" | "no_size" | "no_direction" | "no_level" | "demolished";

export interface CaseworkRuns {
  /** Longest first on each level. */
  readonly runs: readonly CaseworkRun[];
  /** Every run on the floor added up, and every run above it, mm. */
  readonly totals: { readonly onFloorMm: number; readonly aboveFloorMm: number };
  readonly gaps: readonly CaseworkGap[];
  readonly joints: readonly CaseworkJoint[];
  readonly notMeasured: readonly { readonly elementId: ElementId; readonly reason: CaseworkNotMeasured }[];
}

interface Piece {
  readonly el: Component;
  readonly levelId: ElementId;
  readonly deg: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly base: number;
  readonly outline: readonly Vec2[];
}

const tenth = (v: number): number => Math.round(v * 10) / 10;
const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1;
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The angle between two directions, 0 to 180. */
const turnOf = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

function pieceOf(elements: Elements, el: Component): Piece | CaseworkNotMeasured {
  if (el.phaseDemolished !== undefined) return "demolished";
  const level = levelOf(elements, el);
  if (!level) return "no_level";
  if (!Number.isFinite(el.rotationDeg)) return "no_direction";
  if (!(el.size.x > 0 && el.size.y > 0 && Number.isFinite(el.size.x) && Number.isFinite(el.size.y))) return "no_size";
  // Without a height of its own it is drawn at a usual one, which isn't known to be this piece's.
  const height = storedComponentHeightMm(el);
  if (height === null) return "no_height";
  return {
    el, levelId: level.id, deg: ((el.rotationDeg % 360) + 360) % 360, width: el.size.x, depth: el.size.y, height,
    base: componentBaseMm(el), outline: componentPlanOutline(el),
  };
}

/** Where `b`'s centre is from `a`'s, along `a`'s width and across it. */
function offset(a: Piece, b: Piece): { readonly along: number; readonly across: number } {
  const r = (a.deg * Math.PI) / 180;
  const d = { x: b.el.position.x - a.el.position.x, y: b.el.position.y - a.el.position.y };
  return { along: d.x * Math.cos(r) + d.y * Math.sin(r), across: d.y * Math.cos(r) - d.x * Math.sin(r) };
}

const meet = (a: Piece, b: Piece): boolean => {
  const near = (p: Vec2, ring: readonly Vec2[]) => pointInOutline(p, ring) || distanceToOutline(p, ring) <= CASEWORK_TOUCH_MM;
  return a.outline.some((p) => near(p, b.outline)) || b.outline.some((p) => near(p, a.outline)) || overlapArea(a, b) > 0;
};
/** Shared plan area once `b` is taken in by `insetMm`, or grown by a negative one, mm². */
function overlapArea(a: Piece, b: Piece, insetMm = CASEWORK_TOUCH_MM): number {
  const shared = clipPolygonToConvex(a.outline, b.outline, insetMm);
  return shared.length >= 3 ? Math.abs(signedArea(shared)) : 0;
}

export function caseworkRuns(elements: Elements, options: CaseworkRunOptions = {}): CaseworkRuns {
  const gapsUpTo = options.gapsUpToMm ?? 1000;
  if (!(Number.isFinite(gapsUpTo) && gapsUpTo >= 0)) throw new Error("gapsUpToMm must be 0 or more.");
  const notMeasured: { elementId: ElementId; reason: CaseworkNotMeasured }[] = [];
  const pieces: Piece[] = [];
  const selection = options.elementIds ? [...new Set(options.elementIds)].map((id) => {
    const el = elements[id];
    if (el?.kind !== "component" || el.category !== "casework") throw new Error(`"${id}" isn't a piece of casework in this model.`);
    return el;
  }) : elementsOfKind(elements, "component");
  for (const el of selection) {
    if (el.category !== "casework") continue;
    const piece = pieceOf(elements, el);
    if (typeof piece === "string") notMeasured.push({ elementId: el.id, reason: piece });
    else pieces.push(piece);
  }
  pieces.sort((a, b) => byId(a.el.id, b.el.id));

  // Lines: same level, direction, depth, height and base, with centres on one line.
  const lines: Piece[][] = [];
  for (const piece of pieces) {
    const line = lines.find(([first]) => first && first.levelId === piece.levelId && turnOf(first.deg, piece.deg) <= SAME_DIRECTION_DEG
      && same(first.depth, piece.depth) && same(first.height, piece.height) && same(first.base, piece.base)
      && Math.abs(offset(first, piece).across) <= CASEWORK_TOUCH_MM);
    if (line) line.push(piece);
    else lines.push([piece]);
  }

  const runs: CaseworkRun[] = [];
  const gaps: CaseworkGap[] = [];
  const joined = new Set<string>();
  const key = (a: Piece, b: Piece): string => [a.el.id, b.el.id].sort(byId).join("\n");
  for (const line of lines) {
    const [first] = line;
    if (!first) continue;
    const along = line.map((piece) => {
      const at = offset(first, piece).along;
      return { piece, start: at - piece.width / 2, end: at + piece.width / 2 };
    }).sort((a, b) => a.start - b.start || b.end - a.end || byId(a.piece.el.id, b.piece.el.id));
    type Span = (typeof along)[number];
    // A shorter piece inside another can end first. Measure gaps from the farthest
    // edge covered so far, but keep both runs available to join at their own ends.
    let farthest: Span | undefined;
    const open = new Map<Span, Piece[]>();
    for (const next of along) {
      if (farthest) {
        const gap = next.start - farthest.end;
        if (gap > CASEWORK_TOUCH_MM && gap <= gapsUpTo) gaps.push({ after: farthest.piece.el.id, before: next.piece.el.id, gapMm: tenth(gap) });
      }
      if (!farthest || next.end > farthest.end) farthest = next;

      let match: Span | undefined;
      for (const [last, run] of open) {
        const gap = next.start - last.end;
        if (gap > CASEWORK_TOUCH_MM) {
          runs.push(runOf(run));
          open.delete(last);
        } else if (Math.abs(gap) <= CASEWORK_TOUCH_MM && (!match || Math.abs(gap) < Math.abs(next.start - match.end))) {
          match = last;
        }
      }
      const run = match ? open.get(match) : undefined;
      if (match && run) {
        joined.add(key(match.piece, next.piece));
        open.delete(match);
        run.push(next.piece);
        open.set(next, run);
      } else open.set(next, [next.piece]);
    }
    for (const run of open.values()) runs.push(runOf(run));
  }

  const joints: CaseworkJoint[] = [];
  const runIndex = new Map(runs.flatMap((run, i) => run.elementIds.map((id) => [id, i] as const)));
  // One corner for each two runs, at the pieces that share the most face: the next piece along often touches at a point.
  const corners = new Map<string, { readonly joint: CaseworkJoint; readonly contact: number }>();
  // Query within the level, including neighbours just across a cell boundary.
  // Retain id order for deterministic corner ties and signed offsets.
  const byLevel = new Map<ElementId, OutlineGrid<Piece>>();
  for (const piece of pieces) {
    let grid = byLevel.get(piece.levelId);
    if (!grid) {
      grid = new OutlineGrid<Piece>(1000, (outline, p) => pointInOutline(p, outline));
      byLevel.set(piece.levelId, grid);
    }
    grid.add(piece);
  }
  for (const a of pieces) {
    for (const b of byLevel.get(a.levelId)?.candidates(a.outline, CASEWORK_TOUCH_MM) ?? []) {
      if (byId(a.el.id, b.el.id) >= 0 || joined.has(key(a, b))) continue;
      const reach = (Math.hypot(a.width, a.depth) + Math.hypot(b.width, b.depth)) / 2 + CASEWORK_TOUCH_MM;
      if (Math.hypot(a.el.position.x - b.el.position.x, a.el.position.y - b.el.position.y) > reach) continue;
      // An upper over a base doesn't meet it.
      if (Math.min(a.base + a.height, b.base + b.height) - Math.max(a.base, b.base) <= 1 || !meet(a, b)) continue;
      const turnDeg = tenth(turnOf(a.deg, b.deg));
      const joint = (kind: CaseworkJointKind, differs: CaseworkJoint["differs"] = []): void => { joints.push({ kind, a: a.el.id, b: b.el.id, differs, turnDeg }); };
      if (overlapArea(a, b) > 0) { joint("overlap"); continue; }
      const parallel = turnOf(a.deg, b.deg) <= SAME_DIRECTION_DEG;
      const opposite = turnOf(a.deg, b.deg) >= 180 - SAME_DIRECTION_DEG;
      if (!parallel && !opposite) {
        const between = [runIndex.get(a.el.id) ?? -1, runIndex.get(b.el.id) ?? -1].sort((p, q) => p - q).join("-");
        const contact = overlapArea(a, b, -CASEWORK_TOUCH_MM);
        if (contact > (corners.get(between)?.contact ?? -1)) corners.set(between, { joint: { kind: "corner", a: a.el.id, b: b.el.id, differs: [], turnDeg }, contact });
        continue;
      }
      // Side by side along their fronts or backs: two rows, not one line.
      const { along, across } = offset(a, b);
      if (Math.abs(Math.abs(along) - (a.width + b.width) / 2) > CASEWORK_TOUCH_MM || Math.abs(across) >= (a.depth + b.depth) / 2 - CASEWORK_TOUCH_MM) continue;
      if (opposite) { joint("opposite_facing"); continue; }
      joint("step", [
        ...(same(a.depth, b.depth) ? [] : ["depth" as const]), ...(same(a.height, b.height) ? [] : ["height" as const]),
        ...(same(a.base, b.base) ? [] : ["base" as const]), ...(same(a.depth, b.depth) && Math.abs(across) > CASEWORK_TOUCH_MM ? ["alignment" as const] : []),
      ]);
    }
  }

  const total = (on: boolean): number => tenth(runs.filter((r) => (r.baseMm <= 1) === on).reduce((sum, r) => sum + r.lengthMm, 0));
  return {
    runs: runs.sort((a, b) => byId(a.levelId, b.levelId) || b.lengthMm - a.lengthMm || byId(a.elementIds[0] ?? "", b.elementIds[0] ?? "")),
    totals: { onFloorMm: total(true), aboveFloorMm: total(false) },
    gaps: gaps.sort((a, b) => byId(a.after, b.after)),
    joints: [...joints, ...[...corners.values()].map((c) => c.joint)].sort((a, b) => byId(a.a, b.a) || byId(a.b, b.b)),
    notMeasured: notMeasured.sort((a, b) => byId(a.elementId, b.elementId)),
  };
}

function runOf(pieces: readonly Piece[]): CaseworkRun {
  const first = pieces[0];
  const last = pieces.at(-1);
  if (!first || !last) throw new Error("A run needs a piece.");
  const r = (first.deg * Math.PI) / 180;
  const end = (p: Piece, side: number): Vec2 => ({ x: tenth(p.el.position.x + (Math.cos(r) * p.width * side) / 2), y: tenth(p.el.position.y + (Math.sin(r) * p.width * side) / 2) });
  return {
    levelId: first.levelId, elementIds: pieces.map((p) => p.el.id), lengthMm: tenth(pieces.reduce((sum, p) => sum + p.width, 0)),
    depthMm: tenth(first.depth), heightMm: tenth(first.height), baseMm: tenth(first.base), rotationDeg: tenth(first.deg), start: end(first, -1), end: end(last, 1),
  };
}
