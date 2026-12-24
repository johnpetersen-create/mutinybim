/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { inspectNetwork, queryElements } from "../src";

it("measures the routed centreline in both agent reads, including a flex drop in elevation", () => {
  const rigid: RunSegment = {
    kind: "run_segment", id: asElementId("straight"), systemId: asElementId("air"), levelId: asElementId("L1"),
    domain: "duct", size: { shape: "round", diameter: 200 }, flow: 0, links: {}, branches: [],
    version: 1, authoredRev: {}, start: { x: 0, y: 0, z: 2000 }, end: { x: 800, y: 0, z: 2000 },
  };
  // Two 3-4-5 triangles give 1,000 mm along the path, versus 800 mm between the ends.
  const flex: RunSegment = { ...rigid, id: asElementId("flex"), flex: { path: [{ x: 400, y: 0, z: 1700 }] } };
  const model: ModelState = {
    modelId: "run-length", revision: asRevision(1), settings: DEFAULT_SETTINGS,
    elements: { straight: rigid, flex }, connections: [],
  };
  const { rows } = queryElements(model, { kinds: ["run_segment"] });
  expect(rows.find(row => row.id === "straight")?.facts.length_ft).toBe(2.62);
  expect(rows.find(row => row.id === "flex")?.facts.length_ft).toBe(3.28);
  expect(inspectNetwork(model, "flex")?.element.facts.length_ft).toBe(3.28);
});
