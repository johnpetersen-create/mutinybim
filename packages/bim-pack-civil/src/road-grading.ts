// SPDX-License-Identifier: Apache-2.0
import { asElementId, draftElements, finish, guard, isLiveElement, lengthText, recordsOfKinds, refuse, TrackedReader, unitSystemOf, type BimElement, type ElementId, type ExecuteResult, type ModelState, type PackCommand } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackCommandDef, PackReadDef, PackReadScope, RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { CIVIL_PACK_ID } from "./ids";
import { duplicateTinFootprint, overlappingTinFaces } from "./tin-face-footprints";
import { cutFillAlong, gradedMesh, gradeRoad, ROAD_GROUND_HEIGHTS, roadStationSpacing, type GradedRoad, type GradedSection, type GradedSide } from "./road-ground";
import { gradingJunctionReads, ROAD_JUNCTION_KIND } from "./road-junction-solve";
import { alignmentPath, ROAD_STRIP_KIND, roadStrips } from "./road-strips";
import { civilStationText } from "./stationing";
import { decodeGradingRecord, GRADING_SURFACE_KIND, gradingSurfaceRecord, type GradingSurface } from "./surfaces";

/** The cut and fill under a road, and a graded surface built from it that knows when its road or ground has moved on. */

type Elements = Readonly<Record<string, BimElement>>;
type Units = "imperial" | "metric";

export const GRADE_ROAD = "civil.grade_road";
export const ROAD_GROUND_READ_ID = "civil.road_ground";
export const ROAD_GROUND_SHEET_ID = "civil.road_ground";
export const ROAD_SURFACE_STALE_RULE = "civil.road_surface_out_of_date";

const id = z.string().trim().min(1).max(120);
const slopes = z.strictObject({ cutRun: z.number().min(0.1).max(20), fillRun: z.number().min(0.1).max(20), maxDistanceMm: z.number().min(100).max(200_000) });
const askShape = { roadId: id, groundId: id, at: z.enum(ROAD_GROUND_HEIGHTS).optional(), everyMm: roadStationSpacing.optional() };
const askInput = z.strictObject({ ...askShape, slopes: slopes.optional() });
export const gradeRoadSchema = z.strictObject({ type: z.literal(GRADE_ROAD), surfaceId: id, name: id, ...askShape, slopes: slopes.optional(), replace: z.boolean().optional() });

/** What a graded surface was built from. Kept on it, so it can be worked out again and compared. */
const builtFrom = z.object({ ...askShape, slopes: slopes.optional(), everyMm: roadStationSpacing });
type BuiltFrom = z.output<typeof builtFrom>;

export interface RoadGroundSide {
  /** Height of the graded edge, before its slope. */
  readonly edgeMm: number;
  readonly mode: "cut" | "fill" | "level" | "none";
  /** From the road's edge to where the slope meets the ground, in plan. Null when it doesn't, or no slope was asked for. */
  readonly reachMm: number | null;
  readonly landingMm: number | null;
}
export interface RoadGroundStation {
  readonly stationMm: number;
  readonly station: string;
  /** The road's finished height at the centreline. */
  readonly finishMm: number;
  readonly groundMm: number | null;
  /** Null when some of this section can't be compared. */
  readonly cutM2: number | null;
  readonly fillM2: number | null;
  readonly left: RoadGroundSide;
  readonly right: RoadGroundSide;
}
export interface RoadGroundReport {
  readonly roadId: string;
  readonly name: string;
  readonly groundId: string;
  readonly groundName: string;
  readonly at: "underside" | "finish";
  readonly everyMm: number;
  readonly stations: readonly RoadGroundStation[];
  /** Null when any of the road can't be compared, so a part is never taken for the whole. */
  readonly cutM3: number | null;
  readonly fillM3: number | null;
  /** Stretches left out, by station, and why. */
  readonly notCompared: readonly { readonly fromStationMm: number; readonly toStationMm: number; readonly why: "no_ground" | "no_landing" | "folded"; readonly message: string }[];
  /** Graded surfaces built from this road, and whether each still fits it. */
  readonly surfaces: readonly { readonly surfaceId: string; readonly name: string; readonly fits: boolean; readonly message: string }[];
  readonly notChecked: readonly string[];
}

export const ROAD_GROUND_NOT_CHECKED: readonly string[] = [
  "Whether the soil stands at the slopes given.",
  "Topsoil, bulking and shrinkage. civil.earthwork_balance takes them.",
  "The ground past the road's two ends, and any other road over the same ground.",
];

const sideOf = (s: GradedSection, side: GradedSide): RoadGroundSide => ({
  edgeMm: side.edge.z, mode: side.mode,
  reachMm: side.landing ? Math.abs(side.landing.offsetMm - side.edge.offsetMm) * s.station.stretch : null, landingMm: side.landing?.z ?? null,
});

function stretches(graded: GradedRoad, units: Units): RoadGroundReport["notCompared"] {
  const out: { fromStationMm: number; toStationMm: number; why: "no_ground" | "no_landing"; message: string }[] = [];
  let open = false;
  for (const s of graded.sections) {
    if (s.areas) { open = false; continue; }
    const why = s.right.why === "no_landing" || s.left.why === "no_landing" ? "no_landing" as const : "no_ground" as const;
    const last = out.at(-1);
    if (open && last?.why === why) last.toStationMm = s.station.stationMm;
    else out.push({ fromStationMm: s.station.stationMm, toStationMm: s.station.stationMm, why, message: "" });
    open = true;
  }
  return out.map((r) => {
    const where = r.toStationMm - r.fromStationMm < 1 ? `At ${civilStationText(r.fromStationMm, units)}` : `From ${civilStationText(r.fromStationMm, units)} to ${civilStationText(r.toStationMm, units)}`;
    return { ...r, message: `${where}, ${r.why === "no_ground" ? "the ground surface doesn't reach across the section" : "a side slope doesn't meet the ground in the distance given"}.` };
  });
}

export function roadGroundReport(model: ModelState, input: z.output<typeof askInput>): RoadGroundReport | { readonly refused: string } {
  const graded = gradeRoad(model, input);
  if ("refused" in graded) return graded;
  const units = unitSystemOf(model);
  const notCompared = [...stretches(graded, units)];
  // Keep the measured sections even if the surface folds between them. The
  // quantity read must validate the same triangles as the grading command.
  if (notCompared.length === 0) {
    const mesh = gradedMesh(graded, units);
    let problem: string | null;
    if ("refused" in mesh) problem = mesh.refused;
    else {
      const plan = mesh.points.map(p => ({ easting: p.x / 1000, northing: p.y / 1000 }));
      problem = duplicateTinFootprint(plan, mesh.faces) ?? overlappingTinFaces(plan, mesh.faces);
    }
    if (problem) notCompared.push({ fromStationMm: graded.road.fromMm, toStationMm: graded.road.toMm, why: "folded", message: problem });
  }
  const volume = notCompared.length === 0 ? cutFillAlong(graded) : null;
  const listed = (s: GradedSection): boolean => {
    const mm = s.station.stationMm;
    return mm - graded.road.fromMm < 1 || graded.road.toMm - mm < 1 || Math.abs(mm / graded.everyMm - Math.round(mm / graded.everyMm)) * graded.everyMm < 1;
  };
  return {
    roadId: graded.roadId, name: graded.name, groundId: input.groundId, groundName: nameOf(model.elements, input.groundId), at: input.at ?? "underside", everyMm: graded.everyMm,
    stations: graded.sections.filter(listed).map((s) => ({
      stationMm: s.station.stationMm, station: civilStationText(s.station.stationMm, units), finishMm: s.station.z, groundMm: s.groundAtCentre,
      cutM2: s.areas ? s.areas.cut / 1e6 : null, fillM2: s.areas ? s.areas.fill / 1e6 : null, left: sideOf(s, s.left), right: sideOf(s, s.right),
    })),
    cutM3: volume?.cutM3 ?? null, fillM3: volume?.fillM3 ?? null, notCompared,
    surfaces: roadSurfaces(model.elements).filter((s) => s.from.roadId === input.roadId).map((s) => {
      const why = whyStale(model, s.element, s.from);
      return { surfaceId: s.element.id, name: nameOf(model.elements, s.element.id), fits: why === null, message: why ?? "Fits the road and ground as they are now." };
    }),
    notChecked: graded.endsAtJunction ? [...ROAD_GROUND_NOT_CHECKED, "A junction's mouth and corners. Cut and fill stop where this road's lanes do."] : ROAD_GROUND_NOT_CHECKED,
  };
}

function nameOf(elements: Elements, elementId: string): string {
  const el = elements[asElementId(elementId)];
  return el && "name" in el && typeof el.name === "string" ? el.name : elementId;
}

/** Surfaces built by `civil.grade_road`, with what they were built from. */
function roadSurfaces(elements: Elements): { readonly element: BimElement; readonly from: BuiltFrom }[] {
  return [...recordsOfKinds(elements, [GRADING_SURFACE_KIND])].filter((el) => isLiveElement(el)).flatMap((element) => {
    const read = builtFrom.safeParse((element as { fromRoad?: unknown }).fromRoad);
    return read.success ? [{ element, from: read.data }] : [];
  });
}

/** Work the surface out again and compare its points. Null: it still fits. */
function whyStale(model: ModelState, element: BimElement, from: BuiltFrom): string | null {
  const units = unitSystemOf(model);
  const graded = gradeRoad(model, from);
  if ("refused" in graded) return `It can't be worked out again: ${graded.refused}`;
  const mesh = gradedMesh(graded, units);
  if ("refused" in mesh) return `It can't be worked out again: ${mesh.refused}`;
  const again = `Run ${GRADE_ROAD} again with replace.`;
  const stored = decodeGradingRecord(element);
  if (!stored.ok) return stored.reason;
  if (stored.surface.points.length !== mesh.points.length) return `${graded.name} or its ground has changed since. ${again}`;
  let worst = 0;
  for (const [i, p] of stored.surface.points.entries()) {
    const q = mesh.points[i];
    if (q) worst = Math.max(worst, Math.hypot(to(p.easting, "mm") - q.x, to(p.northing, "mm") - q.y, to(p.elevation, "mm") - q.z));
  }
  return worst > 1 ? `${graded.name} or its ground has moved by up to ${lengthText(worst, units)} since. ${again}` : null;
}

function executeGradeRoad(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = gradeRoadSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `${GRADE_ROAD}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const { type: _type, surfaceId, name, replace, ...ask } = parsed.data;
  const at = asElementId(surfaceId);
  const reader = new TrackedReader(model);
  const before = reader.find(at);
  if (before && !(replace === true && String(before.kind) === GRADING_SURFACE_KIND && builtFrom.safeParse((before as { fromRoad?: unknown }).fromRoad).success)) refuse("already_exists", replace === true ? `${surfaceId} wasn't graded from a road. Choose another id.` : `${surfaceId} exists already. Use replace: true to grade it again.`, [at]);
  // Follow source surfaces, including chained grading, before replacing a
  // previous output. A surface cannot serve as its own survey.
  const visited = new Set<string>([surfaceId]);
  let sourceId = ask.groundId;
  for (;;) {
    if (visited.has(sourceId)) refuse("invalid_value", "Choose a different ground surface. The proposed surface would depend on itself.", [at]);
    visited.add(sourceId);
    const source = reader.find(asElementId(sourceId));
    const parent = builtFrom.safeParse((source as { fromRoad?: unknown } | undefined)?.fromRoad);
    if (!parent.success) break;
    sourceId = parent.data.groundId;
  }
  const graded = gradeRoad(model, ask);
  if ("refused" in graded) refuse("invalid_value", graded.refused);
  for (const read of graded.reads) reader.get(read);
  const units = unitSystemOf(model);
  const mesh = gradedMesh(graded, units);
  if ("refused" in mesh) refuse("invalid_value", mesh.refused);
  const linearUnit = units === "metric" ? "m" as const : "ft" as const;
  const length = (mm: number) => qty("length", to(qty("length", mm, "mm"), linearUnit), linearUnit);
  const surface: GradingSurface = {
    id: surfaceId, name, role: "proposed", linearUnit, sourceLinearUnit: linearUnit,
    points: mesh.points.map((p, i) => ({ id: `r${i + 1}`, easting: length(p.x), northing: length(p.y), elevation: length(p.z) })), faces: mesh.faces,
  };
  const { path } = graded.road;
  const level = path.levelId ? model.elements[path.levelId] : undefined;
  const record = { ...gradingSurfaceRecord(at, surface, level?.kind === "level" ? { levelId: level.id, levelName: level.name } : undefined), fromRoad: { ...ask, everyMm: graded.everyMm } };
  const read = decodeGradingRecord(record);
  if (!read.ok) refuse("invalid_value", read.overlappingFaces ? `${graded.name}'s slopes run over each other, so one point would have two heights. Use steeper slopes, or grade it in two parts.` : `${read.reason}.`);
  const working = draftElements(model.elements);
  // The version stays the kernel's to raise.
  working[at] = before ? {
    ...before, ...record, version: before.version, authoredRev: before.authoredRev,
    ...(record.partition ? { partition: { ...record.partition, ...before.partition, level: record.partition.level } } : {}),
  } as BimElement : record;
  return finish(reader, working, [at], [], () => [], { summary: [`${before ? "Graded again" : "Graded"} ${name} from ${graded.name}: ${mesh.points.length} points, ${mesh.faces.length} triangles.`] });
}

export const GRADE_ROAD_COMMAND: PackCommandDef = { type: GRADE_ROAD, schema: gradeRoadSchema, execute: (model, command) => guard(() => executeGradeRoad(model, command)) };

export const ROAD_GRADING_LINT_RULES: readonly RuleDef[] = [{
  id: ROAD_SURFACE_STALE_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Graded road surface that no longer fits its road or ground",
  scope: "element",
  kinds: [GRADING_SURFACE_KIND],
  reads: [GRADING_SURFACE_KIND, ROAD_STRIP_KIND, ROAD_JUNCTION_KIND, "component", "level"],
  run(ctx, el) {
    const from = builtFrom.safeParse((el as { fromRoad?: unknown }).fromRoad);
    if (!from.success) return;
    const why = whyStale(ctx.model, el, from.data);
    if (why === null) return;
    const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");
    const strip = roadStrips(ctx.model.elements, from.data.roadId)[0];
    const line = strip ? alignmentPath(ctx.model.elements, strip.alignmentId) : null;
    ctx.emit({
      rule: ROAD_SURFACE_STALE_RULE, severity: "warning", elementIds: [el.id],
      at: { level: ctx.levelNameOf(el), x_ft: ft(line?.path.start.x ?? 0), y_ft: ft(line?.path.start.y ?? 0), z_ft: ft(line?.levelMm ?? 0) },
      message: `${nameOf(ctx.model.elements, el.id)} is out of date. ${why}`,
    });
  },
}];

const areaWords = (m2: number | null, units: Units): string => (m2 === null ? "not known" : units === "metric" ? `${m2.toFixed(2)} m²` : `${to(qty("area", m2, "m2"), "ft2").toFixed(1)} sq ft`);
const volumeWords = (m3: number | null, units: Units): string => (m3 === null ? "not known" : units === "metric" ? `${m3.toFixed(1)} m³` : `${to(qty("volume", m3, "m3"), "yd3").toFixed(1)} yd³`);

const OPTION_KEYS = ["road", "ground", "at", "every", "cutRun", "fillRun", "maxDistance"];

/** The sheet's own options are single values, so the slopes are three of them. */
const sheetOptions = z.looseObject({ road: z.string().optional(), ground: z.string(), at: z.enum(ROAD_GROUND_HEIGHTS).optional(), every: z.number().optional(), cutRun: z.number().optional(), fillRun: z.number().optional(), maxDistance: z.number().optional() });

export function roadGroundSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const unknown = Object.keys(request.options ?? {}).filter((k) => !OPTION_KEYS.includes(k));
  if (unknown.length > 0) return { refused: `Road cut and fill takes ${OPTION_KEYS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  const read = sheetOptions.safeParse(request.options ?? {});
  if (!request.subjectId || !read.success) return { refused: "Place this block on a road's centreline, and give ground, a grading surface's id." };
  const o = read.data;
  const on = [...new Set(roadStrips(model.elements).filter((s) => s.alignmentId === request.subjectId).map((s) => s.roadId))];
  const roadId = o.road ?? (on.length === 1 ? on[0] : undefined);
  if (roadId === undefined || !on.includes(roadId)) return { refused: on.length === 0 ? "No road follows this centreline." : `Name the road: ${on.join(", ")}.` };
  const sloped = [o.cutRun, o.fillRun, o.maxDistance].filter((v) => v !== undefined).length;
  if (sloped !== 0 && sloped !== 3) return { refused: "Give cutRun, fillRun and maxDistance together, or none of them." };
  const ask = askInput.safeParse({ roadId, groundId: o.ground, ...(o.at ? { at: o.at } : {}), ...(o.every !== undefined ? { everyMm: o.every } : {}), ...(sloped === 3 ? { slopes: { cutRun: o.cutRun, fillRun: o.fillRun, maxDistanceMm: o.maxDistance } } : {}) });
  if (!ask.success) return { refused: "A spacing, slope or distance is out of range." };
  const report = roadGroundReport(model, ask.data);
  if ("refused" in report) return report;
  const units = unitSystemOf(model);
  const height = (mm: number | null): string => (mm === null ? "no ground" : lengthText(mm, units));
  const depth = (s: RoadGroundStation): string => (s.groundMm === null ? "" : Math.abs(s.groundMm - s.finishMm) < 0.5 ? "level" : `${lengthText(Math.abs(s.groundMm - s.finishMm), units)} ${s.groundMm > s.finishMm ? "above" : "below"}`);
  const reach = (side: RoadGroundSide): string => (side.mode === "none" && side.reachMm === null ? "not known" : side.mode === "level" ? "level" : side.reachMm === null ? "doesn't land" : `${lengthText(side.reachMm, units)} ${side.mode}`);
  const toSort = [...report.notCompared.map((n) => n.message), ...report.surfaces.filter((s) => !s.fits).map((s) => `${s.name}: ${s.message}`)];
  const line = alignmentPath(model.elements, request.subjectId)?.path.levelId;
  return {
    template: ROAD_GROUND_SHEET_ID,
    title: `${report.name}: cut and fill`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: toSort.length }, basis: toSort.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Method", note: `Sections at right angles to the centreline, down to the ${report.at === "underside" ? "underside of the road's layers" : "finished top"}. Each section's area is exact between the surface's triangles. Volume is the average end area of sections under ${units === "metric" ? "1 m" : "3 ft"} apart (further on roads over 2.7 km), weighed for the distance from the centreline on curves.` },
      { section: "Not checked", note: report.notChecked.join(" ") },
    ],
    sections: [
      { title: "In all", headers: ["What", "Volume"], rows: [["Cut", volumeWords(report.cutM3, units)], ["Fill", volumeWords(report.fillM3, units)]] },
      {
        title: `Against ${report.groundName}`, headers: ["Station", "Road", "Ground is", "Cut", "Fill", ...(ask.data.slopes ? ["Left slope", "Right slope"] : [])],
        rows: report.stations.map((s) => [s.station, height(s.finishMm), s.groundMm === null ? "missing" : depth(s), areaWords(s.cutM2, units), areaWords(s.fillM2, units), ...(ask.data.slopes ? [reach(s.left), reach(s.right)] : [])]),
      },
      ...(report.surfaces.length > 0 ? [{ title: "Graded surfaces", headers: ["Surface", "Fits"], rows: report.surfaces.map((s) => [s.name, s.fits ? "yes" : "no"]) }] : []),
      ...(toSort.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: toSort.map((t, i) => [String(i + 1), t]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([asElementId(request.subjectId), ...(line ? [line] : []), asElementId(o.ground), ...gradingJunctionReads(model.elements, roadId), ...roadStrips(model.elements, roadId).map((s) => asElementId(s.id)), ...report.surfaces.map((s) => asElementId(s.surfaceId))])],
  };
}

export const ROAD_GROUND_SHEET: CalcSheetTemplateRow = {
  id: ROAD_GROUND_SHEET_ID,
  label: "Road cut and fill",
  discipline: "civil",
  subjectKinds: ["component"],
  build: (model, request) => roadGroundSheetSpec(model, request),
  // A strip, junction or graded surface made later has no id to watch yet.
  additionalReads: (_model, request) => (el: BimElement) => (el as { alignmentId?: unknown }).alignmentId === request.subjectId || "fromRoad" in el || String(el.kind) === ROAD_JUNCTION_KIND,
};

export const CIVIL_ROAD_GROUND_READ = {
  id: ROAD_GROUND_READ_ID,
  label: "Compare a road with the ground: cut and fill at each station and in all",
  run(model: ModelState, input: unknown, scope?: PackReadScope): RoadGroundReport | { readonly refused: string } {
    const parsed = askInput.safeParse(input);
    if (!parsed.success) return { refused: `${ROAD_GROUND_READ_ID} takes a road's id, a ground surface's id, and slopes and a spacing in range: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}.` };
    const missing = scope?.complete ? [] : [ROAD_STRIP_KIND, GRADING_SURFACE_KIND, ROAD_JUNCTION_KIND, "component", "level"].filter((kind) => !scope?.holdsAll(kind));
    if (missing.length > 0) return { refused: `Cut and fill needs every ${missing.join(", ")} in the script's reads. Add them to reads.kinds, or use reads: { all: true }.` };
    return roadGroundReport(model, parsed.data);
  },
} satisfies PackReadDef;
