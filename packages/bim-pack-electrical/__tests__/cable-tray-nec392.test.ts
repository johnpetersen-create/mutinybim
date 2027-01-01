/**
 * @jest-environment node
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetSpecProblems, placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CABLE_TRAY_NEC392_CALC_ID,
  CABLE_TRAY_NEC392_CALC_VERSION,
  CABLE_TRAY_NEC392_REFERENCES,
  CABLE_TRAY_NEC392_SHEET_ID,
  CABLE_TRAY_NEC392_TEMPLATE,
  cableTrayNec392InputFromOptions,
  cableTrayNec392SheetOptions,
  cableTrayNec392SheetSpec,
  runCableTrayNec392,
} from "../src";

installFirstPartyAddOns();

describe("electrical.cable_tray_nec392 — NEC 2023 Article 392 & NEMA VE 1", () => {
  const registry = builtinCalcRegistry();

  it("is registered at v1.0.0 with 4 hand-worked reference cases and strictly digit-free CalcValue keys", () => {
    const plugin = registry.get(CABLE_TRAY_NEC392_CALC_ID);
    expect(plugin).not.toBeNull();
    expect(plugin?.info.version).toBe(CABLE_TRAY_NEC392_CALC_VERSION);
    expect(CABLE_TRAY_NEC392_REFERENCES.length).toBe(4);
    expect(CABLE_TRAY_NEC392_REFERENCES.some((r) => r.edge === true)).toBe(true);

    const res = registry.run({ calc: CABLE_TRAY_NEC392_CALC_ID, inputs: plugin?.info.example });
    if (!res.ok) throw new Error(res.reason);
    expect(res.run.values.length).toBeGreaterThan(10);
    for (const v of res.run.values) {
      expect(v.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
      expect(v.cite.length).toBeGreaterThan(0);
    }
  });

  it("evaluates NEC Table 392.22(A)(1) single-layer 4/0+ ladder vs solid-bottom 90% width rule", () => {
    const ladder = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 12,
      future_spare_pct: 0,
      cables: [
        {
          label: "3/C 4/0 AWG Cu TC",
          cable_category: "multiconductor_4_0_and_larger",
          count: 7,
          outer_diameter_in: 1.6,
          weight_lb_per_ft: 2.4,
        },
      ],
    });
    expect(ladder.detail.fill.sumLargeDiametersIn).toBeCloseTo(11.2, 4);
    expect(ladder.detail.fill.allowableDiameterLimitIn).toBe(12);
    expect(ladder.detail.compliance.fillOk).toBe(true);

    // Same 11.2 in sum(D) exceeds 0.90 * 12 = 10.8 in solid-bottom single-layer limit (NEC 392.22(A)(4)(a))
    const solid = runCableTrayNec392({
      tray_type: "solid_bottom",
      tray_width_in: 12,
      future_spare_pct: 0,
      cables: [
        {
          label: "3/C 4/0 AWG Cu TC",
          cable_category: "multiconductor_4_0_and_larger",
          count: 7,
          outer_diameter_in: 1.6,
          weight_lb_per_ft: 2.4,
        },
      ],
    });
    expect(solid.detail.fill.allowableDiameterLimitIn).toBeCloseTo(10.8, 4);
    expect(solid.detail.compliance.fillOk).toBe(false);
    expect(solid.detail.status).toBe("FAIL");
    expect(solid.detail.recommendedTrayWidthIn).toBe(18);
  });

  it("evaluates NEC Table 392.22(A)(3) Col 2 and Col 4 mixed formulas accurately", () => {
    const col2 = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 18,
      future_spare_pct: 20,
      cables: [
        { label: "250 kcmil TC", cable_category: "multiconductor_4_0_and_larger", count: 4, outer_diameter_in: 1.65, weight_lb_per_ft: 2.95 },
        { label: "#10 TC", cable_category: "multiconductor_smaller_than_4_0", count: 24, outer_diameter_in: 0.56, weight_lb_per_ft: 0.25 },
      ],
    });
    expect(col2.detail.fill.allowableAreaIn2).toBe(21.0);
    expect(col2.detail.fill.remainingAllowableAreaIn2).toBeCloseTo(21.0 - 1.2 * 6.6, 4);
    expect(col2.detail.fill.diameterDeductionFactor).toBe(1.2);
    expect(col2.detail.status).toBe("PASS");

    const col4 = runCableTrayNec392({
      tray_type: "solid_bottom",
      tray_width_in: 18,
      future_spare_pct: 20,
      cables: [
        { label: "250 kcmil TC", cable_category: "multiconductor_4_0_and_larger", count: 4, outer_diameter_in: 1.65, weight_lb_per_ft: 2.95 },
        { label: "#10 TC", cable_category: "multiconductor_smaller_than_4_0", count: 24, outer_diameter_in: 0.56, weight_lb_per_ft: 0.25 },
      ],
    });
    expect(col4.detail.fill.allowableAreaIn2).toBe(16.5);
    expect(col4.detail.fill.remainingAllowableAreaIn2).toBeCloseTo(16.5 - 1.0 * 6.6, 4);
    expect(col4.detail.fill.diameterDeductionFactor).toBe(1.0);
    expect(col4.detail.compliance.fillOk).toBe(true);
    expect(col4.detail.compliance.spareCapacityOk).toBe(true);
  });

  it("evaluates NEC 392.22(A)(5) control/signal-only 50% ladder vs 40% solid bottom with 6 in depth cap", () => {
    const ladderCtrl = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 12,
      tray_depth_in: 8, // capped at 6 in per 392.22(A)(5)
      future_spare_pct: 20,
      cables: [
        { label: "18 AWG Shielded Instrument", cable_category: "control_signal", count: 100, cross_section_in2: 0.12, weight_lb_per_ft: 0.08 },
      ],
    });
    expect(ladderCtrl.detail.effectiveDepthIn).toBe(6);
    expect(ladderCtrl.detail.fill.allowableAreaIn2).toBeCloseTo(0.5 * 12 * 6, 4); // 36 in²
    expect(ladderCtrl.detail.fill.fillUtilizationPct).toBeCloseTo((12 / 36) * 100, 2);
    expect(ladderCtrl.detail.status).toBe("PASS");

    const solidCtrl = runCableTrayNec392({
      tray_type: "solid_bottom",
      tray_width_in: 12,
      tray_depth_in: 4,
      future_spare_pct: 0,
      cables: [
        { label: "Control 14 AWG", cable_category: "control_signal", count: 80, cross_section_in2: 0.25, weight_lb_per_ft: 0.12 },
      ],
    });
    expect(solidCtrl.detail.fill.allowableAreaIn2).toBeCloseTo(0.4 * 12 * 4, 4); // 19.2 in²
    expect(solidCtrl.detail.fill.sumSmallAreaIn2).toBeCloseTo(20, 4);
    expect(solidCtrl.detail.compliance.fillOk).toBe(false);
  });

  it("evaluates NEC 392.22(A)(6) ventilated channel tray and rejects single conductors in solid/channel trays", () => {
    const chanSingle = runCableTrayNec392({
      tray_type: "ventilated_channel",
      tray_width_in: 4,
      future_spare_pct: 0,
      cables: [
        { label: "3/C 2 AWG TC", cable_category: "multiconductor_smaller_than_4_0", count: 1, cross_section_in2: 3.0, weight_lb_per_ft: 1.5 },
      ],
    });
    expect(chanSingle.detail.fill.allowableAreaIn2).toBe(4.5);
    expect(chanSingle.detail.status).toBe("PASS");

    const chanMulti = runCableTrayNec392({
      tray_type: "ventilated_channel",
      tray_width_in: 4,
      future_spare_pct: 0,
      cables: [
        { label: "4/C 10 AWG TC", cable_category: "multiconductor_smaller_than_4_0", count: 6, cross_section_in2: 0.5, weight_lb_per_ft: 0.25 },
      ],
    });
    expect(chanMulti.detail.fill.allowableAreaIn2).toBe(2.5);
    expect(chanMulti.detail.compliance.fillOk).toBe(false);

    // Single conductors in solid bottom are not permitted per NEC 392.22(B)
    const scSolid = runCableTrayNec392({
      tray_type: "solid_bottom",
      tray_width_in: 18,
      cables: [
        { label: "1/C 500 kcmil", cable_category: "single_conductor_250_to_900_kcmil", count: 3, outer_diameter_in: 0.99, weight_lb_per_ft: 1.75 },
      ],
    });
    expect(scSolid.detail.fill.trayTypePermitted).toBe(false);
    expect(scSolid.detail.compliance.fillOk).toBe(false);
    expect(scSolid.detail.status).toBe("FAIL");
  });

  it("evaluates NEC Table 392.22(B) single-conductor categories and NEC 392.80 ampacity factors", () => {
    // 1000+ kcmil uncovered -> 0.75; covered -> 0.75 * 0.95 = 0.7125; maintained spacing -> 1.0
    const sc1000 = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 12,
      cables: [
        { label: "1/C 1000 kcmil", cable_category: "single_conductor_1000_kcmil_and_larger", count: 6, outer_diameter_in: 1.38, weight_lb_per_ft: 3.45 },
      ],
    });
    expect(sc1000.detail.ampacity.adjustmentFactor).toBe(0.75);

    const sc1000Covered = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 12,
      covered_unventilated: true,
      cables: [
        { label: "1/C 1000 kcmil", cable_category: "single_conductor_1000_kcmil_and_larger", count: 6, outer_diameter_in: 1.38, weight_lb_per_ft: 3.45 },
      ],
    });
    expect(sc1000Covered.detail.ampacity.adjustmentFactor).toBe(0.7125);

    const scSpaced = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 18,
      maintained_spacing: true,
      cables: [
        { label: "1/C 3/0 AWG", cable_category: "single_conductor_1_0_to_4_0", count: 6, outer_diameter_in: 0.65, weight_lb_per_ft: 0.62 },
      ],
    });
    expect(scSpaced.detail.ampacity.adjustmentFactor).toBe(1.0);
    expect(scSpaced.detail.fill.ruleId).toBe("nec_392_22_b_1_d_single_1_0_to_4_0");
  });

  it("auto-sizes tray width when tray_width_in is omitted and checks NEC 392.20 barriers & NEMA VE 1 limits", () => {
    const auto = runCableTrayNec392({
      tray_type: "ventilated_trough",
      future_spare_pct: 20,
      support_span_ft: 16,
      cables: [
        { label: "3/C #4 TC", cable_category: "multiconductor_smaller_than_4_0", count: 25, outer_diameter_in: 0.85, weight_lb_per_ft: 0.8 },
      ],
    });
    expect(auto.detail.trayWidthAutoSized).toBe(true);
    expect(auto.detail.trayWidthIn).toBe(auto.detail.recommendedTrayWidthIn);
    expect(auto.detail.compliance.overallPass).toBe(true);
    expect(auto.detail.structural.requiredNemaLoadClass).toBe("16A");

    // Explicit barrier_installed: false when mixing MV + 600V must fail voltage_separation_ok
    const noBarrier = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 12,
      barrier_installed: false,
      cables: [
        { label: "15kV MV", cable_category: "multiconductor_4_0_and_larger", count: 1, outer_diameter_in: 2.5, weight_lb_per_ft: 20, voltage_class: "mv_over_2000v" },
        { label: "600V Power", cable_category: "multiconductor_4_0_and_larger", count: 1, outer_diameter_in: 1.8, weight_lb_per_ft: 10, voltage_class: "power_600v" },
      ],
    });
    expect(noBarrier.detail.voltageSeparation.barrierRequired).toBe(true);
    expect(noBarrier.detail.compliance.voltageSeparationOk).toBe(false);
    expect(noBarrier.detail.status).toBe("FAIL");

    // Inadequate specified NEMA class and >100 lb/ft load fail structural_load_ok
    const underClass = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 18,
      support_span_ft: 12,
      specified_nema_load_class: "12A",
      cables: [
        { label: "Heavy Feeder", cable_category: "multiconductor_4_0_and_larger", count: 4, outer_diameter_in: 2.0, weight_lb_per_ft: 16.0 },
      ],
    });
    expect(underClass.detail.structural.totalCableWeightLbPerFt).toBe(64);
    expect(underClass.detail.structural.requiredNemaLoadClass).toBe("12B");
    expect(underClass.detail.compliance.structuralLoadOk).toBe(false);
    expect(underClass.detail.status).toBe("FAIL");

    const over100 = runCableTrayNec392({
      tray_type: "ladder",
      tray_width_in: 24,
      support_span_ft: 12,
      cables: [
        { label: "Ultra Heavy", cable_category: "multiconductor_4_0_and_larger", count: 5, outer_diameter_in: 2.5, weight_lb_per_ft: 22.0 },
      ],
    });
    expect(over100.detail.structural.requiredNemaLoadClass).toBeNull();
    expect(over100.detail.compliance.structuralLoadOk).toBe(false);
  });

  it("builds a clean pipe-free live calc sheet spec with digit-free keys and evaluates cleanly", () => {
    const sample = CABLE_TRAY_NEC392_REFERENCES[0]!.inputs as Parameters<typeof cableTrayNec392SheetOptions>[0];
    const options = cableTrayNec392SheetOptions(sample, { mark: "CT-1" });
    expect(Object.keys(options).some((k) => /^ct\d+$/.test(k))).toBe(true);

    const decoded = cableTrayNec392InputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const bad = cableTrayNec392InputFromOptions({ ...options, bogusOption: "x" });
    expect("refused" in bad).toBe(true);

    const model: ModelState = {
      modelId: "cable-tray-nec392-test",
      revision: asRevision(1),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    const spec = CABLE_TRAY_NEC392_TEMPLATE.build(model, { options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(calcSheetSpecProblems(spec)).toEqual([]);

    for (const inp of spec.inputs) {
      expect(inp.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
      expect(inp.label).not.toContain("|");
      expect(inp.basis ?? "").not.toContain("|");
    }
    for (const step of spec.steps) {
      expect(step.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
    }
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toMatch(/[\r\n]/);
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("{");
          expect(cell).not.toContain("}");
          expect(cell).not.toMatch(/[\r\n]/);
        }
      }
    }

    const placed = placeCalcSheet(model, CABLE_TRAY_NEC392_SHEET_ID, { options }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);
    expect(placed.evaluation.missing).toEqual([]);
    expect(placed.evaluation.values.spare_avail).toBeCloseTo(34.14, 1);

    // Direct call to cableTrayNec392SheetSpec refuses missing payload
    const missing = cableTrayNec392SheetSpec({ options: {} });
    expect("refused" in missing).toBe(true);
  });
});
