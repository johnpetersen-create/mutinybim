/**
 * @jest-environment node
 *
 * Script-kit contract tests for `electrical.motorStartingVd` and
 * `electrical.motorStartingVdBlock` (IEEE Std 399 / NEC 430.7(B) / NEMA MG 1).
 */
// SPDX-License-Identifier: Apache-2.0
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
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type MotorStartingVdSpec,
  type ScriptContext,
} from "../src";
import motorStartingExample from "../examples/motor-starting-voltage-dip";

installFirstPartyAddOns();

const PASS_INPUT: MotorStartingVdSpec = {
  motor_label: "CHWP-1 75 HP Chiller Pump",
  motor_hp: 75,
  system_voltage_v: 480,
  nema_code_letter: "G",
  starter_type: "dol",
  transformer_kva: 1500,
  transformer_z_pct: 5.75,
  transformer_xr_ratio: 6.0,
  feeder_length_ft: 120,
  feeder_r_ohm_per_kft: 0.1,
  feeder_x_ohm_per_kft: 0.054,
  parallel_sets: 1,
};

const FAIL_DOL_INPUT: MotorStartingVdSpec = {
  motor_label: "CH-1 250 HP Compressor",
  motor_hp: 250,
  system_voltage_v: 480,
  nema_code_letter: "G",
  starter_type: "dol",
  transformer_kva: 1000,
  transformer_z_pct: 5.75,
  transformer_xr_ratio: 6.0,
  utility_fault_mva: 15,
  utility_xr_ratio: 15.0,
  feeder_length_ft: 300,
  feeder_r_ohm_per_kft: 0.054,
  feeder_x_ohm_per_kft: 0.052,
  parallel_sets: 2,
};

function freshModel(id = "motor-starting-vd-kit-test"): ModelState {
  return {
    modelId: id,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function allFeatures(): readonly string[] {
  return [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
}

describe("electrical.motorStartingVd & electrical.motorStartingVdBlock script kit", () => {
  it("runs PASS and FAIL checks, places and renders a live calc sheet block", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const passRes = electrical.motorStartingVd(ctx, PASS_INPUT);
        const failRes = electrical.motorStartingVd(ctx, FAIL_DOL_INPUT);
        const sheet = documents.sheet(ctx, {
          number: "E-709",
          name: "MOTOR STARTING VOLTAGE DIP",
          discipline: "electrical",
        });
        const placed = electrical.motorStartingVdBlock(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "CHWP-1",
          textSize: units.mm(2.2),
          inputs: PASS_INPUT,
        });
        ctx.report("motor_starting_vd", {
          passStatus: passRes.status,
          passBusDipPct: passRes.busVoltageDipPct,
          passTermPct: passRes.terminalVoltagePct,
          passRec: passRes.recommendedStarter,
          failStatus: failRes.status,
          failBusDipPct: failRes.busVoltageDipPct,
          failTermPct: failRes.terminalVoltagePct,
          failRec: failRes.recommendedStarter,
          itemId: placed.itemId,
          template: placed.template,
          blockRunKey: placed.result.runKey,
          calcRunKey: passRes.runKey,
        });
      },
    });

    const base = freshModel();
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], allFeatures()),
      values: {},
      scriptHash: "sha256:motor-starting-vd-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.passStatus).toBe("PASS");
    expect(rep.passBusDipPct).toBeCloseTo(1.72, 1);
    expect(rep.passTermPct).toBeCloseTo(96.33, 1);
    expect(rep.passRec).toBe("dol");
    expect(rep.failStatus).toBe("FAIL");
    expect(rep.failBusDipPct).toBeCloseTo(15.16, 1);
    expect(rep.failTermPct).toBeCloseTo(79.44, 1);
    expect(rep.failRec).toBe("autotransformer_65");
    expect(rep.template).toBe("electrical.motor_starting_vd");
    expect(rep.blockRunKey).toBe(rep.calcRunKey);

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }
    const item = model.elements[rep.itemId as string];
    expect(item?.kind).toBe("drawing_item");
    if (!item || item.kind !== "drawing_item" || !item.block?.calc) {
      throw new Error("Expected placed calc field_block");
    }
    const rendered = renderCalcBlock(model, item.block.calc, item.block.subjectId);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Section: Circuit Impedance Summary");
    expect(rendered.text).toContain("Section: Reduced-Voltage Starter Comparison");
    expect(rendered.text).toContain("Overall Status | PASS");
  });

  it("runs the motor-starting-voltage-dip example with zero sheet overlaps or out-of-bounds on E-709", async () => {
    const base = freshModel("motor-starting-example-test");
    const out = await runScript(motorStartingExample, {
      slice: sliceModel(base, motorStartingExample.manifest.reads, [], allFeatures()),
      values: {},
      scriptHash: "sha256:motor-starting-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item", "viewport", "view"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "E-709");
        ctx.report("layout", {
          items: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          boxes: layout.items.map((i) => ({ label: i.label, box: i.box })),
        });
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(model, inspectScript.manifest.reads, [], allFeatures()),
      values: {},
      scriptHash: "sha256:motor-starting-inspect",
    });
    expect(inspectOut.kind).toBe("edits");
    if (inspectOut.kind !== "edits") throw new Error("expected edits");
    const layout = (inspectOut.report?.[0]?.value ?? {}) as {
      items: number;
      overlaps: number;
      outOfBounds: number;
    };
    expect(layout.items).toBe(2);
    expect(layout.overlaps).toBe(0);
    expect(layout.outOfBounds).toBe(0);
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      electrical.motorStartingVd(fakeCtx, { ...PASS_INPUT, motorHp: 75 } as unknown as MotorStartingVdSpec),
    ).toThrow(/motorHp/);

    expect(() =>
      electrical.motorStartingVdBlock(fakeCtx, {
        sheet: "E-709",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: PASS_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing PDF underlay discovery", () => {
    expect(searchReference("electrical.motorStartingVd", 5).map((h) => h.name)).toContain(
      "electrical.motorStartingVd",
    );
    expect(searchReference("IEEE 399 motor starting voltage dip", 5).map((h) => h.name)).toContain(
      "electrical.motorStartingVd",
    );
    expect(searchReference("motor starting voltage dip sheet block", 5).map((h) => h.name)).toContain(
      "electrical.motorStartingVdBlock",
    );
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain(
      "documents.underlays",
    );
  });
});
