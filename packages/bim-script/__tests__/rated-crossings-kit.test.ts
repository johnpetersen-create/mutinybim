// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/rated-crossings";
import { building, defineScript, runScript, sliceModel, type RatedCrossingSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("rated-crossings-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1148", note: "System 1" }, scriptHash: "sha256:rated-crossings-kit" }));
}
const reading = (spec: RatedCrossingSpec) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.ratedCrossings(ctx, spec); } });

describe("building.ratedCrossings", () => {
  it.each(["firestop schedule", "pipe through rated wall", "rated penetration"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.ratedCrossings");
  });

  it("runs its example: the pipe has a note once it is typed, the duct still has none", async () => {
    const [before, after] = ((await run(example)).report ?? []).filter((r) => /Before|After/.test(JSON.stringify(r))).map((r) => JSON.stringify(r));
    expect(before?.match(/"status":"missing"/g)).toHaveLength(2);
    expect(after?.match(/"status":"documented"/g)).toHaveLength(1);
    expect(after?.match(/"status":"missing"/g)).toHaveLength(1);
  });

  it("refuses in plain words", async () => {
    await expect(run(reading({ hostIds: ["nope"] }))).rejects.toThrow(/nope isn't a wall or floor with a fire rating/);
    await expect(run(reading({ wallId: "nope" } as RatedCrossingSpec))).rejects.toThrow(/wallId/);
  });
});
