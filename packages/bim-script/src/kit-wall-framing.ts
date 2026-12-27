// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import {
  beamPocketValue, cutList, fixtureBackingValue, FRAMING_KEYS, plateSpliceValue, openingOverrideValues, framingSetsByWall, headerOf, lumberOf, otherWallMaterial, planWallFramingSave, planWallFramingUnsave, readFramingSettings, savedFramingPartIds,
  WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, wallFramingOf, type FramingRole, type OpeningOverride,
} from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorkingIfAny } from "./working";

/**
 * structural.frameWall / wallFraming / saveWallFraming / unsaveWallFraming: wood wall framing.
 *
 * A framing set stores only what the engineer states (stud size, spacing, top plates, bearing
 * classification, header size, jacks, per-opening overrides). Its studs, plates, kings, jacks,
 * headers, sills and cripples are worked out from the wall every time they are read, so they
 * follow every edit to the wall and its openings, and stay derived until a person saves them as
 * parts. Nothing here sizes a member or checks strength: the header geometry it reports is the
 * input to struct.wood_beam, which the engineer completes with loads and design values.
 */

export interface WallFramingOpeningOverride {
  /** This opening's header, instead of the wall's ("2-2x12", "4x10"). */
  readonly headerSize?: string;
  readonly jacksPerSide?: number;
  readonly kingsPerSide?: number;
  readonly sillPlies?: number;
  /** Leave this opening unframed: its rough opening stays clear and the framing is reported incomplete (it can't be saved). */
  readonly skip?: boolean;
}

export interface FrameWallSpec {
  /** The wall's element id. */
  readonly wall: string;
  /** Nominal sawn size of studs and plates ("2x4", "2x6"), as the engineer states it. */
  readonly studSize?: string;
  /** Centre to centre. */
  readonly studSpacing?: Measure;
  readonly topPlates?: 1 | 2;
  /** The engineer's classification; never inferred. */
  readonly bearing?: "bearing" | "non_bearing";
  /** The header over every opening unless an opening says otherwise ("2-2x10": two plies of 2x10). */
  readonly headerSize?: string;
  readonly jacksPerSide?: number;
  /** Default 1. */
  readonly kingsPerSide?: number;
  /** Flat sill plates under a window. Default 1. */
  readonly sillPlies?: number;
  /** Which end of the wall the stud layout is counted from. Default `start`. */
  readonly layoutFrom?: "start" | "end";
  /** Per-opening changes, keyed by opening id. Replaces the stored overrides when given; null clears them. */
  readonly openings?: Readonly<Record<string, WallFramingOpeningOverride>> | null;
  /**
   * The through wall's end at a corner: `doubled` (two studs; the default), `three_stud`, or `california` (an end stud
   * and one laid flat on the inside face). A stated detail that leaves nothing for the inside finish is reported.
   */
  readonly cornerDetail?: "doubled" | "three_stud" | "california";
  /** What backs a wall that meets this one's face: `two_stud` (the default), `flat_stud`, or `ladder` (blocks between the studs; state ladderSpacing). */
  readonly teeDetail?: "two_stud" | "flat_stud" | "ladder";
  /** Up the wall between a ladder tee's blocks, centre to centre. */
  readonly ladderSpacing?: Measure;
  /** Where the plates are joined, or null to clear. */
  readonly plateSplices?: WallPlateSplices | null;
  /** Flat blocking between the studs behind something fixed to the wall. Replaces what is stored; null clears it. */
  readonly backing?: readonly WallBackingSpec[] | null;
  /** Where a beam ends in the wall. Replaces what is stored; null clears them. The load it brings is not taken from here: use a stud pack in the gravity path. */
  readonly beamPockets?: readonly WallBeamPocketSpec[] | null;
  /** The framing set's id, for a new one. */
  readonly id?: string;
}

/** Joints in the plates, measured from the wall's start. */
export interface WallPlateSplices {
  /** The least a joint in one top plate may be from a joint in the other, as the engineer states it. Needed for any top plate splice. */
  readonly lap?: Measure;
  readonly lower?: readonly Measure[];
  readonly upper?: readonly Measure[];
  readonly bottom?: readonly Measure[];
}

export interface WallBackingSpec {
  readonly id: string;
  /** From and to, along the wall from its start. Every bay it touches is filled from stud to stud. */
  readonly from: Measure;
  readonly to: Measure;
  /** Its middle, above the wall's base. */
  readonly height: Measure;
  /** Nominal sawn size, laid with its wide face to the room ("2x8"). */
  readonly size: string;
  /** The face it is flush with, looking from the wall's start to its end. */
  readonly side: "left" | "right";
}

export interface WallBeamPocketSpec {
  readonly id: string;
  /** The beam's centre along the wall from its start. */
  readonly at: Measure;
  readonly beamWidth: Measure;
  readonly beamDepth: Measure;
  /** The beam's underside above the wall's base. */
  readonly bearing: Measure;
  /** Studs under it, side by side. */
  readonly plies: number;
}

export interface WallFramingMemberInfo {
  /** Stable: the same member keeps this id through edits to the wall that don't remove it. */
  readonly id: string;
  readonly key: string;
  readonly role: FramingRole;
  readonly size: string;
  readonly length: Measure;
  readonly openingId?: string;
  /** A ply of a built-up header: the whole ("2-2x10"). */
  readonly assembly?: string;
}

export interface WallFramingCutRow {
  readonly size: string;
  readonly role: FramingRole;
  readonly length: Measure;
  /** Pieces to cut: a two-ply header is two. */
  readonly count: number;
}

export interface WallFramingHeaderInfo {
  readonly openingId: string;
  readonly mark: string;
  readonly size: string;
  readonly clearSpan: Measure;
  /**
   * The header's geometry as struct.wood_beam inputs: span (clear span plus one bearing length, half at each end),
   * bearing length (the jacks' thickness), plies, ply thickness and depth. Add the loads, design values and limits.
   */
  readonly woodBeamInputs: { readonly mark: string; readonly material: "sawn_lumber"; readonly plies: number; readonly thickness_in: number; readonly depth_in: number; readonly span_ft: number; readonly bearing_length_in?: number };
}

export interface WallFramingInfo {
  /** The framing set's id. */
  readonly id: string;
  readonly wall: string | null;
  /** Nothing was left out and nothing is in error: only complete framing can be saved. */
  readonly complete: boolean;
  readonly saved: boolean;
  /** Saved, and the wall, its openings, its joins or the settings changed since. */
  readonly stale: boolean;
  /** The set this one duplicates, when another framing set on the same wall frames it. */
  readonly duplicateOf: string | null;
  readonly members: readonly WallFramingMemberInfo[];
  readonly cutList: readonly WallFramingCutRow[];
  readonly headers: readonly WallFramingHeaderInfo[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly openingId?: string }[];
  /** The conventions the layout rests on. */
  readonly assumptions: readonly string[];
}

const FRAME_OPTIONS = knownOptionKeys<FrameWallSpec>({
  wall: true, studSize: true, studSpacing: true, topPlates: true, bearing: true, headerSize: true, jacksPerSide: true, kingsPerSide: true, sillPlies: true, layoutFrom: true, openings: true,
  cornerDetail: true, teeDetail: true, ladderSpacing: true, plateSplices: true, backing: true, beamPockets: true, id: true,
});
const SPLICE_OPTIONS = knownOptionKeys<WallPlateSplices>({ lap: true, lower: true, upper: true, bottom: true });
const BACKING_OPTIONS = knownOptionKeys<WallBackingSpec>({ id: true, from: true, to: true, height: true, size: true, side: true });
const POCKET_OPTIONS = knownOptionKeys<WallBeamPocketSpec>({ id: true, at: true, beamWidth: true, beamDepth: true, bearing: true, plies: true });
const OVERRIDE_OPTIONS = knownOptionKeys<WallFramingOpeningOverride>({ headerSize: true, jacksPerSide: true, kingsPerSide: true, sillPlies: true, skip: true });

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
/** The model's units for lengths in findings, when the script runs on a model. */
export const unitsOf = (ctx: ScriptContext): UnitSystem | undefined => onWorkingIfAny(ctx, (model) => unitSystemOf(model));
const len = (mm: number): Measure => measure("length", mm, "mm");

/** The model the script can see: the working copy when there is one, else the elements it read. */
export function elementsOf(ctx: ScriptContext): Readonly<Record<string, BimElement>> {
  const working = onWorkingIfAny(ctx, (m: ModelState) => m.elements);
  if (working) return working;
  const out: Record<string, BimElement> = {};
  for (const kind of ["wall", "opening", "component", "part", "struct.wood_design_record", "slab", "beam", "level", "determination"]) {
    try {
      for (const el of ctx.model.ofKind(kind)) out[el.id] = el;
    } catch {
      // A kind the script did not read is not there for it.
    }
  }
  return out;
}

export function framingElement(ctx: ScriptContext, call: string, idOrWall: string): BimElement {
  const elements = elementsOf(ctx);
  const el = elements[idOrWall];
  if (el && el.kind === "component" && (el as { classId?: string }).classId === WALL_FRAMING_CLASS) return el;
  if (el?.kind === "wall") {
    const set = framingSetsByWall(elements).get(el.id)?.[0];
    if (set) return set;
    return fail(call, `wall ${el.id} has no framing. Frame it with structural.frameWall first.`);
  }
  return fail(call, `there is no wall framing set or wall ${idOrWall}. Read components and walls in the script's reads.`);
}

function whole(call: string, what: string, v: number | undefined, lo: number, hi: number): number | undefined {
  if (v === undefined) return undefined;
  if (!Number.isInteger(v) || v < lo || v > hi) fail(call, `${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
}

function overridesOf(call: string, raw: Readonly<Record<string, WallFramingOpeningOverride>>): Record<string, OpeningOverride> {
  const out: Record<string, OpeningOverride> = {};
  for (const [id, o] of Object.entries(raw)) {
    assertKnownOptions(o, OVERRIDE_OPTIONS, `${call} openings.${id}`);
    if (o.headerSize !== undefined && !headerOf(o.headerSize)) fail(call, `opening ${id}: header size "${o.headerSize}" is not a sawn size this framing reads (for example 2-2x10).`);
    const jacks = whole(call, `opening ${id} jacksPerSide`, o.jacksPerSide, 0, 4);
    const kings = whole(call, `opening ${id} kingsPerSide`, o.kingsPerSide, 1, 4);
    const sill = whole(call, `opening ${id} sillPlies`, o.sillPlies, 1, 3);
    out[id] = {
      ...(o.headerSize !== undefined ? { headerSize: o.headerSize } : {}),
      ...(jacks !== undefined ? { jacksPerSide: jacks } : {}),
      ...(kings !== undefined ? { kingsPerSide: kings } : {}),
      ...(sill !== undefined ? { sillPlies: sill } : {}),
      ...(o.skip !== undefined ? { skip: o.skip === true } : {}),
    };
  }
  return out;
}

/** The stated details as stored values; a detail left out stays as it is. */
function detailValues(call: string, spec: FrameWallSpec): Record<string, string | number | null> {
  const mm = (m: Measure, what: string): number => {
    if (m?.kind !== "length") fail(call, `${what} is a length such as units.ft(4).`);
    return measureIn(m, "mm");
  };
  const put = (r: { readonly value: string | null } | { readonly refused: string }): string | null => ("refused" in r ? fail(call, `${r.refused}.`) : r.value);
  const out: Record<string, string | number | null> = {};
  if (spec.cornerDetail !== undefined) out[FRAMING_KEYS.cornerDetail] = ["doubled", "three_stud", "california"].includes(spec.cornerDetail) ? spec.cornerDetail : fail(call, 'cornerDetail is "doubled", "three_stud" or "california".');
  if (spec.teeDetail !== undefined) out[FRAMING_KEYS.teeDetail] = ["two_stud", "flat_stud", "ladder"].includes(spec.teeDetail) ? spec.teeDetail : fail(call, 'teeDetail is "two_stud", "flat_stud" or "ladder".');
  if (spec.ladderSpacing !== undefined) {
    const v = mm(spec.ladderSpacing, "ladderSpacing");
    out[FRAMING_KEYS.ladderSpacing] = v > 0 ? Math.round(v * 1000) / 1000 : fail(call, "ladderSpacing must be more than 0.");
  }
  if (spec.plateSplices !== undefined) {
    const s = spec.plateSplices;
    if (s) assertKnownOptions(s, SPLICE_OPTIONS, `${call} plateSplices`);
    if (s && !s.lap && (s.lower?.length || s.upper?.length)) fail(call, "plateSplices.lap is needed with a top plate splice: the least one joint may be from a joint in the other plate.");
    const list = (v: readonly Measure[] | undefined, what: string) => (v ?? []).map((m) => mm(m, `plateSplices.${what}`));
    out[FRAMING_KEYS.splices] = put(plateSpliceValue(s && { ...(s.lap ? { lapMm: mm(s.lap, "plateSplices.lap") } : {}), lower: list(s.lower, "lower"), upper: list(s.upper, "upper"), bottom: list(s.bottom, "bottom") }));
  }
  if (spec.backing !== undefined) out[FRAMING_KEYS.backing] = put(fixtureBackingValue((spec.backing ?? []).map((b) => {
    assertKnownOptions(b, BACKING_OPTIONS, `${call} backing`);
    if (!lumberOf(b.size)) fail(call, `backing ${b.id}: "${b.size}" is not a sawn size this framing reads (for example 2x8).`);
    return { id: b.id, fromMm: mm(b.from, "backing.from"), toMm: mm(b.to, "backing.to"), heightMm: mm(b.height, "backing.height"), size: b.size.replace(/\s/g, "").toLowerCase(), side: b.side };
  })));
  if (spec.beamPockets !== undefined) out[FRAMING_KEYS.pockets] = put(beamPocketValue((spec.beamPockets ?? []).map((p) => {
    assertKnownOptions(p, POCKET_OPTIONS, `${call} beamPockets`);
    return { id: p.id, atMm: mm(p.at, "beamPockets.at"), widthMm: mm(p.beamWidth, "beamPockets.beamWidth"), depthMm: mm(p.beamDepth, "beamPockets.beamDepth"), bearingMm: mm(p.bearing, "beamPockets.bearing"), plies: p.plies };
  })));
  return out;
}

function info(call: string, elements: Readonly<Record<string, BimElement>>, el: BimElement, units: UnitSystem | undefined): WallFramingInfo {
  const read = wallFramingOf(elements, el, units) ?? fail(call, `${el.id} is not a wall framing set.`);
  const headers: WallFramingHeaderInfo[] = [];
  const byOpening = new Map<string, typeof read.members[number][]>();
  for (const m of read.members) if (m.role === "header" && m.openingId) byOpening.set(m.openingId, [...(byOpening.get(m.openingId) ?? []), m]);
  for (const [openingId, plies] of byOpening) {
    const opening = elements[openingId];
    const [p] = plies;
    if (!p) continue;
    const lumber = lumberOf(p.size);
    const width = opening?.kind === "opening" ? opening.width : 0;
    const jacks = read.members.filter((m) => m.role === "jack_stud" && m.openingId === openingId && m.key.includes("-jack-l")).length;
    const bearingMm = jacks * (read.settings.settings.studSize?.thicknessMm ?? 0);
    const mark = opening?.kind === "opening" && opening.mark ? opening.mark : openingId;
    headers.push({
      openingId, mark, size: p.assembly ?? p.size, clearSpan: len(width),
      woodBeamInputs: {
        mark: `${mark} header`, material: "sawn_lumber", plies: plies.length,
        // From the stated lumber, not the drawn box (rounded to 0.1 mm).
        thickness_in: Math.round(((lumber?.thicknessMm ?? p.v1 - p.v0) / 25.4) * 1000) / 1000, depth_in: Math.round(((lumber?.depthMm ?? p.z1 - p.z0) / 25.4) * 1000) / 1000,
        span_ft: Math.round(((width + bearingMm) / 304.8) * 1000) / 1000,
        ...(bearingMm > 0 ? { bearing_length_in: Math.round((bearingMm / 25.4) * 1000) / 1000 } : {}),
      },
    });
  }
  return {
    id: el.id,
    wall: read.wallId,
    complete: read.complete,
    saved: read.saved,
    stale: read.stale,
    duplicateOf: read.duplicateOf,
    members: read.members.map((m) => ({ id: m.id, key: m.key, role: m.role, size: m.size, length: len(m.lengthMm), ...(m.openingId ? { openingId: m.openingId } : {}), ...(m.assembly ? { assembly: m.assembly } : {}) })),
    cutList: cutList(read.members).map((r) => ({ size: r.size, role: r.role, length: len(r.lengthMm), count: r.count })),
    headers,
    findings: read.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ...(f.openingId ? { openingId: f.openingId } : {}) })),
    assumptions: read.assumptions,
  };
}

export const wallFraming = {
  /**
   * Frame a wall, or change its framing: one framing set per wall. Give the engineer's sizes; what is left out
   * stays unset and the framing says what to state. Calling it again for a framed wall changes that set in place
   * (its id stays), so a wall is never framed twice. Returns the framing set's id.
   */
  frameWall(ctx: ScriptContext, spec: FrameWallSpec): string {
    const call = "structural.frameWall";
    assertKnownOptions(spec, FRAME_OPTIONS, call);
    const elements = elementsOf(ctx);
    const wall = elements[spec.wall];
    if (wall?.kind !== "wall") return fail(call, `there is no wall ${spec.wall}. Read walls in the script's reads.`);
    if (spec.studSize !== undefined && !/^\s*2\s*[x×]\s*(3|4|6|8|10|12)\s*$/i.test(spec.studSize)) fail(call, `stud size "${spec.studSize}" is not a sawn size this framing reads (2x3 to 2x12).`);
    if (spec.headerSize !== undefined && !headerOf(spec.headerSize)) fail(call, `header size "${spec.headerSize}" is not a sawn size this framing reads (for example 2-2x10 or 4x10).`);
    if (spec.topPlates !== undefined && spec.topPlates !== 1 && spec.topPlates !== 2) fail(call, "topPlates is 1 or 2.");
    if (spec.bearing !== undefined && spec.bearing !== "bearing" && spec.bearing !== "non_bearing") fail(call, 'bearing is "bearing" or "non_bearing".');
    let spacing: number | undefined;
    if (spec.studSpacing !== undefined) {
      if (spec.studSpacing.kind !== "length") fail(call, "studSpacing is a length such as units.in(16).");
      spacing = measureIn(spec.studSpacing, "mm");
      if (!(spacing > 0) || !Number.isFinite(spacing)) fail(call, "studSpacing must be more than 0.");
    }
    const jacks = whole(call, "jacksPerSide", spec.jacksPerSide, 0, 4);
    const kings = whole(call, "kingsPerSide", spec.kingsPerSide, 1, 4);
    const sill = whole(call, "sillPlies", spec.sillPlies, 1, 3);
    let overrides: Record<string, string | null> | undefined;
    if (spec.openings === null) overrides = openingOverrideValues({}) ?? {};
    else if (spec.openings !== undefined) {
      const parsed = overridesOf(call, spec.openings);
      overrides = openingOverrideValues(parsed) ?? fail(call, `the ${Object.keys(parsed).length} opening overrides don't fit in the framing set's four 400-character override fields. Override fewer openings, or split the wall.`);
    }
    const values: Record<string, string | number | null> = {
      [FRAMING_KEYS.wall]: wall.id,
      ...(spec.studSize !== undefined ? { [FRAMING_KEYS.studSize]: spec.studSize.replace(/\s/g, "").toLowerCase() } : {}),
      ...(spacing !== undefined ? { [FRAMING_KEYS.studSpacing]: Math.round(spacing * 1000) / 1000 } : {}),
      ...(spec.topPlates !== undefined ? { [FRAMING_KEYS.topPlates]: spec.topPlates } : {}),
      ...(spec.bearing !== undefined ? { [FRAMING_KEYS.bearing]: spec.bearing } : {}),
      ...(spec.headerSize !== undefined ? { [FRAMING_KEYS.headerSize]: spec.headerSize.replace(/\s/g, "") } : {}),
      ...(jacks !== undefined ? { [FRAMING_KEYS.jacksPerSide]: jacks } : {}),
      ...(kings !== undefined ? { [FRAMING_KEYS.kingsPerSide]: kings } : {}),
      ...(sill !== undefined ? { [FRAMING_KEYS.sillPlies]: sill } : {}),
      ...(spec.layoutFrom !== undefined ? { [FRAMING_KEYS.layoutFrom]: spec.layoutFrom } : {}),
      ...(overrides ?? {}),
      ...detailValues(call, spec),
    };
    const other = otherWallMaterial(elements, wall.id, "wood");
    if (other) fail(call, `${other.words}.`);
    const existing = framingSetsByWall(elements).get(wall.id)?.[0];
    if (existing) {
      if (spec.id !== undefined && spec.id !== existing.id) fail(call, `wall ${wall.id} is already framed by ${existing.id}. Change that set (leave id out), or delete it first.`);
      ctx.edit({ type: "set_element_values", elementIds: [existing.id], values });
      return existing.id;
    }
    const id = spec.id ?? ctx.id("framing");
    const levelId = wall.placement?.kind === "line" ? wall.placement.levelId : (wall as { readonly levelId?: string }).levelId;
    if (!levelId) return fail(call, `wall ${wall.id} has no level.`);
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) fail(call, `wall ${wall.id} has no length.`);
    ctx.edit({
      type: "create_element",
      elementId: id,
      levelId,
      kind: "component",
      category: WALL_FRAMING_CATEGORY,
      classId: WALL_FRAMING_CLASS,
      placement: { kind: "point", position: { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 }, rotationDeg: (Math.atan2(dy, dx) * 180) / Math.PI },
      size: { widthMm: Math.round(length), depthMm: Math.max(1, Math.round(wall.thickness)) },
      values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** A wall's framing as it is now: members with stable ids, the cut list, header inputs for struct.wood_beam, and findings. Give the framing set's id or the wall's. */
  wallFraming(ctx: ScriptContext, idOrWall: string): WallFramingInfo {
    const el = framingElement(ctx, "structural.wallFraming", idOrWall);
    return info("structural.wallFraming", elementsOf(ctx), el, unitsOf(ctx));
  },

  /**
   * Save the framing as parts: one part per member, keeping its stable id, classed as structural framing. Refused in
   * words for incomplete framing (an error, a skipped or refused opening, a corner or tee not framed) and for a
   * duplicate framing set. Saving again replaces only this set's own parts. Returns the part ids.
   */
  saveWallFraming(ctx: ScriptContext, idOrWall: string): { readonly parts: readonly string[]; readonly replaced: number } {
    const call = "structural.saveWallFraming";
    const el = framingElement(ctx, call, idOrWall);
    const elements = elementsOf(ctx);
    const levelId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : (el as { levelId?: string }).levelId;
    if (!levelId) return fail(call, `${el.id} has no level.`);
    const plan = planWallFramingSave(elements, el, levelId, unitsOf(ctx));
    if (!plan.ok) return fail(call, plan.reason);
    for (const c of plan.commands) ctx.edit(c);
    return { parts: plan.placed, replaced: plan.replaced.length };
  },

  /** Turn saved framing back into derived framing: delete only the parts saved from this set and clear its saved record. */
  unsaveWallFraming(ctx: ScriptContext, idOrWall: string): { readonly deleted: number } {
    const el = framingElement(ctx, "structural.unsaveWallFraming", idOrWall);
    const elements = elementsOf(ctx);
    const deleted = savedFramingPartIds(elements, el.id).length;
    if (!readFramingSettings(el).saved && deleted === 0) return { deleted: 0 };
    for (const c of planWallFramingUnsave(elements, el)) ctx.edit(c);
    return { deleted };
  },
};
