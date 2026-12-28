// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, type RoomFinishScheduleSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/room-finish-schedule";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "finish-schedule-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1138" }, scriptHash: "sha256:finish-schedule-kit" }));
}

describe("building.roomFinishSchedule", () => {
  it.each(["room finish schedule", "floor wall and ceiling finishes by room", "ceiling finish of a room"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("building.roomFinishSchedule");
  });

  it("runs its example", async () => {
    const [first] = ((await run(example)).report ?? []).map((r) => r.value as { rooms: string[]; problems: string[] });
    expect(first?.rooms[0]).toMatch(/^101 floor Ceramic tile 10\.6 \/ walls Paint .*Ceramic tile .* \/ ceiling Paint 10\.6$/);
    expect(first?.rooms[1]).toMatch(/^102 floor Carpet tile 14\.4 \/ walls Paint .* \/ ceiling not stated 14\.4$/);
    expect(first?.problems).toEqual([expect.stringMatching(/^102 OFFICE: no material is set on its ceiling/)]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { building.roomFinishSchedule(ctx, spec as RoomFinishScheduleSpec); } });
    await expect(run(asking({ level: "gone" }))).rejects.toThrow(/gone is not a level/);
    await expect(run(asking({ level: "gone", colour: 1 }))).rejects.toThrow(/colour/);
  });
});
