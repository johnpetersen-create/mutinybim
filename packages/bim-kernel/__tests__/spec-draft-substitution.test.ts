/**
 * @jest-environment node
 *
 * #2346: brand-neutral specification draft and substitution equivalence check.
 * Both are strictly read-only kernel primitives.
 */
import {
  asElementId,
  checkSubstitution,
  componentCatalogDigest,
  draftBrandNeutralSpec,
  type BimElement,
  type ComponentCatalog,
  type ElementId,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
  type RequirementStateElement,
} from "../src";
import { floor } from "./g7-fixtures";

function sampleModel(): { readonly model: ModelState; readonly typeId: ElementId; readonly partId: ElementId } {
  const base = floor("spec-draft-sub");
  const elements: Record<string, BimElement> = { ...base.elements };
  const typeId = asElementId("PT-UNIT-1");
  const partId = asElementId("EQ-1");

  const pt: PartTypeElement & { readonly classification: readonly { readonly system: string; readonly code: string }[] } = {
    id: typeId,
    kind: "part_type",
    version: 1,
    authoredRev: {},
    classification: [{ system: "csi", code: "23 74 13" }],
    definition: {
      familyName: "AcmeCorp SuperCool 9000",
      typeName: "SC-9000-PRO",
      category: "mechanical_equipment",
      typeParams: [
        { name: "manufacturer", label: "Manufacturer", kind: "text" },
        { name: "model_number", label: "Model Number", kind: "text" },
        { name: "catalog_number", label: "Catalog Number", kind: "text" },
        { name: "vendor", label: "Vendor", kind: "text" },
        { name: "sku", label: "SKU", kind: "text" },
        { name: "cut_sheet_url", label: "Cut Sheet URL", kind: "text" },
        { name: "brand", label: "Brand", kind: "text" },
        { name: "cooling_output", label: "Cooling output", kind: "number", unit: "kW" },
        { name: "pressure_drop", label: "Pressure drop", kind: "number", unit: "Pa" },
        { name: "enclosure_rating", label: "Enclosure rating", kind: "choice", choices: ["indoor", "weatherproof", "coastal"] },
        { name: "sound_power_db", label: "Sound power", kind: "number" },
      ],
      typeValues: {
        manufacturer: "AcmeCorp Thermal Systems",
        model_number: "SC-9000-PRO",
        catalog_number: "CAT-9000-XY",
        vendor: "Apex Distributors LLC",
        sku: "SKU-778899",
        cut_sheet_url: "https://acmecorp.example/sc9000.pdf",
        brand: "SuperCool",
        cooling_output: 150,
        pressure_drop: 250,
        enclosure_rating: "weatherproof",
      },
      instanceParams: [
        { name: "design_airflow", label: "Design airflow", kind: "number", unit: "L/s" },
        { name: "install_note", label: "Install note", kind: "text" },
      ],
      connectors: [
        {
          id: "supply_air",
          label: "Supply discharge",
          domain: "duct",
          systemKind: "supply_air",
          position: [600, 0, 500],
          direction: [1, 0, 0],
          shape: "rect",
          width: 800,
          height: 400,
          flowDirection: "out",
          role: "source",
        },
        {
          id: "power_in",
          label: "Power connection",
          domain: "electrical",
          systemKind: "power",
          position: [-600, 0, 300],
          direction: [-1, 0, 0],
          shape: "none",
          voltage: 480,
          poles: 3,
          role: "load",
        },
      ],
      geometry: [
        { kind: "box", center: [0, 0, 500], size: [1200, 800, 1000] },
      ],
      symbol: [],
      tagFields: ["mark"],
      source: { kind: "cut_sheet", fileName: "AcmeCorp_SC9000_CutSheet.pdf" },
    },
  };

  const part: PartInstance = {
    id: partId,
    kind: "part",
    version: 1,
    authoredRev: {},
    typeId,
    levelId: asElementId("L1"),
    position: { x: 1000, y: 1000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "AHU-1",
    values: {
      design_airflow: 5000,
      install_note: "Use AcmeCorp Thermal Systems mounting kit",
    },
  };

  const reqState: RequirementStateElement = {
    id: asElementId("req-seismic"),
    kind: "requirement_state",
    version: 1,
    authoredRev: {},
    state: {
      requirementId: `project:R-1:seismic_importance:${partId}`,
      status: "verified",
      value: 1.5,
      reason: "Essential facility equipment anchor factor",
      by: "Engineer",
    },
  };

  const withdrawnReq: RequirementStateElement = {
    id: asElementId("req-withdrawn"),
    kind: "requirement_state",
    version: 1,
    authoredRev: {},
    state: {
      requirementId: `project:R-2:obsolete_limit:${partId}`,
      status: "withdrawn",
      value: 99,
      reason: "Superseded",
      by: "Engineer",
    },
  };

  elements[typeId] = pt;
  elements[partId] = part;
  elements[reqState.id] = reqState;
  elements[withdrawnReq.id] = withdrawnReq;

  return { model: { ...base, elements }, typeId, partId };
}

describe("brand-neutral specification draft (#2346)", () => {
  const { model, partId, typeId } = sampleModel();

  it("strips all proprietary identifiers without leaking them and preserves neutral parameters, dimensions, ports, classifications and requirement records", () => {
    const draft = draftBrandNeutralSpec(model.elements, {
      elementIds: [partId],
      directions: {
        cooling_output: "min",
        pressure_drop: "max",
        design_airflow: "min",
        enclosure_rating: "enum",
      },
      expectedFields: [
        { key: "efficiency_cop", label: "Minimum COP", direction: "min" },
      ],
      basisOfDesignNotes: "Derived from preliminary basis-of-design schedule.",
      revision: 7,
    });

    // Proprietary identifiers must NOT appear in neutralText or requirements.
    const serializedRequirements = JSON.stringify(draft.requirements);
    const forbidden = [
      "AcmeCorp",
      "SC-9000-PRO",
      "CAT-9000-XY",
      "Apex Distributors",
      "SKU-778899",
      "acmecorp.example",
      "SuperCool",
      "AcmeCorp_SC9000_CutSheet.pdf",
    ];
    for (const token of forbidden) {
      expect(draft.neutralText).not.toContain(token);
      expect(serializedRequirements).not.toContain(token);
      expect(JSON.stringify(draft.strippedFields)).not.toContain(token);
    }

    // Stripped fields list reports every proprietary field by name & canonical key.
    const canonicalStripped = new Set(draft.strippedFields.map((f) => f.canonicalKey));
    expect(canonicalStripped).toEqual(new Set(["manufacturer", "modelNumber", "catalogNumber", "vendor", "sku", "cutSheetUrl", "brand"]));
    // Also caught the instance note referencing the stripped manufacturer name.
    expect(draft.strippedFields.some((f) => f.field === "install_note" && f.sourceKind === "instance")).toBe(true);

    // Classifications preserved.
    expect(draft.classifications).toEqual([{ system: "csi", code: "23 74 13", source: "type" }]);

    // Requirements preserved with honest sources.
    const byKey = new Map(draft.requirements.map((r) => [r.key, r]));
    expect(byKey.get("cooling_output")).toMatchObject({ value: 150, unit: "kW", direction: "min", source: "type" });
    expect(byKey.get("pressure_drop")).toMatchObject({ value: 250, unit: "Pa", direction: "max", source: "type" });
    expect(byKey.get("design_airflow")).toMatchObject({ value: 5000, unit: "L/s", direction: "min", source: "instance" });
    expect(byKey.get("enclosure_rating")).toMatchObject({ direction: "enum", allowedValues: ["indoor", "weatherproof", "coastal"], source: "type" });
    expect(byKey.get("overall_length")).toMatchObject({ value: 1200, unit: "mm", direction: "max" });
    expect(byKey.get("overall_width")).toMatchObject({ value: 800, unit: "mm", direction: "max" });
    expect(byKey.get("overall_height")).toMatchObject({ value: 1000, unit: "mm", direction: "max" });
    expect(byKey.get("seismic_importance")).toMatchObject({ value: 1.5, source: "requirement_record" });
    expect(byKey.has("obsolete_limit")).toBe(false);

    // Service connections preserved (including connector attributes like voltage & poles).
    expect(byKey.get("connection:supply_air")?.connection).toMatchObject({
      portId: "supply_air",
      domain: "duct",
      systemKind: "supply_air",
      shape: "rect",
      widthMm: 800,
      heightMm: 400,
      flowDirection: "out",
      role: "source",
    });
    expect(byKey.get("connection:power_in")?.connection).toMatchObject({
      portId: "power_in",
      domain: "electrical",
      systemKind: "power",
      poles: 3,
      attributes: { voltage: 480 },
    });

    // Unstated declared parameter (sound_power_db) and missing expected field (efficiency_cop) are honestly flagged in gaps.
    expect(byKey.get("sound_power_db")).toMatchObject({ source: "unstated", value: null });
    expect(byKey.get("efficiency_cop")).toMatchObject({ source: "unstated", value: null });
    expect(draft.gaps.map((g) => g.key)).toEqual(expect.arrayContaining(["sound_power_db", "efficiency_cop"]));

    // Separate basisOfDesign audit trace preserves source ids, revision, digest, and notes.
    expect(draft.basisOfDesign).toMatchObject({
      elementIds: [partId],
      typeIds: [typeId],
      revision: 7,
      notes: "Derived from preliminary basis-of-design schedule.",
    });
    expect(draft.basisOfDesign.contentDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(draft.basisOfDesign.items[0]).toMatchObject({ id: partId, typeId, familyName: "AcmeCorp SuperCool 9000", typeName: "SC-9000-PRO" });
  });

  it("refuses fail-closed on empty selection, unknown ids, invalid direction, invalid unit, or proprietary explicit key", () => {
    expect(() => draftBrandNeutralSpec(model.elements, {})).toThrow(/Select at least one/);
    expect(() => draftBrandNeutralSpec(model.elements, { elementIds: ["missing-id"] })).toThrow(/not in the model/);
    expect(() => draftBrandNeutralSpec(model.elements, { typeIds: [partId] })).toThrow(/not a part_type or element_type/);
    expect(() => draftBrandNeutralSpec(model.elements, {
      elementIds: [partId],
      directions: { cooling_output: "approx" as never },
    })).toThrow(/must be one of/);
    expect(() => draftBrandNeutralSpec(model.elements, {
      elementIds: [partId],
      requirements: [{ key: "cooling_output", direction: "min", value: 150, unit: "not_a_unit" }],
    })).toThrow(/not a recognized unit code/);
    expect(() => draftBrandNeutralSpec(model.elements, {
      elementIds: [partId],
      requirements: [{ key: "manufacturer", direction: "exact", value: "OtherCo" }],
    })).toThrow(/proprietary identifier/);
  });
});

describe("substitution equivalence check (#2346)", () => {
  const { model, partId } = sampleModel();

  const cleanDraft = () => draftBrandNeutralSpec(model.elements, {
    elementIds: [partId],
    directions: {
      cooling_output: "min",
      pressure_drop: "max",
      design_airflow: "min",
      enclosure_rating: "enum",
      seismic_importance: "min",
    },
    tolerances: {
      overall_length: { plusMinus: 25 },
    },
    requirements: [
      // Provide an explicit rating for sound_power_db so all requirements are stated for equivalence testing.
      { key: "sound_power_db", label: "Sound power", category: "rating", direction: "max", value: 78 },
    ],
  });

  const matchingConnections = [
    { portId: "supply_air", domain: "duct", systemKind: "supply_air", shape: "rect" as const, width: { value: 800, unit: "mm" }, height: { value: 400, unit: "mm" }, flowDirection: "out" as const, role: "source" as const },
    { portId: "power_in", domain: "electrical", systemKind: "power", shape: "none" as const, poles: 3, role: "load" as const, attributes: { voltage: 480 } },
  ];

  it("marks an equivalent substitute with unit conversion as equivalent (meets/exceeds) and builds a read-only divergenceDraft", () => {
    const draft = cleanDraft();
    const res = checkSubstitution(model.elements, {
      specDraft: draft,
      proposed: {
        label: "BetaAir BA-160",
        values: {
          cooling_output: { value: 160_000, unit: "W" }, // 160 kW > 150 kW -> exceeds
          pressure_drop: { value: 0.22, unit: "kPa" }, // 220 Pa < 250 Pa -> exceeds
          design_airflow: { value: 5000, unit: "L/s" }, // exact -> meets
          enclosure_rating: "coastal", // in allowed enum -> meets
          sound_power_db: 75, // < 78 -> exceeds
          overall_length: { value: 1215, unit: "mm" }, // within 1200 ± 25 mm -> meets
          overall_width: { value: 790, unit: "mm" }, // < 800 mm -> exceeds
          overall_height: { value: 1, unit: "m" }, // 1000 mm == 1000 mm -> meets
          seismic_importance: 1.5, // meets
        },
        connections: matchingConnections,
      },
    });

    expect(res.overallStatus).toBe("equivalent");
    expect(res.totals.shortfall).toBe(0);
    expect(res.totals.incompatible).toBe(0);
    expect(res.totals.unverified).toBe(0);
    expect(res.totals.exceeds).toBeGreaterThanOrEqual(3);
    expect(res.divergenceDraft.requiresHumanApproval).toBe(true);
    expect(res.divergenceDraft.exceptions).toEqual([]);
    expect(res.divergenceDraft.recordDivergenceSpec).toMatchObject({
      elementIds: [partId],
      approvedProduct: { label: "BetaAir BA-160" },
    });
  });

  it("flags lower capacity and oversized dimensions as shortfalls", () => {
    const draft = cleanDraft();
    const res = checkSubstitution(model.elements, {
      specDraft: draft,
      proposed: {
        label: "Undersized Unit U-120",
        values: {
          cooling_output: { value: 120, unit: "kW" }, // shortfall (-30 kW)
          pressure_drop: { value: 300, unit: "Pa" }, // shortfall (+50 Pa over max)
          design_airflow: { value: 5000, unit: "L/s" },
          enclosure_rating: "weatherproof",
          sound_power_db: 78,
          overall_length: { value: 1260, unit: "mm" }, // outside 1200 ± 25 mm -> shortfall
          overall_width: { value: 800, unit: "mm" },
          overall_height: { value: 1000, unit: "mm" },
          seismic_importance: 1.5,
        },
        connections: matchingConnections,
      },
    });

    expect(res.overallStatus).toBe("shortfalls");
    const byKey = new Map(res.items.map((i) => [i.key, i]));
    expect(byKey.get("cooling_output")).toMatchObject({ status: "shortfall", delta: -30 });
    expect(byKey.get("pressure_drop")).toMatchObject({ status: "shortfall", delta: 50 });
    expect(byKey.get("overall_length")).toMatchObject({ status: "shortfall", delta: 60 });
    expect(res.divergenceDraft.exceptions.length).toBe(3);
  });

  it("flags wrong voltage/connection or enum mismatch as incompatible", () => {
    const draft = cleanDraft();
    const res = checkSubstitution(model.elements, {
      specDraft: draft,
      proposed: {
        label: "Wrong-Power Unit W-208",
        values: {
          cooling_output: { value: 155, unit: "kW" },
          pressure_drop: { value: 240, unit: "Pa" },
          design_airflow: { value: 5000, unit: "L/s" },
          enclosure_rating: "hazardous_unlisted",
          sound_power_db: 76,
          overall_length: { value: 1200, unit: "mm" },
          overall_width: { value: 800, unit: "mm" },
          overall_height: { value: 1000, unit: "mm" },
          seismic_importance: 1.5,
        },
        connections: [
          matchingConnections[0]!,
          { portId: "power_in", domain: "electrical", systemKind: "power", shape: "none", poles: 3, role: "load", attributes: { voltage: 208 } },
        ],
      },
    });

    expect(res.overallStatus).toBe("incompatible");
    const byKey = new Map(res.items.map((i) => [i.key, i]));
    expect(byKey.get("enclosure_rating")?.status).toBe("incompatible");
    expect(byKey.get("connection:power_in")?.status).toBe("incompatible");
    expect(byKey.get("connection:power_in")?.words).toMatch(/voltage is 208, requires 480/);
  });

  it("marks missing ratings, incompatible units, or unstated spec fields as unverified (never equivalent)", () => {
    const draft = cleanDraft();
    const res = checkSubstitution(model.elements, {
      specDraft: draft,
      proposed: {
        label: "Incomplete Unit I-1",
        values: {
          // cooling_output omitted -> unverified
          pressure_drop: { value: 200, unit: "mm" }, // incompatible unit (length vs pressure) -> unverified
          design_airflow: { value: 5000, unit: "L/s" },
          enclosure_rating: "weatherproof",
          sound_power_db: 74,
          overall_length: { value: 1200, unit: "mm" },
          overall_width: { value: 800, unit: "mm" },
          overall_height: { value: 1000, unit: "mm" },
          seismic_importance: 1.5,
        },
        connections: [matchingConnections[0]!], // omits power_in -> unverified
      },
    });

    expect(res.overallStatus).toBe("unverified");
    const byKey = new Map(res.items.map((i) => [i.key, i]));
    expect(byKey.get("cooling_output")?.status).toBe("unverified");
    expect(byKey.get("pressure_drop")?.status).toBe("unverified");
    expect(byKey.get("pressure_drop")?.words).toMatch(/incompatible/);
    expect(byKey.get("connection:power_in")?.status).toBe("unverified");
  });

  it("supports pinned component catalog lookup reusing #2346 conservative bounds", () => {
    const source = { id: "cat-doc", revision: "1", digest: "sha384:" + "2".repeat(96) };
    const condition = { mode: "cooling", ambient: { value: 35, unit: "degC" }, inletTemperature: null, pressure: null } as const;
    const catalog: ComponentCatalog = {
      format: "mutiny-component-catalog/v1",
      id: "sub-cat",
      revision: "1",
      variants: [
        {
          id: "alt-pass",
          componentId: "c1",
          modelVariant: "high-cap",
          family: "air_treatment",
          ratings: [
            { id: "r1", source: { ...source, sourceLine: "L1" }, metric: "cooling_output", basis: "test", conditions: condition, range: { unit: "kW", minimum: 162, typical: 165, maximum: 168 } },
          ],
        },
      ],
    };

    const res = checkSubstitution(model.elements, {
      elementIds: [partId],
      directions: { cooling_output: "min" },
      proposed: {
        label: "Catalog Alt Pass",
        catalog: { catalog, digest: componentCatalogDigest(catalog) },
        variantId: "alt-pass",
        condition,
      },
    });
    const cooling = res.items.find((i) => i.key === "cooling_output");
    expect(cooling).toMatchObject({ status: "exceeds", delta: 12, unit: "kW" });
    // Other unstated/omitted requirements keep overallStatus honest as unverified.
    expect(res.overallStatus).toBe("unverified");
  });

  it("fails closed when neither specDraft nor selection is given or proposed.label is missing", () => {
    expect(() => checkSubstitution(model.elements, { proposed: { label: "Alt" } })).toThrow(/specDraft or at least one/);
    expect(() => checkSubstitution(model.elements, { elementIds: [partId], proposed: { label: "  " } })).toThrow(/proposed\.label/);
  });
});
