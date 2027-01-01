/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { measureElement } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { derivedZonesOfHost } from "@permitzip/bim-kernel/spaces";
import { asElementId as id, asRevision, DEFAULT_SETTINGS, type Beam, type BimElement, type Column, type ElementId, type ElementTypeElement, type ModelState, type PartTypeElement, type Vec2 } from "@permitzip/bim-kernel/types";
import { CLASS_POINT, CLASS_SOLIDS_POINT, contribute, definePack, installedFirstPartyPacks, PackSet, runPackCalc, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { serviceNetworkTotals } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import {
  BEAM_SERVICEABILITY_RULE, COLUMN_ON_BEAM_RULE, COLUMN_ON_BEAM_RULE_ID, columnBearings, FOOTING_BLOCK_DEPENDENCY, FOOTING_UNSUPPORTED_RULE, FOOTING_UNSUPPORTED_RULE_ID, footingFor, frameOf, GRAVITY_LOAD_PATH_CALC, GRAVITY_LOAD_PATH_CALC_ID, GRAVITY_LOAD_PATH_CALC_VERSION,
  GRAVITY_LOAD_SERVICE_ID, LOAD_KEYS, LOAD_PATH_READ_KINDS, spreadFootingSheetSpec, STRUCTURAL_FIELD_PROVIDER, STRUCTURAL_READS, STRUCTURAL_SERVICEABILITY_READ,
  sectionById, sectionDefinitionText, structuralLoadPath, TRIBUTARY_RULE_ID, type CaseLoads, type LoadPathResult,
} from "../src";
import { FT, GROUND, ROOF, twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create(installedFirstPartyPacks());
const inPack = <T>(fn: () => T): T => withPackSet(SET, fn);
const at = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });
const base = (key: string) => ({ id: id(key), version: 1, authoredRev: {} });
const TRANSFER = id("transfer");
const byId = <T extends { readonly id: string }>(rows: readonly T[], key: string): T => {
  const row = rows.find((r) => r.id === key);
  if (!row) throw new Error(`Missing ${key}`);
  return row;
};

function modelOf(...members: BimElement[]): ModelState {
  const levels: BimElement[] = [
    { ...base(GROUND), kind: "level", name: "Ground", elevationMm: 0 },
    { ...base(TRANSFER), kind: "level", name: "Transfer", elevationMm: 12 * FT },
    { ...base(ROOF), kind: "level", name: "Roof", elevationMm: 22 * FT },
  ];
  return {
    modelId: "transfer-bay", revision: asRevision(1), settings: DEFAULT_SETTINGS, connections: [],
    elements: Object.fromEntries([...levels, ...members].map((el) => [el.id, el])),
  };
}

function beam(key: string, start: Vec2, end: Vec2, levelId = TRANSFER, startOffsetMm = 0, endOffsetMm = startOffsetMm): Beam {
  const sectionName = levelId === TRANSFER ? "W24X55" : "W16X26";
  return {
    ...base(key), kind: "beam", start, end, sectionName, classId: "struct.beam_steel",
    values: { mark: key, "struct.section": sectionName, "struct.elastic_modulus": 29_000 },
    placement: { kind: "line", levelId, start, end, startOffsetMm, endOffsetMm, lateral: "center", vertical: "top" },
  };
}

function post(key: string, position: Vec2, offsetMm = 0, section = "W10X33", rotationDeg = 0): Column {
  const row = sectionById(section)!;
  return {
    ...base(key), kind: "column", position, height: 10 * FT, material: "steel", classId: "struct.column_steel",
    size: { x: to(row.flangeWidth, "mm"), y: to(row.depth, "mm") }, values: { mark: key, "struct.section": section },
    placement: { kind: "point", levelId: TRANSFER, position, offsetMm, rotationDeg },
  };
}

// The small catalogue omits W12X40. Supply a synthetic section with the stated 40 lb/ft weight.
const inch = (n: number) => qty("length", n, "in");
const definition = sectionDefinitionText({
  name: "W12X40", depth: inch(12), flangeWidth: inch(8), webThickness: inch(0.34), flangeThickness: inch(0.5),
  weight: qty("line_load", 40, "plf"), source: "Synthetic transfer bay",
});
if ("problem" in definition) throw new Error(definition.problem);
const columnDefinition = definition.text;

function support(mark: string, position: Vec2, heightFt = 12): BimElement[] {
  const placement = { kind: "point", levelId: GROUND, position, offsetMm: 0, rotationDeg: 0 } as const;
  return [
    {
      ...base(`C-${mark}`), kind: "column", position, placement, height: heightFt * FT, material: "steel",
      classId: "struct.column_steel", size: { x: 8 * 25.4, y: 12 * 25.4 },
      values: { mark: `C-${mark}`, "struct.section": "W12X40", "struct.section_definition": columnDefinition },
    },
    {
      ...base(`F-${mark}`), kind: "component", category: "footing", typeName: "Pad", classId: "struct.footing_pad",
      position, placement, size: at(5, 5), rotationDeg: 0, values: { mark: `F-${mark}` },
    },
  ];
}

const west = at(0, 0), east = at(30, 0), seat = at(10, 0), north = at(10, 20);
const lowerBay = (key = "TG-1") => [...support("W", west), ...support("E", east), beam(key, west, east)];

function transferBay(use = "struct.roof_ordinary"): ModelState {
  // A 10 ft strip centred on RB-1. RTU-1 is 5 ft from C-N and 15 ft from P-T.
  const outline = [at(5, 0), at(15, 0), at(15, 20), at(5, 20)];
  const equipment = twoBayFrame({
    rtuWeightLb: 3000, rtuAt: { x: 10, y: 15 }, rtuHost: { kind: "element", elementId: id("RB-1"), stationMm: 5 * FT },
  }).elements;
  return modelOf(
    ...lowerBay(), ...support("N", north, 22), post("P-T", seat), beam("RB-1", north, seat, ROOF),
    {
      ...base("Deck"), kind: "slab", outline, thickness: 38, classId: "struct.roof_deck",
      values: { mark: "Deck", "struct.occupancy": use },
      placement: { kind: "area", levelId: ROOF, outline, offsetMm: 0, vertical: "top", spanDirectionDeg: 0 },
    },
    equipment["type-rtu"]!, equipment["RTU-1"]!,
  );
}

const solve = (model: ModelState) => inPack(() => structuralLoadPath(model));
const seatOn = (beamId: string, ft: number) => ({ kind: "beam", id: beamId, station: expect.closeTo(ft * 0.3048, 7) });
const totalLbf = (path: LoadPathResult) => path.footings.reduce((sum, f) => sum + to(f.load.total, "lbf"), 0);

function expectLoads(load: CaseLoads, dead: number, live = 0, equipment = 0) {
  expect(to(load.dead, "lbf")).toBeCloseTo(dead, 5);
  expect(to(load.live, "lbf")).toBeCloseTo(live, 5);
  expect(to(load.equipment, "lbf")).toBeCloseTo(equipment, 5);
  expect(to(load.total, "lbf")).toBeCloseTo(dead + live + equipment, 5);
}

describe("a steel transfer bay", () => {
  it("transfers each case at 10 ft, solves the girder and balances every pound at the pads", () => {
    const path = solve(transferBay());
    // RB-1 holds the 10 ft roof strip alone, so Deck runs 5'-0" past RB-1 on each side.
    expect(path.problems).toEqual([
      "Deck has no stated self-weight, so its own weight isn't counted",
      expect.stringContaining("past RB-1 with no beam under"),
      expect.stringContaining("past RB-1 with no beam under"),
    ]);
    expect(path.unsupportedBeamEnds).toEqual([]);
    const roof = byId(path.beams, "RB-1");
    expect([roof.startColumnId, roof.endColumnId]).toEqual(["C-N", "P-T"]);
    // D = 20 × 26 = 520 lb, L = 20 × 10 × 20 = 4,000 lb. RTU splits 3:1.
    expectLoads(roof.startReaction, 260, 2000, 2250);
    expectLoads(roof.endReaction, 260, 2000, 750);
    const p = byId(path.columns, "P-T");
    expect(p.bearsOn).toEqual(seatOn("TG-1", 10));
    expectLoads(p.load, 260 + 10 * 33, 2000, 750);

    const girder = byId(path.beams, "TG-1");
    expect([girder.startColumnId, girder.endColumnId]).toEqual(["C-W", "C-E"]);
    expect(girder.pointLoads).toHaveLength(3);
    for (const [loadCase, pounds] of [["dead", 590], ["live", 2000], ["equipment", 750]] as const) {
      const point = girder.pointLoads.find((q) => q.loadCase === loadCase)!;
      expect(point).toMatchObject({ from: "P-T reaction", sourceMemberId: "P-T", at: expect.closeTo(10 * 0.3048, 7) });
      expect(to(point.load, "lbf")).toBeCloseTo(pounds, 5);
    }
    // Each end takes 30 × 55 / 2 = 825 lb plus its share of the 3,340 lb point load.
    expectLoads(girder.startReaction, 825 + 590 * 2 / 3, 4000 / 3, 500);
    expectLoads(girder.endReaction, 825 + 590 / 3, 2000 / 3, 250);
    // Shear changes sign at the post. M(10) = Rw × 10 − 55 × 10² / 2.
    const rw = 825 + 3340 * 2 / 3;
    expect(to(girder.maxShear, "lbf")).toBeCloseTo(rw, 5);
    expect(to(girder.maxMoment, "lbf.ft")).toBeCloseTo(rw * 10 - 2750, 4);
    expect(to(girder.maxMomentAt, "ft")).toBeCloseTo(10, 6);
    expect(girder.deflectionInputStatus).toBe("Modeled");
    expect(girder.maxDeflection).toBeGreaterThan(0);
    expect(girder.maxLiveDeflection).toBeGreaterThan(0);

    expectLoads(byId(path.footings, "F-N").load, 22 * 40 + 260, 2000, 2250);
    expectLoads(byId(path.footings, "F-W").load, 480 + 825 + 590 * 2 / 3, 4000 / 3, 500);
    expectLoads(byId(path.footings, "F-E").load, 480 + 825 + 590 / 3, 2000 / 3, 250);
    const dead = 20 * 26 + 10 * 33 + 30 * 55 + (22 + 2 * 12) * 40;
    expect(totalLbf(path)).toBeCloseTo(dead + 4000 + 3000, 5);
  });

  it("agrees with the registered read, gravity calc and schedule fields", () => inPack(() => {
    const model = transferBay();
    const path = structuralLoadPath(model);
    const read = byId(STRUCTURAL_READS, "struct.load_path");
    expect(read.run(model, {}, WHOLE_MODEL_READ_SCOPE)).toEqual(path);
    const calc = runPackCalc(SET, { calc: GRAVITY_LOAD_PATH_CALC_ID, inputs: {}, model });
    if (!calc.ok) throw new Error(calc.reason);
    expect(calc.run.detail).toEqual(path);
    expect(calc.run.values.find((v) => v.key === "girder_count")?.value).toBe(1);
    const field = (key: string, name: string) => STRUCTURAL_FIELD_PROVIDER.fields?.find((f) => f.path === name)
      ?.read?.(model.elements[key]!, { elements: model.elements });
    const girder = byId(path.beams, "TG-1");
    expect(field("TG-1", "max_moment")).toBeCloseTo(girder.maxMoment, 6);
    expect(field("TG-1", "max_shear")).toBeCloseTo(girder.maxShear, 6);
    expect(field("TG-1", "end_reaction")).toBeCloseTo(girder.startReaction.total, 6);
    for (const row of [...path.columns, ...path.footings]) expect(field(row.id, "gravity_total")).toBeCloseTo(row.load.total, 6);
  }));

  it("carries an unknown roof use through P-T to the transfer beam's live deflection", () => {
    const path = solve(transferBay("unknown"));
    expect(path.problems).toContainEqual(expect.stringContaining("has no live load"));
    expectLoads(byId(path.columns, "P-T").load, 590, 0, 750);
    for (const key of ["RB-1", "TG-1"]) {
      const b = byId(path.beams, key);
      expect(b.deflectionInputStatus).toBe("Live incomplete");
      expect(b.maxLiveDeflection).toBeUndefined();
      expect(b.maxDeflection).toBeGreaterThan(0);
    }
  });
});

describe("shared and stacked support paths", () => {
  it("counts both branches of a diamond once at C-W and F-W", () => {
    const mid = at(15, 0);
    const path = solve(modelOf(
      ...lowerBay(), post("U-W", west), post("P-T", mid), beam("RB-1", west, mid, ROOF),
    ));
    expect(path.problems).toEqual([]);
    expect(path.unsupportedBeamEnds).toEqual([]);
    expect(byId(path.columns, "U-W").bearsOn).toEqual({ kind: "column", id: "C-W" });
    expect(byId(path.columns, "P-T").bearsOn).toEqual(seatOn("TG-1", 15));
    const upper = 10 * 33 + 15 * 26 / 2; // Each post carries one end of RB-1.
    const viaGirder = (30 * 55 + upper) / 2;
    expectLoads(byId(path.beams, "TG-1").startReaction, viaGirder);
    expectLoads(byId(path.columns, "C-W").load, 480 + upper + viaGirder);
    expectLoads(byId(path.footings, "F-W").load, 480 + upper + viaGirder);
    expectLoads(byId(path.footings, "F-E").load, 480 + viaGirder);
    expect(totalLbf(path)).toBeCloseTo(2 * 480 + 1650 + 2 * 330 + 390, 5);
  });

  it("solves B3 → P3 → B2 → P2 → B1 before sending reactions to the pads", () => {
    const mid = at(10, 10), far = at(30, 10);
    const path = solve(modelOf(
      ...lowerBay("B1"), post("P2", seat), beam("B2", seat, north, ROOF), ...support("N", north, 22),
      post("P3", mid, 10 * FT), beam("B3", mid, far, ROOF, 10 * FT), ...support("R", far, 32),
    ));
    expect(path.problems).toEqual([]);
    expect(path.unsupportedBeamEnds).toEqual([]);
    expect(path.beams.map((b) => b.id)).toEqual(["B3", "B2", "B1"]);
    const p3 = 330 + 520 / 2;
    const p2 = 330 + (520 + p3) / 2;
    for (const [key, target, load] of [["P3", "B2", p3], ["P2", "B1", p2]] as const) {
      const column = byId(path.columns, key);
      expect(column.bearsOn).toEqual(seatOn(target, 10));
      expectLoads(column.load, load);
      expect(byId(path.beams, target).pointLoads).toEqual([
        expect.objectContaining({ sourceMemberId: key, loadCase: "dead", at: expect.closeTo(3.048, 6), load: expect.closeTo(qty("force", load, "lbf"), 5) }),
      ]);
    }
    expectLoads(byId(path.footings, "F-W").load, 480 + 825 + p2 * 2 / 3);
    expectLoads(byId(path.footings, "F-E").load, 480 + 825 + p2 / 3);
    expect(totalLbf(path)).toBeCloseTo((12 + 12 + 22 + 32) * 40 + 2 * 330 + 2 * 520 + 1650, 5);
  });

  it("isolates a beam–girder–column loop and still totals the neighbouring bay", () => {
    // B1 rises 10 ft to G2. Its midpoint is 5 ft below G2, where C1 stands to carry G2's end.
    const joint = at(70, 0), mid = at(60, 0);
    const b1 = beam("B1", at(50, 0), joint, TRANSFER, 0, 10 * FT);
    const model = modelOf(
      ...lowerBay(), post("P-T", seat),
      { ...b1, values: { ...b1.values, "struct.end_support": "G2" } },
      beam("G2", joint, mid, TRANSFER, 10 * FT), { ...post("C1", mid, 5 * FT), height: 5 * FT },
    );
    const path = solve(model);
    for (const key of ["B1", "G2", "C1"]) {
      expect(path.problems).toContainEqual(expect.stringMatching(new RegExp(`^${key} .*circular load path`)));
    }
    expect(path.beams.map((b) => b.id)).toEqual(["TG-1"]);
    expect(byId(path.columns, "C1").bearsOn).toBeNull();
    const walk = inPack(() => serviceNetworkTotals(model, GRAVITY_LOAD_SERVICE_ID));
    if (!walk.ok) throw new Error(walk.reason);
    for (const [key, share] of [["F-W", 220], ["F-E", 110]] as const) {
      const pounds = 480 + 825 + share;
      expect(walk.totals.get(key)?.[LOAD_KEYS.dead]).toBeCloseTo(qty("force", pounds, "lbf"), 5);
      expectLoads(byId(path.footings, key).load, pounds);
    }
  });
});

describe("a counted post needs a unique beam top in the same structure", () => {
  const girder = beam("TG-1", west, east);
  const p = post("P-T", seat);
  function refused(path: LoadPathResult) {
    const column = byId(path.columns, "P-T");
    expect(column.load.total).toBeGreaterThan(0);
    expect(column.bearsOn).toBeNull();
    for (const b of path.beams) expect(b.pointLoads).toEqual([]);
  }
  function transferred(path: LoadPathResult, stationFt: number, pounds: number) {
    expect(byId(path.columns, "P-T").bearsOn).toMatchObject(seatOn("TG-1", stationFt));
    expect(byId(path.beams, "TG-1").pointLoads).toEqual([
      expect.objectContaining({
        sourceMemberId: "P-T", loadCase: "dead", at: expect.closeTo(stationFt * 0.3048, 7),
        load: expect.closeTo(qty("force", pounds, "lbf"), 5),
      }),
    ]);
  }

  it("rejects a 45° post beyond the corner even within 50 mm of both edges", () => {
    // At 45° the corner lies 49√2 mm along the post's local x, beyond its 50.04 mm half-width.
    const position = { x: east.x + 49, y: 7.01 * 25.4 / 2 + 49 };
    const turned = (degrees: number) => solve(modelOf(girder, post("P-T", position, 0, "W8X10", degrees)));
    const straight = turned(0);
    transferred(straight, 30, 100);
    expect(byId(straight.columns, "P-T").bearsOn).toMatchObject({ projectedStation: expect.closeTo(9.144 + 0.049, 7) });
    refused(turned(45));
  });

  it("uses the inverted tee's 24 in. web top and excludes the lower ledge", () => {
    const tee: Beam = {
      ...girder, classId: "struct.beam_precast", sectionName: "IT42/24", widthMm: 914.4, depthMm: 1066.8,
      values: { mark: "TG-1", "struct.section": "IT42/24" },
    };
    // Turning the narrow flange across the beam gives a 50 mm half-width in y.
    const onTee = (y: number) => solve(modelOf(tee, post("P-T", { ...seat, y }, 0, "W8X10", 90)));
    transferred(onTee(0), 10, 100);
    refused(onTee(400));
  });

  it.each([["low", -1], ["high", 1]] as const)("keeps the plan station on a 1:4 slope for a post cut to the %s edge", (_edge, side) => {
    const slope = beam("TG-1", west, east, TRANSFER, 0, east.x / 4);
    // Turn the 9.73 in. depth along the span. Each edge differs from the centre by 30.9 mm,
    // beyond both the seat gap and clash tolerances at the centre alone.
    const cut = (seat.x + side * 9.73 * 25.4 / 2) / 4;
    transferred(solve(modelOf(slope, post("P-T", seat, cut, "W10X33", 90))), 10, 330);
  });

  it("withholds a shared seat until the crossing beam drops one depth", () => {
    const crossing = (z: number) => beam("BX", at(10, -10), at(10, 10), TRANSFER, z);
    const both = solve(modelOf(girder, crossing(0), p));
    refused(both);
    expect(both.problems).toContainEqual(expect.stringContaining("P-T stands on multiple beams"));
    const one = solve(modelOf(girder, crossing(-23.6 * 25.4), p));
    transferred(one, 10, 330);
    expect(byId(one.beams, "BX").pointLoads).toEqual([]);
    expect(one.problems).toEqual([]);
  });

  it("excludes a beam demolished when the post is built", () => {
    const existing = { ...girder, phaseCreated: "phase-existing" };
    transferred(solve(modelOf(existing, p)), 10, 330);
    refused(solve(modelOf({ ...existing, phaseDemolished: "phase-new" }, p)));
  });

  it("excludes a beam across a structural separation", () => {
    const grouped = { ...girder, values: { ...girder.values, "struct.separation_group": "west" } };
    const groupedPost = (group: string) => ({ ...p, values: { ...p.values, "struct.separation_group": group } });
    transferred(solve(modelOf(grouped, groupedPost("west"))), 10, 330);
    refused(solve(modelOf(grouped, groupedPost("east"))));
  });

  it("preserves counted post and beam totals when the transfer beam rests only on a zero-length girder", () => {
    const zeroGirder: Beam = { ...beam("G-ZERO", west, west), values: { mark: "G-ZERO", "struct.section": "W24X55" } };
    const transfer: Beam = {
      ...girder,
      values: { ...girder.values, "struct.start_support": "G-ZERO", "struct.end_support": "G-ZERO" },
    };
    const m = modelOf(zeroGirder, transfer, p);
    const path = solve(m);
    expect(path.problems).toContainEqual(expect.stringContaining("G-ZERO has no length"));
    const tg = byId(path.beams, "TG-1");
    expect(tg.startSupport).toBeNull();
    expect(tg.endSupport).toBeNull();
    const col = byId(path.columns, "P-T");
    expect(col.loadCounted).toBe(true);
    expectLoads(col.load, 330);
    expect(path.unsupportedBeamEnds.filter((u) => u.beamId === "TG-1")).toHaveLength(2);
    const calc = inPack(() => runPackCalc(SET, { calc: GRAVITY_LOAD_PATH_CALC_ID, inputs: {}, model: m }));
    expect(calc.ok && calc.run.values.find((v) => v.key === "girder_count")?.value).toBe(1);
  });

  it("does not bridge incompatible phases or separation groups through an intermediate column", () => {
    // 1. Existing ungrouped post P-T carries a New roof beam RB-1, while standing on an Existing transfer beam demolished in New.
    // Wait: if TG-1 is demolished in phase-new and P-T is phase-existing (undemolished), P-T and TG-1 coexist in phase-existing,
    // while RB-1 (phase-new) and TG-1 (demolished in phase-new) never coexist. TG-1 must receive P-T's 330 lb only, never RB-1's 260 lb.
    const existingPost: Column = { ...p, phaseCreated: "phase-existing" };
    const demolishedGirder: Beam = { ...girder, phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const newRoof: Beam = { ...beam("RB-1", north, seat, ROOF), phaseCreated: "phase-new" };
    const phased = solve(modelOf(...support("W", west).map((e) => ({ ...e, phaseCreated: "phase-existing" })), ...support("E", east).map((e) => ({ ...e, phaseCreated: "phase-existing" })), ...support("N", north, 22), demolishedGirder, existingPost, newRoof));
    expectLoads(byId(phased.columns, "P-T").load, 330 + 260);
    expect(byId(phased.beams, "TG-1").pointLoads.map((pt) => to(pt.load, "lbf"))).toEqual([expect.closeTo(330, 5)]);
    expectLoads(byId(phased.footings, "F-W").load, 480 + 825 + 220);

    // 2. Ungrouped post P-T between a "north" roof beam and a "south" transfer girder must not bridge north into south.
    const southGirder: Beam = { ...girder, values: { ...girder.values, "struct.separation_group": "south" } };
    const northRoof: Beam = { ...beam("RB-1", north, seat, ROOF), values: { mark: "RB-1", "struct.section": "W16X26", "struct.separation_group": "north" } };
    const separated = solve(modelOf(...support("W", west), ...support("E", east), ...support("N", north, 22), southGirder, p, northRoof));
    expect(byId(separated.beams, "TG-1").pointLoads.map((pt) => to(pt.load, "lbf"))).toEqual([expect.closeTo(330, 5)]);
    expectLoads(byId(separated.footings, "F-W").load, 480 + 825 + 220);

    // 3. Excluded phase-new roof deck/equipment or zero-load incomplete roof chain does not cross into an earlier-demolished transfer girder.
    const outline = [at(5, 0), at(15, 0), at(15, 20), at(5, 20)];
    const badDeck: BimElement = {
      ...base("Deck-New"), kind: "slab", outline, thickness: 38, classId: "struct.roof_deck", phaseCreated: "phase-new",
      values: { mark: "Deck-New", "struct.occupancy": "struct.unmapped_use" },
      placement: { kind: "area", levelId: ROOF, outline, offsetMm: 0, vertical: "top", spanDirectionDeg: 0 },
    };
    const untainted = solve(modelOf(
      ...support("W", west).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("E", east).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("N", north, 22),
      demolishedGirder, existingPost, newRoof, badDeck,
    ));
    expect(byId(untainted.beams, "RB-1").deflectionInputStatus).toBe("Live incomplete");
    expect(byId(untainted.beams, "TG-1").deflectionInputStatus).toBe("Modeled");

    // Existing roof beam + existing post + demolished transfer girder, with phase-new deck + phase-new RTU:
    // RB-1 carries the phase-new live/equipment loads, while demolished TG-1 receives 0 live, 0 equipment, and stays Modeled.
    const existingRoof: Beam = { ...beam("RB-1", north, seat, ROOF), phaseCreated: "phase-existing" };
    const newDeck: BimElement = {
      ...base("Deck-Live"), kind: "slab", outline, thickness: 38, classId: "struct.roof_deck", phaseCreated: "phase-new",
      values: { mark: "Deck-Live", "struct.occupancy": "struct.roof_ordinary" },
      placement: { kind: "area", levelId: ROOF, outline, offsetMm: 0, vertical: "top", spanDirectionDeg: 0 },
    };
    const eqEls = twoBayFrame({
      rtuWeightLb: 3000, rtuAt: { x: 10, y: 15 }, rtuHost: { kind: "element", elementId: id("RB-1"), stationMm: 5 * FT },
    }).elements;
    const newRtu: BimElement = { ...eqEls["RTU-1"]!, phaseCreated: "phase-new" };
    const mixedPhaseLoad = solve(modelOf(
      ...support("W", west).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("E", east).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("N", north, 22).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      demolishedGirder, existingPost, existingRoof, newDeck, eqEls["type-rtu"]!, newRtu,
    ));
    expectLoads(byId(mixedPhaseLoad.beams, "RB-1").endReaction, 260, 2000, 750);
    expectLoads(byId(mixedPhaseLoad.beams, "TG-1").startReaction, 825 + (330 + 260) * 2 / 3, 0, 0);
    expect(byId(mixedPhaseLoad.beams, "TG-1").deflectionInputStatus).toBe("Modeled");

    // Zero-newton uncatalogued phase-new roof beam carrying an unknown-occupancy phase-new deck also preserves its restricted chain.
    const uncountedNewRoof: Beam = {
      ...base("RB-ZERO"), kind: "beam", start: north, end: seat, sectionName: "CustomTimber", widthMm: 200, depthMm: 400, phaseCreated: "phase-new",
      values: { mark: "RB-ZERO" },
      placement: { kind: "line", levelId: ROOF, start: north, end: seat, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const zeroLoadChain = solve(modelOf(
      ...support("W", west).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("E", east).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("N", north, 22),
      demolishedGirder, existingPost, uncountedNewRoof, badDeck,
    ));
    expect(byId(zeroLoadChain.beams, "TG-1").deflectionInputStatus).toBe("Modeled");

    // 4. Unrelated support pairs whose element IDs contain `>` never collide in network.across.
    const bay1Post: Column = { ...post("A>B", at(10, -40)), phaseCreated: "phase-existing" };
    const bay1Beam: Beam = { ...beam("C", at(0, -40), at(30, -40)), phaseCreated: "phase-existing" };
    const bay1Supports = [...support("X1", at(0, -40)), ...support("X2", at(30, -40))].map((e) => ({ ...e, phaseCreated: "phase-existing" }));
    const soloFoot = to(byId(solve(modelOf(...bay1Supports, bay1Beam, bay1Post)).footings, "F-X1").load.dead, "lbf");
    const bay2Post: Column = { ...post("A", seat), phaseCreated: "phase-existing" };
    const bay2Girder: Beam = { ...beam("B>C", west, east), phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const combinedFoot = to(byId(solve(modelOf(
      ...bay1Supports, bay1Beam, bay1Post,
      ...support("W", west).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("E", east).map((e) => ({ ...e, phaseCreated: "phase-existing" })),
      ...support("N", north, 22),
      bay2Girder, bay2Post, newRoof,
    )).footings, "F-X1").load.dead, "lbf");
    expect(combinedFoot).toBeCloseTo(soloFoot, 5);

    // 5. An incompatible lower column at the same plan point does not block bearing or silence lint,
    // and an intermediate pedestal on a pad demolished in phase-new passes only coexisting loads to that pad.
    const foreignCol: Column = {
      ...base("C-FOREIGN"), kind: "column", position: seat, height: 12 * FT, material: "steel", classId: "struct.column_steel",
      size: { x: 8 * 25.4, y: 12 * 25.4 }, values: { mark: "C-FOREIGN", "struct.section": "W12X40", "struct.section_definition": columnDefinition, "struct.separation_group": "other" },
      placement: { kind: "point", levelId: GROUND, position: seat, offsetMm: 0, rotationDeg: 0 },
    };
    const myTransfer: Beam = { ...girder, values: { ...girder.values, "struct.separation_group": "main" } };
    const myPost: Column = { ...p, values: { ...p.values, "struct.separation_group": "main" } };
    const withForeignAndBeam = modelOf(foreignCol, myTransfer, myPost);
    expect(byId(solve(withForeignAndBeam).columns, "P-T").bearsOn).toEqual(seatOn("TG-1", 10));
    expect(runPackLint(withForeignAndBeam, SET).filter((f) => f.elementIds.includes(id("P-T"))).map((f) => f.rule)).toContain(COLUMN_ON_BEAM_RULE_ID);
    const withForeignOnly = modelOf(foreignCol, myPost);
    expect(runPackLint(withForeignOnly, SET).filter((f) => f.elementIds.includes(id("P-T"))).map((f) => f.rule)).toContain(FOOTING_UNSUPPORTED_RULE_ID);

    const pedPos = west;
    const demolishedPad: BimElement = {
      ...base("F-PAD"), kind: "component", category: "footing", typeName: "Pad", classId: "struct.footing_pad",
      phaseCreated: "phase-existing", phaseDemolished: "phase-new",
      position: pedPos, placement: { kind: "point", levelId: GROUND, position: pedPos, offsetMm: 0, rotationDeg: 0 },
      size: at(6, 6), rotationDeg: 0, values: { mark: "F-PAD" },
    };
    const pedestal: BimElement = {
      ...base("PED-W"), kind: "component", category: "pedestal", typeName: "Pedestal", classId: "struct.pedestal",
      phaseCreated: "phase-existing",
      position: pedPos, placement: { kind: "point", levelId: GROUND, position: pedPos, offsetMm: 0, rotationDeg: 0 },
      size: at(2, 2), rotationDeg: 0, values: { mark: "PED-W", "struct.pedestal_height_mm": 2 * FT },
    };
    const colOnPed: Column = {
      ...base("C-PED"), kind: "column", position: pedPos, phaseCreated: "phase-existing",
      height: 10 * FT, material: "steel", classId: "struct.column_steel", size: { x: 8 * 25.4, y: 12 * 25.4 },
      values: { mark: "C-PED", "struct.section": "W12X40", "struct.section_definition": columnDefinition },
      placement: { kind: "point", levelId: GROUND, position: pedPos, offsetMm: 2 * FT, rotationDeg: 0 },
    };
    const newWestRoof: Beam = { ...beam("RB-PED", pedPos, at(0, 20), TRANSFER), phaseCreated: "phase-new" };
    const pedPath = solve(modelOf(demolishedPad, pedestal, colOnPed, ...support("N2", at(0, 20)), newWestRoof));
    // C-PED self-weight = 10 × 40 = 400 lb (existing); RB-PED end reaction = 20 × 55 / 2 = 550 lb (phase-new).
    expect(byId(pedPath.columns, "C-PED").bearsOn).toEqual({ kind: "pedestal", id: "PED-W" });
    expectLoads(byId(pedPath.columns, "C-PED").load, 400 + 550);
    expectLoads(byId(pedPath.pedestals, "PED-W").load, 400 + 550);
    expectLoads(byId(pedPath.footings, "F-PAD").load, 400);
  });

  it("transfers onto rolled and very wide rectangular beams", () => {
    // 1. 500 x 100 mm rectangular beam rolled 90° about its top-anchored line: top rises to +250 mm above TRANSFER.
    const rolled: Beam = {
      ...base("B-ROLL"), kind: "beam", start: west, end: east, sectionName: "Rolled", widthMm: 500, depthMm: 100,
      values: { mark: "B-ROLL" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "center", rollDeg: 90 },
    };
    const rolledPath = solve(modelOf(rolled, post("P-T", seat, 250)));
    expect(byId(rolledPath.columns, "P-T").bearsOn).toEqual(seatOn("B-ROLL", 10));

    // 2. 5,000 mm wide transfer beam with post 2,100 mm off its centreline (> 2,000 mm base bucket cell).
    const wide: Beam = {
      ...base("B-WIDE"), kind: "beam", start: west, end: east, sectionName: "Wide", widthMm: 5000, depthMm: 400,
      values: { mark: "B-WIDE" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const widePath = solve(modelOf(wide, post("P-T", { x: seat.x, y: 2100 })));
    expect(byId(widePath.columns, "P-T").bearsOn).toEqual(seatOn("B-WIDE", 10));

    // 3. Top-anchored 500 × 5,000 mm deep beam rolled 90° throws its 5,000 mm depth sideways up to 5,000 mm off the axis,
    // and a free precast label on a plain rectangular beam does not defeat its stated physical dimensions.
    const deepRolled = (rollDeg: number, sectionName = "DeepRolled"): Beam => ({
      ...base("B-DEEP-ROLL"), kind: "beam", start: west, end: east, sectionName, widthMm: 500, depthMm: 5000,
      values: { mark: "B-DEEP-ROLL" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top", rollDeg },
    });
    expect([90, -90].some((deg) => byId(solve(modelOf(deepRolled(deg, "IT42/24"), post("P-T", { x: seat.x, y: 4500 }, 250))).columns, "P-T").bearsOn?.id === "B-DEEP-ROLL")).toBe(true);
    const wideWithFreeLabel: Beam = { ...wide, id: id("B-WIDE-IT"), sectionName: "IT42/24", widthMm: 5200, depthMm: 400, values: { mark: "B-WIDE-IT" } };
    expect(byId(solve(modelOf(wideWithFreeLabel, post("P-T", { x: seat.x, y: 2400 }))).columns, "P-T").bearsOn).toEqual(seatOn("B-WIDE-IT", 10));
  });

  it("refuses a plain beam with no stated width or depth instead of crediting the 200 x 400 mm visual fallback", () => {
    const bare: Beam = {
      ...base("B-BARE"), kind: "beam", start: west, end: east, sectionName: "",
      values: { mark: "B-BARE" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const m = modelOf(bare, p);
    const path = solve(m);
    refused(path);
    expect(path.problems).toContainEqual(expect.stringContaining("B-BARE, which states no section or cross-section dimensions"));
    const lint = runPackLint(m, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID || f.rule === COLUMN_ON_BEAM_RULE_ID);
    expect(lint.map((f) => [f.rule, f.message])).toEqual([
      [COLUMN_ON_BEAM_RULE_ID, "P-T stands on B-BARE, which states no dimensions; load transfer is withheld"],
    ]);

    // An unclassified beam carrying a precast label string without classId or dimensions neither carries the post nor claims precast self-weight.
    const unlabeledPrecast: Beam = { ...bare, id: id("B-FAKE-IT"), sectionName: "IT42/24", values: { mark: "B-FAKE-IT" } };
    const fakePath = solve(modelOf(unlabeledPrecast, p));
    refused(fakePath);
    expect(byId(fakePath.beams, "B-FAKE-IT").loadCounted).toBe(false);
    expectLoads(byId(fakePath.beams, "B-FAKE-IT").startReaction, 0);
    expect(fakePath.problems).toContainEqual(expect.stringContaining("B-FAKE-IT, which states no section or cross-section dimensions"));

    // When a measured transfer beam shares the seat zone with an unmeasured crossing beam, transfer proceeds to the measured beam while accurately noting the ignored unmeasured beam.
    const crossingBare: Beam = {
      ...bare, id: id("BX-BARE"), start: at(10, -10), end: at(10, 10), values: { mark: "BX-BARE" },
      placement: { kind: "line", levelId: TRANSFER, start: at(10, -10), end: at(10, 10), startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const mixed = solve(modelOf(girder, crossingBare, p));
    expect(byId(mixed.columns, "P-T").bearsOn).toEqual(seatOn("TG-1", 10));
    expect(mixed.problems).toContainEqual(expect.stringContaining("also touches BX-BARE, which states no section or cross-section dimensions and was ignored in favour of TG-1"));
  });

  it("keeps lint and solver aligned on steel joists and separation groups", () => {
    const checkLint = (m: ModelState) => runPackLint(m, SET)
      .filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID || f.rule === COLUMN_ON_BEAM_RULE_ID)
      .map((f) => [f.rule, f.message]);
    // Steel joist envelope alone under P-T: neither solver nor lint treats it as support.
    const joist: Beam = { ...girder, id: id("J-1"), classId: "struct.steel_joist", values: { mark: "J-1" } };
    expect(checkLint(modelOf(joist, p))).toEqual([[FOOTING_UNSUPPORTED_RULE_ID, "P-T has no footing below it, so its load reaches no foundation"]]);

    // Crossing beam in another separation group does not trigger a false multi-beam withholding warning.
    const myGirder: Beam = { ...girder, values: { ...girder.values, "struct.separation_group": "A" } };
    const otherBeam: Beam = { ...beam("BX", at(10, -10), at(10, 10)), values: { mark: "BX", "struct.section": "W24X55", "struct.separation_group": "B" } };
    const myPost: Column = { ...p, values: { ...p.values, "struct.separation_group": "A" } };
    expect(checkLint(modelOf(myGirder, otherBeam, myPost))).toEqual([[COLUMN_ON_BEAM_RULE_ID, "P-T stands on TG-1; check the transfer beam and bearing seat"]]);
  });

  it("scopes seat and field caches to the active pack set and versions struct.gravity_load_path", () => {
    expect(GRAVITY_LOAD_PATH_CALC_VERSION).toBe("1.1.0");
    expect(GRAVITY_LOAD_PATH_CALC.info.modelKinds).toEqual([...LOAD_PATH_READ_KINDS]);

    const customBeam: Beam = {
      ...base("CB-1"), kind: "beam", start: west, end: east, classId: "custom.hollow_carrier", sectionName: "Custom", widthMm: 300, depthMm: 400,
      values: { mark: "CB-1" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const m = modelOf(...support("W", west), ...support("E", east), customBeam, p);
    const noBodyPack = definePack({ id: "custom", name: "Custom", version: "1.0.0", kernel: "^1.2.0" }, [
      contribute(CLASS_POINT, [{ id: "custom.hollow_carrier", label: "Custom", discipline: "structure", parent: "struct.beam" }]),
      contribute(CLASS_SOLIDS_POINT, [{ classId: "custom.hollow_carrier", label: "Custom", solids: () => [] }]),
    ]);
    const customSet = PackSet.create([...installedFirstPartyPacks(), noBodyPack]);
    const readFooting = () => STRUCTURAL_FIELD_PROVIDER.fields?.find((f) => f.path === "gravity_total")?.read?.(m.elements["F-W"]!, { elements: m.elements });

    // Warm the standard pack set first, then verify the custom pack set on the identical `m.elements` withholds the seat and updates serviceability skip state.
    expect(withPackSet(SET, () => byId(structuralLoadPath(m).columns, "P-T").bearsOn)).toEqual(seatOn("CB-1", 10));
    expect(withPackSet(SET, readFooting)).toBeCloseTo(qty("force", 480 + 220, "lbf"), 4);
    expect(withPackSet(SET, () => BEAM_SERVICEABILITY_RULE.notChecked?.skips(m, m.elements["CB-1"]!))).toBe(true);
    expect(withPackSet(customSet, () => byId(structuralLoadPath(m).columns, "P-T").bearsOn)).toBeNull();
    expect(withPackSet(customSet, readFooting)).toBeCloseTo(qty("force", 480, "lbf"), 4);
    expect(withPackSet(customSet, () => BEAM_SERVICEABILITY_RULE.notChecked?.skips(m, m.elements["CB-1"]!))).toBe(false);

    // Connector tolerance is isolated in the spread-footing calc-sheet cache on identical `elements`,
    // and partial slices missing `organization` refuse when a foundation pad is demolished.
    const gappedSecondary: Beam = {
      ...beam("B-GAP", { x: 10 * FT, y: 15 }, north, TRANSFER),
      values: { mark: "B-GAP", "struct.section": "W16X26", "struct.start_support": "TG-1" },
    };
    const tolModel = modelOf(...lowerBay(), ...support("N", north), gappedSecondary);
    const deadKipAt = (connectorToleranceMm: number) => inPack(() => {
      const spec = spreadFootingSheetSpec(
        { ...tolModel, settings: { ...tolModel.settings, connectorToleranceMm } },
        { subjectId: "F-W", options: { allowable_bearing_psf: 3000, bars_x_size: "#6", bars_x_count: 7 } },
      );
      if ("refused" in spec) throw new Error(spec.refused);
      const deadInput = spec.inputs.find((inp) => inp.key === "dead");
      return deadInput?.bind.from === "typed" ? deadInput.bind.value : null;
    });
    expect(deadKipAt(1)).toBe(1.3);
    expect(deadKipAt(25)).toBe(1.48);

    const demolishedPadModel = modelOf(
      ...support("W", west).map((e) => e.kind === "component" ? { ...e, phaseCreated: "phase-existing", phaseDemolished: "phase-new" } : e),
    );
    const read = byId(STRUCTURAL_READS, "struct.load_path");
    const withoutOrg = read.run(demolishedPadModel, {}, { complete: false, holdsAll: (k) => k !== "organization" });
    expect(withoutOrg).toEqual({ refused: expect.stringContaining('"organization"') });
    expect(STRUCTURAL_SERVICEABILITY_READ.run(demolishedPadModel, {}, { complete: false, holdsAll: (k) => k !== "organization" })).toEqual({
      refused: expect.stringContaining('"organization"'),
    });
    expect(COLUMN_ON_BEAM_RULE.partialModelReadIssue?.(demolishedPadModel, { complete: false, holdsAll: (k) => k !== "organization" })).toContain("organization");

    // Incompatible beams on the same level do not steal deck tributary strips or slab-hosted equipment shares,
    // intermediate support beams preserve separation-group provenance, foundation helpers agree on compatible pads,
    // custom outlines do not inherit free precast catalogue weights, and offset section outlines are spatially indexed.
    const baseBay = transferBay();
    const baseDeck = baseBay.elements["Deck"]! as Extract<BimElement, { kind: "slab" }>;
    const deckA: BimElement = { ...baseDeck, values: { ...baseDeck.values, "struct.separation_group": "A" } };
    const rtuOnSlab: BimElement = {
      ...(baseBay.elements["RTU-1"]! as Extract<BimElement, { kind: "part" }>),
      host: { kind: "slab", elementId: id("Deck") },
      values: { ...(baseBay.elements["RTU-1"]! as Extract<BimElement, { kind: "part" }>).values, "struct.separation_group": "A" },
    };
    const typeGroupB: ElementTypeElement = { ...base("type-group-b"), kind: "element_type", forKinds: ["beam"], name: "Group B Beam", values: { "struct.separation_group": "B" } };
    const foreignRoofBeam: Beam = { ...beam("RB-FOREIGN", at(12, 20), at(12, 0), ROOF), typeId: id("type-group-b"), values: { mark: "RB-FOREIGN", "struct.section": "W16X26" } };
    const foreignModel: ModelState = {
      ...baseBay,
      elements: { ...baseBay.elements, Deck: deckA, "RTU-1": rtuOnSlab, "type-group-b": typeGroupB, "RB-FOREIGN": foreignRoofBeam },
    };
    const withForeignDeckBeam = solve(foreignModel);
    expect(to(byId(withForeignDeckBeam.beams, "RB-1").startReaction.live, "lbf") + to(byId(withForeignDeckBeam.beams, "RB-1").endReaction.live, "lbf")).toBeCloseTo(4000, 4);
    expect(to(byId(withForeignDeckBeam.beams, "RB-1").startReaction.equipment, "lbf") + to(byId(withForeignDeckBeam.beams, "RB-1").endReaction.equipment, "lbf")).toBeCloseTo(3000, 4);

    // Editing `element_type` `struct.separation_group` from "B" to "A" without touching RB-1 or RB-FOREIGN instances invalidates RB-1's derived tributary zone.
    expect(inPack(() => derivedZonesOfHost(foreignModel, foreignModel.elements["RB-1"]!, TRIBUTARY_RULE_ID))).toHaveLength(1);
    const compatibleTypeModel: ModelState = {
      ...foreignModel,
      elements: { ...foreignModel.elements, "type-group-b": { ...typeGroupB, values: { "struct.separation_group": "A" } } },
    };
    const afterTypeFlip = solve(compatibleTypeModel);
    expect(to(byId(afterTypeFlip.beams, "RB-1").startReaction.live, "lbf") + to(byId(afterTypeFlip.beams, "RB-1").endReaction.live, "lbf")).toBeLessThan(4000);

    // Coincident incompatible or demolished pad under a valid pedestal or column does not steal or block the compatible pad.
    const padA: BimElement = {
      ...base("F-A"), kind: "component", category: "footing", typeName: "Pad", classId: "struct.footing_pad",
      position: west, placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
      size: at(5, 5), rotationDeg: 0, values: { mark: "F-A", "struct.separation_group": "A" },
    };
    const padB: BimElement = { ...padA, id: id("F-B"), values: { mark: "F-B", "struct.separation_group": "B" } };
    const colA: Column = {
      ...base("C-A"), kind: "column", position: west, height: 10 * FT, material: "steel", classId: "struct.column_steel",
      size: { x: 8 * 25.4, y: 12 * 25.4 }, values: { mark: "C-A", "struct.section": "W12X40", "struct.section_definition": columnDefinition, "struct.separation_group": "A" },
      placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
    };
    expect(footingFor(modelOf(padB, colA), colA)).toEqual({ kind: "none" });
    expect(footingFor(modelOf(padA, padB, colA), colA)).toEqual({ kind: "ok", footingId: "F-A", how: "geometry" });

    // Column -> ungrouped pedestal -> coincident compatible + foreign/demolished pads resolves F-A across footingFor, lint, columnBearings and structuralLoadPath.
    const pedestal: BimElement = {
      ...base("PED-1"), kind: "component", category: "pedestal", typeName: "Pedestal", classId: "struct.pedestal",
      position: west, placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
      size: at(2, 2), rotationDeg: 0, values: { mark: "PED-1", "struct.pedestal_height_mm": 2 * FT },
    };
    const colOnPed: Column = { ...colA, placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 2 * FT, rotationDeg: 0 } };
    const pedModel = modelOf(padA, padB, pedestal, colOnPed);
    expect(footingFor(pedModel, colOnPed)).toEqual({ kind: "ok", footingId: "F-A", how: "geometry" });
    expect(inPack(() => columnBearings(frameOf(pedModel)).get("C-A"))).toEqual({ kind: "pedestal", id: "PED-1" });
    expect(runPackLint(pedModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID)).toEqual([]);
    const pedPath = solve(pedModel);
    expect(byId(pedPath.columns, "C-A").bearsOn).toEqual({ kind: "pedestal", id: "PED-1" });
    expect(byId(pedPath.footings, "F-A").columnIds).toEqual(["C-A"]);
    expectLoads(byId(pedPath.footings, "F-A").load, 400);
    expect(byId(pedPath.footings, "F-B").columnIds).toEqual([]);
    expectLoads(byId(pedPath.footings, "F-B").load, 0);
    const readFootingBelow = (mdl: ModelState) => withPackSet(SET, () => STRUCTURAL_FIELD_PROVIDER.fields?.find((f) => f.path === "footing_below")?.read?.(mdl.elements["PED-1"]!, { elements: mdl.elements }));
    expect(readFootingBelow(pedModel)).toBe("F-A");
    const lowerPadA: BimElement = { ...padA, placement: { ...(padA.placement as Extract<BimElement, { kind: "component" }>["placement"] & { kind: "point" }), offsetMm: -10 } };
    expect(readFootingBelow(modelOf(lowerPadA, padB, pedestal, colOnPed))).toBe("F-A");

    // Partial slices omitting `element_type` refuse when pads/members carry a `typeId`.
    const padTypeB: ElementTypeElement = { ...base("type-pad-b"), kind: "element_type", forKinds: ["component"], name: "Pad B", values: { "struct.separation_group": "B" } };
    const typedPadModel = modelOf(padTypeB, { ...padB, typeId: id("type-pad-b"), values: { mark: "F-B" } }, colA);
    expect(FOOTING_UNSUPPORTED_RULE.partialModelReadIssue?.(typedPadModel, { complete: false, holdsAll: (k) => k !== "element_type" })).toContain("element_type");
    expect(COLUMN_ON_BEAM_RULE.partialModelReadIssue?.(typedPadModel, { complete: false, holdsAll: (k) => k !== "element_type" })).toContain("element_type");

    const demolishedPad: BimElement = { ...padA, id: id("F-DEMO"), values: { mark: "F-DEMO" }, phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const survivingPad: BimElement = { ...padA, id: id("F-SURV"), values: { mark: "F-SURV" }, phaseCreated: "phase-new" };
    const newColOnPed: Column = { ...colOnPed, id: id("C-NEW"), phaseCreated: "phase-new", values: { mark: "C-NEW", "struct.section": "W12X40", "struct.section_definition": columnDefinition } };
    const phasedPedModel = modelOf(demolishedPad, survivingPad, { ...pedestal, phaseCreated: "phase-existing" }, newColOnPed);
    expect(footingFor(phasedPedModel, newColOnPed)).toEqual({ kind: "ok", footingId: "F-SURV", how: "geometry" });
    const phasedPedPath = solve(phasedPedModel);
    expect(byId(phasedPedPath.columns, "C-NEW").bearsOn).toEqual({ kind: "pedestal", id: "PED-1" });
    expect(byId(phasedPedPath.footings, "F-SURV").columnIds).toEqual(["C-NEW"]);
    expectLoads(byId(phasedPedPath.footings, "F-SURV").load, 400);

    // Phased replacement plates under a transfer-loaded beam transfer both full-life self-weight (once, never double-counted)
    // and phase-new post reactions, for both single-stud and shared two-stud plate paths.
    const IN = 25.4;
    const plateH = 1.5 * IN;
    const w24DepthMm = to(sectionById("W24X55")!.depth, "mm");
    const studTop = 12 * FT - plateH;
    const makeStud = (key: string, pos: Vec2): BimElement[] => [
      {
        ...base(key), kind: "column", position: pos, height: studTop, material: "timber",
        size: { x: 3.5 * IN, y: 3.5 * IN }, phaseCreated: "phase-existing",
        values: { mark: key, "material.id": "wood" },
        placement: { kind: "point", levelId: GROUND, position: pos, offsetMm: 0, rotationDeg: 0 },
      },
      {
        ...base(`F-${key}`), kind: "component", category: "footing", typeName: "Pad", classId: "struct.footing_pad",
        position: pos, phaseCreated: "phase-existing",
        placement: { kind: "point", levelId: GROUND, position: pos, offsetMm: 0, rotationDeg: 0 },
        size: at(1.5, 1.5), rotationDeg: 0, values: { mark: `F-${key}` },
      },
    ];
    const plateStart = { x: 0, y: -2 * FT }, plateEnd = { x: 0, y: 2 * FT };
    const plateBase = {
      kind: "beam" as const, start: plateStart, end: plateEnd, sectionName: "", widthMm: 3.5 * IN, depthMm: plateH,
      values: { mark: "PL-OLD", "material.id": "wood" },
      placement: { kind: "line" as const, levelId: GROUND, start: plateStart, end: plateEnd, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center" as const, vertical: "top" as const },
    };
    const plateOld: Beam = { ...base("PL-OLD"), ...plateBase, phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const plateNew: Beam = { ...base("PL-NEW"), ...plateBase, values: { mark: "PL-NEW", "material.id": "wood" }, phaseCreated: "phase-new" };
    const girderOnPlates: Beam = {
      ...beam("TG-PL", west, east, TRANSFER, w24DepthMm, w24DepthMm),
      phaseCreated: "phase-existing",
    };
    const eastHeightFt = (12 * FT + w24DepthMm) / FT;
    const eastColAndPad = support("E", east, eastHeightFt).map((el) => ({ ...el, phaseCreated: "phase-existing" }));
    const newPostOnGirder: Column = { ...post("P-NEW", seat, w24DepthMm), phaseCreated: "phase-new" };

    // 1) Shared two-stud phased replacement plates (`plateShares` + `columnsThrough`): 50/50 split of (825 + 220) = 1,045 lbf -> 522.5 lbf each.
    const twoStudPath = solve(modelOf(
      ...makeStud("S-S", { x: 0, y: -FT }), ...makeStud("S-N", { x: 0, y: FT }),
      plateOld, plateNew, ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expect(twoStudPath.unsupportedBeamEnds.filter((u) => u.beamId === "TG-PL")).toEqual([]);
    expectLoads(byId(twoStudPath.footings, "F-S-S").load, (825 + 220) / 2);
    expectLoads(byId(twoStudPath.footings, "F-S-N").load, (825 + 220) / 2);
    expectLoads(byId(twoStudPath.footings, "F-E").load, eastHeightFt * 40 + 825 + 110);

    // 2) Single centred stud under phased replacement plates: full 1,045 lbf on F-S-W.
    const oneStudPath = solve(modelOf(
      ...makeStud("S-W", west),
      plateOld, plateNew, ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expect(oneStudPath.unsupportedBeamEnds.filter((u) => u.beamId === "TG-PL")).toEqual([]);
    expectLoads(byId(oneStudPath.footings, "F-S-W").load, 825 + 220);

    // 3) Negative plate controls: a single stud does not bypass a demolished or foreign-group plate,
    // a two-stud pair ceases to share after one stud is demolished, and rotated replacement plates with differing shares refuse deterministically.
    const oldPlateOnlyPath = solve(modelOf(
      ...makeStud("S-W", west),
      plateOld, ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expectLoads(byId(oldPlateOnlyPath.footings, "F-S-W").load, 825);
    expect(oldPlateOnlyPath.problems).toContainEqual(expect.stringContaining("carries load from another phase or separation group that does not transfer"));

    const groupBPlate: Beam = { ...base("PL-B"), ...plateBase, phaseCreated: "phase-existing", values: { mark: "PL-B", "material.id": "wood", "struct.separation_group": "B" } };
    const groupAPost: Column = { ...newPostOnGirder, values: { ...newPostOnGirder.values, "struct.separation_group": "A" } };
    const foreignPlatePath = solve(modelOf(
      ...makeStud("S-W", west),
      groupBPlate, ...eastColAndPad, girderOnPlates, groupAPost,
    ));
    expectLoads(byId(foreignPlatePath.footings, "F-S-W").load, 825);
    expect(foreignPlatePath.problems).toContainEqual(expect.stringContaining("carries load from another phase or separation group that does not transfer"));

    // Neither concentric nor face-bearing fallback bypasses an incompatible plate under the girder itself.
    const groupAGirder: Beam = { ...girderOnPlates, values: { ...girderOnPlates.values, "struct.separation_group": "A" } };
    const blockedByForeignPlate = solve(modelOf(
      ...makeStud("S-W", west),
      groupBPlate, ...eastColAndPad, groupAGirder, groupAPost,
    ));
    expect(byId(blockedByForeignPlate.beams, "TG-PL").startSupport).toBeNull();
    expectLoads(byId(blockedByForeignPlate.footings, "F-S-W").load, 0);

    const permanentPlate: Beam = { ...base("PL-PERM"), ...plateBase, phaseCreated: "phase-existing", values: { mark: "PL-PERM", "material.id": "wood" } };
    const demolishedNorthStud = makeStud("S-N", { x: 0, y: FT }).map((el) => el.kind === "column" ? { ...el, phaseDemolished: "phase-new" } : el);
    const halfDemolishedPairPath = solve(modelOf(
      ...makeStud("S-S", { x: 0, y: -FT }), ...demolishedNorthStud,
      permanentPlate, ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expectLoads(byId(halfDemolishedPairPath.footings, "F-S-S").load, 412.5);
    expectLoads(byId(halfDemolishedPairPath.footings, "F-S-N").load, 412.5);

    const widePlateOld = (plateId: string, permanent = false): Beam => ({
      ...base(plateId), kind: "beam", start: { x: -60, y: -2 * FT }, end: { x: 180, y: 2 * FT }, sectionName: "", widthMm: 450, depthMm: plateH,
      phaseCreated: "phase-existing", ...(permanent ? {} : { phaseDemolished: "phase-new" as const }), values: { mark: plateId, "material.id": "wood" },
      placement: { kind: "line", levelId: GROUND, start: { x: -60, y: -2 * FT }, end: { x: 180, y: 2 * FT }, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center", vertical: "top" },
    });
    const widePlateNew: Beam = {
      ...base("PL-WIDE-NEW"), ...plateBase, widthMm: 450, phaseCreated: "phase-new", values: { mark: "PL-WIDE-NEW", "material.id": "wood" },
    };
    for (const permanent of [false, true]) {
      for (const oldId of ["PL-OLD", "A"]) {
        const shiftedPath = solve(modelOf(
          ...makeStud("S-S", { x: 60, y: -FT }), ...makeStud("S-N", { x: 60, y: FT }),
          widePlateOld(oldId, permanent), widePlateNew, ...eastColAndPad, girderOnPlates, newPostOnGirder,
        ));
        expect(byId(shiftedPath.beams, "TG-PL").startSupport).toBeNull();
      }
    }

    // 4) Mitred rectangular beam end (`endCutDeg: 60`) rejects post over cut-away corner and acute far spike while accepting post on projecting mitre,
    // and a wide-flange steel post does not bear through empty space between its flanges.
    const mitredBeam: Beam = {
      ...base("B-MITRE"), kind: "beam", start: west, end: east, sectionName: "", widthMm: 400, depthMm: 200, endCutDeg: 60,
      values: { mark: "B-MITRE" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const cutAwayModel = modelOf(mitredBeam, post("P-CUT", { x: 9124, y: 180 }, 0, "W8X10"));
    expect(byId(solve(cutAwayModel).columns, "P-CUT").bearsOn).toBeNull();
    expect(runPackLint(cutAwayModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID).map((f) => f.elementIds)).toEqual([["P-CUT"]]);

    const acuteSpikePost: Column = {
      ...base("P-SPIKE"), kind: "column", position: { x: 9580.41, y: -225 }, height: 10 * FT, material: "timber",
      size: { x: 300, y: 300 }, values: { mark: "P-SPIKE" },
      placement: { kind: "point", levelId: TRANSFER, position: { x: 9580.41, y: -225 }, offsetMm: 0, rotationDeg: 0 },
    };
    const acuteSpikeModel = modelOf(mitredBeam, acuteSpikePost);
    expect(byId(solve(acuteSpikeModel).columns, "P-SPIKE").bearsOn).toBeNull();
    expect(runPackLint(acuteSpikeModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID).map((f) => f.elementIds)).toEqual([["P-SPIKE"]]);

    const mitreInSpanModel = modelOf(mitredBeam, post("P-IN-MITRE", { x: 9124, y: -180 }, 0, "W8X10"));
    expect(byId(solve(mitreInSpanModel).columns, "P-IN-MITRE").bearsOn).toMatchObject({ kind: "beam", id: "B-MITRE", station: expect.closeTo(9.124, 6) });
    expect(runPackLint(mitreInSpanModel, SET).filter((f) => f.rule === COLUMN_ON_BEAM_RULE_ID).map((f) => f.elementIds)).toEqual([["B-MITRE", "P-IN-MITRE"]]);

    const mitreTipModel = modelOf(mitredBeam, post("P-TIP", { x: 9344, y: -180 }, 0, "W8X10"));
    const mitreTipPath = solve(mitreTipModel);
    expect(byId(mitreTipPath.columns, "P-TIP").bearsOn).toBeNull();
    expect(mitreTipPath.problems).toContainEqual(expect.stringContaining("P-TIP bears on B-MITRE beyond its supported centreline span"));
    expect(runPackLint(mitreTipModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID)).toEqual([]);
    expect(runPackLint(mitreTipModel, SET).filter((f) => f.rule === COLUMN_ON_BEAM_RULE_ID).map((f) => f.elementIds)).toEqual([["B-MITRE", "P-TIP"]]);

    const narrowBeam: Beam = {
      ...base("B-NARROW"), kind: "beam", start: west, end: east, sectionName: "", widthMm: 100, depthMm: 200,
      values: { mark: "B-NARROW" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const troughGapModel = modelOf(narrowBeam, post("P-TROUGH", { x: 9193, y: 0 }));
    expect(byId(solve(troughGapModel).columns, "P-TROUGH").bearsOn).toBeNull();
    expect(runPackLint(troughGapModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID).map((f) => f.elementIds)).toEqual([["P-TROUGH"]]);

    // 5) Precast column section on a precast beam is not a valid beam section, classified custom precast outlines get 0 catalogue weight,
    // filtered cross-group post reactions emit a diagnostic, and two-beam long-mark warnings stay <= 160 chars.
    const fakePrecastBeam: Beam = {
      ...base("B-PC-COL"), kind: "beam", classId: "struct.beam_precast", start: west, end: east, sectionName: "PC24X24",
      values: { mark: "B-PC-COL", "struct.section": "PC24X24" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const pcColBeamPath = solve(modelOf(fakePrecastBeam, p));
    expect(byId(pcColBeamPath.columns, "P-T").bearsOn).toBeNull();
    expect(byId(pcColBeamPath.beams, "B-PC-COL").loadCounted).toBe(false);
    expect(withPackSet(SET, () => STRUCTURAL_FIELD_PROVIDER.fields?.find((f) => f.path === "width")?.read?.(fakePrecastBeam, { elements: { "B-PC-COL": fakePrecastBeam } }))).toBeNull();
    expect(withPackSet(SET, () => measureElement({ "B-PC-COL": fakePrecastBeam }, fakePrecastBeam)?.values["qto.mass"])).toBeUndefined();

    // Uncounted timber post on a transfer beam produces 0 transferred reactions -> girder_count === 0.
    const uncountedPost: Column = {
      ...base("P-WOOD"), kind: "column", position: seat, height: 10 * FT, material: "timber",
      size: { x: 200, y: 200 }, values: { mark: "P-WOOD" },
      placement: { kind: "point", levelId: TRANSFER, position: seat, offsetMm: 0, rotationDeg: 0 },
    };
    const uncountedCalc = inPack(() => runPackCalc(SET, { calc: GRAVITY_LOAD_PATH_CALC_ID, inputs: {}, model: modelOf(...lowerBay(), uncountedPost) }));
    expect(uncountedCalc.ok && uncountedCalc.run.values.find((v) => v.key === "girder_count")?.value).toBe(0);

    // Lower-column selection is deterministic regardless of element insertion order, and excluded equipment/deck loads report diagnostics.
    const lowerExact: Column = {
      ...base("C-EXACT"), kind: "column", position: seat, height: 12 * FT, material: "steel", classId: "struct.column_steel",
      size: { x: 8 * 25.4, y: 12 * 25.4 }, values: { mark: "C-EXACT", "struct.section": "W12X40", "struct.section_definition": columnDefinition },
      placement: { kind: "point", levelId: GROUND, position: seat, offsetMm: 0, rotationDeg: 0 },
    };
    const lowerShortOffset: Column = {
      ...lowerExact, id: id("C-SHORT"), position: { x: seat.x + 100, y: 0 }, height: 11 * FT,
      size: { x: 300, y: 300 }, values: { ...lowerExact.values, mark: "C-SHORT" },
      placement: { kind: "point", levelId: GROUND, position: { x: seat.x + 100, y: 0 }, offsetMm: 0, rotationDeg: 0 },
    };
    expect(byId(solve(modelOf(lowerExact, lowerShortOffset, p)).columns, "P-T").bearsOn).toEqual({ kind: "column", id: "C-EXACT" });
    expect(byId(solve(modelOf(lowerShortOffset, lowerExact, p)).columns, "P-T").bearsOn).toEqual({ kind: "column", id: "C-EXACT" });

    const excludedDeckAndEq = solve({
      ...baseBay,
      elements: {
        ...baseBay.elements,
        Deck: deckA,
        "RB-1": { ...(baseBay.elements["RB-1"]! as Beam), values: { ...(baseBay.elements["RB-1"]! as Beam).values, "struct.separation_group": "B" } },
        "RTU-1": { ...(baseBay.elements["RTU-1"]! as Extract<BimElement, { kind: "part" }>), phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
      },
    });
    expect(excludedDeckAndEq.problems).toContainEqual(expect.stringContaining("Deck has no compatible supporting beam in its phase or separation group"));

    const longMark = "This is a very long name ".repeat(5);
    const bareCross: Beam = {
      ...base("BX-LONG"), kind: "beam", start: at(10, -10), end: at(10, 10), sectionName: "",
      values: { mark: longMark },
      placement: { kind: "line", levelId: TRANSFER, start: at(10, -10), end: at(10, 10), startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const longWarnings = runPackLint(
      modelOf({ ...girder, values: { ...girder.values, mark: longMark } }, bareCross, { ...p, values: { ...p.values, mark: longMark } }),
      SET,
    ).filter((f) => f.rule === COLUMN_ON_BEAM_RULE_ID);
    expect(longWarnings).toHaveLength(1);
    expect(longWarnings[0]!.message.length).toBeLessThanOrEqual(160);

    const crossGroupBridge = solve(modelOf(
      ...support("WW", west), ...support("EE", east), ...support("NN", north, 22), p,
      { ...girder, values: { ...girder.values, "struct.separation_group": "A" } },
      { ...beam("RB-B", north, seat, ROOF), values: { mark: "RB-B", "struct.section": "W16X26", "struct.separation_group": "B" } },
    ));
    expect(crossGroupBridge.problems).toContainEqual(expect.stringContaining("P-T carries load from another phase or separation group that does not transfer to TG-1"));

    // Custom outline with free precast label (even when classified `struct.beam_precast`) gets 0 catalogue self-weight, and an offset custom sectionOutline 4,500 mm off axis is indexed.
    const outlinedOffset: Beam = {
      ...base("B-OFFSET-OUTLINE"), kind: "beam", start: west, end: east, sectionName: "IT42/24", widthMm: 200, depthMm: 400,
      sectionOutline: [{ x: 4400, y: 0 }, { x: 4600, y: 0 }, { x: 4600, y: 400 }, { x: 4400, y: 400 }],
      values: { mark: "B-OFFSET-OUTLINE" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    expect(byId(solve(modelOf(outlinedOffset)).beams, "B-OFFSET-OUTLINE").loadCounted).toBe(false);
    expect(byId(solve(modelOf({ ...outlinedOffset, classId: "struct.beam_precast" })).beams, "B-OFFSET-OUTLINE").loadCounted).toBe(false);
    const offsetPath = solve(modelOf(outlinedOffset, post("P-OFF", { x: seat.x, y: 4500 })));
    expect(byId(offsetPath.columns, "P-OFF").bearsOn).toEqual(seatOn("B-OFFSET-OUTLINE", 10));
    expectLoads(byId(offsetPath.beams, "B-OFFSET-OUTLINE").startReaction, 220);

    // 6) Mutually exclusive replacement posts on a permanent transfer girder are refused in combined analysis rather than summed.
    const postOld: Column = { ...post("P-OLD", seat), phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const postReplacement: Column = { ...post("P-REPL", seat), phaseCreated: "phase-new" };
    const permSupports = [...support("W", west), ...support("E", east)].map((e) => ({ ...e, phaseCreated: "phase-existing" }));
    const permGirder: Beam = { ...girder, phaseCreated: "phase-existing" };
    const exclusivePostsPath = solve(modelOf(...permSupports, permGirder, postOld, postReplacement));
    expect(exclusivePostsPath.beams.some((b) => b.id === "TG-1")).toBe(false);
    expect(exclusivePostsPath.problems).toContainEqual(expect.stringContaining("TG-1 receives loads from mutually exclusive phases or separation groups"));
    expect(byId(exclusivePostsPath.columns, "P-OLD").bearsOn).toBeNull();
    expect(byId(exclusivePostsPath.columns, "P-REPL").bearsOn).toBeNull();

    // 7) Replacement beams under a permanent 200 ft² roof deck + 3,000 lbf equipment each receive their full 4,000 lbf live and 3,000 lbf equipment load,
    // including when coincident in either insertion order.
    const roofDeckOutline = [at(0, 0), at(20, 0), at(20, 10), at(0, 10)];
    const permRoofDeck: BimElement = {
      ...base("D-PERM"), kind: "slab", outline: roofDeckOutline, thickness: 38, classId: "struct.roof_deck", phaseCreated: "phase-existing",
      values: { mark: "D-PERM", "struct.occupancy": "struct.roof_ordinary" },
      placement: { kind: "area", levelId: ROOF, outline: roofDeckOutline, offsetMm: 0, vertical: "top", spanDirectionDeg: 0 },
    };
    const rtuFixtures = twoBayFrame({ rtuWeightLb: 3000, rtuAt: { x: 10, y: 5 } }).elements;
    const slabRtu: BimElement = {
      ...(rtuFixtures["RTU-1"]! as Extract<BimElement, { kind: "part" }>),
      levelId: ROOF, position: at(10, 5), phaseCreated: "phase-existing",
      host: { kind: "slab", elementId: id("D-PERM") },
    };
    const rbOld: Beam = { ...beam("RB-OLD", at(10, 0), at(10, 10), ROOF), phaseCreated: "phase-existing", phaseDemolished: "phase-new" };
    const rbNew: Beam = { ...beam("RB-NEW", at(10, 0), at(10, 10), ROOF), phaseCreated: "phase-new" };
    for (const orderedBeams of [[rbOld, rbNew], [rbNew, rbOld]] as const) {
      const replDeckPath = solve(modelOf(...orderedBeams, permRoofDeck, rtuFixtures["type-rtu"]!, slabRtu));
      for (const bId of ["RB-OLD", "RB-NEW"]) {
        const bRes = byId(replDeckPath.beams, bId);
        expect(to(bRes.startReaction.live, "lbf") + to(bRes.endReaction.live, "lbf")).toBeCloseTo(4000, 4);
        expect(to(bRes.startReaction.equipment, "lbf") + to(bRes.endReaction.equipment, "lbf")).toBeCloseTo(3000, 4);
      }
    }

    // 8) A thinner/lower replacement plate (5 mm gap below girder, touching stud) is not suppressed by a demolished 0 mm-gap plate.
    const thinnerPlateNew: Beam = {
      ...plateNew,
      depthMm: plateH - 5,
      placement: { ...plateBase.placement, startOffsetMm: 12 * FT - 5, endOffsetMm: 12 * FT - 5 },
    };
    const thinnerPlatePath = solve(modelOf(...makeStud("S-W", west), plateOld, thinnerPlateNew, ...eastColAndPad, girderOnPlates, newPostOnGirder));
    expectLoads(byId(thinnerPlatePath.footings, "F-S-W").load, 825 + 220);

    // 9) Lower-column selection checks actual rotated 2D section contact (never picking a nearer narrow stud across 56 mm of open air).
    const postAt1000 = post("P-1000", { x: 1000, y: 0 }, 0, "W8X10");
    const lowerWideContact: Column = {
      ...base("C-WIDE-A"), kind: "column", position: { x: 1130, y: 0 }, height: 12 * FT, material: "timber",
      size: { x: 300, y: 300 }, values: { mark: "C-WIDE-A" },
      placement: { kind: "point", levelId: GROUND, position: { x: 1130, y: 0 }, offsetMm: 0, rotationDeg: 0 },
    };
    const lowerThinClear: Column = {
      ...base("C-THIN-B"), kind: "column", position: { x: 875, y: 0 }, height: 12 * FT, material: "timber",
      size: { x: 38, y: 300 }, values: { mark: "C-THIN-B" },
      placement: { kind: "point", levelId: GROUND, position: { x: 875, y: 0 }, offsetMm: 0, rotationDeg: 0 },
    };
    for (const order of [[lowerWideContact, lowerThinClear], [lowerThinClear, lowerWideContact]] as const) {
      expect(byId(solve(modelOf(...order, postAt1000)).columns, "P-1000").bearsOn).toEqual({ kind: "column", id: "C-WIDE-A" });
    }

    // 10) Plain unclassified beams explicitly naming catalogue `struct.section` use exact catalogue contact geometry and dimensions.
    const plainItBeam: Beam = {
      ...base("B-PLAIN-IT"), kind: "beam", start: west, end: east, sectionName: "", widthMm: 32 * IN, depthMm: 42 * IN,
      values: { mark: "B-PLAIN-IT", "struct.section": "IT42/24" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const plainItLedgeMiss = modelOf(plainItBeam, post("P-IT-MISS", { x: seat.x, y: 400 }, 0, "W8X10", 90));
    expect(byId(solve(plainItLedgeMiss).columns, "P-IT-MISS").bearsOn).toBeNull();
    expect(runPackLint(plainItLedgeMiss, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID).map((f) => f.elementIds)).toEqual([["P-IT-MISS"]]);
    expect(byId(solve(modelOf(plainItBeam, post("P-IT-HIT", { x: seat.x, y: 0 }, 0, "W8X10", 90))).columns, "P-IT-HIT").bearsOn).toEqual(seatOn("B-PLAIN-IT", 10));

    const plainSteelNoSize: Beam = {
      ...base("B-PLAIN-W24"), kind: "beam", start: west, end: east, sectionName: "",
      values: { mark: "B-PLAIN-W24", "struct.section": "W24X55" },
      placement: { kind: "line", levelId: TRANSFER, start: west, end: east, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" },
    };
    const plainSteelPath = solve(modelOf(plainSteelNoSize, post("P-W24-HIT", seat, 0, "W8X10")));
    expect(byId(plainSteelPath.columns, "P-W24-HIT").bearsOn).toEqual(seatOn("B-PLAIN-W24", 10));
    expectLoads(byId(plainSteelPath.beams, "B-PLAIN-W24").startReaction, 825 + (100 * 2) / 3);

    // 11) Project material `service_catalog` dependencies, `part_type` separation-group inheritance, sloped mitre vertical reach, and cut/nearby plate geometry.
    expect(LOAD_PATH_READ_KINDS).toContain("service_catalog");
    expect(GRAVITY_LOAD_PATH_CALC.info.modelKinds).toContain("service_catalog");
    type CatalogEl = Extract<BimElement, { kind: "service_catalog" }>;
    const matRecId = "etype:material:PROJECT.PLATE_MAT";
    const catalogMatWood: CatalogEl = {
      ...base(matRecId), kind: "service_catalog", trade: "general",
      entry: { type: "material", id: "project.plate_mat", name: "Framing Lumber", category: "wood", color: "#c89d66" },
    };
    const catalogMatSteel: CatalogEl = {
      ...base(matRecId), kind: "service_catalog", trade: "general",
      entry: { type: "material", id: "project.plate_mat", name: "Structural Steel", category: "structure", color: "#67727c" },
    };
    const projMatPlate: Beam = { ...permanentPlate, values: { mark: "PL-PERM", "material.id": "project.plate_mat" } };
    const padDeps = new Set<ElementId>();
    const modelWithCatalogWood = modelOf(...makeStud("S-S", { x: 0, y: -FT }), ...makeStud("S-N", { x: 0, y: FT }), projMatPlate, ...eastColAndPad, girderOnPlates, catalogMatWood);
    FOOTING_BLOCK_DEPENDENCY.collect(modelWithCatalogWood.elements, id("F-S-S"), padDeps);
    expect(padDeps.has(id(matRecId))).toBe(true);
    expectLoads(byId(solve(modelWithCatalogWood).footings, "F-S-S").load, 412.5);
    const modelWithCatalogSteel = { ...modelWithCatalogWood, elements: { ...modelWithCatalogWood.elements, [matRecId]: catalogMatSteel } };
    expectLoads(byId(solve(modelWithCatalogSteel).footings, "F-S-S").load, 0);

    const partTypeGroupA: PartTypeElement = {
      ...base("pt-col-a"), kind: "part_type",
      definition: {
        familyName: "Col", typeName: "A", category: "generic",
        typeParams: [], typeValues: { "struct.separation_group": "A" }, instanceParams: [],
        connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
      },
    };
    const colWithPartType: Column = {
      ...colA, id: id("C-PT-A"), typeId: id("pt-col-a"), position: west,
      values: { mark: "C-PT-A", "struct.section": "W12X40", "struct.section_definition": columnDefinition },
      placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
    };
    const padGroupB: BimElement = { ...padA, id: id("F-PT-B"), values: { mark: "F-PT-B", "struct.separation_group": "B" } };
    const ptSepModel = modelOf(partTypeGroupA, padGroupB, colWithPartType);
    expect(byId(solve(ptSepModel).columns, "C-PT-A").bearsOn).toBeNull();
    expect(runPackLint(ptSepModel, SET).filter((f) => f.rule === FOOTING_UNSUPPORTED_RULE_ID).map((f) => f.elementIds)).toEqual([["C-PT-A"]]);
    expect(FOOTING_UNSUPPORTED_RULE.partialModelReadIssue?.(ptSepModel, { complete: false, holdsAll: (k) => k !== "part_type" })).toContain("part_type");

    const slopedMitreBeam: Beam = {
      ...base("B-SLOPE-MITRE"), kind: "beam", start: west, end: east, sectionName: "", widthMm: 400, depthMm: 400, endCutDeg: 60,
      values: { mark: "B-SLOPE-MITRE" },
      placement: { kind: "line", levelId: GROUND, start: west, end: east, startOffsetMm: 0, endOffsetMm: 9144, lateral: "center", vertical: "bottom" },
    };
    const slopedMitreOverhang = modelOf(slopedMitreBeam, post("P-SLOPE-TIP", { x: 9444, y: -180 }, 9844 - 12 * FT, "W8X10"));
    expect(runPackLint(slopedMitreOverhang, SET).filter((f) => f.rule === COLUMN_ON_BEAM_RULE_ID).map((f) => f.elementIds)).toEqual([["B-SLOPE-MITRE", "P-SLOPE-TIP"]]);
    expect(solve(slopedMitreOverhang).problems).toContainEqual(expect.stringContaining("P-SLOPE-TIP bears on B-SLOPE-MITRE beyond its supported centreline span"));

    // Nearby non-touching foreign plate 90 mm behind girder end does not block bearing, and a cut-away mitred plate establishes no support path.
    const behindForeignPlate: Beam = {
      ...base("PL-BEHIND"), ...plateBase,
      start: { x: -90, y: -2 * FT }, end: { x: -90, y: 2 * FT },
      values: { mark: "PL-BEHIND", "material.id": "wood", "struct.separation_group": "B" },
      placement: { ...plateBase.placement, start: { x: -90, y: -2 * FT }, end: { x: -90, y: 2 * FT } },
    };
    const tallStudWest = makeStud("S-W-TALL", west).map((el) => el.kind === "column" ? { ...el, height: 12 * FT - 20 } : el);
    const nonTouchingPlatePath = solve(modelOf(...tallStudWest, behindForeignPlate, ...eastColAndPad, groupAGirder, groupAPost));
    expectLoads(byId(nonTouchingPlatePath.footings, "F-S-W-TALL").load, 825 + 220);

    const mitrePlateOf = (endCutDeg?: number): Beam => ({
      ...base("PL-MITRE-CUT"), kind: "beam", start: { x: -180, y: -2 * FT }, end: { x: -180, y: 220 },
      sectionName: "", widthMm: 500, depthMm: plateH, ...(endCutDeg === undefined ? {} : { endCutDeg }),
      values: { mark: "PL-MITRE-CUT", "material.id": "wood" },
      placement: { kind: "line", levelId: GROUND, start: { x: -180, y: -2 * FT }, end: { x: -180, y: 220 }, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center", vertical: "top" },
    });
    const uncutPlatePath = solve(modelOf(
      ...makeStud("S-MC-1", { x: -180, y: -1.5 * FT }), ...makeStud("S-MC-2", { x: -180, y: 170 }),
      mitrePlateOf(), ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expect(byId(uncutPlatePath.beams, "TG-PL").startSupport).toMatchObject({ kind: "plate", id: "PL-MITRE-CUT" });
    const cutPlatePath = solve(modelOf(
      ...makeStud("S-MC-1", { x: -180, y: -1.5 * FT }), ...makeStud("S-MC-2", { x: -180, y: 170 }),
      mitrePlateOf(-60), ...eastColAndPad, girderOnPlates, newPostOnGirder,
    ));
    expect(byId(cutPlatePath.beams, "TG-PL").startSupport).toBeNull();
    expectLoads(byId(cutPlatePath.footings, "F-S-MC-1").load, 0);
    expectLoads(byId(cutPlatePath.footings, "F-S-MC-2").load, 0);

    // 12) Permanent ungrouped deck carrier keeps consistent 50% share across successive grouped replacement neighbours and off-deck grouped beams.
    const permLeftCarrier: Beam = { ...beam("RB-LEFT-PERM", at(0, 0), at(0, 10), ROOF), phaseCreated: "phase-existing" };
    const rightGroupA: Beam = {
      ...beam("RB-RIGHT-A", at(20, 0), at(20, 10), ROOF), phaseCreated: "phase-existing", phaseDemolished: "phase-new",
      values: { mark: "RB-RIGHT-A", "struct.section": "W16X26", "struct.separation_group": "A" },
    };
    const rightGroupB: Beam = {
      ...beam("RB-RIGHT-B", at(20, 0), at(20, 10), ROOF), phaseCreated: "phase-new",
      values: { mark: "RB-RIGHT-B", "struct.section": "W16X26", "struct.separation_group": "B" },
    };
    const offDeckGroupC: Beam = {
      ...beam("RB-OFF-C", at(60, 40), at(60, 50), ROOF), phaseCreated: "phase-existing",
      values: { mark: "RB-OFF-C", "struct.section": "W16X26", "struct.separation_group": "C" },
    };
    const groupedReplDeckPath = solve(modelOf(permLeftCarrier, rightGroupA, rightGroupB, offDeckGroupC, permRoofDeck, rtuFixtures["type-rtu"]!, slabRtu));
    const leftRes = byId(groupedReplDeckPath.beams, "RB-LEFT-PERM");
    expect(to(leftRes.startReaction.live, "lbf") + to(leftRes.endReaction.live, "lbf")).toBeCloseTo(2000, 4);
    expect(to(leftRes.startReaction.equipment, "lbf") + to(leftRes.endReaction.equipment, "lbf")).toBeCloseTo(1500, 4);

    // 13) Permanent lower plate 10 mm below girder blocked in phase-new by a new foreign-group filler plate does not leak phase-new post reactions.
    const lowStudWest = makeStud("S-W-LOW", west).map((el) => el.kind === "column" ? { ...el, height: 12 * FT - 10 - plateH } : el);
    const permanentLowerPlate: Beam = {
      ...plateOld, id: id("PL-LOW-PERM"), phaseDemolished: undefined,
      values: { mark: "PL-LOW-PERM", "material.id": "wood" },
      placement: { ...plateBase.placement, startOffsetMm: 12 * FT - 10, endOffsetMm: 12 * FT - 10 },
    };
    const newGapFillerB: Beam = {
      ...plateNew, id: id("PL-FILL-B"), depthMm: 10,
      values: { mark: "PL-FILL-B", "material.id": "wood", "struct.separation_group": "B" },
      placement: { ...plateBase.placement, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT },
    };
    const gapFilledPath = solve(modelOf(...lowStudWest, permanentLowerPlate, newGapFillerB, ...eastColAndPad, groupAGirder, groupAPost));
    expectLoads(byId(gapFilledPath.footings, "F-S-W-LOW").load, 825);
    expect(gapFilledPath.problems).toContainEqual(expect.stringContaining("carries load from another phase or separation group that does not transfer"));

    // 14) Sloped mitre seat where only the overhanging x > L portion is within vertical seat tolerance is classified as overhanging (never clamped).
    const slopedHalfOverhang = modelOf(slopedMitreBeam, post("P-SLOPE-HALF", { x: 9184, y: -180 }, 9624 - 12 * FT, "W8X10"));
    const slopedHalfPath = solve(slopedHalfOverhang);
    expect(byId(slopedHalfPath.columns, "P-SLOPE-HALF").bearsOn).toBeNull();
    expect(slopedHalfPath.problems).toContainEqual(expect.stringContaining("P-SLOPE-HALF bears on B-SLOPE-MITRE beyond its supported centreline span"));
    expect(runPackLint(slopedHalfOverhang, SET).filter((f) => f.rule === COLUMN_ON_BEAM_RULE_ID)[0]?.message).toContain("beyond its centreline span");

    // 15) Non-overlapping 76 mm thick plate 6.55 mm clear of a 38 × 184 mm stud neither transfers across open air nor blocks direct bearing.
    const narrowLongStud: BimElement[] = [
      {
        ...base("S-38X184"), kind: "column", position: west, height: 12 * FT - 20, material: "timber",
        size: { x: 38, y: 184 }, phaseCreated: "phase-existing",
        values: { mark: "S-38X184", "material.id": "wood" },
        placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
      },
      {
        ...base("F-S-38X184"), kind: "component", category: "footing", typeName: "Pad", classId: "struct.footing_pad",
        position: west, phaseCreated: "phase-existing",
        placement: { kind: "point", levelId: GROUND, position: west, offsetMm: 0, rotationDeg: 0 },
        size: at(1.5, 1.5), rotationDeg: 0, values: { mark: "F-S-38X184" },
      },
    ];
    const clearThickPlate = (group?: string, studShort = false): ModelState => {
      const studEls = narrowLongStud.map((el) => el.kind === "column" && studShort ? { ...el, height: 12 * FT - 76 } : el);
      const pl: Beam = {
        ...base("PL-CLEAR-70"), kind: "beam", start: { x: 70, y: -2 * FT }, end: { x: 70, y: 2 * FT },
        sectionName: "", widthMm: 88.9, depthMm: studShort ? 76 : 20, phaseCreated: "phase-existing",
        values: { mark: "PL-CLEAR-70", "material.id": "wood", ...(group ? { "struct.separation_group": group } : {}) },
        placement: { kind: "line", levelId: GROUND, start: { x: 70, y: -2 * FT }, end: { x: 70, y: 2 * FT }, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center", vertical: "top" },
      };
      return modelOf(...studEls, pl, ...eastColAndPad, groupAGirder, groupAPost);
    };
    const clearShortRes = solve(clearThickPlate(undefined, true));
    expect(byId(clearShortRes.beams, "TG-PL").startSupport).toBeNull();
    expectLoads(byId(clearShortRes.footings, "F-S-38X184").load, 0);
    const clearForeignRes = solve(clearThickPlate("B", false));
    expect(byId(clearForeignRes.beams, "TG-PL").startSupport).toEqual({ kind: "column", id: "S-38X184" });
    expectLoads(byId(clearForeignRes.footings, "F-S-38X184").load, 825 + 220);

    // 16) Multi-creation-phase models without demolitions also require `organization` on partial reads.
    const multiCreatedModel = modelOf(
      { ...beam("RB-P1", at(0, 0), at(0, 10), ROOF), phaseCreated: "phase-new" },
      { ...beam("RB-P2", at(20, 0), at(20, 10), ROOF), phaseCreated: "phase-later" },
    );
    const loadPathRead = STRUCTURAL_READS.find((r) => r.id === "struct.load_path")!;
    expect(loadPathRead.run(multiCreatedModel, {}, { holdsAll: (k) => k !== "organization" })).toMatchObject({
      refused: expect.stringContaining('"organization"'),
    });

    // 17) Ungrouped deck + slab-hosted equipment with simultaneous carriers in distinct separation groups withholds ambiguous doubling.
    const simGroupACarrier: Beam = {
      ...beam("RB-SIM-A", at(0, 0), at(0, 10), ROOF), phaseCreated: "phase-existing",
      values: { mark: "RB-SIM-A", "struct.section": "W16X26", "struct.separation_group": "A" },
    };
    const simGroupBCarrier: Beam = {
      ...beam("RB-SIM-B", at(20, 0), at(20, 10), ROOF), phaseCreated: "phase-existing",
      values: { mark: "RB-SIM-B", "struct.section": "W16X26", "struct.separation_group": "B" },
    };
    const simMultiGroupDeckPath = solve(modelOf(simGroupACarrier, simGroupBCarrier, permRoofDeck, rtuFixtures["type-rtu"]!, slabRtu));
    expect(simMultiGroupDeckPath.beams.map((b) => b.id)).toEqual([]);
    for (const bid of ["RB-SIM-A", "RB-SIM-B"]) {
      expect(simMultiGroupDeckPath.problems).toContainEqual(expect.stringContaining(`${bid}'s tributary load on D-PERM changes across phases or separation groups`));
      expect(simMultiGroupDeckPath.problems).toContainEqual(expect.stringContaining(`${bid}'s share of RTU-1 on D-PERM changes across phases or separation groups`));
    }

    // 18) Parallel beam lying over a full-length top plate keeps intermediate landings local to each queried beam end.
    const parallelTopPlate: Beam = {
      ...base("PL-PAR"), kind: "beam", start: west, end: east, sectionName: "", widthMm: 140, depthMm: plateH,
      values: { mark: "PL-PAR", "material.id": "wood" },
      placement: { kind: "line", levelId: GROUND, start: west, end: east, startOffsetMm: 12 * FT, endOffsetMm: 12 * FT, lateral: "center", vertical: "top" },
    };
    const parallelBeamOnPlate = solve(modelOf(
      ...makeStud("S-PAR-W", west), ...makeStud("S-PAR-E", east),
      parallelTopPlate, girderOnPlates, newPostOnGirder,
    ));
    expect(byId(parallelBeamOnPlate.beams, "TG-PL").startSupport).toEqual({ kind: "column", id: "S-PAR-W" });
    expect(byId(parallelBeamOnPlate.beams, "TG-PL").endSupport).toEqual({ kind: "column", id: "S-PAR-E" });
    expectLoads(byId(parallelBeamOnPlate.footings, "F-S-PAR-W").load, 825 + 220);
    expectLoads(byId(parallelBeamOnPlate.footings, "F-S-PAR-E").load, 825 + 110);

    // 19) Demolished old plate never vetoes direct bearing onto a newly built column that never coexisted with the old plate.
    const newCol20Below = makeStud("S-NEW-20", west).map((el) => ({
      ...el,
      phaseCreated: "phase-new",
      ...(el.kind === "column" ? { height: 12 * FT - 20 } : {}),
    }));
    const demoPlate20: Beam = {
      ...plateOld, id: id("PL-DEMO-20"), depthMm: 20,
      values: { mark: "PL-DEMO-20", "material.id": "wood", "struct.separation_group": "B" },
    };
    const demoPlateNewColPath = solve(modelOf(...newCol20Below, demoPlate20, ...eastColAndPad, girderOnPlates, newPostOnGirder));
    expect(byId(demoPlateNewColPath.beams, "TG-PL").startSupport).toEqual({ kind: "column", id: "S-NEW-20" });
    expectLoads(byId(demoPlateNewColPath.footings, "F-S-NEW-20").load, 825 + 220);
  });
});
