/**
 * @jest-environment node
 *
 * Script-kit contract, sheet placement, layout, refusal, and discovery tests
 * for `plumbing.compressedAirReceiver` and `plumbing.compressedAirReceiverBlock`
 * (`plumbing.compressed_air_receiver`, v1.0.0).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  renderCalcBlock,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  kitExample,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type CompressedAirReceiverSpec,
  type ScriptContext,
} from "../src";
import exampleScript from "../examples/compressed-air-receiver-sizing";

installFirstPartyAddOns();

const CA1_INPUT: CompressedAirReceiverSpec = {
  mark: "CA-1",
  average_demand_scfm: 80,
  peak_demand_scfm: 140,
  leakage_allowance_fraction: 0.1,
  future_growth_factor: 1.15,
  duty_cycle_fraction: 0.7,
  max_duty_cycle_fraction: 0.8,
  dryer_type: "desiccant_heatless",
  control_mode: "load_unload",
  receiver_pressure_psig: 120,
  min_system_pressure_psig: 95,
  atmospheric_pressure_psia: 14.7,
  storage_time_min: 2.0,
  provided_receiver_gal: 660,
  distribution_pipe_id_in: 2.067,
  equivalent_length_ft: 250,
  air_temperature_f: 68,
};

function freshModel(): ModelState {
  return {
    modelId: "compressed-air-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.compressedAirReceiver & plumbing.compressedAirReceiverBlock script kit", () => {
  it("runs plumbing.compressedAirReceiver and places + renders live PASS/FAIL blocks via the example script", async () => {
    const base = freshModel();
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const out = await runScript(exampleScript, {
      slice: sliceModel(base, exampleScript.manifest.reads, [], features),
      values: { sheet: "P-513" },
      scriptHash: "sha256:compressed-air-example-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, Record<string, unknown>>;
    expect(rep.ca1_lab_instrument_air?.status).toBe("PASS");
    expect(rep.ca1_lab_instrument_air?.recommended_receiver_gal).toBe(660);
    expect(rep.ca2_undersized_shop_air?.status).toBe("FAIL");
    expect(rep.ca2_undersized_shop_air?.failed_checks).toEqual([
      "compressor_duty_cycle",
      "receiver_volume",
      "header_velocity",
      "header_friction",
    ]);

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    for (const itemId of [rep.ca1_lab_instrument_air?.itemId, rep.ca2_undersized_shop_air?.itemId]) {
      const item = model.elements[String(itemId)];
      expect(item?.kind).toBe("drawing_item");
      if (!item || item.kind !== "drawing_item" || !item.block?.calc) {
        throw new Error("Expected placed calc field_block");
      }
      const rendered = renderCalcBlock(model, item.block.calc, item.block.subjectId);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).not.toMatch(/\{[a-z0-9_]+\}/i);
    }

    // Verify zero overlaps and zero out-of-bounds on ARCH D sheet P-513
    const layoutScript = defineScript({
      kind: "report",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("layout", documents.inspectSheetLayout(ctx, "P-513"));
      },
    });
    const layoutOut = await runScript(layoutScript, {
      slice: sliceModel(model, layoutScript.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:compressed-air-layout-check",
    });
    expect(layoutOut.kind).toBe("edits");
    if (layoutOut.kind !== "edits") throw new Error("expected edits");
    const layout = layoutOut.report?.[0]?.value as { overlaps: unknown[]; outOfBounds: unknown[] };
    expect(layout.overlaps).toEqual([]);
    expect(layout.outOfBounds).toEqual([]);
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      plumbing.compressedAirReceiver(fakeCtx, {
        ...CA1_INPUT,
        dryerType: "refrigerated",
      } as unknown as CompressedAirReceiverSpec),
    ).toThrow(/dryerType/);

    expect(() =>
      plumbing.compressedAirReceiverBlock(fakeCtx, {
        sheet: "P-513",
        at: { x: units.mm(22), y: units.mm(22) },
        inputs: CA1_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(() =>
      plumbing.compressedAirReceiverBlock(fakeCtx, {
        sheet: "P-513",
        at: { x: units.mm(22), y: units.mm(22) },
        inputs: { ...CA1_INPUT, peakDemandScfm: 140 } as unknown as CompressedAirReceiverSpec,
      }),
    ).toThrow(/peakDemandScfm/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without regressing protected discovery queries", () => {
    expect(kitExample("compressed-air-receiver-sizing")?.name).toBe("compressed-air-receiver-sizing");
    expect(searchReference("compressed air receiver sizing", 5).map((h) => h.name)).toContain(
      "plumbing.compressedAirReceiver",
    );
    expect(searchReference("cagi air receiver tank volume", 5).map((h) => h.name)).toContain(
      "plumbing.compressedAirReceiver",
    );
    expect(searchReference("desiccant dryer purge air compressed air", 5).map((h) => h.name)).toContain(
      "plumbing.compressedAirReceiver",
    );
    expect(searchReference("compressed air receiver calc block", 5).map((h) => h.name)).toContain(
      "plumbing.compressedAirReceiverBlock",
    );

    // Protected regression queries
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
  });
});
