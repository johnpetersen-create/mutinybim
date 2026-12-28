/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, exampleFloorDrain, partGeometryReady, setPartMeshProvider, type ModelState, type PartTypeElement, type Revision } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";

const mockLoad = jest.fn();
jest.mock("@permitzip/bim-geometry", () => ({ ...jest.requireActual("@permitzip/bim-geometry"), loadManifoldEngine: () => mockLoad() }));
import { partGeometryForChecks } from "../src/contracts/bim/part-geometry";

const empty: ModelState = { modelId: "checks", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const modeled: ModelState = { ...empty, elements: { drain: { id: "drain", kind: "part_type", definition: exampleFloorDrain() } as unknown as PartTypeElement } };

beforeEach(() => { mockLoad.mockReset(); setPartMeshProvider(null); });
afterAll(() => setPartMeshProvider(null));

it("loads the solid engine before the checks of a model with modeled parts, and only then", async () => {
  mockLoad.mockImplementation(nodeManifoldEngine);
  await partGeometryForChecks(empty);
  expect(mockLoad).not.toHaveBeenCalled();
  await partGeometryForChecks(modeled);
  expect(partGeometryReady()).toBe(true);
  await partGeometryForChecks(modeled);
  expect(mockLoad).toHaveBeenCalledTimes(1);
});

it("lets the checks run when the engine can't load", async () => {
  const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
  mockLoad.mockRejectedValue(new Error("no WebAssembly here"));
  await expect(partGeometryForChecks(modeled)).resolves.toBeUndefined();
  expect(partGeometryReady()).toBe(false);
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});
