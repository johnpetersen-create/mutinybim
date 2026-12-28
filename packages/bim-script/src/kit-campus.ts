import { round, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { onUneditedInput, sliceOf } from "./working";

interface Identity { readonly buildingId: string; readonly buildingType: string }
interface SavedCampusPin { readonly modelId: string; readonly revision: number }
export interface CampusFootprintReview {
  readonly datumLevelId: string;
  readonly sources: readonly (Identity & { readonly slabId: string })[];
}
export interface CampusFootprint extends Identity {
  readonly bounds: { readonly min: PlanPoint; readonly max: PlanPoint };
  readonly thickness: Measure;
}
export interface CampusScaffold {
  readonly datumLevelId: string;
  readonly footprints: readonly CampusFootprint[];
  /** Stage only on the exact target reviewed by the caller. */
  readonly stage?: SavedCampusPin;
}
export type CampusFootprintReviewResult = ReturnType<typeof readCampusFootprints>;
export type CampusScaffoldResult = ReturnType<typeof scaffoldCampus>;
interface Box { readonly min: Vec2; readonly max: Vec2 }
const refuse = (reason: string, ids: readonly string[] = []) => ({ state: "refused" as const, reason, ids });
const safe = (value: number) => Number.isFinite(value) && Math.abs(value) <= 1_000_000;
const mm = (value: Measure) => value.kind === "length" ? round(measureIn(value, "mm")) : NaN;
const point = (p: Vec2): PlanPoint => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });
const same = (a: Vec2, b: Vec2) => a.x === b.x && a.y === b.y;
const sameBox = (a: Box, b: Box) => same(a.min, b.min) && same(a.max, b.max);
const overlap = (a: Box, b: Box) => Math.min(a.max.x, b.max.x) > Math.max(a.min.x, b.min.x) && Math.min(a.max.y, b.max.y) > Math.max(a.min.y, b.min.y);
const resolved = (b: Box) => [b.min.x, b.min.y, b.max.x, b.max.y].every(safe) && b.min.x < b.max.x && b.min.y < b.max.y;
const outline = ({ min, max }: Box): readonly Vec2[] => [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
const pointMm = (p: PlanPoint): Vec2 => ({ x: mm(p.x), y: mm(p.y) });

function boundsOf(points: readonly Vec2[]): Box | null {
  if (points.length < 3 || points.length > 1024 || !points.every(({ x, y }) => safe(x) && safe(y))) return null;
  const box = { min: { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)) },
    max: { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)) } };
  return resolved(box) ? box : null;
}

function footprint(slab: Slab) {
  const p = slab.placement;
  if (p?.kind !== "area" || p.slope || p.offsetMm !== 0 || p.vertical !== "top" || p.holes?.length || p.outline.length !== 4 || p.outline.length !== slab.outline.length) return null;
  const bounds = boundsOf(p.outline);
  if (!bounds || !outline(bounds).every((corner) => p.outline.some((p) => same(p, corner)) && slab.outline.some((p) => same(p, corner))) ||
    p.outline.some((a, i) => { const b = p.outline[(i + 1) % 4]; return !b || (a.x === b.x) === (a.y === b.y); })) return null;
  return { bounds, levelId: p.levelId };
}

function names<T extends Identity>(rows: readonly T[]): T[] | null {
  return rows.length >= 2 && rows.length <= 6 && new Set(rows.map(({ buildingId }) => buildingId)).size === rows.length && rows.every(({ buildingId, buildingType }) =>
    /^[a-z][a-z0-9-]{0,30}$/.test(buildingId) && typeof buildingType === "string" && !!buildingType.trim() && buildingType.length <= 64)
    ? [...rows].sort((a, b) => a.buildingId < b.buildingId ? -1 : 1) : null;
}

function nonOverlapping(rows: readonly { readonly box: Box }[]) {
  return rows.every((row, i) => rows.slice(i + 1).every((other) => !overlap(row.box, other.box)));
}

/** Read only explicitly selected synthetic footprint slabs from a saved campus. */
export function readCampusFootprints(ctx: ScriptContext, input: CampusFootprintReview) {
  const slice = sliceOf(ctx);
  const ordered = names(input.sources);
  if (!slice || !ordered || new Set(ordered.map(({ slabId }) => slabId)).size !== ordered.length) return refuse("Name two to six synthetic buildings and distinct footprint slabs.");
  return onUneditedInput(ctx, "building.readCampusFootprints", (model) => {
    const datum = ctx.model.find(input.datumLevelId);
    if (!model || !datum || datum.kind !== "level" || !safe(datum.elevationMm)) return refuse("Read the saved campus datum without script edits.");
    const rows = [];
    for (const { buildingId, buildingType, slabId } of ordered) {
      const slab = ctx.model.find(slabId);
      const found = slab?.kind === "slab" ? footprint(slab) : null;
      if (!slab || slab.kind !== "slab" || !found || !safe(slab.thickness) || slab.thickness <= 0) return refuse("Select a flat rectangular native slab without openings, aligned at its top to the datum.", [slabId]);
      const level = ctx.model.find(found.levelId);
      if (level?.kind !== "level" || level.elevationMm !== datum.elevationMm) return refuse("Each footprint needs an exact native level at the selected campus datum.", [slabId, found.levelId]);
      rows.push({ buildingId, buildingType: buildingType.trim(), slabId, nativeLevelId: level.id, buildingStoreyKey: `${buildingId}:${level.id}`,
        box: found.bounds, bounds: { min: point(found.bounds.min), max: point(found.bounds.max) }, thickness: measure("length", slab.thickness, "mm") });
    }
    if (!nonOverlapping(rows)) return refuse("The selected building footprints overlap in their common local plan.");
    return { state: "reviewed" as const, source: { modelId: model.modelId, revision: model.revision }, datumLevelId: datum.id,
      elevation: measure("length", datum.elevationMm, "mm"), footprints: rows.map(({ box: _box, ...row }) => row) };
  });
}

/** Stage a rectangular local scaffold in a separate synthetic model. Existing matching records are not rebuilt or changed. */
export function scaffoldCampus(ctx: ScriptContext, input: CampusScaffold) {
  const slice = sliceOf(ctx);
  const ordered = names(input.footprints);
  if (!slice || !ordered || !slice.reads.levels || !slice.reads.kinds?.includes("slab")) return refuse("Read the target levels and slabs, and supply two to six distinct synthetic footprints.");
  return onUneditedInput(ctx, "building.scaffoldCampus", (model) => {
    if (!model || (input.stage && (input.stage.modelId !== model.modelId || input.stage.revision !== model.revision))) {
      return refuse("The saved target changed or this script has edits already. Review the scaffold again.");
    }
    const snapshot = { modelId: model.modelId, revision: model.revision };
    const datum = ctx.model.find(input.datumLevelId);
    if (datum?.kind !== "level" || !safe(datum.elevationMm)) return refuse("Select an exact native datum already in the target model.");
    const rows = ordered.map(({ buildingId, buildingType, bounds, thickness }) => ({ buildingId, buildingType: buildingType.trim(),
      levelId: `campus-${buildingId}-l1`, slabId: `campus-${buildingId}-slab`, levelName: `Campus ${buildingId} Ground`,
      box: { min: pointMm(bounds.min), max: pointMm(bounds.max) }, thicknessMm: mm(thickness) }));
    if (rows.some(({ box, thicknessMm }) => !resolved(box) || !safe(thicknessMm) || thicknessMm <= 0) || !nonOverlapping(rows)) {
      return refuse("Give positive native footprint dimensions, with no plan overlap across buildings.");
    }
    const explicit = new Set(Array.isArray(slice.reads.ids) ? slice.reads.ids : []);
    if (!slice.complete && rows.some(({ levelId, slabId }) => !explicit.has(levelId) || !explicit.has(slabId))) {
      return refuse("Name the proposed level and slab IDs in the target reads before checking for collisions.");
    }
    const targetSlabs = new Set(rows.map((row) => row.slabId));
    for (const slab of ctx.model.ofKind("slab")) {
      if (slab.kind !== "slab" || targetSlabs.has(slab.id)) continue;
      const box = boundsOf(slab.outline);
      if (!box || rows.some((row) => overlap(row.box, box))) return refuse("A selected footprint would overlap an existing target slab, or its bounds are unreadable.", [slab.id]);
    }
    const needs = [];
    for (const row of rows) {
      const beforeLevel = ctx.model.find(row.levelId), beforeSlab = ctx.model.find(row.slabId);
      if (!beforeLevel && !beforeSlab) {
        if (ctx.model.levels().some((level) => level.kind === "level" && level.name.toLowerCase() === row.levelName.toLowerCase())) {
          return refuse("A campus level name is already in use under another identity.", [row.levelId]);
        }
        needs.push(row);
        continue;
      }
      const found = beforeSlab?.kind === "slab" ? footprint(beforeSlab) : null;
      if (!found || beforeSlab?.kind !== "slab" || beforeSlab.thickness !== row.thicknessMm || !sameBox(found.bounds, row.box) ||
        beforeLevel?.kind !== "level" || beforeLevel.name !== row.levelName || beforeLevel.buildingStory === false || beforeLevel.elevationMm !== datum.elevationMm || found.levelId !== row.levelId) {
        return refuse("An existing campus identity has different or incomplete saved geometry. Keep it and review the new input.", [row.levelId, row.slabId]);
      }
    }
    if (input.stage) for (const row of needs) {
      ctx.edit({ type: "create_level", levelId: row.levelId, name: row.levelName, elevationMm: datum.elevationMm, buildingStory: true });
      ctx.edit({ type: "create_element", kind: "slab", elementId: row.slabId, levelId: row.levelId,
        placement: { kind: "area", outline: outline(row.box) }, size: { thicknessMm: row.thicknessMm } });
    }
    return { state: needs.length ? input.stage ? "staged" as const : "reviewed" as const : "already_present" as const, snapshot,
      datumLevelId: datum.id, buildings: rows.map(({ buildingId, buildingType, levelId, slabId }) => ({ buildingId, buildingType, levelId, slabId })) };
  });
}
