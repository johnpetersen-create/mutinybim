/**
 * @jest-environment node
 *
 * Script-kit contract tests for `plumbing.oilInterceptor`,
 * `plumbing.oilInterceptorBlock`, and `examples/oil-interceptor-sizing.ts`.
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
  type OilInterceptorSpec,
  type ScriptContext,
} from "../src";
import oilInterceptorSizingExample from "../examples/oil-interceptor-sizing";

installFirstPartyAddOns();

const SAMPLE_INPUT: OilInterceptorSpec = {
  service_mode: "repair_garage",
  drained_area_sqft: 2500,
  design_flow_gpm: 25,
  oil_sg: 0.85,
  water_temp_f: 60,
  droplet_diameter_microns: 150,
  provided_volume_gal: 500,
  liquid_depth_in: 36,
  water_seal_in: 18,
  vent_diameter_in: 2,
};

function freshModel(): ModelState {
  return {
    modelId: "oil-interceptor-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function allFeatures(): readonly string[] {
  return [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
}

describe("plumbing.oilInterceptor & plumbing.oilInterceptorBlock script kit", () => {
  it("runs oil-interceptor-sizing example, renders both side-by-side blocks cleanly, and passes sheet layout inspection", async () => {
    const base = freshModel();
    const features = allFeatures();
    const out = await runScript(oilInterceptorSizingExample, {
      slice: sliceModel(base, oilInterceptorSizingExample.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:oil-interceptor-example-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.sheet).toBe("P-515");
    expect(rep.reference_cases).toBe(4);
    const oi1 = rep.oi1_repair_garage as Record<string, unknown>;
    const oi2 = rep.oi2_car_wash_bay as Record<string, unknown>;
    const elev = rep.elevator_pit as Record<string, unknown>;
    const edge = rep.shallow_bay_edge as Record<string, unknown>;
    expect(oi1.status).toBe("PASS");
    expect(oi1.recommendedStandardSizeGal).toBe(500);
    expect(oi2.status).toBe("FAIL");
    expect(oi2.recommendedStandardSizeGal).toBe(3000);
    expect(elev.status).toBe("PASS");
    expect(edge.status).toBe("FAIL");
    expect(edge.depthOk).toBe(false);
    expect(edge.ventOk).toBe(false);

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    // Verify both placed calc blocks render with zero unresolved tokens
    for (const id of [oi1.itemId as string, oi2.itemId as string]) {
      const item = model.elements[id];
      expect(item?.kind).toBe("drawing_item");
      if (!item || item.kind !== "drawing_item" || !item.block?.calc) {
        throw new Error(`Expected calc block for ${id}`);
      }
      const rendered = renderCalcBlock(model, item.block.calc, item.block.subjectId);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("IPC 1003.4 / API 421 Compliance Checks");
    }

    // Inspect sheet layout on the applied model to confirm zero overlaps and zero out-of-bounds
    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "P-515");
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          itemIds: layout.items.map((i) => i.id),
        });
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(model, inspectScript.manifest.reads, [], features),
      values: {},
      scriptHash: "sha256:oil-interceptor-layout-check",
    });
    expect(inspectOut.kind).toBe("edits");
    if (inspectOut.kind !== "edits") throw new Error("expected edits");
    const layoutRep = (inspectOut.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(layoutRep.itemCount).toBe(2);
    expect(layoutRep.overlaps).toBe(0);
    expect(layoutRep.outOfBounds).toBe(0);
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      plumbing.oilInterceptor(fakeCtx, { ...SAMPLE_INPUT, serviceMode: "repair_garage" } as unknown as OilInterceptorSpec),
    ).toThrow(/serviceMode/);

    expect(() =>
      plumbing.oilInterceptorBlock(fakeCtx, {
        sheet: "P-515",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: SAMPLE_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(() =>
      plumbing.oilInterceptorBlock(fakeCtx, {
        sheet: "P-515",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: { ...SAMPLE_INPUT, badKey: 1 } as unknown as OilInterceptorSpec,
      }),
    ).toThrow(/badKey/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing PDF underlay or gas pressure drop discovery", () => {
    expect(searchReference("plumbing.oilInterceptor", 5).map((h) => h.name)).toContain("plumbing.oilInterceptor");
    expect(searchReference("IPC 1003.4 sand oil interceptor", 5).map((h) => h.name)).toContain("plumbing.oilInterceptor");
    expect(searchReference("oil interceptor calc sheet block", 5).map((h) => h.name)).toContain("plumbing.oilInterceptorBlock");

    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");

    const gasHits = searchReference("pressure drop", 3).map((h) => h.name);
    expect(gasHits).toContain("plumbing.gasPressurePair");
  });
});
