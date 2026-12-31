/**
 * @jest-environment node
 *
 * #2287: commissioning checklists for any equipment. A supplied template names
 * the equipment it is for and its steps; each placed part it takes gets a row
 * per step that applies. Steps drop out by what the part has, and each
 * dropped step is listed with the reason. A step's target is read from the
 * part (else its type) with its source; a missing one is reported, a unit is
 * converted only within the same quantity, and the live block prints the
 * same rows from the template it stores.
 */
import {
  COMMISSIONING_RESULTS_FEATURE,
  COMMISSIONING_UNASSIGNED_SYSTEM,
  DEFAULT_SETTINGS,
  assetRegister,
  assetRegisterScheduleDefinition,
  commissioningChecklist,
  commissioningChecklistOptionsProblem,
  commissioningMeasuredText,
  commissioningResultText,
  commissioningSystemSummary,
  commissioningTargetText,
  commissioningTemplateProblem,
  planCommit,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type CommissioningTemplate,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import {
  COMMISSIONING_CHECKLIST_SHEET,
  COMMISSIONING_CHECKLIST_SHEET_ID,
  COMMISSIONING_SUMMARY_SHEET,
  COMMISSIONING_SUMMARY_SHEET_ID,
  calcSheetTemplate,
  commissioningChecklistInputFromOptions,
  commissioningChecklistSheetOptions,
  commissioningChecklistSheetSpec,
  commissioningSummaryInputFromOptions,
  commissioningSummarySheetOptions,
  commissioningSummarySheetSpec,
} from "../src/calc-sheets";
import { openScheduleWithFallback } from "../src/schedules/engine";

type Conn = PartTypeDefinition["connectors"][number];
const conn = (id: string, domain: string, systemKind: string): Conn =>
  ({ id, label: id, domain, systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "none" }) as unknown as Conn;

const typeOf = (familyName: string, category: PartTypeDefinition["category"], params: PartTypeDefinition["typeParams"], typeValues: PartTypeDefinition["typeValues"], connectors: Conn[] = [], extra: Partial<PartTypeDefinition> = {}): PartTypeDefinition => ({
  familyName, typeName: "Test", category, typeParams: params, typeValues, instanceParams: [], connectors,
  geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
  tagFields: [], source: { kind: "builtin", libraryVersion: "test" }, ...extra,
});
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const typeEl = (id: string, definition: PartTypeDefinition) => el({ id, kind: "part_type", definition });
const partEl = (id: string, typeId: string, mark: string, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark, values: {}, ...extra });

const FAN_WITH_CONTROLS = typeOf("Exhaust fan", "mechanical_equipment",
  [{ name: "exhaust_cfm", label: "Airflow", kind: "number", unit: "cfm" }, { name: "voltage", label: "Voltage", kind: "number", unit: "v" }],
  { exhaust_cfm: 300, voltage: 120 }, [conn("in", "duct", "exhaust_air"), conn("power", "electrical", "power"), conn("proof", "electrical", "electrical.controls")]);
const FAN_PLAIN = typeOf("Exhaust fan", "mechanical_equipment",
  [{ name: "airflow", label: "Airflow", kind: "number", unit: "cfm" }, { name: "static_pressure", label: "Static", kind: "number", unit: "in_wc" }],
  { airflow: 1000, static_pressure: 0.5 }, [conn("in", "duct", "exhaust_air")]);
const PUMP = typeOf("Pump", "pipe_accessory",
  [{ name: "flow", label: "Flow", kind: "number", unit: "gpm" }, { name: "head_ft", label: "Head", kind: "number" }, { name: "vfd", label: "VFD", kind: "boolean" }, { name: "speed", label: "Speed", kind: "text" }],
  { flow: 10, head_ft: 30, vfd: false, speed: "fast" }, [conn("power", "electrical", "power")]);
const PUMP_VFD = { ...PUMP, typeValues: { ...PUMP.typeValues, vfd: true } };
const AHU = typeOf("Air handler", "mechanical_equipment", [], {}, [], { sections: [{ id: "f", role: "fan" }] as unknown as PartTypeDefinition["sections"] });

const FAN: CommissioningTemplate = {
  id: "t.fan", label: "Fan checklist", applies: { categories: ["mechanical_equipment"], families: ["exhaust FAN"] },
  steps: [
    { key: "installed", text: "Installed" },
    { key: "rotation", text: "Rotation", when: [{ connector: "electrical", systemKind: "power" }] },
    { key: "airflow", text: "Airflow at design", target: { param: ["airflow", "exhaust_cfm"], unit: "cfm" } },
    { key: "airflow_ls", text: "Airflow in L/s", target: { param: ["airflow", "exhaust_cfm"], unit: "L/s" } },
    { key: "static", text: "Static pressure", target: { param: "static_pressure", unit: "in_wc" } },
    { key: "volts_as_flow", text: "Voltage read as airflow", when: [{ connector: "electrical" }], target: { param: "voltage", unit: "cfm" } },
    { key: "proof", text: "Fan proof", when: [{ connector: "electrical", systemKind: "electrical.controls" }] },
  ],
};
const PUMPS: CommissioningTemplate = {
  id: "t.pump", label: "Pump checklist", applies: { families: ["Pump"] },
  steps: [
    { key: "flow", text: "Flow", target: { param: "flow", unit: "gpm" } },
    { key: "head", text: "Head", target: { param: "head_ft", unit: "ft" } },
    { key: "drive", text: "Drive speed", when: [{ param: "vfd" }] },
    { key: "no_drive", text: "Across the line start", unless: [{ param: "vfd", equals: true }] },
    { key: "speed_word", text: "Speed word", target: { param: "speed", unit: "V" } },
    { key: "speed_any", text: "Speed as stated", target: { param: "speed" } },
  ],
};

function model(extra: BimElement[] = []): Record<string, BimElement> {
  const els = [
    typeEl("ty.fan1", FAN_WITH_CONTROLS), typeEl("ty.fan2", FAN_PLAIN), typeEl("ty.pump", PUMP), typeEl("ty.pump-vfd", PUMP_VFD), typeEl("ty.ahu", AHU),
    partEl("p-ef2", "ty.fan2", "EF-2"), partEl("p-ef1", "ty.fan1", "EF-1"), partEl("p-p1", "ty.pump", "P-1"), partEl("p-p2", "ty.pump-vfd", "P-2"),
    partEl("p-ahu", "ty.ahu", "AHU-1"),
    ...extra,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

describe("commissioning checklist (#2287)", () => {
  it("lists a row per part and step that applies, sorted by mark, and every dropped step with the reason", () => {
    const cx = commissioningChecklist(model(), { templates: [FAN] });
    expect(cx.equipment).toEqual(["p-ef1", "p-ef2"]);
    expect(cx.rows.filter((r) => r.mark === "EF-1").map((r) => r.step.key)).toEqual(["installed", "rotation", "airflow", "airflow_ls", "static", "volts_as_flow", "proof"]);
    expect(cx.rows.filter((r) => r.mark === "EF-2").map((r) => r.step.key)).toEqual(["installed", "airflow", "airflow_ls", "static"]);
    expect(cx.skipped).toEqual([
      { elementId: "p-ef2", mark: "EF-2", template: "t.fan", step: "rotation", because: "no electrical connector (power)" },
      { elementId: "p-ef2", mark: "EF-2", template: "t.fan", step: "volts_as_flow", because: "no electrical connector" },
      { elementId: "p-ef2", mark: "EF-2", template: "t.fan", step: "proof", because: "no electrical connector (electrical.controls)" },
    ]);
    // The air handler isn't a family the template takes: not listed anywhere.
    expect(cx.rows.some((r) => r.elementId === "p-ahu")).toBe(false);
  });

  it("reads each target from the part with its source, converts within a quantity, withholds across quantities and reports a missing one", () => {
    const cx = commissioningChecklist(model(), { templates: [FAN] });
    const row = (mark: string, key: string) => cx.rows.find((r) => r.mark === mark && r.step.key === key)!;
    expect(row("EF-1", "airflow")).toMatchObject({ targetStatus: "read", target: { value: 300, unit: "cfm", param: "exhaust_cfm", basis: "type" } });
    expect(row("EF-2", "airflow")).toMatchObject({ targetStatus: "read", target: { value: 1000, unit: "cfm", param: "airflow" } });
    expect(row("EF-1", "airflow_ls").target).toMatchObject({ unit: "L/s" });
    expect(row("EF-1", "airflow_ls").target!.value as number).toBeCloseTo(141.584, 2);
    expect(row("EF-1", "static")).toMatchObject({ targetStatus: "missing", target: null, reason: "no value for static_pressure" });
    expect(row("EF-1", "volts_as_flow")).toMatchObject({ targetStatus: "withheld", target: { value: 120, unit: "V" } });
    expect(row("EF-1", "volts_as_flow").reason).toContain("can't be read as cfm");
    expect(row("EF-1", "installed")).toMatchObject({ targetStatus: "none", target: null });
    expect(cx.counts).toEqual({ equipment: 2, steps: 11, targetsRead: 5, targetsMissing: 1, targetsUnconfirmed: 0, targetsWithheld: 1, skipped: 3 });
    expect(commissioningTargetText(row("EF-1", "static"))).toBe("MISSING");
    expect(commissioningTargetText(row("EF-1", "airflow"))).toBe("300 cfm");
    expect(commissioningTargetText(row("EF-1", "installed"))).toBe("-");
  });

  it("prefers the part's own value, and says when a value states no unit or isn't a number", () => {
    const els = model([partEl("p-p3", "ty.pump", "P-3", { values: { flow: 12 } })]);
    const cx = commissioningChecklist(els, { templates: [PUMPS] });
    const row = (mark: string, key: string) => cx.rows.find((r) => r.mark === mark && r.step.key === key)!;
    expect(row("P-3", "flow").target).toMatchObject({ value: 12, basis: "instance" });
    expect(row("P-1", "flow").target).toMatchObject({ value: 10, basis: "type" });
    expect(row("P-1", "head")).toMatchObject({ targetStatus: "no-unit", target: { value: 30, unit: null }, reason: "head_ft states no unit, so ft is not confirmed" });
    expect(commissioningTargetText(row("P-1", "head"))).toBe("30 (NO UNIT)");
    expect(row("P-1", "speed_word")).toMatchObject({ targetStatus: "withheld", target: { value: "fast" } });
    expect(row("P-1", "speed_any")).toMatchObject({ targetStatus: "read", target: { value: "fast", unit: null } });
    // false counts as not having the value; equals: true drops the across-the-line step on the VFD pump only.
    expect(cx.skipped.filter((s) => s.step === "drive").map((s) => [s.mark, s.because])).toEqual([["P-1", "no value for vfd"], ["P-3", "no value for vfd"]]);
    expect(cx.skipped.filter((s) => s.step === "no_drive").map((s) => [s.mark, s.because])).toEqual([["P-2", "vfd is true"]]);
  });

  it("drops a step by a section role", () => {
    const t: CommissioningTemplate = { id: "t.ahu", label: "AHU", applies: { categories: ["mechanical_equipment"] }, steps: [
      { key: "fan", text: "Fan section", when: [{ section: "fan" }] }, { key: "coil", text: "Coil", when: [{ section: "heating_coil" }] }] };
    const cx = commissioningChecklist(model(), { templates: [t], elements: ["p-ahu"] });
    expect(cx.rows.map((r) => r.step.key)).toEqual(["fan"]);
    expect(cx.skipped.map((s) => s.because)).toEqual(["no heating_coil section"]);
  });

  it("treats omitted and empty element lists differently, and names unknown, uncovered, unplaced and unreadable parts", () => {
    const els = model([partEl("p-ef9", "ty.missing", "EF-9"), partEl("p-ef3", "ty.fan1", "EF-3", { planned: { reason: "later" } })]);
    const all = commissioningChecklist(els, { templates: [FAN] });
    expect(all.problems).toEqual([{ elementId: "p-ef9", message: "EF-9: its part type ty.missing isn't in the model, so it can't be checked" }]);
    expect(all.notPlaced).toEqual(["p-ef3"]);
    const none = commissioningChecklist(els, { templates: [FAN], elements: [] });
    expect(none.rows).toEqual([]);
    expect(none.problems).toEqual([]);
    const some = commissioningChecklist(els, { templates: [FAN], elements: ["p-ef1", "deleted-1", "p-p1", "L1"] });
    expect(some.equipment).toEqual(["p-ef1"]);
    expect(some.unknownElements).toEqual(["L1", "deleted-1"]);
    expect(some.notCovered).toEqual(["p-p1"]);
    // Counts follow the same filter.
    expect(some.counts.equipment).toBe(1);
    expect(some.counts.skipped).toBe(0);
  });

  it("an empty applies list takes nothing; a part two templates take is listed under each", () => {
    const nothing: CommissioningTemplate = { ...FAN, id: "t.none", applies: { families: [] } };
    expect(commissioningChecklist(model(), { templates: [nothing] }).rows).toEqual([]);
    const anyMech: CommissioningTemplate = { id: "t.mech", label: "Any", applies: { categories: ["mechanical_equipment"] }, steps: [{ key: "tag", text: "Tagged" }] };
    const cx = commissioningChecklist(model(), { templates: [FAN, anyMech], elements: ["p-ef1"] });
    expect(cx.rows.map((r) => `${r.template}:${r.step.key}`)).toEqual([...FAN.steps.map((s) => `t.fan:${s.key}`), "t.mech:tag"]);
  });

  it("uses canonical units, including explicit ratios and every shared quantity kind, in reads and live sheets", () => {
    const def = typeOf("Commissioned", "mechanical_equipment", [
      { name: "kva", label: "Rating", kind: "number", unit: "kw" },
      { name: "tilt", label: "Angle", kind: "angle" },
      { name: "humidity", label: "Humidity", kind: "number", unit: "%" },
      { name: "ratio", label: "Ratio", kind: "number", unit: "1" },
      { name: "pressure", label: "Pressure", kind: "number", unit: "Pa" },
      { name: "flow", label: "Flow", kind: "number", unit: "L/s" },
      { name: "none", label: "Unstated", kind: "number", unit: "none" },
    ], { kva: 75, tilt: 45, humidity: 60, ratio: 0.6, pressure: 249.0889, flow: 3.785411784, none: 3 });
    const elements = model([typeEl("ty.check", def), partEl("check", "ty.check", "C-1")]);
    const template: CommissioningTemplate = {
      ...FAN, applies: { families: ["Commissioned"] }, steps: [
        { param: "kva" }, { param: "kva", unit: "kVA" }, { param: "kva", unit: "kW" },
        { param: "tilt" }, { param: "humidity" }, { param: "humidity", unit: "1" }, { param: "ratio", unit: "%" },
        { param: "pressure", unit: "in_wc" }, { param: "flow", unit: "gpm" }, { param: "none", unit: "%" },
      ].map((target, i) => ({ key: `s${i}`, text: target.param, target })),
    };
    const expected = ["75 kVA", "75 kVA", "WITHHELD", "45 deg", "60 %", "0.6 1", "60 %", "1 in_wc", "60 gpm", "3 (NO UNIT)"];
    expect(commissioningChecklist(elements, { templates: [template] }).rows.map(commissioningTargetText)).toEqual(expected);
    const sheet = commissioningChecklistSheetSpec({ elements }, { template });
    expect(sheet.sections?.[0]?.rows.map((r) => r[2])).toEqual(expected);
  });

  it("refuses unknown keys, bad conditions, duplicate keys and unknown units, in words", () => {
    expect(commissioningTemplateProblem({ ...FAN, extra: 1 })).toBe("extra isn't a template key; use id, label, applies, steps");
    expect(commissioningTemplateProblem({ ...FAN, applies: {} })).toBe("template t.fan: applies needs categories or families, so it doesn't take every part");
    expect(commissioningTemplateProblem({ ...FAN, applies: { categories: ["fans"] } })).toContain("\"fans\" isn't a part category");
    expect(commissioningTemplateProblem({ ...FAN, steps: [] })).toBe("template t.fan: give at least one step");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A" }, { key: "a", text: "B" }] })).toBe("template t.fan step 2: key a is used twice");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A", when: [{ connector: "duct", section: "fan" }] }] })).toContain("give exactly one of connector, section or param");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A", when: [] }] })).toContain("when is a list of one or more conditions");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A", when: [{ section: "fan", systemKind: "x" }] }] })).toContain("systemKind goes with connector");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A", target: { param: "x", unit: "furlongs" } }] })).toContain("isn't a unit code");
    expect(commissioningTemplateProblem({ ...FAN, steps: [{ key: "a", text: "A", target: { param: [] } }] })).toContain("target.param is a parameter name");
    expect(commissioningChecklistOptionsProblem({ templates: [FAN, FAN] })).toBe("template t.fan is given twice");
    expect(commissioningChecklistOptionsProblem({ templates: [FAN], filter: {} })).toBe("filter isn't an option; use templates or elements");
    expect(commissioningChecklistOptionsProblem({ templates: [] })).toBe("give at least one template");
    expect(() => commissioningChecklist(model(), { templates: [] })).toThrow("give at least one template");
  });
});

describe("commissioning checklist block (#2287)", () => {
  it("retains additive saved metadata, refuses malformed nested conditions and lists, and keeps new input strict", () => {
    const template = { ...FAN, revision: 2, steps: [{ key: "installed", text: "Installed", future: true }] };
    const saved = commissioningChecklistInputFromOptions({ t0: JSON.stringify(template) });
    expect(saved).toEqual({ template });
    if ("refused" in saved) throw new Error(saved.refused);
    expect(commissioningChecklistSheetSpec({ elements: model() }, saved).sections?.[0]?.rows).toHaveLength(2);
    expect(() => commissioningChecklistSheetOptions({ template })).toThrow("future isn't a step key");
    const invalid = { ...template, steps: [{ key: "installed", text: "Installed", when: [{ connector: 12 }] }] };
    expect(commissioningChecklistInputFromOptions({ t0: JSON.stringify(invalid) })).toMatchObject({ refused: expect.stringContaining("steps.0.when.0.connector") });
    expect(commissioningChecklistInputFromOptions({ t0: JSON.stringify(template), e0: "[3]" })).toMatchObject({ refused: expect.stringContaining("elements.0") });
  });

  it("stores the template and elements in flat options, omitted and empty kept apart", () => {
    const long: CommissioningTemplate = { ...FAN, steps: Array.from({ length: 30 }, (_, i) => ({ key: `s${i}`, text: `Step number ${i} with some words to make the template long` })) };
    const options = commissioningChecklistSheetOptions({ template: long });
    expect(Object.keys(options).length).toBeGreaterThan(1);
    for (const v of Object.values(options)) expect(v.length).toBeLessThanOrEqual(400);
    expect(commissioningChecklistInputFromOptions(options)).toEqual({ template: long });
    expect(commissioningChecklistInputFromOptions(commissioningChecklistSheetOptions({ template: FAN, elements: [] }))).toEqual({ template: FAN, elements: [] });
    expect(commissioningChecklistInputFromOptions({})).toMatchObject({ refused: expect.stringContaining("needs the template") });
    expect(commissioningChecklistInputFromOptions({ t0: "{", t2: "x" })).toMatchObject({ refused: expect.stringContaining("option t1 is missing") });
    expect(commissioningChecklistInputFromOptions({ t0: "{" })).toMatchObject({ refused: expect.stringContaining("isn't readable") });
    expect(commissioningChecklistInputFromOptions({ ...options, rows: 3 })).toMatchObject({ refused: expect.stringContaining("rows is not one of them") });
    expect(() => commissioningChecklistSheetOptions({ template: { ...FAN, steps: [] } })).toThrow("give at least one step");
  });

  it("is the kernel's own template and prints the same rows as the read", () => {
    expect(calcSheetTemplate(COMMISSIONING_CHECKLIST_SHEET_ID)).toBe(COMMISSIONING_CHECKLIST_SHEET);
    const els = model();
    const spec = COMMISSIONING_CHECKLIST_SHEET.build({ modelId: "m", revision: 1, elements: els, connections: [], settings: {} } as never, { options: commissioningChecklistSheetOptions({ template: FAN }) });
    if ("refused" in spec) throw new Error(spec.refused);
    const checklist = spec.sections!.find((s) => s.title === "Checklist")!;
    expect(checklist.rows.map((r) => [r[0], r[2]])).toEqual(commissioningChecklist(els, { templates: [FAN] }).rows.map((r) => [r.mark, commissioningTargetText(r)]));
    expect(spec.sections!.find((s) => s.title === "Steps that drop out")!.rows).toHaveLength(3);
    expect(spec.reads).toEqual(expect.arrayContaining(["p-ef1", "p-ef2", "ty.fan1", "ty.fan2"]));
    const watch = COMMISSIONING_CHECKLIST_SHEET.additionalReads!({ elements: els } as never, {});
    expect(watch(els["p-ahu"]!)).toBe(true);
    expect(watch(el({ id: "L1", kind: "level" }))).toBe(false);
    // Named but gone, and an empty match, both say so on the sheet.
    const gone = commissioningChecklistSheetSpec({ elements: els }, { template: FAN, elements: ["deleted-1"] });
    expect(gone.sections!.find((s) => s.title === "Not in the checklist")!.rows).toEqual([["deleted-1", "named, but not in the model"]]);
    expect(gone.sections!.find((s) => s.title === "Checklist")!.rows[0]![0]).toBe("(none)");
    expect(gone.reads).toContain("deleted-1");
  });
});

it("keeps whitespace in equipment ids through selection and deduplication", () => {
  const options = { templates: [FAN, PUMPS], elements: ["fan ", "fan "] };
  const fan = partEl("fan", "ty.fan1", "EF-10");
  const pump = partEl("fan ", "ty.pump", "P-10");
  const selected = commissioningChecklist(model([fan, pump]), options);
  expect([...new Set(selected.rows.map(row => row.elementId))]).toEqual(["fan "]);
  expect([...new Set(selected.rows.map(row => row.template))]).toEqual([PUMPS.id]);
  expect(commissioningChecklist(model([fan]), options).unknownElements).toEqual(["fan "]);
});

describe("commissioning test results, tolerance evaluation, system summary and asset register handover (#2287 Later Steps 1-3)", () => {
  const actor = { id: "cx-tester", name: "Cx Tester", kind: "human" } as const;
  const makeState = (elements: Record<string, BimElement>): ModelState => ({
    modelId: "cx-results",
    revision: 1 as Revision,
    elements: {
      L1: el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
      L2: el({ id: "L2", kind: "level", name: "Level 2", elevationMm: 3000 }),
      ...elements,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  });
  const commit = (head: ModelState, command: Command, history: readonly import("../src").Changeset[] = [], peerFeature: (f: string) => boolean = () => true) =>
    withUpgradePolicy(peerFeature, () => planCommit(head, [], {
      idempotencyKey: `cx-${head.revision}-${command.type}`,
      baseRevision: head.revision,
      actor,
      command,
    }, () => "2026-12-28T12:00:00.000Z", history));

  it("records results against design target & tolerance, converts units, flags pass/tolerance conflicts, and updates live on target edits", () => {
    let state = makeState(model());
    // Pass within +/-10% tolerance (295 vs 300 cfm -> -5 cfm, -1.67%)
    const r1 = commit(state, {
      type: "record_commissioning_result",
      elementId: "p-ef1",
      templateId: FAN.id,
      stepKey: "airflow",
      status: "pass",
      measured: 295,
      unit: "cfm",
      tolerance: { percent: 10 },
      recordedBy: "TAB Crew",
      recordedOn: "2026-12-28",
    });
    if (!r1.ok) throw new Error(r1.error.message);
    state = r1.model;

    // Cross-unit measurement: 141.584 L/s vs 141.584 L/s target (converted from 300 cfm) with absolute tolerance in cfm
    const r2 = commit(state, {
      type: "record_commissioning_result",
      elementId: "p-ef1",
      templateId: FAN.id,
      stepKey: "airflow_ls",
      status: "pass",
      measured: 305,
      unit: "cfm",
      tolerance: { absolute: 10, unit: "cfm" },
      recordedOn: "2026-12-29",
    });
    if (!r2.ok) throw new Error(r2.error.message);
    state = r2.model;

    // Conflict case: recorded "pass" on EF-2 airflow (design 1000 cfm) with 750 cfm (-25%, exceeds +/-10%)!
    const r3 = commit(state, {
      type: "record_commissioning_result",
      elementId: "p-ef2",
      templateId: FAN.id,
      stepKey: "airflow",
      status: "pass",
      measured: 750,
      unit: "cfm",
      tolerance: { percent: 10 },
      recordedBy: "Field Tech",
      recordedOn: "2026-12-28",
    });
    if (!r3.ok) throw new Error(r3.error.message);
    state = r3.model;

    // Fail out of tolerance on P-1 flow (design 10 gpm) with 7 gpm (-30%, exceeds +/-1 gpm)
    const r4 = commit(state, {
      type: "record_commissioning_result",
      elementId: "p-p1",
      templateId: PUMPS.id,
      stepKey: "flow",
      status: "fail",
      measured: 7,
      unit: "gpm",
      tolerance: { absolute: 1, unit: "gpm" },
      recordedBy: "Cx Agent",
      recordedOn: "2026-12-27",
      note: "Low flow",
    });
    if (!r4.ok) throw new Error(r4.error.message);
    state = r4.model;

    const cx = commissioningChecklist(state.elements, { templates: [FAN, PUMPS] });
    const row = (mark: string, key: string) => cx.rows.find((r) => r.mark === mark && r.step.key === key)!;

    const ef1Air = row("EF-1", "airflow").result!;
    expect(ef1Air).toMatchObject({
      status: "pass", measured: 295, unit: "cfm", deviation: -5, deviationUnit: "cfm", deviationPercent: -1.67,
      withinTolerance: true, passConflictsWithTolerance: false, recordedBy: "TAB Crew", recordedOn: "2026-12-28",
    });
    expect(commissioningMeasuredText(ef1Air)).toBe("295 cfm");
    expect(commissioningResultText(ef1Air)).toBe("PASS (IN TOL): 295 cfm (-1.67%)");

    const ef1Ls = row("EF-1", "airflow_ls").result!;
    expect(ef1Ls.withinTolerance).toBe(true);
    expect(ef1Ls.deviationUnit).toBe("L/s");
    expect(ef1Ls.deviation!).toBeCloseTo(2.36, 1);

    const ef2Air = row("EF-2", "airflow").result!;
    expect(ef2Air).toMatchObject({
      status: "pass", measured: 750, unit: "cfm", deviation: -250, deviationPercent: -25,
      withinTolerance: false, passConflictsWithTolerance: true,
    });
    expect(ef2Air.comparisonNote).toContain("recorded pass conflicts with out-of-tolerance measurement");
    expect(commissioningResultText(ef2Air)).toContain("PASS [CONFLICT: OUT OF TOL]");

    const p1Flow = row("P-1", "flow").result!;
    expect(p1Flow).toMatchObject({
      status: "fail", measured: 7, unit: "gpm", deviation: -3, deviationPercent: -30,
      withinTolerance: false, passConflictsWithTolerance: false, note: "Low flow",
    });

    expect(cx.resultCounts).toMatchObject({ passed: 3, failed: 1, outOfTolerance: 2, passToleranceConflicts: 1 });

    // Live block includes Result / From column (with measured, deviation & tolerance) and explicit Tolerance conflicts section!
    const sheet = commissioningChecklistSheetSpec({ elements: state.elements }, { template: FAN });
    expect(sheet.sections?.[0]?.headers).toEqual(["Equipment", "Step", "Design target", "Result / From"]);
    const conflictSection = sheet.sections?.find((s) => s.title === "Tolerance conflicts");
    expect(conflictSection?.rows).toHaveLength(1);
    expect(conflictSection?.rows[0]?.[0]).toBe("EF-2");

    // Live target update: raising EF-1's design exhaust_cfm from 300 to 400 makes 295 cfm (-26.25%) out of tolerance & flags conflict!
    const ty1 = state.elements["ty.fan1"];
    if (ty1?.kind !== "part_type") throw new Error("missing ty.fan1");
    const edited = commit(state, {
      type: "save_part_types", preserveInstanceParams: true,
      types: [{ typeId: "ty.fan1", definition: { ...ty1.definition, typeValues: { ...ty1.definition.typeValues, exhaust_cfm: 400 } } }],
    });
    if (!edited.ok) throw new Error(edited.error.message);
    const liveEf1 = commissioningChecklist(edited.model.elements, { templates: [FAN] }).rows.find((r) => r.mark === "EF-1" && r.step.key === "airflow")!.result!;
    expect(liveEf1.withinTolerance).toBe(false);
    expect(liveEf1.passConflictsWithTolerance).toBe(true);
    expect(liveEf1.deviation).toBe(-105);

    // Undo restores previous state cleanly, and clearing via status: "not_tested" removes the stored entry.
    const undone = commit(r1.model, { type: "undo", revision: r1.changeset.revision }, [r1.changeset]);
    if (!undone.ok) throw new Error(undone.error.message);
    expect((undone.model.elements["p-ef1"] as { commissioningResults?: unknown }).commissioningResults).toBeUndefined();

    const cleared = commit(r1.model, {
      type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "not_tested",
    });
    if (!cleared.ok) throw new Error(cleared.error.message);
    expect((cleared.model.elements["p-ef1"] as { commissioningResults?: unknown }).commissioningResults).toBeUndefined();
  });

  it("refuses invalid commands, older peers, unplaced parts, incompatible units, and strips commissioningResults on copy", () => {
    const base = makeState(model([partEl("p-planned", "ty.fan1", "EF-P", { planned: { reason: "future" } })]));
    expect(commit(base, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "pass" }, [], (f) => f !== COMMISSIONING_RESULTS_FEATURE).ok).toBe(false);
    expect(commit(base, { type: "record_commissioning_result", elementId: "missing", templateId: FAN.id, stepKey: "airflow", status: "pass" }).ok).toBe(false);
    expect(commit(base, { type: "record_commissioning_result", elementId: "L1", templateId: FAN.id, stepKey: "airflow", status: "pass" }).ok).toBe(false);
    expect(commit(base, { type: "record_commissioning_result", elementId: "p-planned", templateId: FAN.id, stepKey: "airflow", status: "pass" }).ok).toBe(false);
    expect(commit(base, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "pass", unit: "cfm" }).ok).toBe(false);
    expect(commit(base, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "pass", recordedOn: "2026-02-30" }).ok).toBe(false);

    // Unit mismatch between measured (gpm) and target (cfm): never guesses, explains in comparisonNote
    const badUnit = commit(base, {
      type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "pass", measured: 10, unit: "gpm", tolerance: { percent: 10 },
    });
    if (!badUnit.ok) throw new Error(badUnit.error.message);
    const mismatchRow = commissioningChecklist(badUnit.model.elements, { templates: [FAN] }).rows.find((r) => r.mark === "EF-1" && r.step.key === "airflow")!;
    expect(mismatchRow.result?.deviation).toBeNull();
    expect(mismatchRow.result?.withinTolerance).toBeNull();
    expect(mismatchRow.result?.comparisonNote).toContain("can't be converted");

    // Copying a part must NEVER carry over field commissioning results!
    const copied = commit(badUnit.model, { type: "copy_elements", ids: ["p-ef1"], newIds: ["p-ef1-copy"], delta: { x: 1000, y: 0 } });
    if (!copied.ok) throw new Error(copied.error.message);
    expect((copied.model.elements["p-ef1"] as { commissioningResults?: unknown }).commissioningResults).toBeDefined();
    expect((copied.model.elements["p-ef1-copy"] as { commissioningResults?: unknown }).commissioningResults).toBeUndefined();
  });

  it("summarises commissioning by system (mep_system, electrical service_link, and Unassigned) and renders live summary block", () => {
    const els = model([
      el({ id: "sys-exh", kind: "mep_system", name: "Exhaust Air", systemKind: "exhaust_air", domain: "duct" }),
      el({ id: "run-exh", kind: "run_segment", systemId: "sys-exh", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 }, offsetMm: 2500, size: { shape: "round", diameter: 200 }, links: { start: { elementId: "p-ef1", port: "in" } }, branches: [] }),
      el({ id: "t.panel", kind: "part_type", definition: typeOf("Panel", "electrical_equipment", [], {}) }),
      partEl("lp-1", "t.panel", "LP-1", { feeds: ["ckt-ef1"] }),
      el({ id: "ckt-ef1", kind: "service_link", trade: "electrical", role: "branch", source: { elementId: "lp-1", port: "bus", positions: [1] }, members: [{ elementId: "p-ef1", connector: "power" }], description: "EF-1" }),
    ]);
    // Link EF-1 to both Exhaust Air duct and LP-1 power circuit; leave EF-2 and P-1/P-2 unlinked -> Unassigned!
    els["p-ef1"] = el({ ...(els["p-ef1"] as unknown as Record<string, unknown>), links: { in: { elementId: "run-exh", port: "start" } }, served: { power: "ckt-ef1" } });

    let state = makeState(els);
    const c1 = commit(state, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "installed", status: "pass", recordedOn: "2026-12-28" });
    if (!c1.ok) throw new Error(c1.error.message);
    state = c1.model;
    const c2 = commit(state, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "fail", measured: 220, unit: "cfm", tolerance: { percent: 10 }, recordedOn: "2026-12-29" });
    if (!c2.ok) throw new Error(c2.error.message);
    state = c2.model;

    const summary = commissioningSystemSummary(state.elements, { templates: [FAN] });
    // EF-1 is in both Exhaust Air and Power: LP-1-1; EF-2 is in Unassigned (never dropped!)
    expect(summary.systems.map((g) => [g.systemName, g.via, g.equipmentCount, g.passed, g.failed, g.outOfTolerance])).toEqual([
      ["Exhaust Air", "run", 1, 1, 1, 1],
      ["Power: LP-1-1", "served_from", 1, 1, 1, 1],
      [COMMISSIONING_UNASSIGNED_SYSTEM, "unassigned", 1, 0, 0, 0],
    ]);
    // Unique totals never double-count EF-1 across its two systems!
    expect(summary.totals).toEqual({
      systems: 2,
      equipmentCount: 2,
      unassignedEquipmentCount: 1,
      totalSteps: 11,
      passed: 1,
      failed: 1,
      outOfTolerance: 1,
      passToleranceConflicts: 0,
      notTested: 9,
      completionPercent: 18.2,
    });

    // Live summary block round-trip and sheet build
    expect(calcSheetTemplate(COMMISSIONING_SUMMARY_SHEET_ID)).toBe(COMMISSIONING_SUMMARY_SHEET);
    const flat = commissioningSummarySheetOptions({ templates: [FAN] });
    expect(commissioningSummaryInputFromOptions(flat)).toEqual({ templates: [FAN] });
    const spec = commissioningSummarySheetSpec({ elements: state.elements }, { templates: [FAN] });
    const table = spec.sections?.find((s) => s.title === "Summary by system")!;
    expect(table.rows.map((r) => [r[0], r[1], r[3], r[4], r[5]])).toEqual([
      ["Exhaust Air", "1", "1", "1", "1"],
      ["Power: LP-1-1", "1", "1", "1", "1"],
      ["Unassigned", "1", "0", "0", "0"],
    ]);
  });

  it("passes commissioning completion status into assetRegister and the live assetRegisterSchedule", () => {
    let state = makeState(model());
    // Untested parts default cleanly to not_tested (backward compatible!)
    const initial = assetRegister(state.elements, { categories: ["mechanical_equipment"] });
    expect(initial.rows.every((r) => r.commissioningStatus === "not_tested" && r.commissioning.total === 0 && r.commissioning.lastRecordedOn === null)).toBe(true);

    // Record passed steps on EF-1 and a failed step on EF-2
    const c1 = commit(state, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "installed", status: "pass", recordedOn: "2026-12-27" });
    if (!c1.ok) throw new Error(c1.error.message);
    const c2 = commit(c1.model, { type: "record_commissioning_result", elementId: "p-ef1", templateId: FAN.id, stepKey: "airflow", status: "pass", measured: 295, unit: "cfm", tolerance: { percent: 10 }, recordedOn: "2026-12-29" });
    if (!c2.ok) throw new Error(c2.error.message);
    const c3 = commit(c2.model, { type: "record_commissioning_result", elementId: "p-ef2", templateId: FAN.id, stepKey: "airflow", status: "fail", measured: 700, unit: "cfm", recordedOn: "2026-12-28" });
    if (!c3.ok) throw new Error(c3.error.message);
    state = c3.model;

    // Without templates: summarizes recorded steps on each part
    const regRecorded = assetRegister(state.elements, { categories: ["mechanical_equipment"] });
    const ef1Rec = regRecorded.rows.find((r) => r.assetId === "p-ef1")!;
    const ef2Rec = regRecorded.rows.find((r) => r.assetId === "p-ef2")!;
    expect(ef1Rec.commissioningStatus).toBe("passed");
    expect(ef1Rec.commissioning).toEqual({ status: "passed", passed: 2, failed: 0, notTested: 0, total: 2, lastRecordedOn: "2026-12-29" });
    expect(ef2Rec.commissioningStatus).toBe("failed");
    expect(ef2Rec.commissioning).toEqual({ status: "failed", passed: 0, failed: 1, notTested: 0, total: 1, lastRecordedOn: "2026-12-28" });

    // With commissioningTemplates: evaluates against full applicable checklist (2 passed out of 7 steps -> in_progress!)
    const regFull = assetRegister(state.elements, { categories: ["mechanical_equipment"], commissioningTemplates: [FAN] });
    const ef1Full = regFull.rows.find((r) => r.assetId === "p-ef1")!;
    expect(ef1Full.commissioningStatus).toBe("in_progress");
    expect(ef1Full.commissioning).toEqual({ status: "in_progress", passed: 2, failed: 0, notTested: 5, total: 7, lastRecordedOn: "2026-12-29" });

    // Live assetRegisterSchedule CX STATUS column reflects recorded status
    const def = assetRegisterScheduleDefinition({ categories: ["mechanical_equipment"] });
    const grid = openScheduleWithFallback(state, def, { viewId: "v-cx", revision: state.revision }).rows();
    const col = grid.values.get("commissioning");
    const byId = Object.fromEntries(grid.elementIds.map((id, i) => [id, col?.type === "text" ? col.values[i] : null]));
    expect(byId["p-ef1"]).toBe("Passed (2/2)");
    expect(byId["p-ef2"]).toBe("Failed (0/1)");
    expect(byId["p-ahu"]).toBe("Not tested");
  });
});
