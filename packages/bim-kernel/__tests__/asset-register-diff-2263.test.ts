/**
 * @jest-environment node
 *
 * #2263 (Later Step 3): Operations copy vs as-built asset register comparison.
 * Verifies added, removed, changed, rekeyed, and unchanged classification,
 * field-by-field diffs with sources, missing-value gap deltas (improvement and
 * regression), copy-role and revision provenance warnings, deterministic
 * ordering, bounded truncation, and fail-closed option validation.
 */
import {
  ASSET_DIFF_FIELDS,
  WARRANTY_START_PARAM,
  assetRegister,
  compareAssetRegisters,
  compareAssetRegistersProblem,
  withAssetCare,
  type AssetRegister,
  type BimElement,
  type PartTypeDefinition,
} from "../src";

const typeOf = (
  familyName: string,
  typeName: string,
  category: PartTypeDefinition["category"],
  typeValues: PartTypeDefinition["typeValues"] = {},
): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: Object.keys(typeValues).map((name) => ({
    name,
    label: name,
    kind: typeof typeValues[name] === "number" ? "number" : "text",
  })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const typeEl = (id: string, definition: PartTypeDefinition) => el({ id, kind: "part_type", definition });
const partEl = (id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...extra });
const square = (x0: number, y0: number, size: number) => [
  { x: x0, y: y0 },
  { x: x0 + size, y: y0 },
  { x: x0 + size, y: y0 + size },
  { x: x0, y: y0 + size },
];

function buildAsBuiltModel(): Record<string, BimElement> {
  const unitA = withAssetCare(
    typeOf("Air Handler", "AH-10", "mechanical_equipment", { manufacturer: "Acme Air", model_number: "AH-10" }),
    {
      warrantyStart: "2027-03-01",
      warrantyYears: 2,
      expectedLifeYears: 20,
      maintenance: [
        { task: "Replace filters", intervalMonths: 3, reference: "O&M 4.2" },
        { task: "Check belts", intervalMonths: 12 },
      ],
    },
  );
  const unitB = withAssetCare(
    typeOf("Circulator", "CP-1", "mechanical_equipment", { manufacturer: "Acme Flow" }),
    { warrantyYears: 1.5, warrantyStartPerUnit: true },
  );
  const unitC = typeOf("Switchgear", "SG-200", "electrical_equipment", { manufacturer: "Acme Power", model_number: "SG-200" });
  const unitD = typeOf("Chiller", "CH-5", "mechanical_equipment", { manufacturer: "Acme Cool", model_number: "CH-5" });

  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "L2", kind: "level", name: "Level 2", elevationMm: 4000 }),
    el({ id: "sp-101", kind: "space", number: "101", name: "Plant North", levelId: "L1", bounds: { kind: "outline", outline: square(0, 0, 10_000) }, origin: { kind: "drawn" } }),
    el({ id: "sp-102", kind: "space", number: "102", name: "Plant South", levelId: "L1", bounds: { kind: "outline", outline: square(12_000, 0, 10_000) }, origin: { kind: "drawn" } }),
    el({ id: "sys-1", kind: "mep_system", name: "Primary Loop", systemKind: "chilled_water_supply", domain: "pipe" }),
    el({ id: "sys-2", kind: "mep_system", name: "Secondary Loop", systemKind: "chilled_water_return", domain: "pipe" }),
    el({ id: "run-1", kind: "run_segment", systemId: "sys-1", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    el({ id: "run-2", kind: "run_segment", systemId: "sys-2", levelId: "L1", start: { x: 0, y: 1000 }, end: { x: 1000, y: 1000 } }),
    typeEl("t.a", unitA),
    typeEl("t.b", unitB),
    typeEl("t.c", unitC),
    typeEl("t.d", unitD),
    partEl("a-1", "t.a", { x: 2000, y: 2000 }, { mark: "AHU-1" }),
    partEl("b-1", "t.b", { x: 4000, y: 2000 }, {
      mark: "P-1",
      values: { [WARRANTY_START_PARAM]: "2027-01-31" },
      links: { inlet: { elementId: "run-1", port: "start" } },
    }),
    partEl("c-1", "t.c", { x: 6000, y: 2000 }, { mark: "SG-1" }),
    partEl("d-1", "t.d", { x: 8000, y: 2000 }, { mark: "CH-1" }),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

function buildOperationsModel(): Record<string, BimElement> {
  const base = buildAsBuiltModel();

  // 1. Update unit B type (fill missing model, adjust expectedLifeYears & maintenance) and move b-1 to sp-102 + sys-2 + new warranty start.
  const unitBOps = withAssetCare(
    typeOf("Circulator", "CP-1R", "mechanical_equipment", { manufacturer: "Acme Flow Updated", model_number: "CP-100" }),
    {
      warrantyYears: 3,
      warrantyStartPerUnit: true,
      expectedLifeYears: 18,
      maintenance: [{ task: "Inspect seal", intervalMonths: 6, reference: "OPS-7" }],
    },
  );
  // 2. Replace d-1 (CH-1) with a brand new elementId d-2 keeping mark CH-1 -> rekeyed!
  const unitDOps = withAssetCare(
    typeOf("Chiller", "CH-6", "mechanical_equipment", { manufacturer: "Beta Cool", model_number: "CH-600" }),
    { warrantyStart: "2028-05-01", warrantyYears: 5, expectedLifeYears: 25 },
  );
  // 3. Add a brand new asset e-1 (VFD-1) in operations.
  const unitE = withAssetCare(
    typeOf("Drive", "VFD-25", "electrical_equipment", { manufacturer: "Acme Drives", model_number: "VFD-25" }),
    { warrantyStart: "2028-06-01", warrantyYears: 2, expectedLifeYears: 12 },
  );

  const ops: Record<string, BimElement> = {
    ...base,
    "t.b": typeEl("t.b", unitBOps),
    "t.d2": typeEl("t.d2", unitDOps),
    "t.e": typeEl("t.e", unitE),
    "b-1": partEl("b-1", "t.b", { x: 14_000, y: 2000 }, {
      mark: "P-1",
      values: { [WARRANTY_START_PARAM]: "2028-02-01" },
      links: { inlet: { elementId: "run-2", port: "start" } },
    }),
    "d-2": partEl("d-2", "t.d2", { x: 8000, y: 2000 }, { mark: "CH-1" }),
    "e-1": partEl("e-1", "t.e", { x: 15_000, y: 2000 }, { mark: "VFD-1" }),
  };
  // Decommission c-1 (SG-1) and remove old d-1 (replaced by d-2 with same mark CH-1).
  delete ops["c-1"];
  delete ops["d-1"];
  return ops;
}

describe("compareAssetRegisters (#2263 Later Step 3)", () => {
  it("classifies added, removed, changed, rekeyed, and unchanged assets with field-level diffs and sources", () => {
    const asBuilt = assetRegister(buildAsBuiltModel());
    const operations = assetRegister(buildOperationsModel());

    const diff = compareAssetRegisters(asBuilt, operations, {
      baselineLabel: "As-built handover",
      currentLabel: "Operations copy",
      baselineRole: "as_built",
      currentRole: "operations",
      baselineRevision: 42,
      currentRevision: 58,
      baselineCopyId: "model-1~as-built",
      currentCopyId: "model-1~ops",
      expectRoles: { baseline: "as_built", current: "operations" },
    });

    expect(diff.baseline).toMatchObject({
      label: "As-built handover",
      role: "as_built",
      copyRole: "as_built",
      roleLabel: "As built",
      revision: 42,
      copyId: "model-1~as-built",
      assetCount: 4,
    });
    expect(diff.current).toMatchObject({
      label: "Operations copy",
      role: "operations",
      copyRole: "operations",
      roleLabel: "Operations record",
      revision: 58,
      copyId: "model-1~ops",
      assetCount: 4,
    });
    expect(diff.warnings).toEqual([]);
    expect(diff.unchangedCount).toBe(1); // a-1 (AHU-1) untouched
    expect(diff.counts).toMatchObject({
      baselineAssets: 4,
      currentAssets: 4,
      added: 1,
      removed: 1,
      changed: 1,
      rekeyed: 1,
      unchanged: 1,
    });

    // Added: e-1 (VFD-1)
    expect(diff.added.map((r) => r.elementId)).toEqual(["e-1"]);
    // Removed: c-1 (SG-1)
    expect(diff.removed.map((r) => r.elementId)).toEqual(["c-1"]);

    // Changed: b-1 (P-1)
    expect(diff.changed).toHaveLength(1);
    const bDiff = diff.changed[0]!;
    expect(bDiff.elementId).toBe("b-1");
    const byField = new Map(bDiff.changes.map((c) => [c.field, c]));
    expect(byField.get("space")).toEqual({
      field: "space",
      before: "101 Plant North",
      after: "102 Plant South",
      beforeSource: "inferred",
      afterSource: "inferred",
    });
    expect(byField.get("system")).toEqual({
      field: "system",
      before: "Primary Loop",
      after: "Secondary Loop",
      beforeSource: "inferred",
      afterSource: "inferred",
    });
    expect(byField.get("manufacturer")).toEqual({
      field: "manufacturer",
      before: "Acme Flow",
      after: "Acme Flow Updated",
      beforeSource: "type",
      afterSource: "type",
    });
    expect(byField.get("model")).toEqual({
      field: "model",
      before: null,
      after: "CP-100",
      beforeSource: "missing",
      afterSource: "type",
    });
    expect(byField.get("warrantyStart")).toEqual({
      field: "warrantyStart",
      before: "2027-01-31",
      after: "2028-02-01",
      beforeSource: "instance",
      afterSource: "instance",
    });
    expect(byField.get("warrantyYears")).toEqual({
      field: "warrantyYears",
      before: 1.5,
      after: 3,
      beforeSource: "type",
      afterSource: "type",
    });
    expect(byField.get("warrantyEnd")).toEqual({
      field: "warrantyEnd",
      before: "2028-07-31",
      after: "2031-02-01",
      beforeSource: "instance",
      afterSource: "instance",
    });
    expect(byField.get("expectedLifeYears")).toEqual({
      field: "expectedLifeYears",
      before: null,
      after: 18,
      beforeSource: "missing",
      afterSource: "type",
    });
    expect(byField.get("maintenance")).toEqual({
      field: "maintenance",
      before: null,
      after: "Inspect seal (every 6 mo, OPS-7)",
      beforeSource: "missing",
      afterSource: "type",
    });

    // Rekeyed: d-1 -> d-2 sharing unique mark CH-1
    expect(diff.rekeyed).toHaveLength(1);
    const chRekeyed = diff.rekeyed[0]!;
    expect(chRekeyed.mark).toBe("CH-1");
    expect(chRekeyed.baselineElementId).toBe("d-1");
    expect(chRekeyed.currentElementId).toBe("d-2");
    expect(chRekeyed.changes.map((c) => c.field)).toEqual([
      "type",
      "manufacturer",
      "model",
      "warrantyStart",
      "warrantyYears",
      "warrantyEnd",
      "expectedLifeYears",
    ]);

    // Gap deltas: missing counts improved significantly in operations
    expect(diff.gaps.totalDelta).toBeLessThan(0);
    const modelGap = diff.gaps.byField.find((g) => g.field === "model")!;
    expect(modelGap).toEqual({ field: "model", baselineMissing: 1, currentMissing: 0, delta: -1, status: "improved" });
    expect(diff.summary[0]).toContain("1 added, 1 removed, 1 changed, 1 rekeyed, 1 unchanged");
    expect(diff.summary[1]).toContain("improved");
  });

  it("reports gap regression when operations drops asset fields", () => {
    const asBuilt = assetRegister(buildAsBuiltModel());
    const regressedModel = buildAsBuiltModel();
    regressedModel["t.a"] = typeEl("t.a", typeOf("Air Handler", "AH-10", "mechanical_equipment", {}));
    const regressed = assetRegister(regressedModel);

    const diff = compareAssetRegisters(asBuilt, regressed);
    expect(diff.gaps.totalDelta).toBeGreaterThan(0);
    const mfgGap = diff.gaps.byField.find((g) => g.field === "manufacturer")!;
    expect(mfgGap.status).toBe("regressed");
    expect(mfgGap.delta).toBe(1);
    expect(diff.summary[1]).toContain("regressed");
  });

  it("disables mark fallback when matchByMark is false and warns on ambiguous duplicate marks", () => {
    const asBuilt = assetRegister(buildAsBuiltModel());
    const ops = assetRegister(buildOperationsModel());

    const noMarkMatch = compareAssetRegisters(asBuilt, ops, { matchByMark: false });
    expect(noMarkMatch.rekeyed).toEqual([]);
    expect(noMarkMatch.removed.map((r) => r.elementId).sort()).toEqual(["c-1", "d-1"]);
    expect(noMarkMatch.added.map((r) => r.elementId).sort()).toEqual(["d-2", "e-1"]);

    // Ambiguous duplicate mark "DUP-1" in current should NOT be guessed as rekeyed.
    const baseDupModel = buildAsBuiltModel();
    baseDupModel["x-old"] = partEl("x-old", "t.c", { x: 2000, y: 4000 }, { mark: "DUP-1" });
    const opsDupModel = buildAsBuiltModel();
    opsDupModel["x-new-1"] = partEl("x-new-1", "t.c", { x: 2000, y: 4000 }, { mark: "DUP-1" });
    opsDupModel["x-new-2"] = partEl("x-new-2", "t.c", { x: 3000, y: 4000 }, { mark: "DUP-1" });

    const dupDiff = compareAssetRegisters(assetRegister(baseDupModel), assetRegister(opsDupModel));
    expect(dupDiff.rekeyed).toEqual([]);
    expect(dupDiff.removed.map((r) => r.elementId)).toEqual(["x-old"]);
    expect(dupDiff.added.map((r) => r.elementId).sort()).toEqual(["x-new-1", "x-new-2"]);
    expect(dupDiff.warnings.some((w) => w.includes('Ambiguous mark(s) "DUP-1"'))).toBe(true);
  });

  it("warns honestly on identical copy/revision and mismatched or unset expectRoles", () => {
    const reg = assetRegister(buildAsBuiltModel());

    const sameCopy = compareAssetRegisters(reg, reg, {
      baselineCopyId: "m1~ops",
      currentCopyId: "m1~ops",
      baselineRevision: 10,
      currentRevision: 10,
      baselineRole: "design_record",
      currentRole: null,
      expectRoles: { baseline: "as_built", current: "operations" },
    });

    expect(sameCopy.unchangedCount).toBe(4);
    expect(sameCopy.counts.added).toBe(0);
    expect(sameCopy.counts.removed).toBe(0);
    expect(sameCopy.counts.changed).toBe(0);
    expect(sameCopy.current.copyRole).toBe("unset");
    expect(sameCopy.warnings).toEqual([
      "Baseline and current registers come from the same copy (m1~ops) at revision 10.",
      'Baseline copy role is "design_record", expected "as_built".',
      'Current copy role is unset; expected "operations".',
    ]);
  });

  it("supports fields subset filtering, limit truncation with full counts, and empty registers", () => {
    const baseModel = buildAsBuiltModel();
    const opsModel = buildOperationsModel();
    opsModel["e-2"] = partEl("e-2", "t.e", { x: 16_000, y: 2000 }, { mark: "VFD-2" });
    opsModel["e-3"] = partEl("e-3", "t.e", { x: 17_000, y: 2000 }, { mark: "VFD-3" });

    const limited = compareAssetRegisters(assetRegister(baseModel), assetRegister(opsModel), {
      fields: ["manufacturer", "model"],
      limit: 1,
    });

    expect(limited.comparedFields).toEqual(["manufacturer", "model"]);
    expect(limited.added).toHaveLength(1);
    expect(limited.counts.added).toBe(3);
    expect(limited.truncated).toEqual({
      limit: 1,
      added: true,
      removed: false,
      changed: false,
      rekeyed: false,
      any: true,
    });
    expect(limited.changed[0]?.changes.map((c) => c.field)).toEqual(["manufacturer", "model"]);

    const emptyReg: AssetRegister = assetRegister({});
    const emptyDiff = compareAssetRegisters(emptyReg, emptyReg);
    expect(emptyDiff.unchangedCount).toBe(0);
    expect(emptyDiff.counts.baselineAssets).toBe(0);
    expect(emptyDiff.counts.currentAssets).toBe(0);
    expect(emptyDiff.gaps.totalDelta).toBe(0);
    expect(emptyDiff.comparedFields).toEqual(ASSET_DIFF_FIELDS);
  });

  it("rejects invalid registers and options fail-closed", () => {
    const reg = assetRegister(buildAsBuiltModel());
    expect(compareAssetRegistersProblem(null, reg)).toMatch(/baseline must be an AssetRegister/);
    expect(compareAssetRegistersProblem(reg, {})).toMatch(/current\.rows/);
    expect(compareAssetRegistersProblem(reg, reg, { limit: 0 })).toMatch(/positive whole number/);
    expect(compareAssetRegistersProblem(reg, reg, { fields: [] })).toMatch(/non-empty list/);
    expect(compareAssetRegistersProblem(reg, reg, { fields: ["bogus" as never] })).toMatch(/unknown diff field/);
    expect(compareAssetRegistersProblem(reg, reg, { baselineRevision: -1 })).toMatch(/whole revision number/);
    expect(() => compareAssetRegisters(reg, reg, { unknownOpt: 1 } as never)).toThrow(/isn't an option/);
  });
});
