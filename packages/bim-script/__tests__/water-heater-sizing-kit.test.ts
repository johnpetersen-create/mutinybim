/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, BLOCKS_CALC_FEATURE, DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { waterHeaterSizingSheetSpec } from "@permitzip/bim-pack-plumbing";
import example from "../examples/plumbing-water-heater-sizing";
import { defineScript, documents, kitDeclarations, kitExample, plumbing, runScript, searchReference, sliceModel, units } from "../src";
import { typeCheck } from "./support/type-check";

installFirstPartyAddOns();

function freshModel(): ModelState {
  const initial: ModelState = {
    modelId: "wh-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const applied = executeCommand(initial, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!applied.ok) throw new Error(applied.error.message);
  return { ...applied.model, revision: asRevision(1) };
}

const sliceWithCalcBlocks = (model: ModelState, reads: Parameters<typeof sliceModel>[1]) => ({
  ...sliceModel(model, reads),
  features: [BLOCKS_CALC_FEATURE],
});

describe("plumbing.waterHeaterSizing & plumbing.placeWaterHeaterSizing kit helpers", () => {
  it("runs the standalone plumbing-water-heater-sizing example and places live calc blocks", async () => {
    const model = freshModel();
    const res = await runScript(example, {
      slice: sliceWithCalcBlocks(model, example.manifest.reads),
      values: { sheet: "P-501" },
      scriptHash: "sha256:wh-sizing-example",
    });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") return;

    const report = (res.report ?? []).find((r) => r.label === "Commercial DHW water heater sizing");
    expect(report).toBeDefined();
    const val = report?.value as {
      office: { probableMaxGph: number; storageGal: number; inputMbh: number };
      hotel: { hotWaterFraction: number; units: number; warnings: string[] };
      electricCheck: { requiredRecoveryGph: number; electricAmps: number; pass: boolean };
    };
    expect(val.office.probableMaxGph).toBeCloseTo(78, 2);
    expect(val.office.storageGal).toBeCloseTo(156, 2);
    expect(val.office.inputMbh).toBeCloseTo(62.21, 2);
    expect(val.hotel.hotWaterFraction).toBeCloseTo(70 / 110, 4);
    expect(val.hotel.units).toBe(3);
    expect(val.hotel.warnings.length).toBeGreaterThan(0);
    expect(val.electricCheck.requiredRecoveryGph).toBeCloseTo(80, 2);
    expect(val.electricCheck.electricAmps).toBeCloseTo(25.89, 2);
    expect(val.electricCheck.pass).toBe(true);

    // Verify both live calc blocks evaluate cleanly through the exact same sheet solver
    const steps = res.batches.flatMap((b) => b.commands);
    const addBlocks = steps.filter((c) => c.type === "add_field_block") as Array<{
      type: "add_field_block";
      block?: { calc?: { template: string; options?: Record<string, string | number | boolean> } };
    }>;
    expect(addBlocks).toHaveLength(2);
    for (const addBlock of addBlocks) {
      expect(addBlock.block?.calc?.template).toBe("plumbing.water_heater_sizing");
      const spec = waterHeaterSizingSheetSpec({ options: addBlock.block?.calc?.options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.unresolved).toEqual([]);
      expect(rendered.text).toContain("Total required heater input (MBH)");
    }
  });

  it("enforces strict assertKnownOptions on top-level and nested spec/options objects", async () => {
    const model = freshModel();
    const runBad = (fn: (ctx: Parameters<typeof plumbing.waterHeaterSizing>[0]) => void) => {
      const s = defineScript({
        kind: "layout",
        reads: {},
        parameters: {},
        run(ctx) {
          fn(ctx);
        },
      });
      return runScript(s, { slice: sliceWithCalcBlocks(model, {}), values: {}, scriptHash: "sha256:bad-opt" });
    };

    await expect(
      runBad((ctx) => {
        plumbing.waterHeaterSizing(ctx, { peakDemandGph: 100, bogusKey: 1 } as never);
      }),
    ).rejects.toThrow(/bogusKey/);

    await expect(
      runBad((ctx) => {
        plumbing.waterHeaterSizing(ctx, {
          buildingType: "office",
          fixtures: [{ fixtureType: "shower", quantity: 2, gphEch: 30 } as never],
        });
      }),
    ).rejects.toThrow(/gphEch/);

    await expect(
      runBad((ctx) => {
        plumbing.waterHeaterSizing(ctx, {
          peakDemandGph: 100,
          proposed: { storageGal: 100, recovryGph: 50 } as never,
        });
      }),
    ).rejects.toThrow(/recovryGph/);

    await expect(
      runBad((ctx) => {
        const sh = documents.sheet(ctx, { number: "P-502", name: "TEST" });
        plumbing.placeWaterHeaterSizing(ctx, sh, { x: units.mm(20), y: units.mm(20) }, { peakDemandGph: 100 }, { mrk: "WH-1" } as never);
      }),
    ).rejects.toThrow(/mrk/);
  });

  it("discovers water heater sizing helpers via reference search and type-checks the generated example", () => {
    const hits = searchReference("commercial DHW water heater storage tank sizing ASHRAE", 5).map((h) => h.name);
    expect(hits).toContain("plumbing.waterHeaterSizing");
    const placeHits = searchReference("place water heater sizing calc block on sheet", 5).map((h) => h.name);
    expect(placeHits).toContain("plumbing.placeWaterHeaterSizing");

    const source = kitExample("plumbing-water-heater-sizing")?.source;
    expect(source).toBeDefined();
    if (!source) return;
    const findings = typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/wh.ts", source]]), { skipLibCheck: false });
    expect(findings).toEqual([]);
  }, 120_000);
});
