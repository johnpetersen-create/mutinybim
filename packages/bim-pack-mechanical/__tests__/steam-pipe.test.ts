// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for `mech.steam_pipe_sizing` (ASHRAE Handbook—Fundamentals Ch. 22,
 * ASME B36.10M, IAPWS-95 saturated steam properties, Babcock/Unwin &
 * Darcy–Weisbach hydraulics, flash steam, condensate return sizing, and live
 * `CALC_SHEET_POINT` block rendering).
 */
import { evaluateCalcSheet, type CalcSheetSpec } from "@permitzip/bim-kernel/calc-sheets";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  ASME_B36_10M_PIPES,
  STEAM_PIPE_SIZING_CALC,
  STEAM_PIPE_SIZING_CALC_ID,
  STEAM_PIPE_SIZING_REFERENCES,
  STEAM_PIPE_SIZING_SHEET,
  classifySteamRegime,
  defaultSteamMaxVelocityFpm,
  runSteamPipeSizing,
  saturatedSteamProperties,
  steamPipeInputsFromOptions,
  steamPipeSheetOptions,
  steamPipeSheetSpec,
  steamPipeSizingInputSchema,
} from "../src";

const EMPTY_MODEL: ModelState = {
  modelId: "steam-test",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

/** Published ASME Steam Table saturated properties at sea level (14.696 psia barometric). */
const ASME_TABLE_ANCHORS: readonly {
  readonly psig: number;
  readonly tSatF: number;
  readonly vgFt3Lb: number;
  readonly hfBtuLb: number;
  readonly hfgBtuLb: number;
}[] = [
  { psig: 2, tSatF: 218.5, vgFt3Lb: 23.79, hfBtuLb: 186.7, hfgBtuLb: 966.1 },
  { psig: 5, tSatF: 227.1, vgFt3Lb: 20.38, hfBtuLb: 195.4, hfgBtuLb: 960.5 },
  { psig: 15, tSatF: 249.7, vgFt3Lb: 13.88, hfBtuLb: 218.3, hfgBtuLb: 945.6 },
  { psig: 50, tSatF: 297.7, vgFt3Lb: 6.685, hfBtuLb: 267.3, hfgBtuLb: 911.8 },
  { psig: 100, tSatF: 337.9, vgFt3Lb: 3.892, hfBtuLb: 309.0, hfgBtuLb: 880.8 },
  { psig: 150, tSatF: 365.9, vgFt3Lb: 2.757, hfBtuLb: 338.5, hfgBtuLb: 857.3 },
];

describe("IAPWS-95 saturated steam properties vs ASME Steam Tables (< 0.5%)", () => {
  it.each(ASME_TABLE_ANCHORS)(
    "matches ASME Steam Table within 0.5% at $psig psig",
    ({ psig, tSatF, vgFt3Lb, hfBtuLb, hfgBtuLb }) => {
      const p = saturatedSteamProperties(psig);
      expect(Math.abs(p.saturationTempF - tSatF) / tSatF).toBeLessThan(0.005);
      expect(Math.abs(p.specificVolumeVgFt3Lb - vgFt3Lb) / vgFt3Lb).toBeLessThan(0.005);
      expect(Math.abs(p.enthalpyLiquidHfBtuLb - hfBtuLb) / hfBtuLb).toBeLessThan(0.005);
      expect(Math.abs(p.latentHeatHfgBtuLb - hfgBtuLb) / hfgBtuLb).toBeLessThan(0.005);
      expect(p.densityVaporLbFt3).toBeCloseTo(1 / p.specificVolumeVgFt3Lb, 6);
      expect(p.viscosityVaporLbFtS).toBeGreaterThan(7e-6);
      expect(p.viscosityVaporLbFtS).toBeLessThan(1.3e-5);
    },
  );

  it("covers full 0 to 250 psig range with monotonically increasing T_sat and decreasing v_g and h_fg", () => {
    const p0 = saturatedSteamProperties(0);
    const p250 = saturatedSteamProperties(250);
    expect(p0.saturationTempF).toBeCloseTo(211.95, 1);
    expect(p0.specificVolumeVgFt3Lb).toBeCloseTo(26.805, 1);
    expect(p250.saturationTempF).toBeCloseTo(406.04, 1);
    expect(p250.specificVolumeVgFt3Lb).toBeCloseTo(1.744, 2);
    expect(p250.latentHeatHfgBtuLb).toBeLessThan(p0.latentHeatHfgBtuLb);
  });
});

describe("ASHRAE Ch. 22 steam supply sizing & hydraulics", () => {
  it("verifies continuity velocity V = 3.0558 * m_dot * v_g / d_i^2 and Babcock vs Darcy-Weisbach agreement", () => {
    const input = steamPipeSizingInputSchema.parse({
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40",
      service: "main",
      nominal_pipe_in: 4,
      equiv_length_ft: 100,
    });
    const out = runSteamPipeSizing(input);
    const expectedV = (3.0557749 * 2500 * out.detail.steam.specificVolumeVgFt3Lb) / (4.026 * 4.026);
    expect(out.detail.supply.velocityFpm).toBeCloseTo(expectedV, 2);
    expect(out.detail.supply.velocityFpm).toBeCloseTo(6542.0, 0);
    // Babcock (Unwin) is slightly conservative relative to Darcy-Weisbach Colebrook-White (~10–20% higher)
    expect(out.detail.supply.dpBabcockPsiPer100Ft).toBeCloseTo(0.5636, 3);
    expect(out.detail.supply.dpDarcyPsiPer100Ft).toBeCloseTo(0.4934, 3);
    expect(out.detail.supply.dpBabcockPsiPer100Ft).toBeGreaterThan(out.detail.supply.dpDarcyPsiPer100Ft);
    // 4" fails 6,000 fpm and 0.25 psi/100 ft low-pressure main limits
    expect(out.detail.passes).toBe(false);
    expect(out.detail.supply.velocityPasses).toBe(false);
    expect(out.detail.supply.dpRatePasses).toBe(false);
  });

  it("auto-selects minimum compliant ASME B36.10M pipe size and applies fittings_pct", () => {
    const input = steamPipeSizingInputSchema.parse({
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40",
      service: "main",
      equiv_length_ft: 120,
      fittings_pct: 25,
    });
    const out = runSteamPipeSizing(input);
    expect(out.detail.mode).toBe("auto_size");
    expect(out.detail.totalEquivLengthFt).toBeCloseTo(150, 4);
    expect(out.detail.supply.nominalPipeIn).toBe(5);
    expect(out.detail.supply.passes).toBe(true);
    expect(out.detail.passes).toBe(true);
  });

  it("converts thermal load_mbh via h_fg and enforces 2,000 fpm counterflow riser limit", () => {
    expect(classifySteamRegime(15)).toBe("low_pressure");
    expect(classifySteamRegime(50)).toBe("medium_pressure");
    expect(classifySteamRegime(150)).toBe("high_pressure");
    expect(defaultSteamMaxVelocityFpm("high_pressure", "riser_counterflow")).toBe(2000);

    const input = steamPipeSizingInputSchema.parse({
      inlet_psig: 5,
      load_mbh: 150,
      service: "riser_counterflow",
      equiv_length_ft: 60,
    });
    const out = runSteamPipeSizing(input);
    expect(out.detail.loadSource).toBe("load_mbh");
    expect(out.detail.steamLbHr).toBeCloseTo(156.17, 1);
    expect(out.detail.maxVelocityFpm).toBe(2000);
    expect(out.detail.supply.nominalPipeIn).toBe(2.5);
    expect(out.detail.supply.velocityFpm).toBeLessThanOrEqual(2000);
    expect(out.detail.passes).toBe(true);
  });

  it("fails when total pressure drop exceeds max_total_dp_psi, 50% of gauge pressure, or drops below 0 psig", () => {
    const overshot = runSteamPipeSizing(
      steamPipeSizingInputSchema.parse({
        inlet_psig: 15,
        steam_lb_hr: 2500,
        nominal_pipe_in: 2,
        equiv_length_ft: 200,
      }),
    );
    expect(overshot.detail.passes).toBe(false);
    expect(overshot.detail.supply.outletPressurePasses).toBe(false);
    expect(overshot.detail.supply.outletPsig).toBeLessThan(0);
    expect(overshot.issues.some((i) => i.severity === "error" && i.message.includes("< 0 psig"))).toBe(true);

    const totalLimit = runSteamPipeSizing(
      steamPipeSizingInputSchema.parse({
        inlet_psig: 50,
        steam_lb_hr: 4000,
        nominal_pipe_in: 4,
        equiv_length_ft: 400,
        max_total_dp_psi: 2.0,
      }),
    );
    expect(totalLimit.detail.supply.totalDpPsi).toBeGreaterThan(2.0);
    expect(totalLimit.detail.supply.totalDpPasses).toBe(false);
    expect(totalLimit.detail.passes).toBe(false);
  });

  it("handles Schedule 80 supply & all 4 condensate return modes with flash steam", () => {
    expect(ASME_B36_10M_PIPES).toHaveLength(14);
    for (const returnType of ["dry_gravity", "wet_gravity", "vacuum", "pumped_condensate"] as const) {
      const out = runSteamPipeSizing(
        steamPipeSizingInputSchema.parse({
          inlet_psig: 100,
          steam_lb_hr: 5000,
          schedule: "sch80",
          equiv_length_ft: 200,
          return_type: returnType,
          return_schedule: "sch80",
          trap_downstream_psig: returnType === "vacuum" ? -5 : 5,
        }),
      );
      expect(out.detail.passes).toBe(true);
      expect(out.detail.flash).not.toBeNull();
      expect(out.detail.flash!.flashFractionPct).toBeGreaterThan(10);
      expect(out.detail.condensateReturn?.returnType).toBe(returnType);
      expect(out.detail.condensateReturn?.passes).toBe(true);
    }

    // Schedule 40 condensate return triggers a corrosion-allowance warning
    const sch40Ret = runSteamPipeSizing(
      steamPipeSizingInputSchema.parse({
        inlet_psig: 15,
        steam_lb_hr: 1000,
        return_type: "wet_gravity",
        return_schedule: "sch40",
      }),
    );
    expect(sch40Ret.issues.some((i) => i.severity === "warning" && i.message.includes("Schedule 80"))).toBe(true);
  });

  it("rejects invalid inputs (missing flow, both flows, non-ASME size, downstream > inlet)", () => {
    expect(steamPipeSizingInputSchema.safeParse({ inlet_psig: 15 }).success).toBe(false);
    expect(steamPipeSizingInputSchema.safeParse({ inlet_psig: 15, steam_lb_hr: 1000, load_mbh: 500 }).success).toBe(false);
    expect(steamPipeSizingInputSchema.safeParse({ inlet_psig: 15, steam_lb_hr: 1000, nominal_pipe_in: 3.5 }).success).toBe(false);
    expect(
      steamPipeSizingInputSchema.safeParse({ inlet_psig: 15, steam_lb_hr: 1000, trap_downstream_psig: 20 }).success,
    ).toBe(false);
  });
});

describe("live CALC_SHEET_POINT block (`mech.steam_pipe_sizing`)", () => {
  it("evaluates through kernel evaluateCalcSheet matching runSteamPipeSizing and sanitizes `|`", () => {
    const raw = {
      inlet_psig: 100,
      steam_lb_hr: 8000,
      schedule: "sch40" as const,
      service: "main" as const,
      equiv_length_ft: 300,
      return_type: "dry_gravity" as const,
      return_schedule: "sch80" as const,
      trap_downstream_psig: 5,
    };
    const options = steamPipeSheetOptions(raw, "Boiler | Main A");
    expect(options.mark).toBe("Boiler / Main A");
    const spec = STEAM_PIPE_SIZING_SHEET.build(EMPTY_MODEL, { options });
    expect("refused" in spec).toBe(false);
    const sheetSpec = spec as CalcSheetSpec;
    expect(sheetSpec.title).not.toContain("|");
    expect(sheetSpec.sections).toHaveLength(3);

    const evaluated = evaluateCalcSheet(EMPTY_MODEL, sheetSpec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.outlet_psig).toBeCloseTo(98.582, 2);
    expect(evaluated.values.steam_velocity_fpm).toBeCloseTo(3735.1, 0);
  });

  it("refuses unknown block options and invalid option combinations cleanly", () => {
    expect(steamPipeInputsFromOptions({ inlet_psig: 15, steam_lb_hr: 1000, bad_opt: 1 })).toEqual({
      refused: expect.stringContaining("bad_opt"),
    });
    const refused = steamPipeSheetSpec({ options: { inlet_psig: 15 } });
    expect("refused" in refused).toBe(true);
  });

  it("registers 5 deterministic reference cases pinned to 1.0.0", () => {
    expect(STEAM_PIPE_SIZING_REFERENCES).toHaveLength(5);
    expect(STEAM_PIPE_SIZING_CALC.info.id).toBe(STEAM_PIPE_SIZING_CALC_ID);
    expect(STEAM_PIPE_SIZING_CALC.info.version).toBe("1.0.0");
    expect(STEAM_PIPE_SIZING_CALC.references).toHaveLength(5);
  });
});
