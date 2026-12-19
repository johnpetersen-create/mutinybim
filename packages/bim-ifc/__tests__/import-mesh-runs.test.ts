/**
 * @jest-environment node
 *
 * A pipe or duct piece whose body is a tube of flat faces (Revit's IFC2X3 export writes pipes so: a surface model or
 * a faceted brep, its ends polygons whose corners lie on the pipe's outside, its sides split into triangles or not)
 * converts like the same piece extruded: its line runs between the middles of its two ends, and an end whose corners
 * lie on one circle is that circle. A tube that bends, or whose ends differ, stays linked as a mesh. Synthetic STEP
 * only.
 *
 * Fails before the fix: every such piece stayed linked as "its shape is a mesh".
 */
import type { RunSegment } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Mesh runs", disciplines: ["mechanical"] };

function loop(f: IfcText, pts: readonly P3[]): number {
  const l = f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${l},.T.`)})`);
}

/** A surface model of one connected face set. */
function surfaceModel(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const set = f.add("IFCCONNECTEDFACESET", `(${faces.map((pts) => `#${loop(f, pts)}`).join(",")})`);
  return f.add("IFCFACEBASEDSURFACEMODEL", `(#${set})`);
}

/** A faceted brep of these faces. */
function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${faces.map((pts) => `#${loop(f, pts)}`).join(",")})`)}`);
}

/**
 * The faces of a section (corners in the plane across `axis`, as points from the start's middle) pushed from `from`
 * along `axis` for `length`: the two ends, and each side as two triangles when `triangles`.
 */
function tube(section: readonly P3[], from: P3, along: P3, triangles: boolean): P3[][] {
  const at = (p: P3, k: number): P3 => [from[0] + p[0] + along[0] * k, from[1] + p[1] + along[1] * k, from[2] + p[2] + along[2] * k];
  const sides = section.flatMap((p, i): P3[][] => {
    const q = section[(i + 1) % section.length] as P3;
    return triangles ? [[at(p, 0), at(q, 0), at(q, 1)], [at(p, 0), at(q, 1), at(p, 1)]] : [[at(p, 0), at(q, 0), at(q, 1), at(p, 1)]];
  });
  return [[...section].reverse().map((p) => at(p, 0)), section.map((p) => at(p, 1)), ...sides];
}

/** A circle of radius `r` across the x axis (in the y–z plane), as `n` corners. */
const ringX = (r: number, n = 24): P3[] => Array.from({ length: n }, (_, i): P3 => [0, r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
/** The same, across the z axis. */
const ringZ = (r: number, n = 24): P3[] => ringX(r, n).map(([, y, z]): P3 => [y, z, 0]);

function ductOf(f: IfcText, name: string, item: number, kind: string): number {
  return f.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], f.body([item], "Body", kind), ".RIGIDSEGMENT.");
}

/** The length the file states for a piece, mm, in Revit's "Dimensions" set. */
function stated(f: IfcText, id: number, mm: number): void {
  const prop = f.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${mm}.),$`);
  f.add("IFCRELDEFINESBYPROPERTIES", `${f.guid()},$,$,$,(#${id}),#${f.add("IFCPROPERTYSET", `${f.guid()},$,'Dimensions',$,(#${prop})`)}`);
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

function segments(plan: ReturnType<typeof importIfc>) {
  return plan.records.filter((r): r is RunSegment => r.kind === "run_segment").map((s) => ({ start: s.start, end: s.end, size: s.size }));
}

describe("a pipe or duct piece drawn as a tube of flat faces", () => {
  it("a round tube (a surface model, sides in triangles) and a square-cornered one (a brep) convert like the same pieces extruded", () => {
    const want = IfcText.start();
    want.storey("Level 1", 0);
    const w1 = want.product("Level 1", "IFCDUCTSEGMENT", "Round", [1000, 2000, 2800], want.body([want.extrude(want.circle(150), 4000, want.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0]))]), ".RIGIDSEGMENT.");
    const w2 = want.product("Level 1", "IFCDUCTSEGMENT", "Riser", [5000, 2000, 0], want.body([want.extrude(want.circle(100), 3000)]), ".RIGIDSEGMENT.");
    const w3 = want.product("Level 1", "IFCDUCTSEGMENT", "Rect", [0, 5000, 2600], want.body([want.extrude(want.rect(600, 300), 5000, want.axis3([0, 0, 0], [0, 1, 0], [1, 0, 0]))]), ".RIGIDSEGMENT.");
    want.assign(want.system("Supply Air 1", "AIRCONDITIONING"), [w1, w2, w3]);

    const f = IfcText.start();
    f.storey("Level 1", 0);
    const m1 = ductOf(f, "Round", surfaceModel(f, tube(ringX(150), [1000, 2000, 2800], [4000, 0, 0], true)), "SurfaceModel");
    // Upright, its ends 0.01 mm off square (Revit writes risers a hair off plumb).
    const m2 = ductOf(f, "Riser", surfaceModel(f, tube(ringZ(100), [5000, 2000, 0], [0.01, 0, 3000], true)), "SurfaceModel");
    const m3 = ductOf(f, "Rect", brep(f, tube([[-300, 0, -150], [300, 0, -150], [300, 0, 150], [-300, 0, 150]], [0, 5000, 2600], [0, 5000, 0], false)), "Brep");
    // A box has no way it was pushed: its stated length names the edge it runs along.
    stated(f, m3, 5000);
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [m1, m2, m3]);

    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const got = segments(plan);
    const exact = segments(importIfc(want.text(), opts));
    expect(got).toHaveLength(exact.length);
    got.forEach((s, i) => {
      const e = exact[i]!;
      expect(s.size).toEqual(e.size);
      expect(near(s.start, e.start)).toBeLessThan(0.05);
      expect(near(s.end, e.end)).toBeLessThan(0.05);
    });
    expect(got[0]).toMatchObject({ size: { shape: "round", diameter: 300 }, start: { x: 1000, y: 2000, z: 2800 }, end: { x: 5000, y: 2000, z: 2800 } });
    expect(got[2]).toMatchObject({ size: { shape: "rect", width: 600, height: 300 } });
  });

  it("a tube that bends, one whose ends differ, and one with an end cut at an angle stay linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Bent: a third ring halfway, off the line.
    const r = ringX(100);
    const at = (p: P3, o: P3): P3 => [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
    const bent: P3[][] = [];
    const rings = [[0, 0, 2800], [2000, 300, 2800], [4000, 0, 2800]] as const;
    for (let k = 0; k < 2; k++) {
      r.forEach((p, i) => {
        const q = r[(i + 1) % r.length] as P3;
        bent.push([at(p, rings[k]!), at(q, rings[k]!), at(q, rings[k + 1]!), at(p, rings[k + 1]!)]);
      });
    }
    bent.push(r.map((p) => at(p, rings[0])), r.map((p) => at(p, rings[2])));
    const d1 = ductOf(f, "Bent", surfaceModel(f, bent), "SurfaceModel");
    // Tapered: 100 radius at one end, 80 at the other.
    const small = ringX(80);
    const tapered: P3[][] = [r.map((p) => at(p, [0, 3000, 2800])), small.map((p) => at(p, [3000, 3000, 2800])), ...r.map((p, i) => [at(p, [0, 3000, 2800]), at(r[(i + 1) % r.length]!, [0, 3000, 2800]), at(small[(i + 1) % small.length]!, [3000, 3000, 2800]), at(small[i]!, [3000, 3000, 2800])])];
    const d2 = ductOf(f, "Tapered", surfaceModel(f, tapered), "SurfaceModel");
    // Mitred: one end cut at 45° in plan.
    const mitred = tube([[0, -150, -150], [0, 150, -150], [0, 150, 150], [0, -150, 150]], [0, 6000, 2800], [3000, 0, 0], false).map((face) => face.map(([x, y, z]): P3 => (x > 2000 ? [x + y - 6000, y, z] : [x, y, z])));
    const d3 = ductOf(f, "Mitred", brep(f, mitred), "Brep");
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [d1, d2, d3]);
    const plan = importIfc(f.text(), opts);
    expect(segments(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh", "its shape is a mesh", "its shape is a mesh"]);
  });

  it("requires each lateral rectangle once, even with all the original end vertices", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const box = tube([[0, -300, -150], [0, 300, -150], [0, 300, 150], [0, -300, 150]], [0, 0, 3000], [4000, 0, 0], false);
    const ring = tube(ringX(150), [0, 2000, 3000], [4000, 0, 0], false);
    const caps = ring.slice(0, 2);
    const sides = ring.slice(2);
    const twisted = sides.map(([a, b], i) => [a!, b!, sides[(i + 6) % sides.length]![2]!, sides[(i + 6) % sides.length]![3]!]);
    const bad = [
      ductOf(f, "Box missing one side", brep(f, box.slice(0, -1)), "Brep"),
      ductOf(f, "Box missing one end", brep(f, box.slice(1)), "Brep"),
      ductOf(f, "Caps and one side", surfaceModel(f, ring.slice(0, 3)), "SurfaceModel"),
      ductOf(f, "Duplicate side", surfaceModel(f, [...ring, sides[0]!]), "SurfaceModel"),
      ductOf(f, "Twist", surfaceModel(f, [...caps, ...twisted]), "SurfaceModel"),
      ductOf(f, "Crossed", surfaceModel(f, [...caps, ...sides.slice(1), [sides[0]![0]!, sides[0]![1]!, sides[0]![3]!, sides[0]![2]!]]), "SurfaceModel"),
    ];
    stated(f, bad[0]!, 4000);
    stated(f, bad[1]!, 4000);
    // Open surface with every side intact, and a complete closed shell with triangulated sides.
    const open = ductOf(f, "Open ends", surfaceModel(f, sides), "SurfaceModel");
    const split = ductOf(f, "Split", brep(f, tube(ringX(100), [0, 4000, 3000], [4000, 0, 0], true)), "Brep");
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [...bad, open, split]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual(Array<string>(bad.length).fill("its shape is a mesh"));
    expect(segments(plan).map((s) => s.size)).toEqual([{ shape: "round", diameter: 300 }, { shape: "round", diameter: 200 }]);
  });

  it("does not inflate a thin polygon inscribed in a circle to the full diameter", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const ring = ringX(150, 48);
    const thin = [0, 1, 2, 3, 24, 25, 26, 27].map((i) => ring[i]!);
    const duct = ductOf(f, "Thin", surfaceModel(f, tube(thin, [0, 0, 3000], [4000, 0, 0], false)), "SurfaceModel");
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [duct]);
    expect(segments(importIfc(f.text(), opts))).toEqual([]);
  });

  it("a piece drawn as one face of 200,000 corners stays linked as a mesh, and the rest of the file still comes in", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const n = 200_000;
    const huge = brep(f, [Array.from({ length: n }, (_, i): P3 => [Math.cos((2 * Math.PI * i) / n) * 30, Math.sin((2 * Math.PI * i) / n) * 30, 0])]);
    const d1 = ductOf(f, "Huge face", huge, "Brep");
    const d2 = ductOf(f, "Round", surfaceModel(f, tube(ringX(150), [1000, 2000, 2800], [4000, 0, 0], true)), "SurfaceModel");
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [d1, d2]);
    const plan = importIfc(f.text(), opts);
    expect(segments(plan)).toHaveLength(1);
    expect(linkedReasons(plan)).toHaveLength(1);
  });

  it("uses the sweep resolver's 1 mm allowance for the unique edge of a faceted duct", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const box: P3[] = [[0, -300, -150], [0, 300, -150], [0, 300, 150], [0, -300, 150]];
    const inside = ductOf(f, "At limit", brep(f, tube(box, [0, 0, 3000], [100, 0, 0], false)), "Brep");
    const outside = ductOf(f, "Past limit", brep(f, tube(box, [0, 2000, 3000], [100, 0, 0], false)), "Brep");
    stated(f, inside, 101);
    stated(f, outside, 102);
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [inside, outside]);
    const plan = importIfc(f.text(), opts);
    expect(segments(plan)).toEqual([{ start: { x: 0, y: 0, z: 3000 }, end: { x: 100, y: 0, z: 3000 }, size: expect.objectContaining({ shape: "rect" }) }]);
    expect(linkedReasons(plan)).toEqual([expect.stringContaining("box of flat faces")]);
  });

  it("a box of flat faces runs along the one edge its stated length names, and stays linked when no length names one edge alone", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const box = (w: number, h: number): P3[] => [[0, -w / 2, -h / 2], [0, w / 2, -h / 2], [0, w / 2, h / 2], [0, -w / 2, h / 2]];
    // 600 wide, 300 deep, 100 long (east): shorter than it is wide.
    const short = ductOf(f, "Short", brep(f, tube(box(600, 300), [0, 0, 3000], [100, 0, 0], false)), "Brep");
    stated(f, short, 100);
    // The same box with no stated length, and one whose stated length (300) is two of its edges.
    const unsaid = ductOf(f, "Unsaid", brep(f, tube(box(600, 300), [0, 2000, 3000], [100, 0, 0], false)), "Brep");
    const square = ductOf(f, "Square", brep(f, tube(box(300, 300), [0, 4000, 3000], [200, 0, 0], false)), "Brep");
    stated(f, square, 300);
    f.assign(f.system("Supply Air 1", "AIRCONDITIONING"), [short, unsaid, square]);
    const plan = importIfc(f.text(), opts);
    expect(segments(plan)).toEqual([{ start: { x: 0, y: 0, z: 3000 }, end: { x: 100, y: 0, z: 3000 }, size: expect.objectContaining({ shape: "rect" }) }]);
    const why = "its shape is a box of flat faces, and the file states no length that is one of its edges alone, so which way it runs is unknown";
    expect(linkedReasons(plan)).toEqual([why, why]);
  });
});
