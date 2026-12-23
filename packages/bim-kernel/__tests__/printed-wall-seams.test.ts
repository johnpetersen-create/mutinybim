/**
 * @jest-environment node
 *
 * A wall is cut into blocks at its openings and where its top bends. Where two
 * blocks carry one flat face on, no line prints, whatever way the view looks:
 * a saved 3D view, the plain isometric and an elevation all ask
 * `pieceEdgeStretches`. Openings, corners, slope breaks, and the line between
 * two elements or two materials still print.
 *
 * Fails on the previous code: a saved 3D view drew every block's edges (a
 * full-height line at both jambs of each opening, and one at a gable's
 * ridge), the plain isometric dropped only lines square to the view, and an
 * elevation dropped a stepped pair's shared corner along with the seams.
 */
import { buildViewScene, isKind, modelToPaper, type Primitive, type Vec2 } from "../src";
import { pieceEdgeStretches } from "../src/drawing/piece-seams";
import { isoProjector, projectSolid, sectionProjector, type ProjEdge, type Projector } from "../src/drawing/projection";
import { elementSolid, type ElementSolid, type Piece } from "../src/drawing/solids";
import { cameraProjector, projectSolidInBox } from "../src/drawing/view3d-drawing";
import { boxKeepPlanes, cameraFrame, type View3dCamera } from "../src/view3d";
import { twoLevels, type Log } from "./a13a-fixtures";

type P3 = { x: number; y: number; z: number };
type Line = Extract<Primitive, { kind: "line" }>;

const p = (x: number, y: number, z: number): P3 => ({ x, y, z });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const SOUTH_EAST: View3dCamera = { eye: p(40_000, -30_000, 30_000), target: p(5000, 0, 2000), up: p(0, 0, 1), fovDeg: 45, orthoHeightMm: 30_000 };

/** The south wall (12 m, outside face at y = -100) holds a door from 3 to 4 m and a window from 7 to 9 m along; the east wall is a gable. */
function shed(): Log {
  const m = twoLevels("wall-seams");
  m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(-300, -300, 12_300, 8300) }, values: { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 } });
  const wall = (elementId: string, start: Vec2, end: Vec2) => m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200 }, topSurface: { to: "roof", elementId: "roof" } });
  wall("south", { x: 0, y: 0 }, { x: 12_000, y: 0 });
  wall("east", { x: 12_000, y: 0 }, { x: 12_000, y: 8000 });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "south", s: 3500, side: 1, size: { widthMm: 1000, heightMm: 2100 } });
  m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "south", s: 8000, side: 1, size: { widthMm: 2000, heightMm: 1200 }, values: { "opening.sill_mm": 900 } });
  return m;
}

function solidOf(m: Log, id: string): ElementSolid {
  const solid = elementSolid(m.head, m.head.elements[id]!, 0);
  if (!solid) throw new Error(`${id} has no body`);
  return solid;
}

/** How much of the model segment a..b (0..1) the edges lie along, at its own depth. */
function drawn(edges: readonly Pick<ProjEdge, "a" | "b">[], project: Projector["project"], a: P3, b: P3): number {
  const A = project(a);
  const B = project(b);
  const len = Math.hypot(B.u - A.u, B.v - A.v);
  if (len < 1) throw new Error("seen end-on");
  const du = (B.u - A.u) / len;
  const dv = (B.v - A.v) / len;
  const along = (q: { u: number; v: number }) => (q.u - A.u) * du + (q.v - A.v) * dv;
  const on = (q: { u: number; v: number; near: number }) =>
    Math.abs((q.u - A.u) * dv - (q.v - A.v) * du) < 1 && Math.abs(q.near - (A.near + ((B.near - A.near) * along(q)) / len)) < 1;
  const spans = edges.filter((e) => on(e.a) && on(e.b))
    .map((e) => [Math.max(0, Math.min(along(e.a), along(e.b))), Math.min(len, Math.max(along(e.a), along(e.b)))] as const)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = 0;
  for (const [t0, t1] of spans) {
    total += Math.max(0, t1 - Math.max(t0, end));
    end = Math.max(end, t1);
  }
  return total / len;
}

const views: ReadonlyArray<readonly [string, Projector, (s: ElementSolid) => readonly ProjEdge[]]> = [
  ["a saved 3D view", cameraProjector(SOUTH_EAST), (s) => projectSolidInBox(s, cameraProjector(SOUTH_EAST), []).edges],
  ["the plain isometric", isoProjector(), (s) => projectSolid(s, isoProjector()).edges],
  ["an elevation at an angle", sectionProjector({ x: -5000, y: -9000 }, { x: 15_000, y: -4000 }, 1, 50_000), (s) => projectSolid(s, sectionProjector({ x: -5000, y: -9000 }, { x: 15_000, y: -4000 }, 1, 50_000)).edges],
];

describe.each(views)("wall faces in %s", (_name, projector, edgesOf) => {
  const m = shed();
  const south = edgesOf(solidOf(m, "south"));
  const east = edgesOf(solidOf(m, "east"));
  const at = (a: P3, b: P3) => drawn(south, projector.project, a, b);

  test("the face runs on over and under each opening", () => {
    const top = Math.max(...solidOf(m, "south").pieces.flatMap((q) => q.r1.map((c) => c.z)));
    for (const x of [3000, 4000]) expect(at(p(x, -100, 2105), p(x, -100, top))).toBe(0);
    for (const x of [7000, 9000]) {
      expect(at(p(x, -100, 2105), p(x, -100, top))).toBe(0);
      expect(at(p(x, -100, 0), p(x, -100, 895))).toBe(0);
    }
  });

  test("the openings, the wall's ends and its base still print", () => {
    for (const [x0, x1, z0, z1] of [[3000, 4000, 0, 2100], [7000, 9000, 900, 2100]] as const) {
      expect(at(p(x0, -100, z0), p(x0, -100, z1))).toBeCloseTo(1, 3);
      expect(at(p(x1, -100, z0), p(x1, -100, z1))).toBeCloseTo(1, 3);
      expect(at(p(x0, -100, z1), p(x1, -100, z1))).toBeCloseTo(1, 3);
      // Nothing crosses the opening's corner into the wall.
      expect(at(p(x0 - 500, -100, z1), p(x0 - 5, -100, z1))).toBe(0);
    }
    expect(at(p(7000, -100, 900), p(9000, -100, 900))).toBeCloseTo(1, 3);
    expect(at(p(100, -100, 0), p(2990, -100, 0))).toBeCloseTo(1, 3);
    // No threshold line across the doorway's floor.
    expect(at(p(3005, -100, 0), p(3995, -100, 0))).toBe(0);
  });

  test("a gable end is one face, and its top still turns at the ridge", () => {
    const pieces = solidOf(m, "east").pieces;
    const ridge = Math.max(...pieces.flatMap((q) => q.r1.map((c) => c.z)));
    expect(pieces.length).toBeGreaterThan(1);
    const on = (a: P3, b: P3) => drawn(east, projector.project, a, b);
    expect(on(p(12_100, 4000, 0), p(12_100, 4000, ridge))).toBe(0);
    expect(on(p(11_900, 4000, ridge), p(12_100, 4000, ridge))).toBeCloseTo(1, 3);
    expect(on(p(12_100, 4000, ridge), p(12_100, 2000, ridge - 500))).toBeCloseTo(1, 3);
  });
});

test("a printed 3D view and its sheet show the window as one box on a clear wall", () => {
  const m = shed();
  m.ok({ type: "create_3d_view", viewId: "v", name: "Shed", camera: SOUTH_EAST, cropBox: { center: p(6000, 4000, 3000), halfSize: p(8000, 6000, 5000), rotationDeg: 0 } });
  const view = m.head.elements.v!;
  if (!isKind(view, "view") || !view.props?.camera3d) throw new Error("no 3D view");
  const { scene, frame } = buildViewScene(m.head, "v");
  const cam = cameraFrame(view.props.camera3d);
  const paper = (q: P3) => { const d = cam.project(q); return modelToPaper(frame, { x: d.u, y: d.v }); };
  const lines = scene.primitives.filter((q): q is Line => q.kind === "line").map((l) => ({ a: { u: l.a.x, v: l.a.y, near: 0 }, b: { u: l.b.x, v: l.b.y, near: 0 } }));
  const near = (a: P3, b: P3): number => {
    // Paper is small, so match by where a line's middle falls instead of the model tolerance above.
    const A = paper(a);
    const B = paper(b);
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    const off = (q: { u: number; v: number }) => Math.abs(((q.u - A.x) * (B.y - A.y) - (q.v - A.y) * (B.x - A.x)) / len);
    const along = (q: { u: number; v: number }) => ((q.u - A.x) * (B.x - A.x) + (q.v - A.y) * (B.y - A.y)) / (len * len);
    return lines.filter((l) => off(l.a) < 0.02 && off(l.b) < 0.02)
      .reduce((sum, l) => sum + Math.max(0, Math.min(1, Math.max(along(l.a), along(l.b))) - Math.max(0, Math.min(along(l.a), along(l.b)))), 0);
  };
  expect(near(p(9000, -100, 910), p(9000, -100, 2090))).toBeGreaterThan(0.95);
  expect(near(p(9000, -100, 2150), p(9000, -100, 3700))).toBe(0);
  expect(near(p(9000, -100, 50), p(9000, -100, 850))).toBe(0);
  expect(near(p(12_100, 4000, 100), p(12_100, 4000, 4000))).toBe(0);
});

describe("which edges of a body's pieces are seams", () => {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, finish?: string): Piece => ({
    r0: [p(x0, y0, z0), p(x1, y0, z0), p(x1, y1, z0), p(x0, y1, z0)],
    r1: [p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)],
    smooth: false, edge0: true, edge1: true, ...(finish ? { finish } : {}),
  });
  const body = (pieces: readonly Piece[], more: Partial<ElementSolid> = {}): ElementSolid => ({ owner: "e", category: "walls", role: "architecture", pieces, ...more });
  /** Total length of edges drawn, mm. */
  const length = (solid: ElementSolid): number => {
    const left = pieceEdgeStretches(solid);
    let sum = 0;
    solid.pieces.forEach((q, pi) => {
      const n = q.r0.length;
      for (let i = 0; i < n; i++) {
        for (const [slot, a, b] of [[i, q.r0[i]!, q.r0[(i + 1) % n]!], [n + i, q.r1[i]!, q.r1[(i + 1) % n]!], [2 * n + i, q.r0[i]!, q.r1[i]!]] as const) {
          for (const [t0, t1] of left(pi, slot)) sum += (t1 - t0) * Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        }
      }
    });
    return sum;
  };
  const boxLength = (dx: number, dy: number, dz: number) => 4 * (dx + dy + dz);
  const a = box(0, 0, 0, 1000, 200, 3000);
  const b = box(1000, 0, 0, 2500, 200, 3000);

  test("two flush blocks are one box, and four round a point are too", () => {
    expect(length(body([a, b]))).toBeCloseTo(boxLength(2500, 200, 3000), 3);
    expect(length(body([box(0, 0, 0, 1000, 200, 1000), box(1000, 0, 0, 2500, 200, 1000), box(0, 0, 1000, 1000, 200, 3000), box(1000, 0, 1000, 2500, 200, 3000)]))).toBeCloseTo(boxLength(2500, 200, 3000), 3);
  });

  test("an edge above a gap cannot bring its two sides within the 0.5 mm seam tolerance", () => {
    const left = pieceEdgeStretches(body([
      a, box(1000.8, 0, 0, 2500, 200, 3000),
      box(0, 0, 4000, 1000.4, 200, 5000), box(1000.8, 0, 4000, 2500, 200, 5000),
    ]));
    // The lower edges are 0.8 mm apart. Only the upper pair is within tolerance.
    expect(left(0, 9)).toEqual([[0, 1]]);
    expect(left(1, 8)).toEqual([[0, 1]]);
    expect(left(2, 9)).toEqual([]);
    expect(left(3, 8)).toEqual([]);
  });

  test("a shorter block beside a taller one keeps the corner over it", () => {
    // One L-shaped face: the seam goes up to 2000, the step's corner from there to 3000 stays, and the foot of the step is drawn.
    const step = length(body([a, box(1000, 0, 0, 2500, 200, 2000)]));
    const lShape = 2 * (2500 + 3000 + 1500 + 1000 + 1000 + 2000);
    // Six corners across the thickness: the inside corner is the shorter block's own top edge.
    expect(step).toBeCloseTo(lShape + 6 * 200, 3);
  });

  test("a bend is drawn, a flat seam is not: 0.5 degrees and none", () => {
    const bent = (dy: number): Piece => ({ ...b, r0: b.r0.map((q) => (q.x > 1000 ? p(q.x, q.y + dy, q.z) : q)), r1: b.r1.map((q) => (q.x > 1000 ? p(q.x, q.y + dy, q.z) : q)) });
    expect(length(body([a, bent(0)]))).toBeCloseTo(boxLength(2500, 200, 3000), 3);
    expect(length(body([a, bent(1500 * Math.tan(Math.PI / 360))]))).toBeGreaterThan(boxLength(2500, 200, 3000) + 4 * 3000 - 1);
  });

  test("a block that tapers to nothing against a taller one leaves only the bend", () => {
    // The first block's top falls to its base at x = 1000, where the second, a low one, carries the slope's underside on.
    const taper: Piece = { ...a, r1: a.r1.map((q) => (q.x === 1000 ? p(q.x, q.y, 0) : q)) };
    const under = box(0, 0, -500, 1000, 200, 0);
    const beside = box(1000, 0, -500, 2500, 200, 0);
    // A sloped top meeting a flat one: a side face of five corners, and an edge across the thickness at each.
    // At the bend itself that edge is there four times over: the taper's two rings and the top of each low block.
    const slope = Math.hypot(1000, 3000);
    const side = 3500 + slope + 1500 + 500 + 2500;
    expect(length(body([taper, under, beside]))).toBeCloseTo(2 * side + 5 * 200 + 3 * 200, 3);
  });

  test("different finishes, separate things, and runs keep the line where they meet flush", () => {
    const apart = boxLength(1000, 200, 3000) + boxLength(1500, 200, 3000);
    const c = box(1000, 0, 0, 2500, 200, 3000, "glazing:");
    expect(length(body([a, c]))).toBeCloseTo(apart, 3);
    expect(length(body([{ ...a, finish: "glazing:" }, c]))).toBeCloseTo(boxLength(2500, 200, 3000), 3);
    expect(length(body([a, b], { joints: true }))).toBeCloseTo(apart, 3);
    expect(length(body([a, b], { role: "mep" }))).toBeCloseTo(apart, 3);
  });

  test("two walls that meet flush are two bodies: each keeps its own end", () => {
    const camera = cameraProjector(SOUTH_EAST);
    for (const piece of [a, b]) {
      const edges = projectSolidInBox(body([piece]), camera, []).edges;
      expect(drawn(edges, camera.project, p(1000, 0, 0), p(1000, 0, 3000))).toBeCloseTo(1, 3);
    }
  });

  test("an elevation keeps a corner two blocks share where the body turns there", () => {
    // Seen from the south, two blocks touch along a line without a common face.
    const south = sectionProjector({ x: -1000, y: -1000 }, { x: 4000, y: -1000 }, 1, 9000);
    const edges = projectSolid(body([a, box(1000, 200, 0, 2500, 400, 3000)]), south).edges;
    expect(drawn(edges, south.project, p(1000, 200, 0), p(1000, 200, 3000))).toBeCloseTo(1, 3);
  });

  test("a crop box cuts what is left of an edge, not the seam back in", () => {
    const camera = cameraProjector(SOUTH_EAST);
    const planes = boxKeepPlanes({ center: p(1250, 100, 1000), halfSize: p(1200, 500, 900), rotationDeg: 0 });
    const edges = projectSolidInBox(body([a, b]), camera, planes).edges;
    expect(drawn(edges, camera.project, p(1000, 0, 150), p(1000, 0, 1850))).toBe(0);
  });

  test("a wall-sized grid of 1,600 flush panels is one box", () => {
    const n = 40;
    const grid = Array.from({ length: n * n }, (_, i) => box((i % n) * 1000, 0, Math.floor(i / n) * 1000, ((i % n) + 1) * 1000, 100, (Math.floor(i / n) + 1) * 1000));
    expect(length(body(grid))).toBeCloseTo(boxLength(40_000, 100, 40_000), 0);
  });
});
