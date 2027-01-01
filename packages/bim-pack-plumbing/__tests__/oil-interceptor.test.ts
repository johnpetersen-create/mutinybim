/**
 * @jest-environment node
 *
 * Unit & conformance tests for `plumbing.oil_interceptor` (v1.0.0) and its
 * live calc sheet block (`OIL_INTERCEPTOR_TEMPLATE`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import {
  OIL_INTERCEPTOR_CALC_ID,
  OIL_INTERCEPTOR_CALC_VERSION,
  OIL_INTERCEPTOR_EXAMPLE,
  OIL_INTERCEPTOR_REFERENCES,
  OIL_INTERCEPTOR_SHEET_ID,
  oilInterceptorInputFromOptions,
  oilInterceptorSheetOptions,
  oilInterceptorSheetSpec,
  runOilInterceptor,
  waterPropertiesAtF,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "oil-interceptor-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("plumbing.oil_interceptor (IPC 1003.4 / ASPE Vol. 2 / API 421)", () => {
  it("registers under plumbing.oil_interceptor v1.0.0 with 4 pinned reference cases", () => {
    const plugin = registry.get(OIL_INTERCEPTOR_CALC_ID);
    expect(plugin).toBeDefined();
    expect(plugin?.info.version).toBe(OIL_INTERCEPTOR_CALC_VERSION);
    expect(plugin?.info.domain).toBe("plumbing");
    expect(plugin?.info.codeFamily).toBeNull();
    expect(plugin?.info.needsModel).toBe(false);
    expect(OIL_INTERCEPTOR_REFERENCES).toHaveLength(4);
    expect(OIL_INTERCEPTOR_REFERENCES.some((r) => r.edge === true)).toBe(true);
  });

  it("matches all 4 hand-worked reference cases with deterministic runKey", () => {
    for (const ref of OIL_INTERCEPTOR_REFERENCES) {
      const a = registry.run({ calc: OIL_INTERCEPTOR_CALC_ID, inputs: ref.inputs });
      expect(a.ok).toBe(true);
      if (!a.ok) throw new Error(a.reason);
      expect(a.run.issues.filter((i) => i.severity === "error")).toEqual([]);

      const reversed = Object.fromEntries(Object.entries(ref.inputs as Record<string, unknown>).reverse());
      const b = registry.run({ calc: OIL_INTERCEPTOR_CALC_ID, inputs: reversed });
      expect(b.ok).toBe(true);
      if (!b.ok) throw new Error(b.reason);
      expect(b.run.runKey).toBe(a.run.runKey);
      expect(canonicalJson(b.run)).toBe(canonicalJson(a.run));

      const byKey = new Map(a.run.values.map((v) => [v.key, v]));
      for (const [k, exp] of Object.entries(ref.expect)) {
        const got = byKey.get(k);
        expect(got).toBeDefined();
        if (typeof exp.value === "number") {
          const tol = "tol" in exp && typeof exp.tol === "number" ? exp.tol : 0.01;
          expect(Math.abs((got?.value as number) - exp.value)).toBeLessThanOrEqual(tol);
        } else {
          expect(got?.value).toBe(exp.value);
        }
      }
    }
  });

  it("derives flow from floor drains, hose stations, and additional inflow when design_flow_gpm is omitted", () => {
    const out = runOilInterceptor({
      service_mode: "parking_garage",
      drained_area_sqft: 3000,
      floor_drain_count: 4,
      hose_station_count: 1,
      additional_flow_gpm: 5,
    });
    // 4*5 + 1*15 + 5 = 40 gpm
    expect(out.detail.flowSource).toBe("derived");
    expect(out.detail.designFlowGpm).toBe(40);
    expect(out.detail.volumeAutoSelected).toBe(true);
    // Required HRT vol = 40 * 15 / 0.85 = 705.88 gal -> auto-selects 750 gal
    expect(out.detail.recommendedStandardSizeGal).toBe(750);
    expect(out.detail.evaluatedVolumeGal).toBe(750);
    expect(out.detail.status).toBe("PASS");
  });

  it("applies coalescing plate pack (CPI) projected area factor to reduce required plan surface area", () => {
    const base = runOilInterceptor({
      service_mode: "industrial_wash_bay",
      drained_area_sqft: 1500,
      design_flow_gpm: 60,
      provided_volume_gal: 2500,
      liquid_depth_in: 48,
      coalescing_plate_pack: false,
    });
    const cpi = runOilInterceptor({
      service_mode: "industrial_wash_bay",
      drained_area_sqft: 1500,
      design_flow_gpm: 60,
      provided_volume_gal: 2500,
      liquid_depth_in: 48,
      coalescing_plate_pack: true,
      coalescing_area_factor: 3.0,
    });
    expect(cpi.detail.requiredSurfaceAreaFt2).toBeCloseTo(base.detail.requiredSurfaceAreaFt2 / 3.0, 2);
    expect(cpi.detail.coalescingPlatePack).toBe(true);
    expect(cpi.detail.coalescingAreaFactor).toBe(3.0);
  });

  it("reflects water temperature viscosity and oil specific gravity in Stokes' Law rise velocity", () => {
    const cold = runOilInterceptor({ ...OIL_INTERCEPTOR_EXAMPLE, water_temp_f: 50, oil_sg: 0.85 });
    const warm = runOilInterceptor({ ...OIL_INTERCEPTOR_EXAMPLE, water_temp_f: 100, oil_sg: 0.85 });
    const gasoline = runOilInterceptor({ ...OIL_INTERCEPTOR_EXAMPLE, water_temp_f: 60, oil_sg: 0.74 });
    const motorOil = runOilInterceptor({ ...OIL_INTERCEPTOR_EXAMPLE, water_temp_f: 60, oil_sg: 0.85 });

    expect(warm.detail.stokesRiseVelocityFpm).toBeGreaterThan(cold.detail.stokesRiseVelocityFpm);
    expect(gasoline.detail.stokesRiseVelocityFpm).toBeGreaterThan(motorOil.detail.stokesRiseVelocityFpm);
    expect(waterPropertiesAtF(60).densityKgM3).toBeCloseTo(999.01, 2);
    expect(waterPropertiesAtF(60).viscosityPaS).toBeCloseTo(0.001122, 6);
  });

  it("fails closed on invalid inputs, missing flow, conflicting geometry, or oil storage exceeding volume", () => {
    const noFlow = registry.run({
      calc: OIL_INTERCEPTOR_CALC_ID,
      inputs: { service_mode: "repair_garage", drained_area_sqft: 1000 },
    });
    expect(noFlow.ok).toBe(true);
    if (noFlow.ok) {
      expect(noFlow.run.issues[0]?.severity).toBe("error");
      expect(noFlow.run.issues[0]?.message).toMatch(/design_flow_gpm/i);
    }

    const badOilVol = registry.run({
      calc: OIL_INTERCEPTOR_CALC_ID,
      inputs: { ...OIL_INTERCEPTOR_EXAMPLE, provided_volume_gal: 250, provided_oil_storage_gal: 300 },
    });
    expect(badOilVol.ok).toBe(true);
    if (badOilVol.ok) {
      expect(badOilVol.run.issues[0]?.severity).toBe("error");
      expect(badOilVol.run.issues[0]?.message).toMatch(/provided_oil_storage_gal/i);
    }

    const badGeom = registry.run({
      calc: OIL_INTERCEPTOR_CALC_ID,
      inputs: { ...OIL_INTERCEPTOR_EXAMPLE, length_ft: 10, width_ft: 4, surface_area_ft2: 20 },
    });
    expect(badGeom.ok).toBe(true);
    if (badGeom.ok) {
      expect(badGeom.run.issues[0]?.severity).toBe("error");
      expect(badGeom.run.issues[0]?.message).toMatch(/Conflicting geometry/i);
    }

    const unknownField = registry.run({
      calc: OIL_INTERCEPTOR_CALC_ID,
      inputs: { ...OIL_INTERCEPTOR_EXAMPLE, bogus_key: 123 },
    });
    expect(unknownField.ok).toBe(false);
  });

  it("builds a clean live calc sheet block with zero unresolved tokens and pipe-free cell values", () => {
    const options = oilInterceptorSheetOptions(OIL_INTERCEPTOR_EXAMPLE, { mark: "OI-1" });
    const decoded = oilInterceptorInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const spec = oilInterceptorSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    expect(spec.template).toBe(OIL_INTERCEPTOR_SHEET_ID);
    expect(spec.title).toContain("OI-1");
    expect(spec.title).toContain("PASS");

    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("\n");
        expect(h).not.toContain("|");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
        }
      }
    }

    const rendered = renderCalcBlock(EMPTY_MODEL, { template: OIL_INTERCEPTOR_SHEET_ID, options }, undefined);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Section: IPC 1003.4 / API 421 Compliance Checks");
    expect(rendered.text).toContain("Section: Separator Selection Summary");
    expect(rendered.text).toContain("Overall Compliance | PASS");

    // Refuses unknown or missing options
    expect("refused" in oilInterceptorInputFromOptions({ bad: "1" })).toBe(true);
    expect("refused" in oilInterceptorInputFromOptions({})).toBe(true);
    expect("refused" in oilInterceptorInputFromOptions({ oi0: "{not-json" })).toBe(true);
  });
});
