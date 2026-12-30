/**
 * @jest-environment node
 *
 * A precast member goes out as its real outline (#1209, #1217): an unblocked
 * precast beam's body in the file is an `IfcExtrudedAreaSolid` of its
 * `IfcArbitraryClosedProfileDef` swept along the beam's axis with plumb ends,
 * so other tools see its real cross-section and MutinyBIM's own importer
 * round-trips it natively with its class and section intact. A blocked-out
 * precast beam whose cross-section varies along its length still writes its
 * closed `IfcTriangulatedFaceSet` mesh so notches are never lost.
 */
import {
  asRevision,
  CLASS_POINT,
  CLASS_SOLIDS_POINT,
  DEFAULT_SETTINGS,
  elementClass,
  elementsAabb,
  elementTypeValue,
  extrudeSection,
  landImport,
  measureElement,
  sectionProperties,
  type Beam,
  type BimElement,
  type ModelState,
  type SectionPoint,
} from "@permitzip/bim-kernel";
import { activePackSet, contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { encodeBlockouts, BLOCKOUTS_KEY } from "../../bim-pack-structural/src/blockouts";
import { precastSectionById } from "../../bim-pack-structural/src/sections-precast";
import { to } from "@permitzip/bim-units";
import { exportIfc, importIfc, readIfcSource, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { num, ofType, ref, refs, text } from "./a13a-ifc-support";

const PROJECT = { id: "6c1e9a52-4b7d-4f08-9a3e-d25b8c71f904", name: "Precast export" };
const READ = { sourceId: "rt", label: "Round trip", disciplines: ["architecture", "structure"] } as const;
const FT = 304.8;
const IN = 25.4;

const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function bay(rise: number, widthIn?: number): ModelState {
  const m = twoLevels("precast-export");
  const section = widthIn === undefined ? "12DT30" : "12DT34+3";
  m.ok({
    type: "create_element",
    elementId: "dt1",
    levelId: "L2",
    kind: "beam",
    classId: "struct.beam_precast",
    label: section,
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } },
    baseOffsetMm: 0,
    endOffsetMm: rise,
    values: { "struct.section": section, ...(widthIn === undefined ? {} : { "struct.flange_width": widthIn * IN }), mark: "DT-1" },
  });
  return m.head;
}

function bodyItemsOf(file: StepFile, product: ReadEntity): ReadEntity[] {
  const shape = file.entities.get(ref(product, 6)) as ReadEntity;
  const [rep] = refs(shape, 2).map((id) => file.entities.get(id) as ReadEntity);
  return refs(rep as ReadEntity, 3).map((id) => file.entities.get(id) as ReadEntity);
}

function profilePoints(file: StepFile, solid: ReadEntity): readonly SectionPoint[] {
  const profile = file.entities.get(ref(solid, 0)) as ReadEntity;
  expect(profile.type).toBe("IFCARBITRARYCLOSEDPROFILEDEF");
  const polyline = file.entities.get(ref(profile, 2)) as ReadEntity;
  const pts = refs(polyline, 0).map((key) => {
    const coords = file.entities.get(key)?.args[0];
    if (coords?.kind !== "list") throw new Error("missing profile point");
    const [x, y] = coords.items.map((v) => (v.kind === "number" ? v.value : NaN));
    return { x: x!, y: y! };
  });
  expect(pts.length).toBeGreaterThanOrEqual(4);
  expect(pts[0]).toEqual(pts[pts.length - 1]);
  return pts.slice(0, -1);
}

function roundTrip(model: ModelState, edit: (text: string) => string = (s) => s) {
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-16T00:00:00" });
  const ifcText = edit(out.text);
  const back = importIfc(ifcText, { model: emptyModel(), referenceId: "ref", sourceKey: "rt", ...READ });
  const after = landImport(emptyModel(), back.records).model;
  const byGuid = new Map<string, BimElement>();
  for (const r of Object.values(after.elements)) if ("provenance" in r && r.provenance?.ifcGlobalId) byGuid.set(r.provenance.ifcGlobalId, r);
  return {
    out,
    back,
    after,
    file: readStep(ifcText),
    of: (id: string) => byGuid.get(out.report.globalIds[id] ?? ""),
  };
}

it.each([
  { rise: 0 }, { rise: 900 }, { rise: -900 },
  { rise: 900, widthIn: 114 }, { rise: 0, widthIn: 80.95 }, { rise: -900, widthIn: 151 },
])("writes an unblocked double tee as an extruded arbitrary closed profile with exact volume for %j", (sample) => {
  const { rise } = sample;
  const widthIn = "widthIn" in sample ? sample.widthIn : undefined;
  const model = bay(rise, widthIn);
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-16T00:00:00" });
  const file = readStep(out.text);
  const product = ofType(file, "IFCBEAM").find((b) => text(b, 0) === out.report.globalIds["dt1"]);
  if (!product) throw new Error("dt1 was not written");
  const items = bodyItemsOf(file, product);
  expect(items.map((i) => i.type)).toEqual(["IFCEXTRUDEDAREASOLID"]);
  const solid = items[0]!;
  const ring = profilePoints(file, solid);
  // For 12DT34+3 only the two-inch flange and the two tapered stems
  // contribute, never the three-inch site-cast topping.
  const expectedArea = widthIn === undefined ? to(precastSectionById("12DT30")!.area, "mm2") : (470.4 + 2 * widthIn) * IN ** 2;
  const profileArea = sectionProperties(ring).areaMm2;
  expect(profileArea / expectedArea).toBeCloseTo(1, 4);
  const xs = ring.map((c) => c.x);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo((widthIn ?? 144) * IN, 2);
  if (widthIn !== undefined) expect(out.text).toContain("FlangeWidth");
  const sweepLength = num(solid, 3);
  expect(sweepLength).toBeCloseTo(Math.hypot(60 * FT, rise), 3);
  // Check the world endpoints and vertical bounds through the IFC reader.
  const source = readIfcSource(out.text, READ);
  const imported = source.products.find((p) => p.sourceId === out.report.globalIds["dt1"])!;
  const [ext] = imported.geometry.extrusions;
  if (!ext) throw new Error("missing extrusion");
  const depthMm = (widthIn === undefined ? 30 : 34) * IN;
  // Volume of oblique extrusion = area in end plane * projection of sweep onto end-plane normal (= plan run).
  expect((profileArea * ext.along.x) / (expectedArea * 60 * FT)).toBeCloseTo(1, 4);
  const startZs = ext.base.map((p) => p.z);
  expect(Math.max(...startZs)).toBeCloseTo(4000, 1);
  expect(Math.min(...startZs)).toBeCloseTo(4000 - depthMm, 1);
  expect(ext.along.x).toBeCloseTo(60 * FT, 1);
  expect(ext.along.z).toBeCloseTo(rise, 1);
  // Neither a fallback rectangle nor a triangulated face set.
  expect(out.text).not.toMatch(/IFCRECTANGLEPROFILEDEF/);
  expect(out.text).not.toMatch(/IFCTRIANGULATEDFACESET/);
});

it("keeps a blocked-out precast beam as a triangulated mesh so its cuts are preserved", () => {
  const m = twoLevels("precast-blocked-export");
  const blockout = encodeBlockouts([{ alongMm: 20 * FT, side: "right", lengthMm: 20 * IN, depthMm: 10 * IN }]);
  m.ok({
    type: "create_element",
    elementId: "dt-cut",
    levelId: "L2",
    kind: "beam",
    classId: "struct.beam_precast",
    label: "12DT34",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 40 * FT, y: 0 } },
    values: { "struct.section": "12DT34", [BLOCKOUTS_KEY]: blockout, mark: "DT-CUT" },
  });
  const { out, back, file, of } = roundTrip(m.head);
  const product = ofType(file, "IFCBEAM").find((b) => text(b, 0) === out.report.globalIds["dt-cut"]);
  if (!product) throw new Error("dt-cut was not written");
  expect(bodyItemsOf(file, product).map((i) => i.type)).toEqual(["IFCTRIANGULATEDFACESET"]);
  expect(of("dt-cut")).toBeUndefined();
  expect(back.report.classes.find((c) => c.label === "Precast concrete beams")).toMatchObject({
    converted: 0,
    linked: [{ reason: "its shape is a mesh", count: 1 }],
  });
});

describe("precast beams round-trip natively through IFC (#1217)", () => {
  it("round-trips a 12DT30 and an L42/24 (level and diagonal) with start, end, top, bottom and asymmetric bounds within 1 mm", () => {
    const m = twoLevels("precast-rt-core");
    const add = (
      id: string,
      section: string,
      start: { x: number; y: number },
      end: { x: number; y: number },
      offsetMm = 0,
      vertical: "top" | "center" | "bottom" = "top",
      extraValues: Record<string, string | number> = {},
    ) => {
      m.ok({
        type: "create_element",
        elementId: id,
        levelId: "L2",
        kind: "beam",
        classId: "struct.beam_precast",
        label: section,
        placement: { kind: "line", start, end },
        values: { "struct.section": section, mark: id.toUpperCase(), ...extraValues },
      });
      m.ok({
        type: "set_element_placement",
        elementId: id,
        placement: { kind: "line", levelId: "L2", start, end, startOffsetMm: offsetMm, endOffsetMm: offsetMm, lateral: "center", vertical },
      });
    };

    add("dt-level", "12DT30", { x: 0, y: 0 }, { x: 60 * FT, y: 0 }, 0, "top");
    add("lb-level", "L42/24", { x: 0, y: 12000 }, { x: 36 * FT, y: 12000 }, 250, "top");
    add("dt-diag", "12DT30", { x: 1000, y: 20000 }, { x: 13000, y: 29000 }, -150, "bottom");
    add("lb-diag", "L42/24", { x: 2000, y: 35000 }, { x: 11000, y: 47000 }, 500, "center");
    add("it-level", "IT42/24", { x: 0, y: 55000 }, { x: 30 * FT, y: 55000 }, 0, "top");
    add("sp-level", "SP72/8", { x: 0, y: 65000 }, { x: 30 * FT, y: 65000 }, 42 * IN, "top");
    add("rb-level", "RB24/16", { x: 0, y: 75000 }, { x: 20 * FT, y: 75000 }, 0, "top");
    add("dt-cut-flange", "12DT34+3", { x: 0, y: 85000 }, { x: 50 * FT, y: 85000 }, 0, "top", { "struct.flange_width": 114 * IN });
    add("dt-min-flange", "12DT34+3", { x: 0, y: 95000 }, { x: 50 * FT, y: 95000 }, 0, "top", { "struct.flange_width": 80.95 * IN });

    const ids = ["dt-level", "lb-level", "dt-diag", "lb-diag", "it-level", "sp-level", "rb-level", "dt-cut-flange", "dt-min-flange"] as const;
    const { out, back, after, of } = roundTrip(m.head);
    expect(out.text).not.toMatch(/IFCTRIANGULATEDFACESET/);
    expect(back.report.classes.find((c) => c.label === "Precast concrete beams")).toMatchObject({ converted: ids.length, linked: [] });

    for (const id of ids) {
      const before = m.head.elements[id] as Beam;
      const got = of(id);
      if (got?.kind !== "beam") throw new Error(`${id} did not round-trip as a beam`);
      expect(got.classId).toBe("struct.beam_precast");
      expect(got.sectionOutline).toBeUndefined();
      expect(elementTypeValue(after.elements, got, "struct.section")).toBe(elementTypeValue(m.head.elements, before, "struct.section"));
      expect(elementTypeValue(after.elements, got, "struct.flange_width")).toBe(elementTypeValue(m.head.elements, before, "struct.flange_width"));
      expect(Math.hypot(got.start.x - before.start.x, got.start.y - before.start.y)).toBeLessThan(1);
      expect(Math.hypot(got.end.x - before.end.x, got.end.y - before.end.y)).toBeLessThan(1);
      const beforeBox = elementsAabb(m.head, [before.id])!;
      const afterBox = elementsAabb(after, [got.id])!;
      for (const axis of ["x", "y", "z"] as const) {
        expect(Math.abs(afterBox.min[axis] - beforeBox.min[axis])).toBeLessThan(1);
        expect(Math.abs(afterBox.max[axis] - beforeBox.max[axis])).toBeLessThan(1);
      }
      const beforeQto = measureElement(m.head.elements, before)!.values;
      const afterQto = measureElement(after.elements, got)!.values;
      expect(afterQto["qto.volume"]).toBeCloseTo(beforeQto["qto.volume"]!, 4);
      expect(afterQto["qto.mass"]).toBeCloseTo(beforeQto["qto.mass"]!, 2);
    }
  });

  it("refuses a precast beam whose section label disagrees with its extruded profile", () => {
    const m = twoLevels("precast-mismatch");
    m.ok({
      type: "create_element",
      elementId: "dt1",
      levelId: "L2",
      kind: "beam",
      classId: "struct.beam_precast",
      label: "12DT30",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } },
      values: { "struct.section": "12DT30", mark: "DT-1" },
    });
    const { back, of } = roundTrip(m.head, (s) => s.replace(/IFCLABEL\('12DT30'\)/g, "IFCLABEL('L42/24')"));
    expect(of("dt1")).toBeUndefined();
    expect(back.report.classes.find((c) => c.label === "Precast concrete beams")).toMatchObject({
      converted: 0,
      linked: [{ reason: "its drawn section does not match the stated catalogue profile", count: 1 }],
    });
  });

  it("keeps sloped precast beams (double tee and spandrel) linked with 'it slopes'", () => {
    const m = twoLevels("precast-sloped");
    m.ok({
      type: "create_element",
      elementId: "ramp-dt",
      levelId: "L2",
      kind: "beam",
      classId: "struct.beam_precast",
      label: "12DT30+3",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } },
      baseOffsetMm: 0,
      endOffsetMm: 900,
      values: { "struct.section": "12DT30+3", mark: "DT-R" },
    });
    m.ok({
      type: "create_element",
      elementId: "ramp-sp",
      levelId: "L2",
      kind: "beam",
      classId: "struct.beam_precast",
      label: "SP60/8",
      placement: { kind: "line", start: { x: 0, y: 5000 }, end: { x: 60 * FT, y: 5000 } },
      baseOffsetMm: 0,
      endOffsetMm: 900,
      values: { "struct.section": "SP60/8", mark: "SP-R" },
    });
    const { out, back, of } = roundTrip(m.head);
    expect(out.text).not.toMatch(/IFCTRIANGULATEDFACESET/);
    expect(of("ramp-dt")).toBeUndefined();
    expect(of("ramp-sp")).toBeUndefined();
    expect(back.report.classes.find((c) => c.label === "Precast concrete beams")).toMatchObject({
      converted: 0,
      linked: [{ reason: "it slopes", count: 2 }],
    });
  });

  it("exports any trade-neutral ClassSolidPart carrying a profile as an extruded arbitrary closed profile", () => {
    // Second consumer (non-structural add-on) supplying a custom C-channel profile on a mesh class solid without a catalogue.
    const channelProfile: readonly SectionPoint[] = [
      { x: -100, y: 0 },
      { x: -100, y: -300 },
      { x: 100, y: -300 },
      { x: 100, y: -270 },
      { x: -70, y: -270 },
      { x: -70, y: -30 },
      { x: 100, y: -30 },
      { x: 100, y: 0 },
    ];
    const customPack = definePack(
      { id: "zz", name: "Channel test", version: "1.0.0", kernel: "^1.13.0" },
      [
        contribute(CLASS_POINT, [{ id: "zz.channel_beam", label: "Custom channel beams", discipline: "structure", parent: "struct.beam" }]),
        contribute(CLASS_SOLIDS_POINT, [{
          classId: "zz.channel_beam",
          label: "Custom channel",
          solids(el, ctx) {
            if (el.kind !== "beam") return null;
            const zTop = ctx.floorMm + (el.placement?.kind === "line" ? el.placement.startOffsetMm : 0);
            const mesh = extrudeSection(channelProfile, el.start, el.end, zTop, zTop);
            if (!mesh) return null;
            return [{ shape: { form: "mesh", positionsMm: mesh.positionsMm, indices: mesh.indices, category: "structure", role: "architecture" }, profile: channelProfile }];
          },
        }]),
      ],
    );
    const packSet = PackSet.create([...activePackSet().packs, customPack]);
    withPackSet(packSet, () => {
      const m = twoLevels("custom-profile-pack");
      m.ok({
        type: "create_element",
        elementId: "ch1",
        levelId: "L2",
        kind: "beam",
        classId: "zz.channel_beam",
        label: "C300",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
        size: { widthMm: 200, depthMm: 300 },
      });
      const { out, after, file, of } = roundTrip(m.head);
      const product = ofType(file, "IFCBEAM").find((b) => text(b, 0) === out.report.globalIds["ch1"]);
      if (!product) throw new Error("ch1 was not written");
      const items = bodyItemsOf(file, product);
      expect(items.map((i) => i.type)).toEqual(["IFCEXTRUDEDAREASOLID"]);
      expect(profilePoints(file, items[0]!)).toHaveLength(channelProfile.length);
      expect(out.text).not.toMatch(/IFCTRIANGULATEDFACESET/);
      const got = of("ch1");
      if (got?.kind !== "beam") throw new Error("ch1 did not round-trip");
      expect(elementClass(after.elements, got)).toBe("zz.channel_beam");
      expect(Math.hypot(got.start.x - 0, got.start.y - 0)).toBeLessThan(1);
      expect(Math.hypot(got.end.x - 5000, got.end.y - 0)).toBeLessThan(1);
      const box = elementsAabb(after, [got.id])!;
      expect(box.max.z).toBeCloseTo(4000, 1);
      expect(box.min.z).toBeCloseTo(3700, 1);
    });
  });
});
