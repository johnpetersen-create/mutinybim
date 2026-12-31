/**
 * @jest-environment node
 *
 * A duct the file draws at a slope comes in at that slope, whatever it is, and one note counts those no usual elbow makes and those so
 * near level or upright that the file may not mean it. One that rises 0.01 to 0.1 mm still comes in level
 * (`import-level-runs.test.ts`). The slope survives an export and a second import, and
 * the original file is written back unchanged.
 *
 * Fails before the change: only the ducts at 0° and 45° come in.
 */
import { landImport, planIfcImport, segmentWidthAxis, validateModel, withUpgradePolicy, type BimElement, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { settleDropped } from "../../bim-kernel/src/import/apply";
import { exportIfc, exportIfcOntoBase, readIfcSource } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";
import { READ, join, segment, start, type P3 } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

const RAD = Math.PI / 180;
const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };
type Text = ReturnType<typeof start>;
type Section = Parameters<typeof segment>[5];
const RECT: Section = { w: 400, h: 200 };
const ROUND: Section = { r: 125 };
const runs = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
const slopeOf = (r: RunSegment) => Math.atan2(Math.abs(r.end.z - r.start.z), Math.hypot(r.end.x - r.start.x, r.end.y - r.start.y)) / RAD;
const slopes = (m: ModelState) => runs(m).map(slopeOf).sort((a, b) => a - b);
const SLOPE_NOTE = /at an unusual slope/;
const LEVEL_NOTE = /hair off level/;
const notes = (p: { report: { notes: readonly string[] } }, which: RegExp) => p.report.notes.filter((n) => which.test(n));
/** `mm` along a line climbing east at `slope`. */
const up = (from: P3, slope: number, mm = 3000): P3 => [from[0] + mm * Math.cos(slope * RAD), from[1], from[2] + mm * Math.sin(slope * RAD)];

/** Ducts beside each other, a metre apart: each to the point `to` gives from its start. */
function file(to: readonly ((from: P3) => P3)[], section: Section = RECT, more: (t: Text) => void = () => undefined): string {
  const t = start();
  const made = to.map((end, i) => segment(t, "IFCDUCTSEGMENT", `Duct ${i}`, [0, i * 1000, 3000], end([0, i * 1000, 3000]), section));
  t.pset("Mechanical", made.map((m) => m.id), SUPPLY);
  more(t);
  return t.text();
}
const at = (slope: number) => (from: P3) => up(from, slope);
const rising = (mm: number) => (from: P3): P3 => [from[0] + 3000, from[1], from[2] + mm];

function bringIn(text: string) {
  const p = planIfcImport(readIfcSource(text, READ), { model: hostModel(), ...READ });
  const landed = withUpgradePolicy(() => true, () => landImport(hostModel(), p.records));
  expect(validateModel(landed.model)).toEqual([]);
  return { p, landed };
}

describe("a duct the file draws at a slope", () => {
  it.each([["rectangular", RECT], ["round", ROUND]] as const)("comes in as drawn when it is %s", (_, section) => {
    const drawn = [0.3, 1.146, 20, 37.5, 89.7];
    const { p, landed } = bringIn(file(drawn.map(at), section));
    expect(landed.dropped).toEqual([]);
    expect(slopes(landed.model)).toEqual(drawn.map((s) => expect.closeTo(s, 4)));
    expect(notes(p, SLOPE_NOTE)).toEqual(["5 ducts are at an unusual slope, kept as the file draws them. 2 of them are within half a degree of level or upright; check that the file means it"]);
  });

  it("is told apart from one drawn a hair off level at 0.1 mm of rise, in one file", () => {
    const { p, landed } = bringIn(file([rising(0.005), rising(0.0999), rising(0.1001), rising(0.11), at(20)]));
    expect(landed.dropped).toEqual([]);
    expect(runs(landed.model).map((r) => r.end.z - r.start.z)).toEqual([0.005, 0, 0.1001, 0.11, 3000 * Math.sin(20 * RAD)].map((mm) => expect.closeTo(mm, 5)));
    expect(notes(p, LEVEL_NOTE)).toEqual([expect.stringMatching(/^1 duct the file draws a hair off level was set level/)]);
    expect(notes(p, SLOPE_NOTE)).toEqual([expect.stringMatching(/^3 ducts are at an unusual slope, .+\. 2 of them are within half a degree/)]);
  });

  it("isn't noted at a slope elbows are usually made for, and the note speaks of one duct as one", () => {
    expect(notes(bringIn(file([0, 15, 22.5, 45, 75, 90].map(at))).p, SLOPE_NOTE)).toEqual([]);
    expect(notes(bringIn(file([at(20)])).p, SLOPE_NOTE)).toEqual(["1 duct is at an unusual slope, kept as the file draws it"]);
    expect(notes(bringIn(file([at(0.3)])).p, SLOPE_NOTE)).toEqual(["1 duct is at an unusual slope, kept as the file draws it. It is within half a degree of level or upright; check that the file means it"]);
  });

  it.each([1000, 3000, 10000])("counts one exactly half a degree off as far enough at elevation %d", (z) => {
    const mm = (v: number) => Math.round(v * 1000) / 1000;
    const far = 2500 * Math.cos(0.5 * RAD);
    const off = 2500 * Math.sin(0.5 * RAD);
    const t = start();
    const made = [[mm(5000 + far), 0, mm(z + off)], [mm(5000 + off), 0, mm(z + far)]].map((end, i) =>
      segment(t, "IFCDUCTSEGMENT", `Duct ${i}`, [5000, i * 1000, z], [end[0]!, i * 1000, end[2]!], ROUND));
    t.pset("Mechanical", made.map((m) => m.id), SUPPLY);
    const { p, landed } = bringIn(t.text());
    expect(runs(landed.model)).toHaveLength(2);
    expect(notes(p, SLOPE_NOTE)).toEqual(["2 ducts are at an unusual slope, kept as the file draws them"]);
  });

  it("goes out and comes back at the same slope", () => {
    const first = bringIn(file([at(20), at(0.3), rising(0.11)]));
    const again = bringIn(exportIfc({ model: first.landed.model, project: { id: "slopes", name: "Slopes" }, timeStamp: "2026-12-30T00:00:00" }).text);
    expect(slopes(again.landed.model)).toEqual(slopes(first.landed.model).map((s) => expect.closeTo(s, 4)));
  });

  it("keeps the section direction of a square duct leaning 1.6° north-east from the IFC file", () => {
    const len = 3000;
    const horiz = len * Math.sin(1.6 * RAD);
    const dxy = horiz / Math.SQRT2;
    const dz = len * Math.cos(1.6 * RAD);
    const t = start();
    // segment() sets RefDirection = [1, 0, 0] for near-plumb pieces, so faces run along world X and Y (NOT 45° NE).
    const sq = segment(t, "IFCDUCTSEGMENT", "Leaning Square", [0, 0, 0], [dxy, dxy, dz], { w: 400, h: 400 });
    t.pset("Mechanical", [sq.id], SUPPLY);
    const { landed } = bringIn(t.text());
    expect(landed.dropped).toEqual([]);
    const [seg] = runs(landed.model);
    if (!seg) throw new Error("missing imported square duct");
    expect(seg.size).toEqual({ shape: "rect", width: 400, height: 400 });
    const w = segmentWidthAxis(landed.model.elements, seg);
    // Width axis stays along world Y (or X), NOT turned 45° to (-1/√2, 1/√2, 0).
    expect(Math.abs(w.y)).toBeGreaterThan(0.999);
    expect(Math.abs(w.x)).toBeLessThan(0.01);
    // Export and re-import round-trip preserves the same world-axis orientation.
    const again = bringIn(exportIfc({ model: landed.model, project: { id: "sq-lean", name: "SqLean" }, timeStamp: "2026-12-30T00:00:00" }).text);
    const [seg2] = runs(again.landed.model);
    if (!seg2) throw new Error("missing round-tripped square duct");
    const w2 = segmentWidthAxis(again.landed.model.elements, seg2);
    expect(Math.abs(w2.y)).toBeGreaterThan(0.999);
    expect(Math.abs(w2.x)).toBeLessThan(0.01);
  });

  it("keeps a 45°-turned square duct leaning 1.6° north-east turned 45° as drawn", () => {
    const len = 3000;
    const horiz = len * Math.sin(1.6 * RAD);
    const dxy = horiz / Math.SQRT2;
    const dz = len * Math.cos(1.6 * RAD);
    const u: P3 = [dxy / len, dxy / len, dz / len];
    const t = start();
    const profile = t.rect(400, 400);
    // Extrude with RefDirection = [-1/√2, 1/√2, 0] (faces turned 45° to match the NE lean).
    const shape = t.body([t.extrude(profile, len, t.axis3([0, 0, 0], u, [-Math.SQRT1_2, Math.SQRT1_2, 0]))]);
    const id = t.product("Level 1", "IFCDUCTSEGMENT", "Leaning Square 45", [0, 0, 0], shape, "$");
    t.pset("Mechanical", [id], SUPPLY);
    const { landed } = bringIn(t.text());
    expect(landed.dropped).toEqual([]);
    const [seg] = runs(landed.model);
    if (!seg) throw new Error("missing imported 45° square duct");
    const w = segmentWidthAxis(landed.model.elements, seg);
    expect(Math.abs(w.x)).toBeCloseTo(Math.SQRT1_2, 3);
    expect(Math.abs(w.y)).toBeCloseTo(Math.SQRT1_2, 3);
  });
});

/** A level duct drawn a hair off level, an elbow, and a duct climbing from it at 20°; and a table beside them. */
function bend(): string {
  const t = start();
  const corner: P3 = [3000, 0, 3000];
  const level = segment(t, "IFCDUCTSEGMENT", "Level", [0, 0, 3000], [2700, 0, 3000.05], ROUND);
  const slope = segment(t, "IFCDUCTSEGMENT", "Slope", up(corner, 20, 300), up(corner, 20, 3000), ROUND);
  const elbow = t.product("Level 1", "IFCDUCTFITTING", "Elbow", [0, 0, 0], t.body([t.extrude(t.rect(600, 250), 250, t.axis3([3000, 0, 2900]))]), "$");
  for (const [i, end] of [level.ports[1]!, slope.ports[0]!].entries()) {
    const own = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port ${i}',$,$,$,$,.SOURCEANDSINK.`);
    t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${own},#${elbow}`);
    join(t, end, own);
  }
  t.pset("Mechanical", [level.id, slope.id, elbow], SUPPLY);
  t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [0, 5000, 0], t.body([t.extrude(t.rect(900, 600), 750)]));
  return t.text();
}

describe("a sloping duct joined to one drawn a hair off level", () => {
  it("comes in joined: the one set level, the other at its slope", () => {
    const { p, landed } = bringIn(bend());
    expect(landed.dropped).toEqual([]);
    expect(slopes(landed.model)).toEqual([0, expect.closeTo(20, 3)]);
    const elbows = Object.values(landed.model.elements).filter((e) => e.kind === "run_fitting");
    expect(elbows).toHaveLength(1);
    expect(notes(p, LEVEL_NOTE)).toEqual([expect.stringMatching(/was set level/)]);
    expect(notes(p, SLOPE_NOTE)).toHaveLength(1);
  });
});

describe("written back onto the original file", () => {
  const back = (m: ModelState, text: string) => textOfBytes(exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text) }).bytes);
  /** What a version that refused such slopes brought in of the file. */
  const older = (m: ModelState): ModelState => {
    const refused = new Set(runs(m).filter((r) => slopeOf(r) > 0.001 && Math.abs(slopeOf(r) - 45) > 0.01).map((r) => r.id));
    const kept = settleDropped(Object.values(m.elements), refused).kept;
    return { ...m, elements: Object.fromEntries(kept.map((e): [string, BimElement] => [e.id, e])) };
  };
  /** The same, by a version from before landing renewed the mark of what a refused record was joined to. */
  const olderMarks = (m: ModelState): ModelState => {
    const left = older(m);
    return { ...left, elements: Object.fromEntries(Object.entries(left.elements).map(([id, e]): [string, BimElement] => {
      const was = m.elements[id];
      const mark = was && "provenance" in was ? was.provenance?.ifcSetsOf : undefined;
      return [id, mark && "provenance" in e && e.provenance ? { ...e, provenance: { ...e.provenance, ifcSetsOf: mark } } as BimElement : e];
    })) };
  };

  it("is the same file when nothing changed, and only a moved table differs when that moved", () => {
    const text = bend();
    const { model } = importInto(hostModel(), text);
    expect(runs(model)).toHaveLength(2);
    expect(back(model, text)).toBe(text);
    const table = Object.values(model.elements).find((e) => e.kind === "component");
    const moved = back(run(model, { type: "move_elements", ids: [table!.id], delta: { x: 0, y: 500 } }), text);
    expect(moved).not.toBe(text);
    expect(slopes(bringIn(moved).landed.model)).toEqual([0, expect.closeTo(20, 3)]);
  });

  it("stops at a moved sloping duct as at a moved level one: a moved run isn't written back yet", () => {
    const text = file([at(20), at(0)]);
    const { model } = importInto(hostModel(), text);
    for (const r of runs(model)) expect(() => back(run(model, { type: "move_elements", ids: [r.id], delta: { x: 0, y: 200 } }), text)).toThrow(/1 change can't be written onto the original file yet/);
  });

  it("takes an older import that left the sloping ducts out, and stops where one now joins what had come in", () => {
    const alone = file([at(20), at(0.3), at(0), at(45)]);
    const old = importInto(hostModel(), alone, "v1", undefined, {}, older).model;
    expect(runs(old)).toHaveLength(2);
    expect(back(old, alone)).toBe(alone);
    const joined = bend();
    const oldJoined = importInto(hostModel(), joined, "v1", undefined, {}, olderMarks).model;
    expect(runs(oldJoined)).toHaveLength(1);
    expect(() => back(oldJoined, joined)).toThrow(/can't be written onto the original file yet/);
    // Its mark renewed as the other duct was left out, it isn't called edited: it reads differently now, and the option takes the file's version.
    const renewed = importInto(hostModel(), joined, "v1", undefined, {}, older).model;
    const [level] = runs(renewed);
    if (!level) throw new Error("no level duct");
    expect(() => back(renewed, joined)).toThrow(/either edited or read differently/);
    const keepingTheFile = (m: ModelState) => textOfBytes(exportIfcOntoBase({ model: m, base: bytesOfText(joined), keepOriginal: true }).bytes);
    expect(keepingTheFile(renewed)).toBe(joined);
    // A real edit stops it all the same, with the option too.
    expect(() => keepingTheFile(run(renewed, { type: "move_elements", ids: [level.id], delta: { x: 0, y: 200 } }))).toThrow(/can't be written onto the original file yet/);
  });
});
