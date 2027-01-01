/**
 * @jest-environment node
 *
 * Script-kit contract tests for `plumbing.sumpEjectorPump` and
 * `plumbing.sumpEjectorPumpBlock` (IPC 2021 §712 & ASPE Vol. 2).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, renderCalcBlock, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
  type SumpEjectorPumpSpec,
} from "../src";

installFirstPartyAddOns();

const SAMPLE_SEWAGE_INPUT: SumpEjectorPumpSpec = {
  service_type: "sewage_ejector",
  drainage_fixture_units_dfu: 60,
  pump_arrangement: "duplex",
  discharge_pipe_in: 3,
  discharge_material: "sch40_pvc",
  static_lift_ft: 18,
  discharge_length_ft: 65,
  minor_loss_k_total: 5.0,
  pit_diameter_in: 48,
  inlet_invert_below_rim_ft: 3.0,
  drawdown_depth_ft: 1.5,
  bottom_dead_depth_ft: 1.0,
};

function freshModel(): ModelState {
  return {
    modelId: "sump-ejector-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.sumpEjectorPump & plumbing.sumpEjectorPumpBlock script kit", () => {
  it("runs plumbing.sumpEjectorPump, places live block, renders cleanly, and passes sheet layout inspection", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet", "drawing_item", "viewport"], calc: ["plumbing.sump_ejector_pump"] },
      parameters: {},
      run(ctx) {
        ctx.note({ publicNote: "Place IPC §712 sump and sewage ejector calc sheet block on P-510." });
        const res = plumbing.sumpEjectorPump(ctx, SAMPLE_SEWAGE_INPUT);
        const sheet = documents.sheet(ctx, { number: "P-510", name: "SUMP & SEWAGE EJECTOR CALCULATIONS", discipline: "plumbing" });
        const placed = plumbing.sumpEjectorPumpBlock(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "SE-1",
          inputs: SAMPLE_SEWAGE_INPUT,
          textSize: units.mm(2.2),
        });
        const layout = documents.inspectSheetLayout(ctx, sheet);
        ctx.report("sump_ejector", {
          status: res.status,
          peakInflowGpm: res.peakInflowGpm,
          pumpDesignGpm: res.pumpDesignGpm,
          velocityFps: res.dischargeVelocityFps,
          tdhFt: res.tdhFt,
          motorHp: res.motorHp,
          startsPerHr: res.worstCaseStartsPerHr,
          itemId: placed.itemId,
          template: placed.template,
          blockRunKey: placed.result.runKey,
          calcRunKey: res.runKey,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
        });
      },
    });

    const base = freshModel();
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:sump-ejector-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.status).toBe("PASS");
    expect(rep.peakInflowGpm).toBeCloseTo(54, 2);
    expect(rep.pumpDesignGpm).toBeCloseTo(67.5, 2);
    expect(rep.velocityFps).toBeCloseTo(2.929, 2);
    expect(rep.tdhFt).toBeCloseTo(19.325, 2);
    expect(rep.motorHp).toBe(0.75);
    expect(rep.startsPerHr).toBeCloseTo(3.59, 2);
    expect(rep.template).toBe("plumbing.sump_ejector_pump");
    expect(rep.blockRunKey).toBe(rep.calcRunKey);
    expect(rep.overlaps).toBe(0);
    expect(rep.outOfBounds).toBe(0);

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
    expect(rendered.text).toContain("Section: Pump Hydraulics & Motor Selection");
    expect(rendered.text).toContain("Section: Basin Geometry, Detention & Cycle-Time Analysis");
    expect(rendered.text).toContain("Section: IPC 2021 §712 & ASPE Vol. 2 Compliance Checks");
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      plumbing.sumpEjectorPump(fakeCtx, { ...SAMPLE_SEWAGE_INPUT, serviceType: "sewage_ejector" } as unknown as SumpEjectorPumpSpec),
    ).toThrow(/serviceType/);

    expect(() =>
      plumbing.sumpEjectorPumpBlock(fakeCtx, {
        sheet: "P-510",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: SAMPLE_SEWAGE_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(() =>
      plumbing.sumpEjectorPumpBlock(fakeCtx, {
        sheet: "P-510",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: { ...SAMPLE_SEWAGE_INPUT, pitDiameterIn: 48 } as unknown as SumpEjectorPumpSpec,
      }),
    ).toThrow(/pitDiameterIn/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing existing high-value discovery queries", () => {
    expect(searchReference("plumbing.sumpEjectorPump", 5).map((h) => h.name)).toContain("plumbing.sumpEjectorPump");
    expect(searchReference("sewage ejector pit sizing duplex pump cycle time", 5).map((h) => h.name)).toContain("plumbing.sumpEjectorPump");
    expect(searchReference("sump ejector calc block", 5).map((h) => h.name)).toContain("plumbing.sumpEjectorPumpBlock");
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
    expect(searchReference("pressure drop", 3).map((h) => h.name)).toContain("plumbing.gasPressurePair");
  });
});
