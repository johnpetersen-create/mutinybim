/**
 * @jest-environment node
 *
 * More fittings the file draws with length and leaves the kind of unsaid, the way Revit's IFC2X3 export writes them
 * (connection points with no place of their own): end caps, and taps set off the centre of a rectangular duct's
 * face. Each comes in as the native fitting it is, or stays linked with the reason, and keeps its kind and place
 * through export and import again.
 *
 * Fails before the fix: every cap and off-centre tap here stayed linked as "a kind of fitting that isn't read from
 * the file yet".
 */
import { DEFAULT_SETTINGS, asRevision, fittingBody, keptSetsCurrent, keptSetsOf, landImport, measuredRunPiece, playCopy, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { legacyScheduleRecord } from "../../bim-kernel/src/schedules/records";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { exportIfc, importIfc, readIfcSource } from "../src";
import { hostModel, type IfcText } from "./i9-fixtures";
import { SUPPLY, disc, duct, fitting, nearEndTap, rectDuct, rectDuctAlong } from "./fitting-kinds-fixtures";
import { join, linkedReasons, material, plan, port, segment, start, type P3 } from "./revit-mep-fixtures";

const NOT_READ = "it is a kind of fitting that isn't read from the file yet";

const segments = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment");
const fittings = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunFitting => r.kind === "run_fitting");
const ends = (p: ReturnType<typeof plan>) => segments(p).map((s) => [s.start, s.end]);

const empty = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const READ = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["mechanical"] };
const PROJECT = { id: "2c9a7e14-5b3d-4f86-a1e0-7d4c3b2a1f09", name: "Fitting kinds" };

/** A round duct of radius 100 along x ending at 900, and a one-opening fitting on that end: a box, or a disc. */
function cappedDuct(cap: { readonly min: P3; readonly max: P3 } | { readonly x0: number; readonly x1: number; readonly r: number }): IfcText {
  const t = start();
  const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
  const end = "r" in cap ? disc(t, "Endcap", cap.x0, cap.x1, cap.r) : fitting(t, "Endcap", cap.min, cap.max, 1);
  join(t, a.ports[1]!, end.ports[0]!);
  return t;
}

describe("end caps", () => {
  it("reads a one-opening plate on a duct's end as a cap, without charging its depth to the duct", () => {
    const p = plan(cappedDuct({ x0: 900, x1: 925, r: 100 }));
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([[{ x: 0, y: 0, z: 3000 }, { x: 900, y: 0, z: 3000 }]]);
    const [cap] = fittings(p);
    expect([cap?.fittingType, cap?.position]).toEqual(["cap", { x: 925, y: 0, z: 3000 }]);
    expect(segments(p)[0]!.links.end?.elementId).toBe(cap!.id);
  });

  it("keeps two strips framing an open duct linked even though their bounds cover every corner", () => {
    const t = start();
    const trunk = rectDuct(t, "Open duct", 0, 3000, 0, 3000, 400, 300);
    const strips = [-195, 195].map((y) => t.extrude(t.rect(25, 10, [3012.5, y]), 300, t.axis3([0, 0, 2850])));
    const id = t.product("Level 1", "IFCDUCTFITTING", "Frame", [0, 0, 0], t.body(strips), "$");
    t.pset("Mechanical", [id], SUPPLY);
    join(t, trunk.ports[1]!, port(t, id, "p", null));
    const imported = plan(t);
    expect(linkedReasons(imported)).toEqual([NOT_READ]);
    expect(fittings(imported)).toEqual([]);
    expect(segments(imported)[0]?.end.x).toBe(3000);
  });

  it("reads a cap on a rectangular duct's start, its plate the duct's size", () => {
    const t = start();
    const a = rectDuct(t, "A", 1000, 3000, 0, 3000, 400, 300);
    const end = fitting(t, "Endcap", [975, -200, 2850], [1000, 200, 3150], 1);
    join(t, a.ports[0]!, end.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([[{ x: 1000, y: 0, z: 3000 }, { x: 3000, y: 0, z: 3000 }]]);
    expect(fittings(p).map((f) => [f.fittingType, f.position])).toEqual([["cap", { x: 975, y: 0, z: 3000 }]]);
  });

  it.each([
    ["a body reaching out past the duct's side (an elbow with one opening written)", { min: [900, -100, 2900], max: [1100, 300, 3100] }],
    ["a body behind the duct's end", { min: [880, -100, 2900], max: [925, 100, 3100] }],
    ["a body deeper than the duct is wide", { min: [900, -100, 2900], max: [1150, 100, 3100] }],
    ["a square plate on a round duct", { min: [900, -100, 2900], max: [925, 100, 3100] }],
    ["a disc standing well out past a round duct's section", { x0: 900, x1: 925, r: 140 }],
    ["a disc with a 20 mm open gap to the duct", { x0: 920, x1: 945, r: 100 }],
    ["a disc behind the duct's end", { x0: 880, x1: 925, r: 100 }],
  ] as const)("leaves %s linked", (_, cap) => {
    const p = plan(cappedDuct(cap));
    expect(linkedReasons(p)).toEqual([NOT_READ]);
    expect(ends(p)).toEqual([[{ x: 0, y: 0, z: 3000 }, { x: 900, y: 0, z: 3000 }]]);
  });

  /** A 1000 wide, 200 high duct along x ending at 3000, and a one-opening box on that end. */
  const onFlatDuct = (min: P3, max: P3): IfcText => {
    const t = start();
    const a = rectDuct(t, "A", 0, 3000, 0, 3000, 1000, 200);
    join(t, a.ports[1]!, fitting(t, "End", min, max, 1).ports[0]!);
    return t;
  };

  it("reads a plate over a flat duct's end, a plate up to 10 mm past its sides too", () => {
    expect(fittings(plan(onFlatDuct([3000, -500, 2900], [3025, 500, 3100])))[0]?.position).toEqual({ x: 3025, y: 0, z: 3000 });
    expect(fittings(plan(onFlatDuct([3000, -510, 2890], [3025, 510, 3110])))[0]?.position).toEqual({ x: 3025, y: 0, z: 3000 });
  });

  it("reads a plate on a rectangular riser's top", () => {
    const t = start();
    const shape = t.body([t.extrude(t.rect(400, 300), 2000, t.axis3([0, 0, 1000]))]);
    const riser = t.product("Level 1", "IFCDUCTSEGMENT", "Riser", [0, 0, 0], shape, "$");
    t.pset("Mechanical", [riser], SUPPLY);
    join(t, port(t, riser, "Port 1", null), fitting(t, "Endcap", [-200, -150, 3000], [200, 150, 3025], 1).ports[0]!);
    expect(fittings(plan(t)).map((f) => [f.fittingType, f.position])).toEqual([["cap", { x: 0, y: 0, z: 3025 }]]);
  });

  it.each([
    ["a 40 mm nipple on a 200 mm duct", () => cappedDuct({ x0: 900, x1: 940, r: 20 })],
    ["a disc half the duct's size", () => cappedDuct({ x0: 900, x1: 925, r: 50 })],
    ["a plenum box a metre deep", () => onFlatDuct([3000, -500, 2610], [4000, 500, 3390])],
    ["a box as wide as the duct and no higher, 400 deep", () => onFlatDuct([3000, -500, 2900], [3400, 500, 3100])],
    ["an elbow turned up, one opening written", () => onFlatDuct([3000, -500, 2900], [3400, 500, 3390])],
    ["a thin plate 290 past the duct's top", () => onFlatDuct([3000, -500, 2900], [3025, 500, 3390])],
    ["a thin plate 100 past each side", () => onFlatDuct([3000, -600, 2900], [3025, 600, 3100])],
    ["a blade over one edge of the duct", () => onFlatDuct([3000, -500, 2900], [3025, -400, 3100])],
    ["a round disc on a square duct", () => {
      const t = start();
      const a = rectDuct(t, "A", 0, 3000, 0, 3000, 200, 200);
      join(t, a.ports[1]!, disc(t, "End", 3000, 3025, 100).ports[0]!);
      return t;
    }],
  ] as const)("leaves %s linked, and the duct at its own length", (_, file) => {
    const p = plan(file());
    expect(linkedReasons(p)).toEqual([NOT_READ]);
    expect(fittings(p)).toEqual([]);
    expect([900, 3000]).toContain(segments(p)[0]!.end.x);
  });

  it.each([
    ["round", () => cappedDuct({ x0: 900, x1: 925, r: 100 })],
    ["rectangular", () => onFlatDuct([3000, -500, 2900], [3025, 500, 3100])],
  ] as const)("draws a %s cap's plate, though the file names no make and none is kept", (_, file) => {
    const p = plan(file());
    const landed = landImport(hostModel(), p.records);
    expect(landed.dropped).toEqual([]);
    const cap = Object.values(landed.model.elements).find((e): e is RunFitting => e.kind === "run_fitting")!;
    expect([cap.family, cap.params]).toEqual([undefined, undefined]);
    const plate = fittingBody(landed.model.elements, cap).plates[0];
    expect(plate?.kind === "disc" ? plate.ring.center : null).toEqual(cap.position);
    // The 3D body views and clearance checks use is there too, not only the library's shape.
    expect(elementSolid(landed.model, cap, 0)?.pieces.length).toBeGreaterThan(0);
    // The export doesn't say a make the file didn't.
    const out = exportIfc({ model: landed.model, project: PROJECT, timeStamp: "2026-12-20T00:00:00" }).text;
    expect(out).not.toMatch(/duct\.cap/);
    const back = importIfc(out, { model: empty(), ...READ }).records.find((r): r is RunFitting => r.kind === "run_fitting");
    expect([back?.fittingType, back?.family]).toEqual(["cap", undefined]);
  });

  it.each([
    ["Cast Iron", "Vent", "$"],
    ["Cast Iron", "Vent", ".OBSTRUCTION."],
    ["PVC", "Domestic Cold Water", "$"],
    ["PVC", "Domestic Cold Water", ".OBSTRUCTION."],
    ["Copper", "Domestic Cold Water", "$"],
  ] as const)("lands a cap on %s pipe in a %s system (kind written %s): no joint is guessed that the pipe can't have", (made, system, kind) => {
    const t = start();
    // 2 in: copper's 53.98 mm outside, iron pipe size's 60.3 mm.
    const a = segment(t, "IFCPIPESEGMENT", "P", [0, 0, 3000], [1000, 0, 3000], { r: made === "Copper" ? 26.9875 : 30.15 });
    const shape = t.body([t.extrude(t.circle(made === "Copper" ? 30 : 36), 40, t.axis3([1000, 0, 3000], [1, 0, 0], [0, 0, 1]))]);
    const id = t.product("Level 1", "IFCPIPEFITTING", "Cap - Generic", [0, 0, 0], shape, kind);
    join(t, a.ports[1]!, kind === "$" ? port(t, id, "p", null) : port(t, id, "p", [1000, 0, 3000], [-1, 0, 0]));
    material(t, made, [a.id, id]);
    t.pset("Mechanical", [a.id, id], { "System Classification": system, "System Name": `${system} 1` });
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const landed = landImport(hostModel(), p.records);
    expect(landed.dropped).toEqual([]);
    const cap = Object.values(landed.model.elements).find((e): e is RunFitting => e.kind === "run_fitting");
    expect(segments(p)[0]?.end.x).toBe(1000);
    expect(cap?.ports[0]?.position.x).toBe(1000);
    expect(cap?.position.x).toBe(1040);
    expect([cap?.fittingType, cap?.family]).toEqual(["cap", undefined]);
  });

  it("reads a cap the same in an import that can keep mesh files, keeping no mesh", () => {
    const file = cappedDuct({ x0: 900, x1: 925, r: 100 }).text();
    const p = importIfc(file, { model: hostModel(), ...READ, meshFiles: true });
    expect(p.records.filter((r): r is RunFitting => r.kind === "run_fitting").map((f) => [f.fittingType, f.position])).toEqual([["cap", { x: 925, y: 0, z: 3000 }]]);
    expect(p.meshFiles).toBeUndefined();
    expect(p.records.filter((r) => r.kind === "part")).toEqual([]);
  });

  it("reads a plate 50 mm deep, and leaves one 1 mm deeper linked", () => {
    expect(fittings(plan(cappedDuct({ x0: 900, x1: 950, r: 100 })))[0]?.position).toEqual({ x: 950, y: 0, z: 3000 });
    expect(linkedReasons(plan(cappedDuct({ x0: 900, x1: 951, r: 100 })))).toEqual([NOT_READ]);
  });

  it("leaves a disc set 30 mm to one side of the duct's end linked", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const end = disc(t, "Endcap", 900, 925, 100, 30);
    join(t, a.ports[1]!, end.ports[0]!);
    expect(linkedReasons(plan(t))).toEqual([NOT_READ]);
  });

  it("leaves a one-opening fitting on the middle of a duct linked", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100, 3);
    const end = fitting(t, "Endcap", [400, -100, 2900], [425, 100, 3100], 1);
    join(t, a.ports[2]!, end.ports[0]!);
    expect(linkedReasons(plan(t))).toEqual([NOT_READ]);
  });
});

/** A level 600 wide, 300 high trunk along x at z 3150, a round branch off its north side at `z` (or up out of its top at `y`). */
function offsetTap(branch: { readonly side?: number; readonly top?: number; readonly r?: number; readonly tilt?: number }): IfcText {
  const t = start();
  const trunk = rectDuct(t, "Trunk", 0, 4000, 0, 3150, 600, 300, 3);
  const r = branch.r ?? 75;
  const b = branch.top !== undefined
    ? duct(t, "Branch", [2000, branch.top, 3350], [2000, branch.top + (branch.tilt ?? 0), 4500], r)
    : duct(t, "Branch", [2000, 350, branch.side!], [2000 + (branch.tilt ?? 0), 1500, branch.side!], r);
  const tap = branch.top !== undefined
    ? fitting(t, "Takeoff", [1900, branch.top - 100, 3300], [2100, branch.top + 100, 3350], 2)
    : fitting(t, "Takeoff", [1900, 300, branch.side! - 100], [2100, 350, branch.side! + 100], 2);
  join(t, trunk.ports[2]!, tap.ports[0]!);
  join(t, tap.ports[1]!, b.ports[0]!);
  return t;
}

it("keeps the measured tap in a guest copy but shares only the three axis coordinates", () => {
  const p = plan(offsetTap({ side: 3210 }));
  const { model } = landImport(hostModel(), p.records);
  const trunk = segments(p).find((run) => run.branches.length > 0);
  const [tap] = fittings(p);
  if (!trunk || !tap) throw new Error("Expected a trunk and tap");
  const widthAxis = { x: 0, y: 1, z: 0, future: "private" };
  const guest = playCopy({ ...model, elements: { ...model.elements, [trunk.id]: { ...trunk, widthAxis } } }).model;
  expect(guest.elements[trunk.id]).toMatchObject({ widthAxis: { x: 0, y: 1, z: 0 } });
  expect(guest.elements[trunk.id]).not.toHaveProperty("widthAxis.future");
  expect(guest.elements[tap.id]).toMatchObject({ tapDepthMm: 50 });
});

describe("declared rectangular tap collars", () => {
  function withCollar(width: number, height: number, across: P3) {
    const t = start();
    const trunk = rectDuct(t, "Trunk", 0, 4000, 0, 3150, 600, 300, 3);
    const branch = rectDuctAlong(t, "Branch", [2000, 350, 3150], [0, 1, 0], 1150, 200, 100);
    // Each collar bridges exactly the same 50 mm from the trunk face to the branch.
    const placement = t.axis3([2000, 300, 3150], [0, 1, 0], across);
    const body = t.body([t.extrude(t.rect(width, height), 50, placement)]);
    const tap = t.product("Level 1", "IFCDUCTFITTING", "Takeoff", [0, 0, 0], body, ".JUNCTION.");
    t.pset("Mechanical", [tap], SUPPLY);
    join(t, trunk.ports[2]!, port(t, tap, "Trunk", null));
    join(t, port(t, tap, "Branch", null), branch.ports[0]!);
    return plan(t);
  }

  it("seats a collar whose 200 mm side runs along the trunk, allowing either profile direction", () => {
    for (const sign of [1, -1]) {
      const p = withCollar(200, 100, [sign, 0, 0]);
      expect(fittings(p)).toMatchObject([{ fittingType: "tap", tapDepthMm: 50 }]);
      expect(segments(p)[1]?.start.y).toBe(300);
    }
  });

  it("leaves a taller or rolled collar linked and keeps the actual start of the branch", () => {
    for (const p of [withCollar(100, 200, [1, 0, 0]), withCollar(200, 100, [Math.SQRT1_2, 0, Math.SQRT1_2])]) {
      expect(fittings(p)).toEqual([]);
      expect(segments(p)).toHaveLength(2);
      expect(segments(p)[1]?.start.y).toBe(350);
      expect(segments(p)[0]?.branches).toEqual([]);
    }
  });
});

describe("taps off the centre of a rectangular duct's face", () => {
  it.each([300, 350])("exports the seated length and retains tracking when the source branch starts at y=%s mm", (y) => {
    const t = start();
    const trunk = rectDuct(t, "Trunk", 0, 4000, 0, 3150, 600, 300, 3);
    const b = duct(t, "Branch", [2000, y, 3210], [2000, 1500, 3210], 75);
    const tap = fitting(t, "Takeoff", [1900, 300, 3110], [2100, 350, 3310], 2);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, b.ports[0]!);
    t.pset("Tracking", [b.id], { Reference: "Sample takeoff branch" });
    const length = t.add("IFCQUANTITYLENGTH", `'Length',$,$,${1500 - y}.,$`);
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${length})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${b.id}),#${set}`);
    const { model, dropped } = landImport(hostModel(), plan(t).records);
    expect(dropped).toEqual([]);
    const branch = Object.values(model.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.start.y > 0);
    if (!branch) throw new Error("The branch did not land");
    expect(branch.end.y - branch.start.y).toBe(1200);
    expect(keptSetsOf(branch, model.elements).map((s) => s.name)).toContain("Qto_DuctSegmentBaseQuantities");
    expect(keptSetsCurrent(branch, model.elements)).toBe(y === 300);
    const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-20T00:00:00" });
    const back = readIfcSource(out.text, READ);
    const ductB = back.products.find((item) => item.entity === "IfcDuctSegment" && item.geometry.extrusions[0]?.along.y);
    const straight = measuredRunPiece(model.elements, branch);
    expect(straight.start.y).toBe(y);
    const row = legacyScheduleRecord(model, branch, []);
    expect(row?.numbers.length).toBe(1500 - y);
    expect(row?.reads).toContain(branch.links.start?.elementId);
    const body = elementSolid(model, branch, 0);
    expect(body?.pieces[0]?.r0[0]?.y).toBe(y);
    expect(body?.pieces[0]?.r1[0]?.y).toBe(1500);
    expect(ductB?.geometry.extrusions[0]?.along.y).toBeCloseTo(1500 - y, 6);
    expect(ductB?.runLength).toBe(1500 - y);
    expect(ductB?.properties.Tracking?.Reference).toBe("Sample takeoff branch");
  });

  it("reads a branch out of the side above the centre line as a tap that far up the side", () => {
    const p = plan(offsetTap({ side: 3210 }));
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)[1]).toEqual([{ x: 2000, y: 300, z: 3210 }, { x: 2000, y: 1500, z: 3210 }]);
    const [tap] = fittings(p);
    expect(tap?.fittingType).toBe("tap");
    expect(tap?.host).toEqual({ segmentId: segments(p)[0]!.id, s: 2000, side: 1, t: -60 });
  });

  it("reads a branch up out of the top, off the centre line, as a tap that far across the top", () => {
    const p = plan(offsetTap({ top: -150 }));
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)[1]).toEqual([{ x: 2000, y: -150, z: 3300 }, { x: 2000, y: -150, z: 4500 }]);
    expect(fittings(p)[0]?.host).toEqual({ segmentId: segments(p)[0]!.id, s: 2000, side: 1, face: "top", t: -150 });
  });

  it.each([
    ["a branch that would stand out past the side's edge", { side: 3240 }],
    ["a branch wider than the side is high", { side: 3150 + 10, r: 160 }],
    ["a tilted branch through the top", { top: -150, tilt: 15 }],
    ["a branch a little off square to the trunk", { side: 3210, tilt: 15 }],
  ] as const)("leaves %s linked", (_, branch) => {
    const p = plan(offsetTap(branch));
    expect(fittings(p)).toHaveLength(0);
    expect(linkedReasons(p)).toEqual([NOT_READ]);
  });

  it("reads a branch whose side reaches the face's edge exactly, and leaves one 1 mm past it linked", () => {
    expect(fittings(plan(offsetTap({ side: 3225 })))[0]?.host).toMatchObject({ s: 2000, t: -75 });
    expect(linkedReasons(plan(offsetTap({ side: 3226 })))).toEqual([NOT_READ]);
  });

  it.each([
    ["turned 30° in plan", 30, 0, true],
    ["a hair off level", 0, 0.0000012, true],
    ["0.11° off level", 0, 0.002, false],
  ] as const)("on a trunk %s: read %s", (_, deg, rise, read) => {
    const t = start();
    const a = (deg * Math.PI) / 180;
    const n = Math.hypot(1, rise);
    const dir: P3 = [Math.cos(a) / n, Math.sin(a) / n, rise / n];
    const left: P3 = [-Math.sin(a), Math.cos(a), 0];
    const at = (s: number, out: number, up: number): P3 => [dir[0] * s + left[0] * out, dir[1] * s + left[1] * out, 3150 + dir[2] * s + up];
    const trunk = rectDuctAlong(t, "Trunk", at(0, 0, 0), dir, 4000, 600, 300, 3);
    const b = duct(t, "Branch", at(2000, 350, 60), at(2000, 1500, 60), 75);
    const [lo, hi] = [at(2000, 300, 60), at(2000, 350, 60)];
    const tap = fitting(t, "Takeoff", [Math.min(lo[0], hi[0]) - 150, Math.min(lo[1], hi[1]) - 150, lo[2] - 100], [Math.max(lo[0], hi[0]) + 150, Math.max(lo[1], hi[1]) + 150, lo[2] + 100], 2);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, b.ports[0]!);
    const p = plan(t);
    if (!read) {
      expect(fittings(p)).toHaveLength(0);
      return;
    }
    expect(linkedReasons(p)).toEqual([]);
    const host = fittings(p)[0]?.host;
    expect(host?.s).toBeCloseTo(2000, 0);
    expect(host?.t).toBeCloseTo(-60, 0);
    const branch = segments(p)[1]!;
    const want = at(2000, 300, 60);
    expect(Math.hypot(branch.start.x - want[0], branch.start.y - want[1], branch.start.z - want[2])).toBeLessThan(1);
  });

  it("leaves a branch off the centre of a round trunk linked", () => {
    const t = start();
    const trunk = duct(t, "Trunk", [0, 0, 3000], [4000, 0, 3000], 200, 3);
    const branch = duct(t, "Branch", [2000, 300, 3080], [2000, 1500, 3080], 75);
    const tap = fitting(t, "Tap", [1900, 150, 2980], [2100, 300, 3180], 2);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, branch.ports[0]!);
    expect(linkedReasons(plan(t))).toEqual([NOT_READ]);
  });
});

describe("caps and off-centre taps on one run", () => {
  it("measures the tap from the run joint even when the cap and tap are in reverse order", () => {
    const t = start();
    const trunk = rectDuct(t, "Trunk", 1000, 4000, 0, 3150, 600, 300, 3);
    // The tap first in the file: the order it is read in doesn't decide it.
    const b = duct(t, "Branch", [2000, 350, 3210], [2000, 1500, 3210], 75);
    const tap = fitting(t, "Takeoff", [1900, 300, 3110], [2100, 350, 3310], 2);
    const end = fitting(t, "Endcap", [975, -300, 3000], [1000, 300, 3300], 1);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, b.ports[0]!);
    join(t, trunk.ports[0]!, end.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const run = segments(p)[0]!;
    expect(run.start).toEqual({ x: 1000, y: 0, z: 3150 });
    expect(fittings(p).find((f) => f.fittingType === "tap")?.host).toMatchObject({ segmentId: run.id, s: 1000, t: -60 });
    expect(landImport(hostModel(), p.records).dropped).toEqual([]);
  });
});

describe("landing a tap the model refuses", () => {
  it("lands the trunk without the tap, and the branch as the file draws it", () => {
    // A tap 40 mm from the trunk's end: too near it for a branch, so the tap stays linked, not the trunk.
    const t = nearEndTap();
    const p = plan(t);
    const tapId = fittings(p)[0]?.id;
    expect(tapId).toBeDefined();
    const landed = landImport(hostModel(), p.records);
    expect(landed.dropped.map((d) => d.id)).toEqual([tapId]);
    const kinds = Object.values(landed.model.elements).filter((e) => e.kind === "run_segment") as RunSegment[];
    expect(kinds).toHaveLength(2);
    expect(kinds.find((s) => s.start.y > 0)?.start).toEqual({ x: 2000, y: 350, z: 3210 });
  });
});

/** Each fitting's kind, where it is, and where it sits on its run, in a stable order. */
function fittingsOf(model: ModelState) {
  const runs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
  const runOf = (id: string) => runs.findIndex((r) => r.id === id);
  return Object.values(model.elements)
    .filter((e): e is RunFitting => e.kind === "run_fitting")
    .map((f) => ({ type: f.fittingType, depth: f.tapDepthMm, at: f.position, host: f.host ? { ...f.host, segmentId: runOf(f.host.segmentId) } : undefined }))
    .sort((a, b) => a.type.localeCompare(b.type));
}

describe("export → import → export", () => {
  it("keeps an end cap and an off-centre tap, their kinds and places", () => {
    const t = start();
    const trunk = rectDuct(t, "Trunk", 1000, 4000, 0, 3150, 600, 300, 3);
    const end = fitting(t, "Endcap", [975, -300, 3000], [1000, 300, 3300], 1);
    const b = duct(t, "Branch", [2000, 350, 3210], [2000, 1500, 3210], 75);
    const tap = fitting(t, "Takeoff", [1900, 300, 3110], [2100, 350, 3310], 2);
    join(t, trunk.ports[0]!, end.ports[0]!);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, b.ports[0]!);
    const first = landImport(hostModel(), plan(t).records);
    expect(first.dropped).toEqual([]);
    const once = exportIfc({ model: first.model, project: PROJECT, timeStamp: "2026-12-20T00:00:00" });
    const again = importIfc(once.text, { model: empty(), ...READ });
    expect(linkedReasons(again)).toEqual([]);
    const second = landImport(empty(), again.records);
    expect(second.dropped).toEqual([]);
    expect(fittingsOf(first.model).find((f) => f.type === "tap")?.depth).toBe(50);
    expect(fittingsOf(second.model)).toEqual(fittingsOf(first.model));
    expect(segments(again).find((s) => s.size.shape === "rect")?.start.x).toBe(1000);
    expect(fittingsOf(first.model).map((f) => f.type)).toEqual(["cap", "tap"]);
    const twice = exportIfc({ model: second.model, project: PROJECT, timeStamp: "2026-12-20T00:00:00" });
    const third = landImport(empty(), importIfc(twice.text, { model: empty(), ...READ }).records);
    expect(fittingsOf(third.model)).toEqual(fittingsOf(first.model));
  });
});
