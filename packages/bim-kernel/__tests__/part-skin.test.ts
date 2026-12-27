/**
 * @jest-environment node
 *
 * Skins: one smooth surface through rings of points that follows several
 * bodies at once, so it bends where solids would come apart.
 */
import { MeshCache, type TriangleMesh } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import {
  GEOMETRY_PART_SKIN_1_FEATURE,
  paintPart,
  drawOnPart,
  partBodyMaterials,
  partFinishes,
  partBodyMeshes,
  partConvexPieces,
  partDefinition,
  partDrawnSkins,
  partMaterialMeshes,
  partMesh,
  partSkinSteps,
  partTypeDefinitionSchema,
  partTypeIssues,
  partTypeProtocolFeatures,
  setPartMeshProvider,
  SKIN_INFLUENCES,
  type PartFeature2,
  type PartModel3,
  type PartTypeDefinition,
} from "../src";
import { messages, rect, resolved } from "./part-mechanism-fixtures";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

type Skin = Extract<PartFeature2, { kind: "skin" }>;
type Ring = Skin["patches"][number]["rings"][number];
const at = (x: number, z: number, more: Partial<Extract<Ring, { at: unknown }>> = {}): Ring => ({ at: { x, y: 0, z }, radius: 20, ...more });
const tube = (more: Partial<Skin["patches"][number]> = {}): Skin["patches"][number] => ({ rings: [at(-400, 0), at(-200, 0), at(0, 0), at(200, 0), at(400, 0)], around: 8, ...more });
const skinOf = (patches: Skin["patches"], more: Partial<Skin> = {}): Skin => ({ kind: "skin", id: "sleeve", name: "Sleeve", operation: "join", patches, ...more });

/** Two bars end to end, the second turning about the joint between them, in one sleeve. */
function bars(skin: Skin, change: (model: PartModel3) => PartModel3 = (m) => m): PartTypeDefinition {
  const bar = (id: string, x0: number, x1: number) => ({
    sketch: rect(`sk_${id}`, "base", x0, -10, x1, 10),
    profile: { id: `pr_${id}`, name: id, sketch: `sk_${id}`, outer: { edges: [`sk_${id}_rect`] } },
    feature: { kind: "extrude", id: `f_${id}`, name: id, profile: `pr_${id}`, start: -10, end: 10, operation: "join" } as const,
  });
  const [a, b] = [bar("a", -400, 0), bar("b", 0, 400)];
  const model: PartModel3 = {
    schema: 3, id: "bars", referencePlanes: [], sketches: [a.sketch, b.sketch], profiles: [a.profile, b.profile], features: [a.feature, b.feature, skin], symbols: [], planDisplay: "model", types: [],
    bodies: [{ id: "far", name: "Far bar", features: ["f_b"] }],
    joints: [{ kind: "revolute", id: "bend", name: "Bend", parent: "ground", child: "far", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "-bend" } }],
    closures: [],
  };
  return partDefinition("Bars", {
    typeName: "Bars", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "script" },
    instanceParams: [{ name: "bend", label: "Bend", kind: "angle", default: 0, min: -120, max: 120 }],
    model: change(model),
  });
}

/** Edges with one triangle beside them, and the signed volume inside. */
function shell({ positions, indices }: Pick<TriangleMesh, "positions" | "indices">): { readonly open: number; readonly volume: number } {
  const edges = new Map<string, number>();
  let volume = 0;
  const p = (i: number, k: number) => positions[indices[i]! * 3 + k]!;
  for (let t = 0; t < indices.length; t += 3) {
    const [x, y, z] = [0, 1, 2].map((k) => p(t + 1, k) * p(t + 2, (k + 1) % 3) - p(t + 1, (k + 1) % 3) * p(t + 2, k));
    volume += (p(t, 2) * x! + p(t, 0) * y! + p(t, 1) * z!) / 6;
    for (let e = 0; e < 3; e++) {
      const [a, b] = [indices[t + e]!, indices[t + ((e + 1) % 3)]!];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return { open: [...edges.values()].filter((n) => n !== 0).length, volume };
}
const skinMesh = (def: PartTypeDefinition, bend = 0) => {
  const found = partBodyMeshes(def, { bend }).find((b) => b.id === "sleeve");
  if (!found) throw new Error("no skin drawn");
  return found.mesh;
};
const surfaceOf = (def: PartTypeDefinition, detail: "fine" | "medium" | "coarse" = "fine") => {
  const [skin] = partDrawnSkins(def, {}, detail);
  if (!skin) throw new Error("no skin drawn");
  return skin;
};

describe("a skin's surface", () => {
  it("is a closed shell facing out, through the rings it was written with, whichever way they run", () => {
    const rings = tube().rings;
    for (const written of [rings, [...rings].reverse()]) {
      const mesh = skinMesh(bars(skinOf([{ rings: written, around: 8 }])));
      const { open, volume } = shell(mesh);
      expect(open).toBe(0);
      // An eight-point ring of radius 20 pulled round: close to the circle's area over its length.
      expect(volume / (Math.PI * 400 * 800)).toBeCloseTo(1, 1);
      const near = (x: number, y: number, z: number) => Math.min(...Array.from({ length: mesh.positions.length / 3 }, (_, i) => Math.hypot(mesh.positions[i * 3]! - x, mesh.positions[i * 3 + 1]! - y, mesh.positions[i * 3 + 2]! - z)));
      for (const [x, y, z] of [[0, 20, 0], [0, -20, 0], [200, 0, 20], [-200, 0, -20]] as const) expect(near(x, y, z)).toBeLessThan(0.5);
    }
  });

  it("ends flat where its last ring is, or round where that closes to a point, without a swelling", () => {
    expect(skinMesh(bars(skinOf([tube()]))).bounds.max[0]).toBeCloseTo(400, 1);
    const mesh = skinMesh(bars(skinOf([tube({ rings: [...tube().rings.slice(0, 4), at(380, 0), at(393, 0, { radius: 13 }), at(400, 0, { radius: 0 })] })])));
    const points = Array.from({ length: mesh.positions.length / 3 }, (_, i) => [mesh.positions[i * 3]!, Math.hypot(mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!)] as const);
    const middle = points.find(([x, r]) => x > 0 && r < 0.01);
    expect(middle?.[0]).toBeCloseTo(400, 1);
    expect(mesh.bounds.max[0]).toBeLessThan(401);
    expect(Math.max(...points.map(([, r]) => r))).toBeLessThan(22);
  });

  it("bends as one shell where the bars come apart, and hangs off neither", () => {
    const def = bars(skinOf([tube()]));
    const straight = skinMesh(def);
    const bent = skinMesh(def, 90);
    expect(shell(bent).open).toBe(0);
    expect(bent.triangleCount).toBe(straight.triangleCount);
    expect(straight.bounds.max[0]).toBeGreaterThan(395);
    // The far end has gone straight up with its bar; the near end has not moved.
    expect(bent.bounds.max[2]).toBeGreaterThan(395);
    expect(bent.bounds.max[0]).toBeLessThan(60);
    expect(bent.bounds.min[0]).toBeCloseTo(straight.bounds.min[0]!, 3);
  });

  it("gives each vertex at most four bodies whose shares add to one, and unit normals", () => {
    const { bodies, surface } = surfaceOf(bars(skinOf([tube()])));
    expect([...bodies].sort()).toEqual(["far", "ground"]);
    for (let v = 0; v < surface.positions.length / 3; v++) {
      const shares = surface.bodyWeight.slice(v * SKIN_INFLUENCES, (v + 1) * SKIN_INFLUENCES);
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      expect(Math.hypot(...surface.normals.slice(v * 3, v * 3 + 3))).toBeCloseTo(1, 5);
    }
  });

  it("has fewer triangles at coarser levels, on the same surface", () => {
    const def = bars(skinOf([tube()]));
    const counts = (["fine", "medium", "coarse"] as const).map((detail) => surfaceOf(def, detail).surface.parts.reduce((n, p) => n + p.indices.length / 3, 0));
    expect(counts[0]).toBeGreaterThan(counts[1]! * 3);
    expect(counts[1]).toBeGreaterThan(counts[2]! * 3);
    expect(partMesh(def, {}, "medium").bounds.max[0]).toBeCloseTo(partMesh(def, {}, "fine").bounds.max[0]!, 0);
  });

  it("is the same bytes every time", () => {
    const [one, two] = [surfaceOf(bars(skinOf([tube()]))), surfaceOf(bars(skinOf([tube()], { name: "Again" })))];
    expect(one.surface).not.toBe(two.surface);
    expect(Buffer.from(one.surface.positions.buffer).equals(Buffer.from(two.surface.positions.buffer))).toBe(true);
    expect(Buffer.from(one.surface.bodyWeight.buffer).equals(Buffer.from(two.surface.bodyWeight.buffer))).toBe(true);
  });

  it("is the same made in many small steps as at once, and then is there to read", () => {
    const def = (name: string) => bars(skinOf([tube({ around: 40 })], { name, smooth: 3 }));
    const atOnce = surfaceOf(def("At once"));
    const inSteps = def("In steps");
    let steps = 0;
    for (const _ of partSkinSteps(inSteps)) steps++;
    expect(steps).toBeGreaterThan(50);
    const { surface, boxes } = surfaceOf(inSteps);
    expect(boxes).toEqual(atOnce.boxes);
    expect(surface).toEqual(atOnce.surface);
    let again = 0;
    for (const _ of partSkinSteps(inSteps)) again++;
    expect(again).toBeLessThan(5);
    expect(surfaceOf(inSteps).surface).toBe(surface);
  });

  it("follows only the bodies some point of it follows", () => {
    const def = bars(skinOf([tube({ rings: [at(-400, 0, { follow: { ground: 1 } }), at(-200, 0, { follow: { ground: 1 } })] })]));
    expect(surfaceOf(def).bodies).toEqual(["ground"]);
  });

  it("lays pictures along and round it at real size", () => {
    const { surface } = surfaceOf(bars(skinOf([tube({ ends: "open" })])));
    const most = (list: Float32Array, k: number) => Math.max(...Array.from({ length: list.length / 2 }, (_, i) => list[i * 2 + k]!));
    expect(most(surface.pictureUvs, 0)).toBeCloseTo(1, 5);
    expect(most(surface.pictureUvs, 1)).toBeCloseTo(1, 5);
    expect(most(surface.uvs, 1) * 1500).toBeCloseTo(800, 0);
    // Eight straight sides of the ring as written.
    expect(most(surface.uvs, 0) * 1500).toBeCloseTo(16 * 20 * Math.sin(Math.PI / 8), 0);
  });

  it("grows branches out of a trunk where their points meet", () => {
    const square = (z: number, x0: number, x1: number): Ring => ({ points: [x0, -50, z, x1, -50, z, x1, 50, z, x0, 50, z] });
    const line = (z: number): Ring => ({ points: [-50, -50, z, 0, -50, z, 50, -50, z, 50, 50, z, 0, 50, z, -50, 50, z] });
    const def = bars(skinOf([{ rings: [line(200), line(100)] }, { rings: [square(100, -50, 0), square(0, -80, -20)] }, { rings: [square(100, 0, 50), square(0, 20, 80)] }], { smooth: 1 }));
    const { open, volume } = shell(skinMesh(def));
    expect(open).toBe(0);
    expect(volume).toBeGreaterThan(0);
  });
});

describe("a hole in a skin", () => {
  it("is open, and closes where another patch grows from its rim", () => {
    const corner = [[1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]] as const;
    const box = (z: number): Ring => ({ points: corner.flatMap(([x, y]) => [x * 100, y * 100, z]) });
    const trunk = { rings: [box(0), box(100), box(200), box(300)], holes: [{ rings: [1, 2] as [number, number], points: [0, 2] as [number, number] }] };
    // Round the hole on the face that faces x, then out along it.
    const rim = (x: number): Ring => ({ points: [[-100, 100], [0, 100], [100, 100], [100, 200], [0, 200], [-100, 200]].flatMap(([y, z]) => [x, y!, z!]) });
    const branch = { rings: [rim(100), rim(250)] };
    const open = shell(skinMesh(bars(skinOf([trunk], { smooth: 0 }))));
    expect(open.open).toBe(6);
    const grown = shell(skinMesh(bars(skinOf([trunk, branch], { smooth: 0 }))));
    expect(grown.open).toBe(0);
    expect(grown.volume).toBeCloseTo(200 * 200 * 300 + 150 * 200 * 100, -2);
  });
});

describe("what a skin follows", () => {
  it("is what its rings say, point by point if they do", () => {
    const half = { far: [1, 1, 1, 1, 0, 0, 0, 0], ground: [0, 0, 0, 0, 1, 1, 1, 1] };
    const bent = skinMesh(bars(skinOf([tube({ rings: [at(-400, 0, { follow: { far: 1 } }), at(0, 0, { follow: half }), at(400, 0, { follow: { ground: 1 } })] })])), 90);
    // The end drawn over the fixed bar goes round with the far one, and the other stays.
    expect(bent.bounds.max[0]).toBeGreaterThan(395);
    expect(bent.bounds.min[2]).toBeLessThan(-395);
  });

  it("is a region's body most at its middle and not at all at its edge", () => {
    const region = { body: "far", at: { x: -400, y: 0, z: 0 }, radius: 150 };
    const still = skinMesh(bars(skinOf([tube()], { follow: ["ground"] })), 90);
    const pulled = skinMesh(bars(skinOf([tube()], { follow: ["ground"], regions: [region] })), 90);
    expect(still.bounds.max[0]).toBeGreaterThan(395);
    expect(pulled.bounds.max[0]).toBeGreaterThan(395);
    expect(still.bounds.min[2]).toBeGreaterThan(-25);
    expect(pulled.bounds.min[2]).toBeLessThan(-300);
  });

  it("stays inside its feature bounds however far it bends", () => {
    const def = bars(skinOf([tube()]));
    for (const bend of [0, 35, 90, -120]) {
      const mesh = skinMesh(def, bend);
      const bounds = resolved(def, { bend }).featureBounds.find((b) => b.id === "sleeve");
      for (let k = 0; k < 3; k++) {
        expect(bounds?.min[k]).toBeLessThanOrEqual(mesh.bounds.min[k]! + 0.01);
        expect(bounds?.max[k]).toBeGreaterThanOrEqual(mesh.bounds.max[k]! - 0.01);
      }
    }
  });
});

describe("readers that keep still", () => {
  it("draw it in its materials, one to a patch or to some of its rings", () => {
    const def = bars(skinOf([tube({ materials: [{ material: "#ff0000", rings: [3, 4] }] })], { material: "#101010" }));
    const drawn = new Map(partMaterialMeshes(def, { bend: 60 }).map((m) => [m.material, m.mesh.triangleCount]));
    expect(drawn.get("#ff0000")).toBeGreaterThan(0);
    expect(drawn.get("#101010")).toBeGreaterThan(drawn.get("#ff0000")!);
  });

  it("get each piece where it was drawn too, triangle for triangle, knowing how it unrolls, however far it bends", () => {
    const def = bars(skinOf([tube({ materials: [{ material: "#ff0000", rings: [3, 4] }] })], { material: "#101010" }));
    const laid = (bend: number) => partMaterialMeshes(def, { bend }).map(({ material, mesh, drawn }) => {
      expect(drawn.reduce((n, d) => n + d.indices.length, 0)).toBe(mesh.indices.length);
      const skins = drawn.flatMap(({ positions, unrolled }) => (unrolled ? [{ positions, ...unrolled }] : []));
      for (const { positions, real, whole } of skins) expect([real.length, whole.length]).toEqual([positions.length / 3 * 2, positions.length / 3 * 2]);
      return { material, skins };
    });
    expect(laid(0).filter((m) => m.skins.length > 0).map((m) => m.material).sort()).toEqual(["#101010", "#ff0000"]);
    expect(laid(90)).toEqual(laid(0));
    // The same in one finish, the bars' and the sleeve's together.
    const [only] = partMaterialMeshes(paintPart(def, { id: "part.all", name: "All", color: "#ffffff" })!, { bend: 90 });
    expect(only!.drawn.reduce((n, d) => n + d.indices.length, 0)).toBe(only!.mesh.indices.length);
  });

  it("find every material it names, and paint the one asked for wherever it is", () => {
    const own = { id: "part.stripe", name: "Stripe", color: "#123456" } as const;
    const def = bars(skinOf([tube({ material: "#00ff00", materials: [{ material: "#ff0000", rings: [3, 4] }] })], { material: "#101010" }));
    const others = partBodyMaterials(def).filter((m) => m !== "#ff0000");
    expect(others).toEqual(expect.arrayContaining(["#101010", "#00ff00"]));
    const striped = paintPart(def, own, { replaces: "#ff0000" });
    expect([...partBodyMaterials(striped!)].sort()).toEqual([...others, "part.stripe"].sort());
    expect(partTypeIssues(striped!)).toEqual([]);
    expect(partBodyMaterials(paintPart(def, own)!)).toEqual(["part.stripe"]);
    // A name nothing brings with it is said, as on any solid.
    expect(partTypeIssues({ ...striped!, materials: [] }).map((i) => i.message).join()).toMatch(/names part\.stripe/);
  });

  it("take a drawing by hand on one of their finishes, on the sides it was drawn for, and leave the rest", () => {
    const def = bars(skinOf([tube({ materials: [{ material: "#ff0000", rings: [3, 4] }] }), tube({ material: "#00ff00", rings: [at(-200, 200), at(200, 200)] })], { material: "#101010" }));
    expect(partFinishes(def)).toEqual(expect.arrayContaining(["#101010", "#ff0000", "#00ff00"]));
    // A skin whose own finish no surface shows doesn't offer it, and one with none can be drawn on too.
    expect(partFinishes(bars(skinOf([tube({ material: "#00ff00" })], { material: "#101010" })))).not.toContain("#101010");
    expect(partFinishes(bars(skinOf([tube({})])))).toContain(null);
    const line = { kind: "path" as const, points: [10, 10, 90, 10], stroke: "#0000ff", strokeWidth: 4 };
    const drawn = drawOnPart({}, def, { finish: "#ff0000", sheet: { width: 100, height: 100 }, marks: [line], faces: ["top"] });
    if ("problem" in drawn) throw new Error(drawn.problem);
    expect(partTypeIssues(drawn.definition)).toEqual([]);
    const [own] = drawn.definition.materials ?? [];
    expect(own).toMatchObject({ color: "#ff0000", textures: { fit: "once", faces: ["top"], paint: { color: { marks: [line] } } } });
    expect(partFinishes(drawn.definition)).toEqual(partFinishes(def).map((f) => (f === "#ff0000" ? own?.id : f)));
    // The window fits its sheet to these.
    expect(partMaterialMeshes(drawn.definition).find((m) => m.material === own?.id)?.drawn.length).toBeGreaterThan(0);
  });

  it("give clash its pieces where it now is", () => {
    const top = (def: PartTypeDefinition, bend: number) => Math.max(...partConvexPieces(def, { bend }).pieces.flatMap((p) => Array.from(p.positions).filter((_, i) => i % 3 === 2)));
    const def = bars(skinOf([tube({ rings: [at(0, 0), at(300, 0), at(700, 0)] })]));
    expect(top(def, 0)).toBeLessThan(30);
    expect(top(def, 90)).toBeGreaterThan(690);
  });

  it("give clash few corners, however finely they are drawn", () => {
    const round = (at: number, radius: number): Ring => ({ at: { x: at, y: 0, z: 0 }, radius });
    const def = bars(skinOf([tube({ around: 48, rings: [round(-300, 60), round(-200, 160), round(0, 200), round(200, 160), round(300, 60)] })]));
    const read = partConvexPieces(def, {}, "fine").pieces.map((p) => p.positions.length / 3);
    expect(Math.max(...read)).toBeGreaterThan(50);
    expect(Math.max(...read)).toBeLessThanOrEqual(134);
  });

  it("draw one in a part that doesn't move", () => {
    const { model, ...rest } = bars(skinOf([tube()]));
    const { bodies, joints, closures, ...still } = model as PartModel3;
    expect([bodies.length, joints.length, closures.length]).toEqual([1, 1, 0]);
    const def = partTypeDefinitionSchema.parse({ ...rest, instanceParams: [], model: { ...still, schema: 2 } });
    expect(partTypeIssues(def)).toEqual([]);
    expect(partMesh(def).triangleCount).toBeGreaterThan(200);
    expect(partDrawnSkins(def)[0]?.bodies).toEqual(["ground"]);
  });
});

describe("what is refused, in words", () => {
  const says = (skin: Skin, change?: (m: PartModel3) => PartModel3) => messages(bars(skin, change));
  it.each([
    ["a body it doesn't have", skinOf([tube()], { follow: ["tail"] }), /"Sleeve": it follows tail, which the part doesn't have \(it has ground, far\)/],
    ["rings of different counts", skinOf([{ rings: [at(0, 0), { points: [100, 0, 0, 100, 10, 0, 100, 0, 10] }] }]), /rings of 8 and 3 points; every ring of a patch has as many/],
    ["half a point", skinOf([{ rings: [{ points: [0, 0, 0, 1, 1, 1, 2] }, { points: [0, 0, 0, 1, 1, 1, 2] }] }]), /aren't x, y and z for each point/],
    ["no size", skinOf([tube({ rings: [at(0, 0), at(50, 0, { radius: 0 }), at(100, 0)] })]), /ring 2 has no size/],
    ["more than it can draw", skinOf([{ rings: Array.from({ length: 200 }, (_, i) => at(i * 10, 0)), around: 40 }], { smooth: 3 }), /at most 200000\. Lower smooth \(now 3\)/],
  ])("%s", (_, skin, words) => expect(says(skin)).toMatch(words));

  it("more than two faces along one line", () => {
    const fin = (y: number): Skin["patches"][number] => ({ sheet: true, rings: [{ points: [0, 0, 0, 0, 0, 100] }, { points: [100, y, 0, 100, y, 100] }] });
    expect(says(skinOf([fin(0), fin(50), fin(-50)]))).toMatch(/more than two of its faces meet along one line/);
  });

  it("a body that lists it, or a mirror that repeats it", () => {
    expect(says(skinOf([tube()]), (m) => ({ ...m, bodies: [{ id: "far", name: "Far bar", features: ["f_b", "sleeve"] }] }))).toMatch(/lists sleeve, a skin/);
    expect(says(skinOf([tube()]), (m) => ({ ...m, features: [...m.features, { kind: "mirror", id: "other", name: "Other", features: ["sleeve"], plane: "center_fb" }] }))).toMatch(/a skin that follows bodies of its own/);
  });

  it("is kept from peers that can't read it", () => {
    expect(partTypeProtocolFeatures(bars(skinOf([tube()])))).toContain(GEOMETRY_PART_SKIN_1_FEATURE);
    expect(partTypeProtocolFeatures(bars(skinOf([tube()]), (m) => ({ ...m, features: m.features.slice(0, 2) })))).not.toContain(GEOMETRY_PART_SKIN_1_FEATURE);
  });
});
