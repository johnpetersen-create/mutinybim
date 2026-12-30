// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/egress-routes";
import { building, defineScript, runScript, sliceModel, units, type EgressRoutesSpec, type ScriptDefinition, type ScriptOutput } from "../src";
import { kitDeclarations, searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());
async function run(script: ScriptDefinition, options: Parameters<typeof sliceModel>[5] = {}): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("egress-routes-kit").head, script.manifest.reads, [], serverProtocol().features, {}, options);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1151", width: 915, doorWidth: 813, longest: 40 }, scriptHash: "sha256:egress-routes-kit" }));
}
const reading = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: (ctx) => { building.egressRoutes(ctx, spec as EgressRoutesSpec); } });

describe("building.egressRoutes", () => {
  it.each(["egress route", "exit route through a stair", "common path"])("%s finds it", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("building.egressRoutes");
  });

  it("runs its example: the cabinets close both ways, then both are measured", async () => {
    const [before, after] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(before).toMatchObject({ routes: [{ name: "East", status: "obstructed", inTheWay: ["eg-cabinet"], meters: null }, { name: "South", status: "obstructed" }], together: [] });
    expect(after).toMatchObject({ routes: [{ name: "East", status: "continuous", overLongest: false, inTheWay: [] }, { name: "South", status: "continuous" }], together: [{ until: "eg-stair" }], unread: 0 });
  });

  it("checks host geometry and incomplete slices against the route after the script moves the cabinet", async () => {
    const linkedSources = [{ modelId: "arch", label: "Architect", elements: [{
      globalId: "barrier", name: "Barrier", ifcClass: "IfcWall", kind: "wall", box: [11_500, 0, 182_880, 11_600, 6000, 185_680] as const,
    }] }];
    const linked = await run(example, { linkedSources });
    expect(linked.report?.[1]?.value).toMatchObject({ routes: [{ name: "East", status: "unknown", meters: null }, { name: "South", status: "continuous" }] });
    const incomplete = await run(example, { linkedIncomplete: true });
    expect(incomplete.report?.[1]?.value).toMatchObject({ routes: [{ status: "unknown", meters: null }, { status: "unknown", meters: null }] });
  });

  it("declares linked coverage and door direction for typed script callers", () => {
    const declarations = kitDeclarations();
    for (const field of ["linkedNearIds", "linkedUnread", "linkedNear"]) expect(declarations).toContain(`readonly ${field}: readonly string[];`);
    expect(declarations).toContain("readonly doors: readonly EgressDoor[];");
    expect(declarations).toContain("readonly opens: EgressDoorOpens;");
  });

  it("refuses in plain words", async () => {
    const routes = [{ name: "A", stops: ["L1", "L2"] }];
    await expect(run(reading({ routes, width: units.mm(915), code: "IBC" }))).rejects.toThrow(/code/);
    await expect(run(reading({ routes }))).rejects.toThrow(/give width/);
    await expect(run(reading({ routes, width: 915 }))).rejects.toThrow(/width must be a length with a unit/);
    await expect(run(reading({ routes, width: units.mm(915) }))).rejects.toThrow(/L1 isn't a room, a door or a stair/);
  });
});
