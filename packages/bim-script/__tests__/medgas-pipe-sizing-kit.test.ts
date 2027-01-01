/**
 * @jest-environment node
 *
 * Script-kit exposure for NFPA 99-2024 medical gas & vacuum pipe sizing
 * (`plumbing.medgasPipeSizing`, `plumbing.medgasPipeSizingBlock`), upfront
 * `assertKnownOptions` refusal, live calc sheet block placement via
 * `documents.placeCalcBlock`, example execution, and reference discovery.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type MedgasPipeSizingSpec,
  type ScriptContext,
} from "../src";
import medgasExample from "../examples/medgas-pipe-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "medgas-kit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const O2_SPEC: MedgasPipeSizingSpec = {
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
};

describe("plumbing.medgasPipeSizing and plumbing.medgasPipeSizingBlock", () => {
  it("runs plumbing.medgasPipeSizing read-only and returns exact NFPA 99-2024 results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["plumbing.medgas_pipe_sizing"] },
      parameters: {},
      run(ctx) {
        const o2 = plumbing.medgasPipeSizing(ctx, O2_SPEC);
        const vac = plumbing.medgasPipeSizing(ctx, {
          mark: "VAC-EAST-3F",
          service: "medical_vacuum",
          zones: [{ label: "3F Patient Rooms", space_type: "patient_room", outlet_count: 40, flow_per_outlet_scfm: 1 }],
          actual_length_ft: 250,
        });
        ctx.report("MedGas", {
          o2Status: o2.status,
          o2Rec: o2.detail.recommendedNominalIn,
          o2LossPsi: Math.round(o2.detail.lossPsi * 1000) / 1000,
          vacStatus: vac.status,
          vacRec: vac.detail.recommendedNominalIn,
          vacLossInHg: Math.round(vac.detail.lossInHg * 1000) / 1000,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:medgas-kit-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    expect(out.report?.find((r) => r.label === "MedGas")?.value).toEqual({
      o2Status: "PASS",
      o2Rec: 0.75,
      o2LossPsi: 0.859,
      vacStatus: "PASS",
      vacRec: 1.25,
      vacLossInHg: 1.604,
    });
  });

  it("places live plumbing.medgas_pipe_sizing blocks via the medgas-pipe-sizing example with zero sheet overlaps", async () => {
    const out = await runScript(medgasExample, {
      slice: sliceModel(EMPTY_MODEL, medgasExample.manifest.reads, [], FEATURES),
      values: { sheet: "P-506" },
      scriptHash: "sha256:medgas-example-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);

    let model = EMPTY_MODEL;
    if (out.kind === "edits") {
      withUpgradePolicy(
        () => true,
        () => {
          for (const batch of out.batches) {
            for (const cmd of batch.commands) {
              const res = executeCommand(model, cmd);
              if (!res.ok) throw new Error(res.error.message);
              model = res.model;
            }
          }
        },
      );
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const sheet = ctx.model.ofKind("sheet").find((s) => s.kind === "sheet" && s.number === "P-506");
        if (!sheet) throw new Error("Expected sheet P-506");
        const layout = documents.inspectSheetLayout(ctx, sheet.id);
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(model, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:medgas-layout-check",
    });
    expect(inspectOut.report?.find((r) => r.label === "layout")?.value).toEqual({
      itemCount: 2,
      overlaps: 0,
      outOfBounds: 0,
    });
  });

  it("refuses misspelled top-level and nested zone options upfront before calling ctx.calc", () => {
    const calc = jest.fn();
    const fakeCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() => plumbing.medgasPipeSizing(fakeCtx, { ...O2_SPEC, tubeType: "type_l" } as unknown as MedgasPipeSizingSpec)).toThrow(/tubeType/);
    expect(() =>
      plumbing.medgasPipeSizing(fakeCtx, {
        ...O2_SPEC,
        zones: [{ space_type: "operating_room", outlet_count: 4, outletCount: 4 } as never],
      }),
    ).toThrow(/outletCount/);
    expect(calc).not.toHaveBeenCalled();

    expect(() => plumbing.medgasPipeSizingBlock({ ...O2_SPEC, flowScfm: 10 } as unknown as MedgasPipeSizingSpec)).toThrow(/flowScfm/);
    expect(() =>
      plumbing.medgasPipeSizingBlock({
        ...O2_SPEC,
        zones: [{ space_type: "operating_room", outlet_count: 4, badField: 1 } as never],
      }),
    ).toThrow(/badField/);
  });

  it("discovers plumbing.medgasPipeSizing via NFPA 99 / medical gas queries without displacing gasPressurePair", () => {
    expect(searchReference("NFPA 99 medical gas pipe sizing", 5).map((h) => h.name)).toContain("plumbing.medgasPipeSizing");
    expect(searchReference("medical vacuum ASTM B819", 5).map((h) => h.name)).toContain("plumbing.medgasPipeSizing");
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
  });

  it("places a single block cleanly via plumbing.medgasPipeSizingBlock + documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const block = plumbing.medgasPipeSizingBlock(O2_SPEC);
        const sheet = documents.sheet(ctx, { number: "P-506", name: "MEDGAS" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          title: "O2 MAIN RISER",
          options: block.options,
        });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:medgas-single-block",
    });
    expect(checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false }).ok).toBe(true);
  });
});
