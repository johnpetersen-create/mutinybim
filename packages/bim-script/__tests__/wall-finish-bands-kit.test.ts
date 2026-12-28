// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput, type WallFinishBandOptions } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/wall-finish-bands";

installFirstPartyAddOns();
const level = { id: "l1", kind: "level", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, name: "Level 1", elevationMm: 0 } as unknown as BimElement;
const base: ModelState = { modelId: "wall-bands-kit", revision: 0 as Revision, elements: { l1: level }, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = base): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-bands-kit" }));
}
const measuring = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }): ScriptDefinition =>
  defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.report("t", cost.wallFinishBands(ctx, spec as WallFinishBandOptions)); } });

describe("cost.wallFinishBands", () => {
  it.each(["wainscot", "splashback", "shower surround"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.wallFinishBands");
  });

  it("runs its example: a short splashback, then a covered one", async () => {
    type Told = { complete: boolean; bands: { netM2: number }[]; cover: { rule: string; status: string; bareM2: number[] }[] };
    const [short, raised, current] = ((await run(example)).report ?? []).map((r) => r.value) as [Told, Told, boolean];
    // Inside 3.0 × 2.5 m. Three walls 8.0 m × 1.2 = 9.6, less 0.9 × 1.2 of door and 0.6 × 0.3 of window = 8.34. North 3.0 × 1.35 = 4.05.
    expect(short.bands.map((b) => b.netM2)).toEqual([expect.closeTo(8.34, 6), expect.closeTo(4.05, 6)]);
    expect(short.complete).toBe(true);
    expect(short.cover.filter((c) => c.status !== "covered")).toEqual([expect.objectContaining({ rule: "basin", status: "short", bareM2: [expect.closeTo(0.45, 6)] })]);
    expect(raised.cover.every((c) => c.status === "covered")).toBe(true);
    expect(current).toBe(false);
  });

  it("refuses a partial read and misspelt options in plain words", async () => {
    const band = { id: "a", materialId: "x", to: units.m(1), spaceIds: ["r"] };
    await expect(run(measuring({ bands: [band] }, { kinds: ["space"] }))).rejects.toThrow(/all: true/);
    await expect(run(measuring({ bands: [{ ...band, form: units.m(0.5) }] }))).rejects.toThrow(/form/);
    await expect(run(measuring({ bands: [], required: [{ ...band, source: "s", material: "x" }] }))).rejects.toThrow(/material/);
    await expect(run(measuring({ bands: [{ ...band, to: undefined }] }))).rejects.toThrow(/cost.wallFinishBands: Band "a" needs a top height/);
    await expect(run(measuring({}))).rejects.toThrow(/bands must be a list/);
  });
});
