/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Automatic precast ledge bearing (double tees on inverted-tee / L-beam ledges)
 * and eccentric column-face bearing (spandrels hung on column faces) in the
 * Structural gravity load path (#1214).
 */
import { asElementId as id, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel/types";
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { beamEndColumn, precastSectionById, structuralLoadPath } from "../src";
import { beamEndColumnFit, beamEndSupports } from "../src/load-path";

const FT = 304.8;
const IN = 25.4;
const SET = PackSet.create(installedFirstPartyPacks());
const inPack = <T>(fn: () => T): T => withPackSet(SET, fn);
const at = (xFt: number, yFt: number): Vec2 => ({ x: xFt * FT, y: yFt * FT });
const base = { version: 1, authoredRev: {} } as const;

const BAY = 36;
const SPAN = 62;
const DECK_FT = 12;

function sectionSize(sec: string): { readonly widthMm: number; readonly depthMm: number } {
  const row = precastSectionById(sec);
  if (!row) throw new Error(`Missing precast section ${sec}`);
  return { widthMm: to(row.width, "mm"), depthMm: to(row.depth, "mm") };
}

function makeColumn(
  key: string,
  pos: Vec2,
  section: string,
  opts: { readonly topOffsetMm?: number; readonly baseOffsetMm?: number; readonly rotationDeg?: number; readonly values?: Readonly<Record<string, unknown>> } = {},
): BimElement {
  const s = sectionSize(section);
  return {
    ...base,
    id: id(key),
    kind: "column",
    material: "concrete",
    classId: "struct.column_precast",
    position: pos,
    size: { x: s.widthMm, y: s.depthMm },
    values: { "struct.section": section, "material.id": "struct.precast_concrete", mark: key, ...(opts.values ?? {}) },
    placement: {
      kind: "point",
      levelId: id("L1"),
      position: pos,
      offsetMm: opts.baseOffsetMm ?? 0,
      rotationDeg: opts.rotationDeg ?? 0,
      topLevelId: id("L2"),
      ...(opts.topOffsetMm !== undefined ? { topOffsetMm: opts.topOffsetMm } : {}),
    },
  };
}

function makeFooting(key: string, pos: Vec2): BimElement {
  return {
    ...base,
    id: id(key),
    kind: "component",
    category: "footing",
    typeName: "Pad 8 ft",
    classId: "struct.footing_pad",
    position: pos,
    size: { x: 8 * FT, y: 8 * FT },
    rotationDeg: 0,
    values: { mark: key },
    placement: { kind: "point", levelId: id("L1"), position: pos, offsetMm: 0, rotationDeg: 0 },
  };
}

function makeBeam(
  key: string,
  section: string,
  start: Vec2,
  end: Vec2,
  opts: { readonly startOffsetMm?: number; readonly endOffsetMm?: number; readonly values?: Readonly<Record<string, unknown>> } = {},
): BimElement {
  const s = sectionSize(section);
  return {
    ...base,
    id: id(key),
    kind: "beam",
    classId: "struct.beam_precast",
    sectionName: section,
    start,
    end,
    widthMm: s.widthMm,
    depthMm: s.depthMm,
    values: { "struct.section": section, "material.id": "struct.precast_concrete", mark: key, ...(opts.values ?? {}) },
    placement: {
      kind: "line",
      levelId: id("L2"),
      start,
      end,
      startOffsetMm: opts.startOffsetMm ?? 0,
      endOffsetMm: opts.endOffsetMm ?? 0,
      lateral: "center",
      vertical: "top",
    },
  };
}

function modelOf(elements: readonly BimElement[]): ModelState {
  const levels: BimElement[] = [
    { ...base, id: id("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    { ...base, id: id("L2"), kind: "level", name: "Level 2", elevationMm: DECK_FT * FT },
  ];
  return {
    modelId: "ledge-and-column-face",
    revision: asRevision(1),
    elements: Object.fromEntries([...levels, ...elements].map((el) => [el.id, el])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

/**
 * Full precast parking bay matching Showcase S-501:
 * - Four PC24X24 columns on 8 ft pad footings, rising to L2.
 * - L42/24 exterior ledger beam (west-to-east, ledge on +y/north side) and IT42/24 interior girder.
 * - Three 12DT30 double tees spanning 60 ft between the 24 in. webs on the 6 x 12 in. ledges.
 * - Two SP72/8 spandrels hung eccentrically on the outer faces of C1/C3 and C2/C4 (+42 in. top).
 */
function precastParkingBay(): ModelState {
  const elements: BimElement[] = [];
  for (const [x, y, c] of [[0, 0, "C1"], [BAY, 0, "C2"], [0, SPAN, "C3"], [BAY, SPAN, "C4"]] as const) {
    elements.push(makeFooting(`F${c.slice(1)}`, at(x, y)), makeColumn(c, at(x, y), "PC24X24"));
  }
  elements.push(
    makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
    makeBeam("IT-1", "IT42/24", at(0, SPAN), at(BAY, SPAN)),
    makeBeam("DT-1", "12DT30", at(6, 1), at(6, SPAN - 1)),
    makeBeam("DT-2", "12DT30", at(18, 1), at(18, SPAN - 1)),
    makeBeam("DT-3", "12DT30", at(30, 1), at(30, SPAN - 1)),
    makeBeam("SP-1", "SP72/8", at(-16 / 12, 0), at(-16 / 12, SPAN), { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
    makeBeam("SP-2", "SP72/8", at(BAY + 16 / 12, 0), at(BAY + 16 / 12, SPAN), { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
  );
  return modelOf(elements);
}

const byId = <T extends { readonly id: string }>(rows: readonly T[], key: string): T => {
  const hit = rows.find((r) => r.id === key);
  if (!hit) throw new Error(`Missing ${key}`);
  return hit;
};

describe("automatic beam-on-ledge bearing (double tees on IT/L girders)", () => {
  it("transfers double-tee reactions onto L-beam and IT-beam ledges, solves girders after tees, and conserves total weight at footings", () => {
    const m = precastParkingBay();
    const lp = inPack(() => structuralLoadPath(m));

    expect(lp.unsupportedBeamEnds).toEqual([]);
    expect(lp.problems).toEqual([]);

    // Every tee bears on LB-1 at start (6, 18, 30 ft) and IT-1 at end (6, 18, 30 ft).
    for (const [dtId, xFt] of [["DT-1", 6], ["DT-2", 18], ["DT-3", 30]] as const) {
      const dt = byId(lp.beams, dtId);
      expect(dt.startSupport).toMatchObject({ kind: "girder", id: "LB-1", station: expect.closeTo((xFt * FT) / 1000, 6) });
      expect(dt.endSupport).toMatchObject({ kind: "girder", id: "IT-1", station: expect.closeTo((xFt * FT) / 1000, 6) });
      expect(inPack(() => beamEndSupports(m, dtId, "start"))).toEqual(["LB-1"]);
      expect(inPack(() => beamEndSupports(m, dtId, "end"))).toEqual(["IT-1"]);
    }

    // Topological order: all three tees appear before both girders.
    const indexOf = (key: string) => lp.beams.findIndex((b) => b.id === key);
    for (const dtId of ["DT-1", "DT-2", "DT-3"]) {
      expect(indexOf(dtId)).toBeLessThan(indexOf("LB-1"));
      expect(indexOf(dtId)).toBeLessThan(indexOf("IT-1"));
    }

    // Hand-checked equilibrium for 12DT30 self-weight (60 ft span).
    const dtWeight = precastSectionById("12DT30")!.weight; // N/m
    const dtEndReactionN = (dtWeight * (60 * FT / 1000)) / 2; // ~127.7 kN
    expect(dtEndReactionN / 1000).toBeGreaterThan(120);
    for (const girderId of ["LB-1", "IT-1"]) {
      const g = byId(lp.beams, girderId);
      expect(g.pointLoads).toHaveLength(3);
      for (const p of g.pointLoads) {
        expect(p.loadCase).toBe("dead");
        expect(p.load).toBeCloseTo(dtEndReactionN, 4);
      }
      const girderOwnN = precastSectionById(girderId === "LB-1" ? "L42/24" : "IT42/24")!.weight * (BAY * FT / 1000);
      expect(g.startReaction.dead).toBeCloseTo((girderOwnN + 3 * dtEndReactionN) / 2, 4);
      expect(g.endReaction.dead).toBeCloseTo((girderOwnN + 3 * dtEndReactionN) / 2, 4);
    }

    // Spandrels bear eccentrically on the four column faces.
    expect(byId(lp.beams, "SP-1")).toMatchObject({
      startSupport: { kind: "column", id: "C1" },
      endSupport: { kind: "column", id: "C3" },
    });
    expect(byId(lp.beams, "SP-2")).toMatchObject({
      startSupport: { kind: "column", id: "C2" },
      endSupport: { kind: "column", id: "C4" },
    });

    // Exact global equilibrium: sum of footing dead loads equals sum of every beam and column weight, zero double counting.
    const w = (sec: string, lenFt: number) => precastSectionById(sec)!.weight * (lenFt * FT / 1000);
    const expectedTotalN =
      3 * w("12DT30", 60) +
      w("L42/24", BAY) +
      w("IT42/24", BAY) +
      2 * w("SP72/8", SPAN) +
      4 * w("PC24X24", DECK_FT);
    const footingTotalN = lp.footings.reduce((sum, f) => sum + f.load.dead, 0);
    expect(footingTotalN).toBeCloseTo(expectedTotalN, 3);
  });

  it("supports a partial ledge seat (4 in. on a 6 in. ledge), centerline-to-centerline framing, and a 1 in. bearing pad", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeFooting("F3", at(0, SPAN)), makeColumn("C3", at(0, SPAN), "PC24X24"),
      makeFooting("F4", at(BAY, SPAN)), makeColumn("C4", at(BAY, SPAN), "PC24X24"),
      makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("IT-1", "IT42/24", at(0, SPAN), at(BAY, SPAN)),
      // 4 in. seat on 6 in. ledge (starts at y = 14 in., 2 in. clear of web face) with 1 in. neoprene bearing pad (+1 in. elevation)
      makeBeam("DT-SEAT", "12DT30", { x: 6 * FT, y: 14 * IN }, { x: 6 * FT, y: SPAN * FT - 14 * IN }, { startOffsetMm: 1 * IN, endOffsetMm: 1 * IN }),
      // Centerline-to-centerline framing across the web onto the ledge
      makeBeam("DT-CL", "12DT30", at(24, 0), at(24, SPAN)),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(lp.unsupportedBeamEnds).toEqual([]);
    expect(byId(lp.beams, "DT-SEAT").startSupport).toMatchObject({ kind: "girder", id: "LB-1" });
    expect(byId(lp.beams, "DT-SEAT").endSupport).toMatchObject({ kind: "girder", id: "IT-1" });
    expect(byId(lp.beams, "DT-CL").startSupport).toMatchObject({ kind: "girder", id: "LB-1" });
    expect(byId(lp.beams, "DT-CL").endSupport).toMatchObject({ kind: "girder", id: "IT-1" });
  });

  it("refuses bearing on the non-ledge back face of an L-beam", () => {
    // LB-1 runs west-to-east so its ledge is on +y (north); a tee on the -y (south) side has no ledge.
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeFooting("F3", at(0, -SPAN)), makeColumn("C3", at(0, -SPAN), "PC24X24"),
      makeFooting("F4", at(BAY, -SPAN)), makeColumn("C4", at(BAY, -SPAN), "PC24X24"),
      makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("IT-1", "IT42/24", at(0, -SPAN), at(BAY, -SPAN)),
      makeBeam("DT-BACK", "12DT30", at(18, -1), at(18, -SPAN + 1)),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    const dt = byId(lp.beams, "DT-BACK");
    expect(dt.startSupport).toBeNull();
    // South end sits on IT-1's +y (north) ledge, which DOES exist on an inverted tee.
    expect(dt.endSupport).toMatchObject({ kind: "girder", id: "IT-1" });
    expect(lp.unsupportedBeamEnds.map((u) => [u.beamId, u.end])).toEqual([["DT-BACK", "start"]]);
  });

  it("refuses misaligned elevations (too high or too low) and tees stopping short of the ledge", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeFooting("F3", at(0, SPAN)), makeColumn("C3", at(0, SPAN), "PC24X24"),
      makeFooting("F4", at(BAY, SPAN)), makeColumn("C4", at(BAY, SPAN), "PC24X24"),
      makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("IT-1", "IT42/24", at(0, SPAN), at(BAY, SPAN)),
      // 10DT24 flush at L2: underside is 6 in. (152.4 mm) ABOVE the 30 in. ledge top -> floating.
      makeBeam("DT-HIGH", "10DT24", at(6, 1), at(6, SPAN - 1)),
      // 12DT34 flush at L2: underside is 4 in. (101.6 mm) BELOW the 30 in. ledge top -> misaligned/clashing.
      makeBeam("DT-LOW", "12DT34", at(18, 1), at(18, SPAN - 1)),
      // 12DT30 stopping at outer ledge tip (y = 18 in., 0 overlap) at start and 2 in. past tip (y = SPAN - 20 in.) at end.
      makeBeam("DT-SHORT", "12DT30", { x: 30 * FT, y: 18 * IN }, { x: 30 * FT, y: SPAN * FT - 20 * IN }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    for (const key of ["DT-HIGH", "DT-LOW", "DT-SHORT"]) {
      const b = byId(lp.beams, key);
      expect(b.startSupport).toBeNull();
      expect(b.endSupport).toBeNull();
    }
    expect(byId(lp.beams, "LB-1").pointLoads).toEqual([]);
    expect(byId(lp.beams, "IT-1").pointLoads).toEqual([]);
  });

  it("refuses a beam crossing a ledger beam at midspan rather than ending on its ledge", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeBeam("IT-1", "IT42/24", at(0, 0), at(BAY, 0)),
      // Starts 20 ft south and ends 20 ft north: crosses IT-1 at midspan, neither end sits on IT-1.
      makeBeam("DT-PASS", "12DT30", at(18, -20), at(18, 20)),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    const dt = byId(lp.beams, "DT-PASS");
    expect(dt.startSupport).toBeNull();
    expect(dt.endSupport).toBeNull();
    expect(byId(lp.beams, "IT-1").pointLoads).toEqual([]);
  });

  it("solves multi-tier ledge chains in topological order (tee -> girder -> transfer girder -> columns)", () => {
    // Transfer IT42/24 carries a secondary IT32/20 on its ledge (32 in. deep raised +2 in. so underside = L2 - 30 in.),
    // which in turn carries a 10DT24 (24 in. deep raised +6 in. so underside = L2 - 18 in. = IT32/20 ledge top L2 + 2 - 32 + 12).
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(40, 0)), makeColumn("C2", at(40, 0), "PC24X24"),
      makeFooting("F3", at(20, 30)), makeColumn("C3", at(20, 30), "PC24X24"),
      makeFooting("F4", at(40, 15)), makeColumn("C4", at(40, 15), "PC24X24"),
      makeBeam("T-GIRDER", "IT42/24", at(0, 0), at(40, 0)),
      makeBeam("S-GIRDER", "IT32/20", at(20, 1), at(20, 30), { startOffsetMm: 2 * IN, endOffsetMm: 2 * IN }),
      makeBeam("TEE-1", "10DT24", { x: 20 * FT + 10 * IN, y: 15 * FT }, at(40, 15), { startOffsetMm: 6 * IN, endOffsetMm: 6 * IN }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(lp.unsupportedBeamEnds).toEqual([]);
    expect(lp.problems).toEqual([]);
    expect(byId(lp.beams, "TEE-1").startSupport).toMatchObject({ kind: "girder", id: "S-GIRDER" });
    expect(byId(lp.beams, "S-GIRDER").startSupport).toMatchObject({ kind: "girder", id: "T-GIRDER" });
    const ids = lp.beams.map((b) => b.id);
    expect(ids.indexOf("TEE-1")).toBeLessThan(ids.indexOf("S-GIRDER"));
    expect(ids.indexOf("S-GIRDER")).toBeLessThan(ids.indexOf("T-GIRDER"));
    // Conservation of total mass through both tiers into all four footings.
    const totalExpected =
      precastSectionById("IT42/24")!.weight * (40 * FT / 1000) +
      precastSectionById("IT32/20")!.weight * (29 * FT / 1000) +
      precastSectionById("10DT24")!.weight * ((20 * FT - 10 * IN) / 1000) +
      4 * precastSectionById("PC24X24")!.weight * (DECK_FT * FT / 1000);
    expect(lp.footings.reduce((s, f) => s + f.load.dead, 0)).toBeCloseTo(totalExpected, 3);
  });

  it("detects and blocks circular automatic ledge dependencies with a plain-word problem", () => {
    // Three IT24/20 girders (depth 24 in., ledge 12 in. above bottom) in a closed triangle, each sloping down 12 in.
    // from start to end so every start's underside (-24 in.) meets the preceding girder's end ledge top (-12 - 12 = -24 in.).
    const m = modelOf([
      makeBeam("LOOP-A", "IT24/20", at(0, 0), at(20, 0), { startOffsetMm: 0, endOffsetMm: -12 * IN }),
      makeBeam("LOOP-B", "IT24/20", at(20, 0), at(10, 20), { startOffsetMm: 0, endOffsetMm: -12 * IN }),
      makeBeam("LOOP-C", "IT24/20", at(10, 20), at(0, 0), { startOffsetMm: 0, endOffsetMm: -12 * IN }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(lp.beams.some((b) => ["LOOP-A", "LOOP-B", "LOOP-C"].includes(b.id))).toBe(false);
    expect(lp.problems.filter((p) => p.includes("circular load path"))).toHaveLength(3);
  });

  it("reports ambiguity when two ledger beams overlap at the same bearing end", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeFooting("F3", at(0, SPAN)), makeColumn("C3", at(0, SPAN), "PC24X24"),
      makeFooting("F4", at(BAY, SPAN)), makeColumn("C4", at(BAY, SPAN), "PC24X24"),
      makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("LB-DUP", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("IT-1", "IT42/24", at(0, SPAN), at(BAY, SPAN)),
      makeBeam("DT-1", "12DT30", at(18, 1), at(18, SPAN - 1)),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(byId(lp.beams, "DT-1").startSupport).toBeNull();
    expect(lp.problems.some((p) => p.includes("multiple ledger beams"))).toBe(true);
  });

  it("accepts an explicit struct.start_support naming a ledger beam at its ledge seat", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(BAY, 0)), makeColumn("C2", at(BAY, 0), "PC24X24"),
      makeFooting("F3", at(0, SPAN)), makeColumn("C3", at(0, SPAN), "PC24X24"),
      makeFooting("F4", at(BAY, SPAN)), makeColumn("C4", at(BAY, SPAN), "PC24X24"),
      makeBeam("LB-1", "L42/24", at(0, 0), at(BAY, 0)),
      makeBeam("IT-1", "IT42/24", at(0, SPAN), at(BAY, SPAN)),
      makeBeam("DT-EXP", "12DT30", at(18, 1), at(18, SPAN - 1), { values: { "struct.start_support": "LB-1" } }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(lp.problems).toEqual([]);
    expect(byId(lp.beams, "DT-EXP").startSupport).toMatchObject({ kind: "girder", id: "LB-1" });
  });
});

describe("eccentric column-face bearing (spandrels on column faces)", () => {
  it("supports a spandrel hung flush or within bearing slack on a column face, including rotated rectangular columns", () => {
    // PC24X36 rotated 90° => 36 in. along X (half = 18 in.), 24 in. along Y (half = 12 in.).
    // SP72/8 (width 8 in., half = 4 in.) hung on west face at x = -22 in. (flush) and with 1 in. shim at x = -23 in.
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X36", { rotationDeg: 90 }),
      makeFooting("F2", at(0, SPAN)), makeColumn("C2", at(0, SPAN), "PC24X36", { rotationDeg: 90 }),
      makeBeam("SP-FLUSH", "SP72/8", { x: -22 * IN, y: 0 }, { x: -22 * IN, y: SPAN * FT }, { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
      makeBeam("SP-SHIM", "SP72/8", { x: 23 * IN, y: 0 }, { x: 23 * IN, y: SPAN * FT }, { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(lp.unsupportedBeamEnds).toEqual([]);
    expect(byId(lp.beams, "SP-FLUSH")).toMatchObject({ startSupport: { kind: "column", id: "C1" }, endSupport: { kind: "column", id: "C2" } });
    expect(byId(lp.beams, "SP-SHIM")).toMatchObject({ startSupport: { kind: "column", id: "C1" }, endSupport: { kind: "column", id: "C2" } });
    expect(inPack(() => beamEndColumn(m, "SP-FLUSH", "start"))?.id).toBe("C1");
    expect(inPack(() => beamEndColumnFit(m, "SP-FLUSH", "start"))).toMatchObject({ column: { id: "C1" }, fit: "bears" });
  });

  it("refuses a spandrel floating too far off the column face, stopping short longitudinally, or above a short column", () => {
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F2", at(0, SPAN)), makeColumn("C2", at(0, SPAN), "PC24X24"),
      makeFooting("F3", at(BAY, 0)), makeColumn("C3", at(BAY, 0), "PC24X24", { topOffsetMm: -42 * IN }),
      makeFooting("F4", at(BAY, SPAN)), makeColumn("C4", at(BAY, SPAN), "PC24X24", { topOffsetMm: -42 * IN }),
      // 4 in. air gap off C1/C2 west face (centerline at -20 in. vs -16 in. flush, gap = 101.6 mm > 50 mm).
      makeBeam("SP-FAR", "SP72/8", { x: -20 * IN, y: 0 }, { x: -20 * IN, y: SPAN * FT }, { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
      // Stops 4 in. short of C1/C2 longitudinally (y = +16 in. vs column edge +12 in.).
      makeBeam("SP-SHORT", "SP72/8", { x: 16 * IN, y: 16 * IN }, { x: 16 * IN, y: SPAN * FT - 16 * IN }, { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
      // Flush in plan on C3/C4, but C3/C4 stop at L2 - 42 in. (12 in. below SP72/8 underside at L2 - 30 in.).
      makeBeam("SP-LOW-COL", "SP72/8", { x: BAY * FT + 16 * IN, y: 0 }, { x: BAY * FT + 16 * IN, y: SPAN * FT }, { startOffsetMm: 42 * IN, endOffsetMm: 42 * IN }),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    for (const key of ["SP-FAR", "SP-SHORT", "SP-LOW-COL"]) {
      expect(byId(lp.beams, key).startSupport).toBeNull();
      expect(byId(lp.beams, key).endSupport).toBeNull();
    }
    // beamEndColumnFit still identifies the level-tied short column as too_low for member-checks diagnostics.
    expect(inPack(() => beamEndColumnFit(m, "SP-LOW-COL", "start"))).toMatchObject({ column: { id: "C3" }, fit: "too_low" });
  });

  it("never lets a wide double tee claim eccentric column-face bearing by its thin flange overhang", () => {
    // A 12DT30 at x = 6 ft, y = 1 ft has its flange edge at x = 0 (touching C1's corner),
    // but with no ledger beam underneath it must stay unsupported rather than claiming C1.
    const m = modelOf([
      makeFooting("F1", at(0, 0)), makeColumn("C1", at(0, 0), "PC24X24"),
      makeFooting("F3", at(0, SPAN)), makeColumn("C3", at(0, SPAN), "PC24X24"),
      makeBeam("DT-LONELY", "12DT30", at(6, 1), at(6, SPAN - 1)),
    ]);
    const lp = inPack(() => structuralLoadPath(m));
    expect(byId(lp.beams, "DT-LONELY").startSupport).toBeNull();
    expect(byId(lp.beams, "DT-LONELY").endSupport).toBeNull();
  });
});
