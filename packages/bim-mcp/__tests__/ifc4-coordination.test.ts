/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { serverProtocol } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, layoutBasisOf, layoutPointToSite, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { danglingReferences, entityCounts, exportIfc4Architecture, readStep } from "@permitzip/bim-ifc";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { ifc4ServiceNote, ifc4ServiceStudy } from "../../bim-first-party/src/seed/showcase";
import example from "../../bim-script/examples/ifc-interchange-services-site";
import { exportScriptRequests } from "../src/scripts/export-files";

beforeAll(() => { installFirstPartyAddOns(); });
const project = { id: "b4e0f1eb-b221-42a9-acf5-598c2db82581", name: "Service study" };
const options = { project, timeStamp: "2026-12-01T00:00:00" };

it("checks the G-938 duct and survey control against the IFC4 file at two heights away from the base", () => {
  const model = withUpgradePolicy(() => true, ifc4ServiceStudy);
  const frame = layoutBasisOf(model);
  if ("problem" in frame) throw new Error(frame.problem);
  const file = readStep(exportIfc4Architecture({ model, ...options }).text);
  expect(entityCounts(file)).toMatchObject({ IFCDUCTSEGMENT: 1, IFCDISTRIBUTIONPORT: 2, IFCMAPCONVERSION: 1 });
  const map = [...file.entities.values()].find((row) => row.type === "IFCMAPCONVERSION");
  const value = (i: number) => {
    const arg = map?.args[i];
    if (arg?.kind !== "number") throw new Error("Missing coordinate");
    return arg.value;
  };
  for (const p of [{ x: 0, y: 0, z: 4200 }, { x: 10000, y: 12000, z: -1000 }]) {
    const expected = layoutPointToSite(frame.basis, p);
    expect(value(2) + value(7) * (value(5) * p.x - value(6) * p.y)).toBeCloseTo(expected.easting, 8);
    expect(value(3) + value(7) * (value(6) * p.x + value(5) * p.y)).toBeCloseTo(expected.northing, 8);
    expect(value(4) + value(7) * p.z).toBeCloseTo(expected.elevation, 8);
  }
  const note = JSON.stringify(ifc4ServiceNote(model));
  expect(note).toContain("124.000 / 454.000 / 10.700");
  expect(note).toContain("124.000 / 456.400 / 10.700");
});

it("persists the service example as IFC4, including a level TIN, and refuses non-unit survey scale before saving", async () => {
  let model: ModelState = { modelId: "service-site", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "service-example" });
  if (out.kind !== "edits" || !out.exports) throw new Error("Missing IFC request");
  expect(out.exports).toMatchObject([{ target: "ifc", schema: "IFC4", scope: { kind: "model" } }]);
  for (const command of out.batches.flatMap((b) => b.commands)) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const files: string[] = [];
  const persist = async ({ bytes }: { bytes: Uint8Array }) => { files.push(new TextDecoder().decode(bytes)); };
  await exportScriptRequests(model, out.exports, { ...options, persist });
  const file = readStep(files[0]!);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(entityCounts(file)).toMatchObject({ IFCDUCTSEGMENT: 3, IFCPIPESEGMENT: 3, IFCGEOGRAPHICELEMENT: 1, IFCRELCONNECTSPORTS: 6 });
  expect(danglingReferences(file)).toEqual([]);
  const pad: ModelState = JSON.parse(JSON.stringify(model));
  const tin = Object.values(pad.elements).find((e) => String(e.kind) === "civil.grading_surface");
  const points: unknown = tin && Reflect.get(tin, "points");
  if (!Array.isArray(points) || !points.length) throw new Error("Missing TIN");
  for (const vertex of points) Reflect.set(vertex, "elevation", 1);
  await exportScriptRequests(pad, out.exports, { ...options, persist });
  expect(entityCounts(readStep(files[1]!)).IFCTRIANGULATEDFACESET).toEqual(entityCounts(file).IFCTRIANGULATEDFACESET);
  const site = model.elements.site;
  if (site?.kind !== "site" || !site.crs) throw new Error("Missing CRS");
  const scaled = { ...model, elements: { ...model.elements, site: { ...site, crs: { ...site.crs, gridScaleFactor: 0.9998 } } } };
  await expect(exportScriptRequests(scaled, out.exports, { ...options, persist })).rejects.toThrow(/horizontal grid scale/);
  expect(files).toHaveLength(2);
});

it("rejects a bounded IFC4 selection in the script before export", async () => {
  const model = withUpgradePolicy(() => true, ifc4ServiceStudy);
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", scope: { elements: ["g938-air-s1"] } });
  } });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "service-selection" })).rejects.toThrow(/whole model/);
});
