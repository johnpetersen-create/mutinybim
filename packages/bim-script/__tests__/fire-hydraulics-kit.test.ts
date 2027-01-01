/**
 * @jest-environment node
 *
 * Script-kit contract tests for `plumbing.fireHydraulics` and
 * `plumbing.fireHydraulicsBlock` (NFPA 13 2022 Hazen-Williams hydraulics).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, renderCalcBlock, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { defineScript, documents, plumbing, runScript, searchReference, sliceModel, units, type FireHydraulicsSpec, type ScriptContext } from "../src";

installFirstPartyAddOns();

const SAMPLE_INPUT: FireHydraulicsSpec = {
  hazard_class: "light",
  design_density_gpm_sqft: 0.1,
  min_operating_psi: 7,
  system_type: "wet",
  pipe_schedule: "sch40_steel",
  active_branch_lines: 2,
  branch_heads: [
    { id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 12, nominal_size_in: 1 },
    { id: "H2", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 12, nominal_size_in: 1.25 },
    { id: "H3", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1.5, fittings: [{ kind: "tee_90", count: 1 }] },
  ],
  main_segments: [
    { name: "Feed Main FM-1", nominal_size_in: 3, length_ft: 80, fittings: [{ kind: "elbow_90", count: 2 }] },
    { name: "Riser R-1", nominal_size_in: 4, length_ft: 20, elevation_rise_ft: 15, fittings: [{ kind: "swing_check", count: 1 }, { kind: "gate_valve", count: 1 }] },
  ],
  outside_hose_gpm: 100,
  water_supply: { static_psi: 65, residual_psi: 50, test_flow_gpm: 500, safety_margin_psi: 5, source: "Hydrant #12" },
};

function freshModel(): ModelState {
  return {
    modelId: "fire-hydraulics-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.fireHydraulics & plumbing.fireHydraulicsBlock script kit", () => {
  it("runs plumbing.fireHydraulics and places + renders a live calc sheet block on an empty model", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.fire_hydraulics"] },
      parameters: {},
      run(ctx) {
        const res = plumbing.fireHydraulics(ctx, SAMPLE_INPUT);
        const sheet = documents.sheet(ctx, { number: "FP-101", name: "FIRE SPRINKLER HYDRAULICS" });
        const placed = plumbing.fireHydraulicsBlock(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "Riser R-1",
          inputs: SAMPLE_INPUT,
        });
        ctx.report("fire_hydraulics", {
          status: res.status,
          demandPsi: res.demandPressurePsi,
          availablePsi: res.availableSupplyPsi,
          marginPsi: res.pressureMarginPsi,
          itemId: placed.itemId,
          template: placed.template,
          blockRunKey: placed.result.runKey,
          calcRunKey: res.runKey,
        });
      },
    });

    const base = freshModel();
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:fire-hydraulics-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.status).toBe("PASS");
    expect(rep.demandPsi).toBeCloseTo(18.015, 2);
    expect(rep.availablePsi).toBeCloseTo(62.389, 2);
    expect(rep.marginPsi).toBeCloseTo(44.374, 2);
    expect(rep.template).toBe("plumbing.fire_hydraulics");
    expect(rep.blockRunKey).toBe(rep.calcRunKey);

    // Apply all script edits and render the placed live calc block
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
    expect(rendered.text).toContain("Section: Branch & Main Segment Schedule");
    expect(rendered.text).toContain("Section: Water Supply Margin Summary");
    expect(rendered.text).toContain("Hydraulic Status | PASS");
  });

  it("answers FAIL, in the result and the placed title, when a head gets less than its design density", async () => {
    const heads = SAMPLE_INPUT.branch_heads.map((h) => (h.id === "H3" ? { ...h, coverage_area_sqft: 180 } : h));
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.fire_hydraulics"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "FP-101", name: "FIRE SPRINKLER HYDRAULICS" });
        const { result } = plumbing.fireHydraulicsBlock(ctx, { sheet, at: { x: units.mm(25), y: units.mm(25) }, inputs: { ...SAMPLE_INPUT, branch_heads: heads } });
        ctx.report("short", { status: result.status, supply: result.supply.status, marginPsi: result.pressureMarginPsi });
      },
    });
    const base = freshModel();
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])]),
      values: {},
      scriptHash: "sha256:fire-hydraulics-short-head",
    });
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.report?.[0]?.value).toEqual({ status: "FAIL", supply: "PASS", marginPsi: 44.374 });
    const edits = JSON.stringify(out.batches);
    expect(edits).toContain("NFPA 13 FIRE SPRINKLER HYDRAULICS (FAIL)");
    expect(edits).not.toContain("(PASS)");
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      plumbing.fireHydraulics(fakeCtx, { ...SAMPLE_INPUT, hazardClass: "light" } as unknown as FireHydraulicsSpec),
    ).toThrow(/hazardClass/);

    expect(() =>
      plumbing.fireHydraulics(fakeCtx, {
        ...SAMPLE_INPUT,
        water_supply: { ...SAMPLE_INPUT.water_supply, staticPsi: 65 } as unknown as FireHydraulicsSpec["water_supply"],
      }),
    ).toThrow(/staticPsi/);

    expect(() =>
      plumbing.fireHydraulics(fakeCtx, {
        ...SAMPLE_INPUT,
        branch_heads: [{ ...SAMPLE_INPUT.branch_heads[0]!, kFactor: 5.6 } as unknown as FireHydraulicsSpec["branch_heads"][number]],
      }),
    ).toThrow(/kFactor/);

    expect(() =>
      plumbing.fireHydraulics(fakeCtx, {
        ...SAMPLE_INPUT,
        main_segments: [{ name: "M1", nominal_size_in: 3, length_ft: 20, lengthFt: 20 } as unknown as NonNullable<FireHydraulicsSpec["main_segments"]>[number]],
      }),
    ).toThrow(/lengthFt/);

    expect(() =>
      plumbing.fireHydraulicsBlock(fakeCtx, {
        sheet: "FP-101",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: SAMPLE_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing PDF underlay discovery", () => {
    const fpHits = searchReference("plumbing.fireHydraulics", 5).map((h) => h.name);
    expect(fpHits).toContain("plumbing.fireHydraulics");
    expect(searchReference("NFPA 13 fire sprinkler hydraulic demand", 5).map((h) => h.name)).toContain("plumbing.fireHydraulics");
    expect(searchReference("fire sprinkler calc block", 5).map((h) => h.name)).toContain("plumbing.fireHydraulicsBlock");

    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");
  });
});
