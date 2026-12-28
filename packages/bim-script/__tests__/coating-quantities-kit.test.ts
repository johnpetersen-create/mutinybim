// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type CoatingProduct, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/coating-quantities";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "coating-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = async (script: ScriptDefinition): Promise<ScriptOutput> =>
  runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:coating-kit" });

describe("cost.coatingQuantities", () => {
  it("runs its example, which edits nothing: 22 L in five 5 L containers, and a primer with none counted", async () => {
    const out = await run(example);
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
    expect(out.report?.map((r) => r.value)).toEqual([
      { applied: 20, waste: 2, required: 22, byArea: [{ where: "101", required: 13.64 }, { where: "102", required: 8.36 }], containers: 5, purchase: 25, leftover: 3 },
      { applied: 1.169, waste: 0.058, required: 1.227, byArea: [{ where: "102", required: 1.227 }] },
    ]);
  });

  it("stops the script with the reason when an input is missing", async () => {
    const paint = { product: "Paint", areas: [{ label: "101", area: units.of("area", 10, "m2") }], coats: 1, waste: units.of("ratio", 0, "%") };
    const script = defineScript({ kind: "layout", reads: {}, parameters: {}, run() { cost.coatingQuantities([paint as unknown as CoatingProduct]); } });
    await expect(run(script)).rejects.toThrow(/cost\.coatingQuantities: "Paint": coverage\.area must be an area/);
  });
});
