// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One roof's drains against the roof. Worked by hand: a 40 × 30 ft roof is 1,200 sq ft. At 3 in/h that is
 * 1,200 × 3 / 96.23 = 37.41 gpm.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, OPENING_SILL_KEY, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { reviewRoofDrainage, ROOF_DRAINAGE_TEMPLATE, roofDrainageSpec, type PipeSystemSizing, type RoofDrainageReview } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const IN = 25.4;
const RD = "builtin:plumbing-roof-drain@1";
const ORD = "builtin:plumbing-overflow-roof-drain@1";
/** The roof's underside is 10 ft up and it is 200 mm thick. */
const TOP = 10 * FT + 200;
const p = (x: number, y: number) => ({ x: x * FT, y: y * FT });

class Roof {
  head: ModelState = { modelId: "roof-drainage", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  ok(command: Command): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command }, () => "2026-12-27T00:00:00.000Z", []));
    if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
    this.head = d.model;
    return this;
  }
  drain(id: string, typeId: string, x: number, y: number, sqft: number | null, up = 0): this {
    const partType = this.head.elements[typeId] ? undefined : builtinPartType(typeId)?.definition;
    return this.ok({ type: "place_part", partId: id, typeId, ...(partType ? { partType } : {}), levelId: "L1", position: p(x, y), offsetMm: TOP + up, mark: id, values: sqft === null ? {} : { roof_area_sqft: sqft } } as Command);
  }
  /** Straight down from the drain to its own open end. */
  pipe(id: string, x: number, y: number, system: string): this {
    return this.ok({ type: "route_run", idPrefix: `${id}-p`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 4 * IN, material: "pvc" }, elevationMm: 6 * FT, system: { id: system, kind: "storm", name: system }, from: { kind: "part", partId: id, connectorId: "out" }, points: [{ ...p(x, y), elevationMm: 6 * FT }, { ...p(x, y), elevationMm: 1 * FT }] } as Command);
  }
  rain(system: string, inPerHr = 3): this {
    return this.ok({ type: "set_system_design", systemId: system, design: { pipe: { rainfallInPerHr: inPerHr } } } as Command);
  }
}

/** `values` can fall the roof. */
function roof(values: Record<string, unknown> = {}, holes?: { x: number; y: number }[][]): Roof {
  return new Roof()
    .ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command)
    .ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline: [p(0, 0), p(40, 0), p(40, 30), p(0, 30)], ...(holes ? { holes } : {}) }, size: { thicknessMm: 200 }, values: { "architecture.base_offset_mm": 10 * FT, ...values } } as Command);
}
/** A good roof: one drain, its overflow beside it, each on its own system. */
const good = () => roof().drain("RD-1", RD, 20, 15, 1200).drain("ORD-1", ORD, 23, 15, 1200).pipe("RD-1", 20, 15, "storm").pipe("ORD-1", 23, 15, "overflow").rain("storm").rain("overflow");

function review(r: Roof, more: Record<string, unknown> = {}): RoofDrainageReview {
  const out = reviewRoofDrainage(r.head, { roof: "roof", ...more });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const found = (r: Roof, more?: Record<string, unknown>) => review(r, more).problems.map((x) => x.problem);
const sqft = (m: { kind: string; value: number } | null) => (m ? measureIn(m as never, "ft2") : null);

describe("plumbing.review_roof_drainage", () => {
  it("adds up a roof whose drains match it", () => {
    const out = review(good());
    expect(out.problems).toEqual([]);
    expect(sqft(out.area)).toBeCloseTo(1200, 3);
    expect(sqft(out.primaryArea)).toBeCloseTo(1200, 3);
    expect(sqft(out.overflowArea)).toBeCloseTo(1200, 3);
    expect(out.drains.map((d) => [d.mark, d.role, d.systemId])).toEqual([["ORD-1", "overflow", "overflow"], ["RD-1", "primary", "storm"]]);
    expect(out.drains[1]?.flow).toEqual(measure("flow_liquid", 37.41, "gpm"));
    // The library's 2 in. dam, on a flat roof.
    expect(measureIn(out.overflows[0]!.standsAtDrain!, "in")).toBeCloseTo(2, 2);
    expect(out.notChecked.join(" ")).toMatch(/Drain capacity.*Scupper capacity.*structure/);
  });

  it("finds too little and too much area, past one percent", () => {
    const with_ = (n: number) => found(roof().drain("RD-1", RD, 20, 15, n).drain("ORD-1", ORD, 23, 15, 1200).pipe("RD-1", 20, 15, "a").pipe("ORD-1", 23, 15, "b"), { rainfallInPerHr: 3 });
    expect(with_(1189)).toEqual([]);
    expect(with_(1187)).toEqual(["area_short"]);
    expect(with_(1211)).toEqual([]);
    expect(with_(1213)).toEqual(["area_over"]);
    // The library's starting figure for a drain, never changed.
    const said = review(roof().drain("RD-1", RD, 20, 15, 2500)).problems.find((x) => x.problem === "area_over");
    expect(said?.message).toMatch(/2500 sq ft, 1300 sq ft more than the 1200 sq ft/);
  });

  it("counts rain on a skylight unless told not to, and adds what the caller adds", () => {
    const r = roof({}, [[p(5, 5), p(15, 5), p(15, 15), p(5, 15)]]);
    expect(sqft(review(r).area)).toBeCloseTo(1200, 3);
    expect(sqft(review(r).openingArea)).toBeCloseTo(100, 3);
    expect(sqft(review(r, { excludeOpenings: true }).area)).toBeCloseTo(1100, 3);
    expect(sqft(review(r, { addedArea: measure("area", 200, "ft2") }).area)).toBeCloseTo(1400, 3);
  });

  it("finds an overflow drain on the primary's system", () => {
    const joined = roof().drain("RD-1", RD, 20, 15, 1200).drain("ORD-1", ORD, 23, 15, 1200).pipe("RD-1", 20, 15, "storm").pipe("ORD-1", 23, 15, "storm").rain("storm");
    const said = review(joined).problems;
    expect(said.map((x) => x.problem)).toEqual(["shared_system"]);
    expect([...said[0]!.elementIds].sort()).toEqual(["ORD-1", "RD-1"]);
  });

  it("finds a missing overflow, or takes the scupper it is given", () => {
    const r = roof().drain("RD-1", RD, 20, 15, 1200).pipe("RD-1", 20, 15, "storm").rain("storm")
      .ok({ type: "create_element", elementId: "parapet", kind: "wall", levelId: "L1", placement: { kind: "line", start: p(0, 30), end: p(40, 30) }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command);
    const scupper = (id: string, sillMm: number) => r.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "opening", hostId: "parapet", s: id === "ok" ? 3000 : 6000, side: 1, size: { widthMm: 300, heightMm: 100 }, mark: id, values: { [OPENING_SILL_KEY]: sillMm } } as Command);
    expect(found(r)).toEqual(["no_overflow"]);
    scupper("ok", TOP + 75);
    scupper("low", TOP - 40);
    const out = review(r, { scuppers: ["ok"] });
    expect(out.problems).toEqual([]);
    expect(measureIn(out.overflows[0]!.standsAtDrain!, "mm")).toBeCloseTo(75, 6);
    expect(found(r, { scuppers: ["ok", "low"] })).toEqual(["overflow_too_low"]);
    expect(reviewRoofDrainage(r.head, { roof: "roof", scuppers: ["parapet"] })).toEqual({ refused: expect.stringMatching(/not an opening in a wall/) });
  });

  it("does not substitute the roof surface for an offset inlet or dam", () => {
    for (const [rd, ord] of [[100, 0], [0, 100]] as const) {
      const r = roof().drain("RD", RD, 20, 15, 1200, rd).drain("ORD", ORD, 23, 15, 1200, ord);
      const out = review(r);
      expect(out.overflows[0]?.standsAtDrain).toBeNull();
      expect(out.problems).toContainEqual(expect.objectContaining({ problem: "inlet_unknown", elementIds: [rd ? "RD" : "ORD"] }));
      if (ord) expect(out.overflows[0]?.deepest).toBeNull();
    }
  });

  it("does not credit an opening on a remote wall as an overflow path", () => {
    const r = roof().drain("RD", RD, 20, 15, 1200)
      .ok({ type: "create_element", elementId: "remote", kind: "wall", levelId: "L1", placement: { kind: "line", start: p(0, 130), end: p(40, 130) }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command)
      .ok({ type: "create_hosted", elementId: "away", kind: "opening", openingType: "opening", hostId: "remote", s: 3000, side: 1, size: { widthMm: 300, heightMm: 100 }, values: { [OPENING_SILL_KEY]: TOP + 75 } } as Command);
    const spec = { scuppers: ["away"] };
    expect(review(r, spec).overflows).toEqual([]);
    expect(found(r, spec)).toEqual(expect.arrayContaining(["not_on_roof", "no_overflow"]));
    r.drain("ORD", ORD, 23, 15, 400);
    expect(found(r, spec)).toContain("overflow_area_short");
  });

  it("checks the actual opening across a wall perpendicular to the roof edge", () => {
    const at = (insideMm: number, sill = TOP + 75) => roof().drain("RD", RD, 20, 15, 1200).pipe("RD", 20, 15, "storm").rain("storm")
      .ok({ type: "create_element", elementId: "cross", kind: "wall", levelId: "L1", placement: { kind: "line", start: p(20, 25), end: p(20, 35) }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command)
      .ok({ type: "create_hosted", elementId: "cut", kind: "opening", openingType: "opening", hostId: "cross", s: 5 * FT - insideMm, side: 1, size: { widthMm: 100, heightMm: 100 }, values: { [OPENING_SILL_KEY]: sill } } as Command);
    const options = { scuppers: ["cut"] };
    // The 100 mm cut ends 30 mm inside the roof even though its centre is within half the wall thickness.
    const missed = at(80);
    expect(review(missed, options)).toMatchObject({ overflows: [], problems: [
      { problem: "not_on_roof", elementIds: ["cut", "cross"] }, { problem: "no_overflow" },
    ] });
    missed.drain("ORD", ORD, 23, 15, 600).pipe("ORD", 23, 15, "overflow").rain("overflow");
    expect(found(missed, options)).toEqual(["not_on_roof", "overflow_area_short"]);
    expect(found(at(0), options)).toEqual([]);
    expect(found(at(0, TOP + 650), options)).toEqual(["not_on_roof", "no_overflow"]);
  });

  it("accepts a flush wall face only where the opening meets the roof", () => {
    const at = (gapMm: number, stationMm: number) => {
      const y = 30 * FT + 100 + gapMm;
      return roof().drain("RD", RD, 20, 15, 1200).pipe("RD", 20, 15, "storm").rain("storm")
        .ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y }, end: { x: 60 * FT, y } }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command)
        .ok({ type: "create_hosted", elementId: "hole", kind: "opening", openingType: "opening", hostId: "wall", s: stationMm, side: 1, size: { widthMm: 300, heightMm: 100 }, values: { [OPENING_SILL_KEY]: TOP + 75 } } as Command);
    };
    const options = { scuppers: ["hole"] };
    expect(found(at(0, 3000), options)).toEqual([]);
    expect(found(at(0, 50 * FT), options)).toEqual(["not_on_roof", "no_overflow"]);
    expect(found(at(1, 3000), options)).toEqual(["not_on_roof", "no_overflow"]);
  });

  it("finds a drain above the low point of a falling roof", () => {
    // Rises 1/4 in a foot to the north: 15 ft up the slope is 3.75 in.
    const falling = { "architecture.roof_form": "shed", "architecture.slope_rise": 0.25 / 12, "architecture.slope_direction_deg": 90 };
    const at = (y: number) => roof(falling).drain("RD-1", RD, 20, y, 1200, y * 0.25 * IN);
    const high = review(at(15));
    expect(measureIn(high.drains[0]!.aboveLowPoint!, "in")).toBeCloseTo(3.75, 2);
    expect(high.problems.map((x) => x.problem)).toContain("above_low_point");
    expect(found(at(1))).not.toContain("above_low_point");
    // An overflow 1 ft up beside a drain 15 ft up runs first: 2 in. dam and 1/4 in. of fall over the eave, 1 1/2 in. below the drain.
    const early = review(at(15).drain("ORD-1", ORD, 23, 1, 1200, 0.25 * IN));
    expect(early.problems.map((x) => x.problem)).toContain("overflow_too_low");
    expect(measureIn(early.overflows[0]!.standsAtDrain!, "in")).toBeCloseTo(-1.5, 2);
    expect(measureIn(early.overflows[0]!.deepest!, "in")).toBeCloseTo(2.25, 2);
  });

  it("says what isn't entered, piped or on this roof", () => {
    const r = roof().drain("RD-1", RD, 20, 15, null).drain("RD-2", RD, 60, 15, 1200).drain("RD-3", RD, 10, 10, 1200, -5 * FT);
    expect(found(r)).toEqual(["area_missing", "no_overflow", "not_piped", "no_rainfall"]);
    expect(review(r, { drains: ["RD-1", "RD-2"] }).problems[0]).toMatchObject({ problem: "not_on_roof", elementIds: ["RD-2"] });
    expect(found(roof())).toEqual(["no_drain", "no_overflow"]);
  });

  it("refuses what it can't read", () => {
    const { head } = good();
    const refused = (input: unknown, holds = true) => (reviewRoofDrainage(head, input, { holdsAll: () => holds }) as { refused: string }).refused;
    expect(refused({ roof: "RD-1" })).toMatch(/not a roof/);
    expect(refused({ roof: "roof", rainfallInPerHr: 0 })).toMatch(/positive number/);
    expect(refused({ roof: "roof", rain: 3 })).toMatch(/Name the roof/);
    expect(refused({ roof: "roof", drains: ["roof"] })).toMatch(/not a roof drain/);
    expect(refused({ roof: "roof" }, false)).toMatch(/reads\.kinds/);
  });
});

describe("the roof drainage block", () => {
  const spec = (r: Roof, options: Record<string, unknown> = {}) => roofDrainageSpec(r.head, { subjectId: asElementId("roof"), options });
  it("prints the drains, the overflow and nothing to sort out", () => {
    const s = spec(good());
    if ("refused" in s) throw new Error(s.refused);
    expect(s.sections?.map((x) => x.title)).toEqual(["Drains", "Overflow: depth of water when it starts to run"]);
    expect(s.sections?.[0]?.rows[1]).toEqual(["RD-1", "Primary", "1200 sq ft", "37.4 gpm", "storm", expect.any(String)]);
    expect(s.reads).toEqual(expect.arrayContaining(["roof", "RD-1", "ORD-1", "storm", RD, "RD-1-p-s1"]));
  });
  it("identifies the missing input in the flow column", () => {
    const noArea = spec(roof().drain("RD-1", RD, 20, 15, null), { rainfallInPerHr: 3 });
    const noRain = spec(roof().drain("RD-1", RD, 20, 15, 1200));
    if ("refused" in noArea) throw new Error(noArea.refused);
    if ("refused" in noRain) throw new Error(noRain.refused);
    expect(noArea.sections?.[0]?.rows[0]?.[3]).toBe("no area");
    expect(noRain.sections?.[0]?.rows[0]?.[3]).toBe("no rainfall");
  });
  it("watches missing named drains without adding unlisted drains to the block", () => {
    const r = roof().drain("RD-1", RD, 20, 15, 600);
    const watches = ROOF_DRAINAGE_TEMPLATE.additionalReads?.(r.head, { subjectId: asElementId("roof"), options: { drains: "RD-1, RD-2" } });
    r.drain("RD-2", RD, 22, 15, 600).drain("RD-3", RD, 24, 15, 600);
    expect(watches?.(r.head.elements["RD-2"]!)).toBe(true);
    expect(watches?.(r.head.elements["RD-3"]!)).toBe(false);
  });
  it("refuses in words", () => {
    expect(spec(good(), { rain: 3 })).toEqual({ refused: expect.stringMatching(/rain is not an option/) });
    expect(spec(good(), { scuppers: 3 })).toEqual({ refused: expect.stringMatching(/ids with commas/) });
    expect(spec(good(), { addedSqFt: "3" })).toEqual({ refused: expect.stringMatching(/must be a number/) });
    expect(roofDrainageSpec(good().head, {} as never)).toEqual({ refused: expect.stringMatching(/on a roof/) });
  });
});

describe("storm sizing", () => {
  const size = (r: Roof) => {
    const out = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: "storm" }, model: r.head, state: "VA" });
    if (!out.ok) throw new Error(out.reason);
    return out.run.detail as PipeSystemSizing;
  };
  it("asks a roof drain for its roof area, not for fixture units", () => {
    const said = size(roof().drain("RD-1", RD, 20, 15, null).pipe("RD-1", 20, 15, "storm").rain("storm")).findings.map((f) => f.message);
    expect(said).toEqual([expect.stringMatching(/RD-1 has no roof area/)]);
  });
  it("asks nothing of a drain that has one", () => {
    const s = size(good());
    expect(s.totalLoad).toBe(1200);
    expect(s.findings.filter((f) => f.code === "walk")).toEqual([]);
  });
});
