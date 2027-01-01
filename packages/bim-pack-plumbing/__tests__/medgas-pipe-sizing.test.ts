/**
 * @jest-environment node
 *
 * Unit & integration verification for NFPA 99-2024 Medical Gas & Vacuum Pipe Sizing
 * (`plumbing.medgas_pipe_sizing`) and its live calculation sheet template.
 */
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetSpecProblems, placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASTM_B819_TUBE_TABLE,
  MEDGAS_PIPE_SIZING_CALC_ID,
  MEDGAS_PIPE_SIZING_SHEET_ID,
  MEDGAS_SERVICES,
  MEDGAS_SERVICE_IDS,
  medgasPipeSizingSheetOptions,
  medgasPipeSizingSheetSpec,
  runMedgasPipeSizing,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "medgas-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const EMPTY_SHEET_CTX = {
  tables: { table: () => null },
  limits: { project: [], firm: [], code: [] },
};

describe("plumbing.medgas_pipe_sizing (NFPA 99-2024)", () => {
  const registry = builtinCalcRegistry();

  it("supports all 8 NFPA 99 medical gas and vacuum services with exact color codes and defaults", () => {
    expect(MEDGAS_SERVICE_IDS).toEqual([
      "oxygen",
      "medical_air",
      "nitrous_oxide",
      "carbon_dioxide",
      "nitrogen",
      "instrument_air",
      "medical_vacuum",
      "wagd",
    ]);

    expect(MEDGAS_SERVICES.oxygen).toMatchObject({ colorCode: "Green", defaultPressurePsig: 50, defaultAllowableLossPsi: 5, specificGravity: 1.105 });
    expect(MEDGAS_SERVICES.medical_air).toMatchObject({ colorCode: "Yellow", defaultPressurePsig: 50, defaultAllowableLossPsi: 5, specificGravity: 1.0 });
    expect(MEDGAS_SERVICES.nitrous_oxide).toMatchObject({ colorCode: "Blue", defaultPressurePsig: 50, defaultAllowableLossPsi: 5, specificGravity: 1.53 });
    expect(MEDGAS_SERVICES.carbon_dioxide).toMatchObject({ colorCode: "Gray", defaultPressurePsig: 50, defaultAllowableLossPsi: 5, specificGravity: 1.529 });
    expect(MEDGAS_SERVICES.nitrogen).toMatchObject({ colorCode: "Black", defaultPressurePsig: 160, defaultAllowableLossPsi: 20, specificGravity: 0.967 });
    expect(MEDGAS_SERVICES.instrument_air).toMatchObject({ colorCode: "Red", defaultPressurePsig: 160, defaultAllowableLossPsi: 20, specificGravity: 1.0 });
    expect(MEDGAS_SERVICES.medical_vacuum).toMatchObject({ colorCode: "White", defaultVacuumInHg: 19, defaultAllowableLossInHg: 3, minMainNominalIn: 0.75, minDropNominalIn: 0.5 });
    expect(MEDGAS_SERVICES.wagd).toMatchObject({ colorCode: "Violet", defaultVacuumInHg: 19, defaultAllowableLossInHg: 3, minMainNominalIn: 0.75, minDropNominalIn: 0.5 });

    for (const service of MEDGAS_SERVICE_IDS) {
      const res = registry.run({
        calc: MEDGAS_PIPE_SIZING_CALC_ID,
        inputs: { service, design_flow_scfm: 12, actual_length_ft: 120 },
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.run.values.find((v) => v.key === "status")?.value).toBe("PASS");
      }
    }
  });

  it("uses exact ASTM B819 Type L and Type K internal diameters from 1/2 in through 4 in", () => {
    expect(ASTM_B819_TUBE_TABLE.map((r) => [r.nominalIn, r.idLIn, r.idKIn])).toEqual([
      [0.5, 0.545, 0.527],
      [0.75, 0.785, 0.745],
      [1, 1.025, 0.995],
      [1.25, 1.265, 1.245],
      [1.5, 1.505, 1.481],
      [2, 1.985, 1.959],
      [2.5, 2.465, 2.435],
      [3, 2.945, 2.907],
      [4, 3.905, 3.857],
    ]);
  });

  it("enforces NFPA 99 5.1.10.11.1 minimum 3/4 in size floor on low-flow vacuum mains/branches while allowing 1/2 in drops", () => {
    const main = runMedgasPipeSizing({
      service: "medical_vacuum",
      design_flow_scfm: 0.8,
      actual_length_ft: 40,
      segment_role: "main_or_branch",
    }).detail;
    expect(main.minCodeNominalIn).toBe(0.75);
    expect(main.recommendedNominalIn).toBe(0.75);
    expect(main.status).toBe("PASS");

    const undersizedMain = runMedgasPipeSizing({
      service: "medical_vacuum",
      design_flow_scfm: 0.8,
      actual_length_ft: 40,
      segment_role: "main_or_branch",
      provided_nominal_in: 0.5,
    }).detail;
    expect(undersizedMain.meetsMinSize).toBe(false);
    expect(undersizedMain.status).toBe("FAIL");
    expect(undersizedMain.failedChecks).toContain("min_size");
    expect(undersizedMain.recommendedNominalIn).toBe(0.75);

    const drop = runMedgasPipeSizing({
      service: "medical_vacuum",
      design_flow_scfm: 0.8,
      actual_length_ft: 15,
      segment_role: "drop",
      provided_nominal_in: 0.5,
    }).detail;
    expect(drop.minCodeNominalIn).toBe(0.5);
    expect(drop.meetsMinSize).toBe(true);
    expect(drop.status).toBe("PASS");
  });

  it("flags Type L above 185 psig per NFPA 99 5.1.10.1.4.2 while passing Type K", () => {
    const typeL = runMedgasPipeSizing({
      service: "nitrogen",
      tube_type: "type_l",
      operating_pressure_psig: 200,
      design_flow_scfm: 25,
      equiv_length_ft: 200,
    }).detail;
    expect(typeL.tubePressureRatingOk).toBe(false);
    expect(typeL.status).toBe("FAIL");
    expect(typeL.failedChecks).toContain("tube_pressure_rating");

    const typeK = runMedgasPipeSizing({
      service: "nitrogen",
      tube_type: "type_k",
      operating_pressure_psig: 200,
      design_flow_scfm: 25,
      equiv_length_ft: 200,
    }).detail;
    expect(typeK.tubePressureRatingOk).toBe(true);
    expect(typeK.status).toBe("PASS");
  });

  it("computes zone diversity overrides, default outlet flows, and explicit equiv_length_ft cleanly", () => {
    const res = runMedgasPipeSizing({
      service: "medical_air",
      zones: [
        { label: "Trauma Bays", space_type: "emergency_trauma", outlet_count: 6, diversity_factor: 0.9 },
        { label: "Recovery", space_type: "recovery_pacu", outlet_count: 8, flow_per_outlet_lpm: 25 },
      ],
      equiv_length_ft: 220,
    }).detail;
    expect(res.totalOutlets).toBe(14);
    expect(res.zones[0]?.diversityFactor).toBe(0.9);
    expect(res.zones[0]?.diversitySource).toBe("override");
    expect(res.zones[1]?.diversitySource).toBe("aspe_schedule");
    expect(res.equivLengthFt).toBe(220);
    expect(res.actualLengthFt).toBeNull();
    expect(res.status).toBe("PASS");
  });

  it("refuses mutually exclusive or cross-mode invalid inputs", () => {
    expect(registry.run({ calc: MEDGAS_PIPE_SIZING_CALC_ID, inputs: { service: "oxygen", actual_length_ft: 100 } }).ok).toBe(false);
    expect(
      registry.run({
        calc: MEDGAS_PIPE_SIZING_CALC_ID,
        inputs: { service: "oxygen", design_flow_scfm: 10, zones: [{ space_type: "operating_room", outlet_count: 2 }], actual_length_ft: 100 },
      }).ok,
    ).toBe(false);
    expect(
      registry.run({
        calc: MEDGAS_PIPE_SIZING_CALC_ID,
        inputs: { service: "oxygen", design_flow_scfm: 10, actual_length_ft: 100, equiv_length_ft: 150 },
      }).ok,
    ).toBe(false);
    expect(
      registry.run({
        calc: MEDGAS_PIPE_SIZING_CALC_ID,
        inputs: { service: "oxygen", design_flow_scfm: 10, actual_length_ft: 100, operating_vacuum_in_hg: 19 },
      }).ok,
    ).toBe(false);
    expect(
      registry.run({
        calc: MEDGAS_PIPE_SIZING_CALC_ID,
        inputs: { service: "medical_vacuum", design_flow_scfm: 10, actual_length_ft: 100, operating_pressure_psig: 50 },
      }).ok,
    ).toBe(false);
  });

  it("is deterministic across key orderings", () => {
    const a = registry.run({
      calc: MEDGAS_PIPE_SIZING_CALC_ID,
      inputs: { service: "oxygen", tube_type: "type_l", design_flow_scfm: 20, actual_length_ft: 300 },
    });
    const b = registry.run({
      calc: MEDGAS_PIPE_SIZING_CALC_ID,
      inputs: { actual_length_ft: 300, design_flow_scfm: 20, tube_type: "type_l", service: "oxygen" },
    });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(canonicalJson(b.run)).toBe(canonicalJson(a.run));
    }
  });

  it("builds and evaluates the live plumbing.medgas_pipe_sizing calculation sheet without spec problems", () => {
    const built = medgasPipeSizingSheetOptions({
      mark: "O2-MAIN-1",
      service: "oxygen",
      tube_type: "type_l",
      zones: [
        { label: "OR Suite", space_type: "operating_room", outlet_count: 4, flow_per_outlet_lpm: 50 },
        { label: "ICU Wing", space_type: "icu_ccu", outlet_count: 12, flow_per_outlet_lpm: 30 },
        { label: "Patient Wing", space_type: "patient_room", outlet_count: 30, flow_per_outlet_lpm: 20 },
      ],
      actual_length_ft: 300,
      fitting_allowance_factor: 1.5,
      provided_nominal_in: 1,
    });
    expect("options" in built).toBe(true);
    if (!("options" in built)) return;

    const placed = placeCalcSheet(EMPTY_MODEL, MEDGAS_PIPE_SIZING_SHEET_ID, { options: built.options }, EMPTY_SHEET_CTX);
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) return;

    expect(calcSheetSpecProblems(placed.spec)).toEqual([]);
    expect(placed.spec.sections?.length).toBe(3);
    expect(placed.evaluation.values.loss_util).toBeCloseTo(0.172, 2);
    expect(placed.evaluation.missing).toEqual([]);

    const refusedUnknown = medgasPipeSizingSheetSpec({ options: { ...built.options, bogusOption: 1 } });
    expect("refused" in refusedUnknown && refusedUnknown.refused).toMatch(/bogusOption/);
  });
});
