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
  commissioningChecklist, commissioningChecklistOptionsProblem, commissioningTargetText, commissioningTemplateProblem,
  type BimElement, type CommissioningTemplate, type PartTypeDefinition,
} from "../src";
import {
  COMMISSIONING_CHECKLIST_SHEET, COMMISSIONING_CHECKLIST_SHEET_ID, calcSheetTemplate, commissioningChecklistInputFromOptions,
  commissioningChecklistSheetOptions, commissioningChecklistSheetSpec,
} from "../src/calc-sheets";

type Conn = PartTypeDefinition["connectors"][number];
const conn = (id: string, domain: string, systemKind: string): Conn =>
  ({ id, label: id, domain, systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "none" }) as unknown as Conn;

const typeOf = (familyName: string, category: PartTypeDefinition["category"], params: PartTypeDefinition["typeParams"], typeValues: PartTypeDefinition["typeValues"], connectors: Conn[] = [], extra: Partial<PartTypeDefinition> = {}): PartTypeDefinition => ({
  familyName, typeName: "Test", category, typeParams: params, typeValues, instanceParams: [], connectors,
  geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" }, ...extra,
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
