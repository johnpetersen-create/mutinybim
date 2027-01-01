/**
 * @jest-environment node
 *
 * Tests for `mech.hydronic_pump_head` (ASHRAE Fundamentals Ch. 22/31,
 * ASHRAE HVAC Systems & Equipment Ch. 13/44, Crane TP-410) and its live
 * calculation sheet block (`CALC_SHEET_POINT`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, compareReferenceCase } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, calcSheetTemplate, evaluateCalcSheet, renderCalcSheet, type CalcSheetContext } from "@permitzip/bim-kernel/calc-sheets";
import {
  HYDRONIC_PUMP_HEAD_CALC_ID,
  HYDRONIC_PUMP_HEAD_REFERENCES,
  HYDRONIC_PUMP_HEAD_SHEET_ID,
  HYDRONIC_PIPE_MATERIALS,
  HYDRONIC_STANDARD_FITTINGS,
  hydronicPumpHeadInputsFromOptions,
  hydronicPumpHeadSheetOptions,
  hydronicPumpHeadSheetSpec,
  resolveFluidProperties,
  resolvePipeGeometry,
  solveDarcyFrictionFactor,
  standardFittingK,
  type HydronicPumpHeadRawInput,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "hydronic-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const SHEET_CTX: CalcSheetContext = {
  tables: { table: () => null },
  limits: {},
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: HYDRONIC_PUMP_HEAD_CALC_ID, inputs });
}

function val(run: Extract<ReturnType<typeof runCalc>, { ok: true }>["run"], key: string) {
  return run.values.find((v) => v.key === key)?.value;
}

describe("mech.hydronic_pump_head", () => {
  describe("reference cases", () => {
    it("ships 4 hand-worked reference cases pinned to 1.0.0 and every case matches", () => {
      expect(HYDRONIC_PUMP_HEAD_REFERENCES).toHaveLength(4);
      for (const ref of HYDRONIC_PUMP_HEAD_REFERENCES) {
        expect(ref.version).toBe("1.0.0");
        const res = runCalc(ref.inputs);
        if (!res.ok) throw new Error(`${ref.label}: ${res.reason}`);
        const mismatches = compareReferenceCase(ref, res.run.values);
        expect(mismatches).toEqual([]);
      }
    });
  });

  describe("fluid properties", () => {
    it("interpolates pure water, propylene glycol, and ethylene glycol accurately", () => {
      const w60 = resolveFluidProperties("water", 0, 60);
      expect(w60.ok).toBe(true);
      if (w60.ok) {
        expect(w60.props.densityLbFt3).toBeCloseTo(62.366, 3);
        expect(w60.props.specificGravity).toBeCloseTo(0.999, 3);
        expect(w60.props.dynamicViscosityCp).toBeCloseTo(1.122, 3);
        expect(w60.props.specificHeatBtuLbF).toBeCloseTo(0.999, 3);
      }

      const pg30 = resolveFluidProperties("propylene_glycol", 30, 40);
      const eg30 = resolveFluidProperties("ethylene_glycol", 30, 40);
      expect(pg30.ok && eg30.ok).toBe(true);
      if (pg30.ok && eg30.ok) {
        // PG has higher viscosity & higher cp than EG at equal concentration/temp.
        expect(pg30.props.dynamicViscosityCp).toBeGreaterThan(eg30.props.dynamicViscosityCp);
        expect(pg30.props.specificHeatBtuLbF).toBeGreaterThan(eg30.props.specificHeatBtuLbF);
        expect(eg30.props.specificGravity).toBeGreaterThan(pg30.props.specificGravity);
        // Raoult vapor-pressure depression keeps aqueous glycol Pv below pure water Pv.
        const w40 = resolveFluidProperties("water", 0, 40);
        if (w40.ok) expect(pg30.props.vaporPressurePsia).toBeLessThan(w40.props.vaporPressurePsia);
      }
    });

    it("refuses temperatures below freezing point and invalid glycol/fluid combinations", () => {
      const frozen = runCalc({
        fluid_type: "propylene_glycol",
        glycol_pct: 20,
        temp_f: 10, // freeze point of 20% PG is ~18 F
        segments: [{ id: "S1", label: "Loop", flow_gpm: 20, length_ft: 50, nominal_size_in: 2, pipe_material: "steel_sch40" }],
      });
      expect(frozen.ok).toBe(false);
      if (!frozen.ok) expect(frozen.reason).toMatch(/freezing point/i);

      const waterWithGlycol = runCalc({
        fluid_type: "water",
        glycol_pct: 20,
        temp_f: 60,
        segments: [{ id: "S1", label: "Loop", flow_gpm: 20, length_ft: 50, nominal_size_in: 2, pipe_material: "steel_sch40" }],
      });
      expect(waterWithGlycol.ok).toBe(false);

      const glycolZero = runCalc({
        fluid_type: "ethylene_glycol",
        glycol_pct: 0,
        temp_f: 60,
        segments: [{ id: "S1", label: "Loop", flow_gpm: 20, length_ft: 50, nominal_size_in: 2, pipe_material: "steel_sch40" }],
      });
      expect(glycolZero.ok).toBe(false);
    });
  });

  describe("Darcy-Weisbach solver, pipe materials, and Crane TP-410 fittings", () => {
    it("solves laminar (f = 64/Re), transitional warning, and turbulent Colebrook-White", () => {
      const lam = solveDarcyFrictionFactor(1200, 0.001);
      expect(lam.regime).toBe("laminar");
      expect(lam.method).toBe("hagen_poiseuille");
      expect(lam.f).toBeCloseTo(64 / 1200, 10);

      const trans = solveDarcyFrictionFactor(3000, 0.0005);
      expect(trans.regime).toBe("transitional");

      const turb = solveDarcyFrictionFactor(100_000, 0.0005);
      expect(turb.regime).toBe("turbulent");
      // Verify Colebrook-White equation residual < 1e-9.
      const lhs = 1 / Math.sqrt(turb.f);
      const rhs = -2 * Math.log10(0.0005 / 3.7 + 2.51 / (100_000 * Math.sqrt(turb.f)));
      expect(Math.abs(lhs - rhs)).toBeLessThan(1e-9);
    });

    it("supports all 5 pipe materials and all 14 standard fittings plus custom K entries", () => {
      for (const mat of HYDRONIC_PIPE_MATERIALS) {
        const g = resolvePipeGeometry(mat, 2);
        expect(g.ok).toBe(true);
      }
      expect(resolvePipeGeometry("copper_type_l", 24).ok).toBe(false);

      for (const fit of HYDRONIC_STANDARD_FITTINGS) {
        const k = standardFittingK(fit, 3);
        expect(k.k).toBeGreaterThan(0);
      }
      // Diameter ratio beta on sudden enlargement and contraction.
      expect(standardFittingK("sudden_enlargement", 3, 0.5).k).toBeCloseTo((1 - 0.25) ** 2, 6);
      expect(standardFittingK("sudden_contraction", 3, 0.5).k).toBeCloseTo(0.5 * (1 - 0.25), 6);

      const res = runCalc({
        fluid_type: "water",
        temp_f: 140,
        segments: [
          {
            id: "H1",
            label: "Heating loop with custom & beta fittings",
            flow_gpm: 40,
            length_ft: 80,
            nominal_size_in: 2.5,
            pipe_material: "pvc_sch80",
            fittings: [
              { type: "sudden_enlargement", count: 1, beta: 0.6 },
              { type: "sudden_contraction", count: 1, beta: 0.6 },
              { label: "3-way mixing valve", k: 3.2, count: 1 },
            ],
            equipment_drop_psi: 5,
            equipment_label: "Plate heat exchanger",
          },
        ],
      });
      if (!res.ok) throw new Error(res.reason);
      // 5 psi converted to ft of 140 F water (rho = 61.381 lb/ft^3): 5 * 144 / 61.381 = 11.73 ft.
      expect(val(res.run, "equipment_head_loss_ft")).toBeCloseTo((5 * 144) / 61.381, 1);
      expect(val(res.run, "status")).toBe("PASS");
    });

    it("emits a transitional-flow warning when Re is in [2300, 4000]", () => {
      // 50% PG at 40 F (mu = 13.4 cP) in 2" Sch 40 at ~20 GPM gives Re ~ 2,700.
      const res = runCalc({
        fluid_type: "propylene_glycol",
        glycol_pct: 50,
        temp_f: 40,
        segments: [{ id: "T1", label: "Slow glycol line", flow_gpm: 20, length_ft: 50, nominal_size_in: 2, pipe_material: "steel_sch40" }],
      });
      if (!res.ok) throw new Error(res.reason);
      expect(res.run.issues.some((i) => i.severity === "warning" && /transitional/i.test(i.message))).toBe(true);
    });
  });

  describe("NPSHa sea-level PASS vs elevation-derated FAIL and pressurized suction", () => {
    const baseOpen: HydronicPumpHeadRawInput = {
      fluid_type: "water",
      temp_f: 85,
      static_head_ft: 22,
      pump_efficiency: 0.78,
      motor_efficiency: 0.93,
      segments: [
        {
          id: "CW1",
          label: "Condenser water loop",
          flow_gpm: 450,
          length_ft: 200,
          nominal_size_in: 6,
          pipe_material: "steel_sch40",
          equipment_drop_ft: 14,
        },
      ],
    };

    it("passes at sea level and fails at 5280 ft elevation for the same NPSHr", () => {
      const seaLevel = runCalc({
        ...baseOpen,
        suction: { elevation_ft: 0, static_head_ft: 4, friction_loss_ft: 3.5, npshr_ft: 26, safety_margin_ft: 2 },
      });
      const denver = runCalc({
        ...baseOpen,
        suction: { elevation_ft: 5280, static_head_ft: 4, friction_loss_ft: 3.5, npshr_ft: 26, safety_margin_ft: 2 },
      });
      if (!seaLevel.ok || !denver.ok) throw new Error("unexpected refusal");
      expect(val(seaLevel.run, "status")).toBe("PASS");
      expect(val(denver.run, "status")).toBe("FAIL");
      expect(Number(val(seaLevel.run, "npsha_ft"))).toBeGreaterThan(Number(val(denver.run, "npsha_ft")) + 5);
    });

    it("accounts for surface gauge pressure on pressurized closed-loop suction", () => {
      const unpressurized = runCalc({
        ...baseOpen,
        suction: { elevation_ft: 0, static_head_ft: -5, friction_loss_ft: 3, npshr_ft: 20, safety_margin_ft: 2 },
      });
      const pressurized = runCalc({
        ...baseOpen,
        suction: { elevation_ft: 0, static_head_ft: -5, surface_gauge_pressure_psi: 12, friction_loss_ft: 3, npshr_ft: 20, safety_margin_ft: 2 },
      });
      if (!unpressurized.ok || !pressurized.ok) throw new Error("unexpected refusal");
      expect(Number(val(pressurized.run, "npsha_ft"))).toBeGreaterThan(Number(val(unpressurized.run, "npsha_ft")) + 25);
    });
  });

  describe("fail-closed input validation", () => {
    it("refuses empty segments, duplicate segment IDs, conflicting flow inputs, unknown material/size, invalid efficiencies, and bad beta", () => {
      expect(runCalc({ temp_f: 60, segments: [] }).ok).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          segments: [
            { id: "S1", label: "A", flow_gpm: 20, length_ft: 50, nominal_size_in: 2 },
            { id: "s1", label: "B", flow_gpm: 20, length_ft: 50, nominal_size_in: 2 },
          ],
        }).ok,
      ).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          segments: [{ id: "S1", label: "Both", flow_gpm: 20, load_btuh: 100_000, delta_t_f: 10, length_ft: 50, nominal_size_in: 2 }],
        }).ok,
      ).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          segments: [{ id: "S1", label: "Neither", length_ft: 50, nominal_size_in: 2 }],
        }).ok,
      ).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          pump_efficiency: 1.05,
          segments: [{ id: "S1", label: "Bad eff", flow_gpm: 20, length_ft: 50, nominal_size_in: 2 }],
        }).ok,
      ).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          segments: [
            {
              id: "S1",
              label: "Bad beta",
              flow_gpm: 20,
              length_ft: 50,
              nominal_size_in: 2,
              fittings: [{ type: "elbow_90_std", count: 1, beta: 0.5 }],
            },
          ],
        }).ok,
      ).toBe(false);
      expect(
        runCalc({
          temp_f: 60,
          pipe_material: "steel_sch40",
          segments: [{ id: "S1", label: "Both equip", flow_gpm: 20, length_ft: 50, nominal_size_in: 2, equipment_drop_ft: 10, equipment_drop_psi: 5 }],
        }).ok,
      ).toBe(false);
    });
  });

  describe("live calculation sheet block (CALC_SHEET_POINT)", () => {
    it("is registered under CALC_SHEET_POINT and agrees exactly with CALC_POINT", () => {
      const tpl = calcSheetTemplate(HYDRONIC_PUMP_HEAD_SHEET_ID);
      expect(tpl?.id).toBe("mech.hydronic_pump_head");
      expect(tpl?.discipline).toBe("mechanical");

      const ref = HYDRONIC_PUMP_HEAD_REFERENCES[0]!;
      const calcRes = runCalc(ref.inputs);
      if (!calcRes.ok) throw new Error(calcRes.reason);

      const options = hydronicPumpHeadSheetOptions(ref.inputs as HydronicPumpHeadRawInput);
      const spec = hydronicPumpHeadSheetSpec({ options });
      if ("refused" in spec) throw new Error(spec.refused);

      const ev = evaluateCalcSheet(EMPTY_MODEL, spec, SHEET_CTX);
      if ("refused" in ev) throw new Error(ev.refused);
      expect(ev.missing).toEqual([]);
      expect(ev.checks.every((c) => c.pass === true)).toBe(true);
      expect(ev.values.tdh_design).toBeCloseTo(Number(val(calcRes.run, "tdh_design_ft")), 1);
      expect(ev.values.bhp).toBeCloseTo(Number(val(calcRes.run, "bhp")), 2);
      expect(ev.values.motor_kw).toBeCloseTo(Number(val(calcRes.run, "motor_input_kw")), 2);

      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.text).toContain("Section: Index-Circuit Segment Schedule");
      expect(rendered.text).toContain("PASS:");
      expect(rendered.text).toContain("Crane Technical Paper No. 410");
      // Verify segment schedule rows have exact column count (no stray '|' characters).
      const lines = rendered.text.split("\n");
      const headerIdx = lines.findIndex((l) => l.startsWith("Seg | GPM | Size / Mat"));
      expect(headerIdx).toBeGreaterThan(0);
      const cols = lines[headerIdx]!.split(" | ").length;
      expect(lines[headerIdx + 1]!.split(" | ").length).toBe(cols);
      expect(lines[headerIdx + 2]!.split(" | ").length).toBe(cols);
    });

    it("chunks large segment arrays across optionPieces and reports FAIL on NPSHa cavitation", () => {
      const ref4 = HYDRONIC_PUMP_HEAD_REFERENCES[3]!;
      const longInputs: HydronicPumpHeadRawInput = {
        ...(ref4.inputs as HydronicPumpHeadRawInput),
        segments: Array.from({ length: 6 }, (_, i) => ({
          id: `CW${i + 1}`,
          label: `Condenser water segment ${i + 1} with pipe | sanitized`,
          flow_gpm: 450,
          length_ft: 40,
          nominal_size_in: 6,
          pipe_material: "steel_sch40" as const,
          fittings: [{ type: "elbow_90_lr" as const, count: 1 }],
          equipment_drop_ft: i === 0 ? 16 : 0,
        })),
      };
      const options = hydronicPumpHeadSheetOptions(longInputs);
      expect(JSON.stringify(longInputs.segments).length).toBeGreaterThan(CALC_OPTION_LENGTH);
      expect(options.segments_json_0).toBeDefined();

      const spec = hydronicPumpHeadSheetSpec({ options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet(EMPTY_MODEL, spec, SHEET_CTX);
      if ("refused" in ev) throw new Error(ev.refused);
      expect(ev.checks.find((c) => c.key === "npsh_check")?.pass).toBe(false);
    });

    it("refuses unknown sheet options and invalid JSON cleanly", () => {
      const badKey = hydronicPumpHeadInputsFromOptions({ temp_f: 44, segments_json: "[]", bogus: 1 });
      expect("refused" in badKey).toBe(true);
      const badJson = hydronicPumpHeadInputsFromOptions({ temp_f: 44, segments_json: "{not json" });
      expect("refused" in badJson).toBe(true);
    });
  });
});
