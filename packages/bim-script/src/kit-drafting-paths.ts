import { elementsOfKind, lengthLabelText, paperTextWidth, unitSystemOf, type LengthLabel, type ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { DraftArcSpec, DraftCircleSpec, DraftGroupSpec, DraftLineSpec, DraftNoteSpec, DraftPoint, DraftRegionSpec, DraftStyleSpec } from "./kit-drafting";
import {
  PathGeometryError,
  atWidth,
  circlePolygon,
  cornerTails,
  endTurn,
  filletPath,
  pointsAlong,
  type HookSide,
  type Seg,
  type V2,
} from "./path-geometry";
import { resolveDrawingOwner } from "./sheet-reference";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { onWorking } from "./working";

/**
 * Trade-neutral path drafting for detail views: a polyline with rounded bends, turned ends, drawn at a width, repeated;
 * dots distributed along a path; a region beneath a path; an elevation marker; an inspector for detail groups. Each
 * draws ordinary native items (lines, arcs, regions, notes) in one detail group. Geometry comes only from the
 * arguments; how it looks comes only from `style` (or the item's own weight, pattern, fill). No default radius,
 * width, spacing, size or wording is supplied: a missing one is refused in words.
 */

/** The existing `drafting.*` functions this module composes. Passed in so this file never imports the kit it extends. */
export interface DraftingEmit {
  line(ctx: ScriptContext, spec: DraftLineSpec): string;
  arc(ctx: ScriptContext, spec: DraftArcSpec): string;
  circle(ctx: ScriptContext, spec: DraftCircleSpec): string;
  region(ctx: ScriptContext, spec: DraftRegionSpec): string;
  note(ctx: ScriptContext, spec: DraftNoteSpec): string;
  group(ctx: ScriptContext, spec: DraftGroupSpec): void;
}

type Appearance = Omit<DraftStyleSpec, "group">;

/** A turn at the end of an open path: an arc of `angleDeg` at `bendRadius`, then a straight `extension`. All stated. */
export interface DraftTurnSpec {
  readonly angleDeg: number;
  readonly bendRadius: Measure;
  readonly extension: Measure;
  /** The side of the path's direction of travel the turn bends toward. */
  readonly side: "left" | "right";
}

/** Copies at a regular spacing in a direction. */
export interface DraftRepeatSpec {
  readonly count: number;
  readonly spacing: Measure;
  /** Degrees counter-clockwise from +x. */
  readonly directionDeg: number;
}

export interface DraftPathSpec extends Appearance {
  readonly view: string;
  /** The path's points, in order. A closed path lists its points counter-clockwise. */
  readonly points: readonly DraftPoint[];
  readonly closed?: boolean;
  /** Centreline radius at each bend: one length for every bend or one per bent vertex (all the vertices of a closed path, the interior ones of an open path). `units.mm(0)` is a sharp corner. Required wherever the path bends. */
  readonly bendRadius?: Measure | readonly Measure[];
  /** Draw the path at this width (both edges, capped at open ends) instead of as a single line. */
  readonly width?: Measure;
  readonly startTurn?: DraftTurnSpec;
  readonly endTurn?: DraftTurnSpec;
  /** A closed path only: two straight tails into the core at one vertex. */
  readonly cornerTails?: { readonly vertex: number; readonly angleDeg: number; readonly extension: Measure; readonly separation?: Measure };
  readonly repeat?: DraftRepeatSpec;
  /** Items of one group select, move and copy together. Default: a new group for this call. */
  readonly group?: string;
  readonly id?: string;
}

export interface DraftArraySpec {
  /** A number of dots spread end to end. */
  readonly count?: number;
  /** Or one every `spacing` along the path from the `align` end. Give count or spacing, not both. */
  readonly spacing?: Measure;
  readonly align?: "start" | "center" | "end";
}

export interface DraftDistributeSpec extends Appearance, DraftArraySpec {
  readonly view: string;
  /** The path the dots follow: two or more points. Spacing is measured along it. */
  readonly path: readonly DraftPoint[];
  /** The dot's size as drawn. State it: a dot is a symbol and is not scaled from anything else. */
  readonly diameter: Measure;
  readonly sides?: number;
  readonly group?: string;
  readonly id?: string;
}

export interface DraftRegionBelowSpec extends Appearance {
  readonly view: string;
  /** The line the region lies beneath, left to right. */
  readonly path: readonly DraftPoint[];
  /** How far below the path's lowest point the region reaches. */
  readonly depth: Measure;
  readonly hatch?: NonNullable<DraftRegionSpec["hatch"]>;
  readonly fillColour?: string;
  readonly boundary?: boolean;
  readonly group?: string;
  readonly id?: string;
}

export interface DraftElevationMarkerSpec extends Appearance {
  readonly view: string;
  /** The point on the level the marker points to. Its position says nothing about the elevation. */
  readonly at: DraftPoint;
  /** The elevation stated, as a length. Give this or `level`, never both and never neither. */
  readonly elevation?: Measure;
  /** Or a model level, by id or name: its elevation is read from the model. */
  readonly level?: string;
  /** Text before the elevation (`T.O. CONC.`, `F.F.`). No wording is supplied. */
  readonly label?: string;
  readonly glyph: "triangle" | "target";
  readonly side?: "left" | "right";
  /** A reference line from `at` toward `side`, in the view's model length. */
  readonly lineLength?: Measure;
  /** The glyph's size on the sheet. */
  readonly size: Measure;
  /** Text height on the sheet. */
  readonly textHeight: Measure;
  readonly group?: string;
  readonly id?: string;
}

const ITEM_KEYS = {
  view: true, id: true, group: true, style: true, lineStyle: true, weight: true, pattern: true, tone: true, colour: true, category: true,
} as const;
const PATH_KEYS = knownOptionKeys<DraftPathSpec>({
  ...ITEM_KEYS, points: true, closed: true, bendRadius: true, width: true, startTurn: true, endTurn: true, cornerTails: true, repeat: true,
});
const TURN_KEYS = knownOptionKeys<DraftTurnSpec>({ angleDeg: true, bendRadius: true, extension: true, side: true });
const TAIL_KEYS = knownOptionKeys<NonNullable<DraftPathSpec["cornerTails"]>>({ vertex: true, angleDeg: true, extension: true, separation: true });
const REPEAT_KEYS = knownOptionKeys<DraftRepeatSpec>({ count: true, spacing: true, directionDeg: true });
const DISTRIBUTE_KEYS = knownOptionKeys<DraftDistributeSpec>({ ...ITEM_KEYS, path: true, diameter: true, sides: true, count: true, spacing: true, align: true });
const BELOW_KEYS = knownOptionKeys<DraftRegionBelowSpec>({ ...ITEM_KEYS, path: true, depth: true, hatch: true, fillColour: true, boundary: true });
const MARKER_KEYS = knownOptionKeys<DraftElevationMarkerSpec>({
  ...ITEM_KEYS, at: true, elevation: true, level: true, label: true, glyph: true, side: true, lineLength: true, size: true, textHeight: true,
});

export interface DraftPlaced {
  readonly group: string;
  readonly items: readonly string[];
}

export interface DraftGroupInfo {
  readonly group: string;
  readonly items: number;
  readonly kinds: Readonly<Record<string, number>>;
  readonly min: { readonly x: Measure; readonly y: Measure };
  readonly max: { readonly x: Measure; readonly y: Measure };
}

const mm = (v: number): Measure => measure("length", Math.round(v * 1000) / 1000, "mm");
const toMm = (m: Measure, what: string): number => {
  if (m.kind !== "length") throw new ScriptRunError(`${what} is a length; got ${m.kind}.`);
  refuseExtraUnit(m, what);
  return measureIn(m, "mm");
};
const pointMm = (p: DraftPoint, what: string): V2 => ({ x: toMm(p.x, `${what}.x`), y: toMm(p.y, `${what}.y`) });
const pt = (p: V2): DraftPoint => ({ x: mm(p.x), y: mm(p.y) });
const refuse = (caller: string, e: unknown): never => {
  if (e instanceof PathGeometryError) throw new ScriptRunError(`${caller}: ${e.message}`);
  throw e;
};

function appearance(spec: Appearance): Appearance {
  return { ...(spec.style ? { style: spec.style } : {}), ...(spec.lineStyle ? { lineStyle: spec.lineStyle } : {}), ...(spec.weight ? { weight: spec.weight } : {}), ...(spec.pattern ? { pattern: spec.pattern } : {}), ...(spec.tone ? { tone: spec.tone } : {}), ...(spec.colour ? { colour: spec.colour } : {}), ...(spec.category ? { category: spec.category } : {}) };
}

function emitSegments(d: DraftingEmit, ctx: ScriptContext, view: string, segs: readonly Seg[], look: Appearance, group: string, base: string, items: string[], offset: V2): void {
  const at = (p: V2): DraftPoint => pt({ x: p.x + offset.x, y: p.y + offset.y });
  for (const s of segs) {
    const id = `${base}-${items.length}`;
    if (s.kind === "line") d.line(ctx, { view, from: at(s.a), to: at(s.b), ...look, group, id });
    else d.arc(ctx, { view, center: at(s.center), start: at(s.start), end: at(s.end), clockwise: !s.ccw, ...look, group, id });
    items.push(id);
  }
}

function repeatOffsets(repeat: DraftRepeatSpec | undefined, caller: string): V2[] {
  if (!repeat) return [{ x: 0, y: 0 }];
  if (!Number.isInteger(repeat.count) || repeat.count < 1) throw new ScriptRunError(`${caller}: repeat.count must be a whole number of at least 1.`);
  const s = toMm(repeat.spacing, `${caller} repeat.spacing`);
  if (!(s > 0)) throw new ScriptRunError(`${caller}: repeat.spacing must be more than zero.`);
  if (!Number.isFinite(repeat.directionDeg)) throw new ScriptRunError(`${caller}: repeat.directionDeg is a number of degrees.`);
  const r = (repeat.directionDeg * Math.PI) / 180;
  return Array.from({ length: repeat.count }, (_, k) => ({ x: k * s * Math.cos(r), y: k * s * Math.sin(r) }));
}

function turnOf(t: DraftTurnSpec | undefined, which: string, caller: string): { angle: number; radius: number; extension: number; side: HookSide } | undefined {
  if (!t) return undefined;
  for (const f of ["angleDeg", "bendRadius", "extension", "side"] as const) {
    if (t[f] === undefined) throw new ScriptRunError(`${caller}: ${which} needs ${f}. A turn's angle, bend radius, tail and side are never assumed.`);
  }
  if (t.side !== "left" && t.side !== "right") throw new ScriptRunError(`${caller}: ${which}.side is "left" or "right".`);
  return { angle: t.angleDeg, radius: toMm(t.bendRadius, `${caller} ${which}.bendRadius`), extension: toMm(t.extension, `${caller} ${which}.extension`), side: t.side };
}

const signedArea = (p: readonly V2[]): number => p.reduce((a, q, i) => a + (q.x * (p[(i + 1) % p.length] as V2).y - (p[(i + 1) % p.length] as V2).x * q.y), 0) / 2;

/**
 * A path as native lines and arcs: through `points`, bent at a stated radius, optionally turned at its ends, drawn at a
 * width, closed, repeated. Returns the group and its item ids.
 */
export function drawPath(d: DraftingEmit, ctx: ScriptContext, spec: DraftPathSpec, caller = "drafting.path"): DraftPlaced {
  assertKnownOptions(spec, PATH_KEYS, caller);
  if (spec.startTurn) assertKnownOptions(spec.startTurn, TURN_KEYS, `${caller}.startTurn`);
  if (spec.endTurn) assertKnownOptions(spec.endTurn, TURN_KEYS, `${caller}.endTurn`);
  if (spec.cornerTails) assertKnownOptions(spec.cornerTails, TAIL_KEYS, `${caller}.cornerTails`);
  if (spec.repeat) assertKnownOptions(spec.repeat, REPEAT_KEYS, `${caller}.repeat`);
  const closed = spec.closed === true;
  const pts = spec.points.map((p, i) => pointMm(p, `${caller} points[${i}]`));
  if (pts.length < (closed ? 3 : 2)) throw new ScriptRunError(`${caller}: ${closed ? "a closed path needs at least three points" : "a path needs at least two points"}.`);
  const bends = closed ? pts.length : pts.length - 2;
  let radii: number[] = [];
  if (bends > 0) {
    if (spec.bendRadius === undefined) throw new ScriptRunError(`${caller}: this path bends at ${bends} vertex${bends === 1 ? "" : "es"}; state bendRadius (the centreline radius, as a length; units.mm(0) for a sharp corner). No bend radius is assumed.`);
    radii = Array.isArray(spec.bendRadius) ? (spec.bendRadius as readonly Measure[]).map((r, i) => toMm(r, `${caller} bendRadius[${i}]`)) : Array.from({ length: bends }, () => toMm(spec.bendRadius as Measure, `${caller} bendRadius`));
  }
  if (closed && (spec.startTurn || spec.endTurn)) throw new ScriptRunError(`${caller}: a closed path has no ends to turn; use cornerTails.`);
  if (!closed && spec.cornerTails) throw new ScriptRunError(`${caller}: cornerTails belong to a closed path.`);
  const offsets = repeatOffsets(spec.repeat, caller);
  const group = spec.group ?? ctx.id("path");
  const base = spec.id ?? `${group}-p`;
  const items: string[] = [];
  try {
    let segs = filletPath(pts, radii, closed, caller);
    const start = turnOf(spec.startTurn, "startTurn", caller);
    const end = turnOf(spec.endTurn, "endTurn", caller);
    if (start) {
      const p0 = pts[0] as V2;
      const p1 = pts[1] as V2;
      const turn = endTurn(p0, { x: p0.x - p1.x, y: p0.y - p1.y }, start.side, start.angle, start.radius, start.extension, `${caller} startTurn`);
      const rev = [...turn].reverse().map((s): Seg => (s.kind === "line" ? { kind: "line", a: s.b, b: s.a } : { ...s, start: s.end, end: s.start, ccw: !s.ccw }));
      segs = [...rev, ...segs];
    }
    if (end) {
      const pn = pts[pts.length - 1] as V2;
      const pm = pts[pts.length - 2] as V2;
      segs = [...segs, ...endTurn(pn, { x: pn.x - pm.x, y: pn.y - pm.y }, end.side, end.angle, end.radius, end.extension, `${caller} endTurn`)];
    }
    if (spec.width !== undefined) segs = atWidth(segs, toMm(spec.width, `${caller} width`), closed, caller);
    if (spec.cornerTails) {
      if (!(signedArea(pts) > 0)) throw new ScriptRunError(`${caller}: cornerTails need the points listed counter-clockwise.`);
      const c = spec.cornerTails;
      if (!Number.isInteger(c.vertex) || c.vertex < 0 || c.vertex >= pts.length) throw new ScriptRunError(`${caller}: cornerTails.vertex is the index of one of the ${pts.length} points.`);
      if (c.angleDeg === undefined || c.extension === undefined) throw new ScriptRunError(`${caller}: cornerTails need angleDeg and extension; neither is assumed.`);
      segs = [...segs, ...cornerTails(pts, c.vertex, c.angleDeg, toMm(c.extension, `${caller} cornerTails.extension`), c.separation ? toMm(c.separation, `${caller} cornerTails.separation`) : 0, caller)];
    }
    for (const o of offsets) emitSegments(d, ctx, spec.view, segs, appearance(spec), group, base, items, o);
  } catch (e) {
    return refuse(caller, e);
  }
  return { group, items };
}

/** Round dots along a path by count or by spacing (measured along the path), as filled polygon regions that take the style's fill. */
export function distribute(d: DraftingEmit, ctx: ScriptContext, spec: DraftDistributeSpec, caller = "drafting.distribute"): DraftPlaced {
  assertKnownOptions(spec, DISTRIBUTE_KEYS, caller);
  const path = spec.path.map((p, i) => pointMm(p, `${caller} path[${i}]`));
  const group = spec.group ?? ctx.id("dots");
  const items: string[] = [];
  try {
    const placed = pointsAlong(path, { ...(spec.count !== undefined ? { count: spec.count } : {}), ...(spec.spacing ? { spacing: toMm(spec.spacing, `${caller} spacing`) } : {}), ...(spec.align ? { align: spec.align } : {}) }, caller);
    for (const [k, p] of placed.points.entries()) {
      const id = `${spec.id ?? group}-d${k}`;
      const ring = circlePolygon(p, toMm(spec.diameter, `${caller} diameter`) / 2, spec.sides ?? 32);
      d.region(ctx, { view: spec.view, points: ring.map(pt), ...(spec.style ? {} : { hatch: "solid", grey: 0 }), ...appearance(spec), group, id });
      items.push(id);
    }
  } catch (e) {
    return refuse(caller, e);
  }
  return { group, items };
}

/** A region from a line down `depth` below its lowest point: the earth under a grade, the fill under a slab. */
export function regionBelow(d: DraftingEmit, ctx: ScriptContext, spec: DraftRegionBelowSpec, caller = "drafting.regionBelow"): DraftPlaced {
  assertKnownOptions(spec, BELOW_KEYS, caller);
  if (spec.path.length < 2) throw new ScriptRunError(`${caller}: the path needs at least two points.`);
  const g = spec.path.map((p, i) => pointMm(p, `${caller} path[${i}]`));
  const depth = toMm(spec.depth, `${caller} depth`);
  if (!(depth > 0)) throw new ScriptRunError(`${caller}: depth must be more than zero.`);
  for (let i = 1; i < g.length; i++) if ((g[i] as V2).x < (g[i - 1] as V2).x - 1e-6) throw new ScriptRunError(`${caller}: the path's points run left to right.`);
  const floor = Math.min(...g.map((p) => p.y)) - depth;
  const first = g[0] as V2;
  const last = g[g.length - 1] as V2;
  const group = spec.group ?? ctx.id("region");
  const id = spec.id ?? `${group}-r`;
  d.region(ctx, { view: spec.view, points: [...g, { x: last.x, y: floor }, { x: first.x, y: floor }].map(pt), ...(spec.hatch ? { hatch: spec.hatch } : {}), ...(spec.fillColour !== undefined ? { fillColour: spec.fillColour } : {}), ...(spec.boundary !== undefined ? { boundary: spec.boundary } : {}), ...appearance(spec), group, id });
  return { group, items: [id] };
}

function levelElevation(model: ModelState, ref: string, caller: string): number {
  const levels: Array<{ readonly id: string; readonly name: string; readonly elevationMm: number }> = [];
  for (const e of elementsOfKind(model.elements, "level")) levels.push(e);
  const hit = levels.find((l) => l.id === ref) ?? levels.find((l) => l.name.toLowerCase() === ref.toLowerCase());
  if (!hit) throw new ScriptRunError(`${caller}: no level "${ref}". Levels: ${levels.map((l) => l.name).join(", ") || "none"}.`);
  return hit.elevationMm;
}

/**
 * An elevation marker: a glyph at a point, an optional reference line, and a note with the elevation. The elevation is
 * the stated length or a named model level's, never read from where the marker sits.
 */
export function elevationMarker(d: DraftingEmit, ctx: ScriptContext, spec: DraftElevationMarkerSpec, caller = "drafting.elevationMarker"): DraftPlaced {
  assertKnownOptions(spec, MARKER_KEYS, caller);
  if ((spec.elevation === undefined) === (spec.level === undefined)) throw new ScriptRunError(`${caller}: state the elevation (elevation: units.ft(…)) or name a level (level: "Level 1"), not both and not neither. It is never read from the marker's position.`);
  if (spec.glyph !== "triangle" && spec.glyph !== "target") throw new ScriptRunError(`${caller}: glyph is "triangle" or "target".`);
  const side = spec.side ?? "right";
  if (side !== "left" && side !== "right") throw new ScriptRunError(`${caller}: side is "left" or "right".`);
  const at = pointMm(spec.at, `${caller} at`);
  const { scale, system } = onWorking(ctx, caller, (model) => {
    const owner = resolveDrawingOwner(ctx, model, spec.view, "exact");
    return { scale: owner.kind === "view" ? (owner.props?.scale ?? 16) : 1, system: unitSystemOf(model) };
  });
  const elevationMm = spec.elevation !== undefined ? toMm(spec.elevation, `${caller} elevation`) : onWorking(ctx, caller, (model) => levelElevation(model, spec.level as string, caller));
  const dir = side === "right" ? 1 : -1;
  const sizePaper = toMm(spec.size, `${caller} size`);
  const textPaper = toMm(spec.textHeight, `${caller} textHeight`);
  if (!(sizePaper > 0 && textPaper > 0)) throw new ScriptRunError(`${caller}: size and textHeight must be more than zero.`);
  const s = sizePaper * scale;
  const group = spec.group ?? ctx.id("elev");
  const base = spec.id ?? group;
  const look = appearance(spec);
  const items: string[] = [];
  if (spec.lineLength) {
    const length = toMm(spec.lineLength, `${caller} lineLength`);
    if (!(length > 0)) throw new ScriptRunError(`${caller}: lineLength must be more than zero.`);
    items.push(d.line(ctx, { view: spec.view, from: pt(at), to: pt({ x: at.x + dir * length, y: at.y }), ...look, group, id: `${base}-ref` }));
  }
  if (spec.glyph === "target") {
    items.push(d.circle(ctx, { view: spec.view, center: pt(at), radius: mm(s / 2), ...look, group, id: `${base}-ring` }));
    const quarter = (a0: number, a1: number): V2[] => [at, ...Array.from({ length: 9 }, (_, k) => { const a = ((a0 + ((a1 - a0) * k) / 8) * Math.PI) / 180; return { x: at.x + (s / 2) * Math.cos(a), y: at.y + (s / 2) * Math.sin(a) }; })];
    for (const [k, [a0, a1]] of ([[0, 90], [180, 270]] as const).entries()) items.push(d.region(ctx, { view: spec.view, points: quarter(a0, a1).map(pt), hatch: "solid", grey: 0, boundary: false, group, id: `${base}-q${k}` }));
    items.push(d.line(ctx, { view: spec.view, from: pt({ x: at.x - s * 0.7, y: at.y }), to: pt({ x: at.x + s * 0.7, y: at.y }), ...look, group, id: `${base}-h` }));
    items.push(d.line(ctx, { view: spec.view, from: pt({ x: at.x, y: at.y - s * 0.7 }), to: pt({ x: at.x, y: at.y + s * 0.7 }), ...look, group, id: `${base}-v` }));
  } else {
    const tri: V2[] = [at, { x: at.x - s * 0.5, y: at.y + s * 0.87 }, { x: at.x + s * 0.5, y: at.y + s * 0.87 }, at];
    for (let i = 0; i < 3; i++) items.push(d.line(ctx, { view: spec.view, from: pt(tri[i] as V2), to: pt(tri[i + 1] as V2), ...look, group, id: `${base}-tri${i}` }));
    items.push(d.line(ctx, { view: spec.view, from: pt({ x: at.x - s * 0.9, y: at.y }), to: pt({ x: at.x + s * 0.9, y: at.y }), ...look, group, id: `${base}-tick` }));
  }
  const lengthLabel: LengthLabel = {
    kind: "length", units: system, mm: Math.abs(elevationMm),
    prefix: `${spec.label ? `${spec.label} ` : ""}EL. ${elevationMm < 0 ? "-" : ""}`, suffix: "",
  };
  const text = lengthLabelText(lengthLabel);
  const other = lengthLabelText(lengthLabel, system === "metric" ? "imperial" : "metric");
  const noteWidth = Math.max(paperTextWidth(text, textPaper), paperTextWidth(other, textPaper), 12);
  const gap = s * 0.9 + textPaper * scale * 0.6;
  const left = side === "right" ? at.x + gap : at.x - gap - noteWidth * scale;
  const noteId = d.note(ctx, {
    view: spec.view, at: pt({ x: left, y: at.y + textPaper * scale * 0.9 }), width: mm(noteWidth), textHeight: mm(textPaper),
    paragraphs: [{ runs: [{ text, lengthLabel }], align: side === "right" ? "left" : "right" }],
  });
  d.group(ctx, { view: spec.view, items: [noteId], group });
  items.push(noteId);
  return { group, items };
}

/** The detail groups in a view: item count, shapes and extent of each. Reads only. */
export function groupsOf(ctx: ScriptContext, view: string): readonly DraftGroupInfo[] {
  return onWorking(ctx, "drafting.groups", (model) => {
    const owner = resolveDrawingOwner(ctx, model, view, "exact");
    const byGroup = new Map<string, { items: number; kinds: Record<string, number>; min: V2; max: V2 }>();
    for (const item of elementsOfKind(model.elements, "drawing_item")) {
      if (item.deleted) continue;
      if (item.ownerId !== owner.id || !item.detailGroup) continue;
      const g = byGroup.get(item.detailGroup) ?? { items: 0, kinds: {}, min: { x: Infinity, y: Infinity }, max: { x: -Infinity, y: -Infinity } };
      g.items += 1;
      g.kinds[item.shape] = (g.kinds[item.shape] ?? 0) + 1;
      for (const p of item.points) {
        g.min = { x: Math.min(g.min.x, p.x), y: Math.min(g.min.y, p.y) };
        g.max = { x: Math.max(g.max.x, p.x), y: Math.max(g.max.y, p.y) };
      }
      byGroup.set(item.detailGroup, g);
    }
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, g]) => ({ group, items: g.items, kinds: g.kinds, min: { x: mm(g.min.x), y: mm(g.min.y) }, max: { x: mm(g.max.x), y: mm(g.max.y) } }));
  });
}
