/**
 * @jest-environment node
 *
 * Script-kit contract tests for `plumbing.acidNeutralization` and
 * `plumbing.acidNeutralizationBlock` (IPC §803.2 / ASPE Vol. 2 laboratory acid
 * waste neutralization basin sizing).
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
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type AcidNeutralizationSpec,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const TEACHING_LAB_INPUT: AcidNeutralizationSpec = {
  system_mode: "central_basin",
  lab_sink_count: 16,
  fume_hood_sink_count: 4,
  diversity_factor: 0.35,
  influent_ph: 2.5,
  target_min_effluent_ph: 5.5,
  limestone_purity_pct: 95,
  chip_size_in: 2.0,
  provided_tank_gal: 500,
  vent_diameter_in: 2.0,
};

const RESEARCH_LAB_FAIL_INPUT: AcidNeutralizationSpec = {
  system_mode: "central_basin",
  design_flow_gpm: 15,
  influent_ph: 1.5,
  target_min_effluent_ph: 5.5,
  limestone_purity_pct: 92,
  provided_tank_gal: 250,
  vent_diameter_in: 2.0,
};

function freshModel(): ModelState {
  return {
    modelId: "acid-neutralization-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.acidNeutralization & plumbing.acidNeutralizationBlock script kit", () => {
  it("runs plumbing.acidNeutralization and places + renders PASS and FAIL live blocks on an empty model", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.acid_neutralization"] },
      parameters: {},
      run(ctx) {
        const res = plumbing.acidNeutralization(ctx, TEACHING_LAB_INPUT);
        const sheet = documents.sheet(ctx, { number: "P-512", name: "LAB ACID WASTE NEUTRALIZATION CALCS" });
        const placedPass = plumbing.acidNeutralizationBlock(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "ANT-1 Teaching Chem Lab",
          inputs: TEACHING_LAB_INPUT,
        });
        const placedFail = plumbing.acidNeutralizationBlock(ctx, {
          sheet,
          at: { x: units.mm(440), y: units.mm(25) },
          mark: "ANT-2 High-Strength Research Lab",
          inputs: RESEARCH_LAB_FAIL_INPUT,
        });
        ctx.report("acid_neutralization", {
          status: res.status,
          designFlowGpm: res.designFlowGpm,
          requiredGrossTankGal: res.requiredGrossTankGal,
          actualContactTimeMin: res.actualContactTimeMin,
          estimatedEffluentPh: res.estimatedEffluentPh,
          passItemId: placedPass.itemId,
          failItemId: placedFail.itemId,
          failStatus: placedFail.result.status,
          failRecommendedGal: placedFail.result.recommendedTankGal,
          template: placedPass.template,
          blockRunKey: placedPass.result.runKey,
          calcRunKey: res.runKey,
        });
      },
    });

    const base = freshModel();
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:acid-neutralization-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.status).toBe("PASS");
    expect(rep.designFlowGpm).toBeCloseTo(10.5, 2);
    expect(rep.requiredGrossTankGal).toBeCloseTo(490.272, 1);
    expect(rep.actualContactTimeMin).toBeCloseTo(30.595, 2);
    expect(rep.estimatedEffluentPh).toBeCloseTo(6.41, 2);
    expect(rep.failStatus).toBe("FAIL");
    expect(rep.failRecommendedGal).toBe(1500);
    expect(rep.template).toBe("plumbing.acid_neutralization");
    expect(rep.blockRunKey).toBe(rep.calcRunKey);

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    for (const id of [rep.passItemId as string, rep.failItemId as string]) {
      const item = model.elements[id];
      expect(item?.kind).toBe("drawing_item");
      if (!item || item.kind !== "drawing_item" || !item.block?.calc) {
        throw new Error(`Expected placed calc field_block for ${id}`);
      }
      const rendered = renderCalcBlock(model, item.block.calc, item.block.subjectId);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("Section: Hydraulic Retention & Basin Sizing");
      expect(rendered.text).toContain("Section: Limestone Bed Stoichiometry & Recharge");
      expect(rendered.text).toContain("Section: Code & Discharge Compliance Summary");
    }
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      plumbing.acidNeutralization(fakeCtx, {
        ...TEACHING_LAB_INPUT,
        influentPh: 2.5,
      } as unknown as AcidNeutralizationSpec),
    ).toThrow(/influentPh/);

    expect(() =>
      plumbing.acidNeutralizationBlock(fakeCtx, {
        sheet: "P-512",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: TEACHING_LAB_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(() =>
      plumbing.acidNeutralizationBlock(fakeCtx, {
        sheet: "P-512",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: { ...TEACHING_LAB_INPUT, tankSizeGal: 500 } as unknown as AcidNeutralizationSpec,
      }),
    ).toThrow(/tankSizeGal/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing PDF underlay or gas pressure pair discovery", () => {
    expect(searchReference("plumbing.acidNeutralization", 5).map((h) => h.name)).toContain(
      "plumbing.acidNeutralization",
    );
    expect(searchReference("acid waste neutralization basin sizing", 5).map((h) => h.name)).toContain(
      "plumbing.acidNeutralization",
    );
    expect(searchReference("acid neutralization calc block", 5).map((h) => h.name)).toContain(
      "plumbing.acidNeutralizationBlock",
    );

    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");
    const gasHits = searchReference("pressure drop", 3).map((h) => h.name);
    expect(gasHits).toContain("plumbing.gasPressurePair");
  });
});
