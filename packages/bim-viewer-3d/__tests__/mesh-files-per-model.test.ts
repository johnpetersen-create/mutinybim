/**
 * @jest-environment node
 *
 * The 3D view keeps each element's solids. Two models can share element objects (a copy, a model opened again), so what
 * was drawn from one model's mesh file is never handed to a model that doesn't hold the file.
 */
import { DEFAULT_SETTINGS, asRevision, meshFileBodies, meshFileOf, meshFilePartModel, type ModelState } from "@permitzip/bim-kernel";
import { modelSolids } from "../src/native-geometry";

const { bytes, info } = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const base = { version: 1, partition: { discipline: "general", level: "L1" }, provenance: null };
const definition = { typeName: "Thing", familyName: "Mesh", category: "generic_model", typeParams: [], typeValues: {}, instanceParams: [], geometry: [], symbol: [], connectors: [], source: { kind: "ifc" }, model: meshFilePartModel(info) };
const elements = {
  t1: { ...base, id: "t1", kind: "part_type", definition, source: "project" },
  p1: { ...base, id: "p1", kind: "part", typeId: "t1", mark: "P-1", values: {}, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, hostId: null },
} as unknown as ModelState["elements"];
const model = (modelId: string): ModelState => ({ modelId, revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS });

afterEach(() => meshFileBodies.clear());

it("solids drawn from one model's file aren't reused for another model with the same elements", () => {
  expect(meshFileBodies.add("m-owner", info.digest, bytes)).toBeNull();
  expect(modelSolids(model("m-owner"))).toHaveLength(1);
  expect(modelSolids(model("m-other"))).toHaveLength(0);
  expect(modelSolids(model("m-owner"))).toHaveLength(1);
});
