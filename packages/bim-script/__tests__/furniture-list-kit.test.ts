// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/furniture-list";
import { building, defineScript, runScript, sliceModel, type FurnitureListSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("furniture-list-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:furniture-list-kit" }));
}
const listing = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.furnitureList(ctx, spec as FurnitureListSpec); } });

describe("building.furnitureList", () => {
  it.each(["check the furniture schedule", "count the furniture", "FF&E"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.furnitureList");
  });

  it("runs its example: the list, the schedule and the model agree once the pieces are fixed", async () => {
    const [before, after] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(before).toEqual({
      pieces: 6,
      toSortOut: [
        "Storage cabinet (fur-s2) has no mark.",
        "fur-c2 and fur-c3 stand on the same spot, so one is counted twice.",
        "The list has 4 of C-1. 3 are placed.",
        "The list has 2 of S-1. 1 is placed.",
        "fur-s2 is placed but not on the schedule.",
      ],
    });
    expect(after).toEqual({ pieces: 7, toSortOut: [] });
  });

  it("refuses in plain words", async () => {
    await expect(run(listing({ code: "IBC" }))).rejects.toThrow(/code/);
    await expect(run(listing({ rooms: ["999"] }))).rejects.toThrow(/building.furnitureList: no space "999"/);
    await expect(run(listing({ schedule: "L1" }))).rejects.toThrow(/schedule/);
    await expect(run(listing({ expected: [{ mark: "A", quantity: 0.5 }] }))).rejects.toThrow(/whole number/);
  });
});
