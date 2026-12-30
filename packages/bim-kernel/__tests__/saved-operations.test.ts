/**
 * @jest-environment node
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  executeCommand,
  freezeElements,
  partDefinition,
  PARTS_SAVED_OPERATIONS_FEATURE,
  resolveSavedOperationSteps,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type Revision,
  type SavedOperation,
} from "../src";

const emptyModel = (modelId: string): ModelState => ({
  modelId,
  revision: 0 as Revision,
  elements: freezeElements({}),
  connections: [],
  settings: DEFAULT_SETTINGS,
});

const ALL_FEATURES = [PARTS_SAVED_OPERATIONS_FEATURE];

function apply(model: ModelState, command: Command, features: readonly string[] | null = ALL_FEATURES): ModelState {
  const run = () => executeCommand(model, command);
  const res = features ? withUpgradePolicy((f) => features.includes(f), run) : run();
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function makeFixture(): ModelState {
  let m = emptyModel("op-test");
  const unitType = partDefinition("Unit family", {
    typeName: "Standard",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 250], size: [1200, 800, 500] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1200, 800] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test-1" },
  });
  const coverType = partDefinition("Removable cover", {
    typeName: "Panel",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 30], size: [900, 900, 60] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [900, 900] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test-1" },
  });
  m = apply(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = apply(m, {
    type: "place_part",
    partId: "unit-1",
    typeId: "unit-type",
    partType: unitType,
    levelId: "L1",
    position: { x: 1000, y: 2000 },
    offsetMm: 3000,
    rotationDeg: 90,
    mark: "U-1",
  });
  m = apply(m, {
    type: "place_part",
    partId: "cover-1",
    typeId: "cover-type",
    partType: coverType,
    levelId: "L1",
    position: { x: 1000, y: 3200 },
    offsetMm: 2400,
    mark: "C-1",
  });
  return m;
}

const sampleOp: SavedOperation = {
  id: "op-remove-core",
  name: "Remove core assembly from U-1",
  payload: { lengthMm: 500, widthMm: 500, heightMm: 400, startOffsetMm: [0, 0, 250] },
  steps: [
    { label: "Pull straight out", deltaMm: [1200, 0, 0] },
    { label: "Slide sideways", deltaMm: [0, 2000, 0] },
    { label: "Lower through access", deltaMm: [0, 0, -1400], removedElementIds: ["cover-1"] },
  ],
  destination: { kind: "element", elementId: "cover-1" },
};

describe("saved operations kernel primitive", () => {
  it("saves, updates, and removes a saved operation on a placed part", () => {
    let m = makeFixture();
    m = apply(m, { type: "set_saved_operation", partId: "unit-1", operation: sampleOp });
    const part1 = m.elements[asElementId("unit-1")] as PartInstance;
    expect(part1.savedOperations).toEqual([sampleOp]);

    // Update by matching id preserves slot rather than duplicating.
    const updated: SavedOperation = { ...sampleOp, name: "Updated core removal" };
    m = apply(m, { type: "set_saved_operation", partId: "unit-1", operation: updated });
    const part2 = m.elements[asElementId("unit-1")] as PartInstance;
    expect(part2.savedOperations).toHaveLength(1);
    expect(part2.savedOperations?.[0]?.name).toBe("Updated core removal");

    // Remove drops the field cleanly when empty.
    m = apply(m, { type: "remove_saved_operation", partId: "unit-1", operationId: sampleOp.id });
    const part3 = m.elements[asElementId("unit-1")] as PartInstance;
    expect(part3.savedOperations).toBeUndefined();
  });

  it("refuses writes when connected peers do not advertise parts:saved_operations", () => {
    const m = makeFixture();
    expect(() => apply(m, { type: "set_saved_operation", partId: "unit-1", operation: sampleOp }, [])).toThrow(/model version/i);
  });

  it("refuses self-referencing removed or destination element ids", () => {
    const m = makeFixture();
    const selfRef: SavedOperation = {
      ...sampleOp,
      steps: [{ deltaMm: [500, 0, 0], removedElementIds: ["unit-1"] }],
    };
    expect(() => apply(m, { type: "set_saved_operation", partId: "unit-1", operation: selfRef })).toThrow(/own subject/i);
  });

  it("resolves rotated local-frame steps and world-frame steps deterministically", () => {
    const m = makeFixture();
    const part = m.elements[asElementId("unit-1")] as PartInstance;
    // part is at (1000, 2000), offsetMm=3000, rotationDeg=90 (+local X points +world Y, +local Y points -world X).
    const res = resolveSavedOperationSteps(m, part, sampleOp);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.steps).toHaveLength(3);
    // Start center: (1000, 2000, 3250)
    expect(res.startCenterMm[0]).toBeCloseTo(1000, 6);
    expect(res.startCenterMm[1]).toBeCloseTo(2000, 6);
    expect(res.startCenterMm[2]).toBeCloseTo(3250, 6);
    // Step 1: local [+1200, 0, 0] rotated 90 deg -> world [0, +1200, 0]
    expect(res.steps[0]!.endCenterMm[0]).toBeCloseTo(1000, 6);
    expect(res.steps[0]!.endCenterMm[1]).toBeCloseTo(3200, 6);
    expect(res.steps[0]!.endCenterMm[2]).toBeCloseTo(3250, 6);
    // Step 2: local [0, +2000, 0] rotated 90 deg -> world [-2000, 0, 0]
    expect(res.steps[1]!.endCenterMm[0]).toBeCloseTo(-1000, 6);
    expect(res.steps[1]!.endCenterMm[1]).toBeCloseTo(3200, 6);
    expect(res.steps[1]!.endCenterMm[2]).toBeCloseTo(3250, 6);
    // Step 3: [0, 0, -1400]
    expect(res.steps[2]!.endCenterMm[2]).toBeCloseTo(1850, 6);
  });

  it("strips savedOperations when copying a part", () => {
    let m = makeFixture();
    m = apply(m, { type: "set_saved_operation", partId: "unit-1", operation: sampleOp });
    m = apply(m, { type: "copy_elements", ids: ["unit-1"], newIds: ["unit-2"], delta: { x: 5000, y: 0 } });
    const copied = m.elements[asElementId("unit-2")] as PartInstance;
    expect(copied.savedOperations).toBeUndefined();
  });
});
