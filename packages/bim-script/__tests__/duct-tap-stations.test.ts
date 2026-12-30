/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asRevision, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/duct-tap-stations";
import { kitDeclarations, kitExample, runScript, sliceModel } from "../src";
import { typeCheck } from "./support/type-check";

function fixture(vertical: boolean) {
  let m: ModelState = { modelId: "positions", revision: asRevision(0), elements: {}, settings: DEFAULT_SETTINGS, connections: [] };
  const apply = (cmd: Command) => {
    const result = executeCommand(m, cmd);
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  };
  apply({ type: "create_level", levelId: "L", name: "Upper", elevationMm: 3100 });
  const route = { type: "route_run", levelId: "L", domain: "duct", system: { id: "a", kind: "supply_air", name: "Supply" } } as const;
  apply({ ...route, idPrefix: "trunk", size: { shape: "rect", width: 300, height: 300 }, elevationMm: 3000,
    points: [{ x: 0, y: 0 }, vertical ? { x: 0, y: 0, elevationMm: 0 } : { x: 3000, y: 0 }] });
  const x = vertical ? 0 : 1500;
  apply({ ...route, idPrefix: "existing", size: { shape: "rect", width: 100, height: 100 }, elevationMm: vertical ? 1500 : 3000,
    from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [{ x, y: 0 }, { x, y: 1200 }] });
  return m;
}

function run(m: ModelState, face: string, stationMm = 1500, action = "compare", stepMm = 200) {
  return runScript(example, {
    slice: { ...sliceModel(m, example.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
    values: { trunk: "trunk-s1", widthMm: 100, heightMm: 100, lengthMm: 1200, stepMm, stationMm, face, action },
    scriptHash: "tap-positions",
  });
}

it.each([[false, "left"], [true, "north"]] as const)("compares without edits and previews only the exact pick on %s", async (vertical, face) => {
  const m = fixture(vertical);
  const compared = await run(m, face);
  expect(compared).toMatchObject({ steps: 0, batches: [], report: [{ value: {
    options: [{ stationMm: 900 }, { stationMm: 2100 }, { stationMm: 700 }, { stationMm: 2300 }],
    refused: expect.arrayContaining([expect.objectContaining({ stationMm: 1500 })]),
  } }] });
  await expect(run(m, face, 1500, "preview")).rejects.toThrow(/same face/);
  const pick = await run(m, face, 900, "preview");
  if (pick.kind !== "edits") throw new Error(pick.kind);
  expect(pick.batches.flatMap(b => b.commands).filter(c => c.type === "route_run")).toMatchObject([{
    elevationMm: vertical ? 2100 : 3000, points: [{ x: vertical ? 0 : 900, y: 0 }, { x: vertical ? 0 : 900, y: 1200 }],
  }]);
});

it("keeps opposed taps, distinguishes a failed search and rejects the wrong direction", async () => {
  const m = fixture(false);
  expect(await run(m, "right")).toMatchObject({ steps: 0, report: [{ value: { options: expect.arrayContaining([{ stationMm: 1500, moveMm: 0 }]) } }] });
  expect(await run(m, "left", 1500, "compare", 50)).toMatchObject({ steps: 0, report: [{ value: { options: [] } }] });
  await expect(run(m, "north")).rejects.toThrow(/left or right/);
});

it("asks for a duct in an empty model and refuses to preview a missing selection", async () => {
  const empty: ModelState = { modelId: "empty", revision: asRevision(0), elements: {}, settings: DEFAULT_SETTINGS, connections: [] };
  expect(await run(empty, "left")).toMatchObject({ steps: 0, batches: [], report: [{ value: {
    options: [], next: expect.stringContaining("Select a rigid duct segment"),
  } }] });
  await expect(run(empty, "left", 1500, "preview")).rejects.toThrow(/selected duct is missing/);
});

it("checks the generated tap finder against the standalone editor declarations", () => {
  const source = kitExample("duct-tap-stations")?.source;
  if (!source) throw new Error("Missing duct-tap-stations example");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/duct-tap-stations.ts", source]]))).toEqual([]);
}, 120_000);
