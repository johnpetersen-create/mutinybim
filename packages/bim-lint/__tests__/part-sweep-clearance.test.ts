/** @jest-environment node */
import { MeshCache } from "@permitzip/bim-geometry";
import { builtinPartType, exampleFoldingLeaves, partClearances, partMesh, partSweep, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type Dim, type PartJoint, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { necEdition } from "@permitzip/bim-calc";
import { dedicatedSpaceZone } from "@permitzip/bim-pack-electrical";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { rect, resolved } from "../../bim-kernel/__tests__/part-mechanism-fixtures";
import { blockFinding, LintEngine, lintEdit, type LinkedModelIndex, type LintConfig } from "../src";
import { clearanceRules } from "../src/rules/packs/spatial";
import { config, FT, Model, rulesFired, SUPPLY } from "./fixtures";

const origin = { x: 0, y: 0, z: 0 };
const sweep = { param: "q", from: 0, to: 1, steps: 1 };
const block = (end: Dim = 100) => ({
  kind: "extrude" as const, id: "solid", name: "Solid", operation: "join" as const, profile: "outline", start: 0, end,
});
const slide = (value: Dim) => ({
  kind: "prismatic" as const, id: "slide", name: "Slide", parent: "ground", child: "block",
  axis: { at: origin, along: "y" as const }, value, limits: { min: 0, max: 400 },
});

function part(overrides: Partial<PartModel3> = {}): PartTypeDefinition {
  return {
    ...exampleFoldingLeaves(), familyName: "Block", typeName: "100 x 40", typeParams: [], typeValues: {},
    instanceParams: [{ name: "q", label: "Travel", kind: "number", min: 0, max: 1, default: 0 }],
    positions: [
      { id: "parked", name: "Parked", role: "closed", values: { q: 0 }, envelopes: [] },
      { id: "travel", name: "Block travel", role: "travel", sweep, envelopes: [] },
    ],
    model: {
      schema: 3, id: "block_model", referencePlanes: [], sketches: [rect("foot", "base", 0, 0, 100, 40)],
      profiles: [{ id: "outline", name: "Outline", sketch: "foot", outer: { edges: ["foot_rect"] } }],
      features: [block()], bodies: [{ id: "block", name: "Block", features: ["solid"] }],
      joints: [slide({ param: "q", scale: 10 })], closures: [], symbols: [], types: [], planDisplay: "model", ...overrides,
    },
  };
}

async function meshHost() {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
}
afterEach(() => setPartMeshProvider(null));

function placed(def: PartTypeDefinition, q: number, transform: { mount?: "on_side"; rotationDeg?: number } = {}) {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "b", typeId: "t", levelId: "lvl-1", partType: def,
    position: { x: 0, y: 0 }, mark: "B", ...transform, values: { q },
  }));
  return m;
}

function straightPath(dx: number, dz = 1000) {
  return part({
    referencePlanes: [{ id: "xz", name: "XZ", axis: "y", offset: 0 }],
    sketches: [rect("foot", "base", 0, 0, 100, 40), {
      id: "path", name: "Path", plane: "xz", points: [{ id: "a", u: 0, v: 0 }, { id: "b", u: dx, v: dz }],
      entities: [{ kind: "line", id: "edge", a: "a", b: "b" }], constraints: [],
    }],
    features: [{ kind: "sweep", id: "solid", name: "Solid", operation: "join", profile: "outline", path: { sketch: "path", edges: ["edge"] } }],
  });
}

it.each([[0, 1000], [40, 1000], [40, -1000]])("encloses the emitted extrusion for a path to (%i, %i)", async (dx, dz) => {
  const def = straightPath(dx, dz);
  expect(partTypeIssues(def)).toEqual([]);
  const analytic = partSweep(def, {}, sweep);
  await meshHost();
  const represented = partSweep(def, {}, sweep);
  const mesh = partMesh(def, { q: 0.5 });
  for (const run of [analytic, represented]) {
    if ("refusedAt" in run) throw Error(run.why);
    expect(run.uncertified).toBeUndefined();
    expect(run.bounds.min[2]).toBeLessThanOrEqual(mesh.bounds.min[2]);
    expect(run.bounds.max[2]).toBeGreaterThanOrEqual(mesh.bounds.max[2]);
  }
});

it("encloses a fixed oblique rail in the finite reach of an uncertain slider", async () => {
  const def = straightPath(40);
  const model = def.model;
  if (!model || !("schema" in model) || model.schema !== 3) throw Error("expected a mechanism");
  const railAndTab = part({
    ...model, features: [...model.features, { ...block(), id: "tab" }],
    bodies: [{ id: "block", name: "Tab", features: ["tab"] }],
    joints: [{ ...slide({ formula: "4 * q * (1 - q)" }), limits: { min: 0, max: 1 } }],
  });
  expect(partTypeIssues(railAndTab)).toEqual([]);
  const analytic = partSweep(railAndTab, {}, sweep);
  await meshHost();
  const represented = partSweep(railAndTab, {}, sweep);
  const top = partMesh(railAndTab, { q: 0.5 }).bounds.max[2];
  for (const run of [analytic, represented]) {
    if ("refusedAt" in run) throw Error(run.why);
    expect(run.uncertified).toBeDefined();
    expect(run.reach?.max[2]).toBeGreaterThanOrEqual(top);
  }
});

it.each([false, true])("keeps the tested poses without promising a bound on changing solids (provider %s)", async (provider) => {
  if (provider) await meshHost();
  const linear = { ...part({ joints: [], features: [block({ formula: "100 + 80 * q" })] }), positions: [] };
  const nonlinear = { ...part({ joints: [], features: [block({ formula: "100 + 80 * q * (1 - q)" })] }), positions: [] };
  const nonlinearSlide = { ...part({
    joints: [{ ...slide({ formula: "4 * q * (1 - q)" }), limits: { min: 0, max: 1 } }],
    features: [block({ formula: "100 + 4000 * q * (1 - q)" })],
  }), positions: [] };
  for (const def of [linear, nonlinear, nonlinearSlide]) {
    expect(partTypeIssues(def)).toEqual([]);
    const run = partSweep(def, {}, sweep);
    if ("refusedAt" in run) throw Error(run.why);
    expect(run.states.map((state) => state.value)).toEqual([0, 1]);
    expect(run.uncertified).toMatch(/changes a body's drawn shape/);
    expect(run.reach).toBeUndefined();
    const mid = resolved(def, { q: 0.5 }).featureBounds[0]!.max[2];
    expect(mid).toBeGreaterThan(100);
    if (def !== linear) expect(run.bounds.max[2]).toBeLessThan(mid);
  }
});

function moving(joint: PartJoint = slide({ formula: "1600 * q * (1 - q)" }), steps = 1) {
  const def = part({ joints: [joint] });
  return { ...def, positions: def.positions?.map((p) => p.sweep ? { ...p, sweep: { ...p.sweep, steps } } : p) };
}

function probe(m: Model, y: number, x: readonly [number, number] = [-100, 200]) {
  m.duct("probe", SUPPLY, [[x[0] / FT, y / FT], [x[1] / FT, y / FT]], 50 / FT, { shape: "rect", width: 30, height: 30 });
  return rulesFired(m.head, [], { tolerance_in: 0 });
}

const clearance = (messages: ReturnType<typeof rulesFired>) => messages.get("clearance-intrusion") ?? [];

describe.each([false, true])("swept clearance (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it("reports possible contact outside the tested box using proven reach", () => {
    const m = placed(moving(), 0);
    const el = m.head.elements.b;
    if (el?.kind !== "part") throw Error("expected a placed part");
    const zone = partClearances(m.head, el).find((z) => z.id === "travel.swept");
    expect(zone?.max[1]).toBeCloseTo(40, 4);
    expect(zone?.reach?.max[1]).toBeGreaterThan(420);
    const messages = probe(m, 420);
    expect(clearance(messages)).toEqual([expect.stringMatching(/possible contact during uncertified travel/i)]);
    expect(messages.get("clash-hard") ?? []).toEqual([]);
  });

  it("reports a witnessed midpoint hit and qualifies the rest of the uncertified travel", () => {
    const messages = probe(placed(moving(undefined, 2), 0), 420);
    expect(clearance(messages)).toEqual([expect.stringMatching(/tested pose q = 0\.5.*uncertified.*into B's block travel/i)]);
    expect(messages.get("clash-hard") ?? []).toEqual([]);
    if (provider) expect(probe(placed(moving(), 0.5), 420).get("clash-hard")?.length).toBeGreaterThan(0);
  });

  it("reports a witnessed endpoint hit as belonging to a tested pose", () => {
    const hits = clearance(probe(placed(moving(), 0), 20));
    expect(hits).toEqual([expect.stringMatching(/tested pose q = 0.*uncertified.*into B's block travel/i)]);
  });

  it("keeps a tested box hit possible when the duct passes between two solids", () => {
    const def = moving();
    const model = def.model;
    if (!model || !("schema" in model) || model.schema !== 3) throw Error("expected a mechanism");
    const gap = part({
      ...model,
      sketches: [...model.sketches, rect("other", "base", 300, 0, 400, 40)],
      profiles: [...model.profiles, { id: "other", name: "Other", sketch: "other", outer: { edges: ["other_rect"] } }],
      features: [...model.features, { ...block(), id: "other", profile: "other" }],
    });
    const hits = clearance(probe(placed(gap, 0), 20, [115, 285]));
    expect(hits).toEqual([expect.stringMatching(/possible contact during uncertified travel/i)]);
  });

  it("treats an overlap with a certified enclosure's sampling padding as possible", () => {
    const def = moving(slide({ param: "q", scale: 10 }));
    const result = partSweep(def, {}, sweep);
    if ("refusedAt" in result) throw Error(result.why);
    expect(result.uncertified).toBeUndefined();
    expect(result.bounds.max[1]).toBeGreaterThan(52);
    expect(clearance(probe(placed(def, 0), 67))).toEqual([expect.stringMatching(/possible contact during travel/i)]);
  });

  it("is clear beyond the certified enclosure and beyond proven reach", () => {
    expect(clearance(probe(placed(moving(slide({ param: "q", scale: 10 })), 0), 420))).toEqual([]);
    expect(clearance(probe(placed(moving(), 0), 900))).toEqual([]);
  });

  it("reports incomplete coverage when no finite reach is proved and there are no candidates", () => {
    const joint = slide({ formula: "1600 * q * (1 - q)" });
    const def = moving({ ...joint, axis: { ...joint.axis, at: { ...origin, x: { param: "q" } } } });
    const hits = clearance(probe(placed(def, 0), 900));
    expect(hits).toEqual([expect.stringMatching(/incomplete clearance coverage.*no proven travel reach/i)]);
  });

  it("mounts and rotates the proven reach along with the tested box", () => {
    const mounted = () => placed(moving(), 0, { mount: "on_side", rotationDeg: 180 });
    expect(clearance(probe(mounted(), -420, [-200, 100]))).toEqual([expect.stringMatching(/possible contact/i)]);
    expect(clearance(probe(mounted(), 900, [-200, 100]))).toEqual([]);
  });
});


const distantSlide = (value: Dim) => ({ ...slide(value), limits: { min: 0, max: 4000 } });
const distantProbe = (m: Model, y: number) => m.duct("distant", SUPPLY, [[-100 / FT, y / FT], [200 / FT, y / FT]], 50 / FT, { shape: "rect", width: 30, height: 30 });
const editClearances = (m: Model, engine: LintEngine, apply: () => string[]) => {
  const before = m.head;
  const changedIds = apply();
  expect(changedIds).not.toContain("b");
  // Geometry test: decouple from the 50 ms production lint deadline.
  const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: Number.POSITIVE_INFINITY });
  expect(block.status).toBe("ok");
  return { ...block, new: block.new.filter((f) => f.rule === "clearance-intrusion"), resolved: block.resolved.filter((id) => id.startsWith("clearance-intrusion:")) };
};
const fullClearances = (engine: LintEngine) => engine.check({ config: config() }).filter((f) => f.rule === "clearance-intrusion");

describe.each([false, true])("distant obstacle edits (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it.each([
    ["certified", { param: "q", scale: 4000 }, /tested pose q = 1.*1 3\/16" into B's block travel/i],
    ["nonlinear", { formula: "16000 * q * (1 - q)" }, /possible contact during uncertified travel/i],
  ] as const)("adds a distant obstacle the %s sweep reaches", (motion, value, expectedMessage) => {
    const def = moving(distantSlide(value));
    const m = placed(def, 0);
    const engine = new LintEngine();
    engine.build(m.head);
    const added = editClearances(m, engine, () => distantProbe(m, 4020));
    const full = fullClearances(engine);
    expect(full.map((f) => f.message)).toEqual([expect.stringMatching(expectedMessage)]);
    expect(added.new).toEqual(full.map(blockFinding));

    if (motion === "nonlinear") {
      const midpoint = placed(def, 0.5);
      distantProbe(midpoint, 4020);
      const atMidpoint = new LintEngine();
      atMidpoint.build(midpoint.head);
      expect(atMidpoint.check({ config: config() }).some((f) => f.rule === "clash-hard" && f.elementIds.includes("b"))).toBe(true);
    }
  });

  it("finds and resolves the same swept contact when a distant obstacle moves or is deleted", () => {
    const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
    const [duct] = distantProbe(m, 9000).filter((id) => m.head.elements[id]?.kind === "run_segment");
    if (!duct) throw Error("expected a duct segment");
    const engine = new LintEngine();
    engine.build(m.head);
    expect(fullClearances(engine)).toEqual([]);
    const move = (dy: number) => editClearances(m, engine, () => m.ok({ type: "move_elements", ids: [duct], delta: { x: 0, y: dy } }));
    const movedIn = move(-4980);
    const hit = fullClearances(engine);
    expect(hit).toHaveLength(1);
    expect(movedIn.new).toEqual(hit.map(blockFinding));
    const movedOut = move(4980);
    expect(movedOut.new).toEqual([]);
    expect(movedOut.resolved).toEqual(hit.map((f) => f.id));
    expect(fullClearances(engine)).toEqual([]);
    expect(move(-4980).new).toEqual(hit.map(blockFinding));
    const deleted = editClearances(m, engine, () => m.ok({ type: "delete_elements", ids: [duct], policy: "refuse" }));
    expect(deleted.resolved).toEqual(hit.map((f) => f.id));
    expect(fullClearances(engine)).toEqual([]);
  });

  it("stays clear beyond proven reach", () => {
    const m = placed(moving(distantSlide({ formula: "16000 * q * (1 - q)" })), 0);
    const engine = new LintEngine();
    engine.build(m.head);
    const control = editClearances(m, engine, () => distantProbe(m, 9000));
    expect(fullClearances(engine)).toEqual([]);
    expect(control.new).toEqual([]);
    expect(control.reason).toBeUndefined();
  });

  it("reports incomplete coverage when no proven reach can exclude a distant obstacle", () => {
    const joint = distantSlide({ formula: "16000 * q * (1 - q)" });
    const m = placed(moving({ ...joint, axis: { ...joint.axis, at: { ...origin, x: { param: "q" } } } }), 0);
    const engine = new LintEngine();
    engine.build(m.head);
    const [coverage] = fullClearances(engine);
    expect(coverage?.message).toMatch(/Incomplete clearance coverage.*No proven travel reach/);
    const added = editClearances(m, engine, () => distantProbe(m, 9000));
    expect(added.new).toEqual([]);
    expect(added.resolved).toEqual([]);
    expect(added.reason).toBe(coverage?.message);
  });
});

it("resolves the exact remote travel finding when an existing obstacle moves away", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const [duct] = distantProbe(m, 4020).filter((id) => m.head.elements[id]?.kind === "run_segment");
  if (!duct) throw Error("expected a duct segment");
  const engine = new LintEngine();
  engine.build(m.head);
  const before = fullClearances(engine);
  expect(before).toEqual([expect.objectContaining({ subject: "b/travel.swept", elementIds: expect.arrayContaining(["b", duct]) })]);

  const edit = editClearances(m, engine, () => m.ok({ type: "move_elements", ids: [duct], delta: { x: 0, y: 4980 } }));
  expect(edit.new).toEqual([]);
  expect(edit.resolved).toEqual(before.map((f) => f.id));

  const cold = new LintEngine();
  cold.build(m.head);
  expect(fullClearances(cold)).toEqual([]);
});

it("returns deferred and advances the engine when a swept-clearance edit exceeds its budget", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const engine = new LintEngine();
  engine.build(m.head);
  const before = m.head;
  const changedIds = distantProbe(m, 4020);
  const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: -1 });
  expect(block.status).toBe("deferred");
  expect(block.reason).toMatch(/budget/i);
  expect(block.new).toEqual([]);
  expect(block.resolved).toEqual([]);
  expect(engine.revision).toBe(m.head.revision);
  expect(fullClearances(engine)).toHaveLength(1);
});

it("keeps the existing authored static-clearance finding in the edit delta", () => {
  const m = placed({
    ...part({ joints: [] }), positions: [],
    clearances: [{ id: "service", name: "Service access", purpose: "service_access", face: "left", depth: 200 }],
  }, 0);
  const engine = new LintEngine();
  engine.build(m.head);
  const added = editClearances(m, engine, () => distantProbe(m, 100));
  const full = fullClearances(engine);
  expect(full.map((f) => f.message)).toEqual([expect.stringMatching(/into B's service access/i)]);
  expect(added.new).toEqual(full.map(blockFinding));
  expect(added.reason).toBeUndefined();
});

// Incremental lint must give the same clearance findings as full lint for each edit below, or say in `reason` that
// coverage is incomplete. These are the review rounds' red cases (the type-edit probe and the P11 audit's H1, H2a,
// H2b and L1), with their controls. None of these fixtures has a travel without proven reach, so `reason` stays empty.
const coldClearances = (head: Model["head"]) => {
  const cold = new LintEngine();
  cold.build(head);
  return fullClearances(cold);
};
const editDelta = (m: Model, engine: LintEngine, apply: () => string[]) => {
  const before = m.head;
  const changedIds = apply();
  const edit = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: 10_000 });
  expect(edit.status).toBe("ok");
  return { ...edit, new: edit.new.filter((f) => f.rule === "clearance-intrusion"), resolved: edit.resolved.filter((id) => id.startsWith("clearance-intrusion:")) };
};
const saveType = (m: Model, typeId: string, definition: PartTypeDefinition) =>
  withUpgradePolicy(() => true, () => m.ok({ type: "save_part_types", types: [{ typeId, definition }] }));

describe.each([false, true])("part type edits (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });
  const travel = (scale: number) => moving(distantSlide({ param: "q", scale }));

  it("a type edit that lengthens travel into a standing distant obstacle", () => {
    const m = placed(travel(2000), 0);
    distantProbe(m, 4020);
    const engine = new LintEngine();
    engine.build(m.head);
    expect(fullClearances(engine)).toEqual([]);
    const edit = editDelta(m, engine, () => saveType(m, "t", travel(4000)));
    const full = coldClearances(m.head);
    expect(full.map((f) => f.message)).toEqual([expect.stringMatching(/tested pose q = 1.*1 3\/16" into B's block travel/i)]);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(full.map(blockFinding));
    expect(edit.resolved).toEqual([]);
  });

  it("a type edit that leaves travel unchanged stays quiet", () => {
    const m = placed(travel(4000), 0);
    distantProbe(m, 4020);
    const engine = new LintEngine();
    engine.build(m.head);
    const standing = fullClearances(engine);
    expect(standing).toHaveLength(1);
    const edit = editDelta(m, engine, () => saveType(m, "t", { ...travel(4000), typeName: "100 x 40 renamed" }));
    expect(coldClearances(m.head).map((f) => f.id)).toEqual(standing.map((f) => f.id));
    expect(edit.new).toEqual([]);
    expect(edit.resolved).toEqual([]);
    expect(edit.reason).toBeUndefined();
  });

  it("a type edit that shortens travel away from an obstacle resolves its finding", () => {
    const m = placed(travel(4000), 0);
    distantProbe(m, 4020);
    const engine = new LintEngine();
    engine.build(m.head);
    const standing = fullClearances(engine);
    expect(standing).toHaveLength(1);
    const edit = editDelta(m, engine, () => saveType(m, "t", travel(2000)));
    expect(coldClearances(m.head)).toEqual([]);
    expect(edit.new).toEqual([]);
    expect(edit.resolved).toEqual(standing.map((f) => f.id));
    expect(edit.reason).toBeUndefined();
  });
});

const longStatic = (depth = 5000): PartTypeDefinition => ({
  ...part({ joints: [] }), positions: [],
  clearances: [{ id: "service", name: "Service access", purpose: "service_access", face: "left", depth }],
});

// P11 H1: an obstacle added to, moved into or out of, or deleted from a static or authored zone far from its owner.
describe.each([false, true])("distant static clearances (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it("reports an added obstacle in a distant static zone", () => {
    const m = placed(longStatic(), 0);
    const engine = new LintEngine();
    engine.build(m.head);
    expect(coldClearances(m.head)).toEqual([]);
    const edit = editDelta(m, engine, () => distantProbe(m, 4020));
    const full = coldClearances(m.head);
    expect(full.map((f) => f.message)).toEqual([expect.stringMatching(/into B's service access/i)]);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(full.map(blockFinding));
  });

  it.each(["in", "out", "delete"] as const)("reports the %s delta", (action) => {
    const m = placed(longStatic(), 0);
    const [duct] = distantProbe(m, action === "in" ? 9000 : 4020).filter((id) => m.head.elements[id]?.kind === "run_segment");
    if (!duct) throw Error("expected a duct segment");
    const engine = new LintEngine();
    engine.build(m.head);
    const beforeFull = coldClearances(m.head);
    expect(beforeFull).toHaveLength(action === "in" ? 0 : 1);
    const edit = editDelta(m, engine, () => action === "delete"
      ? m.ok({ type: "delete_elements", ids: [duct], policy: "refuse" })
      : m.ok({ type: "move_elements", ids: [duct], delta: { x: 0, y: action === "in" ? -4980 : 4980 } }));
    const afterFull = coldClearances(m.head);
    expect(afterFull).toHaveLength(action === "in" ? 1 : 0);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(action === "in" ? afterFull.map(blockFinding) : []);
    expect(edit.resolved).toEqual(action === "in" ? [] : beforeFull.map((f) => f.id).sort());
  });

  it("also checks an authored travel envelope without an analytic sweep", () => {
    const def: PartTypeDefinition = {
      ...part({ joints: [] }), clearances: [],
      positions: [
        { id: "parked", name: "Parked", role: "closed", envelopes: [] },
        { id: "travel", name: "Authored travel", role: "travel", envelopes: [{ id: "service", name: "Authored envelope", purpose: "keep_out", face: "left", depth: 5000 }] },
      ],
    };
    const m = placed(def, 0);
    const engine = new LintEngine();
    engine.build(m.head);
    const edit = editDelta(m, engine, () => distantProbe(m, 4020));
    const full = coldClearances(m.head);
    expect(full.map((f) => f.message)).toEqual([expect.stringMatching(/into B's authored envelope/i)]);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(full.map(blockFinding));
  });

  it("stays quiet for an obstacle beyond the zone", () => {
    const m = placed(longStatic(), 0);
    const engine = new LintEngine();
    engine.build(m.head);
    const edit = editDelta(m, engine, () => distantProbe(m, 9000));
    expect(coldClearances(m.head)).toEqual([]);
    expect(edit.new).toEqual([]);
    expect(edit.reason).toBeUndefined();
  });
});

// P11 H2a: a type edit grows or shrinks a static zone over a standing obstacle.
describe.each([false, true])("static zone type edits (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it.each([true, false])("static type zone grows=%s", (grow) => {
    const m = placed(longStatic(grow ? 200 : 5000), 0);
    distantProbe(m, 4020);
    const engine = new LintEngine();
    engine.build(m.head);
    const beforeFull = coldClearances(m.head);
    expect(beforeFull).toHaveLength(grow ? 0 : 1);
    const edit = editDelta(m, engine, () => saveType(m, "t", longStatic(grow ? 5000 : 200)));
    const afterFull = coldClearances(m.head);
    expect(afterFull).toHaveLength(grow ? 1 : 0);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(grow ? afterFull.map(blockFinding) : []);
    expect(edit.resolved).toEqual(grow ? [] : beforeFull.map((f) => f.id).sort());
  });
});

// P11 H2b: the edited type is the obstacle's; its body moves into another part's travel.
describe.each([false, true])("obstacle type edits (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it("type geometry can intrude into an unrelated part's travel", () => {
    const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
    const obstacleType = (minY: number): PartTypeDefinition => ({
      ...part({ joints: [], sketches: [rect("foot", "base", 0, minY, 100, 40)] }),
      positions: [], clearances: [], familyName: "Obstacle", typeName: "Probe",
    });
    expect(partTypeIssues(obstacleType(0))).toEqual([]);
    expect(partTypeIssues(obstacleType(-5000))).toEqual([]);
    withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "c", typeId: "u", levelId: "lvl-1", partType: obstacleType(0), position: { x: 0, y: 9000 }, mark: "C", values: { q: 0 } }));
    const engine = new LintEngine();
    engine.build(m.head);
    expect(coldClearances(m.head)).toEqual([]);
    const edit = editDelta(m, engine, () => {
      const ids = saveType(m, "u", obstacleType(-5000));
      expect(ids).toEqual(["u"]);
      return ids;
    });
    const full = coldClearances(m.head);
    expect(full).toHaveLength(1);
    expect(full[0]?.elementIds).toEqual(["b", "c"]);
    expect(full[0]?.message).toMatch(/possible contact during travel/i);
    expect(edit.reason).toBeUndefined();
    expect(edit.new).toEqual(full.map(blockFinding));
  });
});

// P11 L1: a remote owner's finding carries the same severity override as in full lint.
it("set_part_type adds and resolves the same remote travel contact for a stationary obstacle", async () => {
  await meshHost();
  const travel = moving(distantSlide({ param: "q", scale: 4000 }));
  const m = placed(travel, 0);
  const certified = partSweep(travel, { q: 0 }, sweep);
  expect(certified).not.toHaveProperty("refusedAt");
  expect(certified).not.toHaveProperty("uncertified");

  const obstacleType = (typeName: string, minY: number): PartTypeDefinition => ({
    ...part({ joints: [], sketches: [rect("foot", "base", 0, minY, 100, 40)] }),
    positions: [], clearances: [], familyName: "Obstacle", typeName,
  });
  const short = "swap-short";
  const long = "swap-long";
  saveType(m, short, obstacleType("Short", 0));
  saveType(m, long, obstacleType("Long", -5100));
  const position = { x: 0, y: 9000 };
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "c", typeId: short, levelId: "lvl-1", position, mark: "C",
  }));

  const owner = m.head.elements.b;
  const cfg = config();
  const engine = new LintEngine();
  engine.build(m.head);
  expect(coldClearances(m.head)).toEqual([]);

  const swap = (typeId: string) => {
    const edit = editClearances(m, engine, () => {
      const ids = m.ok({ type: "set_part_type", partIds: ["c"], typeId });
      expect(ids).toEqual(["c"]);
      return ids;
    });
    expect(edit.reason).toBeUndefined();
    expect(m.head.elements.c).toMatchObject({ id: "c", typeId, position });
    expect(m.head.elements.b).toEqual(owner);
    return edit;
  };

  const grown = swap(long);
  const [parkedBox] = engine.boxesIn(m.head, ["b"]);
  const [obstacleBox] = engine.boxesIn(m.head, ["c"]);
  if (!parkedBox || !obstacleBox) throw new Error("expected both parts to have bodies");
  expect(obstacleBox.min.y).toBeGreaterThan(parkedBox.max.y + cfg.scope_radius_ft * FT);

  const grownFull = coldClearances(m.head);
  expect(grownFull).toHaveLength(1);
  const [contact] = grownFull;
  if (!contact) throw new Error("expected a full-check contact");
  expect(contact).toMatchObject({
    subject: "b/travel.swept",
    severity: "warning",
    elementIds: ["b", "c"],
    message: expect.stringMatching(/possible contact during travel/i),
  });
  expect(grown.new).toEqual(grownFull.map(blockFinding));
  expect(grown.resolved).toEqual([]);
  const accumulated = new Map(grown.new.map((finding) => [contact.id, finding]));
  expect([...accumulated.values()]).toEqual(grownFull.map(blockFinding));

  const shrunk = swap(short);
  expect(shrunk.new).toEqual([]);
  expect(shrunk.resolved).toEqual([contact.id]);
  for (const id of shrunk.resolved) expect(accumulated.delete(id)).toBe(true);
  const shrunkFull = coldClearances(m.head);
  expect(shrunkFull).toEqual([]);
  expect([...accumulated.values()]).toEqual(shrunkFull.map(blockFinding));
});

it("uses the same severity override for remote swept-owner checks", () => {
  const original = moving(distantSlide({ param: "q", scale: 4000 }));
  const def = { ...original, positions: original.positions?.map((p) => p.sweep ? { ...p, sweep: { ...p.sweep, purpose: "combustible" as const } } : p) };
  const cfg = { ...config(), rule_overrides: { "clearance-intrusion": { severity: "warning" as const } } };
  const engine = new LintEngine([clearanceRules[0]!]);
  const m = placed(def, 0);
  engine.build(m.head);
  expect(engine.check({ config: cfg })).toEqual([]);
  const before = m.head;
  const changedIds = distantProbe(m, 4020);
  const edit = lintEdit(engine, { before, after: m.head, changedIds, options: { config: cfg }, budgetMs: 10_000 });
  const full = engine.check({ config: cfg });
  expect(full).toHaveLength(1);
  expect(full[0]?.severity).toBe("warning");
  expect(edit.new).toEqual(full.map(blockFinding));
  expect(edit.open_errors).toBe(0);
});

// P11 C1, through the public command: update_level reports the elements it moves, so the edit is scheduled.
it("update_level lowers an obstacle level into a part's travel", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  m.ok({ type: "create_level", levelId: "lvl-obs", name: "Obstacle level", elevationMm: 100_000 });
  m.duct("distant", SUPPLY, [[-100 / FT, 4020 / FT], [200 / FT, 4020 / FT]], 50 / FT, { shape: "rect", width: 30, height: 30 }, "lvl-obs");
  const engine = new LintEngine();
  engine.build(m.head);
  expect(fullClearances(engine)).toEqual([]);
  const edit = editDelta(m, engine, () => m.ok({ type: "update_level", levelId: "lvl-obs", elevationMm: 0 }));
  const full = coldClearances(m.head);
  expect(full).toHaveLength(1);
  expect(edit.new).toEqual(full.map(blockFinding));
});

// The second-seat review's cases: a zone rule other than clearance-intrusion on a remote owner, and an edited type's
// instance as a clash source. Each compares the block with the delta of two cold full checks, for the named rules.
const fullDelta = (m: Model, engine: LintEngine, apply: () => string[], cfg: LintConfig, rules: readonly string[]) => {
  const full = (head: Model["head"]) => {
    const cold = new LintEngine();
    cold.build(head);
    return cold.check({ config: cfg }).filter((f) => rules.includes(f.rule));
  };
  const before = m.head;
  const fullBefore = full(before);
  const changedIds = apply();
  const edit = lintEdit(engine, { before, after: m.head, changedIds, options: { config: cfg }, budgetMs: 10_000 });
  const fullAfter = full(m.head);
  const had = new Set(fullBefore.map((f) => f.id));
  const has = new Set(fullAfter.map((f) => f.id));
  return {
    changedIds, edit, fullBefore, fullAfter,
    expected: { new: fullAfter.filter((f) => !had.has(f.id)).map(blockFinding), resolved: fullBefore.filter((f) => !has.has(f.id)).map((f) => f.id).sort() },
    actual: { new: edit.new.filter((f) => rules.includes(f.rule)), resolved: edit.resolved.filter((id) => rules.some((r) => id.startsWith(`${r}:`))) },
  };
};
const PANEL = builtinPartType("builtin:panelboard-225@1");
function panelWithDedicatedSpace(m: Model) {
  if (!PANEL) throw new Error("the starter library has no panelboard");
  m.ok({ type: "place_part", partId: "mdp-1", typeId: PANEL.id, partType: PANEL.definition, levelId: "lvl-1", position: { x: 10 * FT, y: 10 * FT }, offsetMm: 0, mark: "MDP-1", values: { panel_name: "MDP-1" } });
  const z = dedicatedSpaceZone(necEdition("2023"));
  m.ok({ type: "set_part_clearances", id: "mdp-1", scope: "instance", overrides: { [z.id]: { name: z.name, purpose: z.purpose, face: z.face, depth: z.depth as number, excludes: "foreign_systems", toStructure: true, endsAtSuspendedCeiling: true, cite: z.cite } } });
}
/** A mechanical part 8 ft up whose type reaches `minY` mm south of its insertion point. */
const longFan = (minY: number): PartTypeDefinition => ({
  ...part({ joints: [], sketches: [rect("foot", "base", -2000, minY, 2000, 40)] }),
  positions: [], clearances: [], familyName: "Fan", typeName: "Long fan", category: "mechanical_equipment",
});
const placeFan = (m: Model) => withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "c", typeId: "u", levelId: "lvl-1", partType: longFan(0), position: { x: 10 * FT, y: 50 * FT }, offsetMm: 8 * FT, mark: "C", values: { q: 0 } }));

describe.each([false, true])("dedicated space on a remote owner (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });
  const RULES = ["dedicated-space-intrusion", "clearance-intrusion"];

  it("a part type edit stretches a mechanical part over a panel's dedicated space", () => {
    const cfg = config({ ruleset: "issue" });
    const m = new Model();
    panelWithDedicatedSpace(m);
    placeFan(m);
    const engine = new LintEngine();
    engine.build(m.head);
    const r = fullDelta(m, engine, () => saveType(m, "u", longFan(-45 * FT)), cfg, RULES);
    expect(r.changedIds).toEqual(["u"]);
    expect(r.fullBefore).toEqual([]);
    expect(r.fullAfter.map((f) => [f.rule, f.elementIds])).toEqual([["dedicated-space-intrusion", ["c", "mdp-1"]]]);
    expect(r.edit.status).toBe("ok");
    expect(r.edit.reason).toBeUndefined();
    expect(r.actual).toEqual(r.expected);
  });

  it("a duct moved into a panel's dedicated space at a 1 ft scope radius", () => {
    const cfg = config({ ruleset: "issue", scope_radius_ft: 1 });
    const m = new Model();
    panelWithDedicatedSpace(m);
    const [duct] = m.duct("sa", SUPPLY, [[0, 40], [30, 40]], 9).filter((id) => m.head.elements[id]?.kind === "run_segment");
    if (!duct) throw Error("expected a duct");
    const engine = new LintEngine();
    engine.build(m.head);
    const r = fullDelta(m, engine, () => m.ok({ type: "move_elements", ids: [duct], delta: { x: 0, y: -30 * FT } }), cfg, RULES);
    expect(r.fullAfter.map((f) => f.rule)).toEqual(["dedicated-space-intrusion"]);
    expect(r.edit.status).toBe("ok");
    expect(r.edit.reason).toBeUndefined();
    expect(r.actual).toEqual(r.expected);
  });
});

// An edited type's instances are clash sources (block.ts `pairsFrom`), not only clearance obstacles.
describe.each([false, true])("type edit instances as clash sources (provider %s)", (provider) => {
  beforeEach(async () => { if (provider) await meshHost(); });

  it("a part type edit stretches a part into a standing duct", () => {
    const cfg = config({ ruleset: "issue" });
    const m = new Model();
    m.duct("sa", SUPPLY, [[0, 30], [20, 30]], (8 * FT + 50) / FT, { shape: "rect", width: 30, height: 30 });
    placeFan(m);
    const engine = new LintEngine();
    engine.build(m.head);
    const r = fullDelta(m, engine, () => saveType(m, "u", longFan(-45 * FT)), cfg, ["clash-hard", "clash-soft", "clash-structure"]);
    expect(r.changedIds).toEqual(["u"]);
    expect(r.expected.new.length).toBeGreaterThan(0);
    expect(r.edit.status).toBe("ok");
    expect(r.actual).toEqual(r.expected);
  });
});

// Known limits from the P11 audit, kept as skipped probes so a later fix can turn them on. Each is outside what an
// incremental edit can see today, or not reachable through one public command. C3 passes and runs.

// Known limit: C1 at the engine boundary. A hand-built changeset names only the level; the public update_level
// command also reports the elements it moves (the test above).
it.skip("reports a clearance introduced by an obstacle level elevation edit", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const [ductId] = distantProbe(m, 4020).filter(
    id => m.head.elements[id]?.kind === "run_segment");
  if (!ductId) throw Error("expected a duct");
  const level = m.head.elements["lvl-1"];
  const duct = m.head.elements[ductId];
  if (level?.kind !== "level" || duct?.kind !== "run_segment") throw Error("fixture");
  const raised = { ...level, id: "obstacle-level" as typeof level.id,
    name: "Obstacle level", elevationMm: level.elevationMm + 100000 };
  const before = { ...m.head, elements: { ...m.head.elements,
    [raised.id]: raised, [ductId]: { ...duct, levelId: raised.id } } };
  const after = { ...before, revision: (before.revision + 1) as typeof before.revision,
    elements: { ...before.elements,
      [raised.id]: { ...raised, elevationMm: level.elevationMm } } };
  const engine = new LintEngine(); engine.build(before);
  expect(fullClearances(engine)).toEqual([]);
  const edit = lintEdit(engine, { before, after, changedIds: [raised.id],
    options: { config: config() }, budgetMs: 10_000 });
  const cold = new LintEngine(); cold.build(after);
  const full = fullClearances(cold);
  expect(full).toHaveLength(1);
  // Today: edit.new is [] with no reason.
  expect(edit.reason || edit.new.filter(f => f.rule === "clearance-intrusion"))
    .toEqual(edit.reason || full.map(blockFinding));
});

// Known limit: C2 at the engine boundary. A beam takes its height from its level, but the index re-reads only
// runs, parts and partition-level kinds on a level edit; the record is hand-built.
it.skip("reindexes beam obstacles after their level elevation changes", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const level = m.head.elements["lvl-1"];
  if (level?.kind !== "level") throw Error("fixture level");
  const upper = { ...level, id: "beam-level" as typeof level.id,
    name: "Beam level", elevationMm: level.elevationMm + 100000 };
  const beam = {
    id: "beam", kind: "beam", start: { x: -100, y: 4020 },
    end: { x: 200, y: 4020 }, partition: { level: "Beam level" },
    placement: { kind: "line", levelId: upper.id,
      startOffsetMm: 100, endOffsetMm: 100, vertical: "top" },
  } as unknown as (typeof m.head.elements)[string];
  const before = { ...m.head, elements: { ...m.head.elements,
    [upper.id]: upper, beam } };
  const after = { ...before, revision: (before.revision + 1) as typeof before.revision,
    elements: { ...before.elements,
      [upper.id]: { ...upper, elevationMm: level.elevationMm } } };
  const warm = new LintEngine(); warm.build(before);
  expect(fullClearances(warm)).toEqual([]);
  warm.advance(after, [upper.id]);
  const cold = new LintEngine(); cold.build(after);
  expect(fullClearances(cold)).toHaveLength(1);
  // Today the warm grid still holds the beam at z=9700..10100; cold, it is at z=-300..100, in the travel.
  expect(fullClearances(warm)).toEqual(fullClearances(cold));
});

type LimitSnapshot = ReturnType<typeof placed>["head"];
const limitCfg = { ...config(), tolerance_in: 0, scope_radius_ft: 10 };
const limitEngine = () => new LintEngine([clearanceRules[0]!]);
const limitSnapshot = (
  base: LimitSnapshot, writes: Record<string, unknown>, revision = base.revision,
): LimitSnapshot => ({
  ...base, revision, elements: { ...base.elements, ...writes },
}) as unknown as LimitSnapshot;
const limitFull = (engine: LintEngine) => {
  if (!engine.model) throw Error("expected built engine");
  const cold = limitEngine(); cold.build(engine.model);
  return cold.check({ config: limitCfg });
};
const limitDelta = (before: ReturnType<typeof limitFull>, after: ReturnType<typeof limitFull>) => {
  const had = new Set(before.map(f => f.id));
  const has = new Set(after.map(f => f.id));
  return {
    new: after.filter(f => !had.has(f.id)).map(blockFinding),
    resolved: before.filter(f => !has.has(f.id)).map(f => f.id).sort(),
  };
};

// P11 C3, at the engine boundary (a hand-built wall record): a wall that auto-shifts a zone into an unchanged duct.
// The wall meets the owner's reach box, which is widened by the zone's shift range, so the owner reruns.
it("a distant wall auto-shifts a zone into an unchanged duct", () => {
  const m = placed({
    ...part({ joints: [] }), positions: [],
    clearances: [{
      id: "service", name: "Service access", purpose: "service_access",
      face: "left", depth: 5000, width: 1000,
    }],
  }, 0);
  const [duct] = m.duct("unchanged", SUPPLY,
    [[575 / FT, 100 / FT], [875 / FT, 100 / FT]], 50 / FT,
    { shape: "rect", width: 30, height: 30 })
    .filter(id => m.head.elements[id]?.kind === "run_segment");
  if (!duct) throw Error("expected duct");
  const b = m.head.elements.b;
  const level = m.head.elements["lvl-1"];
  if (b?.kind !== "part" || level?.kind !== "level") throw Error("expected fixture");

  // Copy common fields; surplus part fields are intentional in this snapshot
  // adapter, not evidence that the resulting wall passes its absent schema.
  const wall = {
    ...b, id: "w", kind: "wall", partition: { ...b.partition, level: level.name },
    start: { x: -600, y: 4000 }, end: { x: -600, y: 4100 },
    thickness: 100, height: 3000,
  };
  const before = limitSnapshot(m.head, { w: wall });
  const after = limitSnapshot(before, { w: {
    ...wall, start: { x: -400, y: 4000 }, end: { x: -400, y: 4100 },
  } }, (before.revision + 1) as typeof before.revision);
  const engine = limitEngine(); engine.build(before);
  const beforeFull = limitFull(engine);
  expect(beforeFull).toEqual([]);
  const edit = lintEdit(engine, {
    before, after, changedIds: ["w"], options: { config: limitCfg }, budgetMs: 10_000,
  });
  const afterFull = limitFull(engine);
  expect(afterFull).toHaveLength(1);
  expect(afterFull[0]?.elementIds).toEqual(["b", duct].sort());
  expect(afterFull[0]?.message).toMatch(/into B's service access/i);
  const expected = limitDelta(beforeFull, afterFull);
  expect(edit.reason).toBeUndefined();
  expect(edit.status).toBe("ok");
  expect(edit.new).toEqual(expected.new);
  expect(edit.resolved).toEqual(expected.resolved);
});

// Two steps the C3 case doesn't need: a wall edit shifts a zone without refiling its owner, then a duct moves into
// the strip the zone shifted onto, far from the owner. The owner's reach box covers the zone's whole shift range.
it("a wall shifts a zone, then a duct moves into the shifted strip far from the owner", () => {
  const m = placed({
    ...part({ joints: [] }), positions: [],
    clearances: [{ id: "service", name: "Service access", purpose: "service_access", face: "left", depth: 5000, width: 1000 }],
  }, 0);
  const [duct] = m.duct("d", SUPPLY, [[575 / FT, 9000 / FT], [875 / FT, 9000 / FT]], 50 / FT, { shape: "rect", width: 30, height: 30 })
    .filter(id => m.head.elements[id]?.kind === "run_segment");
  if (!duct) throw Error("expected duct");
  const b = m.head.elements.b;
  const level = m.head.elements["lvl-1"];
  if (b?.kind !== "part" || level?.kind !== "level") throw Error("expected fixture");
  // A hand-built wall record, as in the C3 case.
  const wall = { ...b, id: "w", kind: "wall", partition: { ...b.partition, level: level.name }, start: { x: -600, y: 4000 }, end: { x: -600, y: 4100 }, thickness: 100, height: 3000 };
  const s0 = limitSnapshot(m.head, { w: wall });
  const s1 = limitSnapshot(s0, { w: { ...wall, start: { x: -400, y: 4000 }, end: { x: -400, y: 4100 } } }, (s0.revision + 1) as typeof s0.revision);
  // The duct's moved records, from the public command on a copy.
  const moved = new Model();
  moved.head = m.head;
  const movedIds = moved.ok({ type: "move_elements", ids: [duct], delta: { x: 0, y: -4980 } });
  const writes: Record<string, unknown> = {};
  for (const id of movedIds) writes[id] = moved.head.elements[id];
  const s2 = limitSnapshot(s1, writes, (s1.revision + 1) as typeof s1.revision);

  const engine = limitEngine(); engine.build(s0);
  const e1 = lintEdit(engine, { before: s0, after: s1, changedIds: ["w"], options: { config: limitCfg }, budgetMs: 10_000 });
  expect(e1.new).toEqual([]);
  expect(limitFull(engine)).toEqual([]);
  const e2 = lintEdit(engine, { before: s1, after: s2, changedIds: movedIds, options: { config: limitCfg }, budgetMs: 10_000 });
  const full = limitFull(engine);
  expect(full.map(f => f.elementIds)).toEqual([["b", duct].sort()]);
  expect(e2.reason).toBeUndefined();
  expect(e2.new).toEqual(full.map(blockFinding));
});

// Known limit: C4 at the engine boundary. A bodyless host raises a floor-relative zone; hand-built host record.
it.skip.each(["grid", "component"] as const)(
  "changing bodyless %s host raises its part's floor-relative zone", hostKind => {
    const m = placed({
      ...part({ joints: [] }), positions: [],
      clearances: [{
        id: "service", name: "Floor service", purpose: "service_access",
        face: "left", depth: 200, fromFloor: true,
      }],
    }, 0);
    m.duct("unchanged", SUPPLY,
      [[-100 / FT, 100 / FT], [200 / FT, 100 / FT]], 50 / FT,
      { shape: "rect", width: 30, height: 30 });
    const b = m.head.elements.b;
    if (b?.kind !== "part") throw Error("expected part");
    const host = {
      ...b, id: "h", kind: hostKind,
      placement: {
        kind: "line", levelId: "lvl-1",
        start: { x: 0, y: 0 }, end: { x: 100, y: 0 },
        startOffsetMm: 0, endOffsetMm: 0,
      },
    };
    const hosted = { ...b, host: { kind: "element", elementId: "h", stationMm: 50 } };
    const before = limitSnapshot(m.head, { b: hosted, h: host });
    const after = limitSnapshot(before, { h: {
      ...host, placement: { ...host.placement, startOffsetMm: 1000, endOffsetMm: 1000 },
    } }, (before.revision + 1) as typeof before.revision);
    const engine = limitEngine(); engine.build(before);
    const beforeFull = limitFull(engine);
    expect(beforeFull).toHaveLength(1);
    const edit = lintEdit(engine, {
      before, after, changedIds: ["h"], options: { config: limitCfg }, budgetMs: 10_000,
    });
    const afterFull = limitFull(engine);
    expect(afterFull).toEqual([]);
    const expected = limitDelta(beforeFull, afterFull);
    if (edit.reason) return; // Explicit incomplete coverage would also be acceptable.
    expect(edit.status).toBe("ok");
    expect(edit.new).toEqual(expected.new);
    expect(edit.resolved).toEqual(expected.resolved);
  },
);

// Known limit: M1, not reproduced. With the provider on, the ring part already raises a service-access finding
// before the switch, so the probe's own setup fails.
it.skip("invalidates cached obstacle solids when the mesh provider changes", async () => {
  await meshHost();
  const owner = {
    ...part({ joints: [] }), positions: [],
    clearances: [{
      id: "service", name: "Service access", purpose: "service_access" as const,
      face: "left" as const, depth: 60,
    }],
  };
  const m = placed(owner, 0);
  m.ok({ type: "move_elements", ids: ["b"], delta: { x: 100, y: 100 } });
  const ring = {
    ...part({
      joints: [],
      sketches: [
        rect("outer", "base", 0, 0, 300, 300),
        rect("hole", "base", 25, 25, 275, 275),
      ],
      profiles: [
        { id: "outline", name: "Outer", sketch: "outer", outer: { edges: ["outer_rect"] } },
        { id: "hole_profile", name: "Hole", sketch: "hole", outer: { edges: ["hole_rect"] } },
      ],
      features: [block(), { ...block(), id: "cut", profile: "hole_profile", operation: "cut" }],
      bodies: [{ id: "block", name: "Ring", features: ["solid", "cut"] }],
    }),
    positions: [], clearances: [], familyName: "Ring", typeName: "Through hole",
  };
  expect(partTypeIssues(ring)).toEqual([]);
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "ring", typeId: "ring_type", levelId: "lvl-1",
    partType: ring, position: { x: 0, y: 0 }, mark: "Ring", values: { q: 0 },
  }));
  const warm = new LintEngine();
  warm.build(m.head);
  const beforeFull = fullClearances(warm); // also fills ring's pieceCache
  expect(beforeFull).toEqual([]);

  setPartMeshProvider(null);
  const before = m.head;
  const changedIds = m.ok({ type: "move_elements", ids: ["b"], delta: { x: 1, y: 0 } });
  const edit = lintEdit(warm, {
    before, after: m.head, changedIds,
    options: { config: config() }, budgetMs: 10_000,
  });
  const cold = new LintEngine();
  cold.build(m.head);
  const afterFull = fullClearances(cold);
  expect(afterFull).toHaveLength(1);
  // Desired: either the representation transition's new finding or explicit invalidation reason.
  if (!edit.reason) {
    expect(edit.new.filter(f => f.rule === "clearance-intrusion"))
      .toEqual(afterFull.map(blockFinding));
  }
});

// Replacing the linked models is not an edit and has no changeset to report, so the next edit check says it happened.
it("gives a reason once after a linked obstacle is replaced, and none when the same file is linked again", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const engine = new LintEngine();
  engine.build(m.head, []);
  const beforeFull = fullClearances(engine);
  expect(beforeFull).toEqual([]);
  const linked = (modelId: string, y: number): LinkedModelIndex[] => [{
    modelId, label: "Linked duct", discipline: "mep", storeys: [],
    elements: [{ globalId: "duct", name: "Linked duct", ifcClass: "IfcDuctSegment",
      kind: "mep", storey: null, box: [-100, y, 35, 200, y + 30, 65] }],
  }];
  engine.setLinked(linked("link-v1", 4005));
  const afterFull = fullClearances(engine);
  expect(afterFull).toHaveLength(1); // possible contact; linked boxes aren't witnesses
  const reason = (include_linked = true, budgetMs = 10_000, changedIds: string[] = []) => lintEdit(engine, {
    before: m.head, after: m.head, changedIds,
    options: { config: { ...config(), include_linked } }, budgetMs,
  }).reason;
  // A check that leaves linked models out, or runs out of time, doesn't use it up.
  expect(reason(false)).toBeUndefined();
  expect(reason(true, -1, Object.keys(m.head.elements))).toMatch(/budget/);
  expect(reason()).toMatch(/^A linked model changed since the last edit check\./);
  expect(reason()).toBeUndefined();
  // The same file under another version id has the same bodies.
  engine.setLinked(linked("link-v2", 4005));
  expect(reason()).toBeUndefined();
  engine.setLinked(linked("link-v3", 9000));
  expect(reason()).toMatch(/^A linked model changed/);
  engine.setLinked([]);
  expect(reason()).toMatch(/^A linked model changed/);
});

// Known limit: M3, API level. A lint setting change has no before-configuration to compare against.
it.skip("does not silently clear a tolerance-change clearance delta", () => {
  const m = placed({ ...part({ joints: [] }), positions: [],
    clearances: [{ id: "service", name: "Service access",
      purpose: "service_access", face: "left", depth: 200 }] }, 0);
  distantProbe(m, 100);
  const engine = new LintEngine(); engine.build(m.head);
  const broadTolerance = { ...config(), tolerance_in: 12 };
  const strictTolerance = { ...config(), tolerance_in: 0 };
  const clearancesAt = (cfg: typeof strictTolerance) => engine.check({ config: cfg })
    .filter(f => f.rule === "clearance-intrusion");
  expect(clearancesAt(broadTolerance)).toEqual([]); // zoneSolid is empty.
  const full = clearancesAt(strictTolerance);
  expect(full).toHaveLength(1);
  const edit = lintEdit(engine, { before: m.head, after: m.head, changedIds: [],
    options: { config: strictTolerance }, budgetMs: 10_000 });
  expect(edit.reason || edit.new.filter(f => f.rule === "clearance-intrusion"))
    .toEqual(edit.reason || full.map(blockFinding));
});

// Known limit: L2, budget wording. Time spent after the rules ran (the block's own assembly) is not counted.
it.skip("does not report ok after postprocessing overruns the budget", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const engine = new LintEngine();
  engine.build(m.head);
  const before = m.head;
  const changedIds = distantProbe(m, 4020);
  let clock = 0;
  const time = jest.spyOn(performance, "now").mockImplementation(() => clock);
  const nearImpl = engine.near.bind(engine);
  const near = jest.spyOn(engine, "near").mockImplementation((...args) => {
    const result = nearImpl(...args);
    clock = 2;
    return result;
  });
  try {
    const edit = lintEdit(engine, {
      before, after: m.head, changedIds, options: { config: config() }, budgetMs: 1,
    });
    expect(edit.status).toBe("deferred"); // Today: "ok" at 2 ms.
    expect(edit.reason).toMatch(/budget/i);
  } finally { near.mockRestore(); time.mockRestore(); }
});

const relinkFixture = (modelId: string, linkId: string, y: number): LinkedModelIndex[] => [{
  modelId, linkId, label: 'Linked duct', discipline: 'mep', storeys: [],
  elements: [{ globalId: 'duct', name: 'Linked duct', ifcClass: 'IfcDuctSegment', kind: 'mep', storey: null, box: [-100, y, 35, 200, y + 30, 65] }],
}];
it('distinguishes new stable link identity from another version of the same link', () => {
  const m = placed(moving(distantSlide({ param: 'q', scale: 4000 })), 0);
  const engine = new LintEngine();
  engine.build(m.head, relinkFixture('v1', 'A', 4005));
  const reason = () => lintEdit(engine, { before: m.head, after: m.head, changedIds: [], options: { config: config() }, budgetMs: 10_000 }).reason;
  engine.setLinked(relinkFixture('v2', 'A', 4005));
  expect(reason()).toBeUndefined();
  engine.setLinked(relinkFixture('v3', 'B', 4005));
  expect(reason()).toMatch(/^A linked model changed/);
});

it("keeps the replacement received while a linked index rebuild is suspended", () => {
  const m = placed(moving(distantSlide({ param: "q", scale: 4000 })), 0);
  const engine = new LintEngine();
  engine.build(m.head, relinkFixture("old", "A", 9000));
  expect(fullClearances(engine)).toEqual([]);
  const pause = () => {
    const steps = engine.buildSteps(m.head, engine.linked);
    // Cross the four-millisecond burst boundary at the first real yield.
    let clock = 0;
    const time = jest.spyOn(performance, "now").mockImplementation(() => {
      clock += 5;
      return clock;
    });
    try {
      expect(steps.next().done).toBe(false);
    } finally {
      time.mockRestore();
    }
    return steps;
  };
  const steps = pause();
  const replacement = relinkFixture("new", "A", 4005);
  engine.setLinked(replacement);
  while (!steps.next().done) { /* finish the suspended build */ }
  expect(engine.linked[0]?.modelId).toBe("new");
  expect(engine.linked).toEqual(replacement);
  expect(fullClearances(engine)).toHaveLength(1);
  const reason = () => lintEdit(engine, { before: m.head, after: m.head, changedIds: [], options: { config: config() }, budgetMs: 10_000 }).reason;
  expect(reason()).toMatch(/^A linked model changed/);
  expect(reason()).toBeUndefined();
  // Removing the link mid-build must not revive its old obstacle either.
  const removing = pause();
  engine.setLinked([]);
  while (!removing.next().done) { /* finish the suspended build */ }
  expect(engine.linked).toEqual([]);
  expect(fullClearances(engine)).toEqual([]);
  expect(reason()).toMatch(/^A linked model changed/);
  expect(reason()).toBeUndefined();
});
