// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, electrical, runScript, sliceModel, units, type BoxFillSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/box-fill";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "box-fill-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = async (script: ScriptDefinition): Promise<ScriptOutput> =>
  runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:box-fill-kit" });
const check = async (spec: BoxFillSpec) => (await run(defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ctx.report("fill", electrical.boxFill(ctx, spec)); } }))).report?.[0]?.value;

describe("electrical.boxFill", () => {
  it("rejects misspelled options before translating the inventory", async () => {
    const row = { size: "12", count: 1, longLop: true };
    await expect(check({ conductors: [row] })).rejects.toThrow(/longLop.*did you mean "longLoop"/);
  });

  it("runs its example, which edits nothing", async () => {
    const out = await run(example);
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
    // Hand: 9 + 4 wires, 4.5 + 4 devices, 2.25 clamps, 2.25 grounds = 26. Junction box: 20.25 + 3.375 = 23.625.
    expect(out.report?.map((r) => r.value)).toEqual([
      expect.objectContaining({ conductors_in3: 13, devices_in3: 8.5, clamps_in3: 2.25, equipment_grounds_in3: 2.25, required_in3: 26, available_in3: 32, result: "Within the limit" }),
      expect.objectContaining({ equipment_grounds_in3: 3.375, required_in3: 23.625, result: "Over the limit" }),
      expect.objectContaining({ required_in3: null, result: "Not verified", issues: [expect.stringContaining("internal_clamps, terminal_blocks")] }),
    ]);
  });

  it("takes the volume in any unit and lands on the same limit", async () => {
    const spec: BoxFillSpec = { necEdition: "2023", conductors: [{ size: "12", count: 8 }], devices: [], internalClamps: 0, luminaireStuds: 0, luminaireHickeys: 0, equipmentGrounds: [], terminalBlocks: [] };
    for (const boxVolume of [units.of("volume", 18, "in3"), units.of("volume", 18 * 0.016387064, "L")]) {
      expect(JSON.stringify(await check({ ...spec, boxVolume }))).toContain("Within the limit");
    }
  });

  it("refuses a length for a volume, and asks for an edition when the project records none", async () => {
    const typo = { box: "J-1", internalClamp: 1 };
    await expect(check(typo)).rejects.toThrow(/internalClamp/);
    await expect(check({ boxVolume: units.ft(1) })).rejects.toThrow(/boxVolume must be a volume/);
    expect(await check({})).toMatchObject({ ok: false, reason: expect.stringContaining("which NEC edition") });
  });
});
