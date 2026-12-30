/**
 * @jest-environment node
 *
 * Declared simultaneous-load scenarios (#2323) on `electrical.loads` and the
 * `electrical.load_scenarios` sheet block: each scenario totals the circuits
 * it names, times its declared coincidence, plus any declared starting load,
 * worked by hand below on the reference building's H1 (277/480 V 3-phase, so
 * 1 A = sqrt(3) x 480 = 831.38 VA). Missing, repeated, ambiguous and unloaded
 * circuits leave a scenario unresolved; no rating is chosen.
 */
import { ELECTRICAL_SCRIPT_READS, LOAD_SCENARIO_SHEET, loadScenarioBlockOptions, loadScenarioSheetSpec, scenariosFromBlockOptions } from "@permitzip/bim-pack-electrical";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import type { ModelState } from "@permitzip/bim-kernel";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

type PhaseTotal = { phase: "A" | "B" | "C"; connectedVa: number; simultaneousVa: number; simultaneousA: number };
type Row = { name: string; connectedVa: number | null; knownConnectedVa: number; coincidence: number; inrushVa: number | null; simultaneousVa: number | null; simultaneousA: number | null; perPhase: PhaseTotal[] | null; unresolved: string[]; circuits: { linkId: string }[] };
type Scenarios = { purpose: string; panelId: string; rows: Row[]; largest: string | null; largestCandidates: string[]; notes: string[]; reviewedModel: { id: string; revision: number } };
type Answer = { refused?: string; connectedVa?: number; nodeId?: string; scenarios?: Scenarios };

const loads = (model: ModelState, input: unknown, scope?: PackReadScope) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!.run(model, input, scope) as Answer;
const WHOLE: PackReadScope = { complete: true, holdsAll: () => true };

const SUMMER = { name: "Summer peak", circuits: ["H1-1,3,5", "c-rtu2", "h1-13", "H1-15"], coincidence: 0.9, inrush_va: 6000, basis: "Mechanical schedule rev B, reviewed" };
const KITCHEN = { name: "Kitchen service", circuits: ["H1-19,21,23", "H1-13", "H1-15", "H1-17"], coincidence: 1, basis: "Kitchen operator's stated hours" };

describe("electrical.loads: declared simultaneous-load scenarios", () => {
  const b = referenceBuilding();

  it("totals two scenarios independently and names the larger, without choosing a rating", () => {
    const answer = loads(b.head, { panel: "H1", scenarios: [SUMMER, KITCHEN] }, WHOLE);
    const [summer, kitchen] = answer.scenarios!.rows;
    // (24,000 + 15,000 + 800 + 800) x 0.9 + 6,000 = 42,540 VA; / 831.38 = 51.2 A.
    // Per-phase (277 V L-N, excluding unassigned 6,000 VA inrush): A/B = 13,800 x 0.9 = 12,420 VA (44.8 A), C = 13,000 x 0.9 = 11,700 VA (42.2 A).
    expect(summer).toMatchObject({
      connectedVa: 40_600, coincidence: 0.9, inrushVa: 6000, simultaneousVa: 42_540, simultaneousA: 51.2, unresolved: [],
      perPhase: [
        { phase: "A", connectedVa: 13_800, simultaneousVa: 12_420, simultaneousA: 44.8 },
        { phase: "B", connectedVa: 13_800, simultaneousVa: 12_420, simultaneousA: 44.8 },
        { phase: "C", connectedVa: 13_000, simultaneousVa: 11_700, simultaneousA: 42.2 },
      ],
    });
    expect(summer?.circuits.map((c) => c.linkId)).toEqual(["c-rtu1", "c-rtu2", "c-lt1", "c-lt2"]);
    // (9,000 + 800 + 800 + 900) x 1 = 11,500 VA, no starting load declared; / 831.38 = 13.8 A.
    // Per-phase (277 V L-N): A = 3,800 VA (13.7 A), B = 3,800 VA (13.7 A), C = 3,900 VA (14.1 A).
    expect(kitchen).toMatchObject({
      connectedVa: 11_500, inrushVa: null, simultaneousVa: 11_500, simultaneousA: 13.8, unresolved: [],
      perPhase: [
        { phase: "A", connectedVa: 3_800, simultaneousVa: 3_800, simultaneousA: 13.7 },
        { phase: "B", connectedVa: 3_800, simultaneousVa: 3_800, simultaneousA: 13.7 },
        { phase: "C", connectedVa: 3_900, simultaneousVa: 3_900, simultaneousA: 14.1 },
      ],
    });
    expect(answer.scenarios).toMatchObject({ purpose: "declared_assumptions", panelId: "h1", largest: "Summer peak", largestCandidates: ["Summer peak"] });
    expect(answer.scenarios!.notes.join(" ")).toMatch(/not a code demand calculation/);
    expect(answer.scenarios!.notes.join(" ")).toMatch(/equivalent line current, not a phase current or a rating/);
    expect(answer.scenarios!.notes.join(" ")).toMatch(/Per-phase totals.*exclude any declared starting load \(inrush_va\)/);
    expect(JSON.stringify(answer.scenarios)).not.toMatch(/ratingA|feederType|breaker size/i);
    // The ordinary report is still there, unchanged.
    expect(answer.nodeId).toBe("h1");
    expect(loads(b.head, { panel: "H1" }).connectedVa).toBe(answer.connectedVa);
  });

  it("omitted scenarios leave the report as it was; an empty list is refused", () => {
    expect(loads(b.head, { panel: "H1" }).scenarios).toBeUndefined();
    expect(loads(b.head, { panel: "H1", scenarios: [] }).refused).toMatch(/scenarios/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: [] }] }).refused).toMatch(/circuits/);
  });

  it("leaves a scenario unresolved for a missing, repeated or unloaded circuit, and names no largest", () => {
    const missing = loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: ["H1-1,3,5", "H1-99"] }, KITCHEN] });
    expect(missing.scenarios!.rows[0]).toMatchObject({ connectedVa: null, simultaneousVa: null, simultaneousA: null, perPhase: null, knownConnectedVa: 24_000, unresolved: [expect.stringContaining("H1-99")] });
    expect(missing.scenarios).toMatchObject({ largest: null, largestCandidates: [] });

    const twice = loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: ["c-rtu1", "H1-1,3,5"] }] }).scenarios!.rows[0];
    expect(twice).toMatchObject({ simultaneousVa: null, perPhase: null, unresolved: [expect.stringMatching(/listed twice/)] });

    const unknown = referenceBuilding();
    unknown.place("rtu9", "mech3", { voltage: 460 }, "RTU-9");
    unknown.ok({ type: "create_service_link", linkId: "c-rtu9", sourceId: "h1", positions: [25, 27, 29], members: [{ elementId: "rtu9" }] });
    const row = loads(unknown.head, { panel: "H1", scenarios: [{ ...SUMMER, circuits: [...SUMMER.circuits, "c-rtu9"] }] }).scenarios!.rows[0];
    expect(row).toMatchObject({ simultaneousVa: null, perPhase: null, unresolved: expect.arrayContaining([expect.stringMatching(/no load to count/)]) });
  });

  it("refuses a circuit name two circuits share, rather than picking one", () => {
    const twin = referenceBuilding();
    // A second panel also named L1, fed from T1 with no numbered position: both feeders print as "T1 to L1".
    twin.place("l1b", "panel208", { panel_name: "L1" }, "L1");
    twin.ok({ type: "create_service_link", linkId: "f-l1b", sourceId: "t1", members: [{ elementId: "l1b" }] });
    const names = ((loads(twin.head, { panel: "t1" }) as { links?: { name: string }[] }).links ?? []).map((l) => l.name);
    expect(names.filter((n) => n === "T1 to L1")).toHaveLength(2);
    const row = loads(twin.head, { panel: "t1", scenarios: [{ ...KITCHEN, circuits: ["t1 TO l1"] }] }).scenarios!.rows[0];
    expect(row).toMatchObject({ simultaneousVa: null, circuits: [], unresolved: [expect.stringMatching(/More than one circuit on T1 is named "t1 TO l1" \(f-l1, f-l1b\)/)] });
    // The exact id is not ambiguous.
    expect(loads(twin.head, { panel: "t1", scenarios: [{ ...KITCHEN, circuits: ["f-l1"] }] }).scenarios!.rows[0]?.circuits).toEqual([expect.objectContaining({ linkId: "f-l1" })]);
  });

  it("checks coincidence, basis, names and unknown keys", () => {
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, coincidence: 1.0001 }] }).refused).toMatch(/coincidence/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, coincidence: -0.1 }] }).refused).toMatch(/coincidence/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ name: "x", circuits: ["H1-13"], coincidence: 1 }] }).refused).toMatch(/basis/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, basis: "   " }] }).refused).toMatch(/basis/);
    expect(loads(b.head, { panel: "H1", scenarios: [{ ...SUMMER, inrush: 100 }] }).refused).toMatch(/inrush/);
    expect(loads(b.head, { panel: "H1", scenarios: [SUMMER, { ...KITCHEN, name: " summer PEAK " }] }).refused).toMatch(/own name/);
    expect(loads(b.head, { panel: "H1", scenarios: Array.from({ length: 7 }, (_, i) => ({ ...KITCHEN, name: `k${i}` })) }).refused).toMatch(/scenarios/);
    // Exact boundaries: 0 and 1 are both declared values.
    const edges = loads(b.head, { panel: "H1", scenarios: [{ ...KITCHEN, coincidence: 0 }, { ...KITCHEN, name: "All on", coincidence: 1 }] }).scenarios!;
    expect(edges.rows.map((r) => r.simultaneousVa)).toEqual([0, 11_500]);
    expect(edges.largest).toBe("All on");
  });

  it("keeps a tie and an explicit zero distinct from an unresolved total", () => {
    const zero = { ...SUMMER, coincidence: 0, inrush_va: 0 };
    const equal = loads(b.head, { panel: "h1", scenarios: [zero, { ...zero, name: "Equal" }] });
    expect(equal.scenarios).toMatchObject({ largest: null, largestCandidates: [zero.name, "Equal"] });
    expect(equal.scenarios?.rows.map((row) => row.simultaneousVa)).toEqual([0, 0]);
    expect(equal.scenarios?.notes.join(" ")).toMatch(/tie at 0 VA/);
    expect(equal.scenarios).toMatchObject({ reviewedModel: { id: b.head.modelId, revision: b.head.revision }, panelId: "h1" });
  });

  it("refuses scenarios from a partial or area-only read; an ordinary read is unaffected", () => {
    for (const missing of ["organization", "load_point"]) {
      const scope = { holdsAll: (kind: string) => kind !== missing };
      expect(loads(b.head, { panel: "H1", scenarios: [SUMMER] }, scope).refused).toContain(`missing: ${missing}`);
    }
    const partial: PackReadScope = { holdsAll: (kind: string) => kind !== "part_type" };
    expect(loads(b.head, { panel: "H1", scenarios: [SUMMER] }, partial).refused).toMatch(/partial inventory.*|missing: part_type/);
    expect(loads(b.head, { panel: "H1" }, partial).refused).toBeUndefined();
    // An area-only slice holds no kind whole (sliceHoldsAll answers false for every kind).
    const areaOnly: PackReadScope = { complete: false, holdsAll: () => false };
    expect(loads(b.head, { panel: "H1", scenarios: [SUMMER] }, areaOnly).refused).toMatch(/part, part_type, service_link, service_catalog/);
  });

  it("refuses an unknown or ambiguous panel for a scenario", () => {
    expect(loads(b.head, { panel: "H9", scenarios: [SUMMER] }).refused).toMatch(/No panel "H9"/);
    const twin = referenceBuilding();
    twin.place("h1b", "panel480", { panel_name: "H1" }, "H1");
    const refused = loads(twin.head, { panel: "H1", scenarios: [SUMMER] }).refused;
    expect(refused).toMatch(/More than one distribution item is named "H1"/);
    // The exact id still works.
    expect(loads(twin.head, { panel: "h1", scenarios: [SUMMER] }).scenarios?.panelId).toBe("h1");
  });

  it("applies coincidence to exact inventory before rounding, whether loads share a circuit or not", () => {
    const edited = referenceBuilding();
    // Two identical 100 W loads at 0.7 power factor in each layout.
    const load = (id: string) => ({ elementId: edited.place(id, "mech1", { voltage: 120, load_va: 100 / 0.7 }) });
    edited.ok({ type: "create_service_link", linkId: "combined", sourceId: "l1", positions: [17], members: [load("a"), load("b")] });
    edited.ok({ type: "create_service_link", linkId: "first", sourceId: "l1", positions: [19], members: [load("c")] });
    edited.ok({ type: "create_service_link", linkId: "second", sourceId: "l1", positions: [21], members: [load("d")] });
    for (const [coincidence, simultaneousVa] of [[1, 285.7], [0.9, 257.1]] as const) {
      const scenarios = [
        { ...KITCHEN, name: "Together", circuits: ["combined"], coincidence },
        { ...KITCHEN, name: "Split", circuits: ["first", "second"], coincidence },
      ];
      const report = loads(edited.head, { panel: "l1", scenarios }, WHOLE).scenarios;
      const total = { knownConnectedVa: 285.7, connectedVa: 285.7, inrushVa: null, simultaneousVa, unresolved: [] };
      expect(report).toMatchObject({ rows: [total, { ...total, circuits: [{ connectedVa: 142.9 }, { connectedVa: 142.9 }] }], largestCandidates: ["Together", "Split"] });
    }
  });

  it("computes single-phase 277/480 V (A/B) per-phase totals with unbalanced circuits and excludes unassigned inrush_va", () => {
    const sp = referenceBuilding();
    sp.place("sp1", "panel480single", { panel_name: "SP-1" }, "SP-1");
    sp.place("sp-a", "mech1", { voltage: 277, load_va: 1385 }, "SP-A");
    sp.place("sp-b", "mech1", { voltage: 277, load_va: 554 }, "SP-B");
    sp.place("sp-ab", "equip2", { voltage: 480, load_va: 2770 }, "SP-AB");
    sp.ok({ type: "create_service_link", linkId: "c-sp-a", sourceId: "sp1", positions: [1], members: [{ elementId: "sp-a" }] });
    sp.ok({ type: "create_service_link", linkId: "c-sp-b", sourceId: "sp1", positions: [3], members: [{ elementId: "sp-b" }] });
    sp.ok({ type: "create_service_link", linkId: "c-sp-ab", sourceId: "sp1", positions: [5, 7], members: [{ elementId: "sp-ab" }] });

    // Connected: A = 1,385 + 1,385 = 2,770 VA, B = 554 + 1,385 = 1,939 VA (total 4,709 VA).
    // At coincidence 0.5 + 400 VA inrush: total = 2,754.5 VA (2,754.5 / 480 = 5.7 A eq. line).
    // Per-phase (277 V L-N, excluding unassigned 400 VA inrush): A = 1,385 VA (5.0 A), B = 969.5 VA (3.5 A).
    const row = loads(sp.head, {
      panel: "SP-1",
      scenarios: [{ name: "Half load + start", circuits: ["c-sp-a", "c-sp-b", "c-sp-ab"], coincidence: 0.5, inrush_va: 400, basis: "Hand check on 277/480 V 1-phase panel" }],
    }, WHOLE).scenarios!.rows[0]!;
    expect(row).toMatchObject({
      connectedVa: 4709,
      simultaneousVa: 2754.5,
      simultaneousA: 5.7,
      inrushVa: 400,
      unresolved: [],
      perPhase: [
        { phase: "A", connectedVa: 2770, simultaneousVa: 1385, simultaneousA: 5 },
        { phase: "B", connectedVa: 1939, simultaneousVa: 969.5, simultaneousA: 3.5 },
      ],
    });
  });

  it("follows the model: a changed load changes the total", () => {
    const edited = referenceBuilding();
    const before = loads(edited.head, { panel: "H1", scenarios: [KITCHEN] }).scenarios!.rows[0]!.simultaneousVa;
    edited.ok({ type: "set_parameters", id: "k3", scope: "instance", values: { load_va: 12_000 } });
    const after = loads(edited.head, { panel: "H1", scenarios: [KITCHEN] }).scenarios!.rows[0]!.simultaneousVa;
    expect(after).toBe((before ?? 0) + 3000);
  });
});

describe("electrical.load_scenarios sheet block", () => {
  const b = referenceBuilding();

  it("stores scenarios as scalar block options and reads them back", () => {
    const options = loadScenarioBlockOptions([SUMMER, KITCHEN]);
    expect(options).toMatchObject({ s1_name: "Summer peak", s1_circuits: "H1-1,3,5; c-rtu2; h1-13; H1-15", s1_coincidence: 0.9, s1_inrush_va: 6000, s2_name: "Kitchen service" });
    expect(options).not.toHaveProperty("s2_inrush_va");
    expect(Object.values(options).every((v) => ["string", "number", "boolean"].includes(typeof v))).toBe(true);
    expect(scenariosFromBlockOptions(options as Record<string, unknown>)).toEqual([SUMMER, KITCHEN]);
    expect(scenariosFromBlockOptions({ ...options, rows: 3 })).toMatchObject({ refused: expect.stringMatching(/rows is not one of them/) });
    expect(scenariosFromBlockOptions({ s2_name: "x" })).toMatchObject({ refused: expect.stringMatching(/no gaps/) });
    expect(scenariosFromBlockOptions({})).toMatchObject({ refused: expect.stringMatching(/at least one/) });
    expect(loadScenarioBlockOptions([{ ...SUMMER, circuits: ["a;b"] }])).toMatchObject({ refused: expect.stringMatching(/";"/) });
    expect(loadScenarioBlockOptions([{ ...SUMMER, basis: "x".repeat(401) }])).toMatchObject({ refused: expect.stringMatching(/at most 400/) });
  });

  it("prints the same totals as the read, for the panel the block names", () => {
    const options = loadScenarioBlockOptions([SUMMER, KITCHEN]) as Record<string, string | number>;
    const spec = loadScenarioSheetSpec(b.head, { subjectId: "h1" as never, options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toMatch(/H1 declared load scenarios .*largest Summer peak/);
    expect(spec.inputs.map((i) => [i.key, i.bind])).toEqual([
      ["scenario_1", { from: "typed", value: 42_540 }],
      ["scenario_2", { from: "typed", value: 11_500 }],
      ["largest", { from: "typed", value: 42_540 }],
    ]);
    expect(spec.result.key).toBe("largest");
    const phaseSection = spec.sections?.find((s) => s.title.includes("Per-phase"));
    expect(phaseSection).toBeDefined();
    expect(phaseSection?.headers).toEqual(["Scenario", "Phase A", "Phase B", "Phase C", "Unassigned starting VA"]);
    expect(phaseSection?.rows).toEqual([
      ["Summer peak", "12,420 VA (44.8 A)", "12,420 VA (44.8 A)", "11,700 VA (42.2 A)", "6,000"],
      ["Kitchen service", "3,800 VA (13.7 A)", "3,800 VA (13.7 A)", "3,900 VA (14.1 A)", "none declared"],
    ]);
    expect(LOAD_SCENARIO_SHEET).toMatchObject({ readsWholeModel: true, subjectKinds: ["part"] });
    expect(loadScenarioSheetSpec(b.head, { options })).toMatchObject({ refused: expect.stringMatching(/for a panel/) });
  });

  it("prints UNRESOLVED and the reason, with the count as its answer", () => {
    const options = loadScenarioBlockOptions([{ ...SUMMER, circuits: ["H1-99"] }, KITCHEN]) as Record<string, string | number>;
    const spec = loadScenarioSheetSpec(b.head, { subjectId: "h1" as never, options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.result.key).toBe("unresolved");
    expect(spec.sections?.[0]?.rows[0]).toContain("UNRESOLVED");
    const phaseSection = spec.sections?.find((s) => s.title.includes("Per-phase"));
    expect(phaseSection?.rows[0]).toEqual(["Summer peak", "UNRESOLVED", "UNRESOLVED", "UNRESOLVED", "6,000"]);
    expect(JSON.stringify(spec.sections?.find((s) => s.title.includes("Why")))).toContain("H1-99");
  });
});
