// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/fire-compartments";
import { building, defineScript, runScript, sliceModel, type CompartmentSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("compartments-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1146", wallHours: 1, doorHours: 0.75 }, scriptHash: "sha256:compartments-kit" }));
}
const making = (spec: CompartmentSpec) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.compartment(ctx, spec); } });

describe("building.compartment and building.compartmentReport", () => {
  it.each([["fire compartment", "building.compartmentReport"], ["put rooms in a fire area", "building.compartment"], ["fire area walls rating", "building.compartmentReport"]])("%s finds %s", (query, name) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain(name);
  });

  it("runs its example: the door has no rating, then it has", async () => {
    const report = JSON.stringify((await run(example)).report);
    expect(report).toContain('{"door":"D-1","hours":null,"issues":["no_rating"]}');
    expect(report).toContain('{"door":"D-1","hours":0.75,"issues":[]}');
    expect(report).toContain('"wall":"W-1","hours":1,"issues":[]');
    expect(report).not.toContain("fc-inner");
  });

  it("refuses in plain words", async () => {
    await expect(run(making({ name: "A", rooms: [] }))).rejects.toThrow(/say which rooms A holds/);
    await expect(run(making({ name: "A", rooms: ["L1"] }))).rejects.toThrow(/L1 isn't a room/);
    await expect(run(making({ name: "A", rooms: ["L1"], purpose: "thermal" }))).rejects.toThrow(/purpose is "fire_area"/);
  });
});
