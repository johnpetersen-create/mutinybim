/**
 * @jest-environment node
 *
 * Unit, reference-case, refusal, and calc-sheet tests for
 * `plumbing.compressed_air_receiver` (v1.0.0) — ASPE Vol. 3 Ch. 4 & CAGI
 * air receiver storage, compressor duty cycle / BHP, dryer purge, and
 * distribution header velocity & Harris friction loss.
 */
import { builtinCalcRegistry, compareReferenceCase, referenceMismatchWords } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import {
  COMPRESSED_AIR_RECEIVER_CALC_ID,
  COMPRESSED_AIR_RECEIVER_REFERENCES,
  COMPRESSED_AIR_RECEIVER_SHEET_ID,
  STANDARD_ASME_RECEIVER_GAL,
  compressedAirReceiverCalc,
  compressedAirReceiverInputFromOptions,
  compressedAirReceiverSheetOptions,
  compressedAirReceiverSheetSpec,
  runCompressedAirReceiver,
  selectStandardAsmeReceiverGal,
} from "../src";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "compressed-air-unit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.compressed_air_receiver (ASPE Vol. 3 Ch. 4 & CAGI)", () => {
  it("passes all 4 hand-worked v1.0.0 reference cases via builtinCalcRegistry", () => {
    const registry = builtinCalcRegistry();
    expect(COMPRESSED_AIR_RECEIVER_REFERENCES).toHaveLength(4);
    expect(COMPRESSED_AIR_RECEIVER_REFERENCES.some((c) => c.edge === true)).toBe(true);
    expect(compressedAirReceiverCalc.info.references).toEqual({ count: 4, kinds: { hand: 4 }, edges: 2 });

    for (const refCase of COMPRESSED_AIR_RECEIVER_REFERENCES) {
      const outcome = registry.run({ calc: refCase.calc, inputs: refCase.inputs });
      if (!outcome.ok) throw new Error(`Reference case "${refCase.label}" refused: ${outcome.reason}`);
      const mismatches = compareReferenceCase(refCase, outcome.run.values);
      if (mismatches.length > 0) {
        throw new Error(referenceMismatchWords(refCase, mismatches));
      }
      expect(mismatches).toEqual([]);
    }
  });

  it("accounts for 15% heatless desiccant purge air vs 0% refrigerated/none purge", () => {
    const base = {
      average_demand_scfm: 100,
      peak_demand_scfm: 150,
      leakage_allowance_fraction: 0,
      future_growth_factor: 1.0,
      duty_cycle_fraction: 0.7,
      distribution_pipe_id_in: 2.067,
      equivalent_length_ft: 200,
    };
    const refrig = runCompressedAirReceiver({ ...base, dryer_type: "refrigerated" }).detail;
    const desiccant = runCompressedAirReceiver({ ...base, dryer_type: "desiccant_heatless" }).detail;
    const wet = runCompressedAirReceiver({ ...base, dryer_type: "none" }).detail;

    expect(refrig.dryerPurgeScfm).toBe(0);
    expect(wet.dryerPurgeScfm).toBe(0);
    expect(wet.dryerRatedScfm).toBe(0);
    expect(desiccant.dryerPurgeScfm).toBeCloseTo(15.0, 4);
    expect(desiccant.requiredCompressorScfm).toBeCloseTo(115 / 0.7, 3);
    expect(desiccant.requiredCompressorScfm).toBeGreaterThan(refrig.requiredCompressorScfm);
    expect(refrig.dryerRatedScfm).toBeGreaterThanOrEqual(refrig.effectiveCompressorScfm);
  });

  it("selects control cycling floor vs pump-down surge storage and standard ASME tank sizes", () => {
    const vsd = runCompressedAirReceiver({
      average_demand_scfm: 100,
      leakage_allowance_fraction: 0,
      future_growth_factor: 1.0,
      control_mode: "vsd",
      distribution_pipe_id_in: 2.067,
      equivalent_length_ft: 150,
    }).detail;
    const loadUnload = runCompressedAirReceiver({
      average_demand_scfm: 100,
      leakage_allowance_fraction: 0,
      future_growth_factor: 1.0,
      control_mode: "load_unload",
      distribution_pipe_id_in: 2.067,
      equivalent_length_ft: 150,
    }).detail;

    expect(vsd.galPerScfmFactor).toBe(1.5);
    expect(loadUnload.galPerScfmFactor).toBe(3.5);
    expect(loadUnload.controlFloorReceiverGal).toBeGreaterThan(vsd.controlFloorReceiverGal);
    expect(vsd.governingReceiverBasis).toBe("control_cycling_floor");

    expect(selectStandardAsmeReceiverGal(28)).toEqual({ recommendedGal: 30, parallelTanks: 1 });
    expect(selectStandardAsmeReceiverGal(581.9)).toEqual({ recommendedGal: 660, parallelTanks: 1 });
    expect(selectStandardAsmeReceiverGal(2100)).toEqual({ recommendedGal: 2100, parallelTanks: 1 });
    expect(selectStandardAsmeReceiverGal(3500)).toEqual({ recommendedGal: null, parallelTanks: 2 });
    expect(STANDARD_ASME_RECEIVER_GAL).toEqual([30, 60, 80, 120, 200, 240, 400, 500, 660, 1060, 1550, 2100]);
  });

  it("advises parallel ASME tanks when required volume exceeds 2,100 gal", () => {
    const out = runCompressedAirReceiver({
      peak_demand_scfm: 600,
      compressor_capacity_scfm: 200,
      leakage_allowance_fraction: 0,
      future_growth_factor: 1.0,
      receiver_pressure_psig: 115,
      min_system_pressure_psig: 95,
      storage_time_min: 3.0,
      distribution_pipe_id_in: 4.026,
      equivalent_length_ft: 200,
    });
    expect(out.detail.requiredReceiverGal).toBeGreaterThan(2100);
    expect(out.detail.recommendedReceiverGal).toBeNull();
    expect(out.detail.parallelTanksRecommended).toBeGreaterThanOrEqual(2);
    expect(out.detail.warnings.some((w) => w.includes("parallel"))).toBe(true);
  });

  it("emits strictly alphabetical snake_case CalcValue keys with zero digits and valid citations", () => {
    const registry = builtinCalcRegistry();
    const res = registry.run({
      calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
      inputs: compressedAirReceiverCalc.info.example,
    });
    if (!res.ok) throw new Error(res.reason);
    for (const v of res.run.values) {
      expect(v.key).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(v.cite.length).toBeGreaterThan(0);
    }
  });

  it("refuses invalid physical and schema inputs fail-closed", () => {
    const registry = builtinCalcRegistry();
    // Neither peak nor average demand
    expect(
      registry.run({
        calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
        inputs: { distribution_pipe_id_in: 2, equivalent_length_ft: 100 },
      }).ok,
    ).toBe(false);
    // P2 >= P1
    expect(
      registry.run({
        calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
        inputs: {
          average_demand_scfm: 50,
          receiver_pressure_psig: 90,
          min_system_pressure_psig: 95,
          distribution_pipe_id_in: 2,
          equivalent_length_ft: 100,
        },
      }).ok,
    ).toBe(false);
    // peak < average
    expect(
      registry.run({
        calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
        inputs: {
          average_demand_scfm: 100,
          peak_demand_scfm: 80,
          distribution_pipe_id_in: 2,
          equivalent_length_ft: 100,
        },
      }).ok,
    ).toBe(false);
    // Purge fraction on refrigerated dryer
    expect(
      registry.run({
        calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
        inputs: {
          average_demand_scfm: 80,
          dryer_type: "refrigerated",
          dryer_purge_fraction: 0.15,
          distribution_pipe_id_in: 2,
          equivalent_length_ft: 100,
        },
      }).ok,
    ).toBe(false);
    // Unknown field
    expect(
      registry.run({
        calc: COMPRESSED_AIR_RECEIVER_CALC_ID,
        inputs: {
          average_demand_scfm: 80,
          distribution_pipe_id_in: 2,
          equivalent_length_ft: 100,
          bogus_field: 1,
        },
      }).ok,
    ).toBe(false);
  });

  it("round-trips chunked sheet options and renders a pipe-free live calc block with zero unresolved tokens", () => {
    const input = COMPRESSED_AIR_RECEIVER_REFERENCES[0]!.inputs as Parameters<typeof compressedAirReceiverSheetOptions>[0];
    const options = compressedAirReceiverSheetOptions(input, { mark: "CA-1" });
    expect(options.mark).toBe("CA-1");
    expect(options.car0).toBeDefined();

    const decoded = compressedAirReceiverInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const spec = compressedAirReceiverSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);

    // Every input/step key is strictly alphabetical snake_case with zero digits
    for (const inp of spec.inputs) expect(inp.key).toMatch(/^[a-z]+(_[a-z]+)*$/);
    for (const st of spec.steps) expect(st.key).toMatch(/^[a-z]+(_[a-z]+)*$/);

    // Zero pipe characters inside any table cell or header
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
        }
      }
    }

    const rendered = renderCalcBlock(emptyModel(), { template: COMPRESSED_AIR_RECEIVER_SHEET_ID, options }, undefined);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).not.toMatch(/\{[a-z0-9_]+\}/i);
    expect(rendered.text).toContain("Compressor, Dryer & Receiver Sizing Schedule");
    expect(rendered.text).toContain("Distribution Header Velocity & Friction Summary");
    expect(rendered.text).toContain("PASS");
  });

  it("refuses unknown sheet block options or missing payload", () => {
    expect(compressedAirReceiverInputFromOptions({ unknownOpt: "1" })).toEqual({
      refused: expect.stringContaining("unknownOpt"),
    });
    expect(compressedAirReceiverInputFromOptions({})).toEqual({
      refused: expect.stringContaining("car0"),
    });
  });
});
