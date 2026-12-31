/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-937: duct fittings from an IFC file that leaves their kind unsaid. A 25 mm plate on the supply trunk's
 * end and a disc on a round duct's end come in as caps, each original duct length retained; a takeoff out of
 * the trunk's side above its centre line and one out of its top off it come in as taps set that far across the face.
 * An elbow whose surface isn't read comes in because the arc its section is swept along runs from one of its openings to
 * the other.
 * A drain at exactly 1/4 in. per ft comes in too, and one at 1/16 as the file draws it.
 * Shown only on G-937, far east and clear of every other sheet.
 */
import { segmentRings, sheetProof, slopeAssessment, validateModel, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { IFC_FITTINGS_DRAIN_ID, IFC_FITTINGS_DRAIN_SYSTEM_ID, IFC_FITTINGS_ELBOW_ID, IFC_FITTINGS_FLAT_DRAIN_ID, IFC_FITTINGS_IDS, IFC_FITTINGS_ORIGIN, IFC_FITTINGS_ROUND_ID, IFC_FITTINGS_SHOWCASE_GROUP, IFC_FITTINGS_SHOWCASE_SHEET, IFC_FITTINGS_TRUNK_ID, IFC_FITTINGS_UPRIGHT_ID, IFC_FITTINGS_UPRIGHT_TURNED_ID, ifcFittingsSource } from "../src/seed/showcase-ifc-fittings";

const model: ModelState = createShowcaseDemoModel("showcase-g937");
const demoIds = new Set(IFC_FITTINGS_IDS);
const { x: X0, y: Y0 } = IFC_FITTINGS_ORIGIN;
const fitting = (id: string | undefined) => (id ? model.elements[id] : undefined) as RunFitting | undefined;

it("lands the trunk at its joint, with its two takeoffs set off the centre of their faces", () => {
  const trunk = model.elements[IFC_FITTINGS_TRUNK_ID] as RunSegment | undefined;
  expect(trunk?.kind).toBe("run_segment");
  expect([trunk?.start, trunk?.end]).toEqual([{ x: X0 + 1000, y: Y0, z: 3150 }, { x: X0 + 7000, y: Y0, z: 3150 }]);
  expect(trunk?.size).toEqual({ shape: "rect", width: 600, height: 300 });
  expect(fitting(trunk?.links.start?.elementId)).toMatchObject({ fittingType: "cap", position: { x: X0 + 975, y: Y0, z: 3150 } });
  expect(trunk?.branches.map((id) => fitting(id)?.host).sort((a, b) => (a?.s ?? 0) - (b?.s ?? 0))).toEqual([
    { segmentId: IFC_FITTINGS_TRUNK_ID, s: 2000, side: 1, t: -60 },
    { segmentId: IFC_FITTINGS_TRUNK_ID, s: 4000, side: 1, face: "top", t: -150 },
  ]);
});

it("lands the round duct at its joint, level though the file draws it rising 0.05 mm, and the cap at its far face", () => {
  const round = model.elements[IFC_FITTINGS_ROUND_ID] as RunSegment | undefined;
  expect([round?.start, round?.end]).toEqual([{ x: X0 + 1000, y: Y0 - 3000, z: 3150 }, { x: X0 + 6000, y: Y0 - 3000, z: 3150 }]);
  expect(fitting(round?.links.end?.elementId)).toMatchObject({ fittingType: "cap", position: { x: X0 + 6020, y: Y0 - 3000, z: 3150 } });
});

it("lands the elbow at its ducts' corner, with both drawn on to it", () => {
  const corner = { x: X0 + 2000, y: Y0 + 1200, z: 3150 };
  const elbow = fitting(IFC_FITTINGS_ELBOW_ID);
  expect(elbow).toMatchObject({ fittingType: "elbow", position: corner });
  const ducts = elbow?.ports.map((p) => (p.link ? model.elements[p.link.elementId] : undefined)) as RunSegment[];
  expect(ducts.map((d) => [d.start, d.end])).toEqual([[{ x: X0 + 800, y: Y0 + 1200, z: 3150 }, corner], [corner, { x: X0 + 2000, y: Y0 + 2850, z: 3150 }]]);
});

it.each([[IFC_FITTINGS_UPRIGHT_ID, 0], [IFC_FITTINGS_UPRIGHT_TURNED_ID, 30]])("draws the upright duct %s with its 600 side turned %d° from east-west, as the file has it", (riserId, deg) => {
  const riser = model.elements[riserId] as RunSegment;
  const { a, b } = segmentRings(model.elements, riser).start;
  const long = Math.hypot(a.x, a.y) > Math.hypot(b.x, b.y) ? a : b;
  expect(Math.hypot(long.x, long.y) * 2).toBeCloseTo(600, 1);
  const turn = ((Math.atan2(long.y, long.x) * 180) / Math.PI + 180) % 180;
  expect(Math.min(Math.abs(turn - deg), 180 - Math.abs(turn - deg))).toBeLessThan(0.01);
});

it("lands the drain at exactly its least slope, its end heights on the grid a drawn drain is stored on", () => {
  const drain = model.elements[IFC_FITTINGS_DRAIN_ID] as RunSegment;
  expect(drain).toMatchObject({ kind: "run_segment", systemId: IFC_FITTINGS_DRAIN_SYSTEM_ID, start: { x: X0 + 1200, y: Y0 - 1700, z: 2900 }, end: { x: X0 + 6000.07, y: Y0 - 1700, z: 2799.999 } });
  // The file has it at exactly 1/4 in. per ft.
  const [read] = ifcFittingsSource().products.filter((p) => p.name?.startsWith("Drain"));
  const along = read!.geometry.extrusions[0]!.along;
  expect(-along.z / along.x).toBeCloseTo(1 / 48, 12);
  expect(slopeAssessment(drain, 0.25)).not.toBe("below");
});

it("lands the flat drain as drawn, with its slope at import", () => {
  const flat = model.elements[IFC_FITTINGS_FLAT_DRAIN_ID] as RunSegment;
  expect(flat).toMatchObject({ kind: "run_segment", systemId: IFC_FITTINGS_DRAIN_SYSTEM_ID, start: { x: X0 + 1200, y: Y0 - 2200, z: 2900 } });
  expect(flat.start.z - flat.end.z).toBeCloseTo(4800.07 / 192, 5);
  expect(flat.provenance?.ifcSlopeAtImport).toBeCloseTo(1 / 16, 6);
  expect((model.elements[IFC_FITTINGS_DRAIN_ID] as RunSegment).provenance?.ifcSlopeAtImport).toBeUndefined();
});

it("puts G-937 in the sheet list once, with its plans and elevation showing only the demo", () => {
  expect(model.elements[IFC_FITTINGS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-937" });
  for (const unitSystem of ["imperial", "metric"] as const) {
    const switched = { ...model, settings: { ...model.settings, unitSystem } };
    expect(sheetProof(switched, IFC_FITTINGS_SHOWCASE_SHEET).findings).toEqual([]);
  }
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-937")).toHaveLength(1);
  expect(model.elements[IFC_FITTINGS_SHOWCASE_GROUP]).toMatchObject({ kind: "organization", entry: { type: "group", defaultVisibility: "hide" } });
  expect(Object.values(model.elements).filter((e) => Reflect.get(e, "groupId") === IFC_FITTINGS_SHOWCASE_GROUP).map((e) => e.id).sort()).toEqual([...demoIds].sort());
});

it("keeps clear of the rest of the Showcase", () => {
  const near = (p: { x: number; y: number }) => p.x > X0 - 5_000 && p.x < X0 + 13_000 && p.y > Y0 - 9_000 && p.y < Y0 + 9_000;
  const others = Object.values(model.elements).filter((el) => {
    if (demoIds.has(el.id)) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number }; placement?: { outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } } };
    return [r.position, r.start, r.end, ...(r.outline ?? []), r.placement?.start, r.placement?.end, ...(r.placement?.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
  });
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  expect(validateModel(model).filter((i) => i.elementIds?.some((id) => demoIds.has(id) || id.includes("g937")))).toEqual([]);
});
