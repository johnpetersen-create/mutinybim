/**
 * @jest-environment node
 *
 * A part in a printed 3D view hides its own far side: a mesh is rarely one
 * convex solid, so each of its edges is tested against its own other faces
 * too. Two boxes print the same as one part as they do as two parts.
 *
 * Fails on the previous code: a front edge of a mesh not marked closed (every
 * modeled part) ignored all of its own mesh's faces, so what stood behind them
 * printed through.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { buildViewScene, cameraFrame, isKind, modelToPaper, setPartMeshProvider, type CropBox3d, type ModelState, type PartTypeDefinition, type Primitive, type Vec2, type View3dCamera } from "../src";
import { meshEdges } from "../src/drawing/mesh-projection";
import { FaceIndex, splitHidden, type ProjEdge, type ProjectedSolid } from "../src/drawing/projection";
import type { ElementSolid } from "../src/drawing/solids";
import { cameraProjector, projectSolidInBox } from "../src/drawing/view3d-drawing";
import { boxKeepPlanes } from "../src/view3d";
import { Log, twoLevels } from "./a13a-fixtures";

type P3 = { x: number; y: number; z: number };
type Box = { min: P3; max: P3 };
type Line = Extract<Primitive, { kind: "line" }>;
const p = (x: number, y: number, z: number): P3 => ({ x, y, z });

/** From the south-east and above, turned off 45 degrees so no far edge lines up with a near one. */
const TARGET = p(0, 0, 700);
const CAMERA: View3dCamera = { eye: p(9000, -13_000, 9700), target: TARGET, up: p(0, 0, 1), fovDeg: 45, orthoHeightMm: 8000 };
const camera = cameraProjector(CAMERA);
const cropBox = (min: P3, max: P3): CropBox3d => ({
  center: p((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
  halfSize: p((max.x - min.x) / 2, (max.y - min.y) / 2, (max.z - min.z) / 2),
  rotationDeg: 0,
});

/** A solid from triangles, as a part's mesh is stored: nothing says whether it is closed. */
function mesh(owner: string, corners: readonly P3[], indices: readonly number[]): ElementSolid {
  const positions = Float64Array.from(corners.flatMap((q) => [q.x, q.y, q.z]));
  const ids = Uint32Array.from(indices);
  return { owner, category: null, role: "equipment", pieces: [], mesh: { positions, indices: ids, edges: meshEdges(positions, ids) } };
}

const BOX_TRIS = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
const boxCorners = ({ min: a, max: b }: Box): P3[] => [p(a.x, a.y, a.z), p(b.x, a.y, a.z), p(b.x, b.y, a.z), p(a.x, b.y, a.z), p(a.x, a.y, b.z), p(b.x, a.y, b.z), p(b.x, b.y, b.z), p(a.x, b.y, b.z)];
const boxes = (owner: string, list: readonly Box[]): ElementSolid => mesh(owner, list.flatMap(boxCorners), list.flatMap((_, i) => BOX_TRIS.map((t) => t + 8 * i)));

const TALL: Box = { min: p(-600, -600, 0), max: p(600, 600, 1500) };
/** Behind the tall box and lower than it, seen from the south-east. */
const BEHIND: Box = { min: p(-950, 650, 0), max: p(-650, 950, 300) };

/** What a view draws of these solids, read the way `drawProjected` reads an edge's `facing`. */
function shown(solids: readonly ElementSolid[], crop?: CropBox3d): Array<{ edge: ProjEdge; visible: number }> {
  const projected: ProjectedSolid[] = solids.map((s) => projectSolidInBox(s, camera, crop ? boxKeepPlanes(crop) : []));
  const index = new FaceIndex();
  for (const f of projected.flatMap((x) => x.faces)) index.add(f);
  return projected.flatMap((x) => x.edges).map((edge) => {
    if (edge.facing === "back") return { edge, visible: 0 };
    const own = (f: { owner: string; piece: number }) => f.owner === edge.owner && f.piece === edge.piece;
    const parts = splitHidden(edge.a, edge.b, index, undefined, edge.facing === "front" ? own : undefined).visible;
    const len = Math.hypot(edge.b.u - edge.a.u, edge.b.v - edge.a.v);
    return { edge, visible: parts.reduce((sum, [a, b]) => sum + Math.hypot(b.u - a.u, b.v - a.v), 0) / len };
  });
}

/** The share of the edge a..b that shows; it must be one the solids have. */
function share(drawn: ReturnType<typeof shown>, a: P3, b: P3): number {
  const [pa, pb] = [camera.project(a), camera.project(b)];
  const near = (q: { u: number; v: number; near: number }, r: { u: number; v: number; near: number }) => Math.hypot(q.u - r.u, q.v - r.v, q.near - r.near) < 0.01;
  const hits = drawn.filter(({ edge: e }) => (near(e.a, pa) && near(e.b, pb)) || (near(e.a, pb) && near(e.b, pa)));
  if (hits.length === 0) throw new Error("no such edge");
  return Math.max(...hits.map((h) => h.visible));
}
const segments = (drawn: ReturnType<typeof shown>) => drawn.filter((d) => d.visible > 0)
  .map(({ edge: { a, b }, visible }) => [a.u, a.v, b.u, b.v, visible].map((n) => n.toFixed(3)).join(" ")).sort();

describe("a mesh hides its own far side in a 3D view", () => {
  test("a small box behind a tall one is hidden, as one mesh and as two", () => {
    const one = shown([boxes("one", [TALL, BEHIND])]);
    const two = shown([boxes("tall", [TALL]), boxes("small", [BEHIND])]);
    expect(segments(one)).toEqual(segments(two));
    // The tall box's nine near edges and nothing else.
    expect(one.filter((d) => d.visible > 0)).toHaveLength(9);
    expect(one.filter((d) => d.visible > 0).every((d) => d.visible > 0.999)).toBe(true);
  });

  test("a box sealed inside another prints nothing", () => {
    const inside: Box = { min: p(-200, -200, 500), max: p(200, 200, 900) };
    expect(segments(shown([boxes("a", [TALL, inside])]))).toEqual(segments(shown([boxes("a", [TALL])])));
  });

  test("a box standing on another, or flush against it, keeps the lines where they touch", () => {
    const top: Box = { min: p(-300, -300, 1500), max: p(300, 300, 1800) };
    const onTop = shown([boxes("a", [TALL, top])]);
    // Its south and east feet lie in the tall box's top face.
    expect(share(onTop, p(-300, -300, 1500), p(300, -300, 1500))).toBeCloseTo(1, 6);
    expect(share(onTop, p(300, -300, 1500), p(300, 300, 1500))).toBeCloseTo(1, 6);
    const panel: Box = { min: p(-300, -650, 400), max: p(300, -600, 900) };
    const flush = shown([boxes("a", [TALL, panel])]);
    // The panel's back east upright lies in the tall box's south face.
    expect(share(flush, p(300, -600, 400), p(300, -600, 900))).toBeCloseTo(1, 6);
    expect(share(flush, p(-300, -650, 400), p(300, -650, 400))).toBeCloseTo(1, 6);
  });

  test("an open sheet keeps every edge it shows, and hides only what is behind it", () => {
    // Two one-sided sheets facing south, the second 500 mm behind the first and rising past its top.
    const sheet = (y: number, x0: number, x1: number, z1: number) => [p(x0, y, 0), p(x1, y, 0), p(x1, y, z1), p(x0, y, z1)];
    const front = sheet(-500, -600, 600, 1000);
    const alone = shown([mesh("sheet", front, [0, 1, 2, 0, 2, 3])]);
    expect(alone.map((d) => d.visible)).toEqual([1, 1, 1, 1]);
    // Folded out to a second sheet along a shared edge: all seven edges, the fold once.
    const fold = [...front, p(600, 300, 0), p(600, 300, 1000)];
    const folded = shown([mesh("sheet", fold, [0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2])]);
    expect(folded.map((d) => d.visible)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    const both = shown([mesh("sheet", [...front, ...sheet(0, -200, 200, 2000)], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])]);
    expect(share(both, p(-600, -500, 0), p(600, -500, 0))).toBeCloseTo(1, 6);
    expect(share(both, p(-600, -500, 1000), p(600, -500, 1000))).toBeCloseTo(1, 6);
    expect(share(both, p(-200, 0, 2000), p(200, 0, 2000))).toBeCloseTo(1, 6);
    expect(share(both, p(-200, 0, 0), p(200, 0, 0))).toBe(0);
    const upright = share(both, p(200, 0, 0), p(200, 0, 2000));
    expect(upright).toBeGreaterThan(0.2);
    expect(upright).toBeLessThan(0.8);
  });

  test("where a crop box cuts the mesh, what is left still hides what is behind it, and an unmarked mesh gets no cap", () => {
    // Keep the lower 1,000 mm: the tall box's walls still stand in front of the small one.
    const low = cropBox(p(-2000, -2000, -100), p(2000, 2000, 1000));
    const one = shown([boxes("one", [TALL, BEHIND])], low);
    expect(segments(one)).toEqual(segments(shown([boxes("tall", [TALL]), boxes("small", [BEHIND])], low)));
    expect(share(one, p(-650, 650, 0), p(-950, 650, 0))).toBe(0);
    expect(share(one, p(-600, -600, 0), p(600, -600, 0))).toBeCloseTo(1, 6);
    const cut = projectSolidInBox(boxes("one", [TALL, BEHIND]), camera, boxKeepPlanes(low));
    expect([cut.cutFills, cut.cutOutlines]).toEqual([[], []]);
    // Cut away the tall box's south half: nothing of it that is gone hides anything.
    const back = cropBox(p(-2000, 640, -100), p(2000, 2000, 2000));
    expect(share(shown([boxes("one", [TALL, BEHIND])], back), p(-650, 650, 300), p(-950, 650, 300))).toBeCloseTo(1, 6);
  });
});

describe("a printed 3D view of parts", () => {
  afterEach(() => setPartMeshProvider(null));

  const part = (typeId: string, body: Partial<PartTypeDefinition>) => ({
    typeId,
    definition: { familyName: typeId, typeName: "Made up", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [{ kind: "rect", center: [0, 0], size: [1200, 1200] }], tagFields: ["mark"], source: { kind: "script" }, ...body },
  });
  /** Boxes pushed up from the part's base, joined into one body. */
  const joined = (id: string, list: readonly Box[]): Partial<PartTypeDefinition> => {
    const rings = list.map(({ min, max }) => [[min.x, min.y], [max.x, min.y], [max.x, max.y], [min.x, max.y]] as const);
    return {
      model: {
        schema: 2, id, referencePlanes: [], symbols: [], planDisplay: "model", types: [],
        sketches: rings.map((ring, i) => ({
          id: `s${i}`, name: `Box ${i}`, plane: "base",
          points: ring.map(([u, v], k) => ({ id: `s${i}p${k}`, u, v })),
          entities: ring.map((_, k) => ({ kind: "line" as const, id: `s${i}e${k}`, a: `s${i}p${k}`, b: `s${i}p${(k + 1) % 4}` })),
          constraints: ring.map(([u, v], k) => ({ kind: "fix" as const, point: `s${i}p${k}`, u, v })),
        })),
        profiles: rings.map((_, i) => ({ id: `r${i}`, name: `Box ${i}`, sketch: `s${i}`, outer: { edges: [0, 1, 2, 3].map((k) => `s${i}e${k}`) } })),
        features: list.map((b, i) => ({ kind: "extrude" as const, id: `f${i}`, name: `Box ${i}`, operation: "join" as const, profile: `r${i}`, start: b.min.z, end: b.max.z })),
      } as unknown as PartTypeDefinition["model"],
    };
  };

  /** The view's solid lines on paper, and where a model point falls on it. */
  function printed(m: ModelState): { lines: Line[]; paper: (q: P3) => Vec2 } {
    const view = m.elements["v"];
    if (!view || !isKind(view, "view")) throw new Error("no view");
    const { scene, frame } = buildViewScene(m, "v");
    const cam = cameraFrame(CAMERA);
    return {
      lines: scene.primitives.filter((q): q is Line => q.kind === "line" && !q.dash),
      paper: (q) => { const d = cam.project(q); return modelToPaper(frame, { x: d.u, y: d.v }); },
    };
  }
  const place = (types: ReadonlyArray<ReturnType<typeof part>>): Log => {
    const m = twoLevels("part-hides-itself");
    m.ok({ type: "save_part_types", label: "Made-up parts", types });
    for (const t of types) m.ok({ type: "place_part", partId: `at-${t.typeId}`, typeId: t.typeId, levelId: "L1", position: { x: 0, y: 0 } });
    m.ok({ type: "create_3d_view", viewId: "v", name: "Iso", camera: CAMERA, cropBox: cropBox(p(-3000, -3000, -100), p(3000, 3000, 3000)) });
    return m;
  };
  const lineKeys = (lines: readonly Line[]) => lines.map((l) => [l.a, l.b].map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`).sort().join(" ")).sort();

  test("two boxes print the same as one part and as two parts", async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const one = printed(place([part("t.both", joined("both", [TALL, BEHIND]))]).head);
    const two = printed(place([part("t.tall", joined("tall", [TALL])), part("t.small", joined("small", [BEHIND]))]).head);
    expect(two.lines).toHaveLength(9);
    expect(lineKeys(one.lines)).toEqual(lineKeys(two.lines));
  });

  test("a U-shaped part hides its own far leg", () => {
    // Open to the west; the north leg stands behind the south one and is no taller.
    const profile: [number, number][] = [[-600, -600], [600, -600], [600, 600], [-600, 600], [-600, 400], [400, 400], [400, -400], [-600, -400]];
    const { lines, paper } = printed(place([part("t.u", { geometry: [{ kind: "extrusion", profile, z: 0, height: 1500 }] })]).head);
    const along = (a: P3, b: P3) => {
      const [q, r] = [paper(a), paper(b)];
      const len = Math.hypot(r.x - q.x, r.y - q.y);
      const at = (s: Vec2) => ({ t: ((s.x - q.x) * (r.x - q.x) + (s.y - q.y) * (r.y - q.y)) / len, off: Math.abs((s.x - q.x) * (r.y - q.y) - (s.y - q.y) * (r.x - q.x)) / len });
      return lines.map((l) => [at(l.a), at(l.b)] as const).filter(([s, e]) => s.off < 0.05 && e.off < 0.05)
        .reduce((sum, [s, e]) => sum + Math.max(0, Math.min(len, Math.max(s.t, e.t)) - Math.max(0, Math.min(s.t, e.t))), 0) / len;
    };
    // The inside faces of the slot turn toward the viewer below the south leg: their feet are behind it.
    expect(along(p(-600, 400, 0), p(400, 400, 0))).toBeLessThan(0.02);
    expect(along(p(-600, 400, 1500), p(400, 400, 1500))).toBeGreaterThan(0.98);
    expect(along(p(-600, -600, 0), p(600, -600, 0))).toBeGreaterThan(0.98);
    expect(along(p(600, -600, 0), p(600, -600, 1500))).toBeGreaterThan(0.98);
  });
});
