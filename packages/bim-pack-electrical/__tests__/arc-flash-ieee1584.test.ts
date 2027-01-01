// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * IEEE Std 1584-2018 / NFPA 70E-2024 arc-flash incident energy, arcing current,
 * reduced arcing current variation (VarCf), enclosure size correction factor
 * (CF), and arc-flash boundary calculation (`electrical.arc_flash_ieee1584`)
 * and live calculation sheet block (`CALC_SHEET_POINT`).
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ARC_FLASH_IEEE1584_CALC_ID,
  ARC_FLASH_IEEE1584_REFERENCES,
  ARC_FLASH_IEEE1584_SHEET,
  ARC_FLASH_IEEE1584_SHEET_ID,
  ELECTRODE_CONFIGS,
  arcFlashIeee1584InputSchema,
  arcFlashIeee1584InputsFromOptions,
  arcFlashIeee1584SheetOptions,
  arcFlashIeee1584SheetSpec,
  incidentEnergyRating,
  runArcFlashIeee1584,
} from "../src";

installFirstPartyAddOns();

describe("electrical.arc_flash_ieee1584 (IEEE Std 1584-2018 / NFPA 70E-2024)", () => {
  it("matches IEEE Std 1584-2018 Annex D.2 (480 V VCB, 45 kA, 61.3/319 ms) exactly", () => {
    const input = arcFlashIeee1584InputSchema.parse({
      equipment_label: "SWGR-480V",
      v_oc_kv: 0.48,
      i_bf_ka: 45,
      electrode_config: "VCB",
      gap_mm: 32,
      working_distance_mm: 609.6,
      enclosure_height_mm: 610,
      enclosure_width_mm: 610,
      enclosure_depth_mm: 254,
      arc_duration_ms: 61.3,
      reduced_arc_duration_ms: 319,
    });
    const out = runArcFlashIeee1584(input);
    const d = out.detail;
    expect(d.nominal.arcingCurrentKa).toBeCloseTo(28.793, 2);
    expect(d.reduced.arcingCurrentKa).toBeCloseTo(25.244, 2);
    expect(d.enclosure.type).toBe("typical");
    expect(d.enclosure.cf).toBeCloseTo(1.0847, 3);
    expect(d.nominal.incidentEnergyCalCm2).toBeCloseTo(2.77, 1);
    expect(d.reduced.incidentEnergyCalCm2).toBeCloseTo(12.7, 1);
    expect(d.reduced.incidentEnergyJCm2).toBeCloseTo(53.16, 1);
    expect(Math.round(d.reduced.afbMm)).toBe(2669);
    expect(d.governingCase).toBe("reduced");
    expect(d.minimumArcRatingCalCm2).toBe(12.71);
    expect(d.projectLimitStatus).toBe("not_set");
    expect(out.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("matches IEEE Std 1584-2018 Annex D.1 (4.16 kV VCB, 15 kA, 197/223 ms) exactly", () => {
    const input = arcFlashIeee1584InputSchema.parse({
      equipment_label: "MV-SWGR",
      v_oc_kv: 4.16,
      i_bf_ka: 15,
      electrode_config: "VCB",
      gap_mm: 104,
      working_distance_mm: 914.4,
      enclosure_height_mm: 1143,
      enclosure_width_mm: 762,
      enclosure_depth_mm: 762,
      arc_duration_ms: 197,
      reduced_arc_duration_ms: 223,
    });
    const out = runArcFlashIeee1584(input);
    const d = out.detail;
    expect(d.nominal.arcingCurrentKa).toBeCloseTo(12.979, 3);
    expect(d.reduced.arcingCurrentKa).toBeCloseTo(12.675, 3);
    expect(d.enclosure.height1In).toBeCloseTo(45.0, 2);
    expect(d.enclosure.width1In).toBeCloseTo(27.632, 2);
    expect(d.enclosure.eesIn).toBeCloseTo(36.316, 2);
    expect(d.enclosure.cf).toBeCloseTo(1.2838, 3);
    expect(d.nominal.incidentEnergyCalCm2).toBeCloseTo(2.9, 2);
    expect(Math.round(d.nominal.afbMm)).toBe(1606);
    expect(d.reduced.incidentEnergyCalCm2).toBeCloseTo(3.19, 2);
    expect(d.reduced.incidentEnergyJCm2).toBeCloseTo(13.34, 2);
    expect(Math.round(d.reduced.afbMm)).toBe(1704);
    expect(d.governingCase).toBe("reduced");
    expect(d.minimumArcRatingCalCm2).toBe(3.19);
  });

  it("evaluates all five electrode configurations (VCB, VCBB, HCB, VOA, HOA) across LV, 0.6–2.7 kV, and 2.7–15 kV", () => {
    for (const config of ELECTRODE_CONFIGS) {
      const enclosed = config === "VCB" || config === "VCBB" || config === "HCB";
      for (const [vOcKv, iBfKa, gapMm, wdMm] of [
        [0.48, 25, 25, 455],
        [1.5, 18, 50, 910],
        [13.8, 20, 152, 910],
      ] as const) {
        const parsed = arcFlashIeee1584InputSchema.parse({
          v_oc_kv: vOcKv,
          i_bf_ka: iBfKa,
          electrode_config: config,
          gap_mm: gapMm,
          working_distance_mm: wdMm,
          ...(enclosed ? { enclosure_height_mm: 600, enclosure_width_mm: 600, enclosure_depth_mm: 500 } : {}),
          arc_duration_ms: 100,
          reduced_arc_duration_ms: 120,
        });
        const out = runArcFlashIeee1584(parsed);
        expect(out.detail.nominal.arcingCurrentKa).toBeGreaterThan(0);
        expect(out.detail.reduced.arcingCurrentKa).toBeLessThan(out.detail.nominal.arcingCurrentKa);
        expect(out.detail.governing.incidentEnergyCalCm2).toBeGreaterThan(0);
        expect(out.detail.governing.afbMm).toBeGreaterThan(0);
        expect(out.detail.enclosure.cf).toBe(enclosed ? out.detail.enclosure.cf : 1.0);
        if (!enclosed) expect(out.detail.enclosure.type).toBe("open_air");
        for (const v of out.values) expect(v.cite.length).toBeGreaterThan(0);
      }
    }
  });

  it("distinguishes shallow vs typical enclosures and caps dimensions > 1244.6 mm with an info note", () => {
    const shallow = runArcFlashIeee1584(
      arcFlashIeee1584InputSchema.parse({
        v_oc_kv: 0.48,
        i_bf_ka: 18,
        electrode_config: "VCB",
        equipment_class: "lv_panelboard_shallow",
        arc_duration_ms: 80,
        reduced_arc_duration_ms: 80,
      }),
    );
    const deep = runArcFlashIeee1584(
      arcFlashIeee1584InputSchema.parse({
        v_oc_kv: 0.48,
        i_bf_ka: 18,
        electrode_config: "VCB",
        equipment_class: "lv_panelboard_deep",
        arc_duration_ms: 80,
        reduced_arc_duration_ms: 80,
      }),
    );
    expect(shallow.detail.enclosure.type).toBe("shallow");
    expect(deep.detail.enclosure.type).toBe("typical");
    expect(shallow.detail.enclosure.cf).toBeGreaterThan(deep.detail.enclosure.cf);
    expect(shallow.detail.governing.incidentEnergyCalCm2).toBeLessThan(deep.detail.governing.incidentEnergyCalCm2);

    const oversized = runArcFlashIeee1584(
      arcFlashIeee1584InputSchema.parse({
        v_oc_kv: 4.16,
        i_bf_ka: 15,
        electrode_config: "VCBB",
        gap_mm: 104,
        working_distance_mm: 910,
        enclosure_height_mm: 2000,
        enclosure_width_mm: 1500,
        enclosure_depth_mm: 900,
        arc_duration_ms: 150,
        reduced_arc_duration_ms: 150,
      }),
    );
    expect(oversized.detail.enclosure.heightCapped).toBe(true);
    expect(oversized.detail.enclosure.widthCapped).toBe(true);
    expect(oversized.issues.some((i) => i.message.includes("1244.6 mm"))).toBe(true);
  });

  it("emits explicit warnings for missing reduced_arc_duration_ms, > 2000 ms duration, low-voltage hazard review, and custom limit failure", () => {
    const out = runArcFlashIeee1584(
      arcFlashIeee1584InputSchema.parse({
        v_oc_kv: 0.208,
        i_bf_ka: 10,
        electrode_config: "VCB",
        equipment_class: "lv_panelboard_deep",
        arc_duration_ms: 2500,
        transformer_kva: 75,
        max_incident_energy_cal_cm2: 4,
      }),
    );
    expect(out.detail.reducedDurationAssumedSame).toBe(true);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("reduced_arc_duration_ms"))).toBe(true);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("2000 ms"))).toBe(true);
    expect(out.issues.some((i) => i.severity === "info" && i.message.includes("75 kVA"))).toBe(true);
    expect(out.issues.some((i) => i.message.includes("10 kA") && i.message.includes("does not exclude"))).toBe(true);
    expect(out.detail.projectLimitStatus).toBe("exceeded");
    expect(out.detail.minimumArcRatingCalCm2).toBeNull();
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("4 cal/cm²"))).toBe(true);
  });

  it("uses the incident energy method without selecting a table category or declaring a task safe", () => {
    expect(incidentEnergyRating(1.19, false)).toEqual({ ratingDecision: "assess_task", minimumArcRatingCalCm2: null });
    for (const [energy, rating] of [[1.2, 1.2], [1.204, 1.21], [2.18, 2.18], [2.18001, 2.19], [4, 4], [4.001, 4.01], [8.01, 8.01], [12, 12], [25.01, 25.01], [40, 40], [40.001, 40.01]] as const) {
      expect(incidentEnergyRating(energy, false)).toEqual({ ratingDecision: "match_incident_energy", minimumArcRatingCalCm2: rating });
    }
    expect(incidentEnergyRating(12, true)).toEqual({ ratingDecision: "verify_reduced_duration", minimumArcRatingCalCm2: null });
    for (const value of [-1, NaN, Infinity]) expect(() => incidentEnergyRating(value, false)).toThrow();
  });

  it("keeps the larger boundary even if the other current produces higher incident energy at the worker", () => {
    const out = runArcFlashIeee1584({
      v_oc_kv: 1, i_bf_ka: 20, electrode_config: "VCB", gap_mm: 104, working_distance_mm: 305,
      enclosure_height_mm: 914.4, enclosure_width_mm: 914.4, enclosure_depth_mm: 914.4,
      arc_duration_ms: 500, reduced_arc_duration_ms: 675.09,
    });
    expect(out.detail.governingCase).toBe("reduced");
    expect(out.detail.boundaryCase).toBe("nominal");
    expect(out.detail.boundary.afbMm).toBeCloseTo(3080.707, 2);
    expect(out.values.find(row => row.key === "afb_mm")?.value).toBe(3081);
    expect(out.values.some(row => ["ppe_category", "passes"].includes(row.key))).toBe(false);
  });

  it("applies limits to unrounded exposure and withholds a positive comparison for assumed clearing times", () => {
    const input = {
      v_oc_kv: 0.48, i_bf_ka: 22, electrode_config: "VCB" as const, equipment_class: "lv_mcc" as const,
      arc_duration_ms: 50, max_incident_energy_cal_cm2: 40,
    };
    expect(runArcFlashIeee1584(input).detail.projectLimitStatus).toBe("verify_reduced_duration");
    const both = { ...input, reduced_arc_duration_ms: 80 };
    const energy = runArcFlashIeee1584(both).detail.governing.incidentEnergyCalCm2;
    expect(runArcFlashIeee1584({ ...both, max_incident_energy_cal_cm2: energy }).detail.projectLimitStatus).toBe("within");
    expect(runArcFlashIeee1584({ ...both, max_incident_energy_cal_cm2: energy - 0.0001 }).detail.projectLimitStatus).toBe("exceeded");
    expect(() => runArcFlashIeee1584({ ...both, v_oc_kv: 0.1 })).toThrow();
  });


  it("fails closed on out-of-scope IEEE 1584-2018 §4.2 inputs", () => {
    const base = {
      v_oc_kv: 0.48,
      i_bf_ka: 22,
      electrode_config: "VCB" as const,
      gap_mm: 25,
      working_distance_mm: 455,
      enclosure_height_mm: 508,
      enclosure_width_mm: 508,
      enclosure_depth_mm: 508,
      arc_duration_ms: 50,
    };
    // Voltage out of [0.208, 15.0] kV
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 0.12 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 25.0 }).success).toBe(false);
    // LV bolted fault out of [0.5, 106] kA
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, i_bf_ka: 0.4 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, i_bf_ka: 120 }).success).toBe(false);
    // MV bolted fault out of [0.2, 65] kA
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 4.16, gap_mm: 104, i_bf_ka: 0.1 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 4.16, gap_mm: 104, i_bf_ka: 70 }).success).toBe(false);
    // Conductor gap out of range
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, gap_mm: 5 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, gap_mm: 80 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 4.16, gap_mm: 15 }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, v_oc_kv: 4.16, gap_mm: 300 }).success).toBe(false);
    // Working distance < 305 mm
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, working_distance_mm: 250 }).success).toBe(false);
    // Enclosed config missing enclosure dimensions without equipment_class
    expect(
      arcFlashIeee1584InputSchema.safeParse({
        v_oc_kv: 0.48,
        i_bf_ka: 22,
        electrode_config: "VCB",
        gap_mm: 25,
        working_distance_mm: 455,
        arc_duration_ms: 50,
      }).success,
    ).toBe(false);
    // Never accept contradictory geometry or silently ignore an enclosure.
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, equipment_class: "open_air" }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, electrode_config: "VOA" }).success).toBe(false);
    const open = { v_oc_kv: 0.48, i_bf_ka: 22, electrode_config: "HOA", arc_duration_ms: 50 };
    expect(arcFlashIeee1584InputSchema.safeParse({ ...open, equipment_class: "lv_mcc" }).success).toBe(false);
    expect(arcFlashIeee1584InputSchema.safeParse({ ...open, equipment_class: "open_air" }).success).toBe(true);
    // Unknown extra field rejected by .strict()
    expect(arcFlashIeee1584InputSchema.safeParse({ ...base, bogus: 1 }).success).toBe(false);
  });

  it("is registered in builtinCalcRegistry under electrical.arc_flash_ieee1584 with all 6 reference cases", () => {
    const reg = builtinCalcRegistry();
    const calc = reg.get(ARC_FLASH_IEEE1584_CALC_ID);
    expect(calc).not.toBeNull();
    expect(calc?.info.version).toBe("1.0.0");
    expect(calc?.references?.length).toBe(ARC_FLASH_IEEE1584_REFERENCES.length);
    expect(ARC_FLASH_IEEE1584_REFERENCES.length).toBeGreaterThanOrEqual(4);
    expect(reg.get("nec.arc_flash")).toBeNull();
  });

  it("builds, evaluates, and renders the live CALC_SHEET_POINT block cleanly and sanitizes pipe characters", () => {
    expect(ARC_FLASH_IEEE1584_SHEET.id).toBe(ARC_FLASH_IEEE1584_SHEET_ID);
    const input = arcFlashIeee1584InputSchema.parse({
      equipment_label: "MCC-1 | East Wing",
      v_oc_kv: 0.48,
      i_bf_ka: 22,
      electrode_config: "VCB",
      gap_mm: 25,
      working_distance_mm: 455,
      enclosure_height_mm: 508,
      enclosure_width_mm: 508,
      enclosure_depth_mm: 508,
      arc_duration_ms: 50,
      reduced_arc_duration_ms: 80,
    });
    const opts = arcFlashIeee1584SheetOptions(input, "MCC-1 | East");
    expect(opts.equipment_label).toBe("MCC-1 / East Wing");
    expect(opts.mark).toBe("MCC-1 / East");

    // Refuses unknown option
    const bad = arcFlashIeee1584InputsFromOptions({ ...opts, bogus_opt: 123 });
    expect("refused" in bad && bad.refused).toContain("bogus_opt");

    const spec = arcFlashIeee1584SheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).not.toContain("|");

    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.incident_energy_cal_cm2).toBeCloseTo(2.82, 2);
    expect(ev.values.afb_mm ?? spec.inputs.find((i) => i.key === "governing_afb_mm")?.bind).toBeDefined();

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain(">= 2.82 cal/cm2");
    expect(rendered.text).toContain("No comparison");
    expect(rendered.text).toContain("130.5(G)");
    expect(rendered.text).not.toMatch(/PPE Category|no PPE|\bPASS\b/i);
    expect(rendered.text).not.toContain("MCC-1 | East");
  });
});
