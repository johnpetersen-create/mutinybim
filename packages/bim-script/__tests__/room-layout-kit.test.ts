// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/room-layout";
import { building, defineScript, runScript, sliceModel, units, type RoomLayoutSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("room-layout-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:room-layout-kit" }));
}
const checking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.checkLayout(ctx, spec as RoomLayoutSpec); } });

describe("building.checkLayout", () => {
  it.each(["does this furniture fit in the room", "furniture preview", "will the desk block the door"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.checkLayout");
  });

  it("runs its example: three pieces that don't fit, moved, then placed", async () => {
    const [first, moved, placed] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(first).toEqual([
      { piece: "Cabinet", status: "clash", runsInto: ["D-1 swing", "D-1 clear path"] },
      { piece: "Desk", status: "clash", runsInto: ["C-1"] },
      { piece: "Bookcase", status: "clash", runsInto: ["Outside the room", expect.any(String)] },
    ]);
    const clear = ["Cabinet", "Desk", "Bookcase"].map((piece) => ({ piece, status: "clear", runsInto: [] }));
    expect(moved).toEqual(clear);
    expect(placed).toEqual(expect.arrayContaining(clear));
  });

  it("refuses in plain words", async () => {
    await expect(run(checking({ space: "101", code: "IBC" }))).rejects.toThrow(/code/);
    await expect(run(checking({ space: "101" }))).rejects.toThrow(/building.checkLayout: no space "101"/);
    await expect(run(checking({ space: "101", pieces: [{ label: "Desk", at: { x: units.mm(0), y: units.mm(0) }, width: 1600 }] }))).rejects.toThrow(/the width of Desk must be a length with a unit/);
  });
});
