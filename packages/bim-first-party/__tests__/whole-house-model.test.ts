/**
 * @jest-environment node
 *
 * One house through every stage, and what a change to it does. The example
 * changes a window, a girder truss and the rafter spacing at its end; its own
 * reports are read against the model it leaves.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementsOfKind, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { gravityTransferOf, gravityTransferSets, houseSetsOf, lumberOrders, woodFabricationOf, woodFabrications, woodHouseStatus } from "@permitzip/bim-pack-structural";
import { runScript, sliceModel } from "@permitzip/bim-script";
import example from "../../bim-script/examples/residential-whole-house";

installFirstPartyAddOns();
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
interface After { readonly footings: readonly string[]; readonly packDesigns: string; readonly toBuy: { readonly panels: readonly string[] }; readonly toCut: { readonly stale: boolean; readonly pieces: number }; readonly house: readonly string[] }
let house: ModelState;
let report: Readonly<Record<string, unknown>>;
beforeAll(async () => {
  const empty: ModelState = { modelId: "whole-house", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await withUpgradePolicy(() => true, () => runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:whole-house" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  house = withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, empty));
  report = Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value]));
}, 120_000);
const stages = (rows: readonly string[]) => Object.fromEntries(rows.map((r) => [r.split(":")[0], r.split(": ")[1]?.split(".")[0]]));
const before = () => report["8. The house"] as readonly string[];
const after = () => report["9. After the change"] as After;

it("carries every pound of dead load to a footing", () => {
  expect(report["3. Gravity"]).toMatchObject({ complete: true, residual: 0 });
  const p = gravityTransferOf(house.elements, gravityTransferSets(house.elements)[0]!)!;
  expect(p.result.equilibrium.applied.dead).toBeGreaterThan(0);
  expect(Math.abs(p.result.equilibrium.residual.dead)).toBeLessThan(1);
});

it("never says a stage passes when part of it is open", () => {
  const got = stages(before());
  expect(before()[0]).toBe("framing: 23 of 23 sets pass");
  expect(got).toMatchObject({ member_design: "incomplete", gravity: "review_required", lateral: "incomplete", connections: "incomplete", anchors: "not_started", concealed_spaces: "pass", services: "pass", lumber: "review_required", panels: "incomplete", purchase: "incomplete", fabrication: "incomplete" });
  // The house and wing floors pass 1,000 sq ft together: that is answered, not missed.
  expect(report["5b. Fire blocking"]).toMatchObject({ complete: true, open: expect.arrayContaining([expect.stringMatching(/^noted: Floor framings .*stand side by side, 1161 sq ft together/)]) });
  // Each one that isn't a pass gives its reason.
  for (const row of before().slice(1)) if (!row.endsWith("pass")) expect(row).toMatch(/^[a-z_]+: [a-z_]+\. ./);
});

it("moves the pipes clear only by the way that was picked", () => {
  const cuts = (label: string) => (report[label] as readonly string[]).filter((t) => t.startsWith("prohibited_cut"));
  expect(cuts("6a. Services through the framing").length).toBeGreaterThan(0);
  expect(cuts("6c. After the first way, which a person would pick")).toEqual([]);
});

it("marks the saved designs, the connectors and the issued pieces out of date when the house changes", () => {
  expect(report["3c. Pack designs"]).toMatchObject({ records: "7 saved, 0 out of date" });
  expect(after().packDesigns).toBe("7 saved, 7 out of date");
  expect(stages(after().house)).toMatchObject({ member_design: "stale", connections: "stale", fabrication: "stale" });
  expect(after().toCut).toMatchObject({ stale: true });
  expect(report["7b. To cut"]).toMatchObject({ stale: false });
});

it("counts again what the change needs", () => {
  const bought = (r: unknown, what: string) => Number((r as After["toBuy"]).panels.find((p) => p.includes(what))?.split("buy ")[1]);
  // The wider window takes sheathing off the wall.
  expect(bought(after().toBuy, "wall panel")).toBeLessThan(bought(report["7a. To buy"], "wall panel"));
  expect(after().toCut.pieces).toBeLessThan((report["7b. To cut"] as After["toCut"]).pieces);
});

it("agrees with the model it leaves", () => {
  const status = woodHouseStatus(house.elements, houseSetsOf(house.elements, lumberOrders(house.elements)[0]!), "imperial");
  const row = (stage: string) => status.rows.filter((r) => r.stage === stage).map((r) => r.state);
  expect(row("fabrication")).toContain("stale");
  expect(row("connections")).toContain("stale");
  expect(woodFabricationOf(house.elements, woodFabrications(house.elements)[0]!)?.stale).toBe(true);
  expect(elementsOfKind(house.elements, "level")).toHaveLength(2);
});
