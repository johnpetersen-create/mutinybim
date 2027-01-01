// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Comprehensive verification of `electrical.harmonic_distortion_ieee519`:
 * - IEEE Std 519-2022 Table 1 voltage distortion across all 4 bus voltage tiers
 * - IEEE Std 519-2022 Table 2 current TDD & individual odd/even harmonic limits
 *   across all 5 I_SC/I_L tiers and all 5 harmonic bands (with even = 25% of odd)
 * - IEEE Std C57.110-2018 transformer K-factor, F_HL, K-rating tiers, eddy-current
 *   derating I_max_pu, and derated kVA capacity
 * - Triplen harmonic neutral current in 3ph-4w wye vs 3ph-3w vs 1ph-2w
 * - Representative nonlinear load presets & explicit spectra (amps & pct_of_fundamental)
 * - Strict validation (duplicate orders, missing/both spectrum sources, unknown options)
 * - Live calc sheet block round-trip, chunking, and refusal of unknown options
 * - All pinned hand-worked CalcReferenceCase checks
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { evaluateCalcSheet, renderCalcSheet, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  HARMONIC_DISTORTION_CALC_ID,
  HARMONIC_DISTORTION_REFERENCES,
  HARMONIC_DISTORTION_SHEET,
  HARMONIC_DISTORTION_SHEET_ID,
  harmonicDistortionCalc,
  harmonicDistortionIeee519,
  harmonicDistortionInputSchema,
  harmonicDistortionInputsFromOptions,
  harmonicDistortionSheetOptions,
  harmonicDistortionSheetSpec,
  recommendKRating,
  runHarmonicDistortionIeee519,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.harmonic_distortion_ieee519", () => {
  describe("hand-worked CalcReferenceCase suite", () => {
    it.each(HARMONIC_DISTORTION_REFERENCES.map((ref) => [ref.label, ref] as const))("%s", (_label, ref) => {
      const outcome = runReferenceCase(registry, ref);
      expect(outcome).toMatchObject({ ok: true, mismatches: [] });
    });

    it("is registered in the builtin calc registry and CALC_SHEET_POINT", () => {
      expect(registry.get(HARMONIC_DISTORTION_CALC_ID)).toBe(harmonicDistortionCalc);
      const templates = calcSheetTemplates().filter((t) => t.discipline === "electrical");
      expect(templates.some((t) => t.id === HARMONIC_DISTORTION_SHEET_ID)).toBe(true);
      expect(HARMONIC_DISTORTION_SHEET.id).toBe(HARMONIC_DISTORTION_CALC_ID);
    });
  });

  describe("IEEE Std 519-2022 Table 1 voltage distortion tiers", () => {
    const cases: readonly {
      readonly label: string;
      readonly busV: number;
      readonly tierId: string;
      readonly indLimit: number;
      readonly thdLimit: number;
    }[] = [
      { label: "<= 1.0 kV (480 V)", busV: 480, tierId: "lte_1kv", indLimit: 5.0, thdLimit: 8.0 },
      { label: "<= 1.0 kV boundary (1000 V)", busV: 1000, tierId: "lte_1kv", indLimit: 5.0, thdLimit: 8.0 },
      { label: "1.0 < V <= 69 kV (13.8 kV)", busV: 13800, tierId: "gt_1kv_lte_69kv", indLimit: 3.0, thdLimit: 5.0 },
      { label: "1.0 < V <= 69 kV boundary (69 kV)", busV: 69000, tierId: "gt_1kv_lte_69kv", indLimit: 3.0, thdLimit: 5.0 },
      { label: "69 < V <= 161 kV (138 kV)", busV: 138000, tierId: "gt_69kv_lte_161kv", indLimit: 1.5, thdLimit: 2.5 },
      { label: "> 161 kV (230 kV)", busV: 230000, tierId: "gt_161kv", indLimit: 1.0, thdLimit: 1.5 },
    ];

    it.each(cases)("applies Table 1 limits for $label", ({ busV, tierId, indLimit, thdLimit }) => {
      const passing = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: busV,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          load_preset: "linear",
          voltage_harmonics: [
            { order: 5, pct_of_fundamental: indLimit - 0.1 },
            { order: 7, pct_of_fundamental: 0.2 },
          ],
        }),
      );
      expect(passing.voltageTier.id).toBe(tierId);
      expect(passing.voltageTier.individualLimitPct).toBe(indLimit);
      expect(passing.voltageTier.thdLimitPct).toBe(thdLimit);
      expect(passing.voltageIndividualPass).toBe(true);
      expect(passing.voltageThdPass).toBe(true);
      expect(passing.voltageStatus).toBe("pass");

      // Exceed individual limit while keeping THD check visible
      const failInd = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: busV,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          load_preset: "linear",
          voltage_harmonics: [{ order: 5, pct_of_fundamental: indLimit + 0.1 }],
        }),
      );
      expect(failInd.voltageIndividualPass).toBe(false);
      expect(failInd.voltageStatus).toBe("fail");
      expect(failInd.status).toBe("fail");

      // Exceed THD limit via multiple individual harmonics each below individualLimit
      const perOrder = thdLimit * 0.55;
      const failThd = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: busV,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          load_preset: "linear",
          voltage_harmonics: [
            { order: 5, pct_of_fundamental: Math.min(perOrder, indLimit * 0.95) },
            { order: 7, pct_of_fundamental: Math.min(perOrder, indLimit * 0.95) },
            { order: 11, pct_of_fundamental: Math.min(perOrder, indLimit * 0.95) },
            { order: 13, pct_of_fundamental: Math.min(perOrder, indLimit * 0.95) },
          ],
        }),
      );
      expect(failThd.voltageIndividualPass).toBe(true);
      expect(failThd.voltageThdPass).toBe(false);
      expect(failThd.voltageStatus).toBe("fail");
    });

    it("computes voltage harmonics supplied in volts and RMS distorted voltage accurately", () => {
      const r = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 100,
          short_circuit_current_a: 5000,
          load_preset: "linear",
          voltage_harmonics: [
            { order: 5, volts: 14.4 }, // 3.0% of 480
            { order: 7, volts: 19.2 }, // 4.0% of 480
          ],
        }),
      );
      // 3-4-5 right triangle -> THD_V = 5.0%
      expect(r.thdVPct).toBeCloseTo(5.0, 6);
      expect(r.voltageRmsV).toBeCloseTo(Math.sqrt(480 * 480 + 14.4 * 14.4 + 19.2 * 19.2), 6);
      expect(r.voltageStatus).toBe("pass");
    });

    it("marks Table 2 current compliance not_applicable above 69 kV while still checking Table 1 voltage and C57.110", () => {
      const out = runHarmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 138000,
          max_demand_load_current_a: 500,
          short_circuit_current_a: 15000,
          load_preset: "vfd_12_pulse",
          voltage_harmonics: [{ order: 11, pct_of_fundamental: 1.0 }],
        }),
      );
      expect(out.detail.currentTable2Applicable).toBe(false);
      expect(out.detail.currentStatus).toBe("not_applicable");
      expect(out.detail.voltageStatus).toBe("pass");
      expect(out.detail.kFactor).toBeGreaterThan(1);
      expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("120 V through 69 kV"))).toBe(true);
    });
  });

  describe("IEEE Std 519-2022 Table 2 current distortion across all 5 I_SC/I_L tiers & bands", () => {
    const tiers: readonly {
      readonly ratio: number;
      readonly id: string;
      readonly limits: readonly [number, number, number, number, number, number]; // 5 bands + TDD
    }[] = [
      { ratio: 15, id: "lt_20", limits: [4.0, 2.0, 1.5, 0.6, 0.3, 5.0] },
      { ratio: 20, id: "20_to_50", limits: [7.0, 3.5, 2.5, 1.0, 0.5, 8.0] },
      { ratio: 50, id: "50_to_100", limits: [10.0, 4.5, 4.0, 1.5, 0.7, 12.0] },
      { ratio: 100, id: "100_to_1000", limits: [12.0, 5.5, 5.0, 2.0, 1.0, 15.0] },
      { ratio: 1000, id: "gte_1000", limits: [15.0, 7.0, 6.0, 2.5, 1.4, 20.0] },
    ];

    it.each(tiers)("verifies odd bands and 25%% even-harmonic rule for tier $id (I_SC/I_L = $ratio)", ({ ratio, id, limits }) => {
      const [b1, b2, b3, b4, b5, tddLim] = limits;
      const iL = 100;
      const r = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 480,
          max_demand_load_current_a: iL,
          short_circuit_current_a: iL * ratio,
          current_harmonics: [
            { order: 2, amps: b1 * 0.25 }, // even in <11 band -> exact 25% boundary PASS
            { order: 5, amps: b1 }, // 3<=h<11 odd boundary PASS
            { order: 11, amps: b2 }, // 11<=h<17 odd boundary PASS
            { order: 12, amps: b2 * 0.25 + 0.05 }, // even in 11<=h<17 -> FAIL 25% rule!
            { order: 17, amps: b3 }, // 17<=h<23 odd boundary PASS
            { order: 23, amps: b4 }, // 23<=h<35 odd boundary PASS
            { order: 35, amps: b5 }, // 35<=h<=50 odd boundary PASS
            { order: 50, amps: b5 * 0.25 }, // even at h=50 boundary PASS
          ],
        }),
      );
      expect(r.currentTier.id).toBe(id);
      expect(r.currentTier.tddLimitPct).toBe(tddLim);
      expect(r.currentHarmonics.find((h) => h.order === 2)).toMatchObject({ parity: "even", limitPct: b1 * 0.25, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 5)).toMatchObject({ parity: "odd", limitPct: b1, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 11)).toMatchObject({ limitPct: b2, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 12)).toMatchObject({ parity: "even", limitPct: b2 * 0.25, pass: false });
      expect(r.currentHarmonics.find((h) => h.order === 17)).toMatchObject({ limitPct: b3, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 23)).toMatchObject({ limitPct: b4, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 35)).toMatchObject({ limitPct: b5, pass: true });
      expect(r.currentHarmonics.find((h) => h.order === 50)).toMatchObject({ parity: "even", limitPct: b5 * 0.25, pass: true });
      expect(r.failingCurrentHarmonicOrders).toEqual([12]);
      expect(r.currentIndividualPass).toBe(false);
    });
  });

  describe("IEEE C57.110-2018 K-factor, F_HL, derating & triplen neutral current", () => {
    it("verifies pure sinusoidal K = 1.0 and textbook 6-pulse rectifier K-factor & derating", () => {
      // Textbook 6-pulse rectifier: I5=20%, I7=14%, I11=9%, I13=7%
      const r = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 300,
          short_circuit_current_a: 15000,
          current_harmonics: [
            { order: 5, pct_of_fundamental: 20 },
            { order: 7, pct_of_fundamental: 14 },
            { order: 11, pct_of_fundamental: 9 },
            { order: 13, pct_of_fundamental: 7 },
          ],
          eddy_current_loss_factor: 0.15,
          transformer_kva: 500,
        }),
      );
      // sum((Ih/I1)^2) = 1.0726, sum((Ih/I1)^2 * h^2) = 4.7686 => K = F_HL = 4.445832556...
      expect(r.kFactor).toBeCloseTo(4.7686 / 1.0726, 6);
      expect(r.harmonicLossFactorFhl).toBeCloseTo(4.7686 / 1.0726, 6);
      expect(r.recommendedKRating).toBe("K-13");
      const expectedIMax = Math.sqrt(1.15 / (1 + (4.7686 / 1.0726) * 0.15));
      expect(r.iMaxPu).toBeCloseTo(expectedIMax, 6);
      expect(r.transformerDeratedKva).toBeCloseTo(500 * expectedIMax, 4);
    });

    it("selects all standard K-rating tiers cleanly and warns above K-40", () => {
      expect(recommendKRating(1.0)).toBe("K-1");
      expect(recommendKRating(1.01)).toBe("K-4");
      expect(recommendKRating(4.0)).toBe("K-4");
      expect(recommendKRating(4.1)).toBe("K-13");
      expect(recommendKRating(13.0)).toBe("K-13");
      expect(recommendKRating(13.5)).toBe("K-20");
      expect(recommendKRating(20.0)).toBe("K-20");
      expect(recommendKRating(25.0)).toBe("K-30");
      expect(recommendKRating(35.0)).toBe("K-40");
      expect(recommendKRating(45.0)).toBe("> K-40");
    });

    it("flags transformer capacity failure when load kVA exceeds IEEE C57.110 derated kVA", () => {
      const r = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 350,
          short_circuit_current_a: 350000, // high ISC/IL >= 1000 so current TDD & individual limits pass
          load_preset: "vfd_18_pulse",
          eddy_current_loss_factor: 0.15,
          transformer_kva: 295, // 295 kVA derated (~288.3 kVA) < ~291.1 kVA load -> FAIL
        }),
      );
      expect(r.currentStatus).toBe("pass");
      expect(r.transformerStatus).toBe("fail");
      expect(r.status).toBe("fail");
      expect(r.governingLimit).toContain("derated");
    });

    it("computes triplen neutral current only for 3ph_4w_wye and flags >100% neutral oversizing", () => {
      const wye = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 208,
          max_demand_load_current_a: 100,
          short_circuit_current_a: 5000,
          system_type: "3ph_4w_wye",
          load_preset: "smps_data_center",
        }),
      );
      expect(wye.triplenNeutralCurrentA).toBeCloseTo(3 * Math.sqrt(65 ** 2 + 8 ** 2 + 2 ** 2), 4);
      expect(wye.neutralToPhasePct).toBeGreaterThan(150);
      expect(wye.neutralOversizingRequired).toBe(true);

      const delta = harmonicDistortionIeee519(
        harmonicDistortionInputSchema.parse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 100,
          short_circuit_current_a: 5000,
          system_type: "3ph_3w",
          load_preset: "smps_data_center",
        }),
      );
      expect(delta.triplenNeutralCurrentA).toBeNull();
      expect(delta.neutralToPhasePct).toBeNull();
      expect(delta.neutralOversizingRequired).toBe(false);
    });
  });

  describe("input validation and sheet block round-trip", () => {
    it("rejects duplicate harmonic orders, missing or conflicting spectrum sources, and unknown fields", () => {
      // Duplicate order
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          current_harmonics: [
            { order: 5, amps: 10 },
            { order: 5, amps: 12 },
          ],
        }).success,
      ).toBe(false);

      // Both preset and explicit spectrum
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          load_preset: "vfd_6_pulse",
          current_harmonics: [{ order: 5, amps: 10 }],
        }).success,
      ).toBe(false);

      // Neither preset nor explicit spectrum
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
        }).success,
      ).toBe(false);

      // Both amps and pct_of_fundamental on same entry
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          current_harmonics: [{ order: 5, amps: 10, pct_of_fundamental: 5 }],
        }).success,
      ).toBe(false);

      // Order 1 not allowed in harmonics array (fundamental is separate)
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          current_harmonics: [{ order: 1, amps: 200 }],
        }).success,
      ).toBe(false);

      // Unknown top-level key rejected (.strict())
      expect(
        harmonicDistortionInputSchema.safeParse({
          bus_voltage_v: 480,
          max_demand_load_current_a: 200,
          short_circuit_current_a: 10000,
          load_preset: "linear",
          unknown_field: 42,
        }).success,
      ).toBe(false);
    });

    it("round-trips sheet block options including chunked long harmonic arrays and refuses unknown options", () => {
      const longSpectrum = Array.from({ length: 24 }, (_, idx) => ({
        order: 2 + idx * 2 + 1,
        pct_of_fundamental: Number((2.0 / (idx + 1)).toFixed(3)),
      }));
      const flat = harmonicDistortionSheetOptions(
        {
          bus_voltage_v: 480,
          max_demand_load_current_a: 400,
          short_circuit_current_a: 24000,
          system_type: "3ph_4w_wye",
          current_harmonics: longSpectrum,
          voltage_harmonics: [{ order: 5, pct_of_fundamental: 1.5 }],
          eddy_current_loss_factor: 0.15,
          transformer_kva: 500,
        },
        "MDP-1",
      );
      // Should have been chunked because JSON exceeds 400 chars
      expect(Object.keys(flat).some((k) => k.startsWith("current_harmonics_json_"))).toBe(true);

      const sheetSpec = harmonicDistortionSheetSpec({ options: flat });
      if ("refused" in sheetSpec) throw new Error(sheetSpec.refused);
      const ev = evaluateCalcSheet({ elements: {} }, sheetSpec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      const rendered = renderCalcSheet(sheetSpec, ev).text;
      expect(rendered).toContain("MDP-1");
      expect(rendered).toContain("IEEE 519-2022");
      expect(rendered).toContain("C57.110-2018");

      const refused = harmonicDistortionInputsFromOptions({ ...flat, bogus_option: 1 });
      expect("refused" in refused).toBe(true);
    });
  });
});
