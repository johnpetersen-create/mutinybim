/**
 * @jest-environment node
 *
 * Proves all 4 scenarios of issue #3739 plus a second-discipline reuse test:
 * 1. Save 3-step sequence (pull out -> slide sideways past beam -> lower through hatch); verify clear.
 * 2. Make an unrelated edit; then add a pipe halfway along step 2 (endpoints clear) -> automatic live warning identifying HP-1, step 2, and the pipe.
 * 3. Reroute/move the pipe just outside the swept path -> warning clears automatically without re-recording.
 * 4. Delete the referenced hatch or make required geometry unavailable -> reports unchecked (never stale clear).
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  executeCommand,
  freezeElements,
  partDefinition,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type SavedOperation,
} from "@permitzip/bim-kernel";

const emptyModel = (modelId: string): ModelState => ({
  modelId,
  revision: 0 as Revision,
  elements: freezeElements({}),
  connections: [],
  settings: DEFAULT_SETTINGS,
});
import {
  DEFAULT_LINT_CONFIG,
  evaluateModelSavedOperations,
  LintEngine,
  SAVED_OPERATION_RULE,
} from "../src";

function step(model: ModelState, command: Command): { next: ModelState; touched: readonly string[] } {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  const touched = [...new Set([...res.changedIds.map(String), ...res.removedIds.map(String)])];
  return { next: res.model, touched };
}

function boxType(family: string, typeName: string, lengthMm: number, widthMm: number, heightMm: number) {
  return partDefinition(family, {
    typeName,
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, heightMm / 2], size: [lengthMm, widthMm, heightMm] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [lengthMm, widthMm] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test-3739" },
  });
}

function buildCeilingFanModel(): { model: ModelState; op: SavedOperation } {
  let m = emptyModel("issue-3739-demo");
  m = step(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }).next;
  // HP-1 sits at (0, 0), offset 3000 mm (above ceiling), size 1200 x 800 x 500 mm.
  m = step(m, {
    type: "place_part",
    partId: "hp-1",
    typeId: "hp-type",
    partType: boxType("Heat pump", "Above-ceiling unit", 1200, 800, 500),
    levelId: "L1",
    position: { x: 0, y: 0 },
    offsetMm: 3000,
    mark: "HP-1",
  }).next;
  // A structural beam sits beside the sideways step (x = 1800, y = 1200), clear of the x=1200 swept corridor (x in [950, 1450]).
  m = step(m, {
    type: "place_part",
    partId: "beam-side",
    typeId: "beam-side-type",
    partType: boxType("Structure", "Beam beside route", 300, 2000, 400),
    levelId: "L1",
    position: { x: 1850, y: 1200 },
    offsetMm: 3050,
    mark: "B-1",
  }).next;
  // Removable ceiling hatch directly under the end of step 2: (1200, 2400), z = 2400..2460.
  m = step(m, {
    type: "place_part",
    partId: "hatch-1",
    typeId: "hatch-type",
    partType: boxType("Ceiling access", "Removable hatch", 900, 900, 60),
    levelId: "L1",
    position: { x: 1200, y: 2400 },
    offsetMm: 2400,
    mark: "HATCH-1",
  }).next;

  // Fan payload: 500 x 500 x 400 mm starting at HP-1 center (0, 0, 3250).
  // Step 1: pull straight out +X 1200 mm -> (1200, 0, 3250).
  // Step 2: slide sideways +Y 2400 mm -> (1200, 2400, 3250).
  // Step 3: lower -Z 1400 mm through hatch-1 -> (1200, 2400, 1850).
  const op: SavedOperation = {
    id: "replace-fan-hp-1",
    name: "Replace the fan in HP-1",
    payload: { lengthMm: 500, widthMm: 500, heightMm: 400, startOffsetMm: [0, 0, 250] },
    steps: [
      { label: "Pull straight out", deltaMm: [1200, 0, 0] },
      { label: "Slide sideways past beam", deltaMm: [0, 2400, 0] },
      { label: "Lower through hatch", deltaMm: [0, 0, -1400], removedElementIds: ["hatch-1"] },
    ],
    destination: { kind: "element", elementId: "hatch-1" },
  };
  m = step(m, { type: "set_saved_operation", partId: "hp-1", operation: op }).next;
  return { model: m, op };
}

function runScopedLint(engine: LintEngine, before: ModelState, after: ModelState, touched: readonly string[]) {
  const beforeObstacles: ReturnType<LintEngine["boxesIn"]> = [];
  const afterObstacles: ReturnType<LintEngine["boxesIn"]> = [];
  const beforeBoxes = engine.boxesIn(before, touched, beforeObstacles);
  engine.advance(after, touched);
  const afterBoxes = engine.boxesIn(after, touched, afterObstacles);
  const baseScope = engine.scopeFor(touched, beforeBoxes, afterBoxes, 3000);
  const scope = {
    ...baseScope,
    obstacleEditBoxes: [...beforeObstacles, ...afterObstacles],
  };
  return engine.run(scope, { config: DEFAULT_LINT_CONFIG, previous: before });
}

describe("saved operations swept-volume check and live lint rule (#3739)", () => {
  it("proves all 4 scenarios: clear -> mid-step-2 pipe blocks -> reroute clears -> deleted hatch reports unchecked", () => {
    // 1. Save the 3-step sequence and verify the route is clear.
    const { model: m1 } = buildCeilingFanModel();
    const eval1 = evaluateModelSavedOperations(m1);
    expect(eval1).toHaveLength(1);
    expect(eval1[0]).toMatchObject({
      partId: "hp-1",
      operationId: "replace-fan-hp-1",
      status: "clear",
      blockedStepNumber: null,
      blockers: [],
      uncheckedReasons: [],
    });

    const engine = new LintEngine();
    engine.build(m1);
    expect(engine.availability({ ...DEFAULT_LINT_CONFIG, ruleset: "issue" })).toContainEqual(
      expect.objectContaining({ rule: SAVED_OPERATION_RULE, available: true }),
    );
    const full1 = engine.run({ box: null, documents: [], changed: [], all: true }, { config: DEFAULT_LINT_CONFIG });
    expect(full1.filter((f) => f.rule === SAVED_OPERATION_RULE)).toEqual([]);

    // 2a. Make an unrelated edit far away (10 m away) -> still clear!
    const unrelated = step(m1, {
      type: "place_part",
      partId: "far-cabinet",
      typeId: "far-type",
      partType: boxType("Unrelated", "Far box", 400, 400, 400),
      levelId: "L1",
      position: { x: 10_000, y: 10_000 },
      offsetMm: 0,
      mark: "FAR-1",
    });
    const findingsUnrelated = runScopedLint(engine, m1, unrelated.next, unrelated.touched);
    expect(findingsUnrelated.filter((f) => f.rule === SAVED_OPERATION_RULE)).toEqual([]);

    // 2b. Add a pipe halfway along step 2 (at y = 1200, z = 3250, crossing x = 600..1600).
    // Note: step 2 starts at (1200, 0, 3250) [y in -250..250] and ends at (1200, 2400, 3250) [y in 2150..2650].
    // The pipe at y = 1200 misses HP-1, misses step 1, misses BOTH endpoints of step 2, and misses the hatch!
    const pipeRes = step(unrelated.next, {
      type: "route_run",
      idPrefix: "pipe-blocker",
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
      domain: "pipe",
      levelId: "L1",
      size: { shape: "pipe", nominalMm: 4 * 25.4, material: "steel" },
      elevationMm: 3250,
      points: [{ x: 600, y: 1200 }, { x: 1600, y: 1200 }],
    });
    const pipeId = pipeRes.touched.find((id) => pipeRes.next.elements[asElementId(id)]?.kind === "run_segment")!;

    // Scoped live edit recheck MUST catch HP-1 even though the pipe is > 1.2 m away from HP-1!
    const findingsBlocked = runScopedLint(engine, unrelated.next, pipeRes.next, pipeRes.touched);
    const opFindings = findingsBlocked.filter((f) => f.rule === SAVED_OPERATION_RULE);
    expect(opFindings).toHaveLength(1);
    expect(opFindings[0]?.severity).toBe("warning");
    expect(opFindings[0]?.elementIds).toEqual(expect.arrayContaining(["hp-1", pipeId]));
    expect(opFindings[0]?.message).toMatch(/HP-1/);
    expect(opFindings[0]?.message).toMatch(/step 2/i);

    const eval2 = evaluateModelSavedOperations(pipeRes.next)[0]!;
    expect(eval2.status).toBe("blocked");
    expect(eval2.blockedStepNumber).toBe(2);
    expect(eval2.steps[0]?.status).toBe("clear");
    expect(eval2.steps[1]?.status).toBe("blocked");
    expect(eval2.steps[1]?.blockers[0]?.elementId).toBe(pipeId);
    // Contact happens around y = 1200 (middle of 2400 mm step 2): ~900..1500 mm
    expect(eval2.steps[1]!.blockers[0]!.enterMm).toBeGreaterThan(800);
    expect(eval2.steps[1]!.blockers[0]!.exitMm).toBeLessThan(1600);

    // 3. Reroute/move the pipe just outside the swept volume (raise it 350 mm above fan top 3450 mm -> z = 3600 mm).
    const movedPipe = step(pipeRes.next, {
      type: "drag_run",
      elementId: pipeId,
      delta: { x: 0, y: 0, z: 350 },
    });
    const findingsCleared = runScopedLint(engine, pipeRes.next, movedPipe.next, movedPipe.touched);
    expect(findingsCleared.filter((f) => f.rule === SAVED_OPERATION_RULE)).toEqual([]);
    expect(evaluateModelSavedOperations(movedPipe.next)[0]?.status).toBe("clear");

    // 4a. Delete the referenced hatch -> MUST report unchecked, NEVER stale clear!
    const deletedHatch = step(movedPipe.next, {
      type: "delete_elements",
      ids: ["hatch-1"],
      policy: "disconnect",
    });
    const findingsDeleted = runScopedLint(engine, movedPipe.next, deletedHatch.next, deletedHatch.touched);
    const uncheckedFindings = findingsDeleted.filter((f) => f.rule === SAVED_OPERATION_RULE);
    expect(uncheckedFindings).toHaveLength(1);
    expect(uncheckedFindings[0]?.message).toMatch(/could not be checked/i);
    expect(uncheckedFindings[0]?.message).toMatch(/hatch-1/);

    const eval4 = evaluateModelSavedOperations(deletedHatch.next)[0]!;
    expect(eval4.status).toBe("unchecked");
    expect(eval4.missingElementIds).toContain("hatch-1");
  });

  it("reports unchecked when subject geometry is unavailable (never assumes clear)", () => {
    const { model } = buildCeilingFanModel();
    // Corrupt the model snapshot by removing the part's type definition so geometry cannot be resolved.
    const brokenElements = { ...model.elements };
    delete brokenElements[asElementId("hp-type")];
    const opWithoutExplicitStart: SavedOperation = {
      id: "derived-body-op",
      name: "Remove whole unit HP-1",
      steps: [{ label: "Slide out", deltaMm: [1000, 0, 0] }],
    };
    const hp = brokenElements[asElementId("hp-1")];
    if (hp?.kind === "part") {
      brokenElements[asElementId("hp-1")] = { ...hp, savedOperations: [opWithoutExplicitStart] };
    }
    const brokenModel: ModelState = { ...model, elements: brokenElements };
    const [result] = evaluateModelSavedOperations(brokenModel);
    expect(result?.status).toBe("unchecked");
    expect(result?.uncheckedReasons[0]).toMatch(/geometry|unavailable/i);
  });

  it("reuses the exact same primitive for a second trade: bringing a transformer into a room", () => {
    let m = emptyModel("transformer-demo");
    m = step(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }).next;
    m = step(m, {
      type: "place_part",
      partId: "xfmr-1",
      typeId: "xfmr-type",
      partType: boxType("Electrical", "Dry-type transformer", 900, 700, 1200),
      levelId: "L1",
      position: { x: 0, y: 0 },
      offsetMm: 0,
      mark: "T-1",
    }).next;
    m = step(m, {
      type: "set_saved_operation",
      partId: "xfmr-1",
      operation: {
        id: "roll-transformer-out",
        name: "Roll transformer T-1 out to corridor",
        steps: [
          { label: "Roll forward", deltaMm: [2500, 0, 0] },
          { label: "Turn into corridor", deltaMm: [0, 3000, 0] },
        ],
      },
    }).next;
    expect(evaluateModelSavedOperations(m)[0]?.status).toBe("clear");

    // Place a column halfway down the corridor move (step 2).
    const blocked = step(m, {
      type: "place_part",
      partId: "col-blocker",
      typeId: "col-type",
      partType: boxType("Structure", "Post", 300, 300, 3000),
      levelId: "L1",
      position: { x: 2500, y: 1500 },
      offsetMm: 0,
      mark: "COL-1",
    }).next;
    const res = evaluateModelSavedOperations(blocked)[0]!;
    expect(res.status).toBe("blocked");
    expect(res.blockedStepNumber).toBe(2);
    expect(res.blockers[0]?.elementId).toBe("col-blocker");
  });
});

it("uses the actual diagonal door width for a saved operation", () => {
  let model = emptyModel("diagonal-door");
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: -2000, y: -2000 }, end: { x: 2000, y: 2000 } } },
    { type: "create_hosted", elementId: "door", hostId: "wall", kind: "opening", openingType: "door", s: 2828.427,
      side: 1, mark: "D1", size: { widthMm: 800, heightMm: 2100 } },
    { type: "place_part", partId: "cart", typeId: "cart-box", levelId: "L1", partType: boxType("Cart", "Box", 200, 200, 200),
      position: { x: 1200, y: -1200 }, offsetMm: 900 },
  ];
  for (const cmd of commands) model = step(model, cmd).next;
  const crossing = (size: number) => {
    const placed = step(model, { type: "set_saved_operation", partId: "cart", operation: {
      id: "cross", name: "Cross the wall", payload: { lengthMm: size, widthMm: size, heightMm: 200 },
      steps: [{ deltaMm: [-2400, 2400, 0], removedElementIds: ["door"] }],
    } }).next;
    return evaluateModelSavedOperations(placed)[0];
  };
  // Along the wall, the 500 mm square spans 707 mm and the 640 mm square spans 905 mm.
  // The opening is 800 mm wide. Projecting its world box back along the wall incorrectly gives 1000 mm.
  expect(crossing(500)?.status).toBe("clear");
  expect(crossing(640)?.status).toBe("blocked");
  expect(crossing(640)?.blockers.map((hit) => hit.elementId)).toContain("wall");
});

it("checks protruding sectional door tracks during a saved operation", () => {
  let model = emptyModel("track-crossing");
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element_type", typeId: "high-lift", name: "Synthetic high lift", classId: "arch.sectional_door", forKinds: ["opening"], values: {
      "architecture.sectional_section_count": 6, "architecture.keep_out_headroom_mm": 900, "architecture.keep_out_backroom_mm": 2400,
    } },
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 5000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12000, y: 0 } } },
    { type: "create_hosted", elementId: "sectional", kind: "opening", openingType: "door", hostId: "wall", mark: "OH-1", s: 3000,
      side: 1, typeId: "high-lift", size: { widthMm: 3000, heightMm: 2400 } },
    { type: "set_element_class", elementIds: ["sectional"], classId: "arch.sectional_door" },
    { type: "place_part", partId: "cart", typeId: "cart-box", levelId: "L1", partType: boxType("Cart", "Box", 200, 200, 300),
      position: { x: 500, y: 1400 }, offsetMm: 2850 },
    { type: "set_saved_operation", partId: "cart", operation: { id: "across", name: "Across the rail", steps: [{ deltaMm: [2000, 0, 0] }] } },
  ];
  for (const cmd of commands) model = step(model, cmd).next;
  const result = evaluateModelSavedOperations(model)[0];
  expect(result?.status).toBe("blocked");
  expect(result?.blockers.map((hit) => hit.elementId)).toContain("sectional");
});

it("does not report a diagonal saved operation clear just because its bounds cover the hatch", () => {
  const { model, op } = buildCeilingFanModel();
  // The payload first reaches the hatch top after x = 2100, beyond the hatch's far edge at x = 1650.
  // The x/y and z ranges overlap independently. No instant along the move reaches the hatch.
  const changed = step(model, { type: "set_saved_operation", partId: "hp-1", operation: {
    ...op, steps: [{ deltaMm: [5000, 5000, -1400], removedElementIds: ["hatch-1", "beam-side"] }],
  } }).next;
  const result = evaluateModelSavedOperations(changed)[0];
  expect(result?.status).toBe("blocked");
  expect(result?.blockedStepNumber).toBe(1);
  expect(result?.steps[0]?.status).toBe("blocked");
  expect(result?.blockers[0]?.elementId).toBe("hatch-1");
});

it("ignores a saved operation whose final position just reaches the intrusion threshold", () => {
  const { model, op } = buildCeilingFanModel();
  // The beam begins at x = 1700. At y = 1200 the payload has a 250 mm half width.
  const travel = (distance: number) => {
    const changed = step(model, { type: "set_saved_operation", partId: "hp-1", operation: {
      name: op.name, id: op.id, payload: { lengthMm: 500, widthMm: 500, heightMm: 400, startOffsetMm: [0, 0, 250] }, steps: [{ deltaMm: [0, 1200, 0] }, { deltaMm: [distance, 0, 0] }],
    } }).next;
    return evaluateModelSavedOperations(changed, { toleranceMm: 1 })[0]?.status;
  };
  expect(travel(1450)).toBe("clear");
  expect(travel(1451)).toBe("clear");
  expect(travel(1452)).toBe("blocked");
});
