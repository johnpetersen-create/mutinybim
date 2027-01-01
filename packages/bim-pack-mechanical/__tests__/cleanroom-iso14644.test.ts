/**
 * @jest-environment node
 *
 * Unit & contract tests for `mech.cleanroom_iso14644` (ISO 14644-1 /
 * IEST-RP-CC012 / ASHRAE Applications Ch. 19 cleanroom ACH, HEPA/ULPA FFU
 * ceiling coverage, door-crack pressurization exfiltration, makeup air, and
 * ISO 14644-3 100:1 particle recovery time) and its live calculation sheet
 * block (`CALC_SHEET_POINT`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CLEANROOM_ISO14644_CALC_ID,
  CLEANROOM_ISO14644_REFERENCES,
  CLEANROOM_ISO14644_VERSION,
  ISO_CLEANROOM_CLASSES,
  ORIFICE_FLOW_COEFF,
  PA_PER_INWC,
  cleanroomIso14644InputSchema,
  cleanroomIso14644InputsFromOptions,
  cleanroomIso14644SheetOptions,
  cleanroomIso14644SheetSpec,
  solveCleanroomIso14644,
  type CleanroomIso14644Result,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("mech.cleanroom_iso14644 registration and 4 hand-worked reference cases", () => {
  it("is registered in CALC_POINT at v1.0.0 with 4 reference cases including an edge case", () => {
    const entry = registry.get(CLEANROOM_ISO14644_CALC_ID);
    expect(entry).toBeDefined();
    expect(entry?.info.version).toBe(CLEANROOM_ISO14644_VERSION);
    expect(entry?.info.domain).toBe("mechanical");
    expect(entry?.references?.length).toBe(4);
    expect(entry?.references?.some((r) => r.edge)).toBe(true);
  });

  it.each(CLEANROOM_ISO14644_REFERENCES.map((c) => [c.label, c] as const))(
    "reference case agrees with solver: %s",
    (_label, ref) => {
      const res = runReferenceCase(registry, ref);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.mismatches).toEqual([]);
    },
  );

  it("exposes ISO particle limits and Class 5–8 design assumptions and orifice constant 4005 × 0.65 = 2603.25", () => {
    expect(ORIFICE_FLOW_COEFF).toBeCloseTo(2603.25, 6);
    expect(PA_PER_INWC).toBeCloseTo(249.0889, 4);
    expect(ISO_CLEANROOM_CLASSES[5]).toMatchObject({ flowRegime: "unidirectional", minAch: 240, designAch: 300, maxAch: 360, minCeilingCoveragePct: 60, maxParticles05UmPerM3: 3520 });
    expect(ISO_CLEANROOM_CLASSES[6]).toMatchObject({ flowRegime: "non_unidirectional", minAch: 90, designAch: 150, maxAch: 180, minCeilingCoveragePct: 25, maxParticles05UmPerM3: 35200 });
    expect(ISO_CLEANROOM_CLASSES[7]).toMatchObject({ flowRegime: "non_unidirectional", minAch: 30, designAch: 60, maxAch: 60, minCeilingCoveragePct: 15, maxParticles05UmPerM3: 352000 });
    expect(ISO_CLEANROOM_CLASSES[8]).toMatchObject({ flowRegime: "non_unidirectional", minAch: 10, designAch: 20, maxAch: 25, minCeilingCoveragePct: 5, maxParticles05UmPerM3: 3520000 });
  });
});

describe("engineering checks, advisories, and boundary cases", () => {
  it("flags ADA door-opening force warning when pressure differential > 0.10 in. w.g. and low differential warning when < 0.02 in. w.g.", () => {
    const high = solveCleanroomIso14644(
      cleanroomIso14644InputSchema.parse({
        iso_class: 8,
        floor_area_sf: 2000,
        ceiling_height_ft: 12,
        target_pressure_diff_inwc: 0.12,
      }),
    );
    expect(high.detail.status).toBe("pass");
    expect(high.detail.pressurization.doorForceWarning).toBe(true);
    expect(high.detail.pressurization.lowDifferentialWarning).toBe(false);
    expect(high.issues.some((i) => i.severity === "warning" && /ADA|door-opening/i.test(i.message))).toBe(true);

    const low = solveCleanroomIso14644(
      cleanroomIso14644InputSchema.parse({
        iso_class: 7,
        floor_area_sf: 1000,
        ceiling_height_ft: 10,
        target_pressure_diff_inwc: 0.015,
      }),
    );
    expect(low.detail.status).toBe("pass");
    expect(low.detail.pressurization.lowDifferentialWarning).toBe(true);
    expect(low.detail.pressurization.doorForceWarning).toBe(false);
    expect(low.issues.some((i) => i.severity === "warning" && /insufficient cascade/i.test(i.message))).toBe(true);
  });

  it("lets explicit door_perimeter_crack_ft override door_count × 20 ft and lets occupant ventilation govern when exhaust+exfil is smaller", () => {
    const out = solveCleanroomIso14644(
      cleanroomIso14644InputSchema.parse({
        iso_class: 8,
        floor_area_sf: 1000,
        ceiling_height_ft: 10,
        process_exhaust_cfm: 0,
        occupants: 20,
        oa_per_person_cfm: 25,
        door_count: 5,
        door_perimeter_crack_ft: 15,
        door_crack_width_in: 0.125,
        target_pressure_diff_inwc: 0.05,
      }),
    );
    expect(out.detail.pressurization.doorPerimeterCrackFt).toBe(15);
    expect(out.detail.pressurization.ventilationOaCfm).toBe(500);
    expect(out.detail.pressurization.makeupAirGoverningBasis).toBe("occupant_ventilation");
    expect(out.detail.pressurization.requiredMakeupAirCfm).toBe(500);
  });

  it("flags ISO 14644-3 recovery time warning when actual ACH yields t_100:1 > 20 min", () => {
    const out = solveCleanroomIso14644(
      cleanroomIso14644InputSchema.parse({
        iso_class: 8,
        floor_area_sf: 1000,
        ceiling_height_ft: 10,
        target_ach: 12,
      }),
    );
    expect(out.detail.status).toBe("pass");
    expect(out.detail.recovery.cleanUpTime100to1Min).toBeCloseTo((Math.log(100) / 12) * 60, 4);
    expect(out.detail.recovery.withinBenchmark).toBe(false);
    expect(out.issues.some((i) => i.severity === "warning" && /recovery time/i.test(i.message))).toBe(true);
  });

  it("rejects impossible filter coverage, excessive makeup, and unmet design targets", () => {
    const base = { iso_class: 7, floor_area_sf: 1000, ceiling_height_ft: 10 };
    for (const extra of [
      { provided_ffu_count: 130, ffu_module_area_sf: 8 },
      { provided_makeup_air_cfm: 10001 },
      { provided_supply_cfm: 7500, target_ach: 60 },
    ]) {
      const result = solveCleanroomIso14644(cleanroomIso14644InputSchema.parse({ ...base, ...extra }));
      expect(result.detail.status).toBe("fail");
      expect(result.issues.some(issue => issue.severity === "error")).toBe(true);
    }
  });

  it("flags undersized ISO 6 lab with 3 distinct errors (ACH, FFU coverage, makeup air)", () => {
    const run = registry.run({
      calc: CLEANROOM_ISO14644_CALC_ID,
      inputs: CLEANROOM_ISO14644_REFERENCES[2]!.inputs,
    });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    const detail = run.run.detail as CleanroomIso14644Result;
    expect(detail.status).toBe("fail");
    expect(detail.airflow.achPass).toBe(false);
    expect(detail.filtration.coveragePass).toBe(false);
    expect(detail.pressurization.makeupAirPass).toBe(false);
    expect(run.run.issues.filter((i) => i.severity === "error")).toHaveLength(3);
  });

  it("refuses invalid ISO classes, non-positive geometry, extreme differentials, and unknown fields", () => {
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 4, floor_area_sf: 1000, ceiling_height_ft: 10 }).success).toBe(false);
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 9, floor_area_sf: 1000, ceiling_height_ft: 10 }).success).toBe(false);
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 7, floor_area_sf: 0, ceiling_height_ft: 10 }).success).toBe(false);
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 7, floor_area_sf: 1000, ceiling_height_ft: -8 }).success).toBe(false);
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 7, floor_area_sf: 1000, ceiling_height_ft: 10, target_pressure_diff_inwc: 0.5 }).success).toBe(false);
    expect(cleanroomIso14644InputSchema.safeParse({ iso_class: 7, floor_area_sf: 1000, ceiling_height_ft: 10, extra: 1 }).success).toBe(false);
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT mech.cleanroom_iso14644)", () => {
  it("registers in CALC_SHEET_POINT and evaluates cleanly with identical numbers to the solver", () => {
    const template = calcSheetTemplate(CLEANROOM_ISO14644_CALC_ID);
    expect(template).not.toBeNull();
    expect(template?.discipline).toBe("mechanical");

    const refInput = CLEANROOM_ISO14644_REFERENCES[0]!.inputs as Parameters<typeof cleanroomIso14644SheetOptions>[0];
    const options = cleanroomIso14644SheetOptions(refInput, "CR-701");
    const spec = cleanroomIso14644SheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) return;

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(ev.values.room_vol).toBeCloseTo(12000, 1);
    expect(ev.values.req_supply).toBeCloseTo(12000, 1);
    expect(ev.values.exfil_cfm).toBeCloseTo(242.54, 1);
    expect(rendered.text).toContain("CR-701");
    expect(rendered.text).toContain("ISO Class 7");
    expect(rendered.text).toContain("PASS");
  });

  it("refuses unknown options and invalid inputs on the sheet block", () => {
    expect("refused" in cleanroomIso14644InputsFromOptions({ unknown_opt: 1, iso_class: 7, floor_area_sf: 1000, ceiling_height_ft: 10 })).toBe(true);
    expect("refused" in cleanroomIso14644SheetSpec({ options: { iso_class: 7 } })).toBe(true);
    expect("refused" in cleanroomIso14644SheetSpec({ options: { iso_class: 3, floor_area_sf: 1000, ceiling_height_ft: 10 } })).toBe(true);
  });
});
