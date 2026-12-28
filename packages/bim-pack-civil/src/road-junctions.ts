// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, draftElements, finish, guard, instanceMaterialId, MATERIAL_ID_KEY, materialIn, packElementRecord, refuse, TrackedReader, unitSystemOf,
  type BimElement, type ElementId, type ElementKindItem, type ExecuteResult, type MeasureRuleDef, type ModelState, type PackCommand,
} from "@permitzip/bim-kernel";
import type { PackCommandDef, RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { CIVIL_PACK_ID } from "./ids";
import { roadStationAt, roadStations, stripAreaMm2, stripBody, stripOutline } from "./road-geometry";
import {
  cornerOf, cornerSection, junctionConflict, junctionReads, junctionsSolved, liveJunction, readRoadCorner, readRoadJunction, roadCorners, ROAD_CORNER_KIND, ROAD_JUNCTION_KIND, solveJunction,
  type JunctionCorner, type RoadCornerStrip, type RoadJunction, type SolvedJunction,
} from "./road-junction-solve";
import { alignmentPath, guestRoadId, pathOfStrip, roadStrips } from "./road-strips";
import { roadClassOf, ROAD_CLASS, ROAD_SKIN_MM, ROAD_USE_LABEL, ROAD_USE_LOOK } from "./roads";

/** A junction as elements: the mouth's paving, and one strip for each curb, sidewalk or verge that turns a corner. */

export const LAYOUT_JUNCTION = "civil.layout_junction";
type Elements = Readonly<Record<string, BimElement>>;

const solvedOf = (elements: Elements, id: string): SolvedJunction | null => {
  const j = junctionsSolved(elements).get(id);
  return j && !("refused" in j) ? j : null;
};

export const ROAD_JUNCTION_KIND_ROW: ElementKindItem = {
  kind: ROAD_JUNCTION_KIND,
  label: "Road junction",
  nature: "physical",
  viewCategory: "structure",
  scheduleListing: "stored_order",
  upgrade: { newForOlderPeers: true },
  play: {
    fields: [],
    shape(el, ctx) {
      const j = readRoadJunction(el);
      if (!j || !solvedOf(ctx.elements, j.id)) return null;
      const [through, side] = [j.throughRoadId, j.sideRoadId].map((r) => roadStrips(ctx.elements, r)[0]);
      if (!through || !side) return null;
      const { levelId, sideEnd, leftRadiusMm, rightRadiusMm, depthMm } = j;
      return { levelId, throughRoadId: guestRoadId(through), sideRoadId: guestRoadId(side), sideEnd, leftRadiusMm, rightRadiusMm, depthMm };
    },
    blank: { name: "Junction" },
  },
  shape: {
    fields: [
      { name: "levelId", form: "text" }, { name: "name", form: "text", authored: true }, { name: "throughRoadId", form: "text", authored: true }, { name: "sideRoadId", form: "text", authored: true },
      { name: "sideEnd", form: "text", authored: true }, { name: "leftRadiusMm", form: "number", authored: true }, { name: "rightRadiusMm", form: "number", authored: true },
      { name: "depthMm", form: "number", optional: true, authored: true },
    ],
    accepts: (record) => readRoadJunction(record) !== null,
  },
  read: (record) => (readRoadJunction(record) ? { ok: true } : { ok: false, reason: "This road junction can't be read." }),
  tagText: (el) => readRoadJunction(el)?.name ?? null,
  solid: (el, ctx) => {
    const j = readRoadJunction(el), solved = j && solvedOf(ctx.elements, j.id);
    if (!j || !solved) return null;
    const { outline, triangles } = solved.mouth, n = outline.length, depth = j.depthMm ?? ROAD_SKIN_MM;
    const indices: number[] = [];
    for (let i = 0; i < triangles.length; i += 3) {
      const [a = 0, b = 0, c = 0] = triangles.slice(i, i + 3);
      indices.push(a, b, c, a + n, c + n, b + n);
    }
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      indices.push(i, i + n, k, k, i + n, k + n);
    }
    return {
      form: "mesh", positionsMm: [...outline.flatMap((p) => [p.x, p.y, p.z]), ...outline.flatMap((p) => [p.x, p.y, p.z - depth])], indices,
      materialId: instanceMaterialId(el) ?? ROAD_USE_LOOK.lane, category: "structure", role: "architecture",
    };
  },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const solved = solvedOf(ctx.elements, el.id);
    return solved ? [{ form: "polyline", points: solved.mouth.outline.map(({ x, y }) => ({ x, y })), closed: true, pen: "thin" }] : null;
  },
};

const cornerDrawn = (el: BimElement, elements: Elements) => {
  const c = readRoadCorner(el), solved = c && cornerOf(elements, c);
  return c && solved && c.innerMm + c.widthMm < solved.radiusMm ? { c, solved, section: cornerSection(c, solved) } : null;
};

export const ROAD_CORNER_KIND_ROW: ElementKindItem = {
  kind: ROAD_CORNER_KIND,
  label: "Road corner strip",
  nature: "physical",
  viewCategory: "structure",
  scheduleListing: "stored_order",
  upgrade: { newForOlderPeers: true },
  play: {
    fields: [],
    shape(el, ctx) {
      const c = readRoadCorner(el);
      if (!c || !cornerOf(ctx.elements, c)) return null;
      const { levelId, junctionId, corner, use, innerMm, widthMm, innerRiseMm, riseMm, depthMm } = c;
      return { levelId, junctionId, corner, use, innerMm, widthMm, innerRiseMm, riseMm, depthMm };
    },
    blank: { name: "Corner strip" },
  },
  shape: {
    fields: [
      { name: "levelId", form: "text" }, { name: "name", form: "text", authored: true }, { name: "junctionId", form: "id", authored: true }, { name: "corner", form: "text", authored: true }, { name: "use", form: "text", authored: true },
      { name: "innerMm", form: "number", authored: true }, { name: "widthMm", form: "number", authored: true }, { name: "innerRiseMm", form: "number", authored: true }, { name: "riseMm", form: "number", authored: true },
      { name: "depthMm", form: "number", optional: true, authored: true },
    ],
    accepts: (record) => readRoadCorner(record) !== null,
  },
  read: (record) => (readRoadCorner(record) ? { ok: true } : { ok: false, reason: "This road corner strip can't be read." }),
  tagText: (el) => readRoadCorner(el)?.name ?? null,
  solid: (el, ctx) => {
    const found = cornerDrawn(el, ctx.elements);
    const body = found && stripBody(found.solved.path, found.section, found.c.depthMm ?? ROAD_SKIN_MM);
    return found && body ? { form: "mesh", ...body, materialId: instanceMaterialId(el) ?? ROAD_USE_LOOK[found.c.use], category: "structure", role: "architecture" } : null;
  },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    const found = cornerDrawn(el, ctx.elements), stations = found && roadStations(found.solved.path);
    return found && stations ? [{ form: "polyline", points: stripOutline(stations, found.section), closed: true, pen: found.c.use === "curb" ? "medium" : "thin" }] : null;
  },
};

/** Plan area of a corner strip or a junction's mouth, mm², or null when it isn't drawn. */
export function junctionPartAreaOf(elements: Elements, el: BimElement): number | null {
  if (readRoadJunction(el)) return solvedOf(elements, el.id)?.mouth.areaMm2 ?? null;
  const found = cornerDrawn(el, elements);
  return found && stripAreaMm2(found.solved.path, found.section);
}

export const ROAD_JUNCTION_MEASURE_RULE: MeasureRuleDef = {
  id: ROAD_JUNCTION_KIND,
  label: "Road junctions",
  kinds: [ROAD_JUNCTION_KIND, ROAD_CORNER_KIND],
  measures: [
    { key: "qto.area", kind: "area", unit: "m2", from: "plan area of the mouth, or of the strip round the corner", label: "Area", primary: true },
    { key: "qto.volume", kind: "volume", unit: "m3", from: "plan area times the stated depth", label: "Volume" },
    { key: "qto.count", kind: "count", unit: "ea", from: "one per element", label: "Count" },
  ],
  measure(el, elements): Readonly<Record<string, number>> {
    const area = junctionPartAreaOf(elements, el), depth = (readRoadJunction(el) ?? readRoadCorner(el))?.depthMm;
    return { ...(area === null ? {} : { "qto.area": area / 1e6, ...(depth !== undefined ? { "qto.volume": (area * depth) / 1e9 } : {}) }), "qto.count": 1 };
  },
  reads(el, elements): readonly string[] {
    const c = readRoadCorner(el), j = c ? liveJunction(elements, c.junctionId) : readRoadJunction(el);
    return [...(c ? [c.junctionId] : []), ...(j ? junctionReads(elements, j) : [])];
  },
};

const id = z.string().trim().min(1).max(120);
const mm = z.number().finite();
export const layoutJunctionSchema = z.strictObject({
  type: z.literal(LAYOUT_JUNCTION),
  junctionId: id,
  name: id,
  throughRoadId: id,
  sideRoadId: id,
  /** Which end of the side road's centreline is at the junction. Absent: the nearer one. */
  sideEnd: z.enum(["start", "end"]).optional(),
  leftRadiusMm: mm.positive().max(1_000_000),
  rightRadiusMm: mm.positive().max(1_000_000),
  /** The mouth's paving. Absent: the side road's lane beside its centreline. */
  depthMm: mm.min(1).max(10_000).optional(),
  materialId: id.optional(),
  replace: z.boolean().optional(),
});

/** The end of the side road nearer the through road's centreline, or null when a road can't be read. */
function nearerEnd(elements: Elements, throughRoadId: string, sideRoadId: string): RoadJunction["sideEnd"] | null {
  const [through, side] = [throughRoadId, sideRoadId].map((r) => { const s = roadStrips(elements, r)[0], p = s && pathOfStrip(elements, s); return p && !("problem" in p) ? p : null; });
  if (!through || !side) return null;
  const line = (roadStations(through) ?? []).map((s) => s.point);
  const [start = Infinity, end = Infinity] = [side.fromMm, side.toMm].map((station) => {
    const p = roadStationAt(side, station)?.point;
    if (!p) return Infinity;
    return Math.min(...line.slice(1).map((b, i) => {
      const a = line[i] ?? b, dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
      return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
    }));
  });
  return start < end ? "start" : "end";
}

function layoutJunction(model: ModelState, command: PackCommand): ExecuteResult {
  const parsed = layoutJunctionSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", `This junction isn't valid: ${parsed.error.issues[0]?.path.join(".") ?? ""} ${parsed.error.issues[0]?.message ?? ""}`.trim());
  const data = parsed.data, units = unitSystemOf(model);
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const junctionId = asElementId(data.junctionId);
  const before = model.elements[junctionId];
  if (before && !(readRoadJunction(before) && data.replace)) refuse("invalid_value", readRoadJunction(before) ? `${data.name} is already in the model. Pass replace: true to change it.` : `${data.junctionId} is already used by something else. Give the junction another id.`, [junctionId]);
  const sideEnd = data.sideEnd ?? nearerEnd(model.elements, data.throughRoadId, data.sideRoadId) ?? "end";
  const input = { throughRoadId: data.throughRoadId, sideRoadId: data.sideRoadId, sideEnd, leftRadiusMm: data.leftRadiusMm, rightRadiusMm: data.rightRadiusMm };
  const solved = solveJunction(model.elements, input, units);
  if ("refused" in solved) refuse("invalid_value", `${data.name} can't be laid out because ${solved.refused}.`);
  for (const r of junctionReads(model.elements, data)) reader.get(r);
  const other = junctionConflict(model.elements, { id: data.junctionId, name: data.name, throughRoadId: data.throughRoadId, solved });
  if (other) refuse("invalid_value", `${data.name} would take part of ${data.throughRoadId} or ${data.sideRoadId} that ${other.name} already takes. Move them apart or use smaller radii.`, [asElementId(other.id)]);

  const side = roadStrips(model.elements, data.sideRoadId);
  const level = side[0] && alignmentPath(model.elements, side[0].alignmentId);
  if (!level) refuse("invalid_value", `${data.sideRoadId} has no centreline.`);
  const lane = side.filter((s) => s.innerMm === 0).sort((a, b) => a.id.localeCompare(b.id))[0];
  const laneMaterial = lane?.values?.[MATERIAL_ID_KEY];
  const depthMm = data.depthMm ?? lane?.depthMm, materialId = data.materialId ?? (typeof laneMaterial === "string" ? laneMaterial : undefined);
  if (materialId !== undefined && !materialIn(working, materialId)) refuse("invalid_value", `There's no material ${materialId} in this model or its add-ons.`);
  const touched: ElementId[] = [];
  const old = new Map(roadCorners(model.elements, data.junctionId).map((c) => [String(c.id), c]));
  const write = (kind: string, row: ElementKindItem, elementId: string, fields: object, material: string | undefined): void => {
    const at = asElementId(elementId), was = working[at];
    if (was && (String(was.kind) !== kind || (kind === ROAD_CORNER_KIND && !old.has(elementId)))) refuse("invalid_value", `${elementId} is already used by something else. Give the junction another id.`, [at]);
    const { [MATERIAL_ID_KEY]: _material, ...kept } = (kind === ROAD_JUNCTION_KIND ? readRoadJunction(was) : readRoadCorner(was))?.values ?? {};
    const values = { ...kept, ...(material !== undefined ? { [MATERIAL_ID_KEY]: material } : {}) };
    working[at] = packElementRecord([row], {
      id: at, kind, version: was?.version ?? 0, authoredRev: was?.authoredRev ?? {}, partition: was?.partition ?? level.element.partition,
      levelId: level.path.levelId, ...fields, ...(Object.keys(values).length > 0 ? { values } : {}),
    });
    touched.push(at);
    old.delete(elementId);
  };
  write(ROAD_JUNCTION_KIND, ROAD_JUNCTION_KIND_ROW, data.junctionId, { name: data.name, ...input, ...(depthMm !== undefined ? { depthMm } : {}), classId: ROAD_CLASS.pavement }, materialId);
  for (const corner of ["left", "right"] as const) {
    for (const [i, o] of solved.outer.entries()) {
      const material = o.strip.values?.[MATERIAL_ID_KEY];
      write(ROAD_CORNER_KIND, ROAD_CORNER_KIND_ROW, `${data.junctionId}-${corner === "left" ? "l" : "r"}${i + 1}`, cornerFields(data.junctionId, corner, o), typeof material === "string" ? material : undefined);
    }
  }
  const removedIds = [...old.keys()].map(asElementId);
  for (const gone of removedIds) {
    reader.get(gone);
    delete working[gone];
  }
  return finish(reader, working, touched, [], () => [], { ...(removedIds.length > 0 ? { removedIds } : {}), summary: [`Laid out ${data.name}: its mouth and ${touched.length - 1} corner ${touched.length === 2 ? "strip" : "strips"}.`] });
}

const round = (n: number): number => Math.round(n * 1000) / 1000 + 0;
type CornerFields = Pick<RoadCornerStrip, "name" | "junctionId" | "corner" | "use" | "innerMm" | "widthMm" | "innerRiseMm" | "riseMm" | "depthMm"> & { readonly classId: string };
/** What a corner strip stores: the through road's strip, measured from the lane edge. */
function cornerFields(junctionId: string, corner: JunctionCorner, { strip, innerMm, innerRiseMm }: SolvedJunction["outer"][number]): CornerFields {
  return {
    name: `${ROAD_USE_LABEL[strip.use]}, ${corner} corner`, junctionId, corner, use: strip.use, innerMm: round(innerMm), widthMm: strip.widthMm, innerRiseMm: round(innerRiseMm), riseMm: strip.riseMm,
    ...(strip.depthMm !== undefined ? { depthMm: strip.depthMm } : {}), classId: roadClassOf(strip.use),
  };
}

/** Whether a junction's corner strips are still the ones its roads would give it. */
export function cornersMatch(elements: Elements, junctionId: string, solved: SolvedJunction): boolean {
  const stored = roadCorners(elements, junctionId);
  if (stored.length !== solved.outer.length * 2) return false;
  return (["left", "right"] as const).every((corner) => solved.outer.every((o) => {
    const want = cornerFields(junctionId, corner, o);
    return stored.some((c) => c.corner === corner && c.use === want.use && (["innerMm", "widthMm", "innerRiseMm", "riseMm"] as const).every((k) => Math.abs(c[k] - want[k]) <= 1) && c.depthMm === want.depthMm);
  }));
}

export const LAYOUT_JUNCTION_COMMAND: PackCommandDef = { type: LAYOUT_JUNCTION, schema: layoutJunctionSchema, execute: (model, command) => guard(() => layoutJunction(model, command)) };

export const JUNCTION_BROKEN_RULE = "civil.road_junction_broken";
/** A junction whose roads moved apart has no paving, and one whose roads changed width no longer meets them. */
export const ROAD_JUNCTION_LINT_RULES: readonly RuleDef[] = [{
  id: JUNCTION_BROKEN_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "Road junction that no longer fits its roads",
  scope: "element",
  kinds: [ROAD_JUNCTION_KIND, ROAD_CORNER_KIND],
  reads: [ROAD_JUNCTION_KIND, ROAD_CORNER_KIND, "civil.road_strip", "component", "level"],
  run(ctx, el) {
    const elements = ctx.model.elements;
    const j = readRoadJunction(el), c = readRoadCorner(el);
    let why: string | null = null;
    if (j) {
      const solved = junctionsSolved(elements, unitSystemOf(ctx.model)).get(j.id);
      if (!solved) return;
      if ("refused" in solved) why = `${j.name} isn't drawn because ${solved.refused}.`;
      else if (!cornersMatch(elements, j.id, solved)) why = `The corners of ${j.name} aren't the curb and sidewalk its roads have now. Lay it out again with replace.`;
    } else if (c && !liveJunction(elements, c.junctionId)) why = `${c.name} is left over from a junction that was deleted. Delete it too.`;
    if (!why) return;
    const line = j && roadStrips(elements, j.throughRoadId)[0], found = line ? alignmentPath(elements, line.alignmentId) : null, at = found?.path.start ?? { x: 0, y: 0 };
    const ft = (value: number): number => to(qty("length", value, "mm"), "ft");
    ctx.emit({ rule: JUNCTION_BROKEN_RULE, severity: "error", elementIds: [el.id], at: { level: ctx.levelNameOf(el), x_ft: ft(at.x), y_ft: ft(at.y), z_ft: ft(found?.levelMm ?? 0) }, message: why });
  },
}];
