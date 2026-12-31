// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One roof's drains against the roof. Worked by hand: a 40 × 30 ft roof is 1,200 sq ft. At 3 in/h that is
 * 1,200 × 3 / 96.23 = 37.41 gpm.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, OPENING_PAST_TOP_KEY, OPENING_SHAPE_KEY, OPENING_SILL_KEY, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { reviewRoofDrainage, ROOF_DRAINAGE_TEMPLATE, roofDrainageSpec, type PipeSystemSizing, type RoofDrainageReview } from "../src";
import { lowestRimMm, scupperOpening, standingWater } from "../src/drainage/scupper-depth";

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

/**
 * Worked by hand from FM Property Loss Prevention Data Sheet 1-54, Table 2.4.4.1-2 (gpm and inches):
 * 2.9 b H^1.5 while the water is no deeper than the opening, 4.3 b h (H - h/2)^0.5 above that.
 */
describe("water standing at a scupper", () => {
  const RAIN = 120 / 25.4;
  /** 20 × 20 m, so 400 m², under a parapet along its north edge. */
  const flat = (values: Record<string, unknown> = {}) => new Roof()
    .ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command)
    .ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 20000 }, { x: 0, y: 20000 }] }, size: { thicknessMm: 200 }, values: { "architecture.base_offset_mm": 10 * FT, ...values } } as Command)
    .ok({ type: "create_element", elementId: "parapet", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 20000 }, end: { x: 20000, y: 20000 } }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command);
  const cut = (r: Roof, id: string, s: number, widthMm: number, heightMm: number, up = 50) =>
    r.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "opening", hostId: "parapet", s, side: 1, size: { widthMm, heightMm }, mark: id, values: { [OPENING_SILL_KEY]: TOP + up } } as Command);
  const water = (r: Roof, more: Record<string, unknown> = {}) => review(r, { rainfallInPerHr: RAIN, ...more }).standingWater;
  const inches = (m: { kind: string; value: number } | null | undefined) => (m ? measureIn(m as never, "in") : null);

  it("gives the depth and weight behind a 12 × 6 in. scupper that takes 400 m² at 120 mm/h", () => {
    const w = water(cut(flat(), "OS", 5000, 12 * IN, 6 * IN), { scuppers: ["OS"] });
    expect(measureIn(w.flow!, "L/s")).toBeCloseTo(13.33, 1);
    // 211.4 gpm: (211.4 / (2.9 × 12))^(2/3) = 3.33 in., 84.5 mm. The sill is 50 mm up.
    expect(w.scuppers).toEqual([{ id: "OS", sizedBy: "OS", aboveSill: expect.anything(), runs: "weir" }]);
    expect(measureIn(w.scuppers[0]!.aboveSill, "mm")).toBeCloseTo(84.5, 0);
    expect(measureIn(w.depth!, "mm")).toBeCloseTo(134.5, 0);
    // 5.2 psf for each inch.
    expect(measureIn(w.load!, "psf")).toBeCloseTo(5.2 * 134.5 / 25.4, 1);
    expect(w).toMatchObject({ heldBy: "scuppers", unknown: null });
  });

  it("agrees with the published table on both sides of a full opening", () => {
    // [width, height, gpm, water over the sill], in inches. The table rounds its flows, and its 6 in. high closed rows
    // are up to 2% under the equation printed with them, which is under 0.2 in. of water.
    for (const [b, h, gpm, H, runs] of [[12, 6, 36, 1, "weir"], [12, 6, 180, 3, "weir"], [12, 6, 388, 5, "weir"], [24, 6, 776, 5, "weir"], [12, 4, 354, 5, "orifice"], [12, 6, 606, 7, "orifice"], [6, 4, 253, 8, "orifice"]] as const) {
      // The rain on 400 m² that makes this flow.
      const rate = (gpm * 96.23) / (400 / 0.09290304);
      const w = water(cut(flat(), "OS", 5000, b * IN, h * IN), { scuppers: ["OS"], rainfallInPerHr: rate });
      expect(w.scuppers[0]?.runs).toBe(runs);
      expect(Math.abs(inches(w.scuppers[0]?.aboveSill)! - H)).toBeLessThan(runs === "weir" ? 0.06 : 0.2);
    }
  });

  it("is unknown with no overflow and no parapet height, and never a number", () => {
    const r = flat().drain("RD", RD, 20, 20, 4305.6);
    const w = water(r);
    expect(w).toMatchObject({ depth: null, load: null, heldBy: null, scuppers: [], unknown: expect.stringMatching(/no overflow.*parapet/i) });
    // With the parapet's height, water stands to the top of it.
    expect(water(r, { parapetHeight: measure("length", 600, "mm") })).toMatchObject({ depth: measure("length", 600, "mm"), heldBy: "parapet", unknown: null });
  });

  it("is unknown without a rainfall, with only an overflow drain, or with an opening too small for the source", () => {
    const r = cut(flat(), "OS", 5000, 12 * IN, 6 * IN);
    expect(review(r, { scuppers: ["OS"] }).standingWater).toMatchObject({ depth: null, flow: null, unknown: expect.stringMatching(/rainfall/) });
    expect(water(flat().drain("RD", RD, 20, 20, 4305.6).drain("ORD", ORD, 23, 20, 4305.6))).toMatchObject({ depth: null, unknown: expect.stringMatching(/maker/) });
    expect(water(cut(flat(), "slot", 5000, 100, 100), { scuppers: ["slot"] })).toMatchObject({ depth: null, scuppers: [], unknown: expect.stringMatching(/slot/) });
  });

  it("doesn't work out a round hole or a window, and takes a notch through the wall's top as a weir at any depth", () => {
    const only = (type: string, values: Record<string, unknown>, heightMm = 12 * IN) => water(flat()
      .ok({ type: "create_hosted", elementId: "X", kind: "opening", openingType: type, hostId: "parapet", s: 5000, side: 1, size: { widthMm: 12 * IN, heightMm }, mark: "X", values: { [OPENING_SILL_KEY]: TOP + 50, ...values } } as Command), { scuppers: ["X"], rainfallInPerHr: 20 });
    expect(only("opening", { [OPENING_SHAPE_KEY]: "round" })).toMatchObject({ depth: null, unknown: expect.stringMatching(/rectangular/) });
    expect(only("window", {})).toMatchObject({ depth: null, unknown: expect.stringMatching(/rectangular/) });
    expect(only("opening", {}, 6 * IN).scuppers[0]?.runs).toBe("orifice");
    expect(only("opening", {}).scuppers[0]?.runs).toBe("weir");
  });

  it("uses the size of the scupper part that lines the opening, and redraws when one is put in", () => {
    const r = cut(flat(), "OS", 5000, 12 * IN + 6, 6 * IN + 6, 47);
    const watches = ROOF_DRAINAGE_TEMPLATE.additionalReads?.(r.head, { subjectId: asElementId("roof"), options: { scuppers: "OS" } });
    const bare = water(r, { scuppers: ["OS"] });
    expect(bare.scuppers[0]?.sizedBy).toBe("OS");
    const SCUPPER = "builtin:roof-scupper-overflow@1";
    const place = (id: string, stationMm: number) => r.ok({ type: "place_part", partId: id, typeId: SCUPPER, ...(r.head.elements[SCUPPER] ? {} : { partType: builtinPartType(SCUPPER)!.definition }), levelId: "L1", position: { x: stationMm, y: 20100 }, offsetMm: TOP + 50, mark: id, values: {}, host: { kind: "wall_face", elementId: "parapet", stationMm, side: 1 } } as Command);
    // One elsewhere on the wall lines nothing.
    place("away", 12000);
    expect(water(r, { scuppers: ["OS"] }).scuppers[0]?.sizedBy).toBe("OS");
    place("lining", 5000);
    const lined = water(r, { scuppers: ["OS"] });
    expect(lined.scuppers[0]?.sizedBy).toBe("lining");
    // 3 mm of lining under the water and 6 mm less width.
    expect(measureIn(lined.depth!, "mm")).toBeCloseTo(134.5, 0);
    expect(lined.depth!.value).toBeGreaterThan(bare.depth!.value);
    expect(watches?.(r.head.elements["lining"]!)).toBe(true);
    const sheet = roofDrainageSpec(r.head, { subjectId: asElementId("roof"), options: { scuppers: "OS", rainfallInPerHr: RAIN } });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.reads).toEqual(expect.arrayContaining(["OS", "lining", SCUPPER]));
    expect(sheet.sections?.find((x) => /every drain blocked/.test(x.title))?.rows[0]).toEqual(["211.4 gpm", expect.stringMatching(/5/), "27.6 psf", "The scuppers"]);
  });

  it("shares one water level between scuppers at different heights", () => {
    const pair = cut(cut(flat(), "A", 5000, 12 * IN, 6 * IN), "B", 9000, 12 * IN, 6 * IN);
    // Half the flow each: 3.33 / 2^(2/3) = 2.10 in.
    expect(water(pair, { scuppers: ["A", "B"] }).scuppers.map((s) => inches(s.aboveSill)!.toFixed(1))).toEqual(["2.1", "2.1"]);
    const high = cut(cut(flat(), "A", 5000, 12 * IN, 6 * IN), "B", 9000, 12 * IN, 6 * IN, 300);
    const w = water(high, { scuppers: ["A", "B"] });
    expect(inches(w.scuppers[0]?.aboveSill)).toBeCloseTo(3.33, 1);
    // B's sill is above the water, so it takes none.
    expect(w.scuppers[1]).toMatchObject({ id: "B", runs: "dry" });
    expect(w.scuppers[1]?.aboveSill.value).toBe(0);
  });

  it("says when the water would go over the parapet first", () => {
    const r = cut(flat(), "OS", 5000, 12 * IN, 6 * IN).drain("RD", RD, 20, 20, 4305.6).pipe("RD", 20, 20, "storm");
    const spec = { scuppers: ["OS"], rainfallInPerHr: RAIN };
    // Quiet with room to spare.
    expect(found(r, { ...spec, parapetHeight: measure("length", 300, "mm") })).toEqual([]);
    const low = { ...spec, parapetHeight: measure("length", 100, "mm") };
    expect(found(r, low)).toEqual(["over_parapet"]);
    expect(review(r, low).standingWater).toMatchObject({ depth: measure("length", 100, "mm"), heldBy: "parapet" });
    // With no height given, the wall it is cut through still stops at 900 mm: a cloudburst can't stand deeper.
    const burst = { scuppers: ["OS"], rainfallInPerHr: 50 };
    expect(review(r, burst).standingWater).toMatchObject({ depth: measure("length", 900, "mm"), heldBy: "parapet", scuppers: [{ aboveSill: measure("length", 850, "mm"), runs: "orifice" }] });
    expect(found(r, burst)).toContain("over_parapet");
  });

  /** The parapet steps or slopes: [mm along it, top above the roof]. */
  const topped = (r: Roof, tops: readonly (readonly [number, number])[]) => {
    const wall = r.head.elements["parapet"];
    if (wall?.kind !== "wall") throw new Error("no parapet");
    r.head = { ...r.head, elements: { ...r.head.elements, parapet: { ...wall, bodyProfile: tops.map(([atMm, up]) => ({ atMm, baseMm: 0, topMm: TOP + up })) } } };
    return r;
  };
  const permittedCut = () => flat().ok({
    type: "create_hosted", elementId: "OS", kind: "opening", openingType: "opening", hostId: "parapet", s: 5000, side: 1,
    size: { widthMm: 12 * IN, heightMm: 6 * IN }, mark: "OS", values: { [OPENING_SILL_KEY]: TOP + 50, [OPENING_PAST_TOP_KEY]: true },
  } as Command);

  it("keeps the head of a closed scupper even when it may cut past the wall top", () => {
    // 900 gpm fills the opening: H = 6/2 + (900 / (4.3 × 12 × 6))² = 11.4505 in. above the sill.
    const spec = { scuppers: ["OS"], rainfallInPerHr: 900 * 96.23 * 0.09290304 / 400 };
    const result = water(permittedCut(), spec);
    expect(result).toEqual(water(cut(flat(), "OS", 5000, 12 * IN, 6 * IN), spec));
    expect(result).toMatchObject({
      depth: measure("length", 340.8, "mm"), load: measure("area_load", 3343, "Pa"),
      scuppers: [{ runs: "orifice", aboveSill: measure("length", 290.8, "mm") }],
    });
    // A false weir would stand only 272.1 mm deep and miss the spill at 300 mm.
    expect(found(permittedCut(), { ...spec, parapetHeight: measure("length", 300, "mm") })).toContain("over_parapet");
  });

  it("checks the whole cut across a stepped wall before treating it as an open notch", () => {
    const r = permittedCut();
    const height = () => {
      const { OS, parapet } = r.head.elements;
      if (OS?.kind !== "opening" || parapet?.kind !== "wall") throw new Error("No hosted scupper");
      return scupperOpening(r.head, OS, parapet, TOP + 170, 0, TOP, "OS", () => undefined).heightMm;
    };
    // The adjacent 900 mm parapet outside the 304.8 mm cut does not enclose it.
    topped(r, [[0, 900], [4800, 900], [4800, 170], [5200, 170], [5200, 900], [20000, 900]]);
    expect(height()).toBe(Infinity);
    // A raised part between the centre and the right jamb still bridges the opening.
    topped(r, [[0, 170], [5050, 170], [5050, 300], [5100, 300], [5100, 170], [20000, 170]]);
    expect(height()).toBeCloseTo(6 * IN);
  });

  it("finds the lowest top along the whole roof, not only at the scupper", () => {
    const stepped = water(topped(cut(flat(), "OS", 5000, 12 * IN, 6 * IN), [[0, 900], [10000, 900], [10000, 100], [20000, 100]]), { scuppers: ["OS"] });
    expect(stepped).toMatchObject({ depth: measure("length", 100, "mm"), heldBy: "parapet" });
    expect(water(topped(cut(flat(), "OS", 5000, 12 * IN, 6 * IN), [[0, 900], [20000, 100]]), { scuppers: ["OS"] })).toMatchObject({ depth: measure("length", 100, "mm"), heldBy: "parapet" });
    // A step that still clears the water changes nothing.
    const high = water(topped(cut(flat(), "OS", 5000, 12 * IN, 6 * IN), [[0, 900], [10000, 900], [10000, 300], [20000, 300]]), { scuppers: ["OS"] });
    expect(high.heldBy).toBe("scuppers");
    expect(measureIn(high.depth!, "mm")).toBeCloseTo(134.5, 0);
  });

  it("leaves out a low part of the wall that runs on past the roof", () => {
    const r = cut(flat(), "OS", 5000, 12 * IN, 6 * IN), wall = r.head.elements["parapet"];
    if (wall?.kind !== "wall") throw new Error("no parapet");
    r.head = { ...r.head, elements: { ...r.head.elements, parapet: { ...wall, end: { x: 30000, y: 20000 } } } };
    expect(water(topped(r, [[0, 900], [20000, 900], [20000, 50], [30000, 50]]), { scuppers: ["OS"] }).heldBy).toBe("scuppers");
  });

  it("is unknown when the roof leaves too little of the opening clear, or the wall is no higher than the roof", () => {
    const one = { id: "s", mark: "S", sizedBy: "s", plain: true, widthMm: 12 * IN, heightMm: 6 * IN, sillMm: 0, roofMm: 0, wallTopMm: 1000 };
    const stand = (more: Partial<typeof one>, lowMm = 0, units: "imperial" | "metric" = "imperial") => standingWater({ gpm: 200, rainfallInPerHr: 4, scuppers: [{ ...one, ...more }], overflowDrains: 0, lowMm, parapetMm: null, units });
    expect(stand({ heightMm: 100, roofMm: 80 }, 80)).toMatchObject({ depth: null, load: null, unknown: expect.stringMatching(/less than 4 in\. is left clear/) });
    expect(stand({ heightMm: 100, roofMm: 80 }, 80, "metric").unknown).toMatch(/less than 100 mm is left clear/);
    expect(stand({ heightMm: 180, roofMm: 80 }, 80).depth).not.toBeNull();
    for (const wallTopMm of [-10, 0]) expect(stand({ wallTopMm })).toMatchObject({ depth: null, load: null, heldBy: null, unknown: expect.stringMatching(/holds no water/) });
  });

  it("measures the depth at the low point and leaves the drain checks alone", () => {
    // Rises to the south at 1/4 in. a foot, so the scupper is at the low edge; and the other way, 20 m up.
    const slope = (deg: number) => cut(flat({ "architecture.roof_form": "shed", "architecture.slope_rise": 0.01, "architecture.slope_direction_deg": deg }), "OS", 5000, 12 * IN, 6 * IN, deg === 90 ? 250 : 50);
    expect(measureIn(water(slope(270), { scuppers: ["OS"] }).depth!, "mm")).toBeCloseTo(134.5, 0);
    expect(measureIn(water(slope(90), { scuppers: ["OS"] }).depth!, "mm")).toBeCloseTo(250 + 84.5, 0);
    expect(review(good()).problems).toEqual([]);
  });
});

describe("the roof drainage block", () => {
  const spec = (r: Roof, options: Record<string, unknown> = {}) => roofDrainageSpec(r.head, { subjectId: asElementId("roof"), options });
  it("prints the drains, the overflow and nothing to sort out", () => {
    const s = spec(good());
    if ("refused" in s) throw new Error(s.refused);
    expect(s.sections?.map((x) => x.title)).toEqual(["Drains", "Overflow: depth of water when it starts to run", "Water standing with every drain blocked"]);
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

describe("the lowest place water goes over the parapet", () => {
  const ring = [{ x: 0, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 20000 }, { x: 0, y: 20000 }];
  const parapet = (tops: readonly (readonly [number, number])[]) => {
    const r = roof().ok({ type: "create_element", elementId: "parapet", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 20000 }, end: { x: 20000, y: 20000 } }, size: { heightMm: TOP + 900, thicknessMm: 200 } } as Command);
    const wall = r.head.elements.parapet;
    if (wall?.kind !== "wall") throw new Error("expected a wall");
    return { ...wall, bodyProfile: tops.map(([atMm, up]) => ({ atMm, baseMm: 0, topMm: TOP + up })) };
  };
  it("holds no water where the wall's base is above the roof", () => {
    const raised = (from: number, to: number) => ({ ...parapet([[0, 900], [20000, 900]]), bodyProfile: [{ atMm: 0, baseMm: TOP + from, topMm: TOP + 900 }, { atMm: 20000, baseMm: TOP + to, topMm: TOP + 900 }] });
    expect(lowestRimMm(raised(200, 200), 0, ring, () => TOP)).toBeCloseTo(TOP);
    // Open under one end only.
    expect(lowestRimMm(raised(-200, 200), 0, ring, () => TOP)).toBeCloseTo(TOP);
    expect(lowestRimMm(raised(0, 0), 0, ring, () => TOP)).toBeCloseTo(TOP + 900);
  });
  it("is where a falling roof and a rising wall cross, between the corners", () => {
    // Roof 300 to 100, wall 100 to 300: the higher of them is least halfway, at 200.
    expect(lowestRimMm(parapet([[0, 100], [20000, 300]]), 0, ring, (at) => TOP + 300 - at.x / 100)).toBeCloseTo(TOP + 200, 6);
    // Falling together, it is at the far end.
    expect(lowestRimMm(parapet([[0, 300], [20000, 100]]), 0, ring, (at) => TOP + 200 - at.x / 100)).toBeCloseTo(TOP + 100, 6);
  });
  it("finds a valley in the roof between the corners", () => {
    const valley = (at: { readonly x: number }) => TOP + 100 + Math.abs(at.x - 8000) / 20;
    const halves = [[{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 20000 }, { x: 0, y: 20000 }], [{ x: 8000, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 20000 }, { x: 8000, y: 20000 }]];
    expect(lowestRimMm(parapet([[0, 50], [20000, 50]]), 0, ring, valley, halves)).toBeCloseTo(TOP + 100, 6);
  });
  it("follows an edge at an angle to the wall for as long as it is on it", () => {
    // Off the wall's side after about 10 m of 20. The dip at 9.5 m is on it, and one past 12 m isn't.
    const angled = (corners: Parameters<typeof parapet>[0]) => ({ ...parapet(corners), end: { x: 20000, y: 20200 } });
    const rim = (wall: ReturnType<typeof angled>) => lowestRimMm(wall, 0, ring, () => TOP);
    expect(rim(angled([[0, 900], [9000, 900], [9500, 100], [20001, 100]]))).toBeCloseTo(TOP + 100, 6);
    expect(rim(angled([[0, 900], [12000, 900], [12500, 100], [20001, 100]]))).toBeCloseTo(TOP + 900, 6);
    expect(lowestRimMm({ ...parapet([[0, 900], [20000, 900]]), start: { x: 0, y: 500 }, end: { x: 20000, y: 500 } }, 0, ring, () => TOP)).toBeNull();
  });
  it("takes each side of a step in the wall", () => {
    expect(lowestRimMm(parapet([[0, 400], [8000, 400], [8000, 150], [20000, 150]]), 0, ring, () => TOP)).toBeCloseTo(TOP + 150, 6);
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
