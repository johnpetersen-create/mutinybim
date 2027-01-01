/**
 * @jest-environment node
 *
 * End-to-end script-kit tests for `mechanical.labFumeHoodExhaust` and
 * `mechanical.labFumeHoodExhaustBlock`, including live calculation sheet block
 * placement (`documents.placeCalcBlock`), side-by-side layout inspection,
 * example execution, and strict option rejection (`assertKnownOptions`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, sliceModel, units } from "../src";
import labFumeHoodExhaustExample from "../examples/lab-fume-hood-exhaust";

installFirstPartyAddOns();

const FEATURES = Object.values(PROTOCOL_FEATURES);

const EMPTY_MODEL: ModelState = {
  modelId: "test-lab-fume-hood-kit",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function applyOutput(base: ModelState, output: Awaited<ReturnType<typeof runScript>>): ModelState {
  if (output.kind !== "edits") throw new Error(`Expected edits output, got ${output.kind}`);
  const featureSet = new Set<string>(FEATURES);
  let cur = base;
  for (const batch of output.batches) {
    const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(cur, batch as Command));
    if (!res.ok) throw new Error(`Batch command failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

describe("mechanical.labFumeHoodExhaust and mechanical.labFumeHoodExhaustBlock", () => {
  it("runs end-to-end via defineScript with hoodGroups and single-group shorthand", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.lab_fume_hood_exhaust"] },
      parameters: {},
      run(ctx) {
        const resVav = mechanical.labFumeHoodExhaust(ctx, {
          mark: "LAB-1",
          labName: "Research Chemistry VAV Lab",
          hoodGroups: [
            {
              label: "6 ft High-Performance VAV Hoods",
              hoodType: "high_performance_low_flow",
              hoodCount: 6,
              nominalWidthFt: 6,
              designSashHeightIn: 18,
              minSashHeightIn: 2,
              faceVelocityFpm: 80,
            },
          ],
          diversityFactor: 0.75,
          labAreaSf: 2400,
          ceilingHeightFt: 10,
          minOccupiedAch: 6,
          roomPressureMode: "negative_standard",
          headerDuctDiameterIn: 18,
          stackHeightAboveRoofFt: 12,
          stackDiameterIn: 12.5,
          heatingDeltaTF: 55,
          coolingDeltaTF: 20,
        });
        const resQc = mechanical.labFumeHoodExhaust(ctx, {
          mark: "QC-1",
          hoodType: "high_performance_low_flow",
          hoodCount: 1,
          nominalWidthFt: 4,
          faceVelocityFpm: 80,
          labAreaSf: 1500,
          ceilingHeightFt: 10,
          minOccupiedAch: 8,
          stackHeightAboveRoofFt: 10,
        });
        if (!resVav.ok || !resQc.ok) throw new Error("Expected calc runs to succeed");
        ctx.report("VAV", Object.fromEntries(resVav.run.values.map((v) => [v.key, v.value])));
        ctx.report("QC", Object.fromEntries(resQc.run.values.map((v) => [v.key, v.value])));
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "lab-fume-kit-test-1",
    });

    const vav = out.report?.find((r) => r.label === "VAV")?.value as Record<string, unknown>;
    expect(vav.status).toBe("pass");
    expect(vav.overall_pass).toBe(true);
    expect(vav.occupied_exhaust_cfm as number).toBeCloseTo(2790.18, 1);
    expect(vav.supply_makeup_cfm as number).toBeCloseTo(2511.16, 1);
    expect(vav.stack_exit_velocity_fpm as number).toBeCloseTo(3274.05, 1);

    const qc = out.report?.find((r) => r.label === "QC")?.value as Record<string, unknown>;
    expect(qc.status).toBe("pass");
    expect(qc.governing_exhaust_driver).toBe("room_ach");
    expect(qc.occupied_exhaust_cfm).toBe(2000);
    expect(qc.header_duct_diameter_in).toBe(14);
    expect(qc.stack_diameter_in).toBe(11);
  });

  it("runs the lab-fume-hood-exhaust example and evaluates both live blocks cleanly with zero unresolved tokens", async () => {
    const out = await runScript(labFumeHoodExhaustExample, {
      slice: sliceModel(EMPTY_MODEL, labFumeHoodExhaustExample.manifest.reads, [], FEATURES),
      values: { sheet: "M-505" },
      scriptHash: "lab-fume-kit-example-1",
    });

    const updated = applyOutput(EMPTY_MODEL, out);
    const calcBlocks = Object.values(updated.elements).filter(
      (el) => el.kind === "drawing_item" && el.shape === "field_block" && el.block?.calc?.template === "mech.lab_fume_hood_exhaust",
    );
    expect(calcBlocks).toHaveLength(2);

    for (const blockEl of calcBlocks) {
      if (blockEl.kind !== "drawing_item" || blockEl.shape !== "field_block" || !blockEl.block?.calc) continue;
      const template = calcSheetTemplate(blockEl.block.calc.template);
      expect(template).not.toBeNull();
      const spec = template!.build(updated, { options: blockEl.block.calc.options });
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) continue;
      const ev = evaluateCalcSheet({ elements: updated.elements }, spec, {
        tables: { table: () => null },
        limits: {},
      });
      expect("refused" in ev).toBe(false);
      if ("refused" in ev) continue;
      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("PASS");
    }

    // Verify sheet layout has zero overlaps and zero out-of-bounds
    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.report("layout", documents.inspectSheetLayout(ctx, "M-505"));
      },
    });
    const inspectOut = await runScript(inspectScript, {
      slice: sliceModel(updated, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "lab-fume-kit-inspect-1",
    });
    const layout = inspectOut.report?.find((r) => r.label === "layout")?.value as {
      overlaps: readonly unknown[];
      outOfBounds: readonly unknown[];
      items: readonly unknown[];
    };
    expect(layout.items).toHaveLength(2);
    expect(layout.overlaps).toEqual([]);
    expect(layout.outOfBounds).toEqual([]);
  });

  it("places a single live block via documents.placeCalcBlock with custom title", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"], calc: ["mech.lab_fume_hood_exhaust"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "M-506", name: "Lab Exhaust Single", discipline: "mechanical" });
        const block = mechanical.labFumeHoodExhaustBlock({
          title: "CUSTOM LAB EXHAUST BLOCK",
          mark: "LAB-X",
          hoodType: "standard_vav",
          hoodCount: 4,
          nominalWidthFt: 6,
          labAreaSf: 1800,
          ceilingHeightFt: 10,
        });
        const blockId = documents.placeCalcBlock(
          ctx,
          sheet,
          block.template,
          { x: units.mm(25), y: units.mm(25) },
          { title: block.title, options: block.options },
        );
        ctx.report("Placed", { blockId, title: block.title, template: block.template });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "lab-fume-kit-test-single",
    });
    const placed = out.report?.find((r) => r.label === "Placed")?.value as { title: string; template: string };
    expect(placed.template).toBe("mech.lab_fume_hood_exhaust");
    expect(placed.title).toBe("CUSTOM LAB EXHAUST BLOCK");
  });

  it("rejects unknown options and invalid inputs upfront", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: jest.fn(),
    } as unknown as Parameters<typeof mechanical.labFumeHoodExhaust>[0];

    expect(() =>
      mechanical.labFumeHoodExhaust(fakeCtx, {
        hoodType: "standard_vav",
        hoodCount: 4,
        nominalWidthFt: 6,
        labAreaSf: 2000,
        badOption: true,
      } as never),
    ).toThrow(/badOption/);
    expect(fakeCtx.calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.labFumeHoodExhaust(fakeCtx, {
        hoodGroups: [{ hoodType: "standard_vav", hoodCount: 4, nominalWidthFt: 6, typoKey: 1 } as never],
        labAreaSf: 2000,
      }),
    ).toThrow(/typoKey/);

    expect(() =>
      mechanical.labFumeHoodExhaustBlock({
        hoodType: "standard_vav",
        hoodCount: 4,
        nominalWidthFt: 6,
        labAreaSf: 2000,
        unknownBlockKey: 42,
      } as never),
    ).toThrow(/unknownBlockKey/);

    expect(() =>
      mechanical.labFumeHoodExhaustBlock({
        hoodGroups: [{ hoodType: "standard_vav", hoodCount: 4, nominalWidthFt: 6 }],
        hoodType: "standard_vav",
        labAreaSf: 2000,
      }),
    ).toThrow(/not both/);

    expect(() =>
      mechanical.labFumeHoodExhaustBlock({
        hoodType: "standard_vav",
        hoodCount: 4,
        nominalWidthFt: 6,
        labAreaSf: -50,
      }),
    ).toThrow(/labAreaSf/);
  });
});
