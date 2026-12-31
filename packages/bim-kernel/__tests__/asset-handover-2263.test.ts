/**
 * @jest-environment node
 *
 * #2263: the asset register as a handover workbook's sheets. Same rows as the
 * register, COBie-shaped sheets and columns, MISSING for each value the model
 * doesn't hold (listed again on Gaps), VARIES BY UNIT for a type value its
 * units differ on, and maintenance tasks once per type.
 */
import {
  ASSET_HANDOVER_CELL_MAX,
  ASSET_HANDOVER_MISSING,
  ASSET_HANDOVER_VARIES,
  WARRANTY_START_PARAM,
  assetHandoverWorkbook,
  assetRegister,
  csvListItems,
  withAssetCare,
  withLeadTime,
  type AssetHandoverSheet,
  type BimElement,
  type PartTypeDefinition,
} from "../src";
import { WARRANTY_YEARS_PARAM } from "../src/qto/asset-values";

const typeOf = (familyName: string, category: PartTypeDefinition["category"], typeValues: PartTypeDefinition["typeValues"] = {}, instanceParams: PartTypeDefinition["instanceParams"] = []): PartTypeDefinition => ({
  familyName,
  typeName: "Test",
  category,
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams,
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const partEl = (id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...extra });
const square = (size: number) => [{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }];

const AHU = withAssetCare(typeOf("Air handler", "mechanical_equipment", { manufacturer: "Example Air", model_number: "AH-10" }), {
  warrantyStart: "2027-03-01", warrantyYears: 2, expectedLifeYears: 20,
  maintenance: [{ task: "Replace filters", intervalMonths: 3, reference: "O&M 4.2" }, { task: "Check belts", intervalMonths: 12 }],
});
// Each pump has its own model number (an instance value) and its own warranty start.
const PUMP = withAssetCare(typeOf("Pump", "mechanical_equipment", { manufacturer: "Example Pumps" }, [{ name: "model_number", label: "Model", kind: "text" }]), { warrantyYears: 1, warrantyStartPerUnit: true });
const PANEL = typeOf("Panel", "electrical_equipment", { manufacturer: "=HYPERLINK(\"x\")" });

function model(): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "sp-plant", kind: "space", number: "101", name: "Plant", levelId: "L1", bounds: { kind: "outline", outline: square(10_000) }, origin: { kind: "drawn" } }),
    el({ id: "sys-chw", kind: "mep_system", name: "Chilled water supply", systemKind: "chilled_water_supply", domain: "pipe" }),
    el({ id: "run-1", kind: "run_segment", systemId: "sys-chw", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    el({ id: "t.ahu", kind: "part_type", definition: AHU }),
    el({ id: "t.pump", kind: "part_type", definition: PUMP }),
    el({ id: "t.panel", kind: "part_type", definition: PANEL }),
    partEl("ahu-1", "t.ahu", { x: 2000, y: 2000 }),
    partEl("ahu-2", "t.ahu", { x: 2500, y: 2000 }),
    partEl("p-1", "t.pump", { x: 4000, y: 2000 }, { values: { [WARRANTY_START_PARAM]: "2027-01-31", model_number: "CP-2" }, links: { inlet: { elementId: "run-1", port: "start" } } }),
    partEl("p-2", "t.pump", { x: 5000, y: 2000 }, { values: { model_number: "CP-3" }, links: { inlet: { elementId: "run-1", port: "end" } } }),
    partEl("lp-1", "t.panel", { x: 50_000, y: 50_000 }),
    partEl("ahu-3", "t.ahu", { x: 0, y: 0 }, { planned: { by: "test" } }),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const sheet = (sheets: readonly AssetHandoverSheet[], name: string) => {
  const found = sheets.find((s) => s.name === name);
  if (!found) throw new Error(`no ${name} sheet`);
  return found;
};
const records = (s: AssetHandoverSheet) => s.rows.map((row) => Object.fromEntries(s.columns.map((c, i) => [c, row[i]])));

describe("assetHandoverWorkbook (#2263)", () => {
  const register = assetRegister(model());
  const book = assetHandoverWorkbook(register);

  it("lays the register out in COBie-shaped sheets, Contents first and Gaps last", () => {
    expect(book.profile).toBe("cobie-2.4-shaped");
    expect(book.sheets.map((s) => s.name)).toEqual(["Contents", "Type", "Component", "System", "Job", "Gaps"]);
    for (const s of book.sheets) for (const row of s.rows) expect(row).toHaveLength(s.columns.length);
    expect(book.counts).toEqual({ Type: 3, Component: 5, System: 1, Job: 2, Gaps: register.rows.reduce((n, r) => n + r.missing.length, 0) + 1 });
  });

  it("writes one Component row per register row, in register order, with each value's basis", () => {
    const rows = records(sheet(book.sheets, "Component"));
    expect(rows.map((r) => r.ExtIdentifier)).toEqual(register.rows.map((r) => r.assetId));
    expect(rows.find((r) => r.Name === "P-1")).toEqual({
      Name: "P-1", TypeName: "Pump: Test", Space: "101 Plant", Level: "Level 1", System: "Chilled water supply",
      Manufacturer: "Example Pumps", ModelNumber: "CP-2", WarrantyStartDate: "2027-01-31", WarrantyEndDate: "2028-01-31", ExpectedLife: ASSET_HANDOVER_MISSING,
      ExtIdentifier: "p-1", Missing: "ExpectedLife, Jobs", WarrantyDurationParts: 1,
      Basis: "Level from unit; Space found in model; System found in model; Manufacturer from type; ModelNumber from unit; WarrantyDurationParts from type; WarrantyStartDate from unit; WarrantyEndDate from unit",
    });
    // Nothing the model doesn't hold is blank.
    const panel = rows.find((r) => r.Name === "LP-1")!;
    expect(panel.Space).toBe(ASSET_HANDOVER_MISSING);
    expect(panel.WarrantyEndDate).toBe(ASSET_HANDOVER_MISSING);
  });

  it("writes a type value once when every unit agrees, VARIES BY UNIT when they differ", () => {
    const types = records(sheet(book.sheets, "Type"));
    expect(types.map((t) => t.Name)).toEqual(["Air handler: Test", "Panel: Test", "Pump: Test"]);
    expect(types[0]).toMatchObject({ Manufacturer: "Example Air", ModelNumber: "AH-10", WarrantyDurationParts: 2, ExpectedLife: 20, ComponentCount: 2, ExtIdentifier: "t.ahu" });
    expect(types[2]).toMatchObject({ ModelNumber: ASSET_HANDOVER_VARIES, WarrantyDurationParts: 1, ExpectedLife: ASSET_HANDOVER_MISSING, ComponentCount: 2 });
  });

  it("lists systems with their assets and each type's tasks once, frequency in months", () => {
    expect(records(sheet(book.sheets, "System"))).toEqual([{ Name: "Chilled water supply", Category: "Connected run", ComponentNames: "P-1, P-2", ExtIdentifier: "sys-chw" }]);
    expect(sheet(book.sheets, "Job").rows).toEqual([
      ["Replace filters", "Air handler: Test", 3, "month", "O&M 4.2", "t.ahu#1"],
      ["Check belts", "Air handler: Test", 12, "month", "", "t.ahu#2"],
    ]);
  });

  it("lists every gap with its asset, and the parts not placed yet", () => {
    const gaps = sheet(book.sheets, "Gaps").rows;
    expect(gaps).toContainEqual(["LP-1", "lp-1", "Space", "the model holds no space"]);
    expect(gaps).toContainEqual(["AHU-1", "ahu-1", "System", "the model holds no system"]);
    expect(gaps.at(-1)).toEqual(["ahu-3", "ahu-3", "", "not placed yet, so not in the register"]);
    const contents = sheet(book.sheets, "Contents").rows;
    expect(contents.filter((r) => r[0] === "Summary").map((r) => r[2])).toEqual(register.summary);
    expect(contents.find((r) => r[0] === "Gaps")?.[1]).toBe(gaps.length);
  });

  it("keeps formula-like text as data and gives the same cells for the same register", () => {
    expect(records(sheet(book.sheets, "Type"))[1]?.Manufacturer).toBe("=HYPERLINK(\"x\")");
    expect(assetHandoverWorkbook(assetRegister(model()))).toEqual(book);
  });

  it("gives two part types with the same family and type name different names, used by Component and Job", () => {
    const els = model();
    els["t.ahu2"] = el({ id: "t.ahu2", kind: "part_type", definition: { ...AHU, typeValues: { ...AHU.typeValues, model_number: "AH-20" } } });
    els["ahu-9"] = partEl("ahu-9", "t.ahu2", { x: 3000, y: 2000 });
    const twin = assetHandoverWorkbook(assetRegister(els));
    const types = records(sheet(twin.sheets, "Type"));
    const names = types.filter((t) => String(t.Name).startsWith("Air handler: Test")).map((t) => [t.Name, t.ExtIdentifier]);
    expect(names).toEqual([["Air handler: Test (t.ahu)", "t.ahu"], ["Air handler: Test (t.ahu2)", "t.ahu2"]]);
    expect(new Set(types.map((t) => t.Name)).size).toBe(types.length);
    const component = records(sheet(twin.sheets, "Component"));
    expect(component.find((r) => r.ExtIdentifier === "ahu-9")?.TypeName).toBe("Air handler: Test (t.ahu2)");
    expect(component.find((r) => r.ExtIdentifier === "ahu-1")?.TypeName).toBe("Air handler: Test (t.ahu)");
    expect(new Set(records(sheet(twin.sheets, "Job")).map((j) => j.TypeName))).toEqual(new Set(["Air handler: Test (t.ahu)", "Air handler: Test (t.ahu2)"]));
    // A label no other type shares stays as it is.
    expect(types.find((t) => t.ExtIdentifier === "t.pump")?.Name).toBe("Pump: Test");
  });

  it("gives two assets with the same mark different names, so System still says which ones it holds", () => {
    const els = model();
    els["p-2"] = { ...els["p-2"], mark: "P-1" } as BimElement;
    const twin = assetHandoverWorkbook(assetRegister(els));
    const component = records(sheet(twin.sheets, "Component"));
    expect(component.filter((r) => r.ExtIdentifier === "p-1" || r.ExtIdentifier === "p-2").map((r) => r.Name).sort()).toEqual(["P-1 (p-1)", "P-1 (p-2)"]);
    expect(new Set(component.map((r) => r.Name)).size).toBe(component.length);
    expect(records(sheet(twin.sheets, "System"))[0]?.ComponentNames).toBe("P-1 (p-1), P-1 (p-2)");
    expect(sheet(twin.sheets, "Gaps").rows).toContainEqual(["P-1 (p-2)", "p-2", "ExpectedLife", "the model holds no expected life"]);
  });

  it("retains every member of a large escaped list, including literal list markers", () => {
    const pump = register.rows.find((r) => r.assetId === "p-1")!;
    const rows = Array.from({ length: 3000 }, (_, i) => ({ ...pump, assetId: `p-${i}`, mark: i === 0 ? "json-list:[]" : `Pump, "${i}"\\\n` }));
    const systems = sheet(assetHandoverWorkbook({ ...register, rows }).sheets, "System").rows;
    expect(systems.length).toBeGreaterThan(1);
    for (const row of systems) expect(String(row[2]).length).toBeLessThanOrEqual(ASSET_HANDOVER_CELL_MAX);
    expect(systems.flatMap((row) => csvListItems(String(row[2]), ","))).toEqual(rows.map((r) => r.mark));
  });

  it("links each same-named system to its component even when the name contains a semicolon", () => {
    const els = model();
    for (const n of [1, 2]) {
      els[`sys-${n}`] = el({ ...els["sys-chw"], id: `sys-${n}`, name: "Supply; return" });
      els[`run-${n}`] = el({ ...els["run-1"], id: `run-${n}`, systemId: `sys-${n}` });
      els[`p-${n}`] = el({ ...els[`p-${n}`], links: { inlet: { elementId: `run-${n}`, port: "start" } } });
    }
    const sheets = assetHandoverWorkbook(assetRegister(els)).sheets;
    const systems = records(sheet(sheets, "System"));
    const components = records(sheet(sheets, "Component"));
    expect(new Set(systems.map((r) => r.Name)).size).toBe(2);
    for (const s of systems) {
      const unit = components.find((r) => r.Name === s.ComponentNames)!;
      expect(csvListItems(String(unit.System))).toEqual([s.Name]);
    }
  });

  it("distinguishes absent values from literal MISSING and retains per-unit warranty lengths", () => {
    const els = model();
    els["t.pump"] = el({ id: "t.pump", kind: "part_type", definition: typeOf("Pump", "mechanical_equipment", {}, [
      { name: WARRANTY_YEARS_PARAM, label: "Warranty (years)", kind: "number" }, { name: "model_number", label: "Model", kind: "text" },
    ]) });
    els["p-1"] = el({ ...els["p-1"], values: { [WARRANTY_YEARS_PARAM]: 1 / 12, model_number: "MISSING" } });
    els["p-2"] = el({ ...els["p-2"], values: { [WARRANTY_YEARS_PARAM]: 3 } });
    els["p-3"] = partEl("p-3", "t.pump", { x: 5500, y: 2000 }, { values: { [WARRANTY_YEARS_PARAM]: 0 } });
    const sheets = assetHandoverWorkbook(assetRegister(els)).sheets;
    expect(records(sheet(sheets, "Type")).find((r) => r.ExtIdentifier === "t.pump")).toMatchObject({
      ModelNumber: ASSET_HANDOVER_VARIES, WarrantyDurationParts: ASSET_HANDOVER_VARIES,
    });
    const units = records(sheet(sheets, "Component")).filter((r) => r.TypeName === "Pump: Test");
    expect(units.map((r) => r.WarrantyDurationParts)).toEqual([1 / 12, 3, ASSET_HANDOVER_MISSING]);
    expect(sheet(sheets, "Gaps").rows).toContainEqual(["p-3", "p-3", "", expect.stringContaining("a warranty must run more than 0 years")]);
    expect(units[0]?.Basis).toContain("WarrantyDurationParts from unit");
  });

  it("splits a system's assets over more rows rather than writing a cell longer than a spreadsheet holds", () => {
    const base = assetRegister(model());
    const pump = base.rows.find((r) => r.assetId === "p-1")!;
    const rows = Array.from({ length: 3000 }, (_, i) => ({ ...pump, assetId: `p-${i}`, mark: `PUMP-${String(i).padStart(6, "0")}` }));
    const big = assetHandoverWorkbook({ ...base, rows });
    const system = sheet(big.sheets, "System").rows;
    expect(system.length).toBeGreaterThan(1);
    for (const row of system) {
      expect(String(row[2]).length).toBeLessThanOrEqual(ASSET_HANDOVER_CELL_MAX);
      expect(row[0]).toBe("Chilled water supply");
      expect(row[3]).toBe("sys-chw");
    }
    const members = system.flatMap((row) => String(row[2]).split(", "));
    expect(members).toEqual(rows.map((r) => r.mark));
    expect(big.counts.System).toBe(system.length);
  });

  it("lays out a register with many units of one type in linear time", () => {
    const base = assetRegister(model());
    const pump = base.rows.find((r) => r.assetId === "p-1")!;
    const rows = Array.from({ length: 60_000 }, (_, i) => ({ ...pump, assetId: `p-${i}`, mark: `P-${i}` }));
    const started = performance.now();
    const big = assetHandoverWorkbook({ ...base, rows });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(big.counts.Component).toBe(60_000);
    expect(records(sheet(big.sheets, "Type"))[0]?.ComponentCount).toBe(60_000);
  });

  it("still writes every sheet for an empty register", () => {
    const empty = assetHandoverWorkbook(assetRegister(model(), { categories: [] }));
    expect(empty.counts).toEqual({ Type: 0, Component: 0, System: 0, Job: 0, Gaps: 0 });
    expect(sheet(empty.sheets, "Contents").rows.some((r) => r[2] === "No placed part matches the register's filter.")).toBe(true);
  });

  it("appends a Procurement sheet only when the register includes procurement, keeping COBie columns unchanged", () => {
    const els = model();
    els["stg-1"] = el({ id: "stg-1", kind: "construction_stage", stage: { name: "Plant Install", order: 1, plannedStart: "2026-08-01", plannedFinish: "2026-09-01" } });
    els["t.ahu"] = el({ id: "t.ahu", kind: "part_type", definition: withLeadTime(AHU, { weeks: 12, source: "Quote Q-1" }) });
    els["ahu-1"] = { ...els["ahu-1"], constructionStageId: "stg-1" } as unknown as BimElement;
    const enriched = assetRegister(els, { includeProcurement: { longLeadOverWeeks: 8, statusDate: "2026-06-01" } });
    const withProc = assetHandoverWorkbook(enriched);
    expect(withProc.sheets.map((s) => s.name)).toEqual(["Contents", "Type", "Component", "System", "Job", "Gaps", "Procurement"]);
    // Existing COBie sheets keep exact same columns.
    for (const tab of ["Type", "Component", "System", "Job", "Gaps"]) {
      expect(sheet(withProc.sheets, tab).columns).toEqual(sheet(book.sheets, tab).columns);
    }
    const procRows = records(sheet(withProc.sheets, "Procurement"));
    expect(procRows).toHaveLength(enriched.rows.length);
    expect(procRows.find((r) => r.ExtIdentifier === "ahu-1")).toMatchObject({
      SelectionState: "selected",
      LeadTimeWeeks: 12,
      LeadTimeSource: "Quote Q-1",
      LongLead: "yes",
      EarliestNeedStage: "Plant Install",
      NeedDate: "2026-08-01",
      OrderByDate: "2026-05-09",
      FloatDays: -23,
      Urgency: "late",
    });
    expect(procRows.find((r) => r.ExtIdentifier === "p-1")).toMatchObject({
      SelectionState: "selected",
      LeadTimeWeeks: ASSET_HANDOVER_MISSING,
      LongLead: "no",
      Urgency: "no_lead_time",
    });
    expect(withProc.counts.Procurement).toBe(enriched.rows.length);
  });
});
