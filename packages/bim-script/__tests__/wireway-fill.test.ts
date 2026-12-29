// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, electrical, runScript, sliceModel, units, type WirewayFillSpec, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/wireway-fill";

installFirstPartyAddOns();
const model: ModelState = { modelId: "synthetic-wireway", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = (script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:wireway-fill" });

const base: WirewayFillSpec = {
  enclosure: "sheet_metal_auxiliary_gutter", necEdition: "2023", clearHeight: units.mm(25.4), clearDepth: units.in(2.66),
  conductors: [{ size: "12", insulation: "THHN", count: 40 }], currentCarrying: 30, additionalSpliceArea: units.of("area", 1.463, "in2"),
};
const check = async (patch: Partial<WirewayFillSpec>) => (await run(defineScript({
  kind: "layout", reads: {}, parameters: {},
  run(ctx) {
    const answer = electrical.wirewayFill(ctx, { ...base, ...patch });
    if (!answer.ok) return ctx.report("refused", answer.reason);
    ctx.report("checks", { ...Object.fromEntries(answer.run.values.map(v => [v.key, v.value])), issues: answer.run.issues.map(i => i.message), cite: answer.run.values[0]?.cite });
  },
}))).report?.[0]?.value;

describe("electrical.wirewayFill", () => {
  it("runs the read-only example, with the same contents over the conductor limit in the narrower gutter", async () => {
    const out = await run(example);
    expect(out.kind === "edits" ? out.batches.flatMap(b => b.commands) : []).toEqual([]);
    expect(out.report?.map(row => row.value)).toMatchObject([
      { result: "Within fill limits", fill_pct: 12.496, occupied_pct: 37.496, minimum_in2: 12.496 },
      { result: "Over fill limit", fill_pct: 20.826667, occupied_pct: 62.493333 },
    ]);
  });

  it("keeps 20%, 75% and 30 inclusive and counts non-current-carrying wires for area", async () => {
    // 40 x 0.0133 = 0.532 in². 0.532 + 1.463 = 1.995 in², 75% of 2.66.
    const exact = await check({});
    expect(exact).toMatchObject({ fill_pct: 20, occupied_pct: 75, minimum_in2: 2.66, adjustment_review: "No", issues: [] });
    expect(JSON.stringify(exact)).toContain("366.22");
    expect(await check({ currentCarrying: 31 })).toMatchObject({ adjustment_review: "Yes", issues: [expect.stringMatching(/ampacity/)] });
    expect(await check({ additionalSpliceArea: units.of("area", 1.464, "in2") })).toMatchObject({ result: "Over fill limit", issues: [expect.stringMatching(/75%/)] });
    expect(await check({ targetPct: 10 })).toMatchObject({ result: "Over design target", minimum_in2: 5.32 });
  });

  it.each([
    { targetPct: 15, extra: 0, minimum: 1.041334 },
    { targetPct: 20, extra: 0.5, minimum: 0.874934 },
  ])("returns a usable minimum when the controlling area repeats ($targetPct% target, $extra in² extra)", async ({ targetPct, extra, minimum }) => {
    const inputs: Partial<WirewayFillSpec> = {
      conductors: [{ size: "1", insulation: "THHN", count: 1 }], currentCarrying: 1,
      targetPct, additionalSpliceArea: units.of("area", extra, "in2"),
    };
    // 0.1562 / 0.15 = 1.041333…; (0.1562 + 0.5) / 0.75 = 0.874933…
    expect(await check(inputs)).toMatchObject({ minimum_in2: minimum });
    expect(await check({ ...inputs, clearDepth: units.in(minimum) })).toMatchObject({ result: "Within fill limits", issues: [] });
    expect(await check({ ...inputs, clearDepth: units.in(minimum - 0.000001) })).toMatchObject({ result: expect.stringMatching(/^Over/) });
  });

  it("uses the insulation-specific table and preserves known failures when a separate area is missing", async () => {
    const large = { size: "1250 kcmil", insulation: "XHHW-2", count: 1 } as const;
    const small = { size: "12", insulation: "THHN", count: 1 } as const;
    const inputs: Partial<WirewayFillSpec> = { clearDepth: units.in(10), currentCarrying: 2, conductors: [large, small] };
    expect(await check(inputs)).toMatchObject({ conductor_in2: 1.7313, fill_pct: 17.313, result: "Within fill limits" });
    const missing = { ...inputs, conductors: [{ ...large, insulation: "THHN" }, small] } as const;
    expect(await check(missing)).toMatchObject({ fill_pct: null, minimum_in2: null, result: "Unknown fill" });
    expect(await check({ ...missing, clearDepth: units.in(1) })).toMatchObject({
      fill_pct: null, result: "Over fill limit", issues: [expect.stringMatching(/Table 5/), expect.stringMatching(/75%/)],
    });
  });

  it("refuses invalid assumptions", async () => {
    await expect(check({ clearDepth: units.of("area", 10, "in2") })).rejects.toThrow(/lengths/);
    await expect(check({ additionalSpliceArea: units.in(5) })).rejects.toThrow(/area/);
    const row = { ...base, targetPcc: 7 };
    await expect(check(row)).rejects.toThrow(/targetPcc/);
    expect(await check({ necEdition: undefined })).toMatch(/which NEC edition/);
    expect(await check({ currentCarrying: 41 })).toMatch(/exceeds the inventory/);
    expect(await check({ targetPct: 40 })).toEqual(expect.any(String));
    expect(await check({ clearHeight: units.in(0) })).toEqual(expect.any(String));
  });
});
