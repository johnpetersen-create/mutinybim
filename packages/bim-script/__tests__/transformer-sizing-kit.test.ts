// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  defineScript,
  documents,
  electrical,
  runScript,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
  type TransformerSizingSpec,
} from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "xfmr-kit-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = async (script: ScriptDefinition): Promise<ScriptOutput> =>
  runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:xfmr-kit" });

describe("electrical.transformerSizing & electrical.transformerSizingBlock", () => {
  it("runs electrical.transformerSizing end-to-end and edits nothing", async () => {
    const out = await run(
      defineScript({
        kind: "layout",
        reads: {},
        parameters: {},
        run(ctx) {
          const r = electrical.transformerSizing(ctx, {
            kva: 75,
            phases: 3,
            primaryVoltageV: 480,
            secondaryVoltageV: 208,
            protectionMethod: "primary_and_secondary",
            conductorMaterial: "copper",
            insulationTempC: 75,
            necEdition: "2023",
          });
          ctx.report("xfmr", r);
        },
      }),
    );
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
    const res = out.report?.[0]?.value as { ok: boolean; run?: { values: { key: string; value: unknown }[] } };
    expect(res.ok).toBe(true);
    const map = Object.fromEntries((res.run?.values ?? []).map((v) => [v.key, v.value]));
    expect(map.max_primary_ocpd_a).toBe(225);
    expect(map.recommended_min_primary_ocpd_a).toBe(125);
    expect(map.max_secondary_ocpd_a).toBe(300);
    expect(map.primary_conductor).toBe("#2");
    expect(map.secondary_conductor).toBe("350 kcmil");
    expect(map.gec_size).toBe("#2");
    expect(map.sbj_size).toBe("#2");
    expect(map.secondary_fault_current_a).toBeNull();
  });

  it("places a live electrical.transformer_sizing block via electrical.transformerSizingBlock + documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { ids: [] },
      parameters: {},
      run(ctx) {
        const sh = documents.sheet(ctx, { number: "E-602", name: "Transformer Sizing" });
        const block = electrical.transformerSizingBlock({
          mark: "T-1",
          kva: 300,
          phases: 3,
          primaryVoltageV: 480,
          secondaryVoltageV: 208,
          secondaryConductorSets: 3,
          impedancePct: 4.5,
          necEdition: "2023",
        });
        const id = documents.placeCalcBlock(ctx, sh, block.template, { x: units.mm(45), y: units.mm(45) }, { options: block.options });
        ctx.report("block", { id, template: block.template, options: block.options });
      },
    });
    const out = await run(script);
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    const commands = out.batches.flatMap((b) => b.commands);
    let model = empty;
    for (const cmd of commands) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
      if (!applied.ok) throw new Error(applied.error.message);
      model = applied.model;
    }
    const report = out.report?.[0]?.value as { id: string; template: string; options: Record<string, string | number | boolean> };
    expect(report.template).toBe("electrical.transformer_sizing");
    const placed = placeCalcSheet(model, report.template, { options: report.options }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);
    expect(placed.evaluation.values[placed.spec.result.key]).toBe(1200);
    expect(placed.evaluation.missing).toEqual([]);
    expect(JSON.stringify(placed.spec.sections)).toContain("18,505 A");
  });

  it("rejects misspelled options on both electrical.transformerSizing and electrical.transformerSizingBlock", async () => {
    const badSpec = { kva: 75, primaryVoltageV: 480, secondaryVoltageV: 208, impedencePct: 4.5 } as unknown as TransformerSizingSpec;
    await expect(
      run(
        defineScript({
          kind: "layout",
          reads: {},
          parameters: {},
          run(ctx) {
            electrical.transformerSizing(ctx, badSpec);
          },
        }),
      ),
    ).rejects.toThrow(/impedencePct.*impedancePct/);

    expect(() =>
      electrical.transformerSizingBlock({ kva: 75, primaryVoltageV: 480, secondaryVoltageV: 208, impedencePct: 4.5 } as never),
    ).toThrow(/impedencePct.*impedancePct/);

    expect(() =>
      electrical.transformerSizingBlock({ kva: 75, primaryVoltageV: 4160, secondaryVoltageV: 480 }),
    ).toThrow(/1000 V/);
  });
});
