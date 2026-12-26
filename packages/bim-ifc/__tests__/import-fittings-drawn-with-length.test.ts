/**
 * @jest-environment node
 *
 * Fittings drawn as the pieces they are, the way Revit's IFC2X3 export writes them: an elbow a bend radius across,
 * each straight piece stopping at the fitting's face, the fitting's kind unsaid, and its connection points with no
 * place of their own. Each is read as a fitting here is: at the point where the runs it joins meet, with those runs
 * drawn on along their own lines to that point. Bends, transitions and taps come in; a branch on a run the file cuts
 * in two, and a fitting joined to another fitting, stay linked and say why.
 *
 * Fails before the fix: every one of these fittings stayed linked as "a kind of fitting that isn't read from the
 * file yet".
 */
import { keptSetsCurrent, keptSetsOf, landImport, settleDropped, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "../src";
import { hostModel, type IfcText } from "./i9-fixtures";
import { READ, fitting as positionedFitting, join, linkedReasons, plan, port, segment, start, type P3 } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

/** A round duct from `a` to `b` of radius `r`, with `ports` connection points that have no place. */
function duct(t: IfcText, name: string, a: P3, b: P3, r: number, ports = 2, system = SUPPLY): { readonly id: number; readonly ports: number[] } {
  const d: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(...d);
  const u: P3 = [d[0] / l, d[1] / l, d[2] / l];
  const shape = t.body([t.extrude(t.circle(r), l, t.axis3(a, u, Math.abs(u[2]) > 0.9 ? [1, 0, 0] : [-u[1], u[0], 0]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], system);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

/** A level rectangular duct drawn as Revit draws one: its footprint (`x` by `y` about `centre`) pushed up `up` from `z`, its length stated. */
function boxDuct(t: IfcText, name: string, centre: readonly [number, number], z: number, x: number, y: number, up: number, length: number): { readonly id: number; readonly ports: number[] } {
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], t.body([t.extrude(t.rect(x, y, centre), up, t.axis3([0, 0, z]))]), "$");
  t.pset("Mechanical", [id], SUPPLY);
  const prop = t.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${length}.),$`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${t.add("IFCPROPERTYSET", `${t.guid()},$,'Dimensions',$,(#${prop})`)}`);
  return { id, ports: [port(t, id, "Port 1", null), port(t, id, "Port 2", null)] };
}

/** A fitting whose body is the box from `min` to `max`, no kind said, with `ports` connection points that have no place. */
function fitting(t: IfcText, name: string, min: P3, max: P3, ports: number, system: Record<string, string> = SUPPLY): { readonly id: number; readonly ports: number[] } {
  const box = t.extrude(t.rect(max[0] - min[0], max[1] - min[1], [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]), max[2] - min[2], t.axis3([0, 0, min[2]]));
  const id = t.product("Level 1", "IFCDUCTFITTING", name, [0, 0, 0], t.body([box]), "$");
  t.pset("Mechanical", [id], system);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

const segments = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment");
const fittings = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunFitting => r.kind === "run_fitting");
const ends = (p: ReturnType<typeof plan>) => segments(p).map((s) => [s.start, s.end]);
const NOT_READ = "it is a kind of fitting that isn't read from the file yet";

describe("fittings the file draws with length", () => {
  it("reads an elbow at the corner where its runs' lines meet, and draws both runs on to it", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], 100);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([
      [{ x: 0, y: 0, z: 3000 }, { x: 1000, y: 0, z: 3000 }],
      [{ x: 1000, y: 0, z: 3000 }, { x: 1000, y: 1000, z: 3000 }],
    ]);
    expect(fittings(p).map((f) => [f.fittingType, f.position])).toEqual([["elbow", { x: 1000, y: 0, z: 3000 }]]);
    expect(p.report.notes).toContain("1 fitting the file draws with length was read at the point where the runs it joins meet, and those runs drawn on to that point");
  });

  it("reads an elbow between two level rectangular ducts drawn as their footprints, and draws them on along their lines", () => {
    const t = start();
    // 400 wide, 300 deep, their centre lines at 3150: one west to east ending at x 1800, one south to north from y 200.
    const a = boxDuct(t, "A", [900, 0], 3000, 1800, 400, 300, 1800);
    const b = boxDuct(t, "B", [2000, 1100], 3000, 400, 1800, 300, 1800);
    const elbow = fitting(t, "Elbow", [1800, -200, 3000], [2200, 200, 3300], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([
      [{ x: 0, y: 0, z: 3150 }, { x: 2000, y: 0, z: 3150 }],
      [{ x: 2000, y: 0, z: 3150 }, { x: 2000, y: 2000, z: 3150 }],
    ]);
    expect(segments(p).map((s) => s.size)).toEqual([{ shape: "rect", width: 400, height: 300 }, { shape: "rect", width: 400, height: 300 }]);
    expect(fittings(p).map((f) => f.position)).toEqual([{ x: 2000, y: 0, z: 3150 }]);
  });

  it("reads a transition between two sizes run straight on, at the middle", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1100, 0, 3000], [2000, 0, 3000], 150);
    const transition = fitting(t, "Transition", [900, -150, 2850], [1100, 150, 3150], 2);
    join(t, a.ports[1]!, transition.ports[0]!);
    join(t, transition.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([
      [{ x: 0, y: 0, z: 3000 }, { x: 1000, y: 0, z: 3000 }],
      [{ x: 1000, y: 0, z: 3000 }, { x: 2000, y: 0, z: 3000 }],
    ]);
    expect(fittings(p).map((f) => [f.fittingType, f.position])).toEqual([["transition", { x: 1000, y: 0, z: 3000 }]]);
  });

  it("reads a tap on the side of a run where the branch's line meets the run's face", () => {
    const t = start();
    const trunk = duct(t, "Trunk", [0, 0, 3000], [4000, 0, 3000], 200, 3);
    const branch = duct(t, "Branch", [2000, 300, 3000], [2000, 1500, 3000], 75);
    const tap = fitting(t, "Tap", [1900, 150, 2900], [2100, 300, 3100], 2);
    join(t, trunk.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, branch.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(ends(p)).toEqual([
      [{ x: 0, y: 0, z: 3000 }, { x: 4000, y: 0, z: 3000 }],
      [{ x: 2000, y: 200, z: 3000 }, { x: 2000, y: 1500, z: 3000 }],
    ]);
    expect(fittings(p)).toHaveLength(1);
  });

  it("leaves a branch on a run the file cuts in two, and a fitting joined to a fitting, linked with the reason", () => {
    const t = start();
    // A tee: the main run cut in two at it, a branch off its side.
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1100, 0, 3000], [2000, 0, 3000], 100);
    const c = duct(t, "C", [1000, 100, 3000], [1000, 1000, 3000], 100);
    const tee = fitting(t, "Tee", [900, -100, 2900], [1100, 100, 3100], 3);
    join(t, a.ports[1]!, tee.ports[0]!);
    join(t, tee.ports[1]!, b.ports[0]!);
    join(t, tee.ports[2]!, c.ports[0]!);
    // Two elbows joined to each other, with no straight piece between: the first can't be read, so the second joins what stays linked.
    const d = duct(t, "D", [0, 5000, 3000], [900, 5000, 3000], 100);
    const first = fitting(t, "First", [900, 4900, 2900], [1100, 5100, 3100], 2);
    const second = fitting(t, "Second", [1100, 4900, 2900], [1300, 5100, 3100], 2);
    join(t, d.ports[1]!, first.ports[0]!);
    join(t, first.ports[1]!, second.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p).sort()).toEqual([NOT_READ, "something it joins stays on the linked model", "the run it branches from is cut in two at it in the file, and a branch here sits on one unbroken run"].sort());
    expect(ends(p)).toContainEqual([{ x: 0, y: 0, z: 3000 }, { x: 900, y: 0, z: 3000 }]);
  });
});

describe("a proposed join commits only with its fitting", () => {
  it.each([100, 150])("exports the actual duct length whether the elbow lands or stays linked (second radius %s)", (radius) => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], radius);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    t.pset("Tracking", [a.id], { Reference: "Sample duct A" });
    const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$,900.,$");
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctSegmentBaseQuantities',$,$,(#${length})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${a.id}),#${set}`);
    const p = plan(t);
    const { model } = landImport(hostModel(), p.records);
    const run = model.elements[segments(p)[0]!.id]!;
    const extended = radius === 100;
    expect(run).toMatchObject({ kind: "run_segment", end: { x: extended ? 1000 : 900 } });
    expect(keptSetsOf(run, model.elements).map((s) => s.name)).toContain("Qto_DuctSegmentBaseQuantities");
    expect(keptSetsCurrent(run, model.elements)).toBe(!extended);
    const out = exportIfc({ model, project: { id: "test", name: "Duct" }, timeStamp: "2026-12-20T00:00:00" });
    const back = readIfcSource(out.text, READ);
    const ductA = back.products.find((item) => item.entity === "IfcDuctSegment" && item.geometry.extrusions[0]?.along.x);
    expect(ductA?.geometry.extrusions[0]?.along.x).toBeCloseTo(extended ? 1000 : 900, 6);
    expect(ductA?.runLength).toBe(extended ? 1000 : 900);
    expect(ductA?.properties.Tracking?.Reference).toBe("Sample duct A");
  });

  it.each<Record<string, string>>([
    { ...SUPPLY, "System Name": "Mechanical Supply Air 2" },
    { "System Name": "Mechanical Supply Air 2" },
    { ...SUPPLY, "System Classification": "Return Air" },
  ])("does not change either end for an elbow assigned elsewhere: %j", (system) => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], 100);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2, system);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(fittings(p)).toHaveLength(0);
    expect(linkedReasons(p)).toEqual([expect.stringContaining("system")]);
    expect(segments(p).map((r) => [r.start.y, r.end.x])).toEqual([[0, 900], [100, 1000]]);
    expect(p.report.notes.join(" ")).not.toContain("drawn on to that point");
  });

  it.each(["size", "system"])("keeps both ends when the elbow rule refuses its %s", (reason) => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], reason === "size" ? 150 : 100, 2,
      reason === "system" ? { ...SUPPLY, "System Name": "Mechanical Supply Air 2" } : SUPPLY);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(fittings(p)).toHaveLength(0);
    expect(linkedReasons(p)).toEqual([expect.stringContaining(reason)]);
    expect(ends(p)).toEqual([
      [{ x: 0, y: 0, z: 3000 }, { x: 900, y: 0, z: 3000 }],
      [{ x: 1000, y: 100, z: 3000 }, { x: 1000, y: 1000, z: 3000 }],
    ]);
    expect(p.report.notes.join(" ")).not.toContain("drawn on to that point");
  });

  it("seats a tap after an accepted start extension and leaves a declined end untouched", () => {
    const t = start();
    const main = duct(t, "Main", [100, 0, 3000], [3900, 0, 3000], 200, 3);
    const branch = duct(t, "Branch", [2000, 300, 3000], [2000, 1500, 3000], 75);
    const supply = duct(t, "Supply", [-1000, 0, 3000], [-100, 0, 3000], 150);
    const out = duct(t, "Out", [4000, 100, 3000], [4000, 1000, 3000], 100);
    const tap = fitting(t, "Tap", [1900, 150, 2900], [2100, 300, 3100], 2);
    const transition = fitting(t, "Transition", [-100, -200, 2800], [100, 200, 3200], 2);
    const elbow = fitting(t, "Elbow", [3900, -200, 2800], [4200, 100, 3200], 2);
    join(t, main.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, branch.ports[0]!);
    join(t, supply.ports[1]!, transition.ports[0]!);
    join(t, transition.ports[1]!, main.ports[0]!);
    join(t, main.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, out.ports[0]!);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([expect.stringContaining("size")]);
    const trunk = segments(p)[0]!;
    expect([trunk.start.x, trunk.end.x]).toEqual([0, 3900]);
    const accepted = fittings(p);
    expect(accepted).toHaveLength(2);
    expect(trunk.links.start?.elementId).toBe(accepted.find(f => f.fittingType === "transition")!.id);
    expect(trunk.links.end).toBeUndefined();
    expect(accepted.find(f => f.host)?.host).toMatchObject({ segmentId: trunk.id, s: 2000 });
    expect(p.report.notes.join(" ")).toContain("2 fittings the file draws with length were");
  });

  it("cannot shorten a branch that already runs inside the host", () => {
    const t = start();
    const main = duct(t, "Main", [0, 0, 3000], [4000, 0, 3000], 200, 3);
    const out = duct(t, "Branch", [2000, 100, 3000], [2000, 1500, 3000], 75);
    const tap = fitting(t, "Tap", [1900, 100, 2900], [2100, 300, 3100], 2);
    join(t, main.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, out.ports[0]!);
    const p = plan(t);
    expect(fittings(p)).toHaveLength(0);
    expect(segments(p)[1]!.start.y).toBe(100);
  });

  it("does not bridge a ten-metre gap at a tiny transition with positioned ports", () => {
    const t = start();
    const a = segment(t, "IFCDUCTSEGMENT", "A", [0, 0, 3000], [900, 0, 3000], { r: 100 });
    const b = segment(t, "IFCDUCTSEGMENT", "B", [10900, 0, 3000], [12000, 0, 3000], { r: 150 });
    const transition = positionedFitting(t, "IFCDUCTFITTING", "Transition", [910, 0, 3000], [[900, 0, 3000], [10900, 0, 3000]]);
    t.pset("Mechanical", [a.id, b.id, transition.id], SUPPLY);
    join(t, a.ports[1]!, transition.ports[0]!);
    join(t, transition.ports[1]!, b.ports[0]!);
    const p = plan(t);
    expect(fittings(p)).toHaveLength(0);
    expect(segments(p).map(s => [s.start.x, s.end.x])).toEqual([[0, 900], [10900, 12000]]);
  });
});

describe("the quantities of a fitting whose runs are drawn on to it", () => {
  /** An elbow with a quantity set, 100 mm short of both ducts it joins, landed in a model. */
  const landedElbow = () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], 100);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const weight = t.add("IFCQUANTITYWEIGHT", "'GrossWeight',$,$,4.25");
    const set = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_DuctFittingBaseQuantities',$,$,(#${weight})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${elbow.id}),#${set}`);
    const p = plan(t);
    const bend = fittings(p)[0]!;
    // The plan still holds the ends to go back to if the elbow is refused.
    expect(bend).toHaveProperty("extensionOrigins");
    const landed = landImport(hostModel(), p.records);
    expect(landed.dropped).toEqual([]);
    return { model: landed.model, bend: landed.model.elements[bend.id]! };
  };
  const exported = (model: ReturnType<typeof landedElbow>["model"]) =>
    exportIfc({ model, project: { id: "test", name: "Elbow" }, timeStamp: "2026-12-24T00:00:00" }).text;

  it("still describe it once it lands, and are exported", () => {
    const { model, bend } = landedElbow();
    expect(keptSetsCurrent(bend, model.elements)).toBe(true);
    expect(exported(model)).toContain("Qto_DuctFittingBaseQuantities");
    expect(exported(model)).toMatch(/IFCQUANTITYWEIGHT\('GrossWeight',\$,\$,4\.25/);
  });

  it("are left out once it is edited", () => {
    const { model, bend } = landedElbow();
    if (bend.kind !== "run_fitting") throw new Error("not a fitting");
    const moved = { ...bend, position: { ...bend.position, z: bend.position.z + 50 } };
    const edited = { ...model, elements: { ...model.elements, [bend.id]: moved } };
    expect(keptSetsCurrent(moved, edited.elements)).toBe(false);
    expect(exported(edited)).not.toContain("Qto_DuctFittingBaseQuantities");
  });
});

describe("a fitting refused while landing the plan", () => {
  it("restores both native ends on retry but keeps them extended if the elbow lands", () => {
    const t = start();
    const a = duct(t, "A", [0, 0, 3000], [900, 0, 3000], 100);
    const b = duct(t, "B", [1000, 100, 3000], [1000, 1000, 3000], 100);
    const elbow = fitting(t, "Elbow", [900, -100, 2900], [1100, 100, 3100], 2);
    join(t, a.ports[1]!, elbow.ports[0]!);
    join(t, elbow.ports[1]!, b.ports[0]!);
    const p = plan(t);
    const [first, second] = segments(p);
    const bend = fittings(p)[0]!;
    const accepted = landImport(hostModel(), p.records, { size: 1 });
    expect(accepted.dropped).toEqual([]);
    expect(accepted.model.elements[first!.id]).toMatchObject({ end: { x: 1000 }, links: { end: { elementId: bend.id } } });
    expect(accepted.model.elements[bend.id]).not.toHaveProperty("extensionOrigins");

    // Force a deterministic, fitting-only refusal using the provenance check.
    const retry = structuredClone(p.records);
    const refused = retry.find((r) => r.id === bend.id)!;
    Reflect.deleteProperty(refused, "provenance");
    const landed = landImport(hostModel(), retry, { size: 1 });
    expect(landed.dropped.map((r) => r.id)).toEqual([bend.id]);
    expect(landed.model.elements[bend.id]).toBeUndefined();
    expect(landed.model.elements[first!.id]).toMatchObject({ end: { x: 900, y: 0 } });
    expect(landed.model.elements[second!.id]).toMatchObject({ start: { x: 1000, y: 100 } });
    expect(first!.end.x).toBe(1000);
  });

  it("recomputes a surviving tap's station from the restored host start, once", () => {
    const t = start();
    const main = duct(t, "Main", [100, 0, 3000], [3900, 0, 3000], 200, 3);
    const branch = duct(t, "Branch", [2000, 300, 3000], [2000, 1500, 3000], 75);
    const supply = duct(t, "Supply", [-1000, 0, 3000], [-100, 0, 3000], 150);
    const tap = fitting(t, "Tap", [1900, 150, 2900], [2100, 300, 3100], 2);
    const transition = fitting(t, "Transition", [-100, -200, 2800], [100, 200, 3200], 2);
    join(t, main.ports[2]!, tap.ports[0]!);
    join(t, tap.ports[1]!, branch.ports[0]!);
    join(t, supply.ports[1]!, transition.ports[0]!);
    join(t, transition.ports[1]!, main.ports[0]!);
    const p = plan(t);
    const lost = fittings(p).find((r) => r.fittingType === "transition")!;
    const seated = fittings(p).find((r) => r.host)!;
    const [trunk, leg] = segments(p);
    expect(seated.host!.s).toBe(2000);
    const dropped = new Set([lost.id]);
    const { kept } = settleDropped(p.records, dropped);
    expect(kept.find((r) => r.id === trunk!.id)).toMatchObject({ start: { x: 100 }, branches: [seated.id] });
    expect(kept.find((r) => r.id === seated.id)).toMatchObject({ position: { x: 2000 }, host: { s: 1900 } });
    expect(kept.find((r) => r.id === leg!.id)).toMatchObject({ start: { y: 200 } });
    expect(settleDropped(kept, dropped).kept).toEqual(kept);
    dropped.add(seated.id);
    const next = settleDropped(kept, dropped).kept;
    expect(next.find((r) => r.id === leg!.id)).toMatchObject({ start: { y: 300 } });
  });
});
