/**
 * @jest-environment node
 *
 * Demand profiles (#1098): the declarative evaluator on worked examples, the
 * NEC profiles built from the pack's transcribed tables, the unverified
 * optional dwelling method, refusals, and overrides.
 */
import { DEMAND_FACT_NAME, DEMAND_PROFILE_LIMITS, DemandProfileError, derivedDemandProfileProblems, evaluateDemandProfile, overrideDemandProfile, validateDemandProfile, type DemandProfile, type DemandProfileLoad } from "../src/demand/profile";
import { NEC_LIGHTING_OCCUPANCIES, necDemandProfile, necDwellingOptionalProfile } from "../src/packs/nec/demand-profiles";
import { NEC_EDITIONS, necEdition } from "../src/packs/nec/pack";

const nec = necEdition("2023");
const load = (cls: string, value: number, quantity = 1, label?: string): DemandProfileLoad => ({ class: cls, value, quantity, ...(label ? { label } : {}) });
const rowOf = (r: ReturnType<typeof evaluateDemandProfile>, key: string) => r.rows.find((x) => x.key === key);

describe("NEC standard method as a profile", () => {
  it("works a commercial panel: every class, the noncoincident pair and the largest motor", () => {
    const r = evaluateDemandProfile(necDemandProfile(nec), {
      loads: [
        load("lighting", 20_000),
        load("receptacle", 180, 100),
        load("receptacle", 12_000),
        load("kitchen", 12_000, 1, "Range"),
        load("kitchen", 8_000, 1, "Oven"),
        load("kitchen", 5_000, 2, "Fryer"),
        load("heating", 15_000),
        load("cooling", 10_000),
        load("motor", 5_000, 1, "Pump"),
        load("hvac", 7_460, 1, "RTU-1"),
        load("other", 2_000),
      ],
    });
    expect(r.rows.map((x) => x.key)).toEqual(["lighting", "receptacle", "kitchen", "heating", "motor", "hvac", "largest_motor", "other"]);
    expect(rowOf(r, "lighting")!.demand).toBe(20_000);
    // 30 kVA of receptacles: first 10 kVA at 100%, the remaining 20 kVA at 50%.
    expect(rowOf(r, "receptacle")!.demand).toBe(20_000);
    // 4 kitchen units, 30 kVA at 80% = 24 kVA, above the two largest (20 kVA).
    expect(rowOf(r, "kitchen")!.demand).toBeCloseTo(24_000, 6);
    expect(rowOf(r, "kitchen")!.basis).toBe("4 units at 80%");
    // Heating (15 kVA) is larger than cooling (10 kVA): cooling is left out, and out of the motor adder.
    expect(r.omitted).toEqual(["cooling"]);
    expect(rowOf(r, "cooling")).toBeUndefined();
    expect(rowOf(r, "largest_motor")!.demand).toBeCloseTo(7_460 * 0.25, 6);
    expect(rowOf(r, "largest_motor")!.basis).toBe("25% of RTU-1 (7460 VA)");
    expect(r.connected).toBeCloseTo(119_460, 6);
    expect(r.demand).toBeCloseTo(20_000 + 20_000 + 24_000 + 15_000 + 5_000 + 7_460 + 1_865 + 2_000, 6);
    // Lighting and fixed electric heating are continuous by default: 35 kVA at 125%.
    expect(r.continuous).toBeCloseTo(35_000, 6);
    expect(r.sizing).toBeCloseTo(95_325 + 35_000 * 0.25, 6);
    expect(r.unverified).toBe(false);
    expect(rowOf(r, "receptacle")!.cite[0]!.text).toBe("NEC 2023 Table 220.47, first 10 kVA at 100%, remainder at 50%");
  });

  it("holds kitchen equipment at the two largest loads", () => {
    const r = evaluateDemandProfile(necDemandProfile(nec), { loads: [load("kitchen", 20_000), load("kitchen", 1_000, 2)] });
    // 3 units at 90% = 19.8 kVA, but not less than 20 kVA + 1 kVA.
    expect(rowOf(r, "kitchen")!.demand).toBe(21_000);
    expect(rowOf(r, "kitchen")!.basis).toBe("3 units at 90%; held at the two largest (21000 VA)");
  });

  it("keeps heating on a tie and counts cooling's compressor when cooling is kept", () => {
    const tie = evaluateDemandProfile(necDemandProfile(nec), { loads: [load("heating", 9_000), load("cooling", 9_000)] });
    expect(tie.rows.map((x) => x.key)).toEqual(["heating"]);
    const cool = evaluateDemandProfile(necDemandProfile(nec), { loads: [load("heating", 4_000), load("cooling", 9_000, 1, "CU-1")] });
    expect(cool.rows.map((x) => x.key)).toEqual(["cooling", "largest_motor"]);
    expect(cool.demand).toBeCloseTo(9_000 * 1.25, 6);
    expect(cool.connected).toBe(13_000);
  });

  it("steps general lighting by occupancy", () => {
    const at = (occupancy: (typeof NEC_LIGHTING_OCCUPANCIES)[number], va: number) => evaluateDemandProfile(necDemandProfile(nec, occupancy), { loads: [load("lighting", va)] }).demand;
    expect(at("hospital", 60_000)).toBeCloseTo(50_000 * 0.4 + 10_000 * 0.2, 6);
    expect(at("hotel", 120_000)).toBeCloseTo(20_000 * 0.5 + 80_000 * 0.4 + 20_000 * 0.3, 6);
    expect(at("warehouse", 20_000)).toBeCloseTo(12_500 + 7_500 * 0.5, 6);
    expect(at("dwelling", 10_000)).toBeCloseTo(3_000 + 7_000 * 0.35, 6);
    expect(at("other", 10_000)).toBe(10_000);
  });

  it("gives the same equipment a different factor at each level of the distribution", () => {
    const kitchenA = [load("kitchen", 5_000, 3)];
    const kitchenB = [load("kitchen", 4_000, 3)];
    const profile = necDemandProfile(nec);
    const a = evaluateDemandProfile(profile, { loads: kitchenA }).demand;
    const b = evaluateDemandProfile(profile, { loads: kitchenB }).demand;
    const upstream = evaluateDemandProfile(profile, { loads: [...kitchenA, ...kitchenB] }).demand;
    // Each panel: 3 units at 90%. The switchboard above both: 6 units at 65%.
    expect(a + b).toBeCloseTo(27_000 * 0.9, 6);
    expect(upstream).toBeCloseTo(27_000 * 0.65, 6);
    expect(upstream).toBeLessThan(a + b);
  });

  it("validates for every edition and occupancy, and survives a JSON round trip", () => {
    const loads = [load("lighting", 40_000), load("receptacle", 30_000), load("kitchen", 6_000, 5), load("motor", 3_000)];
    for (const year of NEC_EDITIONS) {
      for (const occupancy of NEC_LIGHTING_OCCUPANCIES) {
        const profile = necDemandProfile(necEdition(year), occupancy);
        expect(validateDemandProfile(profile)).toEqual([]);
        const stored = JSON.parse(JSON.stringify(profile)) as DemandProfile;
        expect(evaluateDemandProfile(stored, { loads })).toEqual(evaluateDemandProfile(profile, { loads }));
      }
      expect(validateDemandProfile(necDwellingOptionalProfile(necEdition(year)))).toEqual([]);
    }
    expect(necDemandProfile(necEdition("2020")).lines[0]!.cite[0]!.clause).toBe("Table 220.42");
    expect(necDemandProfile(nec).lines[0]!.cite[0]!.clause).toBe("Table 220.45");
  });
});

describe("optional dwelling method (unverified)", () => {
  const house: DemandProfileLoad[] = [
    load("lighting", 1_093),
    load("receptacle", 180, 52),
    load("other", 12_000, 1, "Range"),
    load("other", 5_000, 1, "Dryer"),
    load("other", 4_500, 1, "Water heater"),
    load("other", 1_200, 2, "Dishwasher, washer"),
    load("other", 800, 1, "Refrigerator"),
    load("other", 600, 1, "Garage door"),
    load("other", 9_600, 1, "EVSE"),
    load("hvac", 5_800, 1, "Heat pump"),
    load("heating", 9_600, 1, "Supplemental heat"),
  ];

  it("requires area and licensed eligibility review in each edition's guidance", () => {
    for (const year of ["2020", "2023"] as const) {
      const { note, status } = necDwellingOptionalProfile(necEdition(year)).verification;
      expect(status).toBe("unverified");
      expect(note).toContain("Without it the optional calculation is unavailable");
      expect(note).toContain("220.82(A)");
      expect(note).not.toContain("firm code library");
    }
  });

  it("works an all-electric house from its floor area", () => {
    const r = evaluateDemandProfile(necDwellingOptionalProfile(nec), { loads: house, facts: { floor_area: 250 } });
    // General: 250 m2 x 33 VA + 34.9 kVA of appliances + 2 small-appliance + 1 laundry circuit at 1.5 kVA.
    const general = 250 * 33 + 34_900 + 4_500;
    expect(rowOf(r, "general")!.connected).toBeCloseTo(general, 6);
    expect(rowOf(r, "general")!.demand).toBeCloseTo(10_000 + (general - 10_000) * 0.4, 6);
    expect(rowOf(r, "general")!.basis).toBe("first 10 kVA at 100%, the rest at 40%");
    // Heat pump at 100% plus supplemental heat at 65%.
    expect(rowOf(r, "hvac")!.demand).toBe(5_800);
    expect(rowOf(r, "heating")!.demand).toBeCloseTo(9_600 * 0.65, 6);
    expect(r.demand).toBeCloseTo(25_060 + 12_040, 6);
    // Nothing is sized up again for continuity under the optional method.
    expect(r.sizing).toBe(r.demand);
    expect(r.demand / 240).toBeCloseTo(154.58, 2);
    expect(r.unverified).toBe(true);
    expect(r.notes.some((n) => n.includes("not yet checked against its source"))).toBe(true);
    expect(r.notes.some((n) => n.includes("stands in for 9360 VA of modelled receptacle load"))).toBe(true);
  });

  it.each(NEC_EDITIONS)("requires a positive floor area even with modeled devices (%s)", (year) => {
    const profile = necDwellingOptionalProfile(necEdition(year));
    const invalid: Record<string, number>[] = [{}, { floor_area: 0 }, { floor_area: -1 }];
    for (const facts of invalid) {
      expect(() => evaluateDemandProfile(profile, { loads: house, facts })).toThrow(/floor_area/);
    }
    // A project may explicitly retain the general evaluator's optional replacement behavior.
    const custom = { ...profile, factLoads: profile.factLoads!.map((row) => ({ ...row, requiredPositive: false })) };
    const r = evaluateDemandProfile(custom, { loads: house });
    expect(rowOf(r, "general")!.connected).toBeCloseTo(1_093 + 9_360 + 34_900 + 4_500, 6);
    expect(r.notes.some((n) => n.includes("floor_area was not given"))).toBe(true);
  });

  it("keeps air conditioning when it is larger than the heat pump and its heat", () => {
    const r = evaluateDemandProfile(necDwellingOptionalProfile(nec), { loads: [...house, load("cooling", 14_000, 1, "AC")], facts: { floor_area: 250 } });
    expect(r.omitted).toEqual(["heat_pump"]);
    expect(rowOf(r, "cooling")!.demand).toBe(14_000);
    expect(rowOf(r, "heating")).toBeUndefined();
    expect(r.connected).toBeCloseTo(250 * 33 + 34_900 + 4_500 + 14_000 + 5_800 + 9_600, 6);
  });

  it("takes circuit counts from facts", () => {
    const r = evaluateDemandProfile(necDwellingOptionalProfile(nec), { loads: [], facts: { floor_area: 100, small_appliance_circuits: 3, laundry_circuits: 0 } });
    expect(rowOf(r, "general")!.connected).toBe(3_300 + 4_500);
    expect(r.notes).toContain("Laundry branch circuit: laundry_circuits is 0, fewer than the 1 this profile assumes by default. Check the count against the cited rule.");
    expect(r.notes.some((n) => n.includes("small_appliance_circuits is"))).toBe(false);
  });

  it.each(NEC_EDITIONS)("notes, without refusing, circuit counts below the profile's defaults (%s)", (year) => {
    // The defaults follow 210.11(C)(1) and (C)(2); refusing a lower count is left to the licensed reviewer.
    const r = evaluateDemandProfile(necDwellingOptionalProfile(necEdition(year)), { loads: [], facts: { floor_area: 100, small_appliance_circuits: 1, laundry_circuits: 1 } });
    expect(rowOf(r, "general")!.connected).toBe(3_300 + 1_500 + 1_500);
    expect(r.notes.filter((n) => n.includes("fewer than the"))).toEqual(["Small-appliance branch circuits: small_appliance_circuits is 1, fewer than the 2 this profile assumes by default. Check the count against the cited rule."]);
    const atDefaults = evaluateDemandProfile(necDwellingOptionalProfile(necEdition(year)), { loads: [], facts: { floor_area: 100, small_appliance_circuits: 2, laundry_circuits: 1 } });
    expect(atDefaults.notes.some((n) => n.includes("fewer than the"))).toBe(false);
  });
});

describe("generic rules, refusals and overrides", () => {
  const base: DemandProfile = {
    schema: 2,
    id: "test.base",
    label: "Test profile",
    version: "1",
    verification: { status: "firm", note: "A test fixture." },
    loadUnit: { kind: "power_apparent", unit: "VA" },
    continuous: { factor: 1.25, classes: ["a"] },
    lines: [
      { key: "a", label: "A", classes: ["a"], rule: { kind: "factor", factor: 0.75, minUnits: 4 }, cite: [{ code: "Test", edition: null, clause: "1" }] },
      { key: "b", label: "B", classes: ["b"], minUnitValue: 5_000, rule: { kind: "by_count", rows: [{ minUnits: 5, factor: 0.8 }, { minUnits: 1, factor: 1 }] }, cite: [{ code: "Test", edition: null, clause: "2" }] },
      { key: "c", label: "C", classes: ["c"], rule: { kind: "value_by_count", rows: [{ minUnits: 3, base: 14_000, perUnit: 1_000, overUnits: 3 }, { minUnits: 1, base: 8_000 }] }, cite: [{ code: "Test", edition: null, clause: "3" }] },
    ],
    unlisted: { rule: "full", key: "unlisted", label: "Unlisted", cite: [{ code: "Test", edition: null, clause: "4" }] },
  };

  it("applies a count threshold, a minimum unit load and a load-by-count table", () => {
    expect(evaluateDemandProfile(base, { loads: [load("a", 1_000, 3)] }).demand).toBe(3_000);
    expect(evaluateDemandProfile(base, { loads: [load("a", 1_000, 4)] }).demand).toBe(3_000);
    const b = evaluateDemandProfile(base, { loads: [load("b", 4_000, 5)] });
    expect(rowOf(b, "b")!.connected).toBe(20_000);
    expect(rowOf(b, "b")!.demand).toBeCloseTo(25_000 * 0.8, 6);
    expect(rowOf(b, "b")!.basis).toBe("5 units at 80%; each unit counted at 5000 VA or more");
    expect(evaluateDemandProfile(base, { loads: [load("c", 12_000, 5)] }).demand).toBe(16_000);
    // One 6 kVA unit: the table says 8 kVA, held at the 6 kVA connected.
    expect(evaluateDemandProfile(base, { loads: [load("c", 6_000)] }).demand).toBe(6_000);
  });

  it("counts a class it has no rule for at 100% and says so, or refuses", () => {
    const r = evaluateDemandProfile(base, { loads: [load("evse", 9_600)] });
    expect(rowOf(r, "unlisted")!.demand).toBe(9_600);
    expect(r.notes).toEqual(["Test profile has no rule for evse; counted at 100%."]);
    const strict: DemandProfile = { ...base, unlisted: { ...base.unlisted, rule: "refuse" } };
    expect(() => evaluateDemandProfile(strict, { loads: [load("evse", 9_600)] })).toThrow("has no rule for evse");
    expect(evaluateDemandProfile(strict, { loads: [load("a", 1_000)] }).demand).toBe(1_000);
  });

  it("refuses a profile that can't be evaluated, naming every problem", () => {
    const broken: DemandProfile = {
      ...base,
      lines: [
        { key: "a", label: "A", classes: ["a"], rule: { kind: "stepped", steps: [{ upTo: 10_000, factor: 1 }] }, cite: [] },
        { key: "a2", label: "A again", classes: ["a"], rule: { kind: "factor", factor: 1.4 }, cite: [{ code: "Test", edition: null, clause: "1" }] },
      ],
    };
    const problems = validateDemandProfile(broken);
    expect(problems).toContain("a has no citation: every figure names the clause or decision it rests on");
    expect(problems).toContain("a: the last band must be open-ended");
    expect(problems).toContain("the class a is on a and a2");
    expect(problems).toContain("a2: the factor must be between 0 and 1");
    expect(() => evaluateDemandProfile(broken, { loads: [] })).toThrow(DemandProfileError);
    expect(validateDemandProfile(base)).toEqual([]);
  });

  it("rejects malformed stored JSON before accessing its fields or returning a load", () => {
    const line = { ...base.lines[0], classes: ["a"] };
    const badProfiles: unknown[] = [
      null, { ...base, continuous: null }, { ...base, lines: [null] },
      { ...base, verification: { status: "approved", note: "Unknown status" } },
      { ...base, lines: [{ ...line, rule: { kind: "unknown" } }] },
      { ...base, lines: [{ ...line, rule: { kind: "by_count", rows: [{ minUnits: 1 }] } }] },
      { ...base, lines: [{ ...line, rule: { kind: "value_by_count", rows: [{ minUnits: 1, base: -20 }] } }] },
      { ...base, lines: [{ ...line, rule: { kind: "factor", minUnits: 1.5, factor: 0.8 } }] },
      { ...base, lines: [{ ...line, minUnitValue: Infinity }] },
      { ...base, unlisted: { ...base.unlisted, rule: "ignore" } },
      { ...base, unlisted: { ...base.unlisted, cite: [] } },
    ];
    for (const value of badProfiles) {
      const profile = value as DemandProfile;
      expect(validateDemandProfile(profile).length).toBeGreaterThan(0);
      expect(() => evaluateDemandProfile(profile, { loads: [load("a", 100)] })).toThrow(DemandProfileError);
    }
  });

  it("refuses ambiguous set keys and duplicate classes within a single alternative", () => {
    const a = { class: "a", label: "A" };
    const b = { class: "b", label: "B" };
    const first = { key: "first", label: "First", parts: [a] };
    for (const second of [{ ...first, parts: [b] }, { ...first, key: "second", parts: [b, b] }]) {
      const profile: DemandProfile = { ...base, lines: [{ kind: "noncoincident", key: "choice", sets: [first, second], cite: base.unlisted.cite }] };
      expect(() => evaluateDemandProfile(profile, { loads: [load("a", 100), load("b", 500)] })).toThrow(DemandProfileError);
    }
  });

  it("lays a project override over a profile, with its reason on the line", () => {
    const standard = necDemandProfile(nec);
    const project = overrideDemandProfile(standard, { id: "project.lab", label: "Lab wing demand", version: "1", overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "Bench receptacles run together during tests", by: "A. Engineer, PE" }] });
    const loads = [load("receptacle", 30_000), load("lighting", 5_000)];
    expect(rowOf(evaluateDemandProfile(standard, { loads }), "receptacle")!.demand).toBe(20_000);
    const r = evaluateDemandProfile(project, { loads });
    expect(rowOf(r, "receptacle")!.demand).toBe(30_000);
    expect(rowOf(r, "receptacle")!.cite[0]).toMatchObject({ source: "design_criteria", detail: "Bench receptacles run together during tests (A. Engineer, PE)" });
    // The profile's version reads as a version, never as a code edition (#1098 QC).
    expect(rowOf(r, "receptacle")!.cite[0]).toMatchObject({ code: "Lab wing demand", edition: null, text: `Lab wing demand version 1, override of ${standard.label}, Bench receptacles run together during tests (A. Engineer, PE)` });
    expect(rowOf(r, "lighting")!.cite[0]!.source).toBe("code");
    expect(project.verification.status).toBe("firm");
    expect(standard.lines.find((l) => l.key === "receptacle")).toMatchObject({ rule: { kind: "stepped" } });
  });

  it("refuses an override with no reason, of a line that isn't there, or under the base's own id", () => {
    const standard = necDemandProfile(nec);
    const change = { id: "project.x", label: "X", version: "1" };
    expect(() => overrideDemandProfile(standard, { ...change, overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "  " }] })).toThrow("gives no reason");
    expect(() => overrideDemandProfile(standard, { ...change, overrides: [{ line: "ranges", rule: { kind: "full" }, reason: "x" }] })).toThrow("has no line ranges");
    expect(() => overrideDemandProfile(standard, { ...change, overrides: [{ line: "largest_motor", rule: { kind: "full" }, reason: "x" }] })).toThrow("give the override a factor, not a rule");
    expect(() => overrideDemandProfile(standard, { ...change, id: standard.id, overrides: [] })).toThrow("an id of its own");
    expect(() => overrideDemandProfile(standard, { ...change, overrides: [{ line: "receptacle", rule: { kind: "factor", factor: 3 }, reason: "x" }] })).toThrow("between 0 and 1");
  });

  it("keeps an override of an unverified profile unverified", () => {
    const project = overrideDemandProfile(necDwellingOptionalProfile(nec), { id: "project.house", label: "House demand", version: "1", overrides: [{ line: "general", rule: { kind: "full" }, reason: "Owner asked for no diversity" }] });
    expect(project.verification.status).toBe("unverified");
    expect(() => evaluateDemandProfile(project, { loads: [load("other", 20_000)] })).toThrow(/floor_area/);
    expect(evaluateDemandProfile(project, { loads: [load("other", 20_000)], facts: { floor_area: 100 } }).unverified).toBe(true);
  });
});

describe("bounds on a stored profile (#1098 review)", () => {
  const base = necDemandProfile(necEdition("2023"));
  it("refuses a profile larger than any code table, in words, and keeps every built-in inside the bounds", () => {
    const tooManyClasses = { ...base, continuous: { ...base.continuous, classes: Array.from({ length: DEMAND_PROFILE_LIMITS.list + 1 }, (_, i) => `c${i}`) } };
    expect(validateDemandProfile(tooManyClasses).length).toBeGreaterThan(0);
    const longLabel = { ...base, label: "x".repeat(DEMAND_PROFILE_LIMITS.text + 1) };
    expect(validateDemandProfile(longLabel).length).toBeGreaterThan(0);
    for (const year of NEC_EDITIONS) expect(validateDemandProfile(necDwellingOptionalProfile(necEdition(year)))).toEqual([]);
  });

  it("checks a derived profile's shape with one function", () => {
    const ok = { id: "firm.x", label: "Firm X (made-up)", version: "1", base: "nec-2023", overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "a firm decision (made-up)" }] };
    expect(derivedDemandProfileProblems(ok)).toEqual([]);
    expect(derivedDemandProfileProblems({ ...ok, lines: [] }).join(" ")).toMatch(/has no "lines"/);
    expect(derivedDemandProfileProblems({ ...ok, overrides: [{ line: "receptacle", factor: 1, rule: { kind: "full" }, reason: "r" }] }).join(" ")).toMatch(/both a rule and a factor/);
    expect(derivedDemandProfileProblems({ ...ok, overrides: [{ line: "receptacle", factor: 1, reason: "r", by: "y".repeat(DEMAND_PROFILE_LIMITS.text + 1) }] }).join(" ")).toMatch(/who decided/);
    expect(derivedDemandProfileProblems({ ...ok, overrides: Array.from({ length: DEMAND_PROFILE_LIMITS.lines + 1 }, () => ok.overrides[0]) }).join(" ")).toMatch(/at most 200 overrides/);
    expect(derivedDemandProfileProblems({ ...ok, base: "firm.x" }).join(" ")).toMatch(/itself/);
    expect(() => overrideDemandProfile(base, { ...ok, overrides: [{ line: "receptacle", rule: { kind: "full" }, reason: "r".repeat(DEMAND_PROFILE_LIMITS.text + 1) }] } as never)).toThrow(DemandProfileError);
  });

  it("names facts with one pattern", () => {
    expect(DEMAND_FACT_NAME.test("floor_area")).toBe(true);
    expect(DEMAND_FACT_NAME.test("2x")).toBe(false);
  });
});
