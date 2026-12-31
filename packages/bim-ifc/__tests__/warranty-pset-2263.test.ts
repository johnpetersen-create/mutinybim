/**
 * @jest-environment node
 *
 * #2263 Later Step 2: Asset handover product, warranty, service-life, and
 * occurrence serial fields written to standard buildingSMART IFC4 / IFC4X3
 * property sets (`Pset_ManufacturerTypeInformation`, `Pset_Warranty`,
 * `Pset_ServiceLife`, `Pset_ManufacturerOccurrence`) and read back cleanly
 * on IFC import (`readIfcSource` and `importIfc`).
 */
import {
  DEFAULT_SETTINGS,
  EXPECTED_LIFE_YEARS_PARAM,
  WARRANTY_START_PARAM,
  WARRANTY_YEARS_PARAM,
  asElementId,
  asRevision,
  assetRegister,
  landImport,
  partTypeIssues,
  withAssetCare,
  type BimElement,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import {
  MANUFACTURER_OCCURRENCE_PSET,
  MANUFACTURER_TYPE_PSET,
  SERVICE_LIFE_PSET,
  WARRANTY_PSET,
  danglingReferences,
  exportIfc,
  formatIsoYearsDuration,
  importIfc,
  parseIsoDurationYears,
  readIfcSource,
  readStep,
  type ReadEntity,
  type StepFile,
} from "../src";

const PROJECT = { id: "6f4b8e21-3a7d-4c92-b510-9e8a2f6d1c34", name: "Handover IFC Psets" };
const TIME_STAMP = "2026-12-31T00:00:00";
const SOURCE = {
  referenceId: "ref-handover",
  sourceKey: "handover-rt",
  sourceId: "handover-rt",
  label: "Handover round trip",
  disciplines: ["architecture", "mechanical", "electrical", "plumbing"],
};
const base = { version: 1, authoredRev: {} };
const id = asElementId;

const emptyModel = (): ModelState => ({
  modelId: "readback-2263",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

function ofType(file: StepFile, type: string): ReadEntity[] {
  return [...file.entities.values()].filter((e) => e.type === type);
}

function named(file: StepFile, type: string, name: string): ReadEntity {
  const hit = ofType(file, type).find((e) => e.args[2]?.kind === "string" && e.args[2].value === name);
  if (!hit) throw new Error(`no ${type} named ${name}`);
  return hit;
}

interface StepPropEntry {
  readonly type: string | null;
  readonly value: string | number | boolean | null;
}

function psetProps(file: StepFile, set: ReadEntity): Record<string, StepPropEntry> {
  const members = set.args[4];
  if (members?.kind !== "list") return {};
  const out: Record<string, StepPropEntry> = {};
  for (const m of members.items) {
    if (m.kind !== "ref") continue;
    const p = file.entities.get(m.id);
    if (!p || p.type !== "IFCPROPERTYSINGLEVALUE") continue;
    const name = p.args[0]?.kind === "string" ? p.args[0].value : null;
    if (!name) continue;
    const tok = p.args[2];
    if (tok?.kind === "typed") {
      const inner = tok.value;
      const val = inner.kind === "string" ? inner.value : inner.kind === "number" ? inner.value : inner.kind === "enum" ? (inner.value === "T" ? true : inner.value === "F" ? false : inner.value) : null;
      out[name] = { type: tok.type, value: val };
    } else {
      out[name] = { type: null, value: null };
    }
  }
  return out;
}

/** All Psets directly on an occurrence via IfcRelDefinesByProperties, preserving duplicates if any exist. */
function occurrencePsets(file: StepFile, entityId: number): Array<{ readonly name: string; readonly props: Record<string, StepPropEntry> }> {
  const out: Array<{ readonly name: string; readonly props: Record<string, StepPropEntry> }> = [];
  for (const rel of ofType(file, "IFCRELDEFINESBYPROPERTIES")) {
    const related = rel.args[4];
    const setRef = rel.args[5];
    if (related?.kind !== "list" || !related.items.some((t) => t.kind === "ref" && t.id === entityId) || setRef?.kind !== "ref") continue;
    const set = file.entities.get(setRef.id);
    if (set?.type !== "IFCPROPERTYSET" || set.args[2]?.kind !== "string") continue;
    out.push({ name: set.args[2].value, props: psetProps(file, set) });
  }
  return out;
}

/** All Psets attached to an Ifc*Type via HasPropertySets (args[5]), preserving duplicates if any exist. */
function typePsets(file: StepFile, typeEntity: ReadEntity): Array<{ readonly name: string; readonly props: Record<string, StepPropEntry> }> {
  const refs = typeEntity.args[5];
  if (refs?.kind !== "list") return [];
  const out: Array<{ readonly name: string; readonly props: Record<string, StepPropEntry> }> = [];
  for (const r of refs.items) {
    if (r.kind !== "ref") continue;
    const set = file.entities.get(r.id);
    if (set?.type !== "IFCPROPERTYSET" || set.args[2]?.kind !== "string") continue;
    out.push({ name: set.args[2].value, props: psetProps(file, set) });
  }
  return out;
}

function byPsetName(list: readonly { readonly name: string; readonly props: Record<string, StepPropEntry> }[]): Map<string, Record<string, StepPropEntry>> {
  const names = list.map((s) => s.name);
  expect(new Set(names).size).toBe(names.length);
  return new Map(list.map((s) => [s.name, s.props]));
}

function withoutMutinySets(text: string): string {
  const lines = text.split(/\r?\n/);
  const gone = new Set<string>();
  for (const line of lines) {
    const set = /^(#\d+)=IFC(?:PROPERTYSET|ELEMENTQUANTITY)\('[^']*',\$,'([^']*)'/.exec(line);
    if (set?.[1] && (set[2] ?? "").startsWith("MutinyBIM_")) gone.add(set[1]);
  }
  return lines
    .filter((line) => {
      if (gone.has(line.split("=")[0] ?? "")) return false;
      const rel = /=IFCRELDEFINESBYPROPERTIES\(.*,(#\d+)\);$/.exec(line);
      return !(rel?.[1] && gone.has(rel[1]));
    })
    .map((line) =>
      /^#\d+=IFC\w+TYPE\(/.test(line)
        ? line.replace(/\((#\d+(?:,#\d+)*)\)/, (_all, ids: string) => {
            const kept = ids.split(",").filter((x) => !gone.has(x));
            return kept.length > 0 ? `(${kept.join(",")})` : "$";
          })
        : line,
    )
    .join("\n");
}

function basePartDef(familyName: string, typeName: string, category: PartTypeDefinition["category"]): PartTypeDefinition {
  return {
    familyName,
    typeName,
    category,
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [800, 600, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [800, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function makeModel(elements: readonly BimElement[]): ModelState {
  return {
    modelId: "handover-2263",
    revision: asRevision(1),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("ISO 8601 duration helpers for warranty and service life", () => {
  it("formats whole years, whole months, and fractional service lives and parses them back cleanly", () => {
    expect(formatIsoYearsDuration(5)).toBe("P5Y");
    expect(formatIsoYearsDuration(20)).toBe("P20Y");
    expect(formatIsoYearsDuration(1.5)).toBe("P1Y6M");
    expect(formatIsoYearsDuration(0.5)).toBe("P6M");
    expect(formatIsoYearsDuration(1 / 12)).toBe("P1M");
    expect(formatIsoYearsDuration(12.3)).toBe("P12.3Y");

    expect(parseIsoDurationYears("P5Y")).toBe(5);
    expect(parseIsoDurationYears("P20Y")).toBe(20);
    expect(parseIsoDurationYears("P1Y6M")).toBe(1.5);
    expect(parseIsoDurationYears("P18M")).toBe(1.5);
    expect(parseIsoDurationYears("P6M")).toBe(0.5);
    expect(parseIsoDurationYears("P1M")).toBe(1 / 12);
    expect(parseIsoDurationYears("p2y6m")).toBe(2.5);
    expect(parseIsoDurationYears("P12.3Y")).toBe(12.3);
  });

  it("fails closed on zero, negative, non-finite, or malformed durations", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(formatIsoYearsDuration(bad)).toBeNull();
    for (const bad of ["", "P", "P0Y", "P0M", "-P5Y", "5 years", "invalid", null, undefined, 5]) expect(parseIsoDurationYears(bad)).toBeNull();
  });
});

describe("IFC handover Psets: Pset_ManufacturerTypeInformation, Pset_Warranty, Pset_ServiceLife, Pset_ManufacturerOccurrence", () => {
  it("emits valid IFC4X3 Psets with exact STEP types, zero duplicate Psets, and zero dangling references", () => {
    const ahuDef = withAssetCare(
      {
        ...basePartDef("Air handler", "AHU-2000", "mechanical_equipment"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
          { name: "model", label: "Model label", kind: "text" },
          { name: "article_number", label: "Article number", kind: "text" },
          { name: "production_year", label: "Production year", kind: "text" },
          { name: "warranty_identifier", label: "Warranty identifier", kind: "text" },
          { name: "warranty_notes", label: "Warranty notes", kind: "text" },
          { name: "warranty_provider", label: "Warranty provider", kind: "text" },
          { name: "warranty_exclusions", label: "Warranty exclusions", kind: "text" },
          { name: "is_extended_warranty", label: "Extended warranty", kind: "boolean" },
        ],
        typeValues: {
          manufacturer: "Example Air Co.",
          model_number: "EA-2000",
          model: "Modular Rooftop Series",
          article_number: "ART-9981",
          production_year: "2026",
          warranty_identifier: "WR-2027-001",
          warranty_notes: "Parts and compressor coverage for 5 years.",
          warranty_provider: "Example Air Service Desk",
          warranty_exclusions: "Consumable filters and belts excluded.",
          is_extended_warranty: true,
        },
        instanceParams: [
          { name: "serial_number", label: "Serial number", kind: "text" },
          { name: "barcode", label: "Barcode", kind: "text" },
          { name: "batch_reference", label: "Batch reference", kind: "text" },
        ],
      },
      { warrantyStart: "2027-06-01", warrantyYears: 5, expectedLifeYears: 20 },
    );

    const model = makeModel([
      { ...base, id: id("lvl-1"), kind: "level", name: "Level 1", elevationMm: 0 },
      { ...base, id: id("pt-ahu"), kind: "part_type", definition: ahuDef },
      {
        ...base,
        id: id("ahu-1"),
        kind: "part",
        typeId: id("pt-ahu"),
        levelId: id("lvl-1"),
        position: { x: 1000, y: 1000 },
        offsetMm: 0,
        rotationDeg: 0,
        mark: "AHU-1",
        values: { serial_number: "SN-AHU-0001", barcode: "0012345678905", batch_reference: "LOT-2026-Q4" },
      },
    ]);

    const exported = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(exported.text);
    expect(danglingReferences(file)).toEqual([]);

    const ahuTypeEntity = named(file, "IFCUNITARYEQUIPMENTTYPE", "AHU-2000");
    const tSets = byPsetName(typePsets(file, ahuTypeEntity));

    expect(tSets.get(MANUFACTURER_TYPE_PSET)).toEqual({
      Manufacturer: { type: "IFCLABEL", value: "Example Air Co." },
      ModelReference: { type: "IFCLABEL", value: "EA-2000" },
      ModelLabel: { type: "IFCLABEL", value: "Modular Rooftop Series" },
      ArticleNumber: { type: "IFCIDENTIFIER", value: "ART-9981" },
      ProductionYear: { type: "IFCLABEL", value: "2026" },
    });
    expect(tSets.get(WARRANTY_PSET)).toEqual({
      WarrantyIdentifier: { type: "IFCIDENTIFIER", value: "WR-2027-001" },
      WarrantyStartDate: { type: "IFCDATE", value: "2027-06-01" },
      WarrantyEndDate: { type: "IFCDATE", value: "2032-06-01" },
      WarrantyPeriod: { type: "IFCDURATION", value: "P5Y" },
      WarrantyContent: { type: "IFCTEXT", value: "Parts and compressor coverage for 5 years." },
      PointOfContact: { type: "IFCLABEL", value: "Example Air Service Desk" },
      Exclusions: { type: "IFCTEXT", value: "Consumable filters and belts excluded." },
      IsExtendedWarranty: { type: "IFCBOOLEAN", value: true },
    });
    expect(tSets.get(SERVICE_LIFE_PSET)).toEqual({
      ServiceLifeDuration: { type: "IFCDURATION", value: "P20Y" },
    });
    // Pset_ManufacturerOccurrence is occurrence-only and never attached to an Ifc*Type.
    expect(tSets.has(MANUFACTURER_OCCURRENCE_PSET)).toBe(false);

    const ahuInstance = named(file, "IFCUNITARYEQUIPMENT", "AHU-1");
    const iSets = byPsetName(occurrencePsets(file, ahuInstance.id));
    expect(iSets.get(MANUFACTURER_OCCURRENCE_PSET)).toEqual({
      SerialNumber: { type: "IFCIDENTIFIER", value: "SN-AHU-0001" },
      BarCode: { type: "IFCIDENTIFIER", value: "0012345678905" },
      BatchReference: { type: "IFCIDENTIFIER", value: "LOT-2026-Q4" },
    });
    // No redundant Pset_Warranty on occurrence when warranty lives cleanly on the type.
    expect(iSets.has(WARRANTY_PSET)).toBe(false);
  });

  it("emits NO Pset_Warranty, Pset_ServiceLife, or Pset_ManufacturerOccurrence when fields are absent or invalid (fail closed)", () => {
    const bareDef = basePartDef("Panelboard", "Bare 100A", "electrical_equipment");
    const invalidDef: PartTypeDefinition = {
      ...basePartDef("Fan", "Bad Care Fan", "mechanical_equipment"),
      typeParams: [
        { name: "model_number", label: "Model", kind: "text" },
        { name: WARRANTY_START_PARAM, label: "Warranty start (YYYY-MM-DD)", kind: "text" },
        { name: WARRANTY_YEARS_PARAM, label: "Warranty (years)", kind: "number" },
        { name: EXPECTED_LIFE_YEARS_PARAM, label: "Expected life (years)", kind: "number" },
      ],
      typeValues: {
        model_number: "   ",
        [WARRANTY_START_PARAM]: "2027-02-30",
        [WARRANTY_YEARS_PARAM]: -2,
        [EXPECTED_LIFE_YEARS_PARAM]: 0,
      },
      instanceParams: [{ name: "serial_number", label: "Serial number", kind: "text" }],
    };

    const model = makeModel([
      { ...base, id: id("lvl-1"), kind: "level", name: "Level 1", elevationMm: 0 },
      { ...base, id: id("pt-bare"), kind: "part_type", definition: bareDef },
      { ...base, id: id("pt-bad"), kind: "part_type", definition: invalidDef },
      { ...base, id: id("p-bare"), kind: "part", typeId: id("pt-bare"), levelId: id("lvl-1"), position: { x: 1000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "LP-BARE", values: {} },
      { ...base, id: id("p-bad"), kind: "part", typeId: id("pt-bad"), levelId: id("lvl-1"), position: { x: 3000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "EF-BAD", values: { serial_number: "   " } },
    ]);

    const file = readStep(exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text);
    const allPsetNames = ofType(file, "IFCPROPERTYSET").map((s) => (s.args[2]?.kind === "string" ? s.args[2].value : ""));
    expect(allPsetNames).not.toContain(WARRANTY_PSET);
    expect(allPsetNames).not.toContain(SERVICE_LIFE_PSET);
    expect(allPsetNames).not.toContain(MANUFACTURER_OCCURRENCE_PSET);
    expect(allPsetNames).not.toContain(MANUFACTURER_TYPE_PSET);
  });

  it("handles per-unit warranty start and instance overrides taking precedence over type values (matching assetRegister)", () => {
    const pumpDef = withAssetCare(
      {
        ...basePartDef("Circulating pump", "CP-2 Inline", "mechanical_equipment"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
        ],
        typeValues: { manufacturer: "Example Pumps", model_number: "CP-2" },
        instanceParams: [{ name: "serial_number", label: "Serial number", kind: "text" }],
      },
      { warrantyStartPerUnit: true, warrantyYears: 1.5, expectedLifeYears: 15 },
    );

    const heaterDef = withAssetCare(
      {
        ...basePartDef("Water heater", "WH-50", "plumbing_fixture"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
        ],
        typeValues: { manufacturer: "Example Water Co.", model_number: "WH-50" },
      },
      { warrantyStart: "2027-01-01", warrantyYears: 2 },
    );

    const model = makeModel([
      { ...base, id: id("lvl-1"), kind: "level", name: "Level 1", elevationMm: 0 },
      { ...base, id: id("pt-pump"), kind: "part_type", definition: pumpDef },
      { ...base, id: id("pt-heater"), kind: "part_type", definition: heaterDef },
      { ...base, id: id("pump-1"), kind: "part", typeId: id("pt-pump"), levelId: id("lvl-1"), position: { x: 1000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: { [WARRANTY_START_PARAM]: "2027-07-15", serial_number: "SN-P1" } },
      { ...base, id: id("pump-2"), kind: "part", typeId: id("pt-pump"), levelId: id("lvl-1"), position: { x: 3000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "P-2", values: {} },
      // Instance override on heater-2 replaces type warranty start and recalculates WarrantyEndDate.
      { ...base, id: id("heater-1"), kind: "part", typeId: id("pt-heater"), levelId: id("lvl-1"), position: { x: 5000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "WH-1", values: {} },
      { ...base, id: id("heater-2"), kind: "part", typeId: id("pt-heater"), levelId: id("lvl-1"), position: { x: 7000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "WH-2", values: { [WARRANTY_START_PARAM]: "2028-03-15" } },
    ]);

    const text = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text;
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);

    const pumpType = ofType(file, "IFCPUMPTYPE")[0] ?? named(file, "IFCUNITARYEQUIPMENTTYPE", "CP-2 Inline");
    const ptSets = byPsetName(typePsets(file, pumpType));
    expect(ptSets.get(WARRANTY_PSET)).toEqual({
      WarrantyPeriod: { type: "IFCDURATION", value: "P1Y6M" },
    });
    expect(ptSets.get(SERVICE_LIFE_PSET)).toEqual({
      ServiceLifeDuration: { type: "IFCDURATION", value: "P15Y" },
    });

    const source = readIfcSource(text, SOURCE);
    const p1 = source.products.find((p) => p.name === "P-1");
    const p2 = source.products.find((p) => p.name === "P-2");
    const wh1 = source.products.find((p) => p.name === "WH-1");
    const wh2 = source.products.find((p) => p.name === "WH-2");

    expect(p1?.properties[WARRANTY_PSET]).toEqual({
      WarrantyPeriod: "P1Y6M",
      WarrantyStartDate: "2027-07-15",
      WarrantyEndDate: "2029-01-15",
    });
    expect(p1?.properties[MANUFACTURER_OCCURRENCE_PSET]).toEqual({ SerialNumber: "SN-P1" });
    expect(p2?.properties[WARRANTY_PSET]).toEqual({ WarrantyPeriod: "P1Y6M" });
    expect(p2?.properties[MANUFACTURER_OCCURRENCE_PSET]).toBeUndefined();

    expect(wh1?.properties[WARRANTY_PSET]).toEqual({
      WarrantyPeriod: "P2Y",
      WarrantyStartDate: "2027-01-01",
      WarrantyEndDate: "2029-01-01",
    });
    expect(wh2?.properties[WARRANTY_PSET]).toEqual({
      WarrantyPeriod: "P2Y",
      WarrantyStartDate: "2028-03-15",
      WarrantyEndDate: "2030-03-15",
    });
  });

  it("round-trips through importIfc and restores exact assetRegister handover fields with zero unnamed/misfit notes", () => {
    const heaterDef = withAssetCare(
      {
        ...basePartDef("Water heater", "50 gal", "plumbing_fixture"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
          { name: "warranty_notes", label: "Warranty notes", kind: "text" },
          { name: "warranty_provider", label: "Warranty provider", kind: "text" },
        ],
        typeValues: {
          manufacturer: "Example Water Co.",
          model_number: "WH-50",
          warranty_notes: "Tank and element parts covered.",
          warranty_provider: "Example Water Support",
        },
      },
      {
        warrantyStart: "2027-06-01",
        warrantyYears: 3,
        expectedLifeYears: 12,
        maintenance: [{ task: "Flush tank", intervalMonths: 12, reference: "O&M 3.1" }],
      },
    );
    const pumpDef = withAssetCare(
      {
        ...basePartDef("Circulating pump", "Inline pump", "mechanical_equipment"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
        ],
        typeValues: { manufacturer: "Example Pumps", model_number: "CP-2" },
        instanceParams: [{ name: "serial_number", label: "Serial number", kind: "text" }],
      },
      { warrantyStartPerUnit: true, warrantyYears: 1.5, expectedLifeYears: 15 },
    );
    const panelDef = withAssetCare(
      {
        ...basePartDef("Panelboard", "225 A", "electrical_equipment"),
        typeParams: [{ name: "manufacturer", label: "Manufacturer", kind: "text" }],
        typeValues: { manufacturer: "Example Electric" },
      },
      { expectedLifeYears: 30 },
    );

    const model = makeModel([
      { ...base, id: id("lvl-1"), kind: "level", name: "Level 1", elevationMm: 0 },
      { ...base, id: id("pt-h"), kind: "part_type", definition: heaterDef },
      { ...base, id: id("pt-p"), kind: "part_type", definition: pumpDef },
      { ...base, id: id("pt-e"), kind: "part_type", definition: panelDef },
      { ...base, id: id("wh-1"), kind: "part", typeId: id("pt-h"), levelId: id("lvl-1"), position: { x: 1000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "WH-1", values: {} },
      { ...base, id: id("p-1"), kind: "part", typeId: id("pt-p"), levelId: id("lvl-1"), position: { x: 3000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: { [WARRANTY_START_PARAM]: "2027-07-15", serial_number: "SN-CP2-01" } },
      { ...base, id: id("lp-1"), kind: "part", typeId: id("pt-e"), levelId: id("lvl-1"), position: { x: 5000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "LP-1", values: {} },
    ]);

    const originalRegister = assetRegister(model.elements);
    const text = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text;

    const plan = importIfc(text, { model: emptyModel(), ...SOURCE });
    expect(plan.report.notes.filter((n) => n.includes("brought in as"))).toEqual([]);
    const landed = landImport(emptyModel(), plan.records);
    expect(landed.dropped).toEqual([]);

    for (const el of Object.values(landed.model.elements)) {
      if (el.kind === "part_type") expect(partTypeIssues(el.definition)).toEqual([]);
    }

    const roundTrippedRegister = assetRegister(landed.model.elements);
    const summaryOf = (reg: ReturnType<typeof assetRegister>) =>
      reg.rows.map((r) => ({
        mark: r.mark,
        manufacturer: r.manufacturer,
        model: r.model,
        warrantyStart: r.warrantyStart,
        warrantyYears: r.warrantyYears,
        warrantyEnd: r.warrantyEnd,
        expectedLifeYears: r.expectedLifeYears,
        maintenance: r.maintenance,
      }));
    expect(summaryOf(roundTrippedRegister)).toEqual(summaryOf(originalRegister));

    const importedPump = Object.values(landed.model.elements).find((e): e is PartInstance => e.kind === "part" && e.mark === "P-1");
    expect(importedPump?.values).toEqual({ [WARRANTY_START_PARAM]: "2027-07-15", serial_number: "SN-CP2-01" });

    // Strip every MutinyBIM_* set (simulating an external IFC file from another authoring tool):
    // standard Pset_ManufacturerTypeInformation, Pset_Warranty, Pset_ServiceLife, and
    // Pset_ManufacturerOccurrence still round-trip cleanly without MutinyBIM_ParameterKeys.
    const stripped = withoutMutinySets(text);
    expect(stripped).not.toContain("'MutinyBIM_");
    const extPlan = importIfc(stripped, { model: emptyModel(), ...SOURCE });
    expect(extPlan.report.notes.filter((n) => n.includes("brought in as"))).toEqual([]);
    const extLanded = landImport(emptyModel(), extPlan.records);
    expect(extLanded.dropped).toEqual([]);
    const extPump = Object.values(extLanded.model.elements).find((e): e is PartInstance => e.kind === "part" && e.mark === "P-1");
    expect(extPump?.values).toEqual({ [WARRANTY_START_PARAM]: "2027-07-15", serial_number: "SN-CP2-01" });
    const extHeaterType = Object.values(extLanded.model.elements).find((e): e is PartTypeElement => e.kind === "part_type" && e.definition.typeName === "50 gal");
    expect(extHeaterType?.definition.typeValues).toMatchObject({
      manufacturer: "Example Water Co.",
      model_number: "WH-50",
      [WARRANTY_START_PARAM]: "2027-06-01",
      [WARRANTY_YEARS_PARAM]: 3,
      [EXPECTED_LIFE_YEARS_PARAM]: 12,
      warranty_notes: "Tank and element parts covered.",
      warranty_provider: "Example Water Support",
    });
  });

  it("works identically for a second consumer (non-MEP generic/architectural part) with zero trade-specific branching", () => {
    const millworkDef = withAssetCare(
      {
        ...basePartDef("Reception desk", "Custom Walnut", "generic"),
        typeParams: [
          { name: "manufacturer", label: "Manufacturer", kind: "text" },
          { name: "model_number", label: "Model", kind: "text" },
        ],
        typeValues: { manufacturer: "Example Millwork", model_number: "RW-400" },
        instanceParams: [{ name: "serial_number", label: "Serial number", kind: "text" }],
      },
      { warrantyStart: "2027-09-01", warrantyYears: 2, expectedLifeYears: 25 },
    );

    const model = makeModel([
      { ...base, id: id("lvl-1"), kind: "level", name: "Level 1", elevationMm: 0 },
      { ...base, id: id("pt-desk"), kind: "part_type", definition: millworkDef },
      { ...base, id: id("desk-1"), kind: "part", typeId: id("pt-desk"), levelId: id("lvl-1"), position: { x: 2000, y: 2000 }, offsetMm: 0, rotationDeg: 0, mark: "F-01", values: { serial_number: "MW-2027-88" } },
    ]);

    const text = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP }).text;
    const read = readIfcSource(text, SOURCE).products.find((p) => p.name === "F-01");
    expect(read?.properties[MANUFACTURER_TYPE_PSET]).toEqual({ Manufacturer: "Example Millwork", ModelReference: "RW-400" });
    expect(read?.properties[WARRANTY_PSET]).toEqual({ WarrantyStartDate: "2027-09-01", WarrantyEndDate: "2029-09-01", WarrantyPeriod: "P2Y" });
    expect(read?.properties[SERVICE_LIFE_PSET]).toEqual({ ServiceLifeDuration: "P25Y" });
    expect(read?.properties[MANUFACTURER_OCCURRENCE_PSET]).toEqual({ SerialNumber: "MW-2027-88" });
  });
});
