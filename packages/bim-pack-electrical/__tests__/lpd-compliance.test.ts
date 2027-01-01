// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * ASHRAE 90.1-2022 / 90.1-2019 / IECC 2021 Interior Lighting Power Density
 * (LPD) compliance calculator (`electrical.lpd_compliance`) and live calc
 * sheet block tests.
 */
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  LPD_BUILDING_AREA_TABLE,
  LPD_BUILDING_TYPES,
  LPD_CODE_EDITIONS,
  LPD_COMPLIANCE_CALC_ID,
  LPD_COMPLIANCE_CALC_VERSION,
  LPD_COMPLIANCE_REFERENCES,
  LPD_COMPLIANCE_SHEET,
  LPD_COMPLIANCE_SHEET_ID,
  LPD_SPACE_TYPE_TABLE,
  LPD_SPACE_TYPES,
  lpdComplianceBlockOptions,
  lpdComplianceInputFromOptions,
  lpdComplianceSheetSpec,
  type LpdComplianceResult,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  return {
    modelId: "lpd-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("electrical.lpd_compliance tables and registration", () => {
  it("registers the calc at version 1.0.0 with 4 pinned hand-worked reference cases", () => {
    const plugin = registry.get(LPD_COMPLIANCE_CALC_ID);
    expect(plugin).not.toBeNull();
    expect(plugin?.info.version).toBe(LPD_COMPLIANCE_CALC_VERSION);
    expect(plugin?.info.needsModel).toBe(false);
    expect(plugin?.references).toHaveLength(4);
    for (const ref of LPD_COMPLIANCE_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const checked = runReferenceCase(registry, ref);
      expect(checked.ok).toBe(true);
      if (checked.ok) expect(checked.mismatches).toEqual([]);
    }
  });

  it("covers all 20 Building-Area types and 26 Space-by-Space types across all 3 code editions", () => {
    expect(LPD_BUILDING_TYPES.length).toBeGreaterThanOrEqual(20);
    expect(LPD_SPACE_TYPES.length).toBeGreaterThanOrEqual(26);
    for (const edition of LPD_CODE_EDITIONS) {
      for (const bType of LPD_BUILDING_TYPES) {
        expect(LPD_BUILDING_AREA_TABLE[bType].lpd[edition]).toBeGreaterThan(0);
      }
      for (const sType of LPD_SPACE_TYPES) {
        expect(LPD_SPACE_TYPE_TABLE[sType].lpd[edition]).toBeGreaterThan(0);
      }
    }
  });
});

describe("Building-Area Method", () => {
  it("evaluates ASHRAE 90.1-2022 Office Building-Area compliance with exact margin and basis", () => {
    const res = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: {
        edition: "ashrae_90_1_2022",
        method: "building_area",
        project_name: "HQ Office",
        building_type: "office",
        area_sqft: 10000,
        connected_watts: 5400,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as LpdComplianceResult;
    expect(detail.status).toBe("PASS");
    expect(detail.total_allowed_w).toBeCloseTo(6200, 6);
    expect(detail.power_margin_w).toBeCloseTo(800, 6);
    expect(detail.overall_actual_lpd_w_sqft).toBeCloseTo(0.54, 6);
    expect(detail.overall_allowed_lpd_w_sqft).toBeCloseTo(0.62, 6);
    expect(detail.utilization).toBeCloseTo(5400 / 6200, 6);
    expect(detail.percent_below_code).toBeCloseTo((1 - 5400 / 6200) * 100, 6);
    for (const v of res.run.values) {
      expect(v.cite.length).toBeGreaterThan(0);
    }
    for (const metric of Object.values(detail.metrics)) {
      expect(metric.unit.length).toBeGreaterThan(0);
      expect(metric.basis.length).toBeGreaterThan(0);
    }
  });

  it("supports caller-supplied allowance override with explicit source and itemized fixtures", () => {
    const res = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: {
        edition: "ashrae_90_1_2022",
        method: "building_area",
        building_type: "office",
        area_sqft: 5000,
        fixtures: [
          { label: "2x4 LED Troffer", count: 60, watts_each: 30 },
          { label: "Downlight", count: 40, watts_each: 15 },
        ],
        allowance_override: { value: 0.55, source: "Local Municipal Stretch Code 2024 Table 9.5.1" },
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as LpdComplianceResult;
    expect(detail.total_connected_w).toBe(2400);
    expect(detail.total_allowed_w).toBeCloseTo(2750, 6);
    expect(detail.power_margin_w).toBeCloseTo(350, 6);
    expect(detail.status).toBe("PASS");
    expect(detail.spaces[0]?.allowance_basis).toContain("Local Municipal Stretch Code 2024");
    expect(res.run.citations.some((c) => c.text.includes("Local Municipal Stretch Code 2024"))).toBe(true);
  });

  it("reflects code edition differences (ASHRAE 90.1-2022 vs 90.1-2019 / IECC 2021)", () => {
    const base = { method: "building_area" as const, building_type: "office", area_sqft: 10000, connected_watts: 6300 };
    const r2022 = registry.run({ calc: LPD_COMPLIANCE_CALC_ID, inputs: { edition: "ashrae_90_1_2022", ...base } });
    const r2019 = registry.run({ calc: LPD_COMPLIANCE_CALC_ID, inputs: { edition: "ashrae_90_1_2019", ...base } });
    const rIecc = registry.run({ calc: LPD_COMPLIANCE_CALC_ID, inputs: { edition: "iecc_2021", ...base } });
    if (!r2022.ok || !r2019.ok || !rIecc.ok) throw new Error("unexpected refusal");
    expect((r2022.run.detail as LpdComplianceResult).status).toBe("FAIL");
    expect((r2019.run.detail as LpdComplianceResult).status).toBe("PASS");
    expect((rIecc.run.detail as LpdComplianceResult).status).toBe("PASS");
  });
});

describe("Space-by-Space Method, Trade-Off, Additional Allowances, RCR, and PAF", () => {
  it("applies §9.5.2.2 space-by-space trade-off and transparently lists over-budget spaces", () => {
    const res = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: LPD_COMPLIANCE_REFERENCES[1]!.inputs,
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as LpdComplianceResult;
    expect(detail.status).toBe("PASS");
    expect(detail.over_budget_spaces).toHaveLength(1);
    expect(detail.over_budget_spaces[0]).toMatchObject({
      id: "S-102",
      name: "Conference Room",
      allowed_w: 352,
      effective_connected_w: 390,
      excess_w: 38,
    });
    expect(detail.warnings.some((w) => w.includes("trade-off") && w.includes("S-102"))).toBe(true);
  });

  it("supports explicit additional interior lighting power allowance and RCR threshold review warnings without auto-adding watts", () => {
    const res = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: {
        edition: "ashrae_90_1_2022",
        method: "space_by_space",
        spaces: [
          {
            id: "D-1",
            name: "Flagship Retail",
            space_type: "retail_sales_area",
            area_sqft: 1000,
            connected_watts: 1150,
            rcr: 7.5,
            additional_allowance_w: {
              value: 350,
              source: "ASHRAE 90.1-2022 §9.5.2.2(b) retail display area (700 ft² × 0.5 W/ft²)",
              category: "retail_display",
            },
          },
        ],
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as LpdComplianceResult;
    expect(detail.spaces[0]?.base_allowed_w).toBeCloseTo(840, 6);
    expect(detail.spaces[0]?.additional_allowance_w).toBe(350);
    expect(detail.spaces[0]?.allowed_w).toBeCloseTo(1190, 6);
    expect(detail.spaces[0]?.rcr_exceeds_threshold).toBe(true);
    expect(detail.status).toBe("PASS");
    expect(detail.warnings.some((w) => w.includes("RCR") && w.includes("no RCR bonus is auto-added"))).toBe(true);
  });

  it("supports partial controlled_watts PAF credits and keeps raw connected watts separate from effective connected watts", () => {
    const res = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: {
        edition: "iecc_2021",
        method: "space_by_space",
        spaces: [
          { id: "O-1", name: "Open Office", space_type: "office_open_plan", area_sqft: 1000, connected_watts: 650 },
        ],
        paf_credits: [
          {
            space_id: "O-1",
            factor: 0.1,
            control_type: "daylight_dimming_plus_off",
            source: "IECC 2021 Table C405.3.2.2.1",
            controlled_watts: 500,
          },
        ],
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as LpdComplianceResult;
    expect(detail.total_connected_w).toBe(650);
    expect(detail.total_paf_credit_w).toBeCloseTo(50, 6);
    expect(detail.total_effective_connected_w).toBeCloseTo(600, 6);
    expect(detail.total_allowed_w).toBeCloseTo(610, 6);
    expect(detail.status).toBe("PASS");
  });

  it("is deterministic across input key ordering", () => {
    const a = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 4000, connected_watts: 2000 },
    });
    const b = registry.run({
      calc: LPD_COMPLIANCE_CALC_ID,
      inputs: { connected_watts: 2000, area_sqft: 4000, building_type: "office", method: "building_area", edition: "ashrae_90_1_2022" },
    });
    if (!a.ok || !b.ok) throw new Error("unexpected refusal");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });
});

describe("Fail-closed validation", () => {
  it.each([
    ["non-positive area", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 0, connected_watts: 100 }, /greater than zero/],
    ["negative connected watts", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, connected_watts: -5 }, /negative/],
    ["zero fixture count", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, fixtures: [{ label: "A", count: 0, watts_each: 20 }] }, /positive integer/],
    ["negative fixture watts", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, fixtures: [{ label: "A", count: 2, watts_each: -1 }] }, /negative/],
    ["unknown building_type lists supported types", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "spaceship", area_sqft: 100, connected_watts: 50 }, /Unknown building_type "spaceship".*Supported building types:.*office/],
    ["unknown space_type lists supported types", { edition: "ashrae_90_1_2022", method: "space_by_space", spaces: [{ id: "1", name: "X", space_type: "dungeon", area_sqft: 100, connected_watts: 50 }] }, /Unknown space_type "dungeon".*Supported space types:.*office_enclosed/],
    ["mixed method inputs (building_area + spaces)", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, connected_watts: 50, spaces: [{ id: "1", name: "X", space_type: "office_enclosed", area_sqft: 100, connected_watts: 50 }] }, /Mixed method inputs/],
    ["mixed method inputs (space_by_space + building_type)", { edition: "ashrae_90_1_2022", method: "space_by_space", building_type: "office", spaces: [{ id: "1", name: "X", space_type: "office_enclosed", area_sqft: 100, connected_watts: 50 }] }, /Mixed method inputs/],
    ["both connected_watts and fixtures", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, connected_watts: 50, fixtures: [{ label: "A", count: 2, watts_each: 25 }] }, /not both/],
    ["neither connected_watts nor fixtures", { edition: "ashrae_90_1_2022", method: "space_by_space", spaces: [{ id: "1", name: "X", space_type: "office_enclosed", area_sqft: 100 }] }, /either connected_watts or an itemized fixtures/],
    ["duplicate space id", { edition: "ashrae_90_1_2022", method: "space_by_space", spaces: [{ id: "S1", name: "A", space_type: "office_enclosed", area_sqft: 100, connected_watts: 50 }, { id: "S1", name: "B", space_type: "corridor", area_sqft: 100, connected_watts: 30 }] }, /Duplicate space id/],
    ["PAF factor above cap", { edition: "ashrae_90_1_2022", method: "space_by_space", spaces: [{ id: "S1", name: "A", space_type: "office_enclosed", area_sqft: 100, connected_watts: 50 }], paf_credits: [{ space_id: "S1", factor: 0.45, control_type: "tuning", source: "Test" }] }, /0\.3/],
    ["PAF controlled_watts above space watts", { edition: "ashrae_90_1_2022", method: "space_by_space", spaces: [{ id: "S1", name: "A", space_type: "office_enclosed", area_sqft: 100, connected_watts: 50 }], paf_credits: [{ space_id: "S1", factor: 0.1, control_type: "tuning", source: "Test", controlled_watts: 80 }] }, /exceeds space "S1"/],
    ["PAF on building_area method", { edition: "ashrae_90_1_2022", method: "building_area", building_type: "office", area_sqft: 100, connected_watts: 50, paf_credits: [{ space_id: "building", factor: 0.1, control_type: "tuning", source: "Test" }] }, /Space-by-Space Method/],
  ])("refuses %s", (_label, inputs, pattern) => {
    const res = registry.run({ calc: LPD_COMPLIANCE_CALC_ID, inputs });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(pattern);
  });
});

describe("Live calculation sheet block (electrical.lpd_compliance)", () => {
  it("registers on CALC_SHEET_POINT, round-trips chunked options, evaluates, and renders cleanly", () => {
    expect(calcSheetTemplate(LPD_COMPLIANCE_SHEET_ID)).toBe(LPD_COMPLIANCE_SHEET);
    const options = lpdComplianceBlockOptions(LPD_COMPLIANCE_REFERENCES[1]!.inputs as Parameters<typeof lpdComplianceBlockOptions>[0]);
    expect("refused" in options).toBe(false);
    if ("refused" in options) throw new Error(options.refused);

    const decoded = lpdComplianceInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const spec = lpdComplianceSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    expect(spec.template).toBe(LPD_COMPLIANCE_SHEET_ID);
    expect(spec.sections?.length).toBe(2);
    expect(spec.sections?.[0]?.rows).toHaveLength(4);
    expect(spec.sections?.[1]?.rows[0]?.at(-1)).toBe("PASS");

    const evaluation = evaluateCalcSheet(emptyModel(), spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluation).toBe(false);
    if ("refused" in evaluation) throw new Error(evaluation.refused);
    expect(evaluation.missing).toEqual([]);
    expect(evaluation.values.power_margin_w).toBeCloseTo(301, 2);

    const rendered = renderCalcSheet(spec, evaluation);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("NORTH OFFICE SUITE");
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("Per-Space LPD Schedule");
    expect(rendered.text).toContain("Building Compliance Totals");
  });

  it("refuses unknown or missing sheet block options", () => {
    expect(lpdComplianceInputFromOptions({})).toEqual({ refused: expect.stringContaining("missing") });
    expect(lpdComplianceInputFromOptions({ bogus: 1 })).toEqual({ refused: expect.stringContaining("bogus") });
  });
});
