/**
 * @jest-environment node
 *
 * The justified ventilation inputs: a room's people beside the table's count,
 * the occupant diversity stored on a unit, and Ez for cooling and heating
 * supply. Each prints its reason, and nothing changes for a model that stores
 * none of them.
 */
import { CalcRegistry, pinSpaceUse } from "@permitzip/bim-calc";
import { asElementId, DEFAULT_SETTINGS, fieldProviderRegistry, occupancyOf, registeredVentilationReader, type BimElement, type ModelState, type ParamValue, type PartInstance, type Space, type Zone } from "@permitzip/bim-kernel";
import { BUILTIN_SPACE_USES, SPACE_USE_LIBRARY_ID, SPACE_USE_RATE_TARGETS } from "@permitzip/bim-library";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { to } from "@permitzip/bim-units";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY, evaluateMultiZoneSystemFromModel, OCCUPANT_DIVERSITY_KEY, OCCUPANT_DIVERSITY_REASON_KEY, occupancyBelowTableRule, renderVentilationTable, ventilationMultiZoneCalc } from "../src";

const FT = 304.8;
const L1 = asElementId("L1");

function pinned(useId: string) {
  const row = BUILTIN_SPACE_USES.find((u) => u.id === useId);
  if (!row) throw new Error(useId);
  const p = pinSpaceUse(SPACE_USE_LIBRARY_ID, row, SPACE_USE_RATE_TARGETS);
  if (typeof p === "string") throw new Error(p);
  return p;
}

function space(id: string, number: string, name: string, useId: string, w: number, d: number, extra: Partial<Space> = {}): Space {
  return {
    id: asElementId(id), kind: "space", version: 1, authoredRev: {}, number, name, levelId: L1, use: pinned(useId),
    bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: w * FT, y: 0 }, { x: w * FT, y: d * FT }, { x: 0, y: d * FT }] },
    origin: { kind: "drawn" }, ...extra,
  };
}

const zone = (id: string, name: string, spaceId: string, cfm: number): Zone => ({ id: asElementId(id), kind: "zone", version: 1, authoredRev: {}, name, purpose: "thermal", spaceIds: [asElementId(spaceId)], servedBy: asElementId("rtu"), values: { primary_airflow_cfm: cfm } });
const unit = (values: Record<string, ParamValue> = {}): PartInstance => ({ id: asElementId("rtu"), kind: "part", version: 1, authoredRev: {}, typeId: asElementId("type-rtu"), levelId: L1, position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "RTU-9", values: { outdoor_cfm: 1100, ...values } });

function model(...els: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = { [L1]: { id: L1, kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } };
  for (const el of els) elements[el.id] = el;
  return { modelId: "occupancy-basis", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
}

const OWNER = { source: "owner_count", justification: "Classes are limited to 12 people", reference: "Owner letter 4" } as const;
// 100 ft × 50 ft = 5,000 ft² at 7 people per 1,000 ft² = 35 people.
const gym = (extra: Partial<Space> = {}) => space("gym", "103", "Gym", "gym_play_area", 100, 50, extra);
const table = (m: ModelState) => renderVentilationTable(m, { kind: "ventilation", scope: { kind: "model" } }).text.split("\n");

describe("a room's people beside the table's count", () => {
  it("cites the table row and the exception, both not verified", () => {
    const o = occupancyOf(model(gym({ occupants: 12 })).elements, "gym");
    expect(o?.density).toMatchObject({ per1000Ft2: 7, cite: { text: expect.stringMatching(/^IMC 2021 Table 403\.3\.1\.1.*\(not verified\)$/), verified: false } });
    expect(o?.approvalClause).toEqual({ text: "IMC 2021 403.3.1.1, Exception (not verified)", verified: false, code: "IMC", edition: "2021", clause: "403.3.1.1, Exception" });
  });

  it("the ventilation table prints both counts and a footnote for each override, and an ordinary room as before", () => {
    const lines = table(model(gym({ occupants: 12, occupantsBasis: OWNER }), space("c", "101", "Classroom", "classroom_5_8", 30, 30, { occupants: 30 }), space("l", "102", "Lockers", "locker_dressing_room", 20, 20, { occupants: 8 }), space("o", "104", "Office", "office_space", 20, 20)));
    // Vbz = 20 × 12 + 0.18 × 5,000 = 1,140 cfm. The classroom's table count: 900 ft² × 25 / 1,000 = 22.5 → 23.
    expect(lines.find((l) => l.startsWith("103 Gym"))).toMatch(/\| 5,000 ft² \| 12 \(table 35\) \[3\] \|.*\| 1,140 \| 1 \| 1,140 \|/);
    expect(lines.find((l) => l.startsWith("101 "))).toContain("| 30 (table 23) [1] |");
    expect(lines.find((l) => l.startsWith("102 "))).toContain("| 8 [2] |");
    expect(lines.find((l) => l.startsWith("104 "))).toMatch(/\| 400 ft² \| 2 \| 5 \|/);
    expect(lines).toContain("[3] 103 Gym: 12 people entered, 23 fewer than the table's 35. Owner's count: Classes are limited to 12 people. Reference: Owner letter 4. Needs approval (IMC 2021 403.3.1.1, Exception (not verified)).");
    expect(lines).toContain("[1] 101 Classroom: 30 people entered, 7 more than the table's 23. No justification recorded.");
    expect(lines.find((l) => l.startsWith("[2] 102"))).toMatch(/8 people entered\. The table gives no occupant density for ".*", so there is no table count/);
  });

  it("the reason changes no number, and a typed count equal to the table's prints no footnote", () => {
    const read = (s: Space) => registeredVentilationReader()?.space(model(s).elements, s.id)?.standards;
    expect(read(gym({ occupants: 12, occupantsBasis: OWNER }))).toEqual(read(gym({ occupants: 12 })));
    expect(table(model(gym({ occupants: 35 }))).filter((l) => l.startsWith("["))).toEqual([]);
    expect(table(model(gym({ occupants: 35 })))).toEqual(table(model(gym())));
  });

  it("prints no footnote for a typed 0 in a room whose use has no density, and one for anyone counted there", () => {
    const closets = (occupants: number) => table(model(...["toilet_public", "storage", "corridor"].map((use, i) => space(`r${i}`, `11${i}`, use, use, 10, 10, { occupants }))));
    expect(closets(0).filter((l) => l.startsWith("["))).toEqual([]);
    expect(closets(0).find((l) => l.startsWith("111 "))).toMatch(/\| 100 ft² \| 0 \|/);
    expect(closets(2).filter((l) => /^\[\d\] 11\d .*2 people entered\. The table gives no occupant density/.test(l))).toHaveLength(3);
  });
});

describe("the check for a count below the table", () => {
  const findings = (...els: BimElement[]) => {
    const engine = new LintEngine([occupancyBelowTableRule]);
    engine.build(model(...els));
    return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((i) => i.rule === "occupancy-below-table");
  };

  it("names the room, both counts, what is missing and the clause", () => {
    expect(findings(gym({ occupants: 12 }))).toMatchObject([{ severity: "warning", elementIds: ["gym"], message: "103 Gym: 12 people entered, 35 by the table; no justification and no approval are recorded (IMC 2021 403.3.1.1, Exception (not verified))." }]);
    expect(findings(gym({ occupants: 12, occupantsBasis: OWNER }))[0]?.message).toContain("; no approval is recorded (");
    expect(findings(gym({ occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "requested" } } }))[0]?.message).toContain("approval was requested and isn't recorded as granted");
  });

  it("comes back when the table outgrows the count that was approved, or no count was recorded", () => {
    const approved = (tablePeople?: number) => gym({ occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "approved", by: "Code official", ...(tablePeople === undefined ? {} : { tablePeople }) } } });
    expect(findings(approved(32))[0]?.message).toBe("103 Gym: 12 people entered, 35 by the table; approved for a table count of 32, and the table now gives 35 (IMC 2021 403.3.1.1, Exception (not verified)).");
    expect(findings(approved())[0]?.message).toContain("without the table count it was for, so it has to be confirmed");
    expect(findings(approved(40))).toEqual([]);
    expect(table(model(approved(32))).find((l) => l.startsWith("[1] "))).toContain("Approved for a table count of 32 by Code official; the table now gives 35. Needs approval again (");
  });

  it("is quiet once approval is recorded, above or at the table, and where the table has no density", () => {
    expect(findings(gym({ occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "approved", by: "Code official", tablePeople: 35 } } }))).toEqual([]);
    expect(findings(gym(), space("a", "1", "A", "office_space", 20, 20, { occupants: 9 }), space("l", "2", "L", "locker_dressing_room", 20, 20, { occupants: 1 }))).toEqual([]);
  });
});

describe("diversity and Ez stored in the model", () => {
  // Dining 1,000 ft²: Rp·Pz 525, Ra·Az 180. Kitchen 500 ft²: 7.5 × 10 = 75, 0.12 × 500 = 60. Σ = 840 cfm, Vps 3,000 cfm.
  const system = (rtu: Record<string, ParamValue> = {}, dining: Partial<Space> = {}) =>
    model(space("d", "101", "Dining", "restaurant_dining", 40, 25, dining), space("k", "102", "Kitchen", "kitchen_cooking", 25, 20), zone("z1", "Dining", "d", 2000), zone("z2", "Kitchen", "k", 1000), unit(rtu));
  const solve = (m: ModelState, opts: Parameters<typeof evaluateMultiZoneSystemFromModel>[2] = {}) => evaluateMultiZoneSystemFromModel(m.elements, asElementId("rtu"), opts);
  const D = { [OCCUPANT_DIVERSITY_KEY]: 0.8, [OCCUPANT_DIVERSITY_REASON_KEY]: "Staff cook or serve, never both" };

  it("nothing stored: D = 1 and one supply case, with no new steps", () => {
    const r = solve(system());
    // Xs = 840 / 3,000 = 0.28; Ev = 1 + 0.28 − 705 / 2,000 = 0.9275; Vot = 840 / 0.9275 = 905.66.
    expect([r.vouCfm, r.ev, r.occupantDiversityD]).toEqual([840, 0.9275, 1]);
    expect(r.votCfm).toBeCloseTo(905.66, 2);
    expect(r).not.toHaveProperty("occupantDiversity");
    expect(r).not.toHaveProperty("ezCases");
    expect(r.steps.map((s) => s.label)).not.toContain("Occupant diversity (D)");
  });

  it("uses the unit's stored D with its reason, and a run's own D over it", () => {
    const m = system(D);
    const r = solve(m);
    // Vou = 0.8 × 600 + 240 = 720; Xs = 0.24; Ev = 1 + 0.24 − 0.3525 = 0.8875; Vot = 720 / 0.8875 = 811.27.
    expect([r.vouCfm, r.ev]).toEqual([720, 0.8875]);
    expect(r.votCfm).toBeCloseTo(811.27, 2);
    expect(r.occupantDiversity).toEqual({ stored: 0.8, reason: "Staff cook or serve, never both", used: true });
    expect(r.steps[0]).toMatchObject({ label: "Occupant diversity (D)", detail: "D = 0.8, stored on RTU-9: Staff cook or serve, never both" });
    const asked = solve(m, { occupantDiversityD: 1 });
    expect([asked.vouCfm, asked.occupantDiversity?.used]).toEqual([840, false]);
    expect(asked.issues.map((i) => i.message)).toContain("RTU-9: this run was given D = 1. The unit stores D = 0.8 (Staff cook or serve, never both).");
    const calc = new CalcRegistry().register(ventilationMultiZoneCalc).run({ calc: "mech.ventilation_multi_zone", inputs: { unit_id: "rtu" }, model: m });
    if (!calc.ok) throw new Error(calc.reason);
    expect(calc.run.values.find((v) => v.key === "occupant_diversity_d")?.value).toBe(0.8);
  });

  it("won't use a stored D with no reason or out of range, and says so", () => {
    for (const [values, words] of [[{ [OCCUPANT_DIVERSITY_KEY]: 0.8 }, /has no reason, so D = 1\.0 is used/], [{ ...D, [OCCUPANT_DIVERSITY_KEY]: 1.4 }, /isn't above 0 and at most 1/], [{ ...D, [OCCUPANT_DIVERSITY_KEY]: 0 }, /isn't above 0 and at most 1/]] as const) {
      const r = solve(system(values));
      expect(r.vouCfm).toBe(840);
      expect(r.issues.find((i) => words.test(i.message))?.severity).toBe("warning");
    }
  });

  it("warns of a count that needs approval, and that D may credit the same absent people twice, without moving a number", () => {
    // Dining: 1,000 ft² × 70 / 1,000 = 70 people by the table.
    const few = (approval?: { readonly status: "approved"; readonly by: string; readonly tablePeople: number }): Partial<Space> => ({ occupants: 40, occupantsBasis: { ...OWNER, ...(approval ? { approval } : {}) } });
    const warnings = (r: ReturnType<typeof solve>) => r.issues.filter((i) => i.severity === "warning").map((i) => i.message);
    const twice = "The same absent people may be credited twice: D = 0.8 lowers the system's people, and 101 Dining (40 people, 70 by the table) is already designed for fewer people than the table. Check that D was found from the entered counts.";
    const needs = expect.stringMatching(/^This outdoor air counts fewer people than the table in 101 Dining\. 40 people entered, 30 fewer than the table's 70\..*Needs approval/);
    const approved = few({ status: "approved", by: "Code official", tablePeople: 70 });
    expect(warnings(solve(system({}, few())))).toEqual([needs]);
    expect(warnings(solve(system(D, few())))).toEqual([needs, twice]);
    expect(warnings(solve(system(D, approved)))).toEqual([twice]);
    expect(warnings(solve(system({}, approved), { occupantDiversityD: 0.8 }))).toEqual([twice]);
    expect(warnings(solve(system({}, approved)))).toEqual([]);
    expect(warnings(solve(system(D, { occupants: 90 })))).toEqual([]);
    // Vou = 0.8 × (7.5 × 40 + 75) + 240 = 540, as without the reason or its approval.
    expect(solve(system(D, few())).vouCfm).toBe(540);
    expect(solve(system(D, few())).votCfm).toBe(solve(system(D, { occupants: 40 })).votCfm);
    // One zone takes no diversity, so nothing is credited twice.
    const one = model(space("d", "101", "Dining", "restaurant_dining", 40, 25, approved), zone("z1", "Dining", "d", 2000), unit(D));
    expect(warnings(solve(one))).toEqual([]);
  });

  it("works the system out for cooling and heating supply, and reports the one that governs", () => {
    const dining = { values: { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air, ceiling return" } };
    const m = system({}, dining);
    const r = solve(m);
    // Heating: Voz = 705 / 0.8 = 881.25; Ev = 1 + 0.28 − 881.25 / 2,000 = 0.839375; Vot = 840 / 0.839375 = 1,000.74.
    expect(r.ezCases).toMatchObject({ governing: "heating", cooling: { ev: 0.9275 }, heating: { ev: 0.839375 } });
    expect(r.votCfm).toBeCloseTo(1000.74, 2);
    expect(r.ezCases?.cooling.votCfm).toBeCloseTo(905.66, 2);
    expect(r.zones.find((z) => z.zoneId === "z1")).toMatchObject({ vozCfm: 881.25, ez: 0.8 });
    expect(r.steps.at(-1)?.detail).toBe("Cooling supply needs 905.7 cfm (Ev 0.9275, critical zone Dining); heating supply needs 1,000.7 cfm (Ev 0.8394, critical zone Dining). Heating supply governs. Both cases use the same zone primary airflows.");
    const s = registeredVentilationReader()?.space(m.elements, asElementId("d"));
    const imc = s?.standards.imc;
    expect(imc && imc.voz !== null && to(imc.voz, "cfm")).toBeCloseTo(881.25, 6);
    expect(imc?.ezCases).toMatchObject({ governing: "heating", cooling: { ez: 1, reason: "Ceiling supply of cool air" }, heating: { ez: 0.8 } });
    expect(table(m)).toContain("[1] 101 Dining: Ez cooling 1 (Ceiling supply of cool air), heating 0.8 (Ceiling supply of warm air, ceiling return). Heating supply governs.");
    const el = m.elements.d;
    expect(el && fieldProviderRegistry().field("gen.space", "ventilation.ez_case")?.read?.(el, { elements: m.elements })).toBe("Heating");
  });

  it("the default 1.0 stands for a case with nothing stored, so a high cooling Ez can't lower the design alone", () => {
    const r = registeredVentilationReader()?.space(system({}, { values: { [EZ_COOLING_KEY]: 1.2, [EZ_COOLING_REASON_KEY]: "Low velocity displacement supply" } }).elements, asElementId("d"))?.standards.imc;
    expect(r?.ezCases).toMatchObject({ governing: "heating", heating: { ez: 1, reason: null } });
    expect(r?.voz !== null && r?.voz !== undefined && to(r.voz, "cfm")).toBeCloseTo(705, 6);
  });

  it("an Ez with no reason or outside the table's range is a missing input, in words, not a number", () => {
    const at = (values: Record<string, ParamValue>) => registeredVentilationReader()?.space(system({}, { values }).elements, asElementId("d"))?.standards.imc;
    expect(at({ [EZ_HEATING_KEY]: 0.8 })).toMatchObject({ status: "missing", voz: null, reasons: [expect.stringMatching(/stored for heating supply has no reason/)] });
    // An Ez above 1.0 would lower the outdoor air, so it counts only with a reason for each supply case it is stored for.
    const high = { [EZ_COOLING_KEY]: 1.2, [EZ_HEATING_KEY]: 1.2 };
    const partly: readonly Record<string, ParamValue>[] = [{}, { [EZ_COOLING_REASON_KEY]: "Displacement" }, { [EZ_COOLING_REASON_KEY]: "Displacement", [EZ_HEATING_REASON_KEY]: "  " }];
    for (const reasons of partly) {
      expect(at({ ...high, ...reasons })).toMatchObject({ status: "missing", voz: null });
      const r = solve(system({}, { values: { ...high, ...reasons } }));
      expect(r.votCfm).toBeNull();
      expect(r.issues.find((i) => i.severity === "error")?.message).toMatch(/Dining: zone outdoor air Voz is unavailable .*has no reason/);
    }
    const justified = at({ ...high, [EZ_COOLING_REASON_KEY]: "Displacement", [EZ_HEATING_REASON_KEY]: "Displacement" });
    expect(justified?.voz && to(justified.voz, "cfm")).toBeCloseTo(705 / 1.2, 5);
    expect(at({ [EZ_HEATING_KEY]: 0.3, [EZ_HEATING_REASON_KEY]: "x" })).toMatchObject({ status: "missing", voz: null, reasons: [expect.stringMatching(/outside the table's 0\.5–1\.2/)] });
  });
});
