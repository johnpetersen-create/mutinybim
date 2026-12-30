/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { serverProtocol } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type BimElement, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { danglingReferences, entityCounts, exportIfc4Architecture, readStep } from "@permitzip/bim-ifc";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { ifc4TrayBuswaySheet, ifc4TrayBuswayStudy } from "../../bim-first-party/src/seed/showcase";
import example from "../../bim-script/examples/ifc-interchange-tray-busway";
import { describeScriptExports } from "../src/scripts/deferred-export";
import { exportScriptRequests } from "../src/scripts/export-files";

beforeAll(() => { installFirstPartyAddOns(); });
const project = { id: "b4e0f1eb-b221-42a9-acf5-598c2db82581", name: "Tray and busway study" };
const options = { project, timeStamp: "2026-12-01T00:00:00" };

let model: ModelState;
let requests: Parameters<typeof exportScriptRequests>[1];

beforeAll(async () => {
  let m: ModelState = { modelId: "tray-busway", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(m, example.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "tray-busway-example" });
  if (out.kind !== "edits" || !out.exports) throw new Error("Missing IFC request");
  for (const command of out.batches.flatMap((b) => b.commands)) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  model = m;
  requests = out.exports;
});

const edit = (id: string, change: (el: BimElement) => BimElement): ModelState => {
  const el = model.elements[id];
  if (!el) throw new Error(`Missing ${id}`);
  return { ...model, elements: { ...model.elements, [id]: change(el) } };
};
/** Give one straight a new section. */
const resize = (id: string, size: RunSize) => edit(id, (el) => el.kind === "run_segment" ? { ...el, size } : el);
const write = (m: ModelState) => exportIfc4Architecture({ model: m, ...options });

it("writes the tray and busway with their bends, ports, joints and exact system membership in IFC4", async () => {
  expect(requests).toMatchObject([{ target: "ifc", schema: "IFC4", scope: { kind: "model" } }]);
  expect(describeScriptExports(requests)).toEqual([expect.stringContaining("(whole model, bounded IFC4 profile)")]);
  const files: string[] = [];
  await exportScriptRequests(model, requests, { ...options, persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); } });
  const text = files[0]!;
  const file = readStep(text);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({
    IFCCABLECARRIERSEGMENT: 2, IFCCABLECARRIERFITTING: 1, IFCCABLESEGMENT: 2, IFCCABLEFITTING: 1,
    IFCDISTRIBUTIONPORT: 12, IFCRELNESTS: 6, IFCRELCONNECTSPORTS: 4, IFCDISTRIBUTIONSYSTEM: 2,
  });
  expect(text).toMatch(/IFCCABLECARRIERSEGMENT\(.*\.CABLETRAYSEGMENT\.\);/);
  expect(text).toMatch(/IFCCABLECARRIERFITTING\(.*\.BEND\.\);/);
  expect(text).toMatch(/IFCCABLESEGMENT\(.*\.BUSBARSEGMENT\.\);/);
  // The busway bend is user defined, so it says what it is.
  expect(text).toMatch(/IFCCABLEFITTING\(.*'Busway bend coordination envelope'.*\.USERDEFINED\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONPORT\(.*\.CABLECARRIER\.,\.DATA\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONPORT\(.*\.CABLE\.,\.ELECTRICAL\.\);/);
  expect(text).toContain("'openWallMm'");
  // Each system lists exactly its own three pieces.
  const rows = [...file.entities.values()];
  const members = (predefined: string) => {
    const system = rows.find((row) => row.type === "IFCDISTRIBUTIONSYSTEM" && row.args[6]?.kind === "enum" && row.args[6].value === predefined);
    const assign = rows.find((row) => row.type === "IFCRELASSIGNSTOGROUP" && row.args[6]?.kind === "ref" && file.entities.get(row.args[6].id) === system);
    const list = assign?.args[4];
    return list?.kind === "list" ? list.items.map((item) => item.kind === "ref" ? file.entities.get(item.id)?.type : null).sort() : [];
  };
  expect(members("DATA")).toEqual(["IFCCABLECARRIERFITTING", "IFCCABLECARRIERSEGMENT", "IFCCABLECARRIERSEGMENT"]);
  expect(members("ELECTRICAL")).toEqual(["IFCCABLEFITTING", "IFCCABLESEGMENT", "IFCCABLESEGMENT"]);
});

it("refuses tray and busway pieces outside the profile and writes no file", async () => {
  const tray = model.elements["tb4-tray-s1"];
  if (tray?.kind !== "run_segment" || tray.size.shape !== "rect") throw new Error("Missing tray straight");
  const traySize = tray.size;
  // Each entry: what is wrong, the model, and the reason the export gives.
  const refusals: Array<[string, ModelState, RegExp]> = [
    ["a tray with no wall", resize("tb4-tray-s1", { shape: "rect", width: traySize.width, height: traySize.height }), /tb4-tray-s1 is not a straight solid/],
    ["a tray wall as thick as the tray is high", resize("tb4-tray-s1", { ...traySize, openWallMm: traySize.height }), /tb4-tray-s1 is not a straight solid/],
    ["a busway with a wall", resize("tb4-busway-s1", { shape: "rect", width: 200, height: 120, openWallMm: 2 }), /tb4-busway-s1 is not a straight solid/],
    ["a tray bend of another family", edit("tb4-tray-f1", (el) => el.kind === "run_fitting" ? { ...el, family: "profile.busway.bend" } : el), /registered 90° tray bend/],
    ["a sloped tray", edit("tb4-tray-s1", (el) => el.kind === "run_segment" ? { ...el, start: { ...el.start, z: el.start.z + 1 } } : el), /level profile/],
    ["a bend at another angle", edit("tb4-busway-f1", (el) => el.kind === "run_fitting" ? { ...el, angleDeg: 45 } : el), /registered 90° busway bend/],
    ["a tray straight on the busway system", edit("tb4-tray-s1", (el) => el.kind === "run_segment" ? { ...el, systemId: asElementId("tb4-power") } : el), /tb4-tray-s1 is not a straight solid/],
    ["a one-sided joint", edit("tb4-busway-s1", (el) => el.kind === "run_segment" ? { ...el, links: { ...el.links, end: undefined } } : el), /reciprocal/],
  ];
  for (const [, bad, reason] of refusals) {
    expect(() => write(bad)).toThrow(reason);
    expect(() => write(bad)).toThrow(/No IFC4 file was written/);
  }
  const files: string[] = [];
  for (const [, bad, reason] of refusals) {
    await expect(exportScriptRequests(bad, requests, { ...options, persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); } })).rejects.toThrow(reason);
  }
  expect(files).toEqual([]);
});

it("writes the Showcase G-960 study in IFC4 as its note says", () => {
  const study = withUpgradePolicy(() => true, ifc4TrayBuswayStudy);
  const file = readStep(write(study).text);
  expect(entityCounts(file)).toMatchObject({ IFCCABLECARRIERSEGMENT: 2, IFCCABLECARRIERFITTING: 1, IFCCABLESEGMENT: 2, IFCCABLEFITTING: 1, IFCRELCONNECTSPORTS: 4 });
  const note = JSON.stringify(ifc4TrayBuswaySheet(study));
  expect(note).toContain("Data tray   |   2 IfcCableCarrierSegment CABLETRAYSEGMENT + 1 IfcCableCarrierFitting BEND   |   450 x 100 mm open, 2 mm wall");
  expect(note).toContain("Busway envelope   |   2 IfcCableSegment BUSBARSEGMENT + 1 IfcCableFitting USERDEFINED   |   200 x 120 mm closed");
});

it("prints both runs from the model on G-960 and follows edits to each path", () => {
  const apply = (m: ModelState, command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  };
  const study = withUpgradePolicy(() => true, ifc4TrayBuswayStudy);
  const drawn = ifc4TrayBuswaySheet(study).reduce(apply, study);
  const sheetId = "sheet-g960-ifc4-tray-busway";
  const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, sheetId, { projectName: "Showcase" }));
  const before = print(drawn);
  expect(sheetProof(drawn, sheetId).findings).toEqual([]);
  for (const path of ["tray", "busway"]) {
    const ids = ["s1", "f1", "s2"].map((suffix) => asElementId(`g960-${path}-${suffix}`));
    const moved = apply(drawn, { type: "move_elements", ids, delta: { x: 300, y: 0 } });
    expect(print(moved)).not.toBe(before);
  }
});
