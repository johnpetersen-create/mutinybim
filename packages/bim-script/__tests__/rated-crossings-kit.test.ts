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

  it("compares the pipe with the limits typed, before and after its wall is raised to 3 hours", async () => {
    const report = (await run(example)).report ?? [], value = (title: RegExp) => report.find((r) => title.test(JSON.stringify(r)))?.value;
    expect(value(/Against the limits/)).toEqual(expect.arrayContaining([{ hours: 2, run: "pipe", match: "within", outside: [] }, { hours: 2, run: "duct", match: "no note", outside: [] }]));
    expect(value(/3 hours/)).toEqual(expect.arrayContaining([{ hours: 3, run: "pipe", match: "outside", outside: ["hours"] }]));
  });

  it("refuses malformed limits instead of silently omitting them", async () => {
    const listing = { id: "X", source: "Y", hours: 1, hosts: ["wall"], runs: ["pipe"] } as const;
    await expect(run(reading({ evidenceKey: "a.b", listings: [{ ...listing, materials: "copper" as never }] }))).rejects.toThrow(/at least one material/);
    await expect(run(reading({ evidenceKey: "a.b", listings: [{ ...listing, insulated: "" as never }] }))).rejects.toThrow(/insulated is/);
    await expect(run(reading({ evidenceKey: "a.b", listings: [null as never] }))).rejects.toThrow(/each listing as an object/);
  });

  it("refuses in plain words", async () => {
    await expect(run(reading({ evidenceKey: "a.b", listings: [{ id: "X", source: "Y", hours: 1, hosts: ["wall"], runs: ["pipe"], maxSize: 60 as never }] }))).rejects.toThrow(/the largest size of X must be a length/);
    await expect(run(reading({ hostIds: ["nope"] }))).rejects.toThrow(/nope isn't a wall or floor with a fire rating/);
    await expect(run(reading({ wallId: "nope" } as RatedCrossingSpec))).rejects.toThrow(/wallId/);
  });
});
