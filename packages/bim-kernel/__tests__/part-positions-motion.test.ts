/**
 * @jest-environment node
 *
 * Positions that name parameter values, and travel that sweeps a range. A
 * position such as `folded: { fold_q: 1 }` is a name for a state of the
 * part; `set_part_position` writes it; a travel position's sweep has its
 * space worked out from the part's bodies, with no geometry engine.
 */
import {
  DEFAULT_SWEEP_STEPS,
  ImportedBodyStore,
  GEOMETRY_PART_MECHANISM_1_FEATURE,
  GEOMETRY_SOLID_PROGRAM_2_FEATURE,
  DEFAULT_SETTINGS,
  currentPosition,
  definitionTypes,
  exampleFloorDrain,
  exampleFoldingLeaves,
  executeCommand,
  isPartModel3,
  landImportChunk,
  paramValue,
  planCommit,
  partBodyPoses,
  partClearances,
  partPositionSchema,
  partSweep,
  partTypeDefinitionSchema,
  partTypeIssues,
  setImportedBodySource,
  sweepSteps,
  sweepValue,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type ModelState,
  type PartInstance,
  type PartModel3,
  type PartTypeDefinition,
} from "../src";
import { MeshCache, type TriangleMesh } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { partMesh, setPartMeshProvider, type PartMeshProvider } from "../src";
import { drawPartClearances } from "../src/drawing/runs";
import { sweptBounds } from "../src/part-model/motion";
import { apply, boxCorners } from "../src/part-model/resolve-2";
import { posePreparedPartModel3, preparePartModel3, resolvePartModel3 } from "../src/part-model/resolve-3";
import { resolveDim } from "../src/parts";

type Positions = NonNullable<PartTypeDefinition["positions"]>;
type Dim = NonNullable<Extract<PartModel3["joints"][number], { kind: "revolute" }>["value"]>;

const everything = (): boolean => true;

/** The box a part's bodies pass through over a sweep (the sweep must be one the part can travel). */
function partSweptBounds(def: PartTypeDefinition, values: PartInstance["values"], sweep: Parameters<typeof partSweep>[2]) {
  const r = partSweep(def, values, sweep);
  if ("refusedAt" in r) throw new Error(r.why);
  return r.bounds;
}

const empty = (modelId: string): ModelState => ({ modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const before = (f: string | null): boolean => f === null || f === GEOMETRY_SOLID_PROGRAM_2_FEATURE || f === GEOMETRY_PART_MECHANISM_1_FEATURE;

function leaves(positions?: (p: Positions) => Positions, model?: (m: PartModel3) => PartModel3): PartTypeDefinition {
  const def = exampleFoldingLeaves();
  if (!def.model || !isPartModel3(def.model)) throw new Error("schema 3");
  return { ...def, positions: positions ? positions(def.positions ?? []) : def.positions, model: model ? model(def.model) : def.model };
}

it("poses one prepared door independently at each joint value, including after a refusal", () => {
  const def = leaves();
  const model = def.model;
  if (!model || !isPartModel3(model)) throw new Error("schema 3");
  const read = (fold_q: number) => (d: Dim) => resolveDim(def, { fold_q, leaf_width: 900 }, d);
  const prepared = preparePartModel3(model, read(0));
  const refused = posePreparedPartModel3(prepared, read(1.5));
  expect(refused.issues[0]?.message).toMatch(/Pivot.*goes no further/);
  const run = partSweep(def, { leaf_width: 900 }, { param: "fold_q", from: 0, to: 1, steps: 4 });
  if ("refusedAt" in run) throw new Error(run.why);
  for (const state of run.states) {
    const direct = resolvePartModel3(model, read(state.value));
    expect(direct.issues).toEqual([]);
    expect(posePreparedPartModel3(prepared, read(state.value))).toStrictEqual(direct);
    expect(state.bodies).toStrictEqual(direct.bodies);
    expect(state.joints).toStrictEqual(direct.joints);
  }
});

it("refuses to bound a sweep with a state or a body missing, never bounding less than it was given", () => {
  const run = partSweep(leaves(), {}, { param: "fold_q", from: 0, to: 1, steps: 4 });
  if ("refusedAt" in run) throw new Error(run.why);
  expect(sweptBounds(run.states, 0)?.states).toBe(5);
  const gap = [...run.states];
  delete gap[2];
  expect(() => sweptBounds(gap, 0)).toThrow("missing one of its states");
  const bodiless = run.states.map((state) => ({ ...state, bodies: [...state.bodies] }));
  delete bodiless[2]?.bodies[1];
  expect(() => sweptBounds(bodiless, 0)).toThrow("missing one of the part's bodies");
});

it("rebuilds the solids and their swept bounds when the sweep changes leaf width", () => {
  const def = leaves();
  const run = partSweep(def, { fold_q: 0 }, { param: "leaf_width", from: 900, to: 1800, steps: 2 });
  if ("refusedAt" in run) throw new Error(run.why);
  const model = def.model;
  if (!model || !isPartModel3(model)) throw new Error("schema 3");
  for (const state of run.states) {
    const direct = resolvePartModel3(model, (d) => resolveDim(def, { fold_q: 0, leaf_width: state.value }, d));
    expect(state.bodies).toStrictEqual(direct.bodies);
  }
  const lastTrack = run.states.at(-1)?.bodies.find((body) => body.id === "ground")?.drawnBounds[0];
  expect(lastTrack?.max[0]).toBeCloseTo(3600, 5);
  expect(run.bounds.byBody.ground?.max[0]).toBeGreaterThanOrEqual(lastTrack!.max[0]);
});

function issues(def: PartTypeDefinition): string {
  return partTypeIssues(def)
    .map((i) => i.message)
    .join("\n");
}

function run(model: ModelState, command: Command, reads: (feature: string | null) => boolean = everything): ModelState {
  const r = withUpgradePolicy(reads, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function refusal(model: ModelState, command: Command, reads: (feature: string | null) => boolean = everything): string {
  const r = withUpgradePolicy(reads, () => executeCommand(model, command));
  return r.ok ? "" : r.error.message;
}

/** A model with the leaves placed twice on one level. */
function placed(def: PartTypeDefinition = leaves(), values: PartInstance["values"] = {}): ModelState {
  let m = run(empty("positions"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 5000, y: 5000 }, mark: "FP-1", values });
  return run(m, { type: "place_part", partId: "fp-2", typeId: "leaves", levelId: "lvl-1", position: { x: 15000, y: 5000 }, mark: "FP-2", values });
}

function part(m: ModelState, id: string): PartInstance {
  const el = m.elements[id];
  if (el?.kind !== "part") throw new Error(`no part ${id}`);
  return el;
}

describe("a position names the values that put the part there", () => {
  it("the stored shape takes values and a sweep, and still reads positions written before", () => {
    const def = leaves();
    expect(issues(def)).toBe("");
    expect(partTypeDefinitionSchema.parse(JSON.parse(JSON.stringify(def))).positions).toEqual(def.positions);
    expect(partPositionSchema.safeParse({ id: "open", name: "Open", role: "open", envelopes: [] }).success).toBe(true);
    // Strict as before: a field it doesn't know is still refused.
    expect(partPositionSchema.safeParse({ id: "open", name: "Open", role: "open", envelopes: [], angle: 90 }).success).toBe(false);
  });

  it("the part is in the position its values match, and in none while it is between them", () => {
    const def = leaves();
    const at = (foldQ: number | undefined, positionId?: string) => currentPosition(def.positions, positionId, (name) => paramValue(def, foldQ === undefined ? {} : { fold_q: foldQ }, name))?.id ?? null;
    // No value written: the parameter's default (0) is the flat position.
    expect(at(undefined)).toBe("flat");
    expect(at(1)).toBe("folded");
    expect(at(0.4)).toBeNull();
    // A stale positionId doesn't put the part somewhere its values don't.
    expect(at(1, "flat")).toBe("folded");
    expect(at(0.4, "folded")).toBeNull();
    // Positions that name no values read as they always did.
    const plain: Positions = [
      { id: "shut", name: "Shut", role: "closed", envelopes: [] },
      { id: "open", name: "Open", role: "open", envelopes: [] },
    ];
    expect(currentPosition(plain, undefined)?.id).toBe("shut");
    expect(currentPosition(plain, "open", () => 0.4)?.id).toBe("open");
    // Mixed with one that names values: a part that has left its valued position is between positions, not back in the first listed.
    const mixed: Positions = [...plain, { id: "wide", name: "Wide", role: "open", envelopes: [], values: { fold_q: 1 } }];
    expect(currentPosition(mixed, "wide", () => 1)?.id).toBe("wide");
    expect(currentPosition(mixed, "wide", () => 0.4)).toBeNull();
    expect(currentPosition(mixed, "open", () => 0.4)?.id).toBe("open");
    expect(currentPosition(mixed, undefined, () => 0.4)?.id).toBe("shut");
  });

  it("what a position may not say, each in words", () => {
    const withPosition = (p: Positions[number]) => leaves((all) => [...all, p]);
    expect(issues(withPosition({ id: "half", name: "Half", role: "open", envelopes: [], values: { fold_q: 2 } }))).toMatch(/Half: .*1/);
    expect(issues(withPosition({ id: "half", name: "Half", role: "open", envelopes: [], values: { nope: 1 } }))).toMatch(/Half: 1200 x 2100 has no parameter nope/);
    expect(issues(withPosition({ id: "half", name: "Half", role: "open", envelopes: [], values: { leaf_width: 900 } }))).toMatch(/Half: leaf_width is a type parameter/);
    expect(issues(withPosition({ id: "half", name: "Half", role: "open", envelopes: [], values: { fold_deg: 45 } }))).toMatch(/Half: First leaf's angle from flat comes from its formula and can't be set/);
    expect(issues(withPosition({ id: "moving", name: "Moving", role: "travel", envelopes: [], values: { fold_q: 0.5 } }))).toMatch(/Moving is the travel between positions, so it names no values; give it a sweep/);
    expect(issues(withPosition({ id: "half", name: "Half", role: "open", envelopes: [], sweep: { param: "fold_q", from: 0, to: 1 } }))).toMatch(/Half is a position the part stays in, so it has no sweep/);
    // A value the parameter allows, where the part can't stand: the pivot's own limit stops it at 60°.
    const stopped = leaves((all) => [...all.filter((p) => p.role !== "travel"), { id: "most", name: "Most", role: "open", envelopes: [], values: { fold_q: 0.9 } }], (m) => ({ ...m, joints: m.joints.map((j) => (j.id === "pivot" && j.kind === "revolute" ? { ...j, limits: { min: 0, max: 60 } } : j)) }));
    expect(issues(stopped)).toMatch(/Most: the part can't be put there: "Pivot" is at 81°; it goes no further than 60°/);
  });
});

describe("set_part_position", () => {
  it("writes the position's values and its name to the part, for every part named", () => {
    const m = run(placed(), { type: "set_part_position", ids: ["fp-1", "fp-2"], position: "folded" });
    for (const id of ["fp-1", "fp-2"]) {
      expect(part(m, id).values).toMatchObject({ fold_q: 1 });
      expect(part(m, id).positionId).toBe("folded");
    }
    const back = run(m, { type: "set_part_position", ids: ["fp-1"], position: "flat" });
    expect(part(back, "fp-1").values).toMatchObject({ fold_q: 0 });
    expect(part(back, "fp-2").values).toMatchObject({ fold_q: 1 });
    // The shape follows: the first leaf stands at 90° where it lay flat.
    const def = leaves();
    const first = (id: string) => partBodyPoses(def, part(back, id).values).find((b) => b.id === "first")?.transform;
    expect(first("fp-1")?.[0]).toBeCloseTo(1, 9);
    expect(first("fp-2")?.[0]).toBeCloseTo(0, 9);
  });

  it("moving the part by its parameter afterwards leaves the name behind, not the envelopes wrong", () => {
    let m = run(placed(), { type: "set_part_position", ids: ["fp-1"], position: "folded" });
    m = run(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 0.3 } });
    const def = leaves();
    const p = part(m, "fp-1");
    expect(p.positionId).toBe("folded");
    expect(currentPosition(def.positions, p.positionId, (name) => paramValue(def, p.values, name))).toBeNull();
  });

  it("refuses a position the type doesn't have, the travel, and a type with none, with what to do", () => {
    const m = placed();
    expect(refusal(m, { type: "set_part_position", ids: ["fp-1"], position: "ajar" })).toMatch(/1200 x 2100 has no position ajar; FP-1 can be put in "flat" or "folded"/);
    expect(refusal(m, { type: "set_part_position", ids: ["fp-1"], position: "travel" })).toMatch(/Folding travel is the travel between positions, not one FP-1 stays in; put it in "flat" or "folded"/);
    const { positions: _none, ...bare } = leaves();
    expect(refusal(placed(bare), { type: "set_part_position", ids: ["fp-1"], position: "flat" })).toMatch(/FP-1 has no positions to be put in: its type, 1200 x 2100, names none/);
    expect(refusal(m, { type: "set_part_position", ids: ["lvl-1"], position: "flat" })).not.toBe("");
  });

  it("never writes a value the part would ignore: the same check set_parameters makes", () => {
    // A stored type whose position names a value out of the parameter's range (written by something that skipped the type check).
    const m = placed();
    const type = m.elements["leaves"];
    if (type?.kind !== "part_type") throw new Error("type");
    const odd: ModelState = { ...m, elements: { ...m.elements, leaves: { ...type, definition: { ...type.definition, positions: [...(type.definition.positions ?? []), { id: "past", name: "Past the stop", role: "open", envelopes: [], values: { fold_q: 3 } }] } } } };
    expect(refusal(odd, { type: "set_part_position", ids: ["fp-1"], position: "past" })).toMatch(/FP-1: /);
    expect(part(odd, "fp-1").values).not.toHaveProperty("fold_q", 3);
  });

  it("an older model server is refused in words, for the type and for the command", () => {
    const save = withUpgradePolicy(before, () => executeCommand(empty("old"), { type: "save_part_types", types: definitionTypes(leaves()) }));
    expect(save.ok).toBe(false);
    if (!save.ok) expect(save.error.message).toMatch(/older version that doesn't store positions that set values or sweep a range/);
    // Positions as they were stored before pass an older server.
    const plain = leaves(() => [{ id: "flat", name: "Flat", role: "closed", envelopes: [] }]);
    expect(withUpgradePolicy(before, () => executeCommand(empty("old"), { type: "save_part_types", types: definitionTypes(plain) })).ok).toBe(true);
    expect(refusal(placed(), { type: "set_part_position", ids: ["fp-1"], position: "folded" }, before)).toMatch(/Parts can't be put in a named position yet: .*older version that doesn't know this edit/);
    // The command is new whatever the position names: one with no values is refused for an older server too.
    expect(refusal(placed(plain), { type: "set_part_position", ids: ["fp-1"], position: "flat" }, before)).toMatch(/older version that doesn't know this edit/);
  });
});

describe("a placed part's own values and its travel", () => {
  // The leaves with the track's offset as a value each placed part sets: far enough off and the second leaf can't reach it folded.
  const offTrack = (): PartTypeDefinition => {
    const def = leaves(undefined, (m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, toleranceMm: 500, line: { ...c.line, at: { ...c.line.at, y: { param: "track_off" } } } } : c)) }));
    return { ...def, instanceParams: [...def.instanceParams, { name: "track_off", label: "Track offset", kind: "length", min: -1000, max: 1000, default: 0 }] };
  };

  it("a value inside its own range that leaves the part unable to make its travel is refused when it is written", () => {
    const def = offTrack();
    expect(issues(def)).toBe("");
    const m = placed(def);
    expect(refusal(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { track_off: -900 } })).toMatch(/FP-1: with these values it can't make its folding travel: at fold_q = 0\.\d+, .*can't close/);
    // A value it can travel with is taken, and its swept space follows.
    const ok = run(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { track_off: -50 } });
    expect(partClearances(ok, part(ok, "fp-1")).map((z) => z.id)).toEqual(["travel.swept"]);
  });

  it("placing a part makes the same check: it is never stored without its swept space", () => {
    const def = offTrack();
    const m = run(empty("place-stuck"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    expect(refusal(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -900 } })).toMatch(/FP-1: with these values it can't make its folding travel: at fold_q = 0\.\d+, .*can't close/);
    const ok = run(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -50 } });
    expect(partClearances(ok, part(ok, "fp-1")).map((z) => z.id)).toEqual(["travel.swept"]);
  });

  it("a planned part is held to the same check when it is given its place", () => {
    const def = offTrack();
    let m = run(empty("plan-stuck"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = run(m, { type: "plan_part", partId: "fp-1", typeId: "leaves", partType: def, mark: "FP-1", values: { track_off: -900 } });
    expect(refusal(m, { type: "place_planned_part", partId: "fp-1", levelId: "lvl-1", position: { x: 0, y: 0 } })).toMatch(/FP-1: with these values it can't make its folding travel: at fold_q = 0\.\d+, .*can't close/);
    const ok = run(run(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { track_off: -50 } }), { type: "place_planned_part", partId: "fp-1", levelId: "lvl-1", position: { x: 0, y: 0 } });
    expect(partClearances(ok, part(ok, "fp-1")).map((z) => z.id)).toEqual(["travel.swept"]);
  });

  it("an edit of a part type is held to the check for every part placed from it", () => {
    // The pivot's stop as a type value: lowering it to 45° would leave a part placed folded (90°) past it. The type itself
    // names no position or travel past 45°, so only the placed part is.
    const stopped = leaves((all) => all.filter((p) => p.id === "flat"), (m) => ({ ...m, joints: m.joints.map((j) => (j.id === "pivot" && j.kind === "revolute" ? { ...j, limits: { min: 0, max: { param: "pivot_stop" } } } : j)) }));
    const def: PartTypeDefinition = { ...stopped, typeParams: [...stopped.typeParams, { name: "pivot_stop", label: "Pivot stop", kind: "angle", min: 0, max: 90 }], typeValues: { ...stopped.typeValues, pivot_stop: 90 } };
    expect(issues(def)).toBe("");
    const m = placed(def, { fold_q: 1 });
    expect(refusal(m, { type: "set_parameters", id: "leaves", scope: "type", values: { pivot_stop: 45 } })).toMatch(/FP-1: with these values it can't stand as they say: "Pivot" is at 90°; it goes no further than 45°/);
    const lowered = { ...def, typeValues: { ...def.typeValues, pivot_stop: 45 } };
    expect(refusal(m, { type: "save_part_types", types: [{ typeId: "leaves", definition: lowered }] })).toMatch(/FP-1: with these values it can't stand as they say/);
    // Folded back to flat, the same edit is taken.
    const flat = run(run(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 0 } }), { type: "set_parameters", id: "fp-2", scope: "instance", values: { fold_q: 0 } });
    expect(run(flat, { type: "set_parameters", id: "leaves", scope: "type", values: { pivot_stop: 45 } })).toBeDefined();
  });

  it("a refusal in a metric model says its lengths in millimetres, as the model is shown", () => {
    const def = offTrack();
    const metric = { ...empty("place-metric"), settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" as const } };
    const m = run(metric, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    const said = refusal(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -900 } });
    expect(said).toMatch(/can't close: .*\d mm/);
    expect(said).not.toMatch(/\d'-|\d"/);
    // The same part in a model shown in feet and inches says feet and inches: the two answers are kept apart.
    const imperial = run(empty("place-imperial"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    expect(refusal(imperial, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -900 } })).toMatch(/can't close: .*\d'-\d+/);
  });

  it("a position the type allows can still be one a placed part's own stop refuses: put there, it is refused", () => {
    // The pivot's stop is each placed part's own; "folded" (90°) is past a 45° stop, though not past the type's default.
    const stopped = leaves(
      (all) => all.filter((p) => p.role !== "travel"),
      (m) => ({ ...m, joints: m.joints.map((j) => (j.id === "pivot" && j.kind === "revolute" ? { ...j, limits: { min: 0, max: { param: "pivot_stop" } } } : j)) }),
    );
    const def: PartTypeDefinition = { ...stopped, instanceParams: [...stopped.instanceParams, { name: "pivot_stop", label: "Pivot stop", kind: "angle", min: 0, max: 90, default: 90 }] };
    expect(issues(def)).toBe("");
    const m = placed(def, { pivot_stop: 45 });
    expect(refusal(m, { type: "set_part_position", ids: ["fp-1"], position: "folded" })).toMatch(/FP-1: with these values it can't stand as they say: "Pivot" is at 90°; it goes no further than 45°/);
    expect(part(m, "fp-1").values).not.toHaveProperty("fold_q", 1);
    // And setting the value directly is refused the same way.
    expect(refusal(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 1 } })).toMatch(/it goes no further than 45°/);
    expect(run(m, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 0.5 } })).toBeDefined();
  });

  it("a body that isn't loaded yet doesn't keep the sweep from answering once it is", () => {
    const store = new ImportedBodyStore();
    setImportedBodySource(store);
    try {
      const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:handle", mmPerUnit: 1 };
      const def = leaves(undefined, (m) => ({ ...m, features: [...m.features, { kind: "imported" as const, id: "handle", name: "Handle", operation: "join" as const, body: ref, at: { x: 1500, y: 0, z: 100 } }], bodies: m.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "handle"] } : b)) }));
      const sweep = { param: "fold_q", from: 0, to: 1 } as const;
      expect(partSweep(def, {}, sweep, "medium")).toMatchObject({ why: expect.stringMatching(/isn't loaded here/), unloaded: true });
      // Not loaded here says nothing about the part's values: placing it isn't refused for that.
      const m = run(empty("unloaded-handle"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
      expect(run(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1" })).toBeDefined();
      const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
      store.put(ref.contentHash, { fine: { positions, indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), triangleCount: 4, bounds: { min: [0, 0, 0], max: [10, 10, 10] } } });
      expect("refusedAt" in partSweep(def, {}, sweep, "medium")).toBe(false);
    } finally {
      setImportedBodySource(null);
    }
  });

  it("a body that isn't loaded doesn't hide a joint or closure the values can't make further on", () => {
    setImportedBodySource(new ImportedBodyStore());
    try {
      const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:handle", mmPerUnit: 1 };
      const base = offTrack();
      const model = base.model;
      if (!model || !isPartModel3(model)) throw new Error("schema 3");
      const def: PartTypeDefinition = { ...base, model: { ...model, features: [...model.features, { kind: "imported" as const, id: "handle", name: "Handle", operation: "join" as const, body: ref, at: { x: 1500, y: 0, z: 100 } }], bodies: model.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "handle"] } : b)) } };
      const m = run(empty("unloaded-stuck"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
      expect(refusal(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -900 } })).toMatch(/FP-1: with these values it can't make its folding travel: at fold_q = 0\.\d+, .*can't close/);
      // Values it can travel with are still taken: the file not being here refuses nothing.
      expect(run(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1", values: { track_off: -50 } })).toBeDefined();
    } finally {
      setImportedBodySource(null);
    }
  });

  it("a formula that fails on a parameter the model never reads doesn't stop the sweep", () => {
    const def = leaves();
    const odd: PartTypeDefinition = { ...def, instanceParams: [...def.instanceParams, { name: "gain", label: "Gain", kind: "number", formula: "1 / fold_q" }] };
    const r = partSweep(odd, {}, { param: "fold_q", from: 0, to: 1 });
    expect("refusedAt" in r).toBe(false);
  });
});

const oneStep = { param: "fold_q", from: 0, to: 1, steps: 1 } as const;

async function withPartMeshes(check: () => void): Promise<void> {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  try {
    check();
  } finally {
    setPartMeshProvider(null);
  }
}

function slideLeaf(left: number, right: number, along: "x" | "y", value: Dim = { param: "fold_q" }, fixed = true) {
  const x = (u: Dim | undefined) => u === 0 ? left : right;
  return leaves(undefined, (m) => ({
    ...m,
    closures: [],
    sketches: m.sketches.map((s) => s.id !== "first" ? s : {
      ...s,
      points: s.points.map((p) => ({ ...p, u: x(p.u) })),
      constraints: fixed ? s.constraints.map((c) => c.kind === "fix" ? { ...c, u: x(c.u) } : c) : [],
    }),
    features: m.features.filter((f) => f.id === "first_leaf"),
    bodies: [m.bodies[0]!],
    joints: [{ kind: "prismatic", id: "slide", name: "Slide", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along }, value }],
  }));
}

it.each([true, false])("encloses the medium mesh vertices of a 160 degree bend (moving bend %s)", async (moving) => {
  const angle = 160 * Math.PI / 180;
  const def = leaves(undefined, (m) => ({ ...m, closures: [],
    sketches: [...m.sketches, { id: "path", name: "Bend", plane: "front_path", constraints: [],
      points: [{ id: "c", u: -1000, v: 0 }, { id: "s", u: 0, v: 0 }, { id: "e", u: 1000 * (Math.cos(angle) - 1), v: 1000 * Math.sin(angle) }],
      entities: [{ kind: "arc", id: "bend", center: "c", start: "s", end: "e" }] }],
    referencePlanes: [...m.referencePlanes, { id: "front_path", name: "Path plane", axis: "y", offset: 0 }],
    features: [{ kind: "sweep", id: "curve", name: "Curved rail", operation: "join", profile: "first_outline", path: { sketch: "path", edges: ["bend"] } },
      { kind: "extrude", id: "tab", name: "Tab", operation: "join", profile: "second_outline", start: 0, end: 10 }],
    bodies: [{ id: "slide", name: "Slide", features: [moving ? "curve" : "tab"] }],
    joints: [{ kind: "prismatic", id: "travel", name: "Slide", parent: "ground", child: "slide", axis: { at: { x: 1800, y: 0, z: 0 }, along: "y" },
      value: { formula: moving ? "fold_q" : "abs(fold_q)" }, limits: { min: 0, max: 1 } }],
  }));
  expect(issues(def)).toBe("");
  await withPartMeshes(() => {
    const r = partSweep(def, {}, oneStep, "medium");
    if ("refusedAt" in r) throw new Error(r.why);
    expect(Boolean(r.uncertified)).toBe(!moving);
    const box = moving ? r.bounds : r.reach!;
    const mesh = partMesh(def, { fold_q: 0.5 }, "medium");
    expect(mesh.bounds.max[2]).toBeGreaterThan(2180);
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(mesh.positions[i]).toBeGreaterThanOrEqual(box.min[i % 3]! - 0.001);
      expect(mesh.positions[i]).toBeLessThanOrEqual(box.max[i % 3]! + 0.001);
    }
  });
});

it.each([[1e17, 224], [-1e17, 224], [1e16, 2]])("encloses the medium mesh of a revolve starting at %s degrees over %s degrees", async (startAngle, span) => {
  const def = leaves(undefined, (m) => ({ ...m, closures: [],
    sketches: m.sketches.map((s) => s.id !== "first" ? s : { ...s, points: [...s.points, { id: "axis_a", u: 0, v: 0 }, { id: "axis_b", u: 0, v: 40 }],
      entities: [...s.entities, { kind: "line", id: "axis", a: "axis_a", b: "axis_b", construction: true }] }),
    features: [{ kind: "revolve", id: "first_leaf", name: "Revolved leaf", operation: "join", profile: "first_outline", axis: "axis", startAngle, endAngle: startAngle + span }],
    bodies: [m.bodies[0]!],
    joints: [{ kind: "prismatic", id: "slide", name: "Slide", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { param: "fold_q" } }],
  }));
  expect(issues(def)).toBe("");
  await withPartMeshes(() => {
    const r = partSweep(def, {}, oneStep, "medium");
    if ("refusedAt" in r) throw new Error(r.why);
    expect(r.uncertified).toBeUndefined();
    const mesh = partMesh(def, { fold_q: 0.5 }, "medium");
    expect(mesh.triangleCount).toBeGreaterThan(0);
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(mesh.positions[i]).toBeGreaterThanOrEqual(r.bounds.min[i % 3]!);
      expect(mesh.positions[i]).toBeLessThanOrEqual(r.bounds.max[i % 3]!);
    }
  });
});

it("encloses the posed float32 mesh of a sub-guard 0.0002 mm slide", async () => {
  const def = slideLeaf(99900 + 0.0041, 100000 + 0.0041, "x", { formula: "0.0002 * fold_q" });
  expect(issues(def)).toBe("");
  await withPartMeshes(() => {
    const result = partSweep(def, {}, oneStep, "medium");
    if ("refusedAt" in result) throw new Error(result.why);
    expect(result.uncertified).toBeUndefined();
    const x = partMesh(def, { fold_q: 0.5 }, "medium").bounds.max[0];
    expect(x).toBe(100000.0078125);
    expect(result.bounds.byBody["first"]?.max[0]).toBeGreaterThanOrEqual(x);
  });
});

it("qualifies a slide whose float32 mesh rounds outside its box at 800 million mm", async () => {
  const def = slideLeaf(800_000_008, 800_000_033, "y", { param: "fold_q" }, false);
  expect(issues(def)).toBe("");
  await withPartMeshes(() => {
    const r = partSweep(def, {}, oneStep, "medium");
    if ("refusedAt" in r) throw new Error(r.why);
    expect(r.bounds.max[0]).toBe(800_000_033);
    expect(partMesh(def, { fold_q: 0.5 }, "medium").bounds.max[0]).toBe(800_000_064);
    expect(r.uncertified).toMatch(/rounding/);
    expect(r.reach).toBeUndefined();
  });
});

it("encloses the profile construction error at a near-zero edge on a perpendicular slide", async () => {
  const def = slideLeaf(-99.9998, 0.0002, "y");
  expect(issues(def)).toBe("");
  const analytic = partSweep(def, {}, oneStep, "medium");
  if ("refusedAt" in analytic) throw new Error(analytic.why);
  expect(analytic.bounds.byBody["first"]?.max[0]).toBe(0.0002);
  await withPartMeshes(() => {
    const checkEnclosure = () => {
      const result = partSweep(def, {}, oneStep, "medium");
      if ("refusedAt" in result) throw new Error(result.why);
      expect(result.uncertified).toBeUndefined();
      const edge = partMesh(def, { fold_q: 0.5 }, "medium").bounds.max[0];
      const required = Math.max(0.0002, edge);
      expect(result.bounds.byBody["first"]?.max[0]).toBeGreaterThanOrEqual(required);
      expect(result.bounds.max[0]).toBeGreaterThanOrEqual(required);
      return edge;
    };
    // Manifold 4 preserves the profile until Float32 storage rounds this edge inward.
    expect(checkEnclosure()).toBe(Math.fround(0.0002));

    // Replay the outward profile error from Manifold 3 with a real rest mesh. This
    // exceeds storage rounding alone, so the sweep must consult the represented body.
    const oldEdge = 0.00020000338554382324;
    const rest = partMesh(slideLeaf(-99.9998, oldEdge, "y"), { fold_q: 0 }, "medium");
    setPartMeshProvider({
      get: () => rest,
      pieces: () => { throw new Error("pieces are unused by partSweep"); },
    });
    expect(checkEnclosure()).toBeGreaterThan(0.0002);
  });
});

describe("a travel position sweeps a parameter range", () => {
  const W = 1200;
  const T = 40;
  const H = 2100;
  const sweep = { param: "fold_q", from: 0, to: 1 } as const;

  it("the range is tested at evenly spaced values, the two ends exactly", () => {
    expect(sweepSteps(sweep)).toBe(DEFAULT_SWEEP_STEPS);
    expect(sweepSteps({ ...sweep, steps: 900 })).toBe(900);
    expect(sweepValue({ param: "a", from: 0.1, to: 0.7, steps: 3 }, 0)).toBe(0.1);
    expect(sweepValue({ param: "a", from: 0.1, to: 0.7, steps: 3 }, 3)).toBe(0.7);
    expect(sweepValue({ param: "a", from: 0.1, to: 0.7, steps: 3 }, 1)).toBeCloseTo(0.3, 12);
  });

  it("the swept box holds every position of every body, and is no bigger than it says", () => {
    const def = leaves();
    const swept = partSweptBounds(def, {}, sweep);
    expect(swept.states).toBe(DEFAULT_SWEEP_STEPS + 1);
    // The leaves' exact reach, from the closed form: the first leaf's back corner swings out to -T; the second's far corner
    // is furthest along the track just after it starts to turn (2W cos a + T sin a); and the hinge side stands furthest
    // from the track when the first leaf's diagonal is square to it (W sin a + T cos a).
    // The track (the fixed piece) is 50 wide about the pivot line, and stays still.
    const exact = { min: [-T, -25, 0], max: [Math.hypot(2 * W, T), Math.hypot(W, T), H + 50] };
    expect(swept.missedMm).toBeGreaterThan(0);
    // Each body has its own bound: the still track none, the second leaf (whose free end runs the track) the most.
    expect(swept.missedByBody["ground"]).toBe(0);
    expect(swept.missedByBody["second"]).toBe(swept.missedMm);
    expect(swept.missedByBody["first"]).toBeLessThan(swept.missedMm);
    // The same run is kept for every part of the type in the same state.
    expect(partSweep(def, {}, sweep)).toBe(partSweep(def, { fold_q: 0.5 }, sweep));
    // And for every caller: the leaves draw the same at every detail level, and the units only say a refusal (the write check asks in the
    // model's units, clearance and lint at their own detail).
    expect(partSweep(def, {}, sweep, "medium")).toBe(partSweep(def, {}, sweep, "fine"));
    expect(partSweep(def, {}, sweep, "fine", "metric")).toBe(partSweep(def, {}, sweep));
    for (const a of [0, 1]) {
      expect(swept.min[a]).toBeLessThanOrEqual((exact.min[a] ?? 0) + 1e-9);
      expect(swept.max[a]).toBeGreaterThanOrEqual((exact.max[a] ?? 0) - 1e-9);
      // Generous by no more than the bound it reports.
      expect((exact.min[a] ?? 0) - (swept.min[a] ?? 0)).toBeLessThanOrEqual(swept.missedMm + 1e-9);
      expect((swept.max[a] ?? 0) - (exact.max[a] ?? 0)).toBeLessThanOrEqual(swept.missedMm + 1e-9);
    }
    // The still track isn't grown at all: its edge is the box's edge.
    expect(swept.min[1]).toBe(-25);
    // Nothing moves up or down, so the box isn't grown that way.
    expect(swept.min[2]).toBe(0);
    expect(swept.max[2]).toBe(H + 50);
    // A corner at a state between two tested ones is still inside.
    for (let i = 0; i <= 2000; i++) {
      for (const body of partBodyPoses(def, { fold_q: i / 2000 })) {
        const m = body.transform;
        for (const b of body.drawnBounds) {
          for (const x of [b.min[0], b.max[0]]) {
            for (const y of [b.min[1], b.max[1]]) {
              const px = m[0] * x + m[4] * y + m[12];
              const py = m[1] * x + m[5] * y + m[13];
              expect(px).toBeGreaterThanOrEqual(swept.min[0] - 1e-9);
              expect(px).toBeLessThanOrEqual(swept.max[0] + 1e-9);
              expect(py).toBeGreaterThanOrEqual(swept.min[1] - 1e-9);
              expect(py).toBeLessThanOrEqual(swept.max[1] + 1e-9);
            }
          }
        }
      }
    }
  });

  it("a full turn in one step is never a step of no turn: the joint's own travel counts, not where it ends", () => {
    // The pivot made a full revolution over the sweep: in one step its two ends are the same pose.
    const spin = (steps: number) =>
      partSweep(leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j) => (j.kind !== "revolute" ? j : j.id === "pivot" ? { kind: "revolute" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: j.axis, value: { formula: "360 * fold_q" } } : { ...j, value: 0 })) })), {}, { param: "fold_q", from: 0, to: 1, steps });
    expect(spin(1)).toMatchObject({ why: expect.stringMatching(/a joint turns 360° in one step/) });
    // In quarter turns, the box holds the whole circle the far end sweeps (radius 2W).
    const quarter = spin(4);
    if ("refusedAt" in quarter) throw new Error(quarter.why);
    expect(quarter.bounds.largestTurnDeg).toBeCloseTo(90, 9);
    for (const a of [0, 1]) {
      expect(quarter.bounds.max[a]).toBeGreaterThanOrEqual(2 * W);
      expect(quarter.bounds.min[a]).toBeLessThanOrEqual(-2 * W);
    }
  });

  it("two slides one after the other in one step: the corner of the path is bounded by the nearer end, not half the chord", () => {
    // Over one step the first leaf slides 1000 along x, then the second slides 1000 along y on it: a point goes (0, 0) to
    // (1000, 0) to (1000, 1000). At the corner it is 1000 from both ends; half the chord is only 707.
    const slides = leaves(undefined, (m) => ({
      ...m,
      closures: [],
      joints: [
        { kind: "prismatic" as const, id: "pivot", name: "Along", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along: "x" as const }, value: { formula: "1000 * min(2 * fold_q, 1)" } },
        { kind: "prismatic" as const, id: "fold", name: "Across", parent: "first", child: "second", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" as const }, value: { formula: "1000 * max(2 * fold_q - 1, 0)" } },
      ],
    }));
    const one = partSweptBounds(slides, {}, { param: "fold_q", from: 0, to: 1, steps: 1 });
    expect(one.missedByBody["second"]).toBeCloseTo(1000, 9);
    expect(one.missedByBody["first"]).toBeCloseTo(500, 9);
    // Slides move nothing up or down, so the box isn't grown that way.
    expect(one.min[2]).toBe(0);
  });

  it("a joint value that turns back between two tested states is answered, but never certified", () => {
    // 360 q (1 - q) is 0 at both ends of one step and 90° in the middle: the two samples are one pose, the leaf is not.
    const back = leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j) => (j.kind !== "revolute" ? j : j.id === "pivot" ? { kind: "revolute" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: j.axis, value: { formula: "360 * fold_q * (1 - fold_q)" } } : { ...j, value: 0 })) }));
    for (const steps of [1, 180]) {
      const r = partSweep(back, {}, { ...sweep, steps });
      if ("refusedAt" in r) throw new Error(r.why);
      expect(r.uncertified).toMatch(/"Pivot"'s angle isn't a straight line in fold_q/);
    }
  });

  it("an axis that moves with the driver is never certified, though every joint value stays put", () => {
    // Held at 90°, the pivot itself runs 1000 along x: a corner goes (0, 1200) to (1000, 200), 707 from both ends half way.
    const moving = leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j) => (j.kind !== "revolute" ? j : j.id === "pivot" ? { kind: "revolute" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: { ...j.axis, at: { ...j.axis.at, x: { formula: "1000 * fold_q" } } }, value: 90 } : { ...j, value: 0 })) }));
    const r = partSweep(moving, {}, { ...sweep, steps: 1 });
    if ("refusedAt" in r) throw new Error(r.why);
    expect(r.uncertified).toMatch(/"Pivot"'s axis moves as fold_q does/);
    // Nor can its links' reach be bounded: a check takes it as reaching anywhere.
    expect(r).not.toHaveProperty("reach");
  });

  it("a closure that moves its own points with the driver is never certified", () => {
    const def = leaves(undefined, (m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, line: { ...c.line, at: { ...c.line.at, y: { formula: "100 * fold_q" } } } } : c)) }));
    const r = partSweep(def, {}, sweep);
    if ("refusedAt" in r) throw new Error(r.why);
    expect(r.uncertified).toMatch(/closure "Second leaf's free end on the track" solves joints/);
  });

  it("turns about one axis that undo each other each count their own step, and no turn reaches past the links it turns", () => {
    // Eight bodies on one axis, each turning +90 q then -90 q on the last: the eighth never moves, but each turn reads the
    // driver on its own, and two values that each read it needn't cancel between tested states (Fable r4c probe).
    const chain = (value: (k: number) => string) =>
      leaves(undefined, (m) => ({
        ...m,
        closures: [],
        features: [...m.features.filter((f) => f.id === "track_rail"), ...[1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ kind: "extrude" as const, id: `leaf_${k}`, name: `Leaf ${k}`, operation: "join" as const, profile: "second_outline", start: 0, end: { param: "leaf_height" } }))],
        bodies: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ id: `b${k}`, name: `Body ${k}`, features: [`leaf_${k}`] })),
        joints: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ kind: "revolute" as const, id: `j${k}`, name: `Joint ${k}`, parent: k === 1 ? "ground" : `b${k - 1}`, child: `b${k}`, axis: { at: { x: 0, y: 0, z: 0 }, along: "z" as const }, value: { formula: value(k) } })),
      }));
    const straight = partSweptBounds(chain((k) => (k % 2 ? "90 * fold_q" : "-90 * fold_q")), {}, { ...sweep, steps: 1 });
    // The first body turns a quarter turn: half its far corner's arc.
    const far = Math.hypot(2 * W, T);
    expect(straight.missedByBody["b1"]).toBeCloseTo(((Math.PI / 2) * far) / 2, 6);
    // The eighth is carried by eight quarter turns, each with a radius no more than the links reach: the corner's own
    // distance from the one axis. That is the plain capped bound, the same whether the values are straight lines or not.
    expect(straight.missedByBody["b8"]).toBeCloseTo((8 * (Math.PI / 2) * far) / 2, 6);
    const curved = partSweptBounds(chain((k) => (k % 2 ? "90 * sqrt(fold_q)" : "-90 * sqrt(fold_q)")), {}, { ...sweep, steps: 1 });
    expect(curved.missedByBody["b8"]).toBeCloseTo(straight.missedByBody["b8"] ?? NaN, 6);
  });

  it("more steps, a tighter box: the bound halves as the steps double", () => {
    const def = leaves();
    const coarse = partSweptBounds(def, {}, { ...sweep, steps: 90 });
    const fine = partSweptBounds(def, {}, { ...sweep, steps: 180 });
    expect(fine.missedMm / coarse.missedMm).toBeCloseTo(0.5, 2);
    // A step is half a degree of the pivot and a degree of the fold hinge. The free end runs 2W sin(a) da along the track, up to
    // 2W (pi / 360) a step; the bound takes the two joints one after the other (the hinge's 1 deg arc, then the pivot's half
    // degree over the whole leaf pair), so it is half of about twice that: never less than the end's own move, never more.
    expect(fine.missedMm).toBeGreaterThan((2 * W * (Math.PI / 360)) / 2);
    expect(fine.missedMm).toBeLessThan(2 * (W + T) * (Math.PI / 360));
    // Never looser than round 2's 21.04 mm for these leaves at 180 steps.
    expect(fine.missedMm).toBeLessThanOrEqual(21.05);
  });

  it("a part turned over or stood on its side keeps the swept space where its mount puts it", () => {
    const at = (mount: "turned_over" | "on_side", offsetMm: number) => {
      const m = run(run(empty("mounted-travel"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }), { type: "place_part", partId: "fp-1", typeId: "leaves", partType: leaves(), levelId: "lvl-1", position: { x: 5000, y: 5000 }, offsetMm, mount, mark: "FP-1" });
      const z = partClearances(m, part(m, "fp-1")).find((c) => c.id === "travel.swept");
      if (!z) throw new Error("no swept envelope");
      return z;
    };
    const swept = partSweptBounds(leaves(), {}, sweep);
    // Turned over at 3000 mm, the leaves and their track (H + 50 tall) hang below it: (x, y, z) -> (x, -y, -z).
    const over = at("turned_over", 3000);
    expect(over.bottomMm).toBeCloseTo(3000 - swept.max[2], 9);
    expect(over.topMm).toBeCloseTo(3000 - swept.min[2], 9);
    expect(over.min[1]).toBeCloseTo(-swept.max[1], 9);
    // On its side, (x, y, z) -> (-z, y, x): the travel's reach along x stands up.
    const side = at("on_side", 0);
    expect(side.bottomMm).toBeCloseTo(swept.min[0], 9);
    expect(side.topMm).toBeCloseTo(swept.max[0], 9);
    expect(side.min[0]).toBeCloseTo(-swept.max[2], 9);
  });

  it("the placed part keeps the swept space clear in whatever position it is, as a travel envelope", () => {
    const def = leaves();
    const m = placed(def);
    const zones = partClearances(m, part(m, "fp-1"));
    expect(zones.map((z) => z.id)).toEqual(["travel.swept"]);
    const [z] = zones;
    const swept = partSweptBounds(def, {}, sweep);
    expect(z?.purpose).toBe("keep_out");
    expect(z?.name).toBe("Folding travel");
    // The side the leaves fold out toward is the one the swept space reaches furthest beyond the flat leaves.
    expect(z?.face).toBe("left");
    expect(z?.min).toEqual(swept.min);
    expect(z?.max).toEqual(swept.max);
    expect(z?.corners[0]).toEqual({ x: 5000 + swept.min[0], y: 5000 + swept.min[1] });
    // The same space when the part is folded.
    const folded = run(m, { type: "set_part_position", ids: ["fp-1"], position: "folded" });
    expect(partClearances(folded, part(folded, "fp-1")).map((c) => [c.id, c.min, c.max])).toEqual([["travel.swept", swept.min, swept.max]]);
    // A purpose of its own is kept.
    const service = leaves((all) => all.map((p) => (p.sweep ? { ...p, sweep: { ...p.sweep, purpose: "service_access" } } : p)));
    const sm = placed(service);
    expect(partClearances(sm, part(sm, "fp-1"))[0]?.purpose).toBe("service_access");
  });

  it("what a sweep may not say, each in words", () => {
    const withSweep = (s: NonNullable<Positions[number]["sweep"]>, model?: (m: PartModel3) => PartModel3) => leaves((all) => all.map((p) => (p.role === "travel" ? { ...p, sweep: s } : p)), model);
    expect(issues(withSweep({ param: "fold_q", from: 0.5, to: 0.5 }))).toMatch(/Folding travel sweeps fold_q from 0.5 to 0.5: a sweep needs two different ends/);
    expect(issues(withSweep({ param: "nope", from: 0, to: 1 }))).toMatch(/Folding travel sweeps nope, which isn't a parameter of the part/);
    expect(issues(withSweep({ param: "leaf_width", from: 900, to: 1200 }))).toMatch(/sweeps leaf_width, which is a type parameter; a sweep drives a parameter each placed part sets/);
    expect(issues(withSweep({ param: "fold_deg", from: 0, to: 90 }))).toMatch(/sweeps First leaf's angle from flat, which comes from its formula and can't be set; sweep the parameter it reads/);
    expect(issues(withSweep({ param: "fold_q", from: 0, to: 1, reportAs: "nope" }))).toMatch(/Folding travel's sweep reads as nope, which isn't a parameter of the part; name a number, a length or an angle the driver feeds/);
    expect(issues(withSweep({ param: "fold_q", from: 0, to: 1, reportAs: "fold_deg" }))).toBe("");
    expect(issues(withSweep({ param: "fold_q", from: 0, to: 1.5 }))).toMatch(/Folding travel's sweep goes outside what the parameter allows: /);
    // A range the part can't travel is said when the type is checked, with the state it stops at.
    const short = withSweep({ param: "fold_q", from: 0, to: 1 }, (m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, line: { ...c.line, at: { ...c.line.at, y: -100 } } } : c)) }));
    expect(issues(short)).toMatch(/Folding travel can't be swept: at fold_q = 0\.\d+, .*can't close/);
    // No box is made up for it (a type stored that way by something that skipped the check).
    const good = placed();
    const type = good.elements["leaves"];
    if (type?.kind !== "part_type") throw new Error("type");
    const sm: ModelState = { ...good, elements: { ...good.elements, leaves: { ...type, definition: short } } };
    expect(partClearances(sm, part(sm, "fp-1"))).toEqual([]);
    // One step may not turn a joint more than a quarter turn: the steps would be too coarse to stand for the motion.
    // The pivot turns a quarter turn in all, but the fold hinge a half turn, so one step is refused and two are not.
    expect(partSweep(leaves(), {}, { param: "fold_q", from: 0, to: 1, steps: 1 })).toMatchObject({ why: expect.stringMatching(/a joint turns 180° in one step/) });
    const twoSteps = partSweptBounds(leaves(), {}, { param: "fold_q", from: 0, to: 1, steps: 2 });
    expect(twoSteps.largestTurnDeg).toBeCloseTo(90, 9);
    // At a quarter turn a step, the first leaf's far corner swings an eighth of a circle about the pivot: the bound is half that arc.
    expect(twoSteps.missedByBody["first"]).toBeCloseTo((Math.hypot(W, T) * (Math.PI / 4)) / 2, 6);
    // A sweep may not drive a parameter that changes a body's drawn shape (motion reuses rest-frame body solids).
    const shapeDriver = leaves(
      (all) => all.map((p) => (p.role === "travel" ? { ...p, sweep: { param: "stretch", from: 0, to: 100 } } : p)),
      (m) => ({ ...m, features: m.features.map((f) => (f.id === "track_rail" && f.kind === "extrude" ? { ...f, end: { formula: "50 + stretch" } } : f)) }),
    );
    const shapeDriverDef: PartTypeDefinition = { ...shapeDriver, instanceParams: [...shapeDriver.instanceParams, { name: "stretch", label: "Stretch", kind: "length", min: 0, max: 200, default: 0 }] };
    expect(issues(shapeDriverDef)).toMatch(/Folding travel sweeps Stretch, which changes a body's drawn shape rather than only moving its joints/);
    const spun = withSweep({ param: "fold_q", from: 0, to: 1, steps: 1 }, (m) => ({ ...m, closures: [], joints: m.joints.map((j) => (j.kind !== "revolute" ? j : j.id === "pivot" ? { kind: "revolute" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: j.axis, value: { param: "fold_q", scale: 135 } } : { ...j, value: 0 })) }));
    expect(issues(spun)).toMatch(/Folding travel can't be swept: .*a joint turns 135° in one step, .*give the sweep more steps/);
    expect(issues({ ...spun, positions: spun.positions?.map((p) => (p.sweep ? { ...p, sweep: { ...p.sweep, steps: 2 } } : p)) })).toBe("");
    // The swept space is the position's envelope "swept"; a drawn one can't take the id.
    const clash = leaves((all) => all.map((p) => (p.role === "travel" ? { ...p, envelopes: [{ id: "swept", name: "Drawn", purpose: "keep_out", face: "left" as const, depth: 100 }] } : p)));
    expect(issues(clash)).toMatch(/Folding travel has a sweep, whose space is its envelope "swept"; give the envelope drawn with that id another/);
    // A part with no bodies and joints has nothing to sweep.
    const drain = exampleFloorDrain();
    const param = drain.instanceParams.find((p) => !p.formula && (p.kind === "number" || p.kind === "length" || p.kind === "angle"));
    if (param) {
      const fixed: PartTypeDefinition = { ...drain, positions: [{ id: "shut", name: "Shut", role: "closed", envelopes: [] }, { id: "moving", name: "Moving", role: "travel", envelopes: [], sweep: { param: param.name, from: param.min ?? 1, to: (param.min ?? 1) + 1 } }] };
      expect(issues(fixed)).toMatch(/Moving has a sweep, and a sweep is worked out from a part's bodies and joints; this part has none/);
    }
  });
});

describe("a sweep is certified only when every joint, axis, limit and closure is on the allowlist", () => {
  const sweep = { param: "fold_q", from: 0, to: 1 } as const;
  const one = { ...sweep, steps: 1 } as const;
  /** The leaves with no closure: the pivot as given, the fold hinge held at 0. */
  const pivotOnly = (pivot: Partial<Extract<PartModel3["joints"][number], { kind: "revolute" }>>, extra: PartTypeDefinition["instanceParams"] = []): PartTypeDefinition => {
    const def = leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j) => (j.kind !== "revolute" ? j : j.id === "pivot" ? { kind: "revolute" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: j.axis, value: 0, ...pivot } : { ...j, value: 0 })) }));
    return { ...def, instanceParams: [...def.instanceParams, ...extra] };
  };
  const answered = (def: PartTypeDefinition, s: Parameters<typeof partSweep>[2] = one) => {
    const r = partSweep(def, {}, s);
    if ("refusedAt" in r) throw new Error(r.why);
    return r;
  };

  const fixedTrack = (value: string, steps?: number, limit?: number): PartTypeDefinition => leaves(
    (ps) => ps.map((p) => p.sweep ? { ...p, sweep: { ...p.sweep, steps } } : p),
    (m) => ({ ...m,
      joints: [
        { kind: "revolute", id: "pivot", name: "Crank", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: value } },
        { kind: "revolute", id: "fold", name: "Hinge", parent: "first", child: "second", axis: { at: { x: 1000, y: 0, z: 0 }, along: "z" }, ...(limit === undefined ? {} : { limits: { min: 0, max: limit } }) },
      ],
      closures: [{ kind: "on_line", id: "track", name: "Pin on fixed track", point: { body: "second", at: { x: 2000, y: 0, z: 0 } },
        line: { body: "ground", at: { x: 1000 * Math.sqrt(3), y: 0, z: 0 }, along: { x: -1, y: 1, z: 0 } }, solve: { joints: ["fold"], branch: 1 } }],
    }),
  );

  it("qualifies a solved hinge that turns back inside one step on a fixed track", () => {
    const def = fixedTrack("-30 + 60 * fold_q", 1);
    expect(issues(def)).toBe("");
    const hinge = (r: ReturnType<typeof answered>) => r.states.map((s) => s.joints.find((j) => j.id === "fold")?.value ?? NaN);
    const r = answered(def);
    expect(hinge(r).map(Math.round)).toEqual([90, 90]);
    expect(hinge(answered(def, { ...one, steps: 2 }))[1]).toBeCloseTo(103.826, 3);
    expect(r.uncertified).toMatch(/Pin on fixed track/);
  });

  it("qualifies 181 feasible states when a solved hinge exceeds its stop within the last step", () => {
    const def = fixedTrack("-25.188756 + 18 * fold_q", undefined, 104.477495);
    expect(issues(def)).toBe("");
    const r = answered(def, sweep);
    expect(r.states).toHaveLength(181);
    expect(partSweep(def, {}, { ...sweep, steps: 360 })).toMatchObject({ refusedAt: 179.5 / 180, why: expect.stringMatching(/it goes no further than/) });
    expect(r.uncertified).toMatch(/Pin on fixed track/);
  });

  it("a value that reads the driver through floor, round, min or a sine is never certified, though its slope cancels (Astra r3 new 1)", () => {
    // 1 - floor((1 + q) - q) is 0 at both ends; in floating point it is 1 at q = 0.4, so the pivot is 90° there.
    const floored = pivotOnly({ value: { formula: "90 * (1 - floor((1 + fold_q) - fold_q))" } });
    expect(issues(floored)).toBe("");
    expect(answered(floored).uncertified).toMatch(/"Pivot"'s angle isn't a straight line in fold_q/);
    // Whatever the pivot does between states, no corner of the second leaf is further from the pivot's axis, level with
    // the leaf's middle, than the 1,200 mm from the pivot to the fold hinge plus the leaf's own reach from the hinge
    // (its width and half its height): that is the travel's reach (triage item 9). A sphere, so it is generous in plan.
    const reach = answered(floored).reach;
    if (!reach) throw new Error("no reach");
    const out = Math.max(...reach.max.slice(0, 2), ...reach.min.slice(0, 2).map((v) => -v));
    expect(out).toBeGreaterThan(2400);
    expect(out).toBeLessThan(1200 + Math.hypot(1200 + 50, 2150 / 2 + 100));
    expect(answered(pivotOnly({ value: { formula: "90 * fold_q" } }), sweep)).not.toHaveProperty("reach");
    // Two levels of parameter formulas hide nothing: what reads the driver is followed by dependency.
    const nested = pivotOnly({ value: { param: "turn" } }, [
      { name: "near_one", label: "Near one", kind: "number", formula: "(1 + fold_q) - fold_q" },
      { name: "turn", label: "Turn", kind: "angle", formula: "90 * (1 - floor(near_one))" },
    ]);
    expect(answered(nested).uncertified).toMatch(/"Pivot"'s angle isn't a straight line in fold_q/);
    for (const f of ["90 * round(fold_q)", "90 * min(fold_q, 1)", "90 * sqrt(fold_q)", "90 * sin(fold_q * 90)", "90 * fold_q * fold_q"]) {
      expect(answered(pivotOnly({ value: { formula: f } }), sweep).uncertified).toMatch(/isn't a straight line in fold_q/);
    }
    // A straight line through +, -, and * or / by something that doesn't read the driver is certified, and so is a fixed
    // value that uses floor without reading the driver.
    for (const f of ["90 * fold_q", "fold_limit * fold_q / 2 + 10", "-(45 - 45 * fold_q) + floor(leaf_width / 1000)"]) {
      expect(answered(pivotOnly({ value: { formula: f } }), sweep)).not.toHaveProperty("uncertified");
    }
  });

  it("includes the escaped mesh vertex's orbit in an uncertified reach", () => {
    const def = pivotOnly({ value: { formula: "90 * fold_q * fold_q" } });
    const sweep = { param: "fold_q", from: 0, to: 1, steps: 4 };
    const analytic = answered(def, sweep);
    const escapedBody = analytic.states[0]!.bodies.find((body) => body.id === "second");
    if (!escapedBody?.drawnBounds[0]) throw new Error("missing second body's drawn bounds");
    const source = escapedBody.drawnBounds[0];
    const vertex: [number, number, number] = [Math.fround(source.max[0] + 50), source.max[1], source.max[2]];
    const meshBounds: TriangleMesh["bounds"] = {
      min: [source.min[0], source.min[1], source.min[2]],
      max: [vertex[0], vertex[1], vertex[2]],
    };
    const { min, max } = meshBounds;
    const escapedMesh: TriangleMesh = {
      positions: new Float32Array([
        min[0], min[1], min[2], max[0], min[1], min[2],
        min[0], max[1], min[2], max[0], max[1], min[2],
        min[0], min[1], max[2], max[0], min[1], max[2],
        min[0], max[1], max[2], max[0], max[1], max[2],
      ]),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]),
      triangleCount: 12,
      bounds: meshBounds,
    };
    const emptyMesh: TriangleMesh = {
      positions: new Float32Array(),
      indices: new Uint32Array(),
      triangleCount: 0,
      bounds: { min: [0, 0, 0], max: [0, 0, 0] },
    };
    const escapedKeys: string[] = [];
    const provider: PartMeshProvider = {
      get: (key) => {
        if (key.endsWith("|body:second")) {
          escapedKeys.push(key);
          return escapedMesh;
        }
        return emptyMesh;
      },
      pieces: () => { throw new Error("pieces are unused by partSweep"); },
    };

    setPartMeshProvider(provider);
    try {
      const withMesh = answered(def, sweep);
      expect(withMesh.uncertified).toMatch(/isn't a straight line/);
      expect(withMesh.reach).toBeDefined();
      const width = (reach: NonNullable<typeof withMesh.reach>) => reach.max[0] - reach.min[0];
      expect(width(withMesh.reach!)).toBeGreaterThanOrEqual(width(analytic.reach!) + 50);
      // The fixed pivot is at x=0 and the second hinge is at the start of this leaf.
      // The negative side of the chain envelope is beyond the sampled positive quarter turn.
      const hingeX = source.min[0];
      const halfHeight = (source.max[2] - source.min[2]) / 2;
      const chainReach = hingeX + Math.hypot(vertex[0] - hingeX, vertex[1], halfHeight);
      expect(withMesh.reach!.min[0]).toBeLessThanOrEqual(-chainReach);
      expect(escapedKeys).toHaveLength(1);
      expect(escapedKeys[0]).toMatch(/\|body:second$/);

      const model = def.model;
      if (!model || !isPartModel3(model)) throw new Error("schema 3");
      for (let i = 0; i <= 64; i++) {
        const fold_q = i / 64;
        const posed = resolvePartModel3(model, (d) => resolveDim(def, { fold_q }, d));
        const body = posed.bodies?.find((candidate) => candidate.id === "second");
        if (!body) throw new Error("missing posed second body");
        const point = apply(body.transform, vertex);
        for (const axis of [0, 1, 2] as const) {
          expect(point[axis]).toBeGreaterThanOrEqual(withMesh.reach!.min[axis]);
          expect(point[axis]).toBeLessThanOrEqual(withMesh.reach!.max[axis]);
        }
      }
    } finally {
      setPartMeshProvider(null);
    }
  });

  it("withholds uncertified reach when rest mesh evaluation throws", () => {
    const def = pivotOnly({ value: { formula: "90 * fold_q * fold_q" } });
    setPartMeshProvider({
      get: () => { throw new Error("mesh unavailable"); },
      pieces: () => { throw new Error("pieces are unused by partSweep"); },
    });
    try {
      const result = answered(def);
      expect(result.uncertified).toMatch(/isn't a straight line/);
      expect(result.reach).toBeUndefined();
    } finally {
      setPartMeshProvider(null);
    }
  });

  it("a value that reads the driver more than once is never certified, though it is a line in real arithmetic (Fable r4b probe)", () => {
    // (1 + q) - q - 1 is 0 at both ends; in floating point it is about -1.1e-16 at q = 0.4, and the big multiplier
    // turns that into a pivot at about -60° there. One step tests only the ends, so it can't see the dip.
    for (const f of ["540000000000000000 * ((1 + fold_q) - fold_q - 1)", "1000000 * 1000000 * 540000 * ((1 + fold_q) - fold_q - 1)", "100000000000000000 * ((1 + fold_q) - fold_q - 1)", "(1 + fold_q) - fold_q", "45 * fold_q + 45 * fold_q"]) {
      const def = pivotOnly({ value: { formula: f } });
      expect(issues(def)).toBe("");
      expect(answered(def).uncertified).toMatch(/"Pivot"'s angle reads fold_q more than once, .*write \(a \+ b\) \* fold_q/);
    }
    // A parameter whose formula reads the driver counts once for each use.
    const twice = pivotOnly({ value: { formula: "half + half" } }, [{ name: "half", label: "Half", kind: "angle", formula: "45 * fold_q" }]);
    expect(answered(twice).uncertified).toMatch(/reads fold_q more than once/);
    const once = pivotOnly({ value: { formula: "half + 10" } }, [{ name: "half", label: "Half", kind: "angle", formula: "45 * fold_q" }]);
    expect(answered(once)).not.toHaveProperty("uncertified");
    // One read stays certified.
    for (const f of ["90 * fold_q", "fold_limit * fold_q / 2 + 10", "(45 + 45) * fold_q"]) {
      expect(answered(pivotOnly({ value: { formula: f } }))).not.toHaveProperty("uncertified");
    }
  });

  /** The leaves with no closure: the pivot and the fold hinge as given, both on vertical axes at these x. */
  const turns = (pivot: { readonly x: number; readonly value: Dim }, fold: { readonly x: number; readonly value: Dim }, extra: PartTypeDefinition["instanceParams"] = []): PartTypeDefinition => {
    const rev = (id: string, name: string, parent: string, child: string, j: { readonly x: number; readonly value: Dim }) => ({ kind: "revolute" as const, id, name, parent, child, axis: { at: { x: j.x, y: 0, z: 0 }, along: "z" as const }, value: j.value });
    const def = leaves(undefined, (m) => ({ ...m, closures: [], joints: [rev("pivot", "Pivot", "ground", "first", pivot), rev("fold", "Fold hinge", "first", "second", fold)] }));
    return { ...def, instanceParams: [...def.instanceParams, ...extra] };
  };
  /** The sweep, and for each body the furthest any drawn corner gets, over `dense` states, from the nearer of the two tested states either side of it. */
  const measured = (def: PartTypeDefinition, s: Parameters<typeof partSweep>[2], dense: number) => {
    const coarse = answered(def, s);
    const fine = answered(def, { ...s, steps: dense });
    const corners = (state: (typeof coarse.states)[number]) => new Map(state.bodies.filter((b) => b.drawnBounds.length > 0).map((b) => [b.id, b.drawnBounds.flatMap((x) => boxCorners(x)).map((c) => apply(b.transform, c))]));
    const tested = coarse.states.map(corners);
    const n = coarse.states.length - 1;
    const worst: Record<string, number> = {};
    for (const state of fine.states) {
      const i = Math.min(n - 1, Math.floor(((state.value - s.from) / (s.to - s.from)) * n));
      for (const [body, cs] of corners(state)) {
        cs.forEach((c, k) => {
          const a = tested[i]?.get(body)?.[k];
          const b = tested[i + 1]?.get(body)?.[k];
          if (!a || !b) throw new Error(`no tested corner for ${body}`);
          worst[body] = Math.max(worst[body] ?? 0, Math.min(Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])));
        });
      }
    }
    return { coarse, worst };
  };
  /** A certified sweep's bound holds every dense state; an uncertified one only has to say so. */
  const holds = ({ coarse, worst }: ReturnType<typeof measured>): void => {
    if (coarse.uncertified) return;
    for (const [body, mm] of Object.entries(worst)) expect(mm).toBeLessThanOrEqual((coarse.bounds.missedByBody[body] ?? 0) + 1e-6);
  };

  it("accounts for angle rounding about a pivot 1e13 mm away", () => {
    const def = turns({ x: 1e13, value: { formula: "999900 + 0.0000000008149072527885437 * fold_q" } }, { x: 0, value: 0 });
    holds(measured(def, one, 100));
  });

  it("accounts for rounding when a 258 mm slide rides a 2^60 mm slide", () => {
    const def = leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j, i) => ({
      kind: "prismatic", id: j.id, name: j.name, parent: j.parent, child: j.child,
      axis: { at: { x: 0, y: 0, z: 0 }, along: "x" }, value: i ? { formula: "127 + 258 * fold_q" } : 2 ** 60,
    })) }));
    const result = measured(def, one, 2);
    expect(result.worst["second"]).toBeGreaterThanOrEqual(256);
    holds(result);
  });

  it("encloses a turn on a parent tilted 0.00005 degrees at 100 m", () => {
    const def = leaves(undefined, (m) => ({ ...m, closures: [], joints: m.joints.map((j, i) => ({
      kind: "revolute", id: j.id, name: j.name, parent: j.parent, child: j.child,
      axis: { at: { x: i ? 100000 : 0, y: 0, z: 0 }, along: i ? "z" : "x" }, value: i ? { formula: "45 + 90 * fold_q" } : 0.00005,
    })) }));
    const r = answered(def);
    const mid = partBodyPoses(def, { fold_q: 0.5 }).find((b) => b.id === "second")!;
    for (const z of mid.drawnBounds.flatMap(boxCorners).map((c) => apply(mid.transform, c)[2])) {
      expect(z).toBeGreaterThanOrEqual(r.bounds.min[2]);
      expect(z).toBeLessThanOrEqual(r.bounds.max[2]);
    }
  });

  it("qualifies a check-only pin whose endpoint chord misses the pin at 45 degrees", () => {
    const def = leaves((ps) => ps.map((p) => p.sweep ? { ...p, sweep: one } : p), (m) => ({ ...m,
      joints: m.joints.map((j) => j.kind === "revolute" && j.id === "fold" ? { ...j, value: 0 } : j),
      closures: [{ kind: "on_line", id: "track", name: "Pin on chord", point: { body: "first", at: { x: 1000, y: 0, z: 0 } },
        line: { body: "ground", at: { x: 1000, y: 0, z: 0 }, along: { x: -1, y: 1, z: 0 } } }],
    }));
    expect(issues(def)).toBe("");
    expect(partSweep(def, {}, { ...one, steps: 2 }, "fine", "metric")).toMatchObject({ refusedAt: 0.5, why: expect.stringMatching(/293/) });
    expect(answered(def).uncertified).toMatch(/Pin on chord/);
  });

  it("two turns about one line that each read the driver once are each counted, since their sum reads it twice (Fable r4c probe)", () => {
    // 360 * 2^50: a unit in the last place is 64 there, so (K + 64 q) - K is 0 up to q = 0.5 and 64 after it, while
    // -64 q runs smoothly. The two cancel at both ends, but half way the second leaf swings to -32°, then jumps to +32°.
    const K = "405323966463344640";
    const cases: Array<[string, PartTypeDefinition, Parameters<typeof partSweep>[2], number]> = [
      ["one step", turns({ x: 0, value: { formula: `(${K} + 64 * fold_q) - ${K}` } }, { x: 0, value: { formula: "-64 * fold_q" } }), one, 720],
      ["the default 180 steps", turns({ x: 0, value: { formula: `(${K} + 11520 * fold_q) - ${K}` } }, { x: 0, value: { formula: "-11520 * fold_q" } }), sweep, 1800],
      ["the pivot reading a parameter", turns({ x: 0, value: { param: "turn" } }, { x: 0, value: { formula: "-64 * fold_q" } }, [{ name: "turn", label: "Turn", kind: "angle", formula: `(${K} + 64 * fold_q) - ${K}` }]), one, 720],
    ];
    for (const [label, def, s, dense] of cases) {
      const m = measured(def, s, dense);
      const worst = m.worst["second"] ?? 0;
      // The second leaf really moves between tested states (about 1,323 mm from the nearer one), and the bound holds it.
      expect({ label, moves: worst > 1000, bounded: !!m.coarse.uncertified || worst <= (m.coarse.bounds.missedByBody["second"] ?? 0) + 1e-6 }).toEqual({ label, moves: true, bounded: true });
      holds(m);
    }
    // +90 q and -90 q about one line: still certified, with each turn counted.
    const undo = measured(turns({ x: 0, value: { formula: "90 * fold_q" } }, { x: 0, value: { formula: "-90 * fold_q" } }), one, 720);
    expect(undo.coarse).not.toHaveProperty("uncertified");
    holds(undo);
  });

  it("a turn past a million degrees is never certified: its angle rounds in radians in steps the bound can't see (Fable r4c probe)", () => {
    // 360 * 2^48 + 80 q: one read, a straight line, but near 1e17° the conversion to radians rounds in steps of about 14°,
    // so the leaves turn up to 5% further from the nearer tested state than a bound worked out in degrees says.
    const huge = turns({ x: 0, value: { formula: "101330991615836160 + 80 * fold_q" } }, { x: 1200, value: 0 });
    const m = measured(huge, one, 720);
    expect(m.coarse.uncertified).toMatch(/"Pivot" turns past a million degrees, where rounding in the angle can't be bounded/);
    // Its tested states are still answered and checked.
    expect(m.coarse.states).toHaveLength(2);
    holds(m);
    // Just past a million at a tested state is uncertified; just short of it is certified, and its bound holds.
    expect(answered(turns({ x: 0, value: { formula: "999990 + 80 * fold_q" } }, { x: 1200, value: 0 })).uncertified).toMatch(/past a million degrees/);
    const short = measured(turns({ x: 0, value: { formula: "999900 + 80 * fold_q" } }, { x: 1200, value: 0 }), one, 720);
    expect(short.coarse).not.toHaveProperty("uncertified");
    holds(short);
    // A normal affine hinge stays certified.
    expect(answered(pivotOnly({ value: { formula: "90 * fold_q" } }), sweep)).not.toHaveProperty("uncertified");
  });

  it("a joint limit that reads the driver is never certified: the travel could pass a stop between two states (Astra r3 new 8)", () => {
    const stopped = pivotOnly({ value: 45, limits: { min: 0, max: { formula: "90 - 240 * fold_q * (1 - fold_q)" } } });
    // In one step the stop's dip is between the two states: the sweep is answered, but not certified.
    expect(answered(stopped).uncertified).toMatch(/"Pivot"'s limits move as fold_q does/);
    // A turn's stops don't bound where its links reach, so the reach still holds.
    expect(answered(stopped).reach).toBeDefined();
    // The type's own 180-step travel lands a state in the dip, and the type check says so.
    expect(issues(stopped)).toMatch(/Folding travel can't be swept: .*it goes no further than/);
    // At q = 0.5 the stop is 30°, and the pose is refused there.
    expect(partSweep(stopped, {}, { ...sweep, steps: 2 })).toMatchObject({ refusedAt: 0.5 });
    // A fixed stop is fine.
    expect(answered(pivotOnly({ value: 45, limits: { min: 0, max: { param: "fold_limit" } } }))).not.toHaveProperty("uncertified");
  });

  it("qualifies a solved hinge on a moving track and certifies the fixed equal-link folding leaves", () => {
    // A track turns -45° to +45° about the origin; its line stays at x = 1000/sqrt(2) in its own frame, along y. A leaf
    // pivoted at (1000, -500) keeps its pin on that line: at both ends the pin is at (1000, 0) and the hinge at 0°, half way
    // it is at 35.86°.
    const h = 1000 / Math.SQRT2;
    const carried = leaves(undefined, (m) => ({
      ...m,
      joints: [
        { kind: "revolute" as const, id: "spin", name: "Track turn", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" as const }, value: { formula: "90 * fold_q - 45" } },
        { kind: "revolute" as const, id: "hinge", name: "Leaf hinge", parent: "ground", child: "second", axis: { at: { x: 1000, y: -500, z: 0 }, along: "z" as const } },
      ],
      closures: [{ kind: "on_line" as const, id: "pin", name: "Pin in the turning track", point: { body: "second", at: { x: 1000, y: 0, z: 0 } }, line: { body: "first", at: { x: h, y: 0, z: 0 }, along: "y" as const }, solve: { joints: ["hinge"], branch: 1 as const } }],
    }));
    const r = answered(carried);
    const hinge = (i: number) => r.states[i]?.joints.find((j) => j.id === "hinge")?.value ?? NaN;
    expect(Math.abs(hinge(0))).toBeLessThan(1e-6);
    expect(Math.abs(hinge(1))).toBeLessThan(1e-6);
    expect(r.uncertified).toMatch(/closure "Pin in the turning track" solves joints/);
    const fold = answered(leaves(), sweep);
    expect(fold.uncertified).toBeUndefined();
    expect(fold.states).toHaveLength(181);
    expect(fold.bounds.missedMm).toBeLessThanOrEqual(21.05);
  });

  it("certifies the mirrored outward branch with roundoff-sized differences in drawn link lengths", () => {
    const width = 4267;
    const link = (width - 3.175) / 4;
    const mirrored = leaves(undefined, (m) => ({ ...m,
      joints: m.joints.map((j) => j.kind !== "revolute" ? j : j.id === "pivot"
        ? { ...j, axis: { ...j.axis, at: { ...j.axis.at, x: width } }, value: { param: "fold_deg", scale: -1 }, limits: { min: -90, max: 0 } }
        : { ...j, axis: { ...j.axis, at: { ...j.axis.at, x: width - link } } }),
      closures: m.closures.map((c) => c.kind !== "on_line" ? c : { ...c, point: { ...c.point, at: { ...c.point.at, x: width - 2 * link } }, solve: { joints: ["fold"], branch: -1 } }),
    }));
    const folded = answered(mirrored, sweep);
    expect(folded.uncertified).toBeUndefined();
    expect(folded.states[90]?.joints.find((j) => j.id === "fold")?.value).toBeCloseTo(90, 10);
    expect(folded.states.at(-1)?.joints.find((j) => j.id === "fold")?.value).toBeCloseTo(180, 10);
  });

  it("turns about two parallel axes 5 mm apart are each counted, however their points are given (Astra r3 new 11)", () => {
    // Two vertical axes 5 mm apart turn +90° and -90°. Moving the second axis's point along its own line changes nothing.
    const pair = (z: number) =>
      partSweptBounds(
        leaves(undefined, (m) => ({
          ...m,
          closures: [],
          joints: [
            { kind: "revolute" as const, id: "pivot", name: "Pivot", parent: "ground", child: "first", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" as const }, value: { formula: "90 * fold_q" } },
            { kind: "revolute" as const, id: "fold", name: "Fold hinge", parent: "first", child: "second", axis: { at: { x: 5, y: 0, z }, along: "z" as const }, value: { formula: "-90 * fold_q" } },
          ],
        })),
        {},
        one,
      );
    const near = pair(0).missedByBody["second"] ?? 0;
    expect(near).toBeGreaterThan(1);
    expect(pair(1e9).missedByBody["second"]).toBeCloseTo(near, 6);
    // The origin of the second body really does move: half way it is at (5 - 5 cos 45°, 5 sin 45°) from both ends' places.
    expect(near).toBeGreaterThanOrEqual(Math.hypot(5 - 5 * Math.SQRT1_2, 5 * Math.SQRT1_2) - 1e-9);
  });

  it("a body that isn't loaded doesn't hide a step that turns a joint too far (Astra r3 new 7)", () => {
    setImportedBodySource(new ImportedBodyStore());
    try {
      const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:handle-7", mmPerUnit: 1 };
      const def = leaves(
        (all) => all.map((p) => (p.sweep ? { ...p, sweep: { ...p.sweep, steps: 1 } } : p)),
        (m) => ({ ...m, features: [...m.features, { kind: "imported" as const, id: "handle", name: "Handle", operation: "join" as const, body: ref, at: { x: 1500, y: 0, z: 100 } }], bodies: m.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "handle"] } : b)) }),
      );
      const r = partSweep(def, {}, one, "medium");
      expect(r).toMatchObject({ why: expect.stringMatching(/a joint turns 180° in one step/) });
      expect(r).not.toHaveProperty("unloaded");
      expect(issues(def)).toMatch(/Folding travel can't be swept: .*a joint turns 180° in one step/);
    } finally {
      setImportedBodySource(null);
    }
  });

  it("an uncertified swept space says so where the plan draws it (Astra r3 new 9)", () => {
    const def = pivotOnly({ value: { formula: "90 * fold_q * fold_q" } });
    expect(issues(def)).toBe("");
    const m = placed(def);
    const said: string[] = [];
    drawPartClearances(m, part(m, "fp-1"), () => {}, (_at, text) => said.push(text));
    expect(said.join(" ")).toMatch(/uncertified/i);
    const plain: string[] = [];
    const ok = placed(pivotOnly({ value: { formula: "90 * fold_q" } }));
    drawPartClearances(ok, part(ok, "fp-1"), () => {}, (_at, text) => plain.push(text));
    expect(plain.join(" ")).toMatch(/Folding/i);
    expect(plain.join(" ")).not.toMatch(/uncertified/i);
  });

  it("a sweep that went through with a body loaded isn't kept once the body is gone (Astra r3 new 12)", () => {
    const store = new ImportedBodyStore();
    setImportedBodySource(store);
    try {
      const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:handle-12", mmPerUnit: 1 };
      const def = leaves(undefined, (m) => ({ ...m, features: [...m.features, { kind: "imported" as const, id: "handle", name: "Handle", operation: "join" as const, body: ref, at: { x: 1500, y: 0, z: 100 } }], bodies: m.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "handle"] } : b)) }));
      const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
      store.put(ref.contentHash, { fine: { positions, indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), triangleCount: 4, bounds: { min: [0, 0, 0], max: [10, 10, 10] } } });
      expect("refusedAt" in partSweep(def, {}, sweep, "medium", "metric")).toBe(false);
      setImportedBodySource({ body: (ref, detail) => detail === "fine" ? store.body(ref, detail) : null });
      expect("refusedAt" in partSweep(def, {}, sweep, "medium", "metric")).toBe(false);
      setImportedBodySource(new ImportedBodyStore());
      expect(partSweep(def, {}, sweep, "medium", "imperial")).toMatchObject({ unloaded: true });
    } finally {
      setImportedBodySource(null);
    }
  });
});

describe("a placed part's pose holds whatever route writes it (Astra r3 new 4)", () => {
  const actor = { id: "user-test", name: "Test", kind: "human" as const };
  // The pivot's stop as a type value.
  const stopped = (stop = 45): PartTypeDefinition => {
    const base = leaves((all) => all.filter((p) => p.id === "flat"), (m) => ({ ...m, joints: m.joints.map((j) => (j.id === "pivot" && j.kind === "revolute" ? { ...j, limits: { min: 0, max: { param: "pivot_stop" } } } : j)) }));
    return { ...base, typeParams: [...base.typeParams, { name: "pivot_stop", label: "Pivot stop", kind: "angle", min: 0, max: 90 }], typeValues: { ...base.typeValues, pivot_stop: stop } };
  };
  function commit(state: { model: ModelState; history: Changeset[] }, command: Command): string {
    const d = withUpgradePolicy(everything, () => planCommit(state.model, [], { idempotencyKey: `key-${state.history.length}-${command.type}`, baseRevision: state.model.revision, actor, command }, () => "2026-12-02T00:00:00Z", state.history));
    if (!d.ok) return d.error.message;
    state.model = d.model;
    state.history.push(d.changeset);
    return "";
  }

  it("undoing a type edit that a placed part's pose needs is refused, and so is redoing one", () => {
    const state = { model: run(empty("undo-pose"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }), history: [] as Changeset[] };
    expect(commit(state, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: stopped(), levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1" })).toBe("");
    expect(commit(state, { type: "set_parameters", id: "leaves", scope: "type", values: { pivot_stop: 90 } })).toBe("");
    const widened = state.history.at(-1)?.revision ?? 0;
    expect(commit(state, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 1 } })).toBe("");
    expect(commit(state, { type: "undo", revision: widened })).toMatch(/FP-1: with these values it can't stand as they say: "Pivot" is at 90°; it goes no further than 45°/);
    // Redo (an undo of an undo): the stop is lowered while the leaf is flat, the lowering undone, the leaf folded, and the
    // undo undone.
    const again = { model: run(empty("redo-pose"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }), history: [] as Changeset[] };
    expect(commit(again, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: stopped(90), levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1" })).toBe("");
    expect(commit(again, { type: "set_parameters", id: "leaves", scope: "type", values: { pivot_stop: 45 } })).toBe("");
    expect(commit(again, { type: "undo", revision: again.history.at(-1)?.revision ?? 0 })).toBe("");
    const undone = again.history.at(-1)?.revision ?? 0;
    expect(commit(again, { type: "set_parameters", id: "fp-1", scope: "instance", values: { fold_q: 1 } })).toBe("");
    expect(commit(again, { type: "undo", revision: undone })).toMatch(/FP-1: with these values it can't stand as they say: "Pivot" is at 90°; it goes no further than 45°/);
  });

  it("an import landing a part posed past its type's stop is refused", () => {
    let m = run(empty("import-pose"), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = run(m, { type: "place_part", partId: "fp-1", typeId: "leaves", partType: stopped(), levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "FP-1" });
    const fp = part(m, "fp-1");
    const landed = landImportChunk(m, [{ ...fp, id: "imp.fp-2" as PartInstance["id"], mark: "FP-2", provenance: { ifcGlobalId: "0000000000000000000002", source: "ver-1" }, values: { fold_q: 1 } }]);
    expect(landed.ok ? "" : landed.error.message).toMatch(/FP-2: with these values it can't stand as they say/);
  });
});
