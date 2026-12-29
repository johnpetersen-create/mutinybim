// SPDX-License-Identifier: Apache-2.0
import { areaText, asElementId, hostedIds, lengthText, MATERIAL_ID_KEY, materialIn, projectMaterialRecordId, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { livePoolPart, partsOf, POOL_KIND, POOL_PART_KIND, poolOf, poolOfPart, poolPartMeasures, readPoolPart, waterElevationMm, type PoolPartUse } from "./pools";

export interface PoolPartRow {
  readonly elementId: string; readonly name: string; readonly part: PoolPartUse;
  readonly materialId: string | null; readonly materialName: string | null;
  readonly areaM2: number; readonly volumeM3: number; readonly lengthM: number | null;
}
export interface PoolReport {
  readonly poolId: string; readonly name: string; readonly levelId: string;
  /** Heights above project zero. Null when its level is gone. */
  readonly copingTopElevationMm: number | null; readonly waterElevationMm: number | null; readonly deepestFloorElevationMm: number | null;
  readonly shallowestMm: number; readonly deepestMm: number;
  readonly waterAreaM2: number; readonly waterVolumeM3: number; readonly perimeterM: number;
  /** The floor along the depth line. fall is the drop for a run of 1, below zero when it rises. */
  readonly floor: readonly { readonly fromMm: number | null; readonly toMm: number | null; readonly fromDepthMm: number; readonly toDepthMm: number; readonly fall: number; readonly planAreaM2: number }[];
  readonly parts: readonly PoolPartRow[];
  /** What finish covers inside the pool: each face once. */
  readonly interiorM2: { readonly floor: number; readonly walls: number; readonly stepTops: number; readonly stepFaces: number; readonly total: number };
  readonly steps: readonly { readonly name: string; readonly kind: "steps" | "bench" | "ledge"; readonly risers: readonly { readonly from: string; readonly minMm: number; readonly maxMm: number }[] }[];
  readonly problems: readonly { readonly problem: "no_level" | "part_missing" | "no_finish" | "no_material" | "unknown_material"; readonly elementIds: readonly string[]; readonly message: string }[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The shell, its reinforcement, the ground and groundwater.",
  "Filtration, plumbing, water treatment, heating and drains.",
  "Barriers, depth markings, step sizes, slopes and entries against a pool code.",
];

export function poolReport(model: Pick<ModelState, "elements">, poolId: string): PoolReport | { readonly refused: string } {
  const elements = model.elements, found = poolOf(elements[asElementId(poolId)], elements);
  if (!found) return { refused: `There's no pool ${poolId}.` };
  const { pool, shape } = found, q = shape.quantities;
  const waterMm = waterElevationMm(elements, pool);
  const problems: PoolReport["problems"][number][] = [];
  if (waterMm === null) problems.push({ problem: "no_level", elementIds: [poolId], message: `${pool.name} is on level ${pool.levelId}, which isn't in the model.` });
  const stored = hostedIds(elements, poolId).flatMap((h) => {
    const part = livePoolPart(elements[h]);
    return part ? [part] : [];
  });
  const parts = partsOf(pool).flatMap((want): PoolPartRow[] => {
    const part = stored.find((p) => p.part === want.part && p.feature === want.feature), m = poolPartMeasures(found, want);
    if (!part || !m || !poolOfPart(elements, part)) {
      problems.push({ problem: "part_missing", elementIds: [poolId], message: `${want.name} was deleted, so it isn't counted. Lay the pool out again with replace to bring it back.` });
      return [];
    }
    const named = part.values?.[MATERIAL_ID_KEY], materialId = typeof named === "string" ? named : null, material = materialId === null ? undefined : materialIn(elements, materialId);
    if (materialId === null) problems.push({ problem: "no_material", elementIds: [part.id], message: `${part.name} has no material.` });
    else if (!material) problems.push({ problem: "unknown_material", elementIds: [part.id], message: `${part.name} names material ${materialId}, which isn't in this model or its add-ons.` });
    return [{ elementId: part.id, name: part.name, part: part.part, materialId, materialName: material?.name ?? null, areaM2: m.areaM2, volumeM3: m.volumeM3, lengthM: m.lengthM ?? null }];
  });
  if (pool.finishMm === undefined) problems.push({ problem: "no_finish", elementIds: [poolId], message: `${pool.name} has no interior finish. Its areas are given, and no finish is drawn.` });
  const interior = { floor: q.floorFinishMm2 / 1e6, walls: q.wallFinishMm2 / 1e6, stepTops: q.featureTopsMm2 / 1e6, stepFaces: q.featureFacesMm2 / 1e6 };
  return {
    poolId, name: pool.name, levelId: pool.levelId,
    copingTopElevationMm: waterMm === null ? null : waterMm + pool.waterBelowMm, waterElevationMm: waterMm, deepestFloorElevationMm: waterMm === null ? null : waterMm - shape.maxDepthMm,
    shallowestMm: shape.minDepthMm, deepestMm: shape.maxDepthMm,
    waterAreaM2: q.waterAreaMm2 / 1e6, waterVolumeM3: q.waterVolumeMm3 / 1e9, perimeterM: q.perimeterMm / 1000,
    floor: shape.slopes.map((s) => ({
      fromMm: Number.isFinite(s.fromMm) ? s.fromMm : null, toMm: Number.isFinite(s.toMm) ? s.toMm : null, fromDepthMm: s.fromDepthMm, toDepthMm: s.toDepthMm,
      fall: Number.isFinite(s.fromMm) && Number.isFinite(s.toMm) ? (s.toDepthMm - s.fromDepthMm) / (s.toMm - s.fromMm) : 0, planAreaM2: s.planMm2 / 1e6,
    })),
    parts, interiorM2: { ...interior, total: interior.floor + interior.walls + interior.stepTops + interior.stepFaces },
    steps: shape.risers.map((r) => { const f = pool.features[r.featureIndex]; return { name: f?.name ?? "", kind: f?.kind ?? "steps", risers: r.heightsMm }; }),
    problems, notChecked: NOT_CHECKED,
  };
}

const inputSchema = z.strictObject({ poolId: z.string().trim().min(1).max(120) });
export const CIVIL_POOL_REPORT_READ = {
  id: "civil.pool_report",
  label: "Read a pool's depths, water, finishes, steps, coping and deck",
  run(model: ModelState, input: unknown, scope?: PackReadScope): PoolReport | { readonly refused: string } {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { refused: "civil.pool_report takes a pool's id." };
    const missing = scope?.complete ? [] : [POOL_KIND, POOL_PART_KIND, "level"].filter((kind) => !scope?.holdsAll(kind));
    if (missing.length > 0) return { refused: `A pool report needs every ${missing.join(", ")} in the script's reads. Add them to reads.kinds, or use reads: { all: true }.` };
    return poolReport(model, parsed.data.poolId);
  },
} satisfies PackReadDef;

export const POOL_SHEET_ID = "civil.pool_quantities";

export function poolSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const unknown = Object.keys(request.options ?? {});
  if (unknown.length > 0) return { refused: `Pool quantities takes no options; ${unknown.join(", ")} is not one.` };
  if (!request.subjectId) return { refused: "Place this block on a pool." };
  const report = poolReport(model, request.subjectId);
  if ("refused" in report) return report;
  const units = unitSystemOf(model), metric = units === "metric";
  const length = (mm: number): string => lengthText(mm, units), area = (m2: number): string => areaText(m2 * 1e6, units);
  const volume = (m3: number): string => (metric ? `${m3.toFixed(2)} m³` : `${to(qty("volume", m3, "m3"), "ft3").toFixed(1)} ft³`);
  const range = (a: number, b: number): string => (Math.abs(a - b) < 0.5 ? length(a) : `${length(a)} to ${length(b)}`);
  const fall = (f: number): string => (Math.abs(f) < 1e-9 ? "level" : `1 in ${(1 / Math.abs(f)).toFixed(1)}${f < 0 ? ", rising" : ""}`);
  const materials = report.parts.flatMap((p) => (p.materialId && model.elements[projectMaterialRecordId(p.materialId)] ? [projectMaterialRecordId(p.materialId)] : []));
  return {
    template: POOL_SHEET_ID,
    title: `${report.name}: pool quantities`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: report.problems.length }, basis: report.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Read from", note: "The pool's outline, depths, steps, coping and deck. Water stops at the water line and leaves out its steps, benches and ledges. Finish is measured on the slope, up to the underside of the coping, with each face counted once. The coping's length is the pool's edge." },
      { section: "Not checked", note: report.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Water", headers: ["What", "Amount"],
        rows: [["Surface", area(report.waterAreaM2)], ["Volume", metric ? volume(report.waterVolumeM3) : `${volume(report.waterVolumeM3)}, ${Math.round(to(qty("volume", report.waterVolumeM3, "m3"), "gal")).toLocaleString("en-US")} US gal`], ["Depth", range(report.shallowestMm, report.deepestMm)], ...(report.waterElevationMm === null || report.deepestFloorElevationMm === null ? [] : [["Water line, elevation", length(report.waterElevationMm)], ["Deepest floor, elevation", length(report.deepestFloorElevationMm)]])],
      },
      ...(report.floor.length > 1 ? [{
        title: "Floor along the depth line", headers: ["From", "To", "Depth", "Fall"],
        rows: report.floor.map((f) => [f.fromMm === null ? "" : length(f.fromMm), f.toMm === null ? "" : length(f.toMm), range(f.fromDepthMm, f.toDepthMm), fall(f.fall)]),
      }] : []),
      {
        title: "Inside faces", headers: ["Floor", "Walls", "Tops of steps", "Faces of steps", "In all"],
        rows: [[area(report.interiorM2.floor), area(report.interiorM2.walls), area(report.interiorM2.stepTops), area(report.interiorM2.stepFaces), area(report.interiorM2.total)]],
      },
      ...(report.parts.length > 0 ? [{
        title: "Parts", headers: ["Part", "Material", "Length", "Area", "Volume"],
        rows: report.parts.map((p) => [p.name, p.materialName ?? (p.materialId === null ? "Not stated" : "Not found"), p.lengthM === null ? "" : length(p.lengthM * 1000), area(p.areaM2), volume(p.volumeM3)]),
      }] : []),
      ...(report.steps.length > 0 ? [{
        title: "Heights stepped down", headers: ["Where", "From the coping, then each tread, to the floor"],
        rows: report.steps.map((s) => [s.name, s.risers.map((r) => range(r.minMm, r.maxMm)).join(", ")]),
      }] : []),
      ...(report.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: report.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([asElementId(report.poolId), ...(model.elements[asElementId(report.levelId)] ? [asElementId(report.levelId)] : []), ...report.parts.map((p) => asElementId(p.elementId)), ...materials])],
  };
}

export const POOL_SHEET: CalcSheetTemplateRow = {
  id: POOL_SHEET_ID,
  label: "Pool quantities",
  discipline: "civil",
  subjectKinds: [POOL_KIND],
  build: (model, request) => poolSheetSpec(model, request),
  // A step added later has no id to watch yet.
  additionalReads: (_model, request) => (el: BimElement) => readPoolPart(el)?.hostId === request.subjectId,
};
