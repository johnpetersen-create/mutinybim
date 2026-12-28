// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, type RoomWallFinishTakeoff, type RoomWallFinishesSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/room-wall-finishes";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "wall-finishes-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:room-wall-finishes-kit" }));
}
const reading = (spec?: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }): ScriptDefinition => defineScript({
  kind: "layout", reads, parameters: {},
  run(ctx) { ctx.report("t", cost.roomWallFinishes(ctx, spec as RoomWallFinishesSpec)); },
});
const reported = <T>(out: ScriptOutput, at = 0): T => out.report?.[at]?.value as T;

describe("cost.roomWallFinishes", () => {
  it.each(["room wall finishes", "net wall area", "A-1106"])("finds the worked example for %s", (query) => {
    const hits = searchReference(query, 3);
    expect(hits).toContainEqual(expect.objectContaining({ kind: "example", name: "room-wall-finishes" }));
    if (query !== "A-1106") expect(hits[0]?.name).toBe("cost.roomWallFinishes");
  });

  it("runs its example: tile to the washroom, paint to the office, each with its share of the window", async () => {
    const out = await run(example);
    type Row = { side: string; openings: number };
    const [washroom, office] = [0, 1].map((i) => reported<{ faces: Row[]; notMeasured: unknown[] }>(out, i));
    expect(washroom?.notMeasured).toEqual([]);
    const shared = [washroom, office].map((r) => r?.faces.find((f) => f.openings > 1.5));
    // The door is the only opening over 1.5 m² on either side. 3.8 m long, less a 0.9 × 2.1 m door.
    expect(shared[0]).toMatchObject({ side: "left", finish: "Ceramic wall tile", heightMm: 2400, heightFrom: "ceiling_element", net: expect.closeTo(3.8 * 2.4 - 1.89, 9) });
    expect(shared[1]).toMatchObject({ side: "right", finish: "Interior paint, eggshell", heightMm: 3000, heightFrom: "wall", net: expect.closeTo(3.8 * 3 - 1.89, 9) });
  });

  it("reads a saved model without editing it, and refuses a partial read or an unknown option", async () => {
    const drawn = await run(example);
    if (drawn.kind !== "edits") throw new Error(JSON.stringify(drawn));
    let model = empty;
    for (const command of drawn.batches.flatMap((b) => b.commands)) {
      const made = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!made.ok) throw new Error(made.error.message);
      model = made.model;
    }
    const out = await run(reading(), model);
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
    expect(reported<RoomWallFinishTakeoff>(out).rooms.map((r) => r.number).sort()).toEqual(["101", "102"]);
    await expect(run(reading({}, { kinds: ["space"] }), model)).rejects.toThrow(/all: true/);
    await expect(run(reading({ rooms: ["101"] }), model)).rejects.toThrow(/rooms/);
    await expect(run(reading({ spaceIds: "101" }), model)).rejects.toThrow(/list of space ids/);
  });
});
