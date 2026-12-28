/**
 * @jest-environment node
 *
 * IFC4 writes most bodies as an IfcTriangulatedFaceSet or IfcPolygonalFaceSet. A wall, slab or pipe drawn so reads
 * as fully as the same shape drawn as an IFC2X3 faceted brep: a wall with thin slots, a slab with shallow notches,
 * a wall whose top is cut by planes (a gable) and a pipe or duct piece that is a tube of triangles each come in as
 * their brep does, with the same records. Shapes the brep reader keeps linked stay linked as triangles too. Synthetic
 * STEP only: each case writes one shape as a brep and as triangles and compares what comes in.
 *
 * Fails before the fix: as triangles, each of these stayed linked as "its shape is a mesh".
 */
import type { BimElement, RunSegment, Wall } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";
import { material } from "./revit-mep-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Face sets", disciplines: ["architecture", "mechanical"] };

function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** A simple planar polygon cut into triangles (ear clipping in the plane its normal is most across), its winding kept. */
function triangles(loop: readonly P3[]): P3[][] {
  const n = loop.reduce((s, p, i) => {
    const q = loop[(i + 1) % loop.length] as P3;
    return [s[0] + (p[1] - q[1]) * (p[2] + q[2]), s[1] + (p[2] - q[2]) * (p[0] + q[0]), s[2] + (p[0] - q[0]) * (p[1] + q[1])];
  }, [0, 0, 0]);
  const drop = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]!) > Math.abs(n[a]!) ? b : a));
  const [u, v] = [(drop + 1) % 3, (drop + 2) % 3] as [number, number];
  const sign = Math.sign(n[drop]!);
  const flat = (p: P3): [number, number] => [p[u] as number, p[v] as number];
  const cross = (a: P3, b: P3, c: P3) => {
    const [ax, ay] = flat(a), [bx, by] = flat(b), [cx, cy] = flat(c);
    return sign * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  };
  const inside = (p: P3, a: P3, b: P3, c: P3) => cross(a, b, p) > 0 && cross(b, c, p) > 0 && cross(c, a, p) > 0;
  const left = [...loop];
  const out: P3[][] = [];
  while (left.length > 3) {
    const i = left.findIndex((b, k) => {
      const a = left[(k + left.length - 1) % left.length] as P3, c = left[(k + 1) % left.length] as P3;
      return cross(a, b, c) > 1e-9 && !left.some((p) => p !== a && p !== b && p !== c && inside(p, a, b, c));
    });
    if (i < 0) throw new Error("not a simple polygon");
    out.push([left[(i + left.length - 1) % left.length] as P3, left[i] as P3, left[(i + 1) % left.length] as P3]);
    left.splice(i, 1);
  }
  out.push(left);
  return out;
}

/** The faces as one IfcTriangulatedFaceSet: every corner once, each face cut into triangles. `closed`: its flag. */
function faceSet(f: IfcText, faces: readonly (readonly P3[])[], closed = ".T.", drop = 0): number {
  const keys = new Map<string, number>();
  const coords: P3[] = [];
  const index = (p: P3) => {
    const k = p.join(",");
    if (!keys.has(k)) {
      keys.set(k, coords.length + 1);
      coords.push(p);
    }
    return keys.get(k)!;
  };
  const tris = faces.flatMap(triangles).slice(drop).map((t) => `(${t.map(index).join(",")})`);
  const list = f.add("IFCCARTESIANPOINTLIST3D", `(${coords.map((p) => `(${p.map((x) => (Number.isInteger(x) ? `${x}.` : `${x}`)).join(",")})`).join(",")})`);
  return f.add("IFCTRIANGULATEDFACESET", `#${list},$,${closed},(${tris.join(",")}),$`);
}

/** A wall 4000 long, 200 thick and 3000 high, with a 3 mm notch 150 mm long and 43 mm deep at its start's corner. */
function notchedWall(): P3[][] {
  const [z0, z1] = [2287, 2290];
  return [
    [[0, -100, 0], [0, 100, 0], [4000, 100, 0], [4000, -100, 0]],
    [[0, -100, 3000], [4000, -100, 3000], [4000, 100, 3000], [0, 100, 3000]],
    [[0, -100, 0], [4000, -100, 0], [4000, -100, 3000], [0, -100, 3000], [0, -100, z1], [150, -100, z1], [150, -100, z0], [0, -100, z0]],
    [[0, 100, 0], [0, 100, 3000], [4000, 100, 3000], [4000, 100, 0]],
    [[0, -100, 0], [0, -100, z0], [0, -57, z0], [0, -57, z1], [0, -100, z1], [0, -100, 3000], [0, 100, 3000], [0, 100, 0]],
    [[4000, -100, 0], [4000, 100, 0], [4000, 100, 3000], [4000, -100, 3000]],
    [[0, -100, z0], [150, -100, z0], [150, -57, z0], [0, -57, z0]],
    [[0, -100, z1], [0, -57, z1], [150, -57, z1], [150, -100, z1]],
    [[0, -57, z0], [150, -57, z0], [150, -57, z1], [0, -57, z1]],
    [[150, -100, z0], [150, -100, z1], [150, -57, z1], [150, -57, z0]],
  ];
}

/** A section across a slab, in (x, z), pushed along y for `length`: its ends and one face per edge. */
function sectionFaces(section: readonly P2[], length: number): P3[][] {
  const at = ([x, z]: P2, y: number): P3 => [x, y, z];
  const sides = section.map((p, i) => {
    const q = section[(i + 1) % section.length] as P2;
    return [at(p, 0), at(q, 0), at(q, length), at(p, length)];
  });
  return [[...section].reverse().map((p) => at(p, 0)), section.map((p) => at(p, length)), ...sides];
}

/** A gable wall: 4000 long, 200 thick, its eaves at 3000 and its ridge at 4000 over its middle. */
function gableWall(): P3[][] {
  const end = (x: number, z: number): P3[] => [[x, -100, 0], [x, 100, 0], [x, 100, z], [x, -100, z]];
  return [
    [[0, -100, 0], [0, 100, 0], [4000, 100, 0], [4000, -100, 0]],
    [[0, -100, 3000], [2000, -100, 4000], [2000, 100, 4000], [0, 100, 3000]],
    [[2000, -100, 4000], [4000, -100, 3000], [4000, 100, 3000], [2000, 100, 4000]],
    [[0, -100, 0], [4000, -100, 0], [4000, -100, 3000], [2000, -100, 4000], [0, -100, 3000]],
    [[0, 100, 0], [0, 100, 3000], [2000, 100, 4000], [4000, 100, 3000], [4000, 100, 0]],
    end(0, 3000).reverse(),
    end(4000, 3000),
  ];
}

/** A round tube of `n` corners, radius `r`, from (0, 0, 2800) along x for `length`, each side in two triangles; `ends`: with its end faces. */
function tube(r: number, length: number, ends: boolean, n = 16): P3[][] {
  const ring = Array.from({ length: n }, (_, i): P3 => [0, Math.round(r * Math.cos((2 * Math.PI * i) / n) * 1000) / 1000, 2800 + Math.round(r * Math.sin((2 * Math.PI * i) / n) * 1000) / 1000]);
  const at = (p: P3, x: number): P3 => [x, p[1], p[2]];
  const sides = ring.map((p, i): P3[] => {
    const q = ring[(i + 1) % n] as P3;
    return [at(p, 0), at(q, 0), at(q, length), at(p, length)];
  });
  return ends ? [[...ring].reverse(), ring.map((p) => at(p, length)), ...sides] : sides;
}

type Make = (f: IfcText, faces: readonly (readonly P3[])[]) => number;
const asBrep: Make = (f, faces) => brep(f, faces);
const asTriangles: Make = (f, faces) => faceSet(f, faces);

/** One product of this class drawn with these faces, imported. */
function importOne(entity: string, faces: readonly (readonly P3[])[], make: Make, predefined = ".STANDARD.") {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const item = make(f, faces);
  const id = f.product("Level 1", entity, "Piece", [0, 0, 0], f.body([item], "Body", make === asBrep ? "Brep" : "Tessellation"), predefined);
  if (entity === "IFCPIPESEGMENT") f.assign(f.system("Domestic Cold Water", "DOMESTICCOLDWATER"), [id]);
  return importIfc(f.text(), opts);
}

type XY = { readonly x: number; readonly y: number };
/** An outline anticlockwise from its lowest-left corner: where and which way round a file runs a loop says nothing about the shape. */
const fromCorner = (loop: readonly XY[]): XY[] => {
  const twice = loop.reduce((sum, p, k) => sum + p.x * loop[(k + 1) % loop.length]!.y - loop[(k + 1) % loop.length]!.x * p.y, 0);
  const ring = twice < 0 ? [...loop].reverse() : loop;
  const i = ring.reduce((best, p, k) => (p.x < ring[best]!.x || (p.x === ring[best]!.x && p.y < ring[best]!.y) ? k : best), 0);
  return [...ring.slice(i), ...ring.slice(0, i)];
};

/** A wall drawn from its lower-left end: which end a face set's wall starts from says nothing about the shape. */
function fromLeft(wall: Wall): Partial<Wall> {
  const { start, end, bodyProfile } = wall;
  if (start.x < end.x || (start.x === end.x && start.y <= end.y)) return {};
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  return { start: end, end: start, ...(bodyProfile ? { bodyProfile: bodyProfile.map((q) => ({ ...q, atMm: length - q.atMm })).reverse() } : {}) };
}

/** What a plan brings in, ids and where it came from left out, outlines from one corner and walls from one end, so two files' records compare. */
function shapes(plan: ReturnType<typeof importIfc>, kind: BimElement["kind"]): unknown[] {
  return plan.records.filter((r) => r.kind === kind).map((r) => {
    const { id: _id, provenance: _p, ...rest } = r as BimElement & { provenance?: unknown; outline?: readonly XY[]; placement?: { outline?: readonly XY[] } };
    const out: Record<string, unknown> = { ...rest, ...(r.kind === "wall" ? fromLeft(r) : {}) };
    if (Array.isArray(rest.outline)) out.outline = fromCorner(rest.outline);
    if (rest.placement && Array.isArray(rest.placement.outline)) out.placement = { ...rest.placement, outline: fromCorner(rest.placement.outline) };
    return out;
  });
}

function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

describe("an IFC4 face set reads as fully as the same IFC2X3 brep", () => {
  it.each([
    ["a wall with a thin notch at its corner", "IFCWALL", "wall", notchedWall(), ".STANDARD."],
    ["a wall cut to a gable at its top", "IFCWALL", "wall", gableWall(), ".STANDARD."],
    ["a flat roof with a rebate along a top edge", "IFCSLAB", "slab", sectionFaces([[0, 0], [3000, 0], [3000, 165], [2992, 165], [2992, 171], [0, 171]], 6000), ".FLOOR."],
    ["a floor with a narrow slot cut up into its underside", "IFCSLAB", "slab", sectionFaces([[0, 0], [1000, 0], [1000, 152], [1006, 152], [1006, 0], [3000, 0], [3000, 171], [0, 171]], 6000), ".FLOOR."],
  ] as const)("%s: as triangles it comes in as its brep does", (_what, entity, kind, faces, predefined) => {
    const fromBrep = importOne(entity, faces, asBrep, predefined);
    const fromTriangles = importOne(entity, faces, asTriangles, predefined);
    expect(linkedReasons(fromBrep)).toEqual([]);
    expect(linkedReasons(fromTriangles)).toEqual([]);
    expect(shapes(fromTriangles, kind)).toEqual(shapes(fromBrep, kind));
    expect(shapes(fromTriangles, kind)).toHaveLength(1);
  });

  it.each([[10, 1], [16, 0]] as const)("a %i mm pocket counts toward the same 3%% slab volume limit in polygons and triangles", (depth, count) => {
    // The pocket covers a quarter of the top. It removes 2.5% or 4% of the slab.
    const ring = (lo: number, z: number): P3[] => {
      const hi = 1000 - lo;
      return [[lo, lo, z], [hi, lo, z], [hi, hi, z], [lo, hi, z]];
    };
    const points = [...ring(0, 0), ...ring(0, 100), ...ring(250, 100), ...ring(250, 100 - depth)];
    // IFC indices start at one. Walk up the outside, across the rim and down inside.
    const strip = (a: number, b: number) => [0, 1, 2, 3].map((i) => {
      const j = (i + 1) % 4;
      return [a + i, a + j, b + j, b + i];
    });
    const faces = [[4, 3, 2, 1], ...strip(1, 5), ...strip(9, 13), [13, 14, 15, 16]];
    const split = [...faces, ...strip(5, 9)].map((face) => face.map((i) => points[i - 1]!));
    const fromTriangles = importOne("IFCSLAB", split, asTriangles, ".FLOOR.");
    expect(shapes(fromTriangles, "slab")).toHaveLength(count);
    const polygons = importOne("IFCSLAB", split, (f) => {
      const coords = points.map((p) => `(${p.map((n) => `${n}.`).join(",")})`);
      const list = f.add("IFCCARTESIANPOINTLIST3D", `(${coords.join(",")})`);
      const ids = faces.map((face) => f.add("IFCINDEXEDPOLYGONALFACE", `(${face.join(",")})`));
      ids.push(f.add("IFCINDEXEDPOLYGONALFACEWITHVOIDS", "(5,6,7,8),((12,11,10,9))"));
      return f.add("IFCPOLYGONALFACESET", `#${list},.T.,(${ids.map((id) => `#${id}`).join(",")}),$`);
    }, ".FLOOR.");
    expect(shapes(polygons, "slab")).toEqual(shapes(fromTriangles, "slab"));
    expect(linkedReasons(polygons)).toEqual(linkedReasons(fromTriangles));
  });

  it("the gable's top comes in as its two planes, not as the box under it", () => {
    const plan = importOne("IFCWALL", gableWall(), asTriangles);
    const wall = plan.records.find((r): r is Wall => r.kind === "wall");
    expect(wall?.height).toBe(4000);
    const rows = wall?.bodyProfile?.map((p) => [wall.start.x < wall.end.x ? wall.start.x + p.atMm : wall.start.x - p.atMm, p.baseMm, p.topMm]);
    expect(rows && wall && wall.start.x > wall.end.x ? rows.reverse() : rows).toEqual([[0, 0, 3000], [2000, 0, 4000], [4000, 0, 3000]]);
  });

  it("a pipe drawn as an open tube of triangles (no end faces, Closed .F.) comes in as the straight pipe", () => {
    const pipe = (ends: boolean, make: Make) => {
      const f = IfcText.start();
      f.storey("Level 1", 0);
      const id = f.product("Level 1", "IFCPIPESEGMENT", "Pipe", [0, 0, 0], f.body([make(f, tube(26.9875, 3000, ends))], "Body", ends ? "Brep" : "Tessellation"), ".RIGIDSEGMENT.");
      f.assign(f.system("Domestic Cold Water", "DOMESTICCOLDWATER"), [id]);
      // A pipe with no material stays linked whatever its shape.
      material(f, "Copper", [id]);
      return importIfc(f.text(), opts);
    };
    // To a thousandth of a millimetre: the two are measured from differently ordered corners.
    const near = (p: RunSegment["start"]) => [p.x, p.y, p.z].map((n) => Math.round(n * 1000) / 1000 + 0);
    const run = (p: ReturnType<typeof importIfc>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment").map((r) => ({ start: near(r.start), end: near(r.end), size: r.size }));
    const fromTriangles = pipe(false, (f, faces) => faceSet(f, faces, ".F."));
    expect(linkedReasons(fromTriangles)).toEqual([]);
    expect(run(fromTriangles)).toHaveLength(1);
    expect(run(fromTriangles)).toEqual(run(pipe(true, asBrep)));
  });

  it("notches in the top or foot of a wall come in at the file's edges, whatever the triangles", () => {
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const between = (a: number, b: number) => Math.round(a + next() * (b - a));
    const off: unknown[] = [];
    let read = 0;
    for (let i = 0; i < 60; i++) {
      const [length, high, deep] = [between(2000, 20000), between(2200, 6000), between(5, 900)];
      const thick = [100, 150, 200, 300, 500][i % 5]!;
      const at = Array.from({ length: 4 }, () => between(150, length - 150)).sort((a, b) => a - b) as [number, number, number, number];
      if (at.some((x, k) => k > 0 && x - at[k - 1]! < 20)) continue;
      const [a, b, c, d] = at;
      const section: P2[] = i % 2 === 0
        ? [[0, 0], [length, 0], [length, high], [d, high], [d, high - deep], [c, high - deep], [c, high], [b, high], [b, high - deep], [a, high - deep], [a, high], [0, high]]
        : [[0, 0], [a, 0], [a, deep], [b, deep], [b, 0], [c, 0], [c, deep], [d, deep], [d, 0], [length, 0], [length, high], [0, high]];
      const [wall] = shapes(importOne("IFCWALL", sectionFaces(section, thick), asTriangles), "wall") as Wall[];
      if (!wall) continue;
      read++;
      const edges = (wall.bodyProfile ?? []).map((q) => wall.start.x + q.atMm);
      for (const x of at) if (!edges.some((e) => Math.abs(e - x) <= 0.5)) off.push({ i, x, edges });
    }
    expect(read).toBeGreaterThan(40);
    expect(off).toEqual([]);
  });
});

describe("an import that can keep free-form meshes as mesh files", () => {
  const withMeshFiles = { ...opts, meshFiles: true };
  const importMeshes = (entity: string, faces: readonly (readonly P3[])[], make: Make, predefined: string) => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", entity, "Piece", [0, 0, 0], f.body([make(f, faces)], "Body", "Tessellation"), predefined);
    return importIfc(f.text(), withMeshFiles);
  };

  it.each([
    ["a wall with a thin notch", "IFCWALL", "wall", notchedWall(), ".STANDARD."],
    ["a gable wall", "IFCWALL", "wall", gableWall(), ".STANDARD."],
    ["a rebated slab", "IFCSLAB", "slab", sectionFaces([[0, 0], [3000, 0], [3000, 165], [2992, 165], [2992, 171], [0, 171]], 6000), ".FLOOR."],
  ] as const)("still brings in %s as itself, keeping no mesh", (_what, entity, kind, faces, predefined) => {
    for (const make of [asTriangles, asBrep]) {
      const p = importMeshes(entity, faces, make, predefined);
      expect(linkedReasons(p)).toEqual([]);
      expect(p.meshFiles).toBeUndefined();
      expect(p.records.filter((r) => r.kind === "part")).toEqual([]);
      expect(shapes(p, kind)).toEqual(shapes(importOne(entity, faces, make, predefined), kind));
      expect(shapes(p, kind)).toHaveLength(1);
    }
  });

  it("still brings in a duct drawn as an open tube of triangles as a run", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const id = f.product("Level 1", "IFCDUCTSEGMENT", "Duct", [0, 0, 0], f.body([faceSet(f, tube(100, 3000, false), ".F.")], "Body", "Tessellation"), ".RIGIDSEGMENT.");
    f.assign(f.system("Supply Air", "AIRCONDITIONING"), [id]);
    const p = importIfc(f.text(), withMeshFiles);
    expect(p.records.filter((r) => r.kind === "run_segment")).toHaveLength(1);
    expect(p.meshFiles).toBeUndefined();
  });
});

describe("what its brep keeps linked stays linked as triangles", () => {
  it("a slot higher than a slot, a gutter's channel, an explicitly open set and a set with a triangle missing", () => {
    // A 25 mm band cut round the wall is no thin slot.
    const high = notchedWall().map((face) => face.map(([x, y, z]): P3 => [x, y, z === 2290 ? 2312 : z]));
    expect(shapes(importOne("IFCWALL", high, asBrep), "wall")).toEqual([]);
    expect(shapes(importOne("IFCWALL", high, asTriangles), "wall")).toEqual([]);
    const gutter = sectionFaces([[0, 0], [700, 0], [700, 100], [500, 100], [500, 52], [200, 52], [200, 100], [0, 100]], 6000);
    expect(shapes(importOne("IFCSLAB", gutter, asTriangles, ".FLOOR."), "slab")).toEqual([]);
    // Closed .F.: the file says it isn't a solid.
    expect(shapes(importOne("IFCWALL", gableWall(), (f, faces) => faceSet(f, faces, ".F.")), "wall")).toEqual([]);
    // One triangle left out: it doesn't close round a solid.
    expect(shapes(importOne("IFCWALL", notchedWall(), (f, faces) => faceSet(f, faces, ".T.", 1)), "wall")).toEqual([]);
    expect(shapes(importOne("IFCWALL", gableWall(), (f, faces) => faceSet(f, faces, ".T.", 1)), "wall")).toEqual([]);
  });

  it("a pipe tube with one side triangle missing stays linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const id = f.product("Level 1", "IFCPIPESEGMENT", "Pipe", [0, 0, 0], f.body([faceSet(f, tube(50, 3000, false), ".F.", 1)], "Body", "Tessellation"), ".RIGIDSEGMENT.");
    f.assign(f.system("Domestic Cold Water", "DOMESTICCOLDWATER"), [id]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "run_segment")).toEqual([]);
  });
});
