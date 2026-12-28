import { z } from "zod";
import { geometryAt, packElementRecord, fineLengthText, unitSystemOf, type UnitSystem, asElementId, canonicalJson, draftElements, finish, guard, refuse, TrackedReader, type BimElement, type ExecuteResult, type ModelElementBase, type ModelState, type PackCommand } from "@permitzip/bim-kernel";
import { sweptDiskArcs, sweptDiskBends, sweptDiskPathLengthMm, type SweptDiskPath, type PackCommandDef } from "@permitzip/bim-pack/runtime";
import { hasOpeningSize, type SizedPenetration, buildConcreteStructureMesh, regionTopZAt, CONCRETE_REGION_ROLES, PENETRATION_SHAPES, type ConcreteStructureSpec, type RcConstructionJointSpec, type RcPenetrationSpec } from "./concrete";
import {
  concreteStructureRecord,
  constructionJointRecord,
  decodeConcreteStructure,
  decodeConstructionJoint,
  decodePenetration,
  decodeRebarSet,
  isValidConcreteRegion,
  penetrationRecord,
  penetrationsForHost,
  constructionJointsForHost,
  rebarSetRecord,
  rebarSetData,
  rebarSetsInModel,
  RC_ELEMENT_KINDS,
  isRebarSetRecord,
} from "./elements";
import { RC_COMMAND, RC_PARAM } from "./ids";
import { vec3Schema, rebarDimsSchema, rebarFrameSchema, rebarBarOverrideSchema, extraRebarBarSchema, validateBars } from "./rebar-layout";
import { REBAR_LAYERS, REBAR_SHAPE_CODES, REBAR_SURFACES, type RebarSetSpec } from "./shapes";

/**
 * MutinyBIM pack commands (`COMMAND_POINT`) for authoring and editing cast-in-place
 * reinforced concrete structures, construction joints (kickers), penetrations (spigots),
 * and 3D reinforcement bar sets (including greenline/redline structural edits).
 */

const concreteRegionSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    role: z.enum(CONCRETE_REGION_ROLES),
    minXMm: z.number().finite(),
    maxXMm: z.number().finite(),
    minYMm: z.number().finite(),
    maxYMm: z.number().finite(),
    baseZMm: z.number().finite(),
    topZMm: z.number().finite(),
    topSlope: z
      .object({
        axis: z.enum(["x", "y"]),
        startZMm: z.number().finite(),
        endZMm: z.number().finite(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const createConcreteStructureSchema = z
  .object({
    type: z.literal(RC_COMMAND.createConcreteStructure),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(160),
    concreteGrade: z.string().trim().min(1).max(40).default("C40/50"),
    nominalCoverMm: z.number().finite().min(10).max(250).default(55),
    translucent: z.boolean().optional(),
    regions: z.array(concreteRegionSchema).min(1).max(100),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const updateConcreteStructureSchema = z
  .object({
    type: z.literal(RC_COMMAND.updateConcreteStructure),
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(160).optional(),
    concreteGrade: z.string().trim().min(1).max(40).optional(),
    nominalCoverMm: z.number().finite().min(10).max(250).optional(),
    translucent: z.boolean().optional(),
    regions: z.array(concreteRegionSchema).min(1).max(100).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const placeConstructionJointSchema = z
  .object({
    type: z.literal(RC_COMMAND.placeConstructionJoint),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1).max(120),
    hostId: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(40).default("C.J."),
    elevationMm: z.number().finite(),
    baseSlabTopZMm: z.number().finite(),
    regionIds: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const moveConstructionJointSchema = z
  .object({
    type: z.literal(RC_COMMAND.moveConstructionJoint),
    id: z.string().trim().min(1).max(120),
    /** Relative vertical shift in mm (negative = downward, e.g. -50). */
    deltaZMm: z.number().finite().optional(),
    /** Direct target elevation in world mm. */
    elevationMm: z.number().finite().optional(),
    /** Direct target kicker height above `baseSlabTopZMm` in mm (e.g. 150). */
    kickerHeightMm: z.number().finite().min(0).max(2000).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const placePenetrationSchema = z
  .object({
    type: z.literal(RC_COMMAND.placePenetration),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1).max(120),
    hostId: z.string().trim().min(1).max(120),
    regionId: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    shape: z.enum(PENETRATION_SHAPES),
    throughAxis: z.enum(["x", "y"]),
    centerUMm: z.number().finite(),
    centerZMm: z.number().finite(),
    diameterMm: z.number().finite().positive().max(20_000).optional(),
    widthMm: z.number().finite().positive().max(20_000).optional(),
    heightMm: z.number().finite().positive().max(20_000).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const updatePenetrationSchema = z
  .object({
    type: z.literal(RC_COMMAND.updatePenetration),
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(120).optional(),
    shape: z.enum(PENETRATION_SHAPES).optional(),
    centerUMm: z.number().finite().optional(),
    centerZMm: z.number().finite().optional(),
    diameterMm: z.number().finite().positive().max(20_000).optional(),
    widthMm: z.number().finite().positive().max(20_000).optional(),
    heightMm: z.number().finite().positive().max(20_000).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const placeRebarSetSchema = z
  .object({
    type: z.literal(RC_COMMAND.placeRebarSet),
    id: z.string().trim().min(1).max(120),
    levelId: z.string().trim().min(1).max(120),
    hostId: z.string().trim().min(1).max(120).optional(),
    regionId: z.string().trim().min(1).max(80).optional(),
    barMark: z.string().trim().min(1).max(40),
    markRange: z.string().trim().min(1).max(20).optional(),
    shapeCode: z.enum(REBAR_SHAPE_CODES),
    diameterMm: z.number().finite().min(6).max(50),
    steelGrade: z.string().trim().min(1).max(40).default("B500B"),
    barSurface: z.enum(REBAR_SURFACES).default("TEXTURED"),
    layer: z.enum(REBAR_LAYERS),
    coverMm: z.number().finite().min(10).max(250),
    bendRadiusMm: z.number().finite().positive().max(2000).optional(),
    dims: rebarDimsSchema,
    dimsEnd: rebarDimsSchema.optional(),
    frame: rebarFrameSchema,
    count: z.number().int().min(1).max(2000),
    spacingMm: z.number().finite().min(0).max(5000),
    startOffsetMm: z.number().finite().optional(),
    inverted: z.boolean().optional(),
    barOverrides: z.array(rebarBarOverrideSchema).max(500).optional(),
    extraBars: z.array(extraRebarBarSchema).max(500).optional(),
    lapWithMark: z.string().trim().min(1).max(40).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

const pathEditSchema = z.object({
  index: z.number().int().nonnegative(),
  pointsMm: z.array(vec3Schema).min(2).max(2048),
  closed: z.boolean().optional(),
  filletRadiusMm: z.number().finite().positive().max(2000).optional(),
  arcs: z.array(z.object({
    start: z.number().int(), end: z.number().int(), sweepRad: z.number().finite(),
  }).strict()).min(1).max(682).optional(),
}).strict();

export const updateRebarSetSchema = z
  .object({
    type: z.literal(RC_COMMAND.updateRebarSet),
    pathEdits: z.array(pathEditSchema).min(1).max(500).optional(),
    id: z.string().trim().min(1).max(120),
    barMark: z.string().trim().min(1).max(40).optional(),
    markRange: z.string().trim().min(1).max(20).optional(),
    shapeCode: z.enum(REBAR_SHAPE_CODES).optional(),
    diameterMm: z.number().finite().min(6).max(50).optional(),
    steelGrade: z.string().trim().min(1).max(40).optional(),
    barSurface: z.enum(REBAR_SURFACES).optional(),
    layer: z.enum(REBAR_LAYERS).optional(),
    coverMm: z.number().finite().min(10).max(250).optional(),
    bendRadiusMm: z.number().finite().positive().max(2000).optional(),
    dims: rebarDimsSchema.optional(),
    dimsEnd: rebarDimsSchema.optional(),
    frame: rebarFrameSchema.optional(),
    count: z.number().int().min(1).max(2000).optional(),
    spacingMm: z.number().finite().min(0).max(5000).optional(),
    startOffsetMm: z.number().finite().optional(),
    inverted: z.boolean().optional(),
    barOverrides: z.array(rebarBarOverrideSchema).max(500).optional(),
    extraBars: z.array(extraRebarBarSchema).max(500).optional(),
    lapWithMark: z.string().trim().min(1).max(40).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const extendRebarSetSchema = z
  .object({
    type: z.literal(RC_COMMAND.extendRebarSet),
    id: z.string().trim().min(1).max(120),
    count: z.number().int().min(1).max(2000),
    spacingMm: z.number().finite().min(0).max(5000).optional(),
    startOffsetMm: z.number().finite().optional(),
    dimsEnd: rebarDimsSchema.optional(),
    markRange: z.string().trim().min(1).max(20).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const moveRebarBarsSchema = z
  .object({
    type: z.literal(RC_COMMAND.moveRebarBars),
    id: z.string().trim().min(1).max(120),
    moves: z
      .array(
        z
          .object({
            index: z.number().int().min(0).max(5000),
            deltaMm: vec3Schema,
            layer: z.enum(REBAR_LAYERS).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const addRebarBarsSchema = z
  .object({
    type: z.literal(RC_COMMAND.addRebarBars),
    id: z.string().trim().min(1).max(120),
    bars: z.array(extraRebarBarSchema).min(1).max(500),
    lapWithMark: z.string().trim().min(1).max(40).optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

export const invertRebarLayoutSchema = z
  .object({
    type: z.literal(RC_COMMAND.invertRebarLayout),
    id: z.string().trim().min(1).max(120),
    inverted: z.boolean().optional(),
    /** Optional vertical or lateral origin adjustment when inverting around a reference center (mm). */
    originShiftMm: vec3Schema.optional(),
    note: z.string().trim().max(400).optional(),
  })
  .strict();

function levelNameOf(working: Readonly<Record<string, BimElement>>, levelId: string): string {
  const lvl = working[levelId];
  if (lvl?.kind !== "level") refuse("invalid_value", "The level must exist.", [asElementId(levelId)]);
  return lvl.name;
}

function validatePenetrationFits(pen: RcPenetrationSpec, host: ConcreteStructureSpec, units: UnitSystem): asserts pen is SizedPenetration {
  const reg = host.regions.find((r) => r.id === pen.regionId);
  if (!reg) {
    refuse("invalid_value", `Penetration "${pen.id}" references region "${pen.regionId}", which does not exist on concrete structure "${host.id}".`, [asElementId(host.id)]);
  }
  const u0 = pen.throughAxis === "x" ? reg.minYMm : reg.minXMm;
  const u1 = pen.throughAxis === "x" ? reg.maxYMm : reg.maxXMm;
  const z0 = reg.baseZMm;
  const z1 = reg.topSlope ? Math.min(reg.topSlope.startZMm, reg.topSlope.endZMm) : reg.topZMm;
  if (!hasOpeningSize(pen)) {
    refuse("invalid_value", `Penetration "${pen.id}" needs positive ${pen.shape === "circle" ? "diameterMm" : "widthMm and heightMm"}.`);
  }
  const hw = (pen.shape === "circle" ? pen.diameterMm : pen.widthMm) / 2;
  const hh = (pen.shape === "circle" ? pen.diameterMm : pen.heightMm) / 2;
  if (pen.centerUMm - hw <= u0 + 10 || pen.centerUMm + hw >= u1 - 10 || pen.centerZMm - hh <= z0 + 10 || pen.centerZMm + hh >= z1 - 10) {
    refuse(
      "invalid_value",
      `Penetration "${pen.id}" (${pen.shape === "circle" ? `Ø${fineLengthText(hw * 2, units)}` : `${fineLengthText(hw * 2, units)} × ${fineLengthText(hh * 2, units)}`}) exceeds concrete region "${reg.id}" bounds.`,
      [asElementId(host.id)],
    );
  }
}

/** Separate through-tunnels may share a wall but never a surface or volume. */
function openingsIntersect(a: SizedPenetration, b: SizedPenetration): boolean {
  const halfHeight = (p: SizedPenetration) => (p.shape === "circle" ? p.diameterMm : p.heightMm) / 2;
  const dz = Math.abs(a.centerZMm - b.centerZMm);
  if (dz > halfHeight(a) + halfHeight(b)) return false;
  if (a.throughAxis !== b.throughAxis) return true;
  const du = Math.abs(a.centerUMm - b.centerUMm);
  if (a.shape === "rectangle") {
    if (b.shape === "rectangle") return du <= (a.widthMm + b.widthMm) / 2;
    return openingsIntersect(b, a);
  }
  if (b.shape === "circle") return Math.hypot(du, dz) <= halfHeight(a) + halfHeight(b);
  return Math.hypot(Math.max(0, du - b.widthMm / 2), Math.max(0, dz - b.heightMm / 2)) <= halfHeight(a);
}

export function validateHostOpenings(host: ConcreteStructureSpec, pens: readonly RcPenetrationSpec[], units: UnitSystem): void {
  const checked: SizedPenetration[] = [];
  for (const pen of pens) {
    validatePenetrationFits(pen, host, units);
    for (const other of checked) {
      if (pen.regionId === other.regionId && openingsIntersect(pen, other)) {
        refuse("invalid_value", `Penetrations "${pen.id}" and "${other.id}" touch or intersect.`, [asElementId(host.id)]);
      }
    }
    checked.push(pen);
  }
  if (pens.length && !buildConcreteStructureMesh(host, pens).boundsMm) {
    refuse("invalid_value", "The openings cannot be cut into a complete concrete body.", [asElementId(host.id)]);
  }
}

export function planBounds(regions: ConcreteStructureSpec["regions"]) {
  return {
    minXMm: Math.min(...regions.map(r => r.minXMm)),
    maxXMm: Math.max(...regions.map(r => r.maxXMm)),
    minYMm: Math.min(...regions.map(r => r.minYMm)),
    maxYMm: Math.max(...regions.map(r => r.maxYMm)),
  };
}

export function validateJointElevation(joint: RcConstructionJointSpec, host: ConcreteStructureSpec, units: UnitSystem) {
  const selected = new Set(joint.regionIds);
  const regions = selected.size ? host.regions.filter(r => selected.has(r.id)) : host.regions;
  if (selected.size && (regions.length !== joint.regionIds?.length || regions.some(r =>
    joint.elevationMm <= r.baseZMm || joint.elevationMm >= (r.topSlope ? Math.max(r.topSlope.startZMm, r.topSlope.endZMm) : r.topZMm)))) {
    refuse("invalid_value", "Each selected region must exist, be unique and cross the joint plane.", [asElementId(host.id)]);
  }
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const r of regions) {
    if (r.baseZMm < minZ) minZ = r.baseZMm;
    const top = r.topSlope ? Math.max(r.topSlope.startZMm, r.topSlope.endZMm) : r.topZMm;
    if (top > maxZ) maxZ = top;
  }
  if (joint.elevationMm < joint.baseSlabTopZMm) {
    refuse(
      "invalid_value",
      `Construction joint "${joint.id}" elevation (${fineLengthText(joint.elevationMm, units)}) cannot be below base slab top (${fineLengthText(joint.baseSlabTopZMm, units)}).`,
      [asElementId(joint.id)],
    );
  }
  if (joint.elevationMm <= minZ || joint.elevationMm >= maxZ) {
    refuse(
      "invalid_value",
      `Construction joint "${joint.id}" elevation (${fineLengthText(joint.elevationMm, units)}) must lie strictly within host "${host.id}" vertical span (${fineLengthText(minZ, units)} to ${fineLengthText(maxZ, units)}).`,
      [asElementId(host.id)],
    );
  }
  return planBounds(regions);
}

// Volumes sum disjoint prisms. The highest point of a linear roof over
// the common footprint is at one of two opposite corners.
export function validateRegions(regions: ConcreteStructureSpec["regions"]) {
  if (new Set(regions.map(r => r.id)).size !== regions.length) refuse("invalid_value", "Concrete region ids must be unique within a host.");
  for (const [i, r] of regions.entries()) {
    if (!isValidConcreteRegion(r)) refuse("invalid_value", `Concrete region "${r.id}" has non-positive dimensions or top below base.`);
    for (let j = 0; j < i; j++) {
      const q = geometryAt(regions, j);
      const x0 = Math.max(r.minXMm, q.minXMm), x1 = Math.min(r.maxXMm, q.maxXMm);
      const y0 = Math.max(r.minYMm, q.minYMm), y1 = Math.min(r.maxYMm, q.maxYMm);
      if (x1 <= x0 || y1 <= y0) continue;
      const [lower, upper] = r.baseZMm < q.baseZMm ? [r, q] : [q, r];
      if (Math.max(regionTopZAt(lower, x0, y0), regionTopZAt(lower, x1, y1)) > upper.baseZMm) {
        refuse("invalid_value", `Concrete regions "${r.id}" and "${q.id}" overlap. Split them at the shared boundary.`);
      }
    }
  }
}

function execCreateConcrete(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = createConcreteStructureSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.createConcreteStructure}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  validateRegions(d.regions);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  if (working[id]) refuse("invalid_value", `Concrete structure "${d.id}" already exists.`, [id]);
  const spec: ConcreteStructureSpec = {
    id: d.id,
    levelId: d.levelId,
    name: d.name,
    concreteGrade: d.concreteGrade,
    nominalCoverMm: d.nominalCoverMm,
    translucent: d.translucent ?? true,
    regions: d.regions,
    ...(d.note ? { note: d.note } : {}),
  };
  working[id] = concreteStructureRecord(spec, levelNameOf(working, d.levelId), 1);
  return finish(reader, working, [id], [], () => [], { summary: [`Created concrete structure ${d.name} (${d.regions.length} regions).`] });
}

// Rebuild only this kind's authored payload. Preserve scope, provenance and revision history.
function replacePayload(existing: ModelElementBase & { readonly kind: string }, next: BimElement): BimElement {
  if (existing.kind !== next.kind || existing.id !== next.id) {
    refuse("invalid_value", "The replacement does not belong to this element.", [existing.id]);
  }
  return { ...existing, ...next, partition: existing.partition, authoredRev: existing.authoredRev };
}

// A stale diameter change must conflict with another diameter change while
// a note on the same set can still be applied to the latest revision.
function changedFields(existing: BimElement, field: string, next: object) {
  const previous: unknown = Reflect.get(existing, field);
  if (!previous || typeof previous !== "object") refuse("invalid_value", `Missing ${field} on the record being edited.`, [existing.id]);
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])].flatMap((key) => {
    const value = canonicalJson(Reflect.get(next, key) ?? null);
    return canonicalJson(Reflect.get(previous, key) ?? null) === value ? [] : [{ elementId: existing.id, field: field + "." + key, value }];
  });
}

function execUpdateConcrete(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = updateConcreteStructureSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.updateConcreteStructure}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const prev = decodeConcreteStructure(existing);
  if (!existing || !prev) refuse("invalid_value", `Concrete structure "${d.id}" was not found.`, [id]);
  if (d.regions) {
    validateRegions(d.regions);
    for (const { spec } of rebarSetsInModel(working, d.id)) {
      if (spec.regionId && !d.regions.some(r => r.id === spec.regionId)) {
        refuse("invalid_value", `Bar set "${spec.id}" requires region "${spec.regionId}".`, [id]);
      }
    }
  }
  const next: ConcreteStructureSpec = {
    ...prev,
    ...(d.name !== undefined ? { name: d.name } : {}),
    ...(d.concreteGrade !== undefined ? { concreteGrade: d.concreteGrade } : {}),
    ...(d.nominalCoverMm !== undefined ? { nominalCoverMm: d.nominalCoverMm } : {}),
    ...(d.translucent !== undefined ? { translucent: d.translucent } : {}),
    ...(d.regions !== undefined ? { regions: d.regions } : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  const touched = [id];
  const writes = changedFields(existing, "rcSpec", next);
  if (d.regions) {
    const units = unitSystemOf(model);
    const openings = penetrationsForHost(working, next.id);
    validateHostOpenings(next, openings, units);
    // Keep host-dependent spatial queries, revision checks and locks in one edit.
    const refresh = (spec: RcConstructionJointSpec | RcPenetrationSpec, field: "rcJoint" | "rcPenetration", bounds2d: ReturnType<typeof planBounds>) => {
      if (spec.bounds2d && canonicalJson(spec.bounds2d) === canonicalJson(bounds2d)) return;
      const childId = asElementId(spec.id), child = working[childId];
      if (!child) refuse("invalid_value", "The hosted record is missing.", [childId]);
      const revised = { ...spec, bounds2d };
      working[childId] = { ...child, [field]: revised, version: child.version + 1 };
      writes.push(...changedFields(child, field, revised));
      touched.push(childId);
    };
    for (const pen of openings) {
      const region = next.regions.find(r => r.id === pen.regionId);
      if (!region) refuse("invalid_value", "The penetration has no matching host region.", [id]);
      refresh(pen, "rcPenetration", planBounds([region]));
    }
    for (const joint of constructionJointsForHost(working, next.id)) refresh(joint, "rcJoint", validateJointElevation(joint, next, units));
  }
  working[id] = replacePayload(existing, concreteStructureRecord(next, existing.partition?.level, existing.version + 1));
  return finish(reader, working, touched, writes, () => [], { summary: [`Updated concrete structure ${next.name}.`] });
}

function execPlaceJoint(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeConstructionJointSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.placeConstructionJoint}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  if (working[id]) refuse("invalid_value", `Construction joint "${d.id}" already exists.`, [id]);
  const host = decodeConcreteStructure(working[d.hostId]);
  if (!host) refuse("invalid_value", `Host concrete structure "${d.hostId}" was not found.`);
  const joint: RcConstructionJointSpec = {
    id: d.id,
    levelId: d.levelId,
    hostId: d.hostId,
    label: d.label,
    elevationMm: d.elevationMm,
    baseSlabTopZMm: d.baseSlabTopZMm,
    ...(d.regionIds ? { regionIds: d.regionIds } : {}),
    ...(d.note ? { note: d.note } : {}),
  };
  const units = unitSystemOf(model);
  const bounds2d = validateJointElevation(joint, host, units);
  working[id] = constructionJointRecord({ ...joint, bounds2d }, levelNameOf(working, d.levelId), 1);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed construction joint ${joint.label} at ${fineLengthText(joint.elevationMm, units)} (${fineLengthText(joint.elevationMm - joint.baseSlabTopZMm, units)} kicker).`],
  });
}

function execMoveJoint(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = moveConstructionJointSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.moveConstructionJoint}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  if ([d.deltaZMm, d.elevationMm, d.kickerHeightMm].filter(v => v !== undefined).length !== 1) {
    refuse("invalid_value", `Specify deltaZMm, elevationMm, or kickerHeightMm (exactly one) when moving construction joint "${d.id}".`);
  }
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const prev = decodeConstructionJoint(existing);
  if (!existing || !prev) refuse("invalid_value", `Construction joint "${d.id}" was not found.`, [id]);
  const host = decodeConcreteStructure(working[prev.hostId]);
  if (!host) refuse("invalid_value", `Host concrete structure "${prev.hostId}" was not found.`);
  const nextElev =
    d.elevationMm !== undefined
      ? d.elevationMm
      : d.kickerHeightMm !== undefined
        ? prev.baseSlabTopZMm + d.kickerHeightMm
        : d.deltaZMm !== undefined ? prev.elevationMm + d.deltaZMm : refuse("invalid_value", "Missing joint elevation change.");
  const next: RcConstructionJointSpec = {
    ...prev,
    elevationMm: nextElev,
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  const units = unitSystemOf(model);
  validateJointElevation(next, host, units);
  working[id] = replacePayload(existing, constructionJointRecord(next, existing.partition?.level, existing.version + 1));
  const kickerMm = nextElev - next.baseSlabTopZMm;
  return finish(reader, working, [id], changedFields(existing, "rcJoint", next), () => [], {
    summary: [`Moved construction joint ${next.label} from ${fineLengthText(prev.elevationMm, units)} to ${fineLengthText(nextElev, units)} (${fineLengthText(kickerMm, units)} kicker).`],
  });
}

function execPlacePenetration(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placePenetrationSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.placePenetration}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  if (working[id]) refuse("invalid_value", `Penetration "${d.id}" already exists.`, [id]);
  const host = decodeConcreteStructure(working[d.hostId]);
  if (!host) refuse("invalid_value", `Host concrete structure "${d.hostId}" was not found.`);
  const hostReg = host.regions.find((r) => r.id === d.regionId);
  const pen: RcPenetrationSpec = {
    id: d.id,
    levelId: d.levelId,
    hostId: d.hostId,
    regionId: d.regionId,
    name: d.name,
    shape: d.shape,
    throughAxis: d.throughAxis,
    centerUMm: d.centerUMm,
    centerZMm: d.centerZMm,
    ...(d.diameterMm !== undefined ? { diameterMm: d.diameterMm } : {}),
    ...(d.widthMm !== undefined ? { widthMm: d.widthMm } : {}),
    ...(d.heightMm !== undefined ? { heightMm: d.heightMm } : {}),
    ...(hostReg ? { bounds2d: { minXMm: hostReg.minXMm, maxXMm: hostReg.maxXMm, minYMm: hostReg.minYMm, maxYMm: hostReg.maxYMm } } : {}),
    ...(d.note ? { note: d.note } : {}),
  };
  validateHostOpenings(host, [...penetrationsForHost(working, host.id), pen], unitSystemOf(model));
  working[id] = penetrationRecord(pen, levelNameOf(working, d.levelId), 1);
  return finish(reader, working, [id], [], () => [], { summary: [`Placed penetration ${pen.name} in ${host.name} (${pen.regionId}).`] });
}

function execUpdatePenetration(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = updatePenetrationSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.updatePenetration}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const prev = decodePenetration(existing);
  if (!existing || !prev) refuse("invalid_value", `Penetration "${d.id}" was not found.`, [id]);
  const host = decodeConcreteStructure(working[prev.hostId]);
  if (!host) refuse("invalid_value", `Host concrete structure "${prev.hostId}" was not found.`);
  const { diameterMm, widthMm, heightMm, ...base } = prev;
  const shape = d.shape ?? prev.shape;
  const next: RcPenetrationSpec = {
    ...base,
    shape,
    ...(shape === "circle" ? { diameterMm: d.diameterMm ?? diameterMm } : {
      widthMm: d.widthMm ?? widthMm, heightMm: d.heightMm ?? heightMm,
    }),
    ...(d.name !== undefined ? { name: d.name } : {}),
    ...(d.centerUMm !== undefined ? { centerUMm: d.centerUMm } : {}),
    ...(d.centerZMm !== undefined ? { centerZMm: d.centerZMm } : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  validateHostOpenings(host, penetrationsForHost(working, host.id).map(p => p.id === next.id ? next : p), unitSystemOf(model));
  working[id] = replacePayload(existing, penetrationRecord(next, existing.partition?.level, existing.version + 1));
  return finish(reader, working, [id], changedFields(existing, "rcPenetration", next), () => [], { summary: [`Updated penetration ${next.name}.`] });
}

function execPlaceRebarSet(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = placeRebarSetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.placeRebarSet}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  if (working[id]) refuse("invalid_value", `Rebar set "${d.id}" already exists.`, [id]);
  const host = d.hostId ? decodeConcreteStructure(working[d.hostId]) : null;
  if (d.hostId && !host) {
    refuse("invalid_value", `Host concrete structure "${d.hostId}" was not found.`);
  }
  if (d.regionId && !host?.regions.some(r => r.id === d.regionId)) refuse("invalid_value", "The named rebar region must exist on its host.");
  const spec: RebarSetSpec = {
    id: d.id,
    levelId: d.levelId,
    ...(d.hostId ? { hostId: d.hostId } : {}),
    ...(d.regionId ? { regionId: d.regionId } : {}),
    barMark: d.barMark,
    ...(d.markRange ? { markRange: d.markRange } : {}),
    shapeCode: d.shapeCode,
    diameterMm: d.diameterMm,
    steelGrade: d.steelGrade,
    barSurface: d.barSurface,
    layer: d.layer,
    coverMm: d.coverMm,
    ...(d.bendRadiusMm !== undefined ? { bendRadiusMm: d.bendRadiusMm } : {}),
    dims: d.dims,
    ...(d.dimsEnd ? { dimsEnd: d.dimsEnd } : {}),
    frame: d.frame,
    count: d.count,
    spacingMm: d.spacingMm,
    ...(d.startOffsetMm !== undefined ? { startOffsetMm: d.startOffsetMm } : {}),
    ...(d.inverted !== undefined ? { inverted: d.inverted } : {}),
    ...(d.barOverrides ? { barOverrides: d.barOverrides } : {}),
    ...(d.extraBars ? { extraBars: d.extraBars } : {}),
    ...(d.lapWithMark ? { lapWithMark: d.lapWithMark } : {}),
    ...(d.note ? { note: d.note } : {}),
  };
  validateBars(spec);
  working[id] = rebarSetRecord(spec, levelNameOf(working, d.levelId), 1);
  return finish(reader, working, [id], [], () => [], {
    summary: [`Placed ${d.count} B${d.diameterMm} ${d.barMark} (${d.shapeCode}, ${d.layer}).`],
  });
}

// Imported disks are independent paths. The fallback spec describes the first
// one only, so regenerating an array from it would lose the other bars.
const PATH_EDIT_KEYS = new Set(["pathEdits", "diameterMm", "type", "id", "barMark", "markRange", "steelGrade", "barSurface", "layer", "coverMm", "lapWithMark", "note"]);

function checkPath(path: SweptDiskPath, id: BimElement["id"]) {
  const { verts, closed } = sweptDiskBends(path);
  const length = sweptDiskPathLengthMm(path);
  if (!Number.isFinite(length) || length <= 0 || verts.length !== path.pointsMm.length ||
      (closed && verts.length < 3) || (path.arcs && sweptDiskArcs(path).length !== path.arcs.length)) {
    refuse("invalid_value", "Each imported path needs distinct finite stations and valid circular spans.", [id]);
  }
  return length;
}

function editPaths(
  existing: BimElement, spec: RebarSetSpec, original: readonly SweptDiskPath[],
  edits: readonly z.infer<typeof pathEditSchema>[], moves: z.infer<typeof moveRebarBarsSchema>["moves"],
) {
  const paths = original.map(path => ({ ...path, radiusMm: spec.diameterMm / 2 }));
  const replaced = new Set<number>();
  for (const { index, ...curve } of edits) {
    if (!paths[index] || replaced.has(index)) refuse("invalid_value", "Each path edit needs a unique index within the imported set.", [existing.id]);
    paths[index] = { ...curve, radiusMm: spec.diameterMm / 2 };
    replaced.add(index);
  }
  const layers = new Map<number, RebarSetSpec["layer"]>();
  for (const move of moves) {
    const path = paths[move.index];
    if (!path) refuse("invalid_value", "The selected bar is missing.", [existing.id]);
    const d = move.deltaMm;
    paths[move.index] = { ...path, pointsMm: path.pointsMm.map(p => ({ x: p.x + d.x, y: p.y + d.y, z: p.z + d.z })) };
    if (move.layer) layers.set(move.index, move.layer);
  }
  const importedCuts = paths.map((path, i) => {
    const cut = spec.importedCuts?.[i];
    return [cut?.[0] ?? "", layers.get(i) ?? cut?.[1] ?? null, checkPath(path, existing.id)] as const;
  });
  const first = paths[0];
  if (!first) refuse("invalid_value", "An imported set needs a bar path.", [existing.id]);
  const next: RebarSetSpec = {
    ...spec, importedCuts,
    ...(edits.length ? { shapeCode: "99" } : {}),
    dims: { pointsMm: first.pointsMm, ...(first.closed ? { closed: true } : {}) },
  };
  return { next, paths };
}

function editedRebarSet(existing: BimElement, next: RebarSetSpec, paths?: readonly SweptDiskPath[]): BimElement {
  const prev: object = existing;
  if (!isRebarSetRecord(prev)) refuse("invalid_value", "Expected a reinforcing bar set.", [existing.id]);
  if (prev.importedPaths?.length && !paths) {
    refuse("invalid_value", "Imported paths have no verified distribution. Move bars, change diameter or supply pathEdits.", [existing.id]);
  }
  if (!paths) validateBars(next);
  const rebuilt = rebarSetData(next, prev.partition?.level, existing.version + 1, paths);
  // Keep the original partition, provenance, authored revisions and custom values.
  const values = { ...prev.values };
  // A uniform set can become stepped. Its old common length no longer applies.
  delete values[RC_PARAM.cutLengthMm];
  delete values["rc.cut_layout_v1"];
  delete values["rc.layout_v1"];
  return packElementRecord(RC_ELEMENT_KINDS, { ...prev, version: rebuilt.version, rcRebar: next, ...(paths ? { importedPaths: paths } : {}), values: { ...values, ...rebuilt.values } });
}

function pathWrites(existing: BimElement, next: RebarSetSpec, paths?: readonly SweptDiskPath[]) {
  const writes = changedFields(existing, "rcRebar", next);
  if (paths) writes.push(...changedFields(existing, "importedPaths", paths));
  return writes;
}

function execUpdateRebarSet(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = updateRebarSetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.updateRebarSet}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const dec = decodeRebarSet(existing);
  if (!existing || !dec) refuse("invalid_value", `Rebar set "${d.id}" was not found.`, [id]);
  const next: RebarSetSpec = {
    ...dec.spec,
    ...(d.barMark !== undefined ? { barMark: d.barMark } : {}),
    ...(d.markRange !== undefined ? { markRange: d.markRange } : {}),
    ...(d.shapeCode !== undefined ? { shapeCode: d.shapeCode } : {}),
    ...(d.diameterMm !== undefined ? { diameterMm: d.diameterMm } : {}),
    ...(d.steelGrade !== undefined ? { steelGrade: d.steelGrade } : {}),
    ...(d.barSurface !== undefined ? { barSurface: d.barSurface } : {}),
    ...(d.layer !== undefined ? { layer: d.layer } : {}),
    ...(d.coverMm !== undefined ? { coverMm: d.coverMm } : {}),
    ...(d.bendRadiusMm !== undefined ? { bendRadiusMm: d.bendRadiusMm } : {}),
    ...(d.dims !== undefined ? { dims: { ...dec.spec.dims, ...d.dims } } : {}),
    ...(d.dimsEnd !== undefined ? { dimsEnd: { ...(dec.spec.dimsEnd ?? {}), ...d.dimsEnd } } : {}),
    ...(d.frame !== undefined ? { frame: d.frame } : {}),
    ...(d.count !== undefined ? { count: d.count } : {}),
    ...(d.spacingMm !== undefined ? { spacingMm: d.spacingMm } : {}),
    ...(d.startOffsetMm !== undefined ? { startOffsetMm: d.startOffsetMm } : {}),
    ...(d.inverted !== undefined ? { inverted: d.inverted } : {}),
    ...(d.barOverrides !== undefined ? { barOverrides: d.barOverrides } : {}),
    ...(d.extraBars !== undefined ? { extraBars: d.extraBars } : {}),
    ...(d.lapWithMark !== undefined ? { lapWithMark: d.lapWithMark, lapExtraIds: [] } : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  if (d.pathEdits && !dec.importedPaths) refuse("invalid_value", "Edit a native set using dimensions or per-bar overrides.", [id]);
  let paths: readonly SweptDiskPath[] | undefined;
  let updated = next;
  if (dec.importedPaths && Object.keys(d).every((key) => PATH_EDIT_KEYS.has(key))) {
    paths = dec.importedPaths;
    if (d.pathEdits || d.diameterMm !== undefined) {
      ({ next: updated, paths } = editPaths(existing, next, paths, d.pathEdits ?? [], []));
    }
  }
  working[id] = editedRebarSet(existing, updated, paths);
  return finish(reader, working, [id], pathWrites(existing, updated, paths), () => [], { summary: [`Updated rebar set ${next.barMark}.`] });
}

function execExtendRebarSet(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = extendRebarSetSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.extendRebarSet}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const dec = decodeRebarSet(existing);
  if (!existing || !dec) refuse("invalid_value", `Rebar set "${d.id}" was not found.`, [id]);
  const next: RebarSetSpec = {
    ...dec.spec,
    count: d.count,
    ...(d.spacingMm !== undefined ? { spacingMm: d.spacingMm } : {}),
    ...(d.startOffsetMm !== undefined ? { startOffsetMm: d.startOffsetMm } : {}),
    ...(d.dimsEnd !== undefined ? { dimsEnd: { ...(dec.spec.dimsEnd ?? {}), ...d.dimsEnd } } : {}),
    ...(d.markRange !== undefined ? { markRange: d.markRange } : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  working[id] = editedRebarSet(existing, next);
  return finish(reader, working, [id], changedFields(existing, "rcRebar", next), () => [], {
    summary: [`Extended rebar set ${next.barMark} from ${dec.spec.count} to ${next.count} bars.`],
  });
}

function execMoveRebarBars(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = moveRebarBarsSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.moveRebarBars}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const dec = decodeRebarSet(existing);
  if (!existing || !dec) refuse("invalid_value", `Rebar set "${d.id}" was not found.`, [id]);
  for (const mv of d.moves) {
    if (mv.index < 0 || mv.index >= dec.spec.count) {
      refuse("invalid_value", `Bar index ${mv.index} is out of range for rebar set "${d.id}" (count = ${dec.spec.count}).`, [id]);
    }
  }
  const spec = { ...dec.spec, ...(d.note !== undefined ? { note: d.note } : {}) };
  const summary = [`Moved ${d.moves.length} bar(s) in rebar set ${spec.barMark}.`];
  if (dec.importedPaths) {
    const { next, paths } = editPaths(existing, spec, dec.importedPaths, [], d.moves);
    working[id] = editedRebarSet(existing, next, paths);
    return finish(reader, working, [id], pathWrites(existing, next, paths), () => [], { summary });
  }
  const byIdx = new Map((spec.barOverrides ?? []).map((ov) => [ov.index, ov]));
  for (const mv of d.moves) {
    const prevOv = byIdx.get(mv.index);
    const prevDelta = prevOv?.deltaMm ?? { x: 0, y: 0, z: 0 };
    byIdx.set(mv.index, {
      ...prevOv,
      index: mv.index,
      deltaMm: {
        x: prevDelta.x + mv.deltaMm.x,
        y: prevDelta.y + mv.deltaMm.y,
        z: prevDelta.z + mv.deltaMm.z,
      },
      ...(mv.layer !== undefined ? { layer: mv.layer } : {}),
    });
  }
  const next = { ...spec, barOverrides: [...byIdx.values()].sort((a, b) => a.index - b.index) };
  working[id] = editedRebarSet(existing, next);
  return finish(reader, working, [id], changedFields(existing, "rcRebar", next), () => [], { summary });
}

function execAddRebarBars(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = addRebarBarsSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.addRebarBars}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const dec = decodeRebarSet(existing);
  if (!existing || !dec) refuse("invalid_value", `Rebar set "${d.id}" was not found.`, [id]);
  if (d.lapWithMark && dec.spec.lapWithMark && d.lapWithMark !== dec.spec.lapWithMark) {
    refuse("invalid_value", "Adding bars cannot replace an existing lap target.", [id]);
  }
  const existingExtras = dec.spec.extraBars ?? [];
  const seenIds = new Set(existingExtras.map((e) => e.id));
  for (const b of d.bars) {
    if (seenIds.has(b.id)) {
      refuse("invalid_value", `Extra bar "${b.id}" already exists in rebar set "${d.id}".`, [id]);
    }
    seenIds.add(b.id);
  }
  const next: RebarSetSpec = {
    ...dec.spec,
    extraBars: [...existingExtras, ...d.bars],
    ...(d.lapWithMark && (!dec.spec.lapWithMark || dec.spec.lapExtraIds?.length) ? {
      lapWithMark: d.lapWithMark, lapExtraIds: [...(dec.spec.lapExtraIds ?? []), ...d.bars.map((b) => b.id)],
    } : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  working[id] = editedRebarSet(existing, next);
  return finish(reader, working, [id], changedFields(existing, "rcRebar", next), () => [], {
    summary: [`Added ${d.bars.length} bar(s) to rebar set ${next.barMark}.`],
  });
}

function execInvertRebarLayout(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = invertRebarLayoutSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `Invalid ${RC_COMMAND.invertRebarLayout}: ${parsed.error.issues[0]?.message ?? parsed.error.message}`);
  const d = parsed.data;
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const id = asElementId(d.id);
  const existing = working[id];
  const dec = decodeRebarSet(existing);
  if (!existing || !dec) refuse("invalid_value", `Rebar set "${d.id}" was not found.`, [id]);
  const nextInverted = d.inverted !== undefined ? d.inverted : !dec.spec.inverted;
  const shift = d.originShiftMm;
  const next: RebarSetSpec = {
    ...dec.spec,
    inverted: nextInverted,
    ...(shift
      ? {
          frame: {
            ...dec.spec.frame,
            originMm: {
              x: dec.spec.frame.originMm.x + shift.x,
              y: dec.spec.frame.originMm.y + shift.y,
              z: dec.spec.frame.originMm.z + shift.z,
            },
          },
        }
      : {}),
    ...(d.note !== undefined ? { note: d.note } : {}),
  };
  working[id] = editedRebarSet(existing, next);
  return finish(reader, working, [id], changedFields(existing, "rcRebar", next), () => [], {
    summary: [`${nextInverted ? "Inverted" : "Restored"} layout of rebar set ${next.barMark}.`],
  });
}

export const RC_COMMANDS = [
  { type: RC_COMMAND.createConcreteStructure, schema: createConcreteStructureSchema, execute: (m, c) => guard(() => execCreateConcrete(m, c)) },
  { type: RC_COMMAND.updateConcreteStructure, schema: updateConcreteStructureSchema, execute: (m, c) => guard(() => execUpdateConcrete(m, c)) },
  { type: RC_COMMAND.placeConstructionJoint, schema: placeConstructionJointSchema, execute: (m, c) => guard(() => execPlaceJoint(m, c)) },
  { type: RC_COMMAND.moveConstructionJoint, schema: moveConstructionJointSchema, execute: (m, c) => guard(() => execMoveJoint(m, c)) },
  { type: RC_COMMAND.placePenetration, schema: placePenetrationSchema, execute: (m, c) => guard(() => execPlacePenetration(m, c)) },
  { type: RC_COMMAND.updatePenetration, schema: updatePenetrationSchema, execute: (m, c) => guard(() => execUpdatePenetration(m, c)) },
  { type: RC_COMMAND.placeRebarSet, schema: placeRebarSetSchema, execute: (m, c) => guard(() => execPlaceRebarSet(m, c)) },
  { type: RC_COMMAND.updateRebarSet, schema: updateRebarSetSchema, execute: (m, c) => guard(() => execUpdateRebarSet(m, c)) },
  { type: RC_COMMAND.extendRebarSet, schema: extendRebarSetSchema, execute: (m, c) => guard(() => execExtendRebarSet(m, c)) },
  { type: RC_COMMAND.moveRebarBars, schema: moveRebarBarsSchema, execute: (m, c) => guard(() => execMoveRebarBars(m, c)) },
  { type: RC_COMMAND.addRebarBars, schema: addRebarBarsSchema, execute: (m, c) => guard(() => execAddRebarBars(m, c)) },
  { type: RC_COMMAND.invertRebarLayout, schema: invertRebarLayoutSchema, execute: (m, c) => guard(() => execInvertRebarLayout(m, c)) },
] as const satisfies readonly PackCommandDef[];

// Use the same schemas for authored commands and runtime validation. Defaults
// may be omitted by a caller and are filled only by the registered schema.
export type RcCommand = z.input<(typeof RC_COMMANDS)[number]["schema"]>;
type RcCommandByType = { [C in RcCommand as C["type"]]: C };
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes extends RcCommandByType {}
}
