/**
 * @jest-environment node
 *
 * Parts that move (part model schema 3): bodies, joints and closures. A body
 * is drawn once and moved by its joints, so the same part is right in every
 * position, and every reader (mesh, convex pieces, feature boxes) follows.
 */
import { applyMat4 as moved, MeshCache, type Mat4Tuple, type TriangleMesh } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import {
  GEOMETRY_PART_MECHANISM_1_FEATURE,
  GEOMETRY_SOLID_PROGRAM_2_FEATURE,
  PARTS_POSITION_VALUES_FEATURE,
  anyPartModelSchema,
  definitionTypes,
  exampleFloorDrain,
  exampleFoldingLeaves,
  executeCommand,
  isSolidProgramModel,
  localBounds,
  partBodyMeshes,
  partBodyPieces,
  partBodyPoses,
  partConvexPieces,
  partDefinition,
  partMesh,
  partModelSchemaVersion,
  partTypeDefinitionSchema,
  partTypeIssues,
  resolveDim,
  resolveGeometry,
  resolvePartModel,
  setImportedBodySource,
  setPartMeshProvider,
  withUpgradePolicy,
  type ParamValue,
  type PartModel3,
  type PartTypeDefinition,
} from "../src";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { messages, model3, placeOf, rect, resolved } from "./part-mechanism-fixtures";

type V3 = readonly [number, number, number];

const RAD = Math.PI / 180;

it("refreshes drawn and posed body caches when medium replaces the fine fallback", async () => {
  const mesh = (size: number): TriangleMesh => ({
    positions: new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]),
    indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
    triangleCount: 4,
    bounds: { min: [0, 0, 0], max: [size, size, size] },
  });
  const fine = mesh(10);
  let medium: TriangleMesh | null = null;
  const base = block([{ kind: "prismatic", id: "slide", name: "Slide", parent: "ground", child: "block", axis: { at: { x: 0, y: 0, z: 0 }, along: "x" }, value: 50 }]);
  const model = model3(base);
  const def: PartTypeDefinition = { ...base, model: { ...model,
    features: [{ kind: "imported", id: "solid", name: "Solid", operation: "join", body: { fileId: "file-1", contentHash: "sha256:cache", format: "gltf", mmPerUnit: 1 }, at: { x: 0, y: 0, z: 0 } }],
    bodies: [{ id: "block", name: "Block", features: ["solid"] }],
  } };
  const maxX = (positions: Float32Array) => Math.max(...positions.filter((_, i) => i % 3 === 0));
  const extents = () => ({
    mesh: partMesh(def, {}, "medium").bounds.max[0],
    bodyMesh: partBodyMeshes(def, {}, "medium")[0]?.mesh.bounds.max[0],
    bodyPieces: Math.max(...partBodyPieces(def, {}, "medium").flatMap((b) => b.pieces.pieces.map((p) => maxX(p.positions)))),
    posedPieces: Math.max(...partConvexPieces(def, {}, "medium").pieces.map((p) => maxX(p.positions))),
  });
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  setImportedBodySource({ body: (_ref, detail) => detail === "medium" ? medium : fine });
  try {
    expect(extents()).toEqual({ mesh: 60, bodyMesh: 60, bodyPieces: 10, posedPieces: 60 });
    medium = mesh(200);
    expect(extents()).toEqual({ mesh: 250, bodyMesh: 250, bodyPieces: 200, posedPieces: 250 });
  } finally {
    setImportedBodySource(null);
    setPartMeshProvider(null);
  }
});

it("a distant point along the rotation axis preserves the leaf elevation at 90.25 degrees", () => {
  const def = exampleFoldingLeaves();
  const m = model3(def);
  for (const z of [1e20, 0]) {
    const pose = resolved({ ...def, model: { ...m, closures: [], joints: m.joints.map((j) =>
      j.kind !== "revolute" ? j : { ...j, limits: undefined, value: j.id === "pivot" ? 90.25 : 0, axis: { ...j.axis, at: { ...j.axis.at, z } } }) } });
    expect(pose.issues).toEqual([]);
    expect(moved(placeOf(pose, "first"), [1200, 0, 2100])[2]).toBe(2100);
  }
});

/** The folding leaves with the fold hinge's turn written by hand and the closure only checking it: what a closure does when it solves nothing. */
function checkedLeaves(): PartTypeDefinition {
  const def = exampleFoldingLeaves();
  const m = model3(def);
  return {
    ...def,
    model: {
      ...m,
      joints: m.joints.map((j) => (j.id === "fold" && j.kind === "revolute" ? { ...j, value: { param: "fold_deg", scale: -2 } } : j)),
      closures: m.closures.map(({ solve: _solve, ...c }) => c),
    },
  };
}

function changed(change: (m: PartModel3) => PartModel3): PartTypeDefinition {
  const def = checkedLeaves();
  return { ...def, model: change(model3(def)) };
}

function volumeMm3(mesh: TriangleMesh): number {
  const p = mesh.positions;
  let v = 0;
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const a = (mesh.indices[t] ?? 0) * 3;
    const b = (mesh.indices[t + 1] ?? 0) * 3;
    const c = (mesh.indices[t + 2] ?? 0) * 3;
    v += (p[a] ?? 0) * ((p[b + 1] ?? 0) * (p[c + 2] ?? 0) - (p[b + 2] ?? 0) * (p[c + 1] ?? 0)) - (p[a + 1] ?? 0) * ((p[b] ?? 0) * (p[c + 2] ?? 0) - (p[b + 2] ?? 0) * (p[c] ?? 0)) + (p[a + 2] ?? 0) * ((p[b] ?? 0) * (p[c + 1] ?? 0) - (p[b + 1] ?? 0) * (p[c] ?? 0));
  }
  return v / 6;
}

/** One block (100 x 20 x 50 at the origin) on a base, moved by the joints given. */
function block(joints: PartModel3["joints"], instance: PartTypeDefinition["instanceParams"] = []): PartTypeDefinition {
  return partDefinition("Block on a base", {
    typeName: "Block",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: instance,
    connectors: [],
    geometry: [],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
    model: {
      schema: 3,
      id: "block",
      referencePlanes: [],
      sketches: [rect("base_sk", "base", -200, -200, 200, 200), rect("block_sk", "base", 0, 0, 100, 20)],
      profiles: [
        { id: "base_p", name: "Base", sketch: "base_sk", outer: { edges: ["base_sk_rect"] } },
        { id: "block_p", name: "Block", sketch: "block_sk", outer: { edges: ["block_sk_rect"] } },
      ],
      features: [
        { kind: "extrude", id: "base_f", name: "Base", operation: "join", profile: "base_p", start: -10, end: 0 },
        { kind: "extrude", id: "block_f", name: "Block", operation: "join", profile: "block_p", start: 0, end: 50 },
      ],
      symbols: [],
      planDisplay: "model",
      types: [],
      bodies: [{ id: "block", name: "Block", features: ["block_f"] }],
      joints,
      closures: [],
    },
  });
}

const at0 = { x: 0, y: 0, z: 0 } as const;

describe("schema 3 beside schemas 1 and 2", () => {
  it("the folding leaves are a schema 3 part with no issue", () => {
    const def = exampleFoldingLeaves();
    expect(partTypeDefinitionSchema.safeParse(def).success).toBe(true);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partModelSchemaVersion(model3(def))).toBe(3);
    expect(isSolidProgramModel(model3(def))).toBe(true);
  });

  it("schema 1 and schema 2 parts read as before", () => {
    const one = exampleFloorDrain().model;
    if (!one) throw new Error("model");
    expect(partModelSchemaVersion(anyPartModelSchema.parse(one))).toBe(1);
    const { bodies: _b, joints: _j, closures: _c, ...rest } = model3(exampleFoldingLeaves());
    const two = anyPartModelSchema.parse({ ...rest, schema: 2 });
    expect(partModelSchemaVersion(two)).toBe(2);
    expect(resolved({ ...exampleFoldingLeaves(), model: two }).bodies).toBeUndefined();
  });

  it("joints written on a schema 2 part don't make it move: only schema 3 has them", () => {
    const stray = anyPartModelSchema.parse({ ...model3(exampleFoldingLeaves()), schema: 2 });
    expect(partModelSchemaVersion(stray)).toBe(2);
    expect("joints" in stray).toBe(false);
  });

  it("a model that says schema 3 and doesn't parse as one is refused, never read as a still schema 1 part", () => {
    // A schema 1 drain's features, with bodies, joints and closures and `schema: 3`: the features aren't schema 3's.
    const drain = exampleFloorDrain();
    const mislabelled = { ...drain.model, schema: 3, bodies: [{ id: "lid", name: "Lid", features: [] }], joints: [], closures: [] };
    expect(anyPartModelSchema.safeParse(mislabelled).success).toBe(false);
    expect(partTypeDefinitionSchema.safeParse({ ...drain, model: mislabelled }).success).toBe(false);
    // The same for a version it doesn't know.
    expect(anyPartModelSchema.safeParse({ ...drain.model, schema: 4 }).success).toBe(false);
    // Schema 1 names no version, and reads as before.
    expect(partModelSchemaVersion(anyPartModelSchema.parse(drain.model))).toBe(1);
  });
});

describe("joints place bodies", () => {
  it("a revolute joint turns a body about its axis, right-handed", () => {
    const turn = (along: "x" | "y" | "z") => placeOf(resolved(block([{ kind: "revolute", id: "j", name: "J", parent: "ground", child: "block", axis: { at: at0, along }, value: 90 }])), "block");
    const close = (got: V3, want: V3) => want.forEach((w, k) => expect(got[k]).toBeCloseTo(w, 9));
    close(moved(turn("z"), [100, 0, 0]), [0, 100, 0]);
    close(moved(turn("x"), [0, 20, 0]), [0, 0, 20]);
    close(moved(turn("y"), [0, 0, 50]), [50, 0, 0]);
  });

  it("turns about an axis that isn't through the origin", () => {
    const r = resolved(block([{ kind: "revolute", id: "j", name: "J", parent: "ground", child: "block", axis: { at: { x: 100, y: 0, z: 0 }, along: "z" }, value: 180 }]));
    const p = moved(placeOf(r, "block"), [0, 0, 0]);
    expect(p[0]).toBeCloseTo(200, 9);
    expect(p[1]).toBeCloseTo(0, 9);
  });

  it("a prismatic joint slides a body along its axis", () => {
    const r = resolved(block([{ kind: "prismatic", id: "j", name: "J", parent: "ground", child: "block", axis: { at: at0, along: "y" }, value: { param: "travel" } }], [{ name: "travel", label: "Travel", kind: "length", default: 0 }]), { travel: 250 });
    expect(moved(placeOf(r, "block"), [100, 20, 50])).toEqual([100, 270, 50]);
    // Each joint carries its axis as it stands in the part's frame: what the sweep's sampling bound measures from.
    expect(r.joints).toEqual([{ id: "j", kind: "prismatic", parent: "ground", child: "block", value: 250, axis: { at: [0, 0, 0], along: [0, 1, 0] } }]);
  });

  it("a fixed joint, and a body with no joint, stay where they were drawn", () => {
    const identity: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(placeOf(resolved(block([{ kind: "fixed", id: "j", name: "J", parent: "ground", child: "block" }])), "block")).toEqual(identity);
    expect(placeOf(resolved(block([])), "block")).toEqual(identity);
  });

  it("a body rides on its parent: the second leaf's free end stays on the track", () => {
    const def = exampleFoldingLeaves();
    const r = resolved(def, { fold_q: 0.5 });
    const free = moved(placeOf(r, "second"), [2400, 0, 2100]);
    expect(free[0]).toBeCloseTo(2400 * Math.cos(45 * RAD), 9);
    expect(free[1]).toBeCloseTo(0, 9);
    expect(free[2]).toBe(2100);
    expect(r.joints?.[0]?.value).toBe(45);
    // The fold hinge's turn is solved from the closure: twice the pivot's, the other way.
    expect(r.joints?.[1]?.value).toBeCloseTo(-90, 9);
    expect(resolved(checkedLeaves(), { fold_q: 0.5 }).joints?.map((j) => j.value)).toEqual([45, -90]);
    expect(r.bodies?.map((b) => b.id)).toEqual(["ground", "first", "second"]);
    // The fixed piece is the track alone.
    expect(r.program.steps.map((s) => s.id)).toEqual(["track_rail"]);
  });

  it("reproduces the closed form at 901 states, and the closure stays shut", () => {
    const def = exampleFoldingLeaves();
    const W = 1200;
    const T = 40;
    let worst = 0;
    let open = 0;
    for (let i = 0; i <= 900; i++) {
      const deg = (90 * i) / 900;
      const c = Math.cos(deg * RAD);
      const s = Math.sin(deg * RAD);
      const r = resolved(def, { fold_q: i / 900 });
      expect(r.issues).toEqual([]);
      // The first leaf's far corners, and the second's, from the closed form of a symmetric fold.
      const want: Array<[string, V3, V3]> = [
        ["first", [W, 0, 0], [W * c, W * s, 0]],
        ["first", [W, T, 0], [W * c - T * s, W * s + T * c, 0]],
        ["first", [0, T, 0], [-T * s, T * c, 0]],
        ["second", [W, 0, 0], [W * c, W * s, 0]],
        ["second", [2 * W, 0, 0], [2 * W * c, 0, 0]],
        ["second", [2 * W, T, 0], [2 * W * c + T * s, T * c, 0]],
        ["second", [W, T, 0], [W * c + T * s, W * s + T * c, 0]],
      ];
      for (const [body, drawn, expected] of want) {
        const got = moved(placeOf(r, body), drawn);
        worst = Math.max(worst, Math.hypot(got[0] - expected[0], got[1] - expected[1], got[2] - expected[2]));
      }
      open = Math.max(open, ...(r.closures ?? []).map((x) => x.openMm));
    }
    expect(worst).toBeLessThan(1e-6);
    expect(open).toBeLessThan(1e-6);
  });
});

describe("what the model refuses, in plain words", () => {
  it("a joint past its limit", () => {
    const def = exampleFoldingLeaves();
    const past: PartTypeDefinition = { ...def, typeValues: { ...def.typeValues, fold_limit: 60 }, instanceParams: def.instanceParams.map((p) => (p.name === "fold_deg" ? { ...p, formula: "90 * fold_q" } : p)) };
    expect(messages(past, { fold_q: 1 })).toMatch(/"Pivot" is at 90°; it goes no further than 60°/);
    expect(messages(past, { fold_q: 0.5 })).toBe("");
  });

  it("a closure the joint values leave open", () => {
    const off = changed((m) => ({ ...m, joints: m.joints.map((j) => (j.id === "fold" && j.kind === "revolute" ? { ...j, value: { param: "fold_deg", scale: -1.9 } } : j)) }));
    expect(messages(off, { fold_q: 0 })).toBe("");
    expect(messages(off, { fold_q: 0.5 })).toMatch(/Closure "Second leaf's free end on the track" is open by 0'-2 3\/4": .*Check the formulas of the joints between them/);
    expect(() => {
      setPartMeshProvider({ get: () => { throw new Error("never built"); }, pieces: () => { throw new Error("never built"); } });
      try {
        partMesh(off, { fold_q: 0.5 });
      } finally {
        setPartMeshProvider(null);
      }
    }).toThrow(/is open by/);
  });

  it("a closure within its own tolerance passes", () => {
    const loose = changed((m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, toleranceMm: 2, point: { ...c.point, at: { ...c.point.at, y: 1 } } } : c)) }));
    const r = resolved(loose, { fold_q: 0 });
    expect(r.issues).toEqual([]);
    expect(r.closures?.[0]?.openMm).toBeCloseTo(1, 9);
    const tight = changed((m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, point: { ...c.point, at: { ...c.point.at, y: 1 } } } : c)) }));
    expect(messages(tight, { fold_q: 0 })).toMatch(/is open by 0\.039": the joint values don't keep its point on its line/);
  });

  it("lengths in its messages print in the units the model is shown in", () => {
    const say = (def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, units: "imperial" | "metric") =>
      resolvePartModel(model3(def), (d) => resolveDim(def, values, d), { units })
        .issues.map((i) => i.message)
        .join("\n");
    const open = (byMm: number) => changed((m) => ({ ...m, closures: m.closures.map((c) => (c.kind === "on_line" ? { ...c, point: { ...c.point, at: { ...c.point.at, y: byMm } } } : c)) }));
    expect(say(open(1), { fold_q: 0 }, "metric")).toMatch(/is open by 1 mm:/);
    expect(say(open(1), { fold_q: 0 }, "imperial")).toMatch(/is open by 0\.039":/);
    // Open by more than the closure allows, but by less than a message can print.
    expect(say(open(0.02), { fold_q: 0 }, "metric")).toMatch(/is open by less than 0\.1 mm:/);
    expect(say(open(0.02), { fold_q: 0 }, "imperial")).toMatch(/is open by less than 0\.001":/);
    // A slide past its limit is a length; a turn stays in degrees.
    const slide = changed((m) => ({ ...m, joints: m.joints.map((j) => (j.id === "fold" ? { kind: "prismatic" as const, id: j.id, name: j.name, parent: j.parent, child: j.child, axis: { at: { x: 0, y: 0, z: 0 }, along: "x" as const }, value: 1829, limits: { min: 0, max: 914.4 } } : j)), closures: [] }));
    expect(say(slide, { fold_q: 0 }, "imperial")).toMatch(/"Fold hinge" is at 6'-0"; it goes no further than 3'-0"/);
    expect(say(slide, { fold_q: 0 }, "metric")).toMatch(/"Fold hinge" is at 1 829 mm; it goes no further than 914 mm/);
  });

  it("bodies and joints that don't make a tree from the fixed piece", () => {
    const joint = (id: string, parent: string, child: string) => ({ kind: "fixed" as const, id, name: id, parent, child });
    expect(messages(changed((m) => ({ ...m, joints: [joint("a", "second", "first"), joint("b", "first", "second")] })))).toMatch(/rides on itself through joint/);
    expect(messages(changed((m) => ({ ...m, joints: [...m.joints, joint("extra", "ground", "second")] })))).toMatch(/Body "Second leaf" is moved by joint "Fold hinge" and by joint "extra"; a body has one joint/);
    expect(messages(changed((m) => ({ ...m, joints: [joint("a", "ground", "third")] })))).toMatch(/moves body third, which doesn't exist/);
    expect(messages(changed((m) => ({ ...m, joints: [joint("a", "frame", "first")] })))).toMatch(/rides on body frame, which doesn't exist \(use "ground"/);
    expect(messages(changed((m) => ({ ...m, joints: [joint("a", "first", "ground")] })))).toMatch(/moves the part's fixed piece/);
    expect(messages(changed((m) => ({ ...m, joints: [joint("a", "ground", "first"), joint("a", "first", "second")] })))).toMatch(/Joint a is defined twice/);
  });

  it("a feature in two bodies, a feature that isn't there, a body named ground", () => {
    expect(messages(changed((m) => ({ ...m, bodies: [...m.bodies, { id: "third", name: "Third", features: ["first_leaf"] }] })))).toMatch(/Feature first_leaf is in body "First leaf" and in body "Third"; a feature belongs to one body/);
    expect(messages(changed((m) => ({ ...m, bodies: [...m.bodies, { id: "third", name: "Third", features: ["missing"] }] })))).toMatch(/Body "Third" lists feature missing, which isn't in the model/);
    expect(messages(changed((m) => ({ ...m, bodies: [...m.bodies, { id: "ground", name: "Frame", features: ["track_rail"] }] })))).toMatch(/"ground" is the part's fixed piece; give body "Frame" another id/);
  });

  it("a body with no solids of its own carries another, as a steering knuckle carries its wheel", () => {
    const def = changed((m) => ({
      ...m,
      closures: [],
      bodies: [...m.bodies, { id: "knuckle", name: "Knuckle", features: [] }],
      joints: [
        { kind: "revolute" as const, id: "kingpin", name: "Kingpin", parent: "ground", child: "knuckle", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" as const }, value: 90 },
        { kind: "fixed" as const, id: "held", name: "Held", parent: "knuckle", child: "first" },
      ],
    }));
    expect(messages(def)).toBe("");
    expect(partTypeDefinitionSchema.parse(def).model).toEqual(def.model);
    const turned = (id: string) => partBodyPoses(def).find((b) => b.id === id)?.transform;
    expect(turned("first")).toEqual(turned("knuckle"));
    expect(turned("first")?.[1]).toBeCloseTo(1);
  });

  it("a body whose first feature cuts", () => {
    const cutFirst = changed((m) => ({ ...m, features: m.features.map((f) => (f.id === "first_leaf" && f.kind === "extrude" ? { ...f, operation: "cut" as const } : f)) }));
    expect(messages(cutFirst)).toMatch(/Body "First leaf": its first solid feature must add material \(join\)/);
  });

  it("a parameter a joint names that isn't one", () => {
    const def = changed((m) => ({ ...m, joints: m.joints.map((j) => (j.id === "fold" && j.kind === "revolute" ? { ...j, value: { param: "nope" } } : j)) }));
    expect(partTypeIssues(def).map((i) => i.message)).toContain("Geometry uses nope, which is not a parameter");
  });
});

describe("through the geometry engine", () => {
  let cache: MeshCache;
  beforeEach(async () => {
    cache = new MeshCache(await nodeManifoldEngine());
    setPartMeshProvider(cache);
  });
  afterEach(() => setPartMeshProvider(null));

  it("the mesh, the convex pieces and the feature boxes all follow the driver", () => {
    const def = exampleFoldingLeaves();
    const flat = partMesh(def, { fold_q: 0 });
    expect(flat.bounds.min).toEqual([0, -25, 0]);
    expect(flat.bounds.max).toEqual([2400, 40, 2150]);
    const folded = partMesh(def, { fold_q: 1 });
    // Folded: both leaves stand along y from the pivot, back to back; the track stays.
    expect(folded.bounds.max[1]).toBeCloseTo(1200, 3);
    expect(folded.bounds.min[0]).toBeCloseTo(-40, 3);
    expect(folded.triangleCount).toBe(flat.triangleCount);
    let maxY = -Infinity;
    for (const piece of partConvexPieces(def, { fold_q: 1 }).pieces) for (let i = 1; i < piece.positions.length; i += 3) maxY = Math.max(maxY, piece.positions[i] ?? 0);
    expect(maxY).toBeCloseTo(1200, 3);
    expect(localBounds(resolveGeometry(def, { fold_q: 1 })).max[1]).toBeCloseTo(1200, 6);
    expect(localBounds(resolveGeometry(def, { fold_q: 0 })).max[1]).toBeCloseTo(40, 6);
  });

  it("every mesh corner of a leaf is a corner of the closed form, within a micrometre", () => {
    const def = exampleFoldingLeaves();
    const W = 1200;
    const T = 40;
    let worst = 0;
    for (const q of [0, 0.1, 0.25, 0.383, 0.5, 0.75, 0.9, 1]) {
      const c = Math.cos(90 * q * RAD);
      const s = Math.sin(90 * q * RAD);
      const corners = [
        [0, 0], [W * c, W * s], [W * c - T * s, W * s + T * c], [-T * s, T * c],
        [2 * W * c, 0], [2 * W * c + T * s, T * c], [W * c + T * s, W * s + T * c],
        [0, -25], [2400, -25], [2400, 25], [0, 25],
      ];
      const mesh = partMesh(def, { fold_q: q });
      for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
        const x = mesh.positions[i] ?? 0;
        const y = mesh.positions[i + 1] ?? 0;
        worst = Math.max(worst, Math.min(...corners.map((k) => Math.hypot(x - (k[0] ?? 0), y - (k[1] ?? 0)))));
      }
    }
    expect(worst).toBeLessThan(0.001);
  });

  it("body by body: each body's mesh where it is, and its convex pieces where it was drawn", () => {
    const def = exampleFoldingLeaves();
    const meshes = partBodyMeshes(def, { fold_q: 0.5 });
    expect(meshes.map((b) => [b.id, b.name])).toEqual([["ground", "ground"], ["first", "First leaf"], ["second", "Second leaf"]]);
    // Joined in order, they are the part's mesh.
    const whole = partMesh(def, { fold_q: 0.5 });
    expect(meshes.reduce((n, b) => n + b.mesh.triangleCount, 0)).toBe(whole.triangleCount);
    expect(Array.from(meshes[1]?.mesh.positions ?? []).slice(0, 9)).toEqual(Array.from(whole.positions.slice(meshes[0]?.mesh.positions.length ?? 0, (meshes[0]?.mesh.positions.length ?? 0) + 9)));
    // Pieces are as drawn, so every position of the part shares them: the same objects at any fold.
    const flat = partBodyPieces(def, { fold_q: 0 }, "medium");
    const half = partBodyPieces(def, { fold_q: 0.5 }, "medium");
    expect(flat.map((b) => b.id)).toEqual(["ground", "first", "second"]);
    flat.forEach((b, i) => expect(half[i]?.pieces).toBe(b.pieces));
    // The second leaf as drawn runs from one leaf's width to two along the track.
    const xs = (flat[2]?.pieces.pieces ?? []).flatMap((p) => Array.from(p.positions).filter((_, k) => k % 3 === 0));
    expect(Math.min(...xs)).toBeCloseTo(1200, 3);
    expect(Math.max(...xs)).toBeCloseTo(2400, 3);
    // Moved by each body's place, they are the pieces clash reads.
    const places = new Map(partBodyPoses(def, { fold_q: 0.5 }, "medium").map((b) => [b.id, b.transform]));
    const posed = partConvexPieces(def, { fold_q: 0.5 }, "medium").pieces;
    let k = 0;
    for (const body of half) {
      for (const piece of body.pieces.pieces) {
        const at = moved(places.get(body.id) ?? ([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as Mat4Tuple), [piece.positions[0] ?? 0, piece.positions[1] ?? 0, piece.positions[2] ?? 0]);
        const got = posed[k]?.positions;
        expect(Math.hypot(at[0] - (got?.[0] ?? NaN), at[1] - (got?.[1] ?? NaN), at[2] - (got?.[2] ?? NaN))).toBeLessThan(1e-3);
        k += 1;
      }
    }
    expect(k).toBe(posed.length);
    // A part that doesn't move is one body, its whole solid; it has no pieces as drawn apart from that.
    const drain = exampleFloorDrain();
    expect(partBodyMeshes(drain).map((b) => b.id)).toEqual(["ground"]);
    expect(partBodyMeshes(drain)[0]?.mesh).toBe(partMesh(drain));
    expect(partBodyPieces(drain)).toEqual([]);
  });

  it("bodies are rigid: the part's volume is the same in every position", () => {
    const def = exampleFoldingLeaves();
    const want = 2 * 1200 * 40 * 2100 + 2400 * 50 * 50;
    for (const q of [0, 0.2, 0.5, 0.8, 1]) expect(volumeMm3(partMesh(def, { fold_q: q })) / want).toBeCloseTo(1, 6);
  });

  it("a cut belongs to its body: it never reaches the body beside it", () => {
    // A slot drawn across the joint between the leaves, 100 mm into each, listed in the first leaf's body only.
    const slotted = changed((m) => ({
      ...m,
      sketches: [...m.sketches, rect("slot", "base", 1100, 10, 1300, 30)],
      profiles: [...m.profiles, { id: "slot_outline", name: "Slot", sketch: "slot", outer: { edges: ["slot_rect"] } }],
      features: [...m.features, { kind: "extrude" as const, id: "slot_cut", name: "Slot", operation: "cut" as const, profile: "slot_outline", start: 0, end: 500 }],
      bodies: m.bodies.map((b) => (b.id === "first" ? { ...b, features: [...b.features, "slot_cut"] } : b)),
    }));
    const whole = volumeMm3(partMesh(exampleFoldingLeaves(), { fold_q: 0.5 }));
    const cut = volumeMm3(partMesh(slotted, { fold_q: 0.5 }));
    // Only the first leaf's 100 x 20 x 500 is gone; in one fused solid the slot would take twice that.
    expect(whole - cut).toBeCloseTo(100 * 20 * 500, -1);
  });

  it("stepping 901 positions builds each body's solid once; a second size builds its own", () => {
    const [wide, narrow] = definitionTypes(exampleFoldingLeaves());
    if (!wide || !narrow) throw new Error("sizes");
    for (let i = 0; i <= 900; i++) partMesh(wide.definition, { fold_q: i / 900 });
    expect(cache.evaluations).toBe(3);
    for (let i = 0; i <= 900; i += 100) partConvexPieces(wide.definition, { fold_q: i / 900 });
    expect(cache.pieceEvaluations).toBe(3);
    expect(partMesh(narrow.definition, { fold_q: 1 }).bounds.max[1]).toBeCloseTo(900, 3);
    expect(cache.evaluations).toBe(6);
    // The same position again is the same mesh object: a thousand placed parts share it.
    expect(partMesh(wide.definition, { fold_q: 0.5, mark: "A" })).toBe(partMesh(wide.definition, { fold_q: 0.5, mark: "B" }));
  });

  it("the same model and values give the same bytes, whatever was built before", async () => {
    const def = exampleFoldingLeaves();
    const run = async (order: readonly number[]) => {
      setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
      const out = new Map<number, TriangleMesh>();
      for (const q of order) out.set(q, partMesh(def, { fold_q: q }));
      return out;
    };
    const states = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const a = await run(states);
    const b = await run([...states].reverse());
    for (const q of states) {
      expect(Buffer.from(a.get(q)?.positions.buffer ?? new ArrayBuffer(0)).equals(Buffer.from(b.get(q)?.positions.buffer ?? new ArrayBuffer(1)))).toBe(true);
      expect(Array.from(a.get(q)?.indices ?? [])).toEqual(Array.from(b.get(q)?.indices ?? [1]));
    }
  });
});

describe("a closed linkage written with inverse trigonometry", () => {
  // A leaf swings about the origin. An arm of two links runs from a pivot on the leaf to a pin on the fixed
  // piece. The leaf's angle drives; the two arm joints follow from the closed form of a two-link reach
  // (the angle to the pin, less the angle the first link makes with that line), and a closure says the arm's
  // end stays on the pin. Drawn with the leaf shut: the first link square to the leaf, the second square to the first.
  const P = 200;
  const A = 300;
  const B = 350;
  const PIN = [P - B, A] as const;
  const param = (name: string, formula: string) => ({ name, label: name, kind: "number" as const, formula });
  const linkage = (elbow: "-" | "+"): PartTypeDefinition =>
    partDefinition("Swing leaf with a two-link arm", {
      typeName: "Arm",
      category: "generic",
      typeParams: [
        { name: "pivot_out", label: "Arm pivot from the hinge", kind: "length" },
        { name: "link_a", label: "First link", kind: "length" },
        { name: "link_b", label: "Second link", kind: "length" },
        { name: "pin_x", label: "Pin x", kind: "length" },
        { name: "pin_y", label: "Pin y", kind: "length" },
      ],
      typeValues: { pivot_out: P, link_a: A, link_b: B, pin_x: PIN[0], pin_y: PIN[1] },
      instanceParams: [
        { name: "swing", label: "Leaf angle", kind: "angle", min: 0, max: 90, default: 0 },
        param("px", "pivot_out * cos(swing)"),
        param("py", "pivot_out * sin(swing)"),
        param("reach", "sqrt((pin_x - px)^2 + (pin_y - py)^2)"),
        param("alpha", `atan2(pin_y - py, pin_x - px) ${elbow} acos((link_a^2 + reach^2 - link_b^2) / (2 * link_a * reach))`),
        param("ex", "px + link_a * cos(alpha)"),
        param("ey", "py + link_a * sin(alpha)"),
        param("beta", "atan2(pin_y - ey, pin_x - ex)"),
      ],
      connectors: [],
      geometry: [],
      symbol: [],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
      model: {
        schema: 3,
        id: "arm_linkage",
        referencePlanes: [{ id: "arm_level", name: "Arm level", axis: "z", offset: 1000 }],
        sketches: [rect("leaf_sk", "base", 0, -20, 900, 0), rect("a_sk", "arm_level", P - 10, 0, P + 10, A), rect("b_sk", "arm_level", P - B, A - 10, P, A + 10)],
        profiles: [
          { id: "leaf_p", name: "Leaf", sketch: "leaf_sk", outer: { edges: ["leaf_sk_rect"] } },
          { id: "a_p", name: "First link", sketch: "a_sk", outer: { edges: ["a_sk_rect"] } },
          { id: "b_p", name: "Second link", sketch: "b_sk", outer: { edges: ["b_sk_rect"] } },
        ],
        features: [
          { kind: "extrude", id: "leaf_f", name: "Leaf", operation: "join", profile: "leaf_p", start: 0, end: 1000 },
          { kind: "extrude", id: "a_f", name: "First link", operation: "join", profile: "a_p", start: 0, end: 10 },
          { kind: "extrude", id: "b_f", name: "Second link", operation: "join", profile: "b_p", start: 10, end: 20 },
        ],
        symbols: [],
        planDisplay: "model",
        types: [],
        bodies: [
          { id: "leaf", name: "Leaf", features: ["leaf_f"] },
          { id: "link_a", name: "First link", features: ["a_f"] },
          { id: "link_b", name: "Second link", features: ["b_f"] },
        ],
        joints: [
          { kind: "revolute", id: "hinge", name: "Hinge", parent: "ground", child: "leaf", axis: { at: at0, along: "z" }, value: { param: "swing" }, limits: { min: 0, max: 90 } },
          // Drawn at 90° to the leaf, so its value is its angle to the leaf less 90.
          { kind: "revolute", id: "shoulder", name: "Arm pivot", parent: "leaf", child: "link_a", axis: { at: { x: { param: "pivot_out" }, y: 0, z: 0 }, along: "z" }, value: { formula: "alpha - swing - 90" } },
          // Drawn at 90° to the first link.
          { kind: "revolute", id: "elbow", name: "Elbow", parent: "link_a", child: "link_b", axis: { at: { x: { param: "pivot_out" }, y: { param: "link_a" }, z: 0 }, along: "z" }, value: { formula: "beta - alpha - 90" } },
        ],
        closures: [{ kind: "coincident", id: "pinned", name: "Arm end on the pin", a: { body: "link_b", at: { x: { param: "pin_x" }, y: { param: "pin_y" }, z: 0 } }, b: { body: "ground", at: { x: { param: "pin_x" }, y: { param: "pin_y" }, z: 0 } } }],
      },
    });

  it("closes at every degree of the swing", () => {
    const def = linkage("-");
    expect(partTypeIssues(def)).toEqual([]);
    let open = 0;
    for (let deg = 0; deg <= 90; deg++) {
      const r = resolved(def, { swing: deg });
      expect(r.issues).toEqual([]);
      open = Math.max(open, r.closures?.[0]?.openMm ?? Infinity);
      // The elbow is where both links say it is.
      const px = P * Math.cos(deg * RAD);
      const py = P * Math.sin(deg * RAD);
      const elbow = moved(placeOf(r, "link_a"), [P, A, 0]);
      expect(Math.hypot(elbow[0] - px, elbow[1] - py)).toBeCloseTo(A, 9);
      expect(Math.hypot(elbow[0] - PIN[0], elbow[1] - PIN[1])).toBeCloseTo(B, 9);
    }
    expect(open).toBeLessThan(1e-9);
  });

  it("either elbow closes, and a link too short to reach is refused by its own formula", () => {
    // The joint values follow whichever elbow the formula takes, so the arm's end reaches the pin both ways.
    const other = linkage("+");
    expect(messages(other, { swing: 30 })).toBe("");
    expect(resolved(other, { swing: 30 }).closures?.[0]?.openMm).toBeLessThan(1e-9);
    const short: PartTypeDefinition = { ...other, typeValues: { ...other.typeValues, link_b: 100 } };
    expect(messages(short, { swing: 0 })).toMatch(/acos\(\) takes a value from -1 to 1/);
  });
});

describe("saving a part that moves", () => {
  const save = (def: PartTypeDefinition, reads: (feature: string | null) => boolean) => withUpgradePolicy(reads, () => executeCommand(createDemoModel(), { type: "save_part_types", types: definitionTypes(def) }));

  it("an older model server that doesn't read bodies and joints is refused in words", () => {
    const old = save(exampleFoldingLeaves(), (f) => f === GEOMETRY_SOLID_PROGRAM_2_FEATURE);
    expect(old.ok).toBe(false);
    if (!old.ok) expect(old.error.message).toMatch(/older version that doesn't store parts that move \(bodies and joints\)/);
  });

  it("a peer that reads them takes every size", () => {
    const now = save(exampleFoldingLeaves(), (f) => f === GEOMETRY_SOLID_PROGRAM_2_FEATURE || f === GEOMETRY_PART_MECHANISM_1_FEATURE || f === PARTS_POSITION_VALUES_FEATURE);
    if (!now.ok) throw new Error(now.error.message);
    expect(now.model.elements["folding_leaves.1200-x-2100"]?.kind).toBe("part_type");
    expect(now.model.elements["folding_leaves.900-x-2100"]?.kind).toBe("part_type");
  });

});
