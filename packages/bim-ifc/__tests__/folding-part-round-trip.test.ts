/**
 * @jest-environment node
 *
 * Export a folding part at two poses and reimport the exact STEP text. The
 * reader measures each pose; the tessellated shape isn't a box, so it stays on
 * the linked model rather than coming in as the box around it. Joint and
 * closure semantics are not round-tripped.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { DEFAULT_SETTINGS, executeCommand, exampleFoldingLeaves, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { exportIfc, importIfc, readIfcSource } from "../src";

const PROJECT = { id: "3f6b2d18-9c4e-4a71-8e05-b2d7c9a1e640", name: "Folding part" };
const IMPORT = { referenceId: "folding-part-ref", sourceKey: "folding-part", sourceId: "folding-part-v1", label: "Folding part", disciplines: ["architecture"] } as const;
const IFC_TIMESTAMP = new Date(0).toISOString();
const emptyModel = (): ModelState => ({ modelId: "folding-part-readback", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function model(foldQ: number): ModelState {
  let state: ModelState = { modelId: `folding-part-${foldQ}`, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.model;
  };
  run({ type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
  run({ type: "place_part", partId: "fp-1", typeId: "leaves", partType: exampleFoldingLeaves(), levelId: "l1", position: { x: 5000, y: 3000 }, mark: "FP-1", values: { fold_q: foldQ } });
  return state;
}

describe("IFC folding-part round-trip", () => {
  afterEach(() => setPartMeshProvider(null));

  it("reads each pose of the exact flat and folded STEP exports, and keeps the part linked rather than a box", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const flatExport = exportIfc({ model: model(0), project: PROJECT, timeStamp: IFC_TIMESTAMP });
    const foldedExport = exportIfc({ model: model(0.5), project: PROJECT, timeStamp: IFC_TIMESTAMP });

    // Exercise the normal import plan on each exact serialized STEP payload.
    const flatPlan = importIfc(flatExport.text, { model: emptyModel(), ...IMPORT, collectObjectEvidence: true });
    const foldedPlan = importIfc(foldedExport.text, { model: emptyModel(), ...IMPORT, collectObjectEvidence: true });
    // A generic model here is only a box, and two leaves (flat or folded) aren't one: each stays linked, with why.
    const MESH = "its shape is a mesh, and a generic model here can only be a box, upright prism or cylinder";
    for (const plan of [flatPlan, foldedPlan]) {
      expect(plan.report.converted).toBe(0);
      expect(plan.report.classes.find((c) => c.classId === "gen.generic_model")?.linked).toEqual([{ reason: MESH, count: 1 }]);
    }

    // The reader measures every tessellation vertex into the product's world
    // bounds, while marking the mesh as not semantically decoded.
    const flatSource = readIfcSource(flatExport.text, IMPORT);
    const foldedSource = readIfcSource(foldedExport.text, IMPORT);
    const product = (source: typeof flatSource) => source.products.find((candidate) => candidate.tag === "FP-1");
    const flatPart = product(flatSource);
    const foldedPart = product(foldedSource);
    for (const pose of [flatPart, foldedPart]) {
      expect(pose?.properties?.MutinyBIM_Element?.MotionConstraint).toBe("ClosedChain");
      expect(pose?.geometry.pieces).toBeUndefined();
    }
    expect(flatPart?.geometry.unread).toBe("a mesh");
    expect(foldedPart?.geometry.unread).toBe("a mesh");
    expect(flatPart?.geometry.bounds).not.toBeNull();
    expect(foldedPart?.geometry.bounds).not.toBeNull();
    if (!flatPart?.geometry.bounds || !foldedPart?.geometry.bounds) throw new Error("the imported mesh bounds are missing");
    expect(flatPart.geometry.bounds.max.y - flatPart.geometry.bounds.min.y).toBeCloseTo(65, 1);
    expect(foldedPart.geometry.bounds.max.y - foldedPart.geometry.bounds.min.y).toBeCloseTo(901.8, 1);

    // The reader still measures each pose: the folded leaf rises in Y.
    expect(foldedPart.geometry.bounds.max.y).toBeGreaterThan(flatPart.geometry.bounds.max.y + 100);
  });
});
