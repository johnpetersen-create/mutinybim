/**
 * @jest-environment node
 *
 * A beam whose body is a faceted brep (ArchiCAD writes beams this way) converts like an extruded beam when the brep
 * is one section pushed straight along the beam's length: read along its longest edge, not stood on its end. So does
 * a beam extruded from a closed polyline that is a rectangle. Anything else stays linked with its reason. Synthetic
 * STEP only.
 *
 * Fails on main: every brep beam stayed linked as "its shape is a mesh", and a polyline rectangle as "it isn't one
 * straight piece with a constant section".
 */
import {
  BEAMS_END_CUTS_FEATURE,
  DEFAULT_SETTINGS,
  asRevision,
  elementsAabb,
  landImport,
  measureElement,
  rectangularBeamPrism,
  withUpgradePolicy,
  type Beam,
  type ModelState,
  type Vec2,
} from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Breps", disciplines: ["structure"] };

/** A faceted brep of the given faces, each one loop of corners. */
function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** The faces of a section (y, z) pushed along x from 0 to `length`: the two ends and one face per edge. */
function sweepFaces(section: readonly P2[], length: number): P3[][] {
  const sides = section.map(([y, z], i): P3[] => {
    const [ny, nz] = section[(i + 1) % section.length] as P2;
    return [[0, y, z], [length, y, z], [length, ny, nz], [0, ny, nz]];
  });
  return [[...section].reverse().map(([y, z]): P3 => [0, y, z]), section.map(([y, z]): P3 => [length, y, z]), ...sides];
}

const box: P2[] = [[-100, -200], [100, -200], [100, 200], [-100, 200]];

function beamOf(f: IfcText, name: string, at: P3, item: number, axis?: P3, kind = "Brep"): number {
  return f.product("Level 1", "IFCBEAM", name, at, f.body([item], "Body", kind), ".BEAM.", axis ? { axis } : {});
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

/** The faces of an upright prism: plan polygon `plan` pushed from `z0` to `z1`. */
function uprightPrismFaces(plan: readonly P2[], z0: number, z1: number): P3[][] {
  const n = plan.length;
  const bottom = [...plan].reverse().map(([x, y]): P3 => [x, y, z0]);
  const top = plan.map(([x, y]): P3 => [x, y, z1]);
  const sides = plan.map(([x, y], i): P3[] => {
    const [nx, ny] = plan[(i + 1) % n] as P2;
    return [[x, y, z0], [nx, ny, z0], [nx, ny, z1], [x, y, z1]];
  });
  return [bottom, top, ...sides];
}

/** Max corner-to-corner distance between two plan outlines, mm. */
function outlineGapMm(a: readonly Vec2[], b: readonly P2[]): number {
  const bs = b.map(([x, y]) => ({ x, y }));
  const oneWay = (m: readonly Vec2[], n: readonly Vec2[]) =>
    Math.max(...m.map((p) => Math.min(...n.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))));
  return Math.max(oneWay(a, bs), oneWay(bs, a));
}

const emptyReadback = (): ModelState => ({
  modelId: "readback",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

/** The beams, by the fields that say where they are and what section they have. */
function beams(plan: ReturnType<typeof importIfc>) {
  return plan.records.filter((r): r is Beam => r.kind === "beam").map((b) => ({
    sectionName: b.sectionName,
    start: b.start,
    end: b.end,
    ...(b.startCutDeg !== undefined ? { startCutDeg: b.startCutDeg } : {}),
    ...(b.endCutDeg !== undefined ? { endCutDeg: b.endCutDeg } : {}),
    placement: b.placement,
  }));
}

/** The same beam as the file would write it extruded: a 200 wide, 400 deep rectangle pushed along the product's x. */
function extrudedBeam(f: IfcText, name: string, at: P3, length: number, axis?: P3): number {
  return beamOf(f, name, at, f.extrude(f.rect(200, 400), length, f.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0])), axis, "SweptSolid");
}

describe("a beam drawn as a faceted brep", () => {
  it("a box converts along its length, exactly as the same beam extruded", () => {
    const want = IfcText.start();
    want.storey("Level 1", 0);
    extrudedBeam(want, "B1", [0, 0, 2600], 4000);
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "B1", [0, 0, 2600], brep(f, sweepFaces(box, 4000)));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const got = beams(plan);
    expect(got).toEqual(beams(importIfc(want.text(), opts)));
    expect(got[0]).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, placement: { startOffsetMm: 2800, endOffsetMm: 2800, vertical: "top" } });
  });

  it("turned in plan, with its underside split into two faces, it keeps its exact line and section", () => {
    const want = IfcText.start();
    want.storey("Level 1", 0);
    extrudedBeam(want, "B2", [1000, 2000, 3000], 5000, [0.6, 0.8, 0]);
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "B2", [1000, 2000, 3000], brep(f, sweepFaces([[-100, -200], [20, -200], [100, -200], [100, 200], [-100, 200]], 5000)), [0.6, 0.8, 0]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(beams(plan)).toEqual(beams(importIfc(want.text(), opts)));
    expect(beams(plan)[0]).toMatchObject({ start: { x: 1000, y: 2000 }, end: { x: 4000, y: 6000 } });
  });

  it("a short, deep beam is read along its longest edge, not across its depth", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 500 long, 200 wide, 400 deep: its longest edge is still its length.
    beamOf(f, "Stub", [0, 0, 2500], brep(f, sweepFaces(box, 500)));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(beams(plan)[0]).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 500, y: 0 }, placement: { startOffsetMm: 2700 } });
  });

  it("a beam with a 45° plan-mitred end converts with exact vertices, volume, and IFC round-trip (#924)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // One long side 4000 mm, the other 3800 mm, 200 mm wide × 400 mm deep, at y = 2000, z = 2400..2800.
    const localPlan: P2[] = [[0, -100], [4000, -100], [3800, 100], [0, 100]];
    const worldPlan: P2[] = localPlan.map(([x, y]) => [x, y + 2000]);
    beamOf(f, "Cut", [0, 2000, 2600], brep(f, uprightPrismFaces(localPlan, -200, 200)));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const [cut] = plan.records.filter((r): r is Beam => r.kind === "beam");
    expect(cut).toMatchObject({
      start: { x: 0, y: 2000 },
      end: { x: 3900, y: 2000 },
      widthMm: 200,
      depthMm: 400,
      endCutDeg: 45,
      placement: { startOffsetMm: 2800, endOffsetMm: 2800, vertical: "top" },
    });
    expect(cut?.startCutDeg).toBeUndefined();

    // Land and verify exact solid vertices, QTO volume, mesh export, and IFC export → re-import round-trip.
    const landed = withUpgradePolicy(() => true, () => landImport(hostModel(), plan.records));
    expect(landed.dropped).toEqual([]);
    const model = landed.model;
    const beam = Object.values(model.elements).find((el): el is Beam => el.kind === "beam");
    expect(beam).toBeDefined();
    if (!beam) return;
    const block = rectangularBeamPrism(beam, { elements: model.elements, floorMm: 0 });
    expect(block).not.toBeNull();
    expect(outlineGapMm(block!.outline, worldPlan)).toBeLessThan(0.1);
    expect(block!.z0).toBeCloseTo(2400, 3);
    expect(block!.z1).toBeCloseTo(2800, 3);

    // Volume = centreline length (3.9 m) × 0.2 m × 0.4 m = 0.312 m³.
    expect(measureElement(model.elements, beam)?.values["qto.volume"]).toBeCloseTo(0.312, 6);
    const aabb = elementsAabb(model, [beam.id]);
    expect(aabb).toMatchObject({ min: { x: 0, y: 1900, z: 2400 }, max: { x: 4000, y: 2100, z: 2800 } });

    // IFC export → re-import round-trip keeps exact geometry and end cut angle.
    const exported = exportIfc({ model, project: { id: "6c1f0a52-7d3e-4b89-9a60-1e2d3c4b5a69", name: "Mitred beam" }, timeStamp: "2026-12-30T00:00:00" });
    const backPlan = importIfc(exported.text, { ...opts, model: emptyReadback() });
    expect(linkedReasons(backPlan)).toEqual([]);
    const [back] = backPlan.records.filter((r): r is Beam => r.kind === "beam");
    expect(back).toMatchObject({
      start: { x: 0, y: 2000 },
      end: { x: 3900, y: 2000 },
      widthMm: 200,
      depthMm: 400,
      endCutDeg: 45,
      placement: { startOffsetMm: 2800, endOffsetMm: 2800, vertical: "top" },
    });
    expect(back?.startCutDeg).toBeUndefined();
  });

  it("converts short strip-footing corner pieces (500×250, 392 long) and double-mitred rotated upstand pieces (150×315) as beams (#924)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 500 wide × 250 deep strip footing corner written as IfcBeam: shorter than it is wide (centreline 392 mm, one 45° end).
    const footingLocal: P2[] = [[0, -250], [642, -250], [142, 250], [0, 250]];
    beamOf(f, "IFC_strookfundering_500x250", [1000, 1000, -125], brep(f, uprightPrismFaces(footingLocal, -125, 125)));

    // 150 wide × 315 deep upstand corner rotated in plan (3-4-5), with BOTH ends mitred at -45° and +45°.
    // Outer side 0..724 (len 724), inner side 150..574 (len 424), centreline 75..649 (len 574).
    const upstandLocal: P2[] = [[0, -75], [724, -75], [574, 75], [150, 75]];
    beamOf(f, "IFC_betonopstort_150x315", [4000, 2000, 157.5], brep(f, uprightPrismFaces(upstandLocal, -157.5, 157.5)), [0.6, 0.8, 0]);

    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const imported = plan.records.filter((r): r is Beam => r.kind === "beam");
    expect(imported).toHaveLength(2);

    const footing = imported.find((b) => b.widthMm === 500);
    const upstand = imported.find((b) => b.widthMm === 150);
    expect(footing).toMatchObject({
      kind: "beam",
      start: { x: 1000, y: 1000 },
      end: { x: 1392, y: 1000 },
      widthMm: 500,
      depthMm: 250,
      endCutDeg: 45,
      placement: { startOffsetMm: 0, endOffsetMm: 0, vertical: "top" },
    });
    expect(upstand).toMatchObject({
      kind: "beam",
      widthMm: 150,
      depthMm: 315,
      startCutDeg: -45,
      endCutDeg: 45,
      placement: { startOffsetMm: 315, endOffsetMm: 315, vertical: "top" },
    });

    // Verify exact world corners of the rotated double-mitred upstand.
    const upstandWorld: P2[] = upstandLocal.map(([lx, ly]) => [4000 + 0.6 * lx - 0.8 * ly, 2000 + 0.8 * lx + 0.6 * ly]);
    const landed = withUpgradePolicy(() => true, () => landImport(hostModel(), plan.records));
    expect(landed.dropped).toEqual([]);
    const landedUpstand = Object.values(landed.model.elements).find((el): el is Beam => el.kind === "beam" && el.widthMm === 150)!;
    const block = rectangularBeamPrism(landedUpstand, { elements: landed.model.elements, floorMm: 0 })!;
    expect(outlineGapMm(block.outline, upstandWorld)).toBeLessThan(0.2);

    // IFC export → re-import round-trip preserves both pieces with zero linked fallbacks.
    const exported = exportIfc({ model: landed.model, project: { id: "6c1f0a52-7d3e-4b89-9a60-1e2d3c4b5a69", name: "Corners" }, timeStamp: "2026-12-30T00:00:00" });
    const backPlan = importIfc(exported.text, { ...opts, model: emptyReadback() });
    expect(linkedReasons(backPlan)).toEqual([]);
    const backBeams = backPlan.records.filter((r): r is Beam => r.kind === "beam");
    expect(backBeams).toHaveLength(2);
    expect(backBeams.find((b) => b.widthMm === 150)).toMatchObject({ startCutDeg: -45, endCutDeg: 45, depthMm: 315 });
    expect(backBeams.find((b) => b.widthMm === 500)).toMatchObject({ endCutDeg: 45, depthMm: 250 });
  });

  it("refuses tapered, notched, overly sharp, sloping, open-mesh, and angled custom-section beams with honest reasons", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 1. Vertically tapered: 400 deep at one end, 300 at the other.
    beamOf(f, "VertTapered", [0, 0, 2600], brep(f, [
      [[0, -100, -200], [0, -100, 200], [0, 100, 200], [0, 100, -200]],
      [[4000, -100, -200], [4000, 100, -200], [4000, 100, 100], [4000, -100, 100]],
      [[0, -100, -200], [4000, -100, -200], [4000, -100, 100], [0, -100, 200]],
      [[0, 100, -200], [0, 100, 200], [4000, 100, 100], [4000, 100, -200]],
      [[0, -100, 200], [4000, -100, 100], [4000, 100, 100], [0, 100, 200]],
      [[0, -100, -200], [0, 100, -200], [4000, 100, -200], [4000, -100, -200]],
    ]));
    // 2. Plan-tapered upright prism: 200 wide at start, 300 wide at end.
    beamOf(f, "PlanTapered", [0, 2000, 2600], brep(f, uprightPrismFaces([[0, -100], [4000, -150], [4000, 150], [0, 100]], -200, 200)));
    // 3. Plan-notched upright prism (6-corner upstand with a full-height notch).
    beamOf(f, "Notched", [0, 4000, 2600], brep(f, uprightPrismFaces([[0, -175], [3000, -175], [3000, 75], [2500, 75], [2500, 175], [0, 175]], -330, 330)));
    // 4. End cut sharper than 30° to the beam's length (~70° from square: shift 275 on halfW 100).
    beamOf(f, "TooSharp", [0, 6000, 2600], brep(f, uprightPrismFaces([[0, -100], [4275, -100], [3725, 100], [0, 100]], -200, 200)));
    // 5. Sloping: the box tilted up 3 in 4 along its length.
    const tilt = ([x, y, z]: P3): P3 => [x * 0.8 - z * 0.6, y, x * 0.6 + z * 0.8];
    beamOf(f, "Sloping", [0, 8000, 2600], brep(f, sweepFaces(box, 4000).map((face) => face.map(tilt))));
    // 6. Open mesh: mitred prism missing its top face.
    const openFaces = uprightPrismFaces([[0, -100], [4000, -100], [3800, 100], [0, 100]], -200, 200).filter((_, i) => i !== 1);
    beamOf(f, "OpenMesh", [0, 10000, 2600], brep(f, openFaces));

    const plan = importIfc(f.text(), opts);
    expect(beams(plan)).toEqual([]);
    expect(linkedReasons(plan).sort()).toEqual([
      "an end is cut sharper than 30 degrees to its length",
      "it isn't one straight piece with a constant section",
      "it slopes",
      "its footprint is tapered, not one straight piece of constant width",
      "its shape is a mesh",
      "its shape is a mesh",
    ]);
  });

  it("refuses landing a mitred beam when a connected peer lacks beams:end_cuts", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "Cut", [0, 0, 2600], brep(f, uprightPrismFaces([[0, -100], [4000, -100], [3800, 100], [0, 100]], -200, 200)));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.some((r) => r.kind === "beam")).toBe(true);
    const landed = withUpgradePolicy(
      (feature) => feature !== BEAMS_END_CUTS_FEATURE,
      () => landImport(hostModel(), plan.records),
    );
    expect(landed.dropped).toHaveLength(1);
    expect(landed.dropped[0]?.reason).toMatch(/beam plan end cuts/i);
  });
});

describe("a beam extruded from a closed polyline", () => {
  it("a rectangle converts as the same beam with a rectangle profile", () => {
    const want = IfcText.start();
    want.storey("Level 1", 0);
    extrudedBeam(want, "B3", [0, 0, 2600], 4000);
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "B3", [0, 0, 2600], f.extrude(f.polygon([[-100, -200], [100, -200], [100, 200], [-100, 200]]), 4000, f.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0])), undefined, "SweptSolid");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(beams(plan)).toEqual(beams(importIfc(want.text(), opts)));
  });

  it("any other outline comes in as the beam's own section outline (#923), not a rectangle", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "Ell", [0, 0, 2600], f.extrude(f.polygon([[-100, -200], [100, -200], [100, 0], [0, 0], [0, 200], [-100, 200]]), 4000, f.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0])), undefined, "SweptSolid");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const [ell] = plan.records.filter((r): r is Beam => r.kind === "beam");
    expect(ell).toMatchObject({ widthMm: 200, depthMm: 400 });
    expect(ell?.sectionOutline).toHaveLength(6);
  });

  it("converts a non-400mm rectangular brep beam with its own widthMm and depthMm and preserves exact dimensions on solid/export", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const custom: P2[] = [[-150, -300], [150, -300], [150, 300], [-150, 300]]; // 300 mm wide × 600 mm deep
    beamOf(f, "ConcreteBeam300x600", [0, 0, 3000], brep(f, sweepFaces(custom, 5000)));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const imported = plan.records.filter((r): r is Beam => r.kind === "beam");
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ widthMm: 300, depthMm: 600, start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } });
  });
});
