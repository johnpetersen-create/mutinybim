/** @jest-environment node */
// The hollow metal opening in 3D. Each check reads the solids or the joints, and compares them with numbers worked by hand or with the detail the blanks come from.
import { MeshCache, type TriangleMesh } from "@permitzip/bim-geometry";
import { openingWrapOf, partBodyMeshes, partBodyPoses, PartPlay, partTypeDefinitionSchema, partTypeIssues, setPartMeshProvider, type ParamValue, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import manifoldModule, { type Manifold, type ManifoldToplevel } from "manifold-3d";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { HOLLOW_METAL_DEFAULT, hollowMetalDetail, type HollowMetalDetail, type HollowMetalOpening } from "../src/hollow-metal";
import { HOLLOW_METAL_BODY, HOLLOW_METAL_DATA_PARAM, HOLLOW_METAL_FRAME_GROUP, hollowMetalApartType, hollowMetalOpeningType, readHollowMetal } from "../src/hollow-metal-part";

type Values = Readonly<Record<string, ParamValue>>;
type Change = Partial<HollowMetalOpening>;

function worked(change: Change = {}): HollowMetalDetail {
  const result = hollowMetalDetail({ ...HOLLOW_METAL_DEFAULT, ...change });
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.detail;
}
const wall = (thicknessMm: number): Change => ({ wall: { ...HOLLOW_METAL_DEFAULT.wall, thicknessMm } });
const modelOf = (def: PartTypeDefinition): PartModel3 => {
  if (!def.model || !("schema" in def.model) || def.model.schema !== 3) throw new Error("not a part that moves");
  return def.model;
};

let manifold: ManifoldToplevel;
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  manifold = await manifoldModule();
  manifold.setup();
});
afterAll(() => setPartMeshProvider(null));

const solidOf = (mesh: TriangleMesh): Manifold => {
  const raw = new manifold.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices });
  raw.merge();
  return new manifold.Manifold(raw);
};
const solids = (def: PartTypeDefinition, values: Values) => partBodyMeshes(def, values).map(({ id, mesh }) => ({ id, solid: solidOf(mesh) }));
const block = (x: readonly [number, number], y: readonly [number, number], z: readonly [number, number]) =>
  manifold.Manifold.cube([x[1] - x[0], y[1] - y[0], z[1] - z[0]]).translate([x[0], y[0], z[0]]);

/** The wall with the hole the detail asks for in it, and the floor. */
function building({ size, opening }: HollowMetalDetail) {
  const y = [size.wallY - opening.wall.thicknessMm / 2, size.wallY + opening.wall.thicknessMm / 2] as const;
  return [
    { id: "wall", solid: block([-1500, 1500], y, [0, 2700]).subtract(block([-size.holeWidth / 2, size.holeWidth / 2], [y[0] - 1, y[1] + 1], [-1, size.holeHeight])) },
    { id: "floor", solid: block([-1500, 1500], [-1500, 1500], [-150, 0]) },
  ];
}

/** Each pair that shares more than this much. Faces that touch share rounding; steel 0.01 mm into a hinge leaf is 48 mm³. */
const SHARED_MM3 = 5;
function through(def: PartTypeDefinition, values: Values, around: readonly { readonly id: string; readonly solid: Manifold }[] = []): string[] {
  const all = [...solids(def, values), ...around];
  const found = all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => {
    const volume = a.solid.intersect(b.solid).volume();
    return volume > SHARED_MM3 ? [`${a.id} and ${b.id} share ${volume.toFixed(1)} mm³ at ${JSON.stringify(values)}`] : [];
  }));
  return found;
}

/** The opening's three members, and what each is called in the frame drawn apart. */
const OPENING_MEMBERS = new Map([[HOLLOW_METAL_BODY.hingeJamb, "HJ"], ["SJ", "SJ"], ["HD", "HD"]]);

/** Degrees open: tiny steps while the latch leaves the strike, then every 2. */
const SWING = [0, 0.01, 0.025, 0.04, 0.05, 0.1, 0.25, 0.5, 1, 1.5, ...Array.from({ length: 45 }, (_, i) => 2 * (i + 1))];

const CASES: readonly (readonly [string, Change])[] = [
  ["as drawn", {}],
  ["RHR in a 190 wall", { hand: "RHR", ...wall(190) }],
  ["a 120 wall, square lock edge", { ...wall(120), leaf: { ...HOLLOW_METAL_DEFAULT.leaf, lockBevel: 0 } }],
  ["thinner steel", { steel: { ...HOLLOW_METAL_DEFAULT.steel, thicknessMm: 1.2, insideRadiusMm: 1.2 } }],
];

it.each(CASES)("passes the kernel's part checks: %s", (_, change) => {
  const detail = worked(change);
  for (const def of [hollowMetalOpeningType(detail), hollowMetalApartType(detail)]) {
    expect(partTypeDefinitionSchema.safeParse(def).error?.issues).toBeUndefined();
    expect(partTypeIssues(def)).toEqual([]);
    expect(def.familyName).toBe(HOLLOW_METAL_FRAME_GROUP);
  }
});

it.each(CASES)("passes nothing through anything else from shut to 90 degrees, in its wall and on its floor: %s", (_, change) => {
  const detail = worked(change), def = hollowMetalOpeningType(detail), around = building(detail);
  expect(SWING.flatMap((open_deg) => through(def, { open_deg }, around))).toEqual([]);
}, 120_000);

it("notices something that does pass through", () => {
  const detail = worked(), def = hollowMetalOpeningType(detail);
  // A post where the lever is at 45 degrees.
  expect(through(def, { open_deg: 45 }, [{ id: "post", solid: block([100, 140], [-600, -560], [0, 1000]) }])).toEqual([expect.stringMatching(/^leaf and post/), expect.stringMatching(/^leaf_hardware and post/)]);
  // The latch left out as the leaf starts to move.
  const model = modelOf(def);
  const stuck: PartTypeDefinition = { ...def, model: { ...model, joints: model.joints.map((j) => (j.child === "latch" && j.kind === "prismatic" ? { ...j, value: 0 } : j)) } };
  expect(through(stuck, { open_deg: 1 }).join()).toMatch(/fittings and latch/);
});

it.each(CASES)("keeps its gap to the strike jamb the whole way, on the pin the detail gives: %s", (_, change) => {
  const detail = worked(change), def = hollowMetalOpeningType(detail), { mechanism, size, opening, h } = detail;
  let least = Infinity;
  for (let open_deg = 0; open_deg <= 90; open_deg += 0.05) {
    const m = partBodyPoses(def, { open_deg }).find(({ id }) => id === HOLLOW_METAL_BODY.leaf)!.transform;
    for (const [x, y] of mechanism.leafPlan) {
      const at = { x: h * (m[0] * h * x + m[4] * y + m[12]), y: m[1] * h * x + m[5] * y + m[13] };
      if (at.y > -1e-9 && at.x > 0) least = Math.min(least, size.halfRabbet - at.x);
    }
  }
  expect(least).toBeCloseTo(mechanism.leastGap, 2);
  // By hand: a 1 in 16 bevel keeps the whole 3, and a square edge leaves 919.5 - sqrt(916.5² + 45² + 2 x 8 x 45) = 1.504.
  expect(least).toBeCloseTo(opening.leaf.lockBevel === 0 ? 1.504 : 3, 2);
});

it("lies along -y at 90, on the pull side, clear of the stop by what the detail says", () => {
  for (const hand of ["LHR", "RHR"] as const) {
    const detail = worked({ hand }), leaf = partBodyMeshes(hollowMetalOpeningType(detail), { open_deg: 90 }).find(({ id }) => id === "leaf")!.mesh.bounds;
    const { h, size, mechanism, opening } = detail;
    // Pin at -459, -8: the leaf's pull face stands 8 past it and its far edge 916.5 out.
    const inner = h * (-459 + 8 + 45), outer = h * (-459 + 8);
    expect(leaf.min[0]).toBeCloseTo(Math.min(inner, outer), 2);
    expect(leaf.max[0]).toBeCloseTo(Math.max(inner, outer), 2);
    expect(leaf.min[1]).toBeCloseTo(-8 - 916.5, 2);
    expect(leaf.max[1]).toBeCloseTo(-8 - 1.5, 2);
    expect(size.halfRabbet - opening.profile.stopMm - h * inner).toBeCloseTo(mechanism.clearAt90, 2);
    expect(mechanism.clearAt90).toBeCloseTo(850.5, 2);
  }
});

it("mirrors: the two hands are the same steel turned over, and LHR and RH are one frame with the key on the other side", () => {
  const left = hollowMetalOpeningType(worked({ hand: "LHR" })), right = hollowMetalOpeningType(worked({ hand: "RHR" }));
  for (const open_deg of [0, 30, 90]) {
    const a = solids(left, { open_deg }), b = solids(right, { open_deg });
    expect(a.map(({ id }) => id)).toEqual(b.map(({ id }) => id));
    a.forEach(({ solid }, i) => {
      const other = b[i]!.solid.mirror([1, 0, 0]);
      expect(solid.volume()).toBeGreaterThan(500);
      // What one has and the other hasn't, over the whole body.
      expect(solid.subtract(other).volume() + other.subtract(solid).volume()).toBeLessThan(SHARED_MM3);
    });
  }
  // The key's end is flat and stands 8 out. The thumbturn stands 22 out.
  const reach = (hand: HollowMetalOpening["hand"]) => {
    const def = hollowMetalOpeningType(worked({ hand })), all = solids(def, { open_deg: 0 }), { h } = worked({ hand });
    const out = (from: number, to: number) => all.find(({ id }) => id === "leaf_hardware")!.solid.intersect(block([Math.min(h * 370, h * 405), Math.max(h * 370, h * 405)], [from, to], [1076, 1108])).volume();
    return { pull: out(-22, -10) > 1000, push: out(55, 67) > 1000, others: all.filter(({ id }) => id !== "leaf_hardware") };
  };
  const turned = { LHR: { pull: false, push: true }, RHR: { pull: false, push: true }, RH: { pull: true, push: false }, LH: { pull: true, push: false } };
  for (const [hand, thumbturn] of Object.entries(turned)) expect(reach(hand as HollowMetalOpening["hand"])).toMatchObject(thumbturn);
  for (const [one, other] of [["LHR", "RH"], ["RHR", "LH"]] as const) {
    const a = reach(one).others, b = reach(other).others;
    expect(a.map(({ id }) => id)).toEqual(b.map(({ id }) => id));
    a.forEach(({ solid }, i) => { expect(solid.subtract(b[i]!.solid).volume() + b[i]!.solid.subtract(solid).volume()).toBeLessThan(SHARED_MM3); });
  }
});

it("leaves the leaf, hinges and strike where they were when the wall changes, and moves only the push side", () => {
  const [thin, thick] = [120, 190].map((mm) => solids(hollowMetalOpeningType(worked(wall(mm))), { open_deg: 0 }));
  const same = (a: Manifold, b: Manifold) => a.subtract(b).volume() + b.subtract(a).volume();
  // Everything the leaf meets is in front of the stop's face, 47 back from the pull face.
  const front = block([-600, 600], [-100, 47], [100, 2300]);
  for (const { id, solid } of thin!) {
    const other = thick!.find((b) => b.id === id)!.solid;
    if (["leaf", "leaf_hardware", "latch"].includes(id)) expect(same(solid, other)).toBeLessThan(SHARED_MM3);
    // The clips run the depth of the frame, so only the parts that take hardware are compared for the fittings.
    if (OPENING_MEMBERS.has(id)) expect(same(solid.intersect(front), other.intersect(front))).toBeLessThan(SHARED_MM3);
    if (OPENING_MEMBERS.has(id)) expect(same(solid, other)).toBeGreaterThan(1000);
  }
  for (const z of [250, 1075, 1900]) {
    const hinge = block([-466, -452], [-20, 42], [z - 57, z + 57]);
    const [a, b] = [thin, thick].map((all) => all!.find(({ id }) => id === "hinges")!.solid.intersect(hinge));
    expect(a!.volume()).toBeGreaterThan(5000);
    expect(same(a!, b!)).toBeLessThan(SHARED_MM3);
  }
});

it("lines up each prep in the frame with its mate in the leaf, in height and from the pull face", () => {
  const detail = worked(), frame = Object.values(detail.members).flatMap((m) => m.preps), all = new Map([...frame, ...detail.leafPreps].map((p) => [p.id, p]));
  const mated = frame.filter((p) => p.mate !== null && p.what.toLowerCase().includes("hinge"));
  expect(mated).toHaveLength(3);
  for (const prep of mated) {
    const mate = all.get(prep.mate!)!;
    expect(mate.centreFromFloor).toBeCloseTo(prep.centreFromFloor, 6);
    expect(mate.fromPullFace).toEqual(prep.fromPullFace);
  }
});

it("stands on its hinge jamb, with no steel in it that isn't on the frame, the leaf or the hardware", () => {
  const detail = worked(), def = hollowMetalOpeningType(detail);
  // The piece that stands still is the whole jamb: as big as it is, and as heavy as its blank less the mitre and the preps.
  const jamb = solids(def, { open_deg: 0 }).find(({ id }) => id === HOLLOW_METAL_BODY.hingeJamb);
  expect((jamb?.solid.volume() ?? 0) * 7850e-9).toBeGreaterThan(detail.members.HJ.massKg * 0.93);
});

it("says the hole it wraps and the wall its throat takes", () => {
  // By hand: a 991 x 2182 hole, 15 of wall each side of it in the frame, 128 of throat with its middle 77 back.
  const { size, opening } = worked();
  expect(openingWrapOf(hollowMetalOpeningType(worked()))).toEqual({ widthMm: 991, heightMm: 2182, throatMm: 128, offsetMm: 77 });
  expect((size.frameWidth - size.holeWidth) / 2).toBeCloseTo(opening.profile.engageMm, 9);
  expect(size.frameHeight - size.holeHeight).toBeCloseTo(opening.profile.engageMm, 9);
  // Drawn apart it stands in no wall.
  expect(openingWrapOf(hollowMetalApartType(worked()))).toBeNull();
});

it("cuts every prep right through the steel, and fills it with its hardware", () => {
  const all = new Map(solids(hollowMetalOpeningType(worked()), { open_deg: 0 }).map(({ id, solid }) => [id, solid]));
  const has = (id: string, probe: Manifold) => all.get(id)!.intersect(probe).volume();
  for (const z of [250, 1075, 1900]) {
    // The rabbet's steel is 1.6 thick at x -462.1 to -460.5. None is left in the seat, and there is some beside it.
    expect(has(HOLLOW_METAL_BODY.hingeJamb, block([-462.1, -460.5], [5, 40], [z - 56, z + 56]))).toBeLessThan(0.1);
    expect(has(HOLLOW_METAL_BODY.hingeJamb, block([-462.1, -460.5], [5, 40], [z + 60, z + 70]))).toBeCloseTo(1.6 * 35 * 10, 0);
    expect(has("hinges", block([-462.1, -460.5], [5, 40], [z - 56, z + 56]))).toBeCloseTo(1.6 * 35 * 112, 0);
    expect(has("leaf", block([-457.4, -454.4], [5, 40], [z - 56, z + 56]))).toBeLessThan(0.1);
    expect(has("leaf_hardware", block([-457.4, -454.4], [5, 40], [z - 56, z + 56]))).toBeCloseTo(3 * 35 * 112, 0);
  }
  expect(has("SJ", block([460.5, 462.1], [5, 40], [946, 1159]))).toBeLessThan(0.1);
  for (const z of [250, 1250, 1900]) expect(has("SJ", block([451.3, 455.3], [47, 48.6], [z - 2, z + 2]))).toBeLessThan(0.1);
  // Shut, the latch is 10 out of the leaf's edge and 7 past the jamb's face. Its hole in the strike is open.
  const latch = partBodyMeshes(hollowMetalOpeningType(worked()), { open_deg: 0 }).find(({ id }) => id === "latch")!.mesh.bounds;
  expect(latch.max[0]).toBeCloseTo(467.5, 3);
  expect(partBodyMeshes(hollowMetalOpeningType(worked()), { open_deg: 0.05 }).find(({ id }) => id === "latch")!.mesh.bounds.max[0]).toBeLessThan(458.6);
});

it("is made of steel as thick, and weighs, what the cut list says", () => {
  const detail = worked(), all = new Map(solids(hollowMetalApartType(detail), { apart: 0 }).map(({ id, solid }) => [id, solid]));
  for (const id of ["HJ", "SJ", "HD"] as const) {
    const kg = all.get(id)!.volume() * 7850e-9, { massKg } = detail.members[id];
    // The cut list weighs the whole rectangle. The mitres and preps take some away, and nothing adds any.
    expect(kg).toBeLessThan(massKg);
    expect(kg).toBeGreaterThan(massKg * (id === "HD" ? 0.9 : 0.93));
  }
});

it("comes apart with nothing touching, and goes back to the frame it was", () => {
  for (const [, change] of CASES) {
    const detail = worked(change), apart = hollowMetalApartType(detail);
    expect(through(apart, { apart: 0 })).toEqual([]);
    expect(through(apart, { apart: 1 })).toEqual([]);
    const together = new Map(solids(apart, { apart: 0 }).map(({ id, solid }) => [id, solid]));
    for (const { id, solid } of solids(hollowMetalOpeningType(detail), {})) {
      const member = OPENING_MEMBERS.get(id);
      if (!member) continue;
      const same = together.get(member);
      expect(solid.subtract(same!).volume() + same!.subtract(solid).volume()).toBeLessThan(SHARED_MM3);
    }
  }
  // On the way the members and the strike clear each other. The plates and anchors do go through the returns they are behind: it is a drawing, not how they are fitted.
  for (const apart of [0.02, 0.1, 0.25, 0.5, 0.75]) expect(through(hollowMetalApartType(worked()), { apart }).filter((found) => !found.includes("_fittings"))).toEqual([]);
  const at = (apart: number) => new Map(partBodyMeshes(hollowMetalApartType(worked()), { apart }).map(({ id, mesh }) => [id, mesh.bounds]));
  const shut = at(0), out = at(1);
  const moved = (id: string) => [0, 1, 2].map((i) => Math.round((out.get(id)!.min[i]! - shut.get(id)!.min[i]!) * 100) / 100 + 0);
  expect({ HJ: moved("HJ"), SJ: moved("SJ"), HD: moved("HD"), plates: moved("HJ_fittings"), closer: moved("HD_fittings"), strike: moved("SJ_strike") })
    .toEqual({ HJ: [-350, 0, 0], SJ: [350, 0, 0], HD: [0, 0, 300], plates: [-550, 0, 0], closer: [0, 0, 500], strike: [230, 0, 0] });
});

it("draws in plan the profile that is folded, the leaf, and the path its lock edge really takes", () => {
  for (const hand of ["LHR", "RHR"] as const) {
    const detail = worked({ hand }), { h, mechanism } = detail, model = modelOf(hollowMetalOpeningType(detail));
    const points = (id: string) => model.sketches.find((s) => s.id === id)!.points.map(({ u, v }) => [Number(u), Number(v)] as const);
    expect(points("plan_hinge_jamb")).toHaveLength(detail.profile.outline.length);
    expect(Math.min(...points("plan_hinge_jamb").map(([u]) => -h * u))).toBeCloseTo(444.5, 3);
    const swing = points("plan_leaf").slice(mechanism.leafPlan.length, -2);
    for (const [u, v] of swing) expect(Math.hypot(h * u - mechanism.pin.x, v - mechanism.pin.y)).toBeCloseTo(mechanism.swingRadius, 3);
    expect(swing.at(-1)![0]).toBeCloseTo(h * -451, 3);
    expect(swing.at(-1)![1]).toBeCloseTo(-924.5, 3);
  }
});

it("opens from the leaf and shuts from the lever, and takes the frame apart from anywhere on it", () => {
  const detail = worked(), types: Readonly<Record<string, PartTypeDefinition>> = { door: hollowMetalOpeningType(detail), frame: hollowMetalApartType(detail) };
  const play = new PartPlay((id) => (types[id] ? { definition: types[id], values: {} } : null), () => Object.keys(types));
  const after = (id: string, use: string) => {
    play.use(id, use);
    for (let t = 0; t < 2; t += 1 / 30) play.step(1 / 30);
    return play.valuesOf(id);
  };
  expect(after("door", "leaf")).toMatchObject({ open_deg: 90 });
  expect(after("door", "lever")).toMatchObject({ open_deg: 0 });
  expect(after("frame", "apart")).toMatchObject({ apart: 0 });
  expect(after("frame", "apart")).toMatchObject({ apart: 1 });
  const bodies = new Set(modelOf(types.door!).bodies.map(({ id }) => id));
  for (const { body } of types.door!.interactions ?? []) expect(bodies.has(body!)).toBe(true);
});

it("gives back what it was made from, and says plainly when a part isn't one", () => {
  const detail = worked({ hand: "RHR", ...wall(190) }), def = hollowMetalOpeningType(detail);
  expect(readHollowMetal(def)).toEqual({ ok: true, detail });
  expect(readHollowMetal(hollowMetalApartType(detail))).toEqual({ ok: false, problems: ["HM-1 APART isn't a hollow metal opening: it has no hm_data."] });
  expect(readHollowMetal({ ...def, typeValues: { [HOLLOW_METAL_DATA_PARAM]: "{" } })).toEqual({ ok: false, problems: ["HM-1: its opening inputs (hm_data) aren't readable JSON."] });
  expect(readHollowMetal({ ...def, typeValues: { [HOLLOW_METAL_DATA_PARAM]: "{}" } }).ok).toBe(false);
});

it("leaves room in the part for a working lock", () => {
  const { sketches, profiles, features, bodies } = modelOf(hollowMetalOpeningType(worked()));
  expect(Math.max(sketches.length, profiles.length)).toBeLessThan(120);
  expect(features.length).toBeLessThan(200);
  expect(bodies.length).toBeLessThan(20);
});
