/**
 * @jest-environment node
 *
 * Demand profiles in the Electrical add-on (#1098): the NEC profile gives the
 * same rows as `demandLoad` for the same inventory, the same loads at every
 * node of the reference building, the occupancy and optional-method rule sets
 * are registered under stable ids, and a read can ask for them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { NEC_EDITIONS, NEC_LIGHTING_OCCUPANCIES, evaluateDemandProfile, type DemandRule, necDemandProfile, necDwellingOptionalProfile, necDwellingStandardProfile, necEdition } from "@permitzip/bim-calc";
import { DEMAND_PROFILE_ROW, demandProfileEntryFromLibrary, type LibraryDemandProfile, ELECTRICAL_LINT_RULES, ELECTRICAL_NODE_DEMAND_PARAMETER_SET, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, electricalDiagramGraph, electricalEngineForNode, electricalNodeDisplayReport, electricalRulesById, modelDefaultRulesId, registeredElectricalRules, demandLoad, necElectricalRules, necRuleSets, necRulesFor, profileElectricalRules, resolveModelElectricalRules, type LoadClass } from "@permitzip/bim-pack-electrical";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { electrical } from "@permitzip/bim-script";
import { GLOBAL_PARTITION, asElementId, type BimElement, builtinFormTemplate, catalogElementId, codeOfRecordDecision, commandSchema, evaluateFormSchedule, fieldText, renderFieldBlock, withUpgradePolicy, type DeterminationElement, type ModelState } from "@permitzip/bim-kernel";
import { Building, distributionType, loadType, referenceBuilding, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

// A class is an open id: the eight the standard method has a row for, or one another add-on registers.
type Load = { class: LoadClass | "ev_charging" | "range"; va: number; quantity: number; label: string; continuous?: boolean };
const load = (cls: Load["class"], va: number, quantity = 1, continuous?: boolean): Load => ({ class: cls, va, quantity, label: `${cls} ${va}`, ...(continuous === undefined ? {} : { continuous }) });

const INVENTORIES: ReadonlyArray<readonly Load[]> = [
  [load("lighting", 2_500)],
  [load("lighting", 180_000), load("receptacle", 180, 400)],
  [load("receptacle", 9_999), load("other", 4_500, 1, true)],
  [load("kitchen", 20_000), load("kitchen", 1_000, 2)],
  [load("kitchen", 9_000), load("kitchen", 1_800), load("kitchen", 1_500), load("kitchen", 1_320), load("kitchen", 500, 3)],
  [load("heating", 9_000), load("cooling", 9_000)],
  [load("heating", 4_000), load("cooling", 9_000), load("motor", 2_000)],
  [load("heating", 12_000)],
  [load("cooling", 12_000), load("hvac", 24_000), load("hvac", 15_000), load("motor", 600)],
  [load("lighting", 20_000), load("receptacle", 30_000), load("kitchen", 12_000), load("kitchen", 8_000), load("kitchen", 5_000, 2), load("heating", 15_000), load("cooling", 10_000), load("motor", 5_000), load("hvac", 7_460), load("other", 2_000)],
  // Classes the standard method has no rule for: both paths count them at 100% on one "unlisted" line, never drop them.
  [load("ev_charging", 7_200, 2)],
  [load("lighting", 2_500), load("range", 12_000), load("ev_charging", 7_200, 3, true), load("other", 1_000), load("motor", 2_000)],
];

describe("the NEC profile and demandLoad agree", () => {
  it.each(NEC_EDITIONS.flatMap((year) => NEC_LIGHTING_OCCUPANCIES.map((occupancy) => [year, occupancy] as const)))("NEC %s, %s occupancy", (year, occupancy) => {
    const nec = necEdition(year);
    for (const loads of INVENTORIES) {
      const calc = demandLoad(nec, { occupancy, voltage_v: 208, phases: 3, loads: [...loads] }).detail;
      const profile = evaluateDemandProfile(necDemandProfile(nec, occupancy), { loads: loads.map(({ va, ...l }) => ({ ...l, value: va })) });
      expect(profile.rows.map((r) => r.key)).toEqual(calc.rows.map((r) => r.key));
      for (const [i, row] of calc.rows.entries()) {
        const mine = profile.rows[i]!;
        expect(mine.units).toBe(row.units);
        expect(mine.connected).toBeCloseTo(row.connectedVa, 6);
        expect(mine.demand).toBeCloseTo(row.demandVa, 6);
        expect(mine.continuous).toBeCloseTo(row.continuousVa, 6);
      }
      expect(profile.connected).toBeCloseTo(calc.connectedVa, 6);
      expect(profile.demand).toBeCloseTo(calc.demandVa, 6);
      expect(profile.sizing).toBeCloseTo(calc.sizingVa, 6);
      expect(profile.omitted).toEqual(calc.omittedNoncoincident ? [calc.omittedNoncoincident] : []);
      // Nothing is lost: every load's VA is in the connected total (less the smaller of heating and cooling, which both leave out).
      const all = loads.reduce((a, l) => a + l.va * l.quantity, 0);
      const omitted = calc.omittedNoncoincident ? loads.filter((l) => l.class === calc.omittedNoncoincident).reduce((a, l) => a + l.va * l.quantity, 0) : 0;
      expect(calc.rows.reduce((a, r) => a + r.connectedVa, 0)).toBeCloseTo(all - omitted, 6);
      const extra = [...new Set(loads.map((l) => l.class).filter((c) => c === "ev_charging" || c === "range"))].sort();
      if (extra.length > 0) {
        const row = calc.rows.find((r) => r.key === "unlisted")!;
        expect(row).toMatchObject({ label: profile.rows.find((r) => r.key === "unlisted")!.label, factor: 1, basis: "100%" });
        // The same words from both paths say which classes had no rule.
        const says = `${necDemandProfile(nec, occupancy).label} has no rule for ${extra.join(", ")}; counted at 100%.`;
        expect(profile.notes).toContain(says);
        expect(demandLoad(nec, { occupancy, voltage_v: 208, phases: 3, loads: [...loads] }).issues.map((i) => i.message)).toContain(says);
      }
    }
  });
});

describe("the limits of a panel inventory", () => {
  const base = necDemandProfile(necEdition("2023"));
  const custom = (floorLargest: number) => ({
    ...base,
    lines: base.lines.map((line) => "rule" in line && line.rule.kind === "by_count"
      ? { ...line, rule: { ...line.rule, floorLargest, rows: [{ minUnits: 1, factor: 0.5 }] } }
      : line),
  });
  const loads = [1_000, 900, 800, 100].map((va) => load("kitchen", va));
  const exact = loads.map(({ va, ...l }) => ({ ...l, value: va }));

  it("passes fractional quantities to the profile for refusal instead of dropping the load", () => {
    const rules = profileElectricalRules("2023", base);
    const input = { node: "P", system: { lineToLine: 240, lineToNeutral: 120, phases: 1, wires: 3 } } as const;
    const demand = (quantity: number) => rules.demand({ ...input, loads: [{ label: "Unit", loadClass: "other", va: 500, continuous: false, quantity }] });
    expect(demand(2).connectedVa).toBe(1_000);
    expect(() => demand(0.5)).toThrow(/whole count/);
  });

  it("preserves largest-three evaluation for exact units and refuses a lossy panel adapter", () => {
    const profile = custom(3);
    expect(evaluateDemandProfile(profile, { loads: exact }).demand).toBe(2_700);
    expect(() => profileElectricalRules("2023", profile)).toThrow(/kitchen.*largest 3.*2/);
  });

  it("supports a two-unit floor through a real panel with four distinct loads", () => {
    const b = new Building();
    b.place("panel", "panel208", { panel_name: "P" });
    for (const [i, item] of loads.entries()) {
      const elementId = b.place("unit-" + i, "kitchen", { load_va: item.va, load_class: item.class });
      b.ok({ type: "create_service_link", linkId: "branch-" + i, sourceId: "panel", members: [{ elementId }] });
    }
    const engine = new ElectricalLoadEngine(profileElectricalRules("2023", custom(2)));
    expect(engine.report(b.head, "panel")!.demand).toMatchObject({ connectedVa: 2_800, demandVa: 1_900 });
  });

  it("refuses the new rules that read loads one by one, and takes those the inventory keeps exactly", () => {
    const withRule = (rule: DemandRule) => ({ ...base, lines: base.lines.map((line) => (line.key === "kitchen" && "rule" in line ? { ...line, rule } : line)) });
    expect(() => profileElectricalRules("2023", withRule({ kind: "ranked", ranks: [{ units: 3, factor: 1 }, { units: null, factor: 0.5 }] }))).toThrow(/kitchen ranks the largest 3 loads one by one/);
    expect(() => profileElectricalRules("2023", withRule({ kind: "formula", expression: "{smallest} * {units}" }))).toThrow(/kitchen has a formula that reads the loads one by one/);
    expect(() => profileElectricalRules("2023", withRule({ kind: "larger_of", rules: [{ kind: "full" }, { kind: "formula", expression: "sum(loads, {value})" }] }))).toThrow(/reads the loads one by one/);
    expect(() => profileElectricalRules("2023", withRule({ kind: "formula", expression: "{ smallest } * {units}" }))).toThrow(/reads the loads one by one/);
    const namedFact = { ...withRule({ kind: "formula", expression: "{total} + {fact.loads}" }), facts: [{ name: "loads", label: "Additional loads", ...base.loadUnit }] };
    expect(() => profileElectricalRules("2023", namedFact)).not.toThrow();
    // The two largest, the total and the count are exact in a panel inventory.
    const b = new Building();
    b.place("panel", "panel208", { panel_name: "P" });
    for (const [i, item] of loads.entries()) {
      const elementId = b.place("unit-" + i, "kitchen", { load_va: item.va, load_class: item.class });
      b.ok({ type: "create_service_link", linkId: "branch-" + i, sourceId: "panel", members: [{ elementId }] });
    }
    const ranked = withRule({ kind: "ranked", ranks: [{ units: 1, factor: 1 }, { units: 1, factor: 0.5 }, { units: null, factor: 0.25 }] });
    expect(new ElectricalLoadEngine(profileElectricalRules("2023", ranked)).report(b.head, "panel")!.demand.demandVa).toBeCloseTo(1_000 + 450 + 225, 6);
    expect(evaluateDemandProfile(ranked, { loads: exact }).demand).toBeCloseTo(1_675, 6);
    const formula = withRule({ kind: "formula", expression: "max({total} * 0.5, {largest})" });
    expect(new ElectricalLoadEngine(profileElectricalRules("2023", formula)).report(b.head, "panel")!.demand.demandVa).toBeCloseTo(1_400, 6);
  });

  it("also refuses a per-unit minimum that would change after averaging", () => {
    const profile = { ...base, lines: base.lines.map((line) => line.key === "kitchen" ? { ...line, minUnitValue: 500 } : line) };
    expect(evaluateDemandProfile(profile, { loads: exact }).demand).toBe(2_560);
    expect(() => profileElectricalRules("2023", profile)).toThrow(/kitchen.*per-unit minimum/);
  });
});

describe("the reference building through a profile", () => {
  const b = referenceBuilding();
  const coded = new ElectricalLoadEngine(necElectricalRules("2023"));
  const profiled = new ElectricalLoadEngine(profileElectricalRules("2023", necDemandProfile(necEdition("2023"))));

  it.each(["l1", "t1", "h1", "mdp"])("%s: the same demand, sizing and smallest device at every node", (id) => {
    const a = coded.report(b.head, id)!;
    const p = profiled.report(b.head, id)!;
    expect(p.demand.lines.map((l) => [l.key, l.units])).toEqual(a.demand.lines.map((l) => [l.key, l.units]));
    for (const [i, line] of a.demand.lines.entries()) {
      expect(p.demand.lines[i]!.connectedVa).toBeCloseTo(line.connectedVa, 6);
      expect(p.demand.lines[i]!.demandVa).toBeCloseTo(line.demandVa, 6);
    }
    expect(p.demand.demandVa).toBeCloseTo(a.demand.demandVa, 6);
    expect(p.demand.sizingVa).toBeCloseTo(a.demand.sizingVa!, 6);
    expect(p.demand.minimumDeviceA).toBe(a.demand.minimumDeviceA);
    expect(p.demand.largestMotor?.adderVa).toBeCloseTo(a.demand.largestMotor?.adderVa ?? Number.NaN, 6);
  });

  it("the switchboard's kitchen demand comes from its own count, not its panels' demands", () => {
    // MDP: 13,620 VA of kitchen equipment, 4 units at 80% = 10,896, not 4,158 + 9,000.
    expect(profiled.report(b.head, "mdp")!.demand.lines.find((l) => l.key === "kitchen")!.demandVa).toBeCloseTo(10_896, 6);
  });
});

describe("registered rule sets", () => {
  it("keeps the plain edition ids first and adds one per occupancy and the optional dwelling method", () => {
    const ids = necRuleSets().map((r) => r.id);
    expect(ids.slice(0, 2)).toEqual(["nec-2020", "nec-2023"]);
    expect(ids).toEqual(expect.arrayContaining(["nec-2023-dwelling", "nec-2023-hospital", "nec-2023-hotel", "nec-2023-warehouse", "nec-2020-dwelling", "nec-2023-dwelling-optional", "nec-2020-dwelling-optional"]));
    expect(new Set(ids).size).toBe(ids.length);
    expect(necRuleSets()).toBe(necRuleSets());
  });

  it("labels the unverified method on every schedule that uses it, and says why in the notes", () => {
    const rules = necRulesFor("2023", { method: "dwelling_optional" });
    expect(rules.id).toBe("nec-2023-dwelling-optional");
    expect(rules.label).toBe("NEC 2023 220.82 optional method, one dwelling unit (UNVERIFIED)");
    expect(rules.placeholder).toBe(false);
    const out = rules.demand({ node: "MP", manualAreaM2: 100, system: { lineToLine: 240, lineToNeutral: 120, phases: 1, wires: 3 }, loads: [{ label: "Range", loadClass: "other", va: 12_000, quantity: 1, continuous: false }, { label: "Heat pump", loadClass: "hvac", va: 5_800, quantity: 1, continuous: false }, { label: "Heat", loadClass: "heating", va: 9_600, quantity: 1, continuous: true }] });
    // General: 100 m² × 33 + 12,000 + 3 × 1,500 = 19,800 → 10,000 + 9,800 × 40% = 13,920. HVAC: 5,800 + 9,600 x 65% = 12,040.
    expect(out.demandVa).toBeCloseTo(13_920 + 12_040, 6);
    expect(out.sizingVa).toBeCloseTo(out.demandVa, 6);
    expect(out.minimumDeviceA).toBe(110);
    expect(out.notes.some((n) => n.includes("not yet checked against its source"))).toBe(true);
    expect(necDwellingOptionalProfile(necEdition("2023")).verification.status).toBe("unverified");
  });

  it("resolves the occupancy and the method a read asks for, and refuses a pair that can't apply", () => {
    const b = referenceBuilding();
    const pick = (choice: Parameters<typeof resolveModelElectricalRules>[2]) => resolveModelElectricalRules(b.head, "2023", choice);
    expect(pick({})).toMatchObject({ rules: { id: "nec-2023" }, source: "explicit" });
    expect(pick({ occupancy: "dwelling" })).toMatchObject({ rules: { id: "nec-2023-dwelling", label: "NEC 2023 Article 220 (dwelling lighting)" } });
    expect(pick({ occupancy: "other" })).toMatchObject({ rules: { id: "nec-2023" } });
    expect(pick({ method: "dwelling_optional" })).toMatchObject({ rules: { id: "nec-2023-dwelling-optional" } });
    expect(pick({ method: "dwelling_optional", occupancy: "dwelling" })).toMatchObject({ rules: { id: "nec-2023-dwelling-optional" } });
    expect(pick({ method: "dwelling_optional", occupancy: "hospital" })).toEqual({ refused: 'The optional dwelling method applies to a dwelling unit, not to hospital occupancy. Leave occupancy out, or use method "standard".' });
  });
});

describe("profile selection across direct and script callers", () => {
  const building = referenceBuilding().head;
  const optional = { method: "dwelling_optional", nec_edition: "2023", panel: "H1" } as const;
  const read = (id: string, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(building, input);

  it("refuses contradictory occupancy in the rule selector and all three reads", () => {
    const bad = { ...optional, occupancy: "hospital" } as const;
    expect(() => necRulesFor("2023", bad)).toThrow("hospital occupancy");
    for (const id of ["electrical.loads", "electrical.check", "electrical.feeder_proposal"]) {
      expect(read(id, bad)).toMatchObject({ refused: expect.stringContaining("hospital occupancy") });
    }
  });

  it.each(["electrical.loads", "electrical.check", "electrical.feeder_proposal"])("%s refuses a class rule on a noncoincident line", (id) => {
    const base = necDwellingOptionalProfile(necEdition("2023"));
    const lines = base.lines.map((line) => line.kind === "noncoincident" ? { ...line, rule: { kind: "full" } } : line);
    expect(read(id, { panel: "H1", nec_edition: "2023", profile: { ...base, id: "firm.dwelling-optional", lines } })).toMatchObject({
      refused: expect.stringContaining("heating_cooling cannot take a class rule"),
    });
  });

  it.each([{ occupancy: "hospital" }, { method: "dwelling_optional" }])("refuses to silently discard an explicit choice without an edition (%j)", (choice) => {
    for (const id of ["electrical.loads", "electrical.check", "electrical.feeder_proposal"]) {
      expect(read(id, { panel: "H1", ...choice })).toMatchObject({ refused: expect.stringContaining("needs an NEC edition") });
    }
    expect(resolveModelElectricalRules(building, undefined)).toMatchObject({ source: "connected_only" });
  });

  it("identifies the selected unverified rules even on the feeder proposal", () => {
    expect(read("electrical.feeder_proposal", { ...optional, facts: { floor_area: 100 } })).toMatchObject({
      rules: { id: "nec-2023-dwelling-optional", label: expect.stringContaining("UNVERIFIED") },
    });
  });

  it("runs a profile given with the read: derived from a registered one, with the reason on the line", () => {
    const derived = { id: "project.lab", label: "Lab demand", version: "1", base: "nec-2023", overrides: [{ line: "receptacle", rule: { kind: "factor", factor: 0.5 }, reason: "Metered diversity on the bench circuits", by: "A. Engineer, PE" }] };
    const loads = (panel: string, profile?: typeof derived) => read("electrical.loads", { panel, nec_edition: "2023", ...(profile ? { profile } : {}) }) as { demand: { lines: { key: string; demandVa: number; connectedVa: number; cite: string[] }[] }; rules: { id: string } };
    const values = (r: ReturnType<typeof loads>) => r.demand.lines.map((l) => [l.key, l.connectedVa, l.demandVa]);
    // MDP feeds receptacles among other loads. The override halves that line's demand and changes no other line's VA.
    const standard = values(loads("MDP"));
    const out = loads("MDP", derived);
    expect(out.rules.id).toBe("project.lab");
    expect(standard).toContainEqual(["receptacle", 2520, 2520]);
    expect(values(out)).toEqual(standard.map((line) => (line[0] === "receptacle" ? ["receptacle", 2520, 1260] : line)));
    expect(out.demand.lines.find((l) => l.key === "receptacle")?.cite[0]).toContain("Metered diversity on the bench circuits (A. Engineer, PE)");
    // H1 has no receptacles, so the same profile changes no line's VA there.
    const h1 = loads("H1", derived);
    expect(h1.rules.id).toBe("project.lab");
    expect(values(h1)).toEqual(values(loads("H1")));
    expect(read("electrical.check", { nec_edition: "2023", profile: derived })).toMatchObject({ rules: { id: "project.lab" } });
    expect(read("electrical.feeder_proposal", { panel: "H1", nec_edition: "2023", profile: derived })).toMatchObject({ rules: { id: "project.lab" } });
  });

  it("runs a whole profile written for the project, formula rule and fact included", () => {
    const cite = [{ source: "design_criteria", code: "Project criteria", edition: null, clause: "made-up figure for a test" }];
    const whole = {
      schema: 2, id: "project.flat", label: "Project flat demand", version: "1",
      verification: { status: "firm", note: "A test fixture." },
      loadUnit: { kind: "power_apparent", unit: "VA" },
      continuous: { factor: 1, classes: [] },
      facts: [{ name: "floor_area", label: "Floor area", kind: "area", unit: "m2" }],
      lines: [{ key: "everything", label: "Everything", classes: ["lighting", "receptacle", "kitchen", "motor", "hvac", "heating", "cooling", "other"], rule: { kind: "formula", expression: "{total} * 0.5 + {fact.floor_area} * 10 VA/m2" }, cite }],
      unlisted: { rule: "refuse", key: "unlisted", label: "Unlisted", cite },
    };
    const out = read("electrical.loads", { panel: "H1", nec_edition: "2023", profile: whole, facts: { floor_area: 100 } }) as { demand: { connectedVa: number; demandVa: number; notes: string[] } };
    expect(out.demand.demandVa).toBeCloseTo(out.demand.connectedVa * 0.5 + 1_000, 6);
    expect(out.demand.notes).toContain("Floor area: 100 m2.");
    // Without the fact the formula can't be worked: said in words, not thrown.
    expect(read("electrical.loads", { panel: "H1", nec_edition: "2023", profile: whole })).toMatchObject({ refused: expect.stringContaining("needs floor_area, which this node doesn't give") });
  });

  it("refuses in words: a broken profile, one not in VA, a profile with a method, facts the method doesn't read", () => {
    const loads = (extra: object) => read("electrical.loads", { panel: "H1", nec_edition: "2023", ...extra });
    // Plain data from a script: a missing reason, line or list is refused in words, never a crash.
    expect(loads({ profile: { id: "z", label: "Z", version: "1", base: "nec-2023", overrides: [{ line: "receptacle", rule: { kind: "full" } }] } })).toMatchObject({ refused: expect.stringContaining("gives no reason") });
    expect(loads({ profile: { id: "z", label: "Z", version: "1", base: "nec-2023", overrides: [{ rule: { kind: "full" }, reason: "why" }] } })).toMatchObject({ refused: expect.stringContaining("doesn't name its line") });
    expect(loads({ profile: { id: "z", label: "Z", version: "1", base: "nec-2023" } })).toMatchObject({ refused: expect.stringContaining("needs a list of overrides") });
    expect(loads({ profile: { id: "z", base: "nec-2023", overrides: [] } })).toMatchObject({ refused: expect.stringContaining("needs a label and a version") });
    expect(loads({ profile: { id: "x", label: "X", version: "1", base: "nec-1999", overrides: [] } })).toMatchObject({ refused: expect.stringContaining("There is no demand profile nec-1999 (the base of x)") });
    expect(loads({ profile: { id: "x", schema: 2 } })).toMatchObject({ refused: expect.stringContaining("can't be used") });
    const cite = [{ code: "T", edition: null, clause: "t" }];
    const water = { schema: 2, id: "w", label: "Water", version: "1", verification: { status: "firm", note: "" }, loadUnit: { kind: "fixture_units_supply", unit: "WSFU" }, continuous: { factor: 1, classes: [] }, lines: [{ key: "a", label: "A", classes: ["a"], rule: { kind: "full" }, cite }], unlisted: { rule: "refuse", key: "u", label: "U", cite } };
    expect(loads({ profile: water })).toMatchObject({ refused: expect.stringContaining("An electrical panel's loads and its calculated load are in VA") });
    expect(loads({ profile: { id: "y", label: "Y", version: "1", base: "nec-2023", overrides: [] }, method: "standard" })).toMatchObject({ refused: expect.stringContaining("not both") });
    expect(loads({ facts: { floor_area: 100 } })).toMatchObject({ refused: expect.stringContaining("The standard method reads no facts") });
    expect(read("electrical.loads", { panel: "H1", profile: { id: "y", label: "Y", version: "1", base: "nec-2023", overrides: [] } })).toMatchObject({ refused: expect.stringContaining("needs an NEC edition") });
  });

  it("passes facts to the optional dwelling method through the read", () => {
    const out = read("electrical.loads", { ...optional, facts: { floor_area: 100 } }) as { demand: { notes: string[] }; rules: { label: string } };
    expect(out.rules.label).toContain("UNVERIFIED");
    expect(out.demand.notes).toContain("Floor area of the dwelling unit: 100 m2.");
  });

  it("separates fixed profile allowances from modeled connected load on the printed panel", () => {
    installFirstPartyAddOns();
    const b = new Building();
    const panel = distributionType("Panelboard", "120/240 V", 240, "1", 24, 225, "MLO", { voltage_system: "120/240 1PH 3W" });
    b.ok({ type: "place_part", partId: "mp", typeId: "mp-type", partType: panel, levelId: "lvl-1", position: { x: 0, y: 0 }, values: { panel_name: "MP" } });
    const form = (rules: string) => evaluateFormSchedule(b.head, { kind: "panel", elementId: "mp", template: builtinFormTemplate("panel"), rules });
    expect(form("nec-2023-dwelling-optional").footer).toContain("positive floor_area");
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["mp"], values: { "electrical.demand_floor_area_m2": 100 } } as never));
    const optionalForm = form("nec-2023-dwelling-optional");
    // No circuits are connected. Floor area adds 3.3 kVA to three 1.5 kVA allowances.
    expect(optionalForm.summary?.rows[0]?.[1]).toBe("7.80");
    expect(optionalForm.summary?.headings[1]).toBe("BASIS (kVA)");
    expect(optionalForm.totals).toContainEqual({ label: "TOTAL CONNECTED LOAD", value: "0.00 kVA   0 A" });
    expect(optionalForm.totals).toContainEqual({ label: "PROFILE BASIS", value: "7.80 kVA" });
    expect(optionalForm.footer).toContain("UNVERIFIED");
    const standard = form("nec-2023");
    expect(standard.summary?.headings[1]).toBe("CONNECTED (kVA)");
    expect(standard.totals?.some((row) => row.label === "PROFILE BASIS")).toBe(false);
  });

  it("reports the optional demand and the independent feeder sizing basis on the same panel", () => {
    const b = new Building();
    const panel = distributionType("Panelboard", "120/240 V", 240, "1", 24, 225, "MLO", { voltage_system: "120/240 1PH 3W" });
    b.ok({ type: "place_part", partId: "mp", typeId: "mp-type", partType: panel, levelId: "lvl-1", position: { x: 0, y: 0 }, values: { panel_name: "MP" } });
    for (const [i, [name, cls, va, continuous]] of ([
      ["Range", "other", 12_000, false],
      ["Heat pump", "hvac", 5_800, false],
      ["Heat", "heating", 9_600, true],
    ] as const).entries()) {
      const type = loadType(name, "mechanical_equipment", 2);
      const partType = { ...type, connectors: type.connectors.map((c) => ({ ...c, continuous })) };
      const id = "member-" + i;
      b.ok({ type: "place_part", partId: id, typeId: id + "-type", partType, levelId: "lvl-1", position: { x: (i + 1) * 1000, y: 0 }, values: { voltage: 240, load_va: va, load_class: cls } });
      b.ok({ type: "create_service_link", linkId: "c-" + i, sourceId: "mp", members: [{ elementId: id }] });
    }
    const ask = (id: string) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(b.head, { ...optional, panel: "MP", facts: { floor_area: 100 } });
    const basis = { demandVa: 25_960, continuousVa: 6_240, sizingVa: 25_960 };
    expect(ask("electrical.loads")).toMatchObject({ demand: basis });
    // Preserve the two existing paths. The feeder uses 125% of the continuous share.
    expect(ask("electrical.feeder_proposal")).toMatchObject({
      entry: { ratingA: 125 },
      loadBasis: { ...basis, feederSizingVa: expect.closeTo(27_520, 6), notes: expect.arrayContaining([expect.stringContaining("not yet checked")]) },
    });
  });

  it("evaluates fixed and fact loads even when no devices are modelled", () => {
    const profile = necDwellingOptionalProfile(necEdition("2023"));
    const facts = { floor_area: 100, small_appliance_circuits: 3, laundry_circuits: 0 };
    const input = { node: "MP", system: { lineToLine: 240, lineToNeutral: 120, phases: 1, wires: 3 }, loads: [] } as const;
    const answer = profileElectricalRules("2023", profile, { facts }).demand(input);
    expect(answer.connectedVa).toBe(3_300 + 4_500);
    expect(answer.notes.some((n) => n.includes("not yet checked"))).toBe(true);
    expect(profileElectricalRules("2023", necDemandProfile(necEdition("2023"))).demand(input).minimumDeviceA).toBeNull();
  });
});

describe("a demand profile saved in the project", () => {
  const read = (b: Building, id: string, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(b.head, input) as { refused?: string; rules: { id: string; label: string }; demand: { connectedVa: number; demandVa: number; lines: { key: string; demandVa: number; cite: string[] }[] }; codeNote?: string };
  const derived = (factor = 0.5) => ({
    type: "demand_profile",
    name: "project.h1",
    description: "Bench circuits, metered",
    edition: "2023",
    profile: { id: "project.h1", label: "H1 lab demand", version: "1", base: "nec-2023", overrides: [{ line: "lighting", rule: { kind: "factor", factor }, reason: "Metered diversity on the bench circuits", by: "A. Engineer, PE" }] },
  });
  const save = (b: Building, entry: unknown) => b.ok({ type: "save_catalog_entry", entry } as never);
  // A record saved before reserved names were refused at save: put in the model as it is stored, the way an older model loads it.
  const saveOld = (b: Building, entry: { name: string } & Record<string, unknown>) => {
    save(b, { ...entry, name: "project.tmp", profile: { ...(entry.profile as object), id: "project.tmp" } });
    const tmp = catalogElementId("demand_profile", "project.tmp");
    const id = catalogElementId("demand_profile", entry.name);
    const { [tmp]: el, ...rest } = b.head.elements;
    b.head = { ...b.head, elements: { ...rest, [id]: { ...(el as BimElement & { kind: "service_catalog" }), id, entry } as BimElement } };
  };
  const schedule = (b: Building, rules: string) => evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules });

  it("is read by name, lists in the picker and prints on the panel schedule", () => {
    const b = referenceBuilding();
    const standard = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });
    save(b, derived());
    expect(registeredElectricalRules(b.head)).toContainEqual({ id: "project.h1", label: "H1 lab demand" });
    expect(registeredElectricalRules().some((r) => r.id === "project.h1")).toBe(false);

    const byName = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" });
    expect(byName.rules).toMatchObject({ id: "project.h1", label: "H1 lab demand" });
    expect(byName.demand.connectedVa).toBe(standard.demand.connectedVa);
    const line = byName.demand.lines.find((l) => l.key === "lighting")!;
    expect(line.demandVa).toBeCloseTo(standard.demand.lines.find((l) => l.key === "lighting")!.demandVa * 0.5, 6);
    expect(line.cite.join(" ")).toContain("Metered diversity on the bench circuits");

    // The model records no electrical code: the edition saved with the profile is used, and the read says so.
    const noEdition = read(b, "electrical.loads", { panel: "H1", profile: "project.h1" });
    expect(noEdition.demand.demandVa).toBeCloseTo(byName.demand.demandVa, 6);
    expect(noEdition.codeNote).toContain("saved with the profile project.h1");

    expect(schedule(b, "project.h1").footer).toBe("Demand: H1 lab demand");
    expect(schedule(b, "nec-2023").footer).toBe("Demand: NEC 2023 Article 220");
    expect((read(b, "electrical.catalog", { kind: "demand_profiles" }) as unknown as { demand_profiles: { name: string; rules: string }[] }).demand_profiles).toEqual([expect.objectContaining({ name: "project.h1", rules: "H1 lab demand" })]);
  });

  it("follows the saved record: saving it again changes every schedule that names it", () => {
    const b = referenceBuilding();
    save(b, derived(0.5));
    const before = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" }).demand.demandVa;
    save(b, derived(1));
    const after = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" }).demand.demandVa;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeCloseTo(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" }).demand.demandVa, 6);
  });

  it("derives from another saved profile, and gives a profile sent with a read the saved ones to start from", () => {
    const b = referenceBuilding();
    save(b, derived(0.5));
    save(b, { type: "demand_profile", name: "project.h1-night", description: "", edition: "2023", profile: { id: "project.h1-night", label: "H1 night shift", version: "1", base: "project.h1", overrides: [{ line: "kitchen", rule: { kind: "factor", factor: 0.5 }, reason: "The kitchen is closed at night", by: "A. Engineer, PE" }] } });
    const night = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1-night" });
    const day = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" });
    expect(night.demand.demandVa).toBeLessThan(day.demand.demandVa);
    expect(schedule(b, "project.h1-night").footer).toBe("Demand: H1 night shift");
    const sent = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: { id: "trial", label: "Trial", version: "1", base: "project.h1", overrides: [] } });
    expect(sent.demand.demandVa).toBeCloseTo(day.demand.demandVa, 6);
  });

  it("refuses in words: an unknown name, a record that is not a profile, and a profile whose base is gone", () => {
    const b = referenceBuilding();
    expect(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "nope" })).toMatchObject({ refused: expect.stringContaining('No demand profile "nope" is saved in this model. Saved here: none yet') });
    // The command's own schema is the writer's check (the fixture commits past it).
    const problems = (entry: unknown) => { const r = commandSchema.safeParse({ type: "save_catalog_entry", entry }); return r.success ? "" : r.error.issues.map((i) => i.message).join("; "); };
    expect(problems(derived())).toBe("");
    expect(problems({ ...derived(), name: "other" })).toContain("name must be the profile's id");
    expect(problems({ type: "demand_profile", name: "w", description: "", edition: "2023", profile: { schema: 2, id: "w", label: "W", version: "1" } })).not.toBe("");
    expect(problems({ ...derived(), edition: "1999" })).not.toBe("");
    save(b, { ...derived(), profile: { ...derived().profile, base: "nec-1999" } });
    expect(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" })).toMatchObject({ refused: expect.stringContaining("nec-1999") });
    // The schedule says what is wrong and falls back to connected loads, never to another method.
    const footer = schedule(b, "project.h1").footer;
    expect(footer).toContain("H1 lab demand can't be used");
    expect(footer).toContain("Connected loads only");
  });

  it("uses the saved profile's edition for the same feeder fields as its base", () => {
    const b = referenceBuilding();
    save(b, derived());
    for (const field of ["wire_size", "material", "conductors"]) {
      const standard = fieldText(b.head.elements, "f-h1", field, { rules: "nec-2023" });
      expect(standard).not.toBe("");
      expect(fieldText(b.head.elements, "f-h1", field, { rules: "project.h1" })).toBe(standard);
    }
  });

  it("keeps a saved profile with invalid count facts from breaking panel schedules", () => {
    const b = referenceBuilding();
    const entry = { ...derived(), profile: { ...derived().profile, base: "nec-2023-dwelling-optional", overrides: [] }, facts: { laundry_circuits: 1.5 } };
    expect(commandSchema.safeParse({ type: "save_catalog_entry", entry }).success).toBe(true);
    save(b, entry);
    expect(read(b, "electrical.loads", { panel: "H1", profile: entry.name })).toMatchObject({ refused: expect.stringContaining("whole count") });
    const form = schedule(b, entry.name);
    expect(form.footer).toContain("whole count");
    expect(fieldText(b.head.elements, "h1", "rules", { rules: entry.name })).toContain("whole count");
    expect(form.footer).toContain("Connected loads only");
    // Keep the physical totals, never imply a rejected profile sized a feeder.
    expect(form.totals).toEqual(schedule(b, "").totals.filter((row) => row.label !== "TOTAL DEMAND LOAD" && row.label !== "AVAILABLE CAPACITY"));
    expect(form.summary).toBeNull();
    save(b, { ...entry, facts: { floor_area: 100, laundry_circuits: 1 } });
    const defaultOnly = schedule(b, entry.name);
    expect(defaultOnly.footer).toContain("saved profile default");
    expect(defaultOnly.totals.some((row) => row.label === "TOTAL DEMAND LOAD")).toBe(false);
    expect(read(b, "electrical.feeder_proposal", { panel: "H1", profile: entry.name })).toMatchObject({ refused: expect.stringContaining("saved profile default") });
    expect(read(b, "electrical.loads", { panel: "H1", profile: entry.name, facts: { floor_area: 70 } })).toMatchObject({ demand: { areaBasis: { source: "read", review: expect.stringContaining("what-if only") } } });
    expect(schedule(b, entry.name).footer).toContain("saved profile default");
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values: { "electrical.demand_floor_area_m2": 80 } } as never));
    expect(schedule(b, entry.name).footer).toContain("UNVERIFIED");
    expect(schedule(b, entry.name).footer).toContain("80 m² from manual entry");
  });

  it.each([
    { problem: "whole count", profile: { ...derived().profile, base: "nec-2023-dwelling-optional", overrides: [] }, facts: { laundry_circuits: 1.5 } },
    { problem: "overrides.0.by", profile: { ...derived().profile, overrides: [{ ...derived().profile.overrides[0]!, by: 2 }] } },
    { problem: "missing.base", profile: { ...derived().profile, base: "missing.base" } },
  ])("keeps horsepower-only motors in connected totals after a profile refusal ($problem)", ({ problem, ...change }) => {
    const b = referenceDistribution();
    save(b, { type: "connection_type", designator: "M.10", description: "Pump", connection: "Hardwired", comments: "", continuous: false, loadVa: 0, motorHp: 10, voltage: 480, poles: 3, loadClass: "motor" });
    b.place("pump", "mech3", { voltage: 480, connection_type: "M.10" }, "P-1");
    b.ok({ type: "create_service_link", linkId: "c-pump", sourceId: "h1", members: [{ elementId: "pump" }] });
    const entry = { ...derived(), ...change };
    save(b, entry);
    expect(read(b, "electrical.loads", { panel: "H1", profile: entry.name })).toMatchObject({ refused: expect.stringContaining(problem) });
    const connected = (rules: string) => fieldText(b.head.elements, "h1", "connected_va", { rules });
    const expected = connected("nec-2023");
    expect(Number(expected.replace(/,/g, ""))).toBeGreaterThan(0);
    const form = schedule(b, entry.name);
    expect(form.footer).toContain(problem);
    expect(form.footer).toContain("Connected loads only");
    expect(form.grid).toEqual(schedule(b, "nec-2023").grid);
    expect(connected(entry.name)).toBe(expected);
    expect(form.totals.find((t) => t.label === "TOTAL CONNECTED LOAD")).toEqual(schedule(b, "nec-2023").totals.find((t) => t.label === "TOTAL CONNECTED LOAD"));
  });

  it("refuses duplicate line overrides before the catalog or library copy can replace a working profile", () => {
    const entry = derived();
    const profile = { ...entry.profile, overrides: [...entry.profile.overrides, ...derived(1).profile.overrides] };
    const command = (candidate: typeof profile) => commandSchema.safeParse({ type: "save_catalog_entry", entry: { ...entry, profile: candidate } });
    expect(command(entry.profile).success).toBe(true);
    expect(command(profile).success).toBe(false);
    const item = { id: "firm:x", revision: 1, key: entry.name, name: "Firm copy", trade: "electrical", edition: "2023" };
    expect(demandProfileEntryFromLibrary({ ...item, profile: entry.profile })).toMatchObject({ name: entry.name });
    expect(demandProfileEntryFromLibrary({ ...item, profile })).toContain("lighting is overridden twice");
  });

  it("refuses a negative demand fact at save, from the command and from a library copy (#1098 review)", () => {
    const entry = { ...derived(), profile: { ...derived().profile, base: "nec-2023-dwelling-optional", overrides: [] }, facts: { floor_area: -10 } };
    const parsed = commandSchema.safeParse({ type: "save_catalog_entry", entry });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain("a demand fact can't be negative");
    expect(commandSchema.safeParse({ type: "save_catalog_entry", entry: { ...entry, facts: { floor_area: 0 } } }).success).toBe(true);
    expect(demandProfileEntryFromLibrary({ id: "firm:x", revision: 1, key: "project.h1", name: "Firm copy", trade: "electrical", edition: "2023", profile: entry.profile, facts: { floor_area: -10 } })).toMatch(/can't be saved: a demand fact can't be negative/);
  });

  it("keeps the refusal visible when a project profile shares the fallback id", () => {
    const b = referenceDistribution();
    const name = "connected-only";
    save(b, { ...derived(), name, profile: { ...derived().profile, id: name, base: "nec-2023-dwelling-optional", overrides: [] }, facts: { laundry_circuits: 1.5 } });
    expect(schedule(b, name).footer).toContain("whole count");
    expect(electricalNodeDisplayReport(b.head, "h1", name).refused).toContain("whole count");
    expect(schedule(b, "").footer).toContain("no code edition chosen");
  });

  it("does not activate a reserved project record through a catalog alias", () => {
    const b = referenceBuilding();
    const name = "nec-2023-hospital";
    saveOld(b, { ...derived(), name, profile: { ...derived().profile, id: name } });
    const alias = name.toUpperCase();
    expect(read(b, "electrical.loads", { panel: "H1", profile: alias })).toMatchObject({ refused: expect.stringContaining("registered") });
    expect(schedule(b, name).footer).toContain("hospital lighting");
    expect(schedule(b, alias).footer).toContain("Connected loads only");
    expect(fieldText(b.head.elements, "h1", "rules", { rules: alias })).toBe(fieldText(b.head.elements, "h1", "rules", {}));
  });

  it("refuses ambiguous saved names and keeps registered bases intact for derived profiles", () => {
    const b = referenceBuilding();
    const base = "nec-2023-hospital";
    const input = { panel: "H1", nec_edition: "2023" };
    const hospital = read(b, "electrical.loads", { ...input, occupancy: "hospital" });
    saveOld(b, { ...derived(), name: base, profile: { ...derived(0.2).profile, id: base } });
    for (const id of ["electrical.loads", "electrical.check", "electrical.feeder_proposal"]) {
      expect(read(b, id, { ...input, profile: base })).toMatchObject({ refused: expect.stringContaining("registered") });
    }
    save(b, { ...derived(), profile: { ...derived().profile, base, overrides: [] } });
    const child = read(b, "electrical.loads", { ...input, profile: "project.h1" });
    expect(child.demand.demandVa).toBeCloseTo(hospital.demand.demandVa, 6);
    expect(schedule(b, "project.h1").totals).toEqual(schedule(b, base).totals);
  });

  it("a registered rule set keeps its id: a record named like one doesn't replace it", () => {
    const b = referenceBuilding();
    saveOld(b, { ...derived(), name: "nec-2023-hospital", profile: { ...derived().profile, id: "nec-2023-hospital" } });
    expect(schedule(b, "nec-2023-hospital").footer).toBe("Demand: NEC 2023 Article 220 (hospital lighting)");
    expect(registeredElectricalRules(b.head).filter((r) => r.id === "nec-2023-hospital")).toHaveLength(1);
  });

  it("refuses to save a record under a registered id in any spelling, and never uses one an older model holds (#1098 review)", () => {
    const b = referenceBuilding();
    for (const name of ["nec-2023", "NEC-2023", "Nec-2023-Hospital"]) {
      const parsed = commandSchema.safeParse({ type: "save_catalog_entry", entry: { ...derived(), name, profile: { ...derived().profile, id: name } } });
      expect(parsed.success ? "" : parsed.error.issues.map((i) => i.message).join("; ")).toContain("registered rule set");
    }
    const library = demandProfileEntryFromLibrary({ id: "firm:x", revision: 1, key: "NEC-2023", name: "Firm copy", trade: "electrical", edition: "2023", profile: { ...derived().profile, id: "NEC-2023" } });
    expect(library).toEqual(expect.stringContaining("registered rule set"));
    // Already saved in an older model: the model loads, the record is never used and nothing prints its label with another number.
    saveOld(b, { ...derived(0.2), name: "NEC-2023", profile: { ...derived(0.2).profile, id: "NEC-2023", label: "NEC 2023 Article 220" } });
    expect(registeredElectricalRules(b.head).map((r) => r.id)).not.toContain("NEC-2023");
    expect(schedule(b, "NEC-2023").footer).toContain("Connected loads only");
    expect(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "NEC-2023" })).toMatchObject({ refused: expect.stringContaining("registered") });
    const catalog = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.catalog")!.run(b.head, { kind: "demand_profiles" }) as { demand_profiles: { name: string; rules: string }[] };
    expect(catalog.demand_profiles.find((p) => p.name === "NEC-2023")?.rules).toContain("registered rule set");
  });

  it("saves the same record from the kit as the add-on's library copy (#1098 review)", () => {
    const item = { id: "firm:demand:benches", revision: 3, contentHash: "sha256:" + "0".repeat(64), key: "firm.benches", name: "Firm benches", description: "Bench receptacles (made-up firm decision)", trade: "electrical", edition: "2023", profile: { ...derived().profile, id: "firm.benches" }, facts: { floor_area: 10 } };
    const sent: Array<{ type: string; entry?: unknown }> = [];
    const ctx = { edit: (c: { type: string; entry?: unknown }) => void sent.push(c) } as unknown as Parameters<typeof electrical.applyLibraryDemandProfile>[0];
    expect(electrical.applyLibraryDemandProfile(ctx, item as never)).toBe("firm.benches");
    const fromKit = commandSchema.safeParse(sent[0]);
    expect(fromKit.success).toBe(true);
    expect((fromKit.data as { entry: unknown }).entry).toEqual(demandProfileEntryFromLibrary(item));
  });

  it("says a registered rule set named as a profile is one, and how to ask for it (#1098 QC)", () => {
    const b = referenceBuilding();
    for (const id of ["nec-2023-hospital", "NEC-2023"]) {
      const refused = read(b, "electrical.loads", { panel: "H1", profile: id }).refused;
      expect(refused).toContain(`"${id}" is a registered rule set, not a profile saved in this model`);
      expect(refused).toContain("`occupancy` or `method`");
      expect(refused).not.toContain("No demand profile");
    }
    expect(read(b, "electrical.loads", { panel: "H1", profile: "project.nothing" }).refused).toContain('No demand profile "project.nothing" is saved');
  });

  it("refuses an inline profile under a registered id (#1098 review)", () => {
    const b = referenceBuilding();
    for (const id of ["nec-2023", "NEC-2023"]) {
      const out = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: { ...derived().profile, id } });
      expect(out.refused).toContain("registered rule set");
    }
  });

  it("reads a saved profile by name under the edition saved with it, and says so (#1098 review)", () => {
    const b = referenceBuilding();
    save(b, { ...derived(), edition: "2020", profile: { ...derived().profile, base: "nec-2020" } });
    const byName = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", profile: "project.h1" });
    expect(byName.refused).toBeUndefined();
    expect(byName.codeNote ?? JSON.stringify(byName)).toContain("NEC 2020 is the edition saved with the profile project.h1, so it is used instead of NEC 2023");
    const printed = schedule(b, "project.h1").totals.find((t) => t.label === "TOTAL DEMAND LOAD")!.value;
    expect(printed).toContain((byName.demand.demandVa / 1000).toFixed(2));
  });
});

describe("a panel that names its own demand profile", () => {
  type Out = { refused?: string; rules: { id: string; label: string }; demand: { demandVa: number; notes: string[] }; override?: { profile: string; reason: string | null; used: boolean } };
  const read = (b: Building, id: string, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(b.head, input) as Out;
  const schedule = (b: Building, rules = "nec-2023") => evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules });
  // The bare fixture commits as an older peer; element values need a current one.
  const set = (b: Building, values: Record<string, string | null>) => withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values } as never));
  const saved = {
    type: "demand_profile",
    name: "project.h1",
    description: "",
    edition: "2023",
    profile: { id: "project.h1", label: "H1 lab demand", version: "1", base: "nec-2023", overrides: [{ line: "lighting", rule: { kind: "factor", factor: 0.5 }, reason: "Metered diversity", by: "A. Engineer, PE" }] },
  };

  it("keeps inventory evidence across reload without offering sizing (#1330)", () => {
    const b = referenceBuilding();
    const profile = { ...saved.profile, inventoryOnly: true };
    b.ok({ type: "save_catalog_entry", entry: { ...saved, profile } } as never);
    set(b, { "electrical.demand_profile": profile.id, "electrical.demand_profile_reason": "Survey pending" });
    b.head = JSON.parse(JSON.stringify(b.head));
    const args = { panel: "H1", nec_edition: "2023" };
    const result = read(b, "electrical.loads", args);
    expect(result).toMatchObject({
      sizingA: null,
      demand: { minimumDeviceA: null, sizingVa: null, sizingHold: { code: "inventory_only", profile: profile.id } },
      capacity: { limitA: null, headroomA: null, loadA: null },
    });
    expect(result.demand.demandVa).toBeGreaterThan(0);
    expect(result.demand.notes).toContain("Set on H1: Survey pending");
    expect(JSON.stringify(result.demand)).toContain("Metered diversity");
    expect(read(b, "electrical.feeder_proposal", args)).toMatchObject({ refused: expect.stringContaining("Inventory only"), sizingHold: { code: "inventory_only" } });
    expect(fieldText(b.head.elements, "h1", "demand_va", { rules: "nec-2023" })).toBe("");
    const form = schedule(b);
    expect(form.footer).toContain("Inventory only");
    expect(form.totals.map(t => t.label)).toContain("INVENTORY SUBTOTAL");
    expect(form.totals.map(t => t.label)).not.toContain("AVAILABLE CAPACITY");
    expect(read(b, "electrical.check", { nec_edition: "2023" })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ says: expect.stringContaining("Inventory only") })]) });
    set(b, { "electrical.demand_profile": null, "electrical.demand_profile_reason": null });
    expect(read(b, "electrical.feeder_proposal", args)).toHaveProperty("entry");
  });

  it.each(["h1", "mdp"])("withholds sizing across the supply path when %s holds the inventory (#1330)", (source) => {
    const b = referenceBuilding();
    b.place("separate", "panel480", { panel_name: "Separate" });
    b.place("unit", "mech3", { voltage: 480, load_va: 3000 });
    b.ok({ type: "create_service_link", linkId: "separate-load", sourceId: "separate", members: [{ elementId: "unit" }], electrical: { ratingA: 20 } });
    const entry = { ...saved, profile: { ...saved.profile, inventoryOnly: true } };
    b.ok({ type: "save_catalog_entry", entry } as never);
    const report = (id: string) => electricalNodeDisplayReport(b.head, id, "nec-2023").report!;
    const before = report("mdp").demand.demandVa;
    const separate = report("separate");
    expect(separate.demand.minimumDeviceA).toBeGreaterThan(0);
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: [source], values: { "electrical.demand_profile": saved.name, "electrical.demand_profile_reason": "Survey pending" } } as never));
    for (const panel of ["H1", "MDP", "L1"]) {
      expect(report(panel.toLowerCase())).toMatchObject({ sizingA: null, capacity: { headroomA: null }, demand: { minimumDeviceA: null } });
      expect(read(b, "electrical.feeder_proposal", { panel, nec_edition: "2023", method: "standard" })).toMatchObject({ sizingHold: { code: "inventory_only" } });
    }
    expect(report("separate")).toEqual(separate);
    if (source === "h1") expect(report("mdp").demand.demandVa).toBe(before);
    b.ok({ type: "save_catalog_entry", entry: saved } as never);
    expect(report("mdp").sizingA).toBeGreaterThan(0);
    expect(report("l1").capacity.headroomA).not.toBeNull();
    b.ok({ type: "save_catalog_entry", entry } as never);
    expect(report("l1").capacity.headroomA).toBeNull();
    expect(report("mdp").sizingA).toBeNull();
  });

  it("holds whole profiles without rounding real loads down across a rating (#1330)", () => {
    const base = { ...necDemandProfile(necEdition("2020")), id: "test.whole", verification: { status: "unverified" as const, note: "Test fixture" } };
    const run = (inventoryOnly: boolean, total: number) => profileElectricalRules("2020", { ...base, inventoryOnly }).demand({
      node: "Allowance panel", system: { lineToLine: 480, lineToNeutral: 277, phases: 3, wires: 4 },
      loads: [{ label: "Estimates", loadClass: "other", quantity: 12, continuous: false, va: total / 12 }],
    });
    const hold = run(true, 166276.88);
    expect(hold.connectedVa).toBeCloseTo(166276.88, 6);
    expect(hold).toMatchObject({ sizingVa: null, minimumDeviceA: null });
    expect(run(false, 166276.88).minimumDeviceA).toBe(225);
    expect(run(false, 167000).minimumDeviceA).toBe(225);
    expect(run(false, 166000).minimumDeviceA).toBe(200);
  });

  it("keeps the branch warning when the panel demand cannot be calculated", () => {
    const b = referenceDistribution();
    b.place("unit", "mech3", { voltage: 480, load_va: 240_000 }, "Unit");
    b.ok({ type: "create_service_link", linkId: "c-unit", sourceId: "h1", members: [{ elementId: "unit" }], electrical: { ratingA: 20 } });
    const panel = () => electricalNodeDisplayReport(b.head, "h1", "nec-2023");
    expect(panel().report?.findings.map((f) => f.kind)).toEqual(expect.arrayContaining(["overloaded", "circuit_overloaded"]));
    set(b, { "electrical.demand_profile": "nec-2023-dwelling-optional", "electrical.demand_profile_reason": "Test", "electrical.demand_facts": "floor_area=200; small_appliance_circuits=0.5; laundry_circuits=1" });
    const rejected = panel();
    expect(rejected.refused).toContain("whole count");
    expect(read(b, "electrical.check", { nec_edition: "2023" })).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ says: expect.stringContaining("whole count") }),
        expect.objectContaining({ severity: "warning", elementIds: ["c-unit"] }),
      ]),
    });
    expect(rejected.report?.findings.map((f) => f.kind)).toContain("circuit_overloaded");
    expect(rejected.report?.findings.map((f) => f.kind)).not.toContain("overloaded");
  });

  it("uses the panel's edition for horsepower-only circuit rows and fields when the schedule names none", () => {
    const b = referenceDistribution();
    b.ok({ type: "save_catalog_entry", entry: { type: "connection_type", designator: "M.10", description: "Pump", connection: "Hardwired", comments: "", continuous: false, loadVa: 0, motorHp: 10, voltage: 480, poles: 3, loadClass: "motor" } } as never);
    b.place("pump", "mech3", { voltage: 480, connection_type: "M.10" }, "P-1");
    b.ok({ type: "create_service_link", linkId: "c-pump", sourceId: "h1", members: [{ elementId: "pump" }], electrical: { ratingA: 20 } });
    const baseline = schedule(b);
    expect(baseline.grid).not.toEqual(schedule(b, "").grid);
    const field = (key: string, rules: string) => fieldText(b.head.elements, "c-pump", key, { rules });
    const load = field("load_va", "nec-2023");
    const wire = field("wire_size", "nec-2023");
    expect(Number(load.replace(/,/g, ""))).toBeGreaterThan(0);
    expect(wire).not.toBe("");
    set(b, { "electrical.demand_profile": "nec-2023", "electrical.demand_profile_reason": "Test" });
    const inherited = schedule(b, "");
    expect(inherited.totals.find((row) => row.label === "TOTAL CONNECTED LOAD")).toEqual(baseline.totals.find((row) => row.label === "TOTAL CONNECTED LOAD"));
    expect(inherited.grid).toEqual(baseline.grid);
    expect(field("load_va", "")).toBe(load);
    expect(field("wire_size", "")).toBe(wire);
  });

  it("prints the reason and connected load but refuses to size from an unavailable base", () => {
    const b = referenceBuilding();
    const baseline = schedule(b);
    b.ok({ type: "save_catalog_entry", entry: { ...saved, profile: { ...saved.profile, base: "missing.base" } } } as never);
    set(b, { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Lab benches are metered" });
    for (const choice of [{ profile: "project.h1" }, {}]) {
      const input = { panel: "H1", nec_edition: "2023", ...choice };
      expect(read(b, "electrical.feeder_proposal", input)).toMatchObject({ refused: expect.stringContaining("missing.base") });
      expect(read(b, "electrical.loads", input)).toMatchObject({ refused: expect.stringContaining("missing.base") });
    }
    expect(read(b, "electrical.feeder_proposal", { panel: "H1", nec_edition: "2023", method: "standard" })).toMatchObject({ rules: { id: "nec-2023" } });
    const form = schedule(b);
    const editor = electricalNodeDisplayReport(b.head, "h1", new ElectricalLoadEngine(necElectricalRules("2023")));
    expect(editor.override?.used).toBe(false);
    const reason = electricalEngineForNode("nec-2023", b.head, "h1").engine.rules.unavailableReason;
    expect(reason).toContain("missing.base");
    expect(editor.refused).toBe(reason);
    expect(editor.report?.rules.unavailableReason).toBe(reason);
    expect(fieldText(b.head.elements, "h1", "demand_va", { rules: "nec-2023" })).toBe("");
    expect(form.footer).toContain("missing.base");
    expect(form.footer).toContain("Lab benches are metered");
    expect(form.totals.find((row) => row.label === "TOTAL CONNECTED LOAD")).toEqual(baseline.totals.find((row) => row.label === "TOTAL CONNECTED LOAD"));
    expect(form.totals.some((row) => row.label === "TOTAL DEMAND LOAD")).toBe(false);
  });

  it("never treats an unavailable upstream calculation as spare capacity", () => {
    const b = referenceBuilding();
    const ordinary = electricalNodeDisplayReport(b.head, "h1");
    expect(ordinary.report?.rules.placeholder).toBe(true);
    expect(ordinary.refused).toBeNull();
    b.ok({ type: "save_catalog_entry", entry: { ...saved, profile: { ...saved.profile, base: "missing.base" } } } as never);
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["mdp"], values: { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Test" } } as never));
    const downstream = electricalNodeDisplayReport(b.head, "h1", "nec-2023");
    expect(downstream.refused).toContain("Upstream MDP");
    expect(downstream.report?.connectedVa).toBe(ordinary.report?.connectedVa);
    expect(schedule(b).totals.some((row) => row.label === "AVAILABLE CAPACITY")).toBe(false);
    expect(read(b, "electrical.feeder_proposal", { panel: "H1", nec_edition: "2023" })).toMatchObject({ refused: expect.stringContaining("missing.base") });
  });

  it("redraws a block when a profile it or its node names is saved later (#1098 review)", () => {
    const b = referenceBuilding();
    set(b, { "electrical.demand_profile": "project.node-later", "electrical.demand_profile_reason": "Test" });
    const block = renderFieldBlock(b.head, { template: "{demand_va}", subjectId: asElementId("h1") }, { rules: "project.block-later" });
    expect(block.dependsOn).toEqual(expect.arrayContaining([catalogElementId("demand_profile", "project.node-later"), catalogElementId("demand_profile", "project.block-later")]));
    expect(block.dependsOn).not.toContain(catalogElementId("demand_profile", "nec-2023"));
  });

  it("says a refusal once, names nodes by their mark, and reuses the refused engine (#1098 review)", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: { ...saved, profile: { ...saved.profile, base: "missing.base" } } } as never);
    // The schedule's own rules are refused and so is everything upstream: one refusal, no element id.
    const footer = schedule(b, "project.h1").footer;
    expect(footer.split("can't be used").length - 1).toBe(1);
    expect(footer.split("Connected loads only").length - 1).toBe(1);
    expect(footer).not.toMatch(/Upstream mdp/);
    // A node whose own rules hold, under a refused upstream: the upstream is named by its mark, and the fallback engine is kept.
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["mdp"], values: { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Test" } } as never));
    const first = electricalNodeDisplayReport(b.head, "h1", "nec-2023");
    const again = electricalNodeDisplayReport(b.head, "h1", "nec-2023");
    expect(first.refused).toContain("Upstream MDP");
    expect(again.report?.rules).toBe(first.report?.rules);
  });

  it("keeps a rejected registered method printable until its panel facts are corrected", () => {
    const b = referenceBuilding();
    const baseline = schedule(b);
    const facts = (count: number) => `floor_area=200; small_appliance_circuits=${count}; laundry_circuits=1`;
    set(b, { "electrical.demand_profile": "nec-2023-dwelling-optional", "electrical.demand_profile_reason": "Test", "electrical.demand_facts": facts(0.5) });
    const form = schedule(b);
    expect(form.footer).toContain("whole count");
    expect(form.grid).toEqual(baseline.grid);
    const tag = () => fieldText(b.head.elements, "h1", "rules", { rules: "nec-2023" });
    expect(tag()).toContain("whole count");
    expect(electricalNodeDisplayReport(b.head, "h1", "nec-2023").override?.used).toBe(false);
    expect(read(b, "electrical.check", { nec_edition: "2023" })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ says: expect.stringContaining("whole count") })]) });
    expect(read(b, "electrical.feeder_proposal", { panel: "H1", nec_edition: "2023" })).toMatchObject({ refused: expect.stringContaining("whole count") });
    set(b, { "electrical.demand_facts": facts(2) });
    expect(schedule(b).footer).toContain("UNVERIFIED");
    expect(tag()).not.toContain("whole count");
    expect(electricalNodeDisplayReport(b.head, "h1", "nec-2023").override?.used).toBe(true);
    expect(tag()).toContain("UNVERIFIED");
  });

  it("is calculated under it on the schedule and in the reads, and the reason prints", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: saved } as never);
    const standard = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });
    expect(schedule(b).footer).toBe("Demand: NEC 2023 Article 220");

    set(b, { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Lab benches are metered" });
    // The schedule still stores nec-2023; the panel's own choice wins and says why.
    expect(schedule(b).footer).toBe("Demand: H1 lab demand. Set on H1: Lab benches are metered");
    const own = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });
    expect(own.rules.id).toBe("project.h1");
    expect(own.demand.demandVa).toBeLessThan(standard.demand.demandVa);
    expect(own.demand.notes).toContain("Set on H1: Lab benches are metered");
    expect(own.override).toEqual({ profile: "project.h1", reason: "Lab benches are metered", used: true });
    expect(read(b, "electrical.feeder_proposal", { panel: "H1", nec_edition: "2023" })).toMatchObject({ rules: { id: "project.h1" }, override: { used: true } });

    // A read that names its own method is worked as asked.
    const asked = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023", occupancy: "hospital" });
    expect(asked.rules.id).toBe("nec-2023-hospital");
    expect(asked.override).toBeUndefined();

    // A registered rule set can be named the same way.
    set(b, { "electrical.demand_profile": "nec-2023-hospital" });
    expect(schedule(b).footer).toBe("Demand: NEC 2023 Article 220 (hospital lighting). Set on H1: Lab benches are metered");

    // Clearing the value returns the panel to the schedule's rules.
    set(b, { "electrical.demand_profile": null, "electrical.demand_profile_reason": null });
    expect(schedule(b).footer).toBe("Demand: NEC 2023 Article 220");
    expect(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" }).demand.demandVa).toBeCloseTo(standard.demand.demandVa, 6);
  });

  it("is not used without a reason, or when the model has no such profile, and says so", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: saved } as never);
    const standard = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });

    set(b, { "electrical.demand_profile": "project.h1" });
    expect(schedule(b).footer).toBe("Demand: NEC 2023 Article 220. H1 names demand profile project.h1 without a reason, so it is not used. Give the reason on H1 (electrical.demand_profile_reason).");
    const noReason = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });
    expect(noReason.rules.id).toBe("nec-2023");
    expect(noReason.demand.demandVa).toBeCloseTo(standard.demand.demandVa, 6);
    expect(noReason.override).toEqual({ profile: "project.h1", reason: null, used: false });

    set(b, { "electrical.demand_profile": "project.gone", "electrical.demand_profile_reason": "why" });
    expect(schedule(b).footer).toContain("H1 names demand profile project.gone, which is not registered or saved in this model, so it is not used.");
    expect(read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" }).rules.id).toBe("nec-2023");
  });

  it("keeps the upstream board's spare capacity its own under a heavy override, and one figure for the node everywhere (#1098 review)", () => {
    const b = referenceBuilding();
    // Made up for the test: a firm's allowance, not a code value. It makes H1's demand far heavier than the standard method's.
    const cite = [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made-up figure", detail: "test allowance" }];
    const heavy = {
      schema: 2,
      id: "project.h1-heavy",
      label: "H1 with a test allowance",
      version: "1",
      verification: { status: "firm", note: "Made up for the test. Not a code value." },
      loadUnit: { kind: "power_apparent", unit: "VA" },
      continuous: { factor: 1, classes: [] },
      fixedLoads: [{ key: "allowance", class: "other", label: "Test allowance", value: 150_000, cite }],
      lines: [{ key: "all", label: "All loads", classes: ["lighting", "receptacle", "kitchen", "motor", "hvac", "heating", "cooling", "other"], rule: { kind: "full" }, cite }],
      unlisted: { rule: "full", key: "unlisted", label: "Unlisted", cite },
    };
    b.ok({ type: "save_catalog_entry", entry: { type: "demand_profile", name: heavy.id, description: "", edition: "2023", profile: heavy } } as never);
    const upstreamLimit = (id: string) => electricalNodeDisplayReport(b.head, id, "nec-2023").report!.capacity.limits.find((l) => l.kind === "upstream");
    const mdpBefore = electricalNodeDisplayReport(b.head, "mdp", "nec-2023").report!;
    const siblingBefore = upstreamLimit("t1");
    expect(siblingBefore).toBeDefined();
    const standardH1 = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" }).demand.demandVa;

    set(b, { "electrical.demand_profile": heavy.id, "electrical.demand_profile_reason": "Test allowance for a future tenant" });
    const h1 = electricalNodeDisplayReport(b.head, "h1", "nec-2023");
    expect(h1.override?.used).toBe(true);
    expect(h1.report!.demand.demandVa).toBeGreaterThan(standardH1 + 100_000);

    // The board upstream is worked under its own rules: its independent report, the sibling's view of it and H1's view of it agree.
    const mdp = electricalNodeDisplayReport(b.head, "mdp", "nec-2023").report!;
    expect(mdp.rules.id).toBe("nec-2023");
    expect(mdp.demand.sizingVa).toBeCloseTo(mdpBefore.demand.sizingVa!, 6);
    expect(mdp.capacity.limitA).toBe(mdpBefore.capacity.limitA);
    const spareText = upstreamLimit("t1")!.description;
    expect(spareText).toBe(siblingBefore!.description);
    expect(upstreamLimit("h1")!.description).toBe(spareText);
    const upPer = mdp.connectedVa / mdp.connectedA;
    const leftVa = mdp.capacity.limitA! * upPer - mdp.demand.sizingVa!;
    expect(upstreamLimit("h1")!.amps).toBeCloseTo((h1.report!.demand.sizingVa! + leftVa) / (h1.report!.connectedVa / h1.report!.connectedA), 6);

    // H1 itself: the editor's helper, the printed schedule and the script read give the same figures.
    const loads = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" }) as Out & { capacity: { limitedBy: { amps: number } | null } };
    expect(loads.rules.id).toBe(heavy.id);
    expect(loads.demand.demandVa).toBeCloseTo(h1.report!.demand.demandVa, 6);
    expect(loads.capacity.limitedBy?.amps).toBeCloseTo(h1.report!.capacity.limitedBy!.amps, 6);
    const totals = schedule(b).totals;
    expect(totals.find((row) => row.label === "TOTAL DEMAND LOAD")!.value).toContain(`${(h1.report!.demand.demandVa / 1000).toFixed(2)} kVA`);
    expect(totals.find((row) => row.label === "AVAILABLE CAPACITY")!.value).toContain(h1.report!.capacity.limitedBy!.description);
  });

  it("is the panel's alone: the board upstream keeps its own rules", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: saved } as never);
    const up = b.head.elements;
    const feeder = Object.values(up).find((el) => el.kind === "service_link" && el.role === "feeder" && el.members.some((m) => m.elementId === "h1")) as { source: { elementId: string } } | undefined;
    expect(feeder).toBeDefined();
    const before = evaluateFormSchedule(b.head, { kind: "switchboard", elementId: feeder!.source.elementId, template: builtinFormTemplate("switchboard"), rules: "nec-2023" });
    set(b, { "electrical.demand_profile": "project.h1", "electrical.demand_profile_reason": "Lab benches are metered" });
    const after = evaluateFormSchedule(b.head, { kind: "switchboard", elementId: feeder!.source.elementId, template: builtinFormTemplate("switchboard"), rules: "nec-2023" });
    expect(after.footer).toBe(before.footer);
    expect(after.totals).toEqual(before.totals);
  });
});

describe("a panel that gives its own demand facts", () => {
  type Out = { refused?: string; rules: { id: string }; demand: { demandVa: number; connectedVa: number; notes: string[] } };
  const read = (b: Building, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(b.head, input) as Out;
  const set = (b: Building, values: Record<string, string | null>) => withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values } as never));
  const BY_AREA = {
    type: "demand_profile",
    name: "project.by-area",
    description: "",
    edition: "2023",
    facts: { floor_area: 100 },
    profile: {
      schema: 2,
      id: "project.by-area",
      label: "Demand by floor area",
      version: "1",
      verification: { status: "firm", note: "Made up for the test. Not a code value." },
      loadUnit: { kind: "power_apparent", unit: "VA" },
      continuous: { factor: 1.25, classes: [] },
      facts: [{ name: "floor_area", label: "Floor area served", kind: "area", unit: "m2" }],
      lines: [{ key: "all", label: "All loads", classes: ["lighting", "receptacle", "kitchen", "motor", "hvac", "heating", "cooling", "other"], rule: { kind: "formula", expression: "{fact.floor_area} * 10 VA/m2" }, cite: [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made up", detail: "10 VA per square metre" }] }],
      unlisted: { rule: "refuse", key: "unlisted", label: "Unlisted", cite: [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made up", detail: "every class is on a line" }] },
    },
  };

  it("nearest wins: the read's facts, then the panel's, then the ones saved with the profile", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: BY_AREA } as never);
    const saved = read(b, { panel: "H1", profile: "project.by-area" });
    expect(saved.demand.demandVa).toBeCloseTo(1000, 6);
    expect(saved.demand).toMatchObject({ areaBasis: { source: "profile", review: expect.stringContaining("default only") } });
    expect(evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "project.by-area" }).footer).toContain("saved profile (default only");

    set(b, { "electrical.demand_facts": "floor_area = 250" });
    const own = read(b, { panel: "H1", profile: "project.by-area" });
    expect(own.demand.demandVa).toBeCloseTo(2500, 6);
    expect(own.demand.notes).toContain("Floor area served: 250 m2 (set on H1).");

    const given = read(b, { panel: "H1", profile: "project.by-area", facts: { floor_area: 40 } });
    expect(given.demand.demandVa).toBeCloseTo(400, 6);
    expect(given.demand.notes).toContain("Floor area served: 40 m2.");

    // The schedule, through the same engine, follows the panel's facts too.
    const printed = evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "project.by-area" });
    expect(printed.totals.find((t) => t.label === "TOTAL DEMAND LOAD")!.value).toContain("2.50 kVA");
    expect(printed.footer).toContain("250 m² from panel facts");
  });

  it("notes a fact the profile doesn't read, and refuses one it reads that can't be read (#1098 review)", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: BY_AREA } as never);
    // Facts the profile doesn't declare, readable or not, stay notes.
    set(b, { "electrical.demand_facts": "floor_area=250; bedrooms=3; garage=many" });
    const out = read(b, { panel: "H1", profile: "project.by-area" });
    expect(out.demand.demandVa).toBeCloseTo(2500, 6);
    expect(out.demand.notes).toEqual(expect.arrayContaining(["H1 gives bedrooms, which Demand by floor area doesn't read.", "H1's demand facts: \"garage=many\" is not name=number, so it is not used."]));
    // A declared fact given twice, or a piece with no name a profile that reads facts could be missing, refuses the method in words.
    for (const [facts, says] of [["floor_area=250; floor_area=9", "floor_area is given twice"], ["floor_area=250; about 12", "\"about 12\" is not name=number"]] as const) {
      set(b, { "electrical.demand_facts": facts });
      expect(read(b, { panel: "H1", profile: "project.by-area" }).refused).toContain(`H1's demand facts can't be read: ${says}`);
    }
    // Rules that read no facts are unchanged by them.
    const standard = read(b, { panel: "H1", nec_edition: "2023" });
    set(b, { "electrical.demand_facts": null });
    expect(read(b, { panel: "H1", nec_edition: "2023" }).demand.demandVa).toBeCloseTo(standard.demand.demandVa, 6);
  });

  it("refuses a fact given with the read that its method doesn't read, by name", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: BY_AREA } as never);
    // Dropped in silence, the misspelled area would leave the saved 100 m2 in its place.
    expect(read(b, { panel: "H1", profile: "project.by-area", facts: { flor_area: 40 } }).refused)
      .toBe("Demand by floor area doesn't read flor_area. It reads floor_area.");
    expect(read(b, { panel: "H1", nec_edition: "2023", method: "dwelling_optional", facts: { floor_area: 100, laundry_circuit: 2, bedrooms: 3 } }).refused)
      .toMatch(/doesn't read laundry_circuit, bedrooms\. It reads .*\bfloor_area\b.*\blaundry_circuits\b/);
    expect(read(b, { panel: "H1", nec_edition: "2023", profile: { id: "y", label: "Y", version: "1", base: "nec-2023", overrides: [] }, facts: { floor_area: 40 } }).refused)
      .toBe("Y doesn't read floor_area. It reads no facts.");
  });

  it("notes a fact saved with the profile that the profile doesn't read", () => {
    const b = referenceBuilding();
    b.ok({ type: "save_catalog_entry", entry: { ...BY_AREA, facts: { floor_area: 100, bedrooms: 3 } } } as never);
    const out = read(b, { panel: "H1", profile: "project.by-area" });
    expect(out.demand.demandVa).toBeCloseTo(1000, 6);
    expect(out.demand.notes).toContain("bedrooms is saved with Demand by floor area, which doesn't read it.");
  });

  it("prints connected loads and the reason when a fact the panel's profile reads is malformed (#1098 review)", () => {
    const b = referenceBuilding();
    set(b, { "electrical.demand_profile": "nec-2023-dwelling-optional", "electrical.demand_profile_reason": "Synthetic test", "electrical.demand_facts": "floor_area=200; small_appliance_circuits=2; laundry_circuits=1" });
    const good = evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
    set(b, { "electrical.demand_facts": "floor_area=200; small_appliance_circuits=2; laundry_circuits=abc" });
    const bad = evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
    expect(bad.footer).toContain("H1's demand facts can't be read: \"laundry_circuits=abc\" is not name=number");
    expect(bad.footer).toContain("Connected loads only");
    expect(bad.totals).not.toEqual(good.totals);
    const loads = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(b.head, { panel: "H1", nec_edition: "2023" }) as { refused?: string };
    expect(loads.refused).toContain("laundry_circuits=abc");
    const check = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.check")!.run(b.head, { nec_edition: "2023" }) as { items: { says: string }[] };
    expect(check.items.map((i) => i.says).join(" ")).toContain("laundry_circuits=abc");
  });

  it("feeds the registered optional dwelling method from the panel", () => {
    const b = referenceBuilding();
    const without = read(b, { panel: "H1", nec_edition: "2023", method: "dwelling_optional" });
    set(b, { "electrical.demand_facts": "floor_area=200; small_appliance_circuits=2; laundry_circuits=1" });
    const withFacts = read(b, { panel: "H1", nec_edition: "2023", method: "dwelling_optional" });
    expect(withFacts.rules.id).toBe("nec-2023-dwelling-optional");
    expect(withFacts.demand.notes.join(" ")).toContain("(set on H1)");
    expect(without.refused).toContain("positive floor_area");
    expect(withFacts.demand.connectedVa).toBe(69_100);
  });
});

describe("area served by a panel", () => {
  const id = asElementId;
  const set = (b: Building, values: Record<string, string | number | null>) => withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values } as never));
  const select = (b: Building) => set(b, { "electrical.demand_profile": "nec-2023-dwelling-optional", "electrical.demand_profile_reason": "Synthetic test" });
  const read = (b: Building, name: string, more: Record<string, unknown> = {}) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === name)!.run(b.head, { panel: "H1", nec_edition: "2023", ...more });
  const report = (b: Building) => electricalNodeDisplayReport(b.head, "h1", "nec-2023");
  const form = (b: Building) => evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
  const warnings = (b: Building) => {
    const lint = new LintEngine(ELECTRICAL_LINT_RULES.filter((r) => r.id === "electrical.demand_area_review"));
    lint.build(b.head, []);
    return lint.check({ config: DEFAULT_LINT_CONFIG }).map((item) => item.message);
  };
  const assign = (b: Building, width: number, category?: string) => {
    const base = { version: 1, authoredRev: {} };
    const unit: BimElement = { ...base, kind: "zone", id: id("unit"), name: "A", purpose: "electrical_load_region", spaceIds: [id("k")] };
    const k: BimElement = {
      ...base, id: id("k"), kind: "space", origin: { kind: "drawn" }, levelId: id("lvl-1"), number: "1", name: "Kitchen",
      ...(category ? { use: { libraryId: "test", useId: category } } : {}),
      bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: 0, y: 4000 }] },
    };
    b.head = { ...b.head, elements: { ...b.head.elements, unit: b.head.elements.unit ?? unit, k } };
  };

  it("exposes the two fields and requires a positive area, while retaining physical load", () => {
    const parameters = ELECTRICAL_NODE_DEMAND_PARAMETER_SET.parameters;
    expect(parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "electrical.demand_floor_area_m2", kind: "area", unit: "m2", valueType: "quantity" }),
      expect.objectContaining({ key: "electrical.demand_area_zone", valueType: "text" }),
    ]));
    const b = referenceBuilding();
    expect(warnings(b)).toEqual([]);
    select(b);
    for (const area of [null, 0, -1]) {
      if (area !== null) set(b, { "electrical.demand_floor_area_m2": area });
      expect(read(b, "electrical.feeder_proposal")).toMatchObject({ refused: expect.stringContaining("floor_area") });
      expect(report(b).report?.connectedVa).toBe(60_500);
      expect(form(b).totals.some((r) => r.label === "TOTAL DEMAND LOAD")).toBe(false);
      expect(warnings(b)).toEqual([expect.stringContaining("before issue")]);
    }
    set(b, { "electrical.demand_floor_area_m2": 100 });
    expect(report(b).report?.demand.areaBasis).toMatchObject({ source: "manual", areaM2: 100 });
    expect(form(b).footer).toContain("manual entry");
    expect(warnings(b)).toEqual([expect.stringContaining("gross vs net")]);
  });

  it("resolves selected spaces, refreshes a cached profile and refuses a broken link even with manual area", () => {
    const b = referenceBuilding();
    select(b);
    set(b, { "electrical.demand_floor_area_m2": 100, "electrical.demand_area_zone": "unit" });
    expect(read(b, "electrical.loads")).toMatchObject({ refused: expect.stringContaining("unit") });
    expect(read(b, "electrical.feeder_proposal")).toMatchObject({ refused: expect.stringContaining("unit") });
    expect(read(b, "electrical.loads", { method: "dwelling_optional", facts: { floor_area: 50 } })).toMatchObject({ demand: { areaBasis: { source: "read", areaM2: 50 } } });
    assign(b, 3000);
    const first = report(b).report!;
    expect(first.demand.areaBasis).toMatchObject({ areaM2: 6, source: "zone", zoneId: "unit", spaces: [{ id: "k", category: "" }] });
    expect(warnings(b)).toEqual([expect.stringContaining("use category")]);
    expect(form(b).footer).toContain("selected spaces");
    assign(b, 5000, "kitchen");
    const next = report(b).report!;
    expect(next.demand.areaBasis?.spaces).toEqual([{ id: "k", areaM2: 10, category: "kitchen" }]);
    expect(next.demand.connectedVa - first.demand.connectedVa).toBeCloseTo(4 * 33, 6);
    expect(next.demand.demandVa - first.demand.demandVa).toBeCloseTo(4 * 33 * 0.4, 6);
    expect(read(b, "electrical.feeder_proposal")).toMatchObject({ loadBasis: { areaBasis: { source: "zone", areaM2: 10 } } });
    expect(warnings(b)).toEqual([expect.stringContaining("exclusions")]);
    const board = new ElectricalLoadEngine(necElectricalRules("2023")).report(b.head, "mdp")!;
    const limit = next.capacity.limits.find((l) => l.kind === "upstream")!;
    expect(limit.amps - next.capacity.loadA!).toBeCloseTo(board.capacity.headroomA!, 6);
    // The whole model has several boards: one floor_area can't serve them all. Scoped to H1 alone, it can.
    expect(read(b, "electrical.check", { panel: undefined, method: "dwelling_optional", facts: { floor_area: 50 } })).toMatchObject({ refused: expect.stringContaining("one served area") });
    expect(read(b, "electrical.check", { method: "dwelling_optional", facts: { floor_area: 50 } })).toMatchObject({ scope: { panel: "H1", nodes: ["H1"] } });
  });
});

describe("the distribution check follows a panel's own profile", () => {
  const check = (b: Building, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.check")!.run(b.head, input) as { items: { says: string }[] };
  it("unless the read asks for one method throughout", () => {
    const b = referenceBuilding();
    const decided = [{ source: "design_criteria", code: "Test criteria", edition: null, clause: "made up", detail: "forty times the connected load, to overload the panel in a test" }];
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "demand_profile",
        name: "project.heavy",
        description: "",
        edition: "2023",
        profile: {
          schema: 2,
          id: "project.heavy",
          label: "Heavy",
          version: "1",
          verification: { status: "firm", note: "Made up for the test. Not a code value." },
          loadUnit: { kind: "power_apparent", unit: "VA" },
          continuous: { factor: 1.25, classes: [] },
          lines: [{ key: "all", label: "All loads", classes: ["lighting", "receptacle", "kitchen", "motor", "hvac", "heating", "cooling", "other"], rule: { kind: "formula", expression: "{total} * 40" }, cite: decided }],
          unlisted: { rule: "refuse", key: "unlisted", label: "Unlisted", cite: decided },
        },
      },
    } as never);
    const before = check(b, { nec_edition: "2023" }).items.map((i) => i.says);
    const sibling = electricalNodeDisplayReport(b.head, "t1", "nec-2023").report!;
    expect(sibling).not.toBeNull();
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["h1"], values: { "electrical.demand_profile": "project.heavy", "electrical.demand_profile_reason": "test" } } as never));
    // MDP also feeds T1. H1's factor must never be applied to that sibling.
    const mdp = new ElectricalLoadEngine(necElectricalRules("2023")).report(b.head, "mdp")!;
    const h1 = ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === "electrical.loads")!.run(b.head, { panel: "H1", nec_edition: "2023" }) as typeof mdp;
    const upstream = h1.capacity.limits.find((limit) => limit.kind === "upstream")!;
    expect(upstream.amps - h1.capacity.loadA!).toBeCloseTo(mdp.capacity.headroomA!, 6);
    const editor = electricalNodeDisplayReport(b.head, "h1", new ElectricalLoadEngine(necElectricalRules("2023"))).report!;
    expect(editor.demand.demandVa).toBe(h1.demand.demandVa);
    expect(editor.capacity).toEqual(h1.capacity);
    const form = evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", template: builtinFormTemplate("panel"), rules: "nec-2023" });
    expect(form.footer).toContain("Heavy");
    expect(form.totals.find((row) => row.label === "TOTAL DEMAND LOAD")!.value.replaceAll(",", "")).toContain((h1.demand.demandVa / 1000).toFixed(2));
    expect(electricalNodeDisplayReport(b.head, "t1", "nec-2023").report).toEqual(sibling);
    const after = check(b, { nec_edition: "2023" }).items.map((i) => i.says);
    expect(after).not.toEqual(before);
    expect(after.some((says) => says.startsWith("H1 is overloaded"))).toBe(true);
    expect(before.some((says) => says.startsWith("H1 is overloaded"))).toBe(false);
    expect(check(b, { nec_edition: "2023", method: "standard" }).items.map((i) => i.says)).toEqual(before);
  });
});

describe("a firm library's demand profile copied into a project", () => {
  const read = (b: Building, id: string, input: unknown) => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(b.head, input) as { demand: { lines: { key: string; demandVa: number }[] } };
  // Made up for the test: a firm's own decision, not a code value.
  const item: LibraryDemandProfile = {
    id: "firm:demand:lab",
    revision: 3,
    contentHash: `sha256:${"a".repeat(64)}`,
    key: "firm.lab",
    name: "Firm lab demand",
    trade: "electrical",
    edition: "2023",
    profile: { id: "firm.lab", label: "Firm lab demand", version: "3", base: "nec-2023", overrides: [{ line: "lighting", rule: { kind: "factor", factor: 0.5 }, reason: "Firm standard for lab lighting (made-up test figure)" }] },
  };

  it("saves as a project record that names the library item and revision, and calculates like any saved profile", () => {
    const b = referenceBuilding();
    const standard = read(b, "electrical.loads", { panel: "H1", nec_edition: "2023" });
    const entry = demandProfileEntryFromLibrary(item);
    if (typeof entry === "string") throw new Error(entry);
    expect(commandSchema.safeParse({ type: "save_catalog_entry", entry }).success).toBe(true);
    b.ok({ type: "save_catalog_entry", entry });
    const saved = (read(b, "electrical.catalog", { kind: "demand_profiles" }) as unknown as { demand_profiles: { name: string; library?: unknown }[] }).demand_profiles;
    expect(saved).toEqual([expect.objectContaining({ name: "firm.lab", library: { id: "firm:demand:lab", revision: 3, contentHash: item.contentHash } })]);
    const loads = read(b, "electrical.loads", { panel: "H1", profile: "firm.lab" });
    expect(loads.demand.lines.find((l) => l.key === "lighting")!.demandVa).toBeCloseTo(standard.demand.lines.find((l) => l.key === "lighting")!.demandVa * 0.5, 6);
    expect(DEMAND_PROFILE_ROW.summary!(entry)).toContain("firm library firm:demand:lab rev 3");
  });

  it("refuses another trade's profile and an edition it does not have, in words", () => {
    expect(demandProfileEntryFromLibrary({ ...item, trade: "plumbing" })).toMatch(/plumbing demand profile/);
    expect(demandProfileEntryFromLibrary({ ...item, edition: undefined })).toMatch(/names no code edition/);
    expect(demandProfileEntryFromLibrary({ ...item, edition: "1999" })).toMatch(/edition 1999/);
    expect(demandProfileEntryFromLibrary({ ...item, edition: undefined }, { edition: "2020" })).toMatchObject({ edition: "2020" });
    expect(demandProfileEntryFromLibrary({ ...item, key: "firm.other" })).toMatch(/must be the profile's id/);
  });
});

describe("load evidence in printed demand schedules", () => {
  beforeAll(() => { installFirstPartyAddOns(); });

  function loadWarnings(b: Building) {
    const lint = new LintEngine(ELECTRICAL_LINT_RULES.filter((r) => r.id === "electrical.load_evidence"));
    lint.build(b.head, []);
    return lint.check({ config: DEFAULT_LINT_CONFIG });
  }

  it("counts an unused breaker as zero until a device with no VA is attached", () => {
    const b = referenceBuilding();
    const report = () => electricalNodeDisplayReport(b.head, "mdp", "nec-2023").report!;
    const before = report();
    b.ok({ type: "create_service_link", linkId: "spare", sourceId: "l1", positions: [17], members: [], electrical: { ratingA: 20 } });
    expect(report().connectedVa).toBe(before.connectedVa);
    expect(report().capacity).toEqual(before.capacity);
    expect(loadWarnings(b)).toHaveLength(0);
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "add_link_members", linkId: "spare", members: [{ elementId: "unknown" }] });
    expect(report().capacity.headroomA).toBeNull();
    const warnings = loadWarnings(b);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ severity: "warning", elementIds: expect.arrayContaining(["unknown", "spare"]), message: expect.stringContaining("before issue") });
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(report().capacity).toEqual(before.capacity);
    expect(loadWarnings(b)).toHaveLength(0);
  });

  it("distinguishes a retired empty feeder destination from an active one", () => {
    const b = referenceDistribution();
    const missing = () => loadWarnings(b).filter((w) => w.elementIds.includes("f-l1"));
    b.ok({ type: "set_element_phases", ids: ["l1"], phaseCreated: "phase-existing" });
    expect(missing()).toHaveLength(1);
    b.ok({ type: "demolish_elements", ids: ["l1"], phaseId: "phase-new" });
    expect(missing()).toHaveLength(0);
    b.ok({ type: "undemolish_elements", ids: ["l1"] });
    expect(missing()).toHaveLength(1);
  });

  it("withholds spare capacity while a feeder has no load evidence", () => {
    const b = referenceDistribution();
    const report = (id: string) => electricalNodeDisplayReport(b.head, id, "nec-2023").report!;
    for (const id of ["mdp", "t1", "l1"]) expect(report(id).capacity.headroomA).toBeNull();
    expect(fieldText(b.head.elements, "l1", "demand_kva", { rules: "nec-2023" })).toBe("");
    expect(loadWarnings(b).filter((w) => w.elementIds.includes("f-l1"))).toHaveLength(1);
    for (const panel of ["l1", "h1"]) b.ok({ type: "create_load", loads: [{ id: `direct-${panel}`, service: "power", servedBy: panel, values: { va: 1200 } }] });
    expect(report("mdp").capacity.headroomA).not.toBeNull();
    expect(loadWarnings(b)).toHaveLength(0);
  });

  it("keeps diagnostic inventory available while refusing incomplete sizing reads", () => {
    const b = referenceDistribution();
    const read = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.load_inventory")!;
    const inventory = () => read.run(b.head, { panel: "L1" });
    expect(inventory()).toMatchObject({ complete: false, recordedVa: 0, links: [] });
    expect(read.run(b.head, { panel: "L1", profile: "unknown" })).toHaveProperty("refused");
    expect(read.run(b.head, { panel: "missing" })).toHaveProperty("refused");
    b.ok({ type: "create_service_link", linkId: "spare", sourceId: "l1", positions: [17], members: [], electrical: { ratingA: 20 } });
    expect(inventory()).toMatchObject({ complete: true, recordedVa: 0, links: [{ connected_load_va: 0 }] });
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "add_link_members", linkId: "spare", members: [{ elementId: "unknown" }] });
    expect(inventory()).toEqual({ nodeId: "l1", complete: false, recordedVa: 0, links: [{ linkId: "spare", connected_load_complete: false, unquantified_loads: 1, connected_load: expect.any(String) }], missing: [{ linkId: "spare", elementIds: ["unknown"], message: "L1-17: unknown has no load to count" }, { linkId: "f-h1", elementIds: ["h1"], message: "MDP-1,3,5: H1 has no circuits and no assigned load" }] });
    expect(ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!.run(b.head, { panel: "L1" })).toHaveProperty("refused");
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(inventory()).toMatchObject({ complete: true, recordedVa: 0, links: [{ connected_load_va: 0 }] });
  });

  it("identifies recorded-only script totals on an unpopulated feeder without rejecting real zeros", () => {
    const b = referenceDistribution();
    const loads = () => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!.run(b.head, { panel: "L1", nec_edition: "2023" });
    expect(loads()).toMatchObject({ incomplete: true, refused: expect.stringContaining("incomplete loads"), links: [] });
    b.ok({ type: "create_service_link", linkId: "spare", sourceId: "l1", positions: [17], members: [], electrical: { ratingA: 20 } });
    expect(loads()).not.toHaveProperty("refused");
    expect(loads()).toMatchObject({ connectedVa: 0, demand: { demandVa: 0 } });
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "add_link_members", linkId: "spare", members: [{ elementId: "unknown" }] });
    expect(loads()).toMatchObject({ incomplete: true, demand: { notes: expect.arrayContaining([expect.stringContaining("Recorded loads only")]) } });
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(loads()).not.toHaveProperty("incomplete");
    expect(loads()).not.toHaveProperty("refused");
  });

  it("withholds feeder proposals on incomplete branches and restores them after a recorded zero", () => {
    const b = referenceBuilding();
    const read = (id: string, panel: string) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === id)!.run(b.head, { panel, nec_edition: "2023" });
    const propose = (panel: string) => read("electrical.feeder_proposal", panel);
    const complete = propose("l1");
    expect(complete).toHaveProperty("entry");
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "c-extra", sourceId: "l1", positions: [17], members: [{ elementId: "unknown" }] });
    for (const panel of ["l1", "mdp"]) {
      expect(read("electrical.loads", panel)).toMatchObject({ links: expect.arrayContaining([expect.objectContaining({ incomplete: true })]) });
      expect(propose(panel)).toEqual({ refused: expect.stringContaining("incomplete loads") });
    }
    expect(propose("h1")).toHaveProperty("entry");
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(propose("l1")).toMatchObject({ entry: expect.any(Object) });
    expect(propose("mdp")).toHaveProperty("entry");
  });

  it("allows a spare beside verified loads but refuses sizing when a different device lacks VA", () => {
    const b = referenceBuilding();
    const connected = () => fieldText(b.head.elements, "mdp", "connected_kva", { rules: "nec-2023" });
    const propose = () => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.feeder_proposal")!.run(b.head, { panel: "mdp", nec_edition: "2023" });
    const before = connected();
    expect(before).not.toBe("");
    b.ok({ type: "create_service_link", linkId: "empty", sourceId: "l1", positions: [17], members: [], electrical: { ratingA: 20 } });
    expect(connected()).toBe(before);
    expect(propose()).toHaveProperty("entry");
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "extra", sourceId: "l1", positions: [19], members: [{ elementId: "unknown" }] });
    expect(connected()).toBe("");
    expect(propose()).toEqual({ refused: expect.stringContaining("incomplete loads") });
    expect(electricalNodeDisplayReport(b.head, "h1", "nec-2023").report!.capacity.headroomA).toBeNull();
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(connected()).toBe(before);
    expect(propose()).toHaveProperty("entry");
  });

  it("withholds upstream spare amps without hiding a sibling's own demand", () => {
    const b = referenceBuilding();
    const sibling = () => electricalNodeDisplayReport(b.head, "h1", "nec-2023").report!;
    const form = () => evaluateFormSchedule(b.head, { kind: "panel", elementId: "h1", rules: "nec-2023", template: builtinFormTemplate("panel") });
    const before = sibling();
    expect(before.capacity.headroomA).not.toBeNull();
    expect(before.capacity.limits.some(l => l.kind === "upstream")).toBe(true);
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "c-extra", sourceId: "l1", positions: [17], members: [{ elementId: "unknown" }] });
    expect(sibling().demandA).toBe(before.demandA);
    expect(sibling().capacity).toMatchObject({ limitA: null, limitedBy: null, headroomA: null });
    expect(sibling().capacity.limits.some(l => l.kind === "upstream")).toBe(false);
    expect(fieldText(b.head.elements, "h1", "capacity_a", { rules: "nec-2023" })).toBe("");
    const labels = form().totals.map(t => t.label);
    expect(labels).toContain("TOTAL DEMAND LOAD");
    expect(labels).not.toContain("AVAILABLE CAPACITY");
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(sibling().capacity).toEqual(before.capacity);
  });

  it("labels a connected-only feeder without inventing a demand method", () => {
    const b = referenceBuilding();
    const feeder = () => electricalDiagramGraph(b.head.elements, { showFeederLoads: true }).roots
      .find((n) => n.id === "mdp")!.children.find((n) => n.id === "t1")!.children.find((n) => n.id === "l1")!.feed!;
    expect(feeder().load).toBe("12.2 kVA CONN");
    for (const key of ["demand_va", "demand_kva", "demand_a"]) {
      expect(fieldText(b.head.elements, "l1", key)).toBe("");
      expect(fieldText(b.head.elements, "l1", key, { rules: "unregistered" })).toBe("");
      expect(fieldText(b.head.elements, "l1", key, { rules: "nec-2023" })).not.toBe("");
    }
    expect(fieldText(b.head.elements, "l1", "connected_kva")).toBe("12.24");
    withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["l1"], values: {
      "electrical.demand_profile": "nec-2023", "electrical.demand_profile_reason": "Selected for L1",
    } }));
    expect(fieldText(b.head.elements, "l1", "demand_kva")).toBe("11.93");
    expect(feeder().load).toBe("11.9 kVA DEM (12.2 kVA CONN)");
  });

  it("keeps incomplete totals off tags and the one-line until the unknown VA is resolved", () => {
    const b = referenceBuilding();
    const field = (id: string, name: string) => fieldText(b.head.elements, id, name, { rules: "nec-2023" });
    const feeder = () => electricalDiagramGraph(b.head.elements, { showFeederLoads: true }).roots
      .find((n) => n.id === "mdp")!.children.find((n) => n.id === "t1")!.children.find((n) => n.id === "l1")!.feed!;
    const before = feeder().load;
    expect(before).toContain("kVA");
    expect(field("f-l1", "load_kva")).not.toBe("");
    const sibling = field("h1", "demand_kva");
    expect(sibling).not.toBe("");

    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "c-extra", sourceId: "l1", positions: [17], members: [{ elementId: "unknown" }] });
    for (const id of ["l1", "t1", "mdp"]) {
      for (const key of ["connected_kva", "demand_kva", "demand_a", "capacity_a", "kva_a", "amps_a"]) expect(field(id, key)).toBe("");
    }
    expect(field("f-l1", "load_kva")).toBe("");
    expect(feeder().load).toBeUndefined();
    expect(field("h1", "demand_kva")).toBe(sibling);

    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(field("f-l1", "load_kva")).not.toBe("");
    expect(feeder().load).toBe(before);
  });

  it("marks unrecorded loads through the transformer and restores demand for an explicit zero", () => {
    const b = referenceBuilding();
    const form = (kind: "panel" | "switchboard", elementId: string) => evaluateFormSchedule(b.head, { kind, elementId, rules: "nec-2023", template: builtinFormTemplate(kind) });
    b.place("unknown", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "c-extra", sourceId: "l1", positions: [17], members: [{ elementId: "unknown" }] });
    expect(form("panel", "l1").grid.rows[8]).toContain("?");
    // The transformer still contributes its recorded load to MDP's subtotal.
    const board = form("switchboard", "mdp");
    expect(board.grid.rows.find(row => row.includes("T1"))).toContain("12.24+?");
    expect(board.grid.rows.find(row => row.includes("H1"))).toContain("60.50");
    expect(board.totals.find(row => row.label === "RECORDED LOAD ONLY")?.value).toContain("72.74 kVA");
    for (const schedule of [form("panel", "l1"), board]) {
      expect(schedule.footer).toContain("INCOMPLETE LOADS");
      const labels = schedule.totals.map((t) => t.label);
      expect(labels).toContain("RECORDED LOAD ONLY");
      expect(labels).not.toContain("TOTAL DEMAND LOAD");
      expect(labels).not.toContain("AVAILABLE CAPACITY");
    }
    b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
    expect(form("panel", "l1").grid.rows[8]).toContain("0.00");
    expect(form("switchboard", "mdp").grid.rows.find(row => row.includes("T1"))).toContain("12.24");
    for (const schedule of [form("panel", "l1"), form("switchboard", "mdp")]) {
      expect(schedule.footer).not.toContain("INCOMPLETE LOADS");
      expect(schedule.totals.map((t) => t.label)).toContain("TOTAL DEMAND LOAD");
    }
  });

  it("accepts assigned VA on an empty panel but does not use it to fill a scheduled branch", () => {
    const b = referenceDistribution();
    const engine = new ElectricalLoadEngine(necElectricalRules("2023"));
    const feeder = () => engine.report(b.head, "t1")!.links.find((l) => l.linkId === "f-l1")!;
    expect(feeder().incomplete).toBe(true);
    b.ok({ type: "create_load", loads: [{ id: "direct", service: "power", servedBy: "l1", values: { va: 1200 } }] });
    expect(feeder().incomplete).toBeUndefined();
    b.place("unrated", "receptacle", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "unknown", sourceId: "l1", positions: [1], members: [{ elementId: "unrated" }], electrical: { ratingA: 20 } });
    expect(feeder().incomplete).toBe(true);
  });
});

describe("following the model recorded code vs pinning a schedule (#1098)", () => {
  const base = referenceBuilding().head;
  const det = (id: string, value: Partial<DeterminationElement["determination"]> & { key: string; value: string }): DeterminationElement => ({
    id: asElementId(id),
    kind: "determination",
    version: 1,
    authoredRev: {},
    partition: GLOBAL_PARTITION,
    determination: { subject: { kind: "model" }, reasoning: "Test", decidedBy: "Test", confidence: "high", status: "recorded", inputs: [], ...value },
  });
  const withCode = (instrument: string, edition: string): ModelState => ({
    ...base,
    elements: { ...base.elements, [asElementId("code")]: det("code", codeOfRecordDecision({ discipline: "electrical", instrument, edition })) },
  });
  const withJurisdiction = (jurisdiction: string): ModelState => ({
    ...base,
    elements: { ...base.elements, [asElementId("jur")]: det("jur", { key: "jurisdiction", value: jurisdiction }) },
  });
  const schedule = (model: ModelState, rules?: string) =>
    evaluateFormSchedule(model, { kind: "panel", elementId: "l1", template: builtinFormTemplate("panel"), ...(rules !== undefined ? { rules } : {}) });
  const readLoads = (model: ModelState, input: Record<string, unknown>) =>
    ELECTRICAL_SCRIPT_READS.find((e) => e.id === "electrical.loads")!.run(model, input) as { rules: { id: string }; demand: { demandVa: number } };

  it("a schedule without stored rules follows the model recorded NEC edition and matches electrical.loads", () => {
    const m2023 = withCode("NEC", "2023");
    const m2020 = withCode("NEC", "2020");
    expect(modelDefaultRulesId(m2023)).toBe("nec-2023");
    expect(modelDefaultRulesId(m2020)).toBe("nec-2020");
    expect(modelDefaultRulesId(base)).toBeNull();

    expect(schedule(m2023).footer).toBe("Demand: NEC 2023 Article 220");
    expect(schedule(m2023).totals).toEqual(schedule(m2023, "nec-2023").totals);
    expect(schedule(m2020).footer).toBe("Demand: NEC 2020 Article 220");
    expect(schedule(m2020).totals).toEqual(schedule(m2020, "nec-2020").totals);

    // Jurisdiction adoption also drives a following schedule when code_of_record.electrical is absent.
    const mVa = withJurisdiction("US-VA");
    expect(schedule(mVa).footer).toBe("Demand: NEC 2020 Article 220");
    expect(readLoads(mVa, { panel: "L1" }).rules.id).toBe("nec-2020");

    // Model with no recorded code keeps connected-loads-only behavior unchanged.
    expect(schedule(base).footer).toBe("Connected loads only: no code edition chosen for demand factors");
  });

  it("a schedule with a stored edition keeps it as a pin and prints a mismatch sentence when it differs from the project", () => {
    const m2020 = withCode("NEC", "2020");
    const m2023 = withCode("NEC", "2023");
    expect(schedule(m2020, "nec-2023").footer).toBe("Demand: NEC 2023 Article 220. Run under NEC 2023. The project is NEC 2020.");
    expect(schedule(m2023, "nec-2020").footer).toBe("Demand: NEC 2020 Article 220. Run under NEC 2020. The project is NEC 2023.");
    expect(schedule(m2020, "nec-2023-hospital").footer).toBe("Demand: NEC 2023 Article 220 (hospital lighting). Run under NEC 2023. The project is NEC 2020.");
    // Matching pin adds no mismatch sentence.
    expect(schedule(m2023, "nec-2023").footer).toBe("Demand: NEC 2023 Article 220");
  });

  it("handles an unsupported recorded NEC year and never substitutes the model code for an explicit unknown id", () => {
    const m2017 = withCode("NEC", "2017");
    expect(schedule(m2017).footer).toBe("Connected loads only. This project's electrical code is NEC 2017. MutinyBIM has no tables for it.");
    expect(schedule(m2017, "nec-2023").footer).toBe("Demand: NEC 2023 Article 220. Run under NEC 2023. The project is NEC 2017.");
    // An explicit unknown rules id falls back to connected loads only even when the model records NEC 2023.
    const m2023 = withCode("NEC", "2023");
    expect(electricalRulesById("nec-1999", m2023).id).toBe("connected-only");
    expect(schedule(m2023, "nec-1999").footer).toBe("Connected loads only: no code edition chosen for demand factors");
  });
});

describe("dwelling standard method (NEC 220.52-220.55, UNVERIFIED) (#1098)", () => {
  it("is registered per edition, marked unverified, and evaluates 220.52-220.55 rules declaratively", () => {
    const ids = necRuleSets().map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["nec-2020-dwelling-standard", "nec-2023-dwelling-standard"]));
    const profile = necDwellingStandardProfile(necEdition("2023"));
    expect(profile.verification.status).toBe("unverified");

    const rules = necRulesFor("2023", { method: "dwelling_standard" });
    expect(rules.id).toBe("nec-2023-dwelling-standard");
    expect(rules.label).toBe("NEC 2023 Article 220 Part III standard method, dwelling unit (UNVERIFIED)");
    expect(rules.placeholder).toBe(false);

    // Worked single-family dwelling:
    // Floor area 100 m2 * 33 = 3,300 VA + 2*1500 small appliance + 1*1500 laundry = 7,800 VA
    //   -> first 3,000 @ 100% + 4,800 @ 35% = 4,680 VA
    // 4 fastened-in-place appliances @ 1,200 VA = 4,800 VA -> 4+ @ 75% = 3,600 VA
    // 1 dryer @ 5,000 VA -> 100% = 5,000 VA
    // 1 range @ 12,000 VA -> Table 220.55 Col C (1 unit) = 8,000 VA
    // Cooling 5,000 VA vs Heating 4,000 VA -> noncoincident: Cooling 5,000 VA wins, +25% largest motor = 1,250 VA
    const out = evaluateDemandProfile(profile, {
      facts: { floor_area: 100 },
      loads: [
        { class: "appliance", value: 1_200, quantity: 4, label: "Appliance" },
        { class: "dryer", value: 5_000, quantity: 1, label: "Dryer" },
        { class: "range", value: 12_000, quantity: 1, label: "Range" },
        { class: "cooling", value: 5_000, quantity: 1, label: "AC" },
        { class: "heating", value: 4_000, quantity: 1, label: "Heater" },
      ],
    });
    expect(out.unverified).toBe(true);
    expect(out.rows.find((r) => r.key === "general_lighting")?.demand).toBeCloseTo(4_680, 6);
    expect(out.rows.find((r) => r.key === "appliances")?.demand).toBeCloseTo(3_600, 6);
    expect(out.rows.find((r) => r.key === "dryers")?.demand).toBeCloseTo(5_000, 6);
    expect(out.rows.find((r) => r.key === "ranges")?.demand).toBeCloseTo(8_000, 6);
    expect(out.rows.find((r) => r.key === "cooling")?.demand).toBeCloseTo(5_000, 6);
    expect(out.rows.find((r) => r.key === "largest_motor")?.demand).toBeCloseTo(1_250, 6);
    expect(out.demand).toBeCloseTo(4_680 + 3_600 + 5_000 + 8_000 + 5_000 + 1_250, 6);
  });

  it("works through electrical.loads with facts and refuses contradictory occupancy", () => {
    const b = referenceBuilding();
    const read = (input: unknown) => ELECTRICAL_SCRIPT_READS.find((e) => e.id === "electrical.loads")!.run(b.head, input) as { refused?: string; rules?: { id: string; label: string }; demand?: { demandVa: number } };
    expect(read({ panel: "H1", nec_edition: "2023", method: "dwelling_standard", occupancy: "hospital" })).toMatchObject({
      refused: expect.stringContaining("hospital occupancy"),
    });
    const ok = read({ panel: "H1", nec_edition: "2023", method: "dwelling_standard", facts: { floor_area: 150 } });
    expect(ok.refused).toBeUndefined();
    expect(ok.rules).toMatchObject({ id: "nec-2023-dwelling-standard", label: expect.stringContaining("UNVERIFIED") });
    expect(ok.demand!.demandVa).toBeGreaterThan(0);
  });
});
