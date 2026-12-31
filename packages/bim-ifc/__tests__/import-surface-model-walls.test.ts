/**
 * @jest-environment node
 *
 * A wall whose body is one closed set of faces (IfcFaceBasedSurfaceModel, as Revit writes some "Basic Wall"
 * partitions and panels cut to a roof) reads as a brep wall's body does: a wall whose top isn't level along its
 * length (sloped, stepped, arched in straight pieces) converts with that top kept as its body profile. A face set
 * that isn't closed says nothing honest about a solid, so it stays linked as a mesh. Synthetic STEP only.
 *
 * A wall whose foot steps up over part of its length (over a lower roof: the Clinic's panels and partitions) converts
 * with its foot kept in the body profile too, from a surface model or a brep alike; a flat step
 * at one face is a recess in it; a groove inside its thickness, or a foot stepped up over a door in it (the door's
 * opening cut out of the body), stays linked and says why.
 *
 * Fails on main: a surface-model wall was only read when it was a plain prism, and a brep wall only when its bottom
 * was flat; such walls stayed linked as "its shape is a mesh".
 */
import type { Wall } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P2 = readonly [number, number];
type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Walls", disciplines: ["architecture"] };

/** A face-based surface model of the given faces, its corners shared between faces as Revit writes them. */
function surfaceModel(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const points = new Map<string, number>();
  const pt = ([x, y, z]: P3): number => {
    const key = `${x},${y},${z}`;
    const id = points.get(key) ?? f.pt(x, y, z);
    points.set(key, id);
    return id;
  };
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map((p) => `#${pt(p)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  const set = f.add("IFCCONNECTEDFACESET", `(${ids.map((id) => `#${id}`).join(",")})`);
  return f.add("IFCFACEBASEDSURFACEMODEL", `(#${set})`);
}

function surfaceWall(f: IfcText, name: string, faces: readonly (readonly P3[])[]): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body([surfaceModel(f, faces)], "Body", "SurfaceModel"), ".STANDARD.", { axis: [1, 0, 0] });
}

/**
 * The faces of a wall along +x, `thickness` thick (centred on y = 0), whose elevation is `outline` (points [x, z],
 * in order round it): its two faces and one face per edge of the outline across the thickness.
 */
function elevationFaces(outline: readonly P2[], thickness: number): P3[][] {
  const [y0, y1] = [-thickness / 2, thickness / 2];
  const at = (y: number) => outline.map(([x, z]): P3 => [x, y, z]);
  const across = outline.map(([x, z], i): P3[] => {
    const [nx, nz] = outline[(i + 1) % outline.length] as P2;
    return [[x, y0, z], [nx, y0, nz], [nx, y1, nz], [x, y1, z]];
  });
  return [at(y0), at(y1).reverse(), ...across];
}

const wallsOf = (plan: ReturnType<typeof importIfc>) => plan.records.filter((r): r is Wall => r.kind === "wall");
const classOf = (plan: ReturnType<typeof importIfc>, classId: string) => plan.report.classes.find((c) => c.classId === classId);
/** A wall's body profile as [x, base, top] along +x, whichever end the wall starts from. */
const profile = (w: Wall | undefined) => {
  const rows = w?.bodyProfile?.map((p) => [w.start.x < w.end.x ? w.start.x + p.atMm : w.start.x - p.atMm, p.baseMm, p.topMm]);
  return rows && w && w.start.x > w.end.x ? rows.reverse() : rows;
};

describe("a wall written as a closed surface model, its top cut", () => {
  it("a top that falls along the wall in straight pieces converts with that top", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Like the Clinic's insulated panels under a curved roof: the top in three straight pieces, 3200 down to 2900.
    surfaceWall(f, "Panel", elevationFaces([[0, 0], [1500, 0], [1500, 2900], [1000, 3050], [500, 3150], [0, 3200]], 267));
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ thickness: 267, height: 3200 });
    expect(profile(wall)).toEqual([[0, 0, 3200], [500, 0, 3150], [1000, 0, 3050], [1500, 0, 2900]]);
  });

  it("a top stepped down over part of its length converts with the step", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    surfaceWall(f, "Partition", elevationFaces([[0, 0], [4000, 0], [4000, 3400], [2700, 3400], [2700, 4600], [0, 4600]], 124));
    const [wall] = wallsOf(importIfc(f.text(), opts));
    expect(wall).toMatchObject({ height: 4600 });
    expect(profile(wall)).toEqual([[0, 0, 4600], [2700, 0, 4600], [2700, 0, 3400], [4000, 0, 3400]]);
  });

  it("a face set that isn't closed stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The same panel with one end face left out.
    const faces = elevationFaces([[0, 0], [1500, 0], [1500, 2900], [1000, 3050], [500, 3150], [0, 3200]], 267);
    surfaceWall(f, "Open panel", faces.slice(0, -1));
    const plan = importIfc(f.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its shape is a mesh", count: 1 }] });
  });
});

describe("a wall whose top bends in short stretches", () => {
  it("keeps a bend followed closely by another station", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The top bends at 500 and has a station 3 mm on: neither may be straightened away (the bend is 50 mm deep).
    surfaceWall(f, "Panel", elevationFaces([[0, 0], [1000, 0], [1000, 3050], [503, 3149.4], [500, 3150], [0, 3200]], 200));
    const [wall] = wallsOf(importIfc(f.text(), opts));
    expect(profile(wall)).toEqual([[0, 0, 3200], [503, 0, 3149], [1000, 0, 3050]]);
  });
});

describe("a wall whose foot steps up over part of its length", () => {
  it("a surface-model panel stepped up at one end, its top falling, converts with foot and top", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Like the Clinic's panel 375598: its foot 1560 up over its first 300, its top falling from 3400 to 2900.
    surfaceWall(f, "Panel", elevationFaces([[0, 1560], [300, 1560], [300, 0], [1000, 0], [1000, 2900], [500, 3200], [0, 3400]], 267));
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    const [wall] = wallsOf(plan);
    expect(wall).toMatchObject({ thickness: 267, height: 3280, placement: { startOffsetMm: 1560, endOffsetMm: 0 } });
    expect(profile(wall)).toEqual([[0, 1560, 3400], [300, 1560, 3280], [300, 0, 3280], [500, 0, 3200], [1000, 0, 2900]]);
  });

  it("a brep partition with a notch at the foot of one end converts with the notch as a step in its foot", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const faces = elevationFaces([[0, 0], [1081, 0], [1081, 500], [1108, 500], [1108, 1968], [0, 1968]], 124);
    f.product("Level 1", "IFCWALL", "Partition", [0, 0, 0], f.body([brep(f, faces)], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    const [wall] = wallsOf(importIfc(f.text(), opts));
    expect(wall).toMatchObject({ height: 1968 });
    expect(profile(wall)).toEqual([[0, 0, 1968], [1081, 0, 1968], [1081, 500, 1968], [1108, 500, 1968]]);
  });

  it("a brep whose stepped foot is missing the face up its step stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The faces of a wall raised 500 over its first 1000, the upright face of the step left out: no solid.
    const faces = elevationFaces([[0, 500], [1000, 500], [1000, 0], [3000, 0], [3000, 3000], [0, 3000]], 200);
    f.product("Level 1", "IFCWALL", "Open", [0, 0, 0], f.body([brep(f, faces.filter((_, i) => i !== 3))], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    const plan = importIfc(f.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its shape is a mesh", count: 1 }] });
  });

  it("a face with no area in the shell (an edge written there and back) doesn't keep a stepped wall linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const faces = elevationFaces([[0, 500], [1000, 500], [1000, 0], [3000, 0], [3000, 3000], [0, 3000]], 200);
    const sliver: P3[] = [[0, -100, 2000], [0, 100, 2000], [0, 100, 2000], [0, -100, 2000]];
    f.product("Level 1", "IFCWALL", "Stepped", [0, 0, 0], f.body([brep(f, [...faces, sliver])], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(profile(wallsOf(plan)[0])).toEqual([[0, 500, 3000], [1000, 500, 3000], [1000, 0, 3000], [3000, 0, 3000]]);
  });

  it("a groove along its foot, inside its thickness, stays linked and says why", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 300 thick, 2800 high; a groove 100 high under y 50..120 along its whole length.
    const [l, h, g] = [3000, 2800, 100];
    const [a, b, c, d] = [-150, 50, 120, 150];
    const faces: P3[][] = [
      [[0, a, 0], [l, a, 0], [l, a, h], [0, a, h]],
      [[0, d, 0], [0, d, h], [l, d, h], [l, d, 0]],
      [[0, a, h], [l, a, h], [l, d, h], [0, d, h]],
      [[0, a, 0], [0, b, 0], [l, b, 0], [l, a, 0]],
      [[0, c, 0], [0, d, 0], [l, d, 0], [l, c, 0]],
      [[0, b, g], [0, c, g], [l, c, g], [l, b, g]],
      [[0, b, 0], [0, b, g], [l, b, g], [l, b, 0]],
      [[0, c, 0], [l, c, 0], [l, c, g], [0, c, g]],
      [[0, a, 0], [0, a, h], [0, d, h], [0, d, 0], [0, c, 0], [0, c, g], [0, b, g], [0, b, 0]],
      [[l, a, 0], [l, b, 0], [l, b, g], [l, c, g], [l, c, 0], [l, d, 0], [l, d, h], [l, a, h]],
    ];
    f.product("Level 1", "IFCWALL", "Grooved", [0, 0, 0], f.body([brep(f, faces)], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    const plan = importIfc(f.text(), opts);
    expect(wallsOf(plan)).toEqual([]);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its foot isn't the same across its thickness (sloped across it, or cut under part of it)", count: 1 }] });
  });

  it("a flat step under only part of its thickness, along one face, is a recess in that face", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A furring wall 54 thick with a 42 x 57 rebate along its foot on one side (the Clinic's furring 396777).
    const [y0, y1, y2] = [-27, 15, 27];
    const [l, h, r] = [3900, 1816, 57];
    const faces: P3[][] = [
      [[0, y0, r], [l, y0, r], [l, y0, h], [0, y0, h]],
      [[0, y2, 0], [0, y2, h], [l, y2, h], [l, y2, 0]],
      [[0, y1, 0], [l, y1, 0], [l, y2, 0], [0, y2, 0]],
      [[0, y0, h], [l, y0, h], [l, y2, h], [0, y2, h]],
      [[0, y0, r], [0, y1, r], [l, y1, r], [l, y0, r]],
      [[l, y1, 0], [l, y1, r], [0, y1, r], [0, y1, 0]],
      [[0, y0, r], [0, y0, h], [0, y2, h], [0, y2, 0], [0, y1, 0], [0, y1, r]],
      [[l, y0, r], [l, y1, r], [l, y1, 0], [l, y2, 0], [l, y2, h], [l, y0, h]],
    ];
    surfaceWall(f, "Furring", faces);
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(wallsOf(plan)).toEqual([expect.objectContaining({ thickness: 54, height: 1816, cuts: [expect.objectContaining({ face: "right", bottomMm: 0, topMm: 57, depthMm: 42 })] })]);
  });

  it("a door beside the raised stretch, not under it, leaves the wall converting", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const id = f.product("Level 1", "IFCWALL", "Stepped", [0, 0, 0], f.body([brep(f, elevationFaces([[0, 600], [1500, 600], [1500, 0], [5000, 0], [5000, 3000], [0, 3000]], 200))], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    f.door("Level 1", id, [0, 0], 2500, 900, 2100, "D1");
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(classOf(plan, "arch.door")).toMatchObject({ converted: 1, linked: [] });
    expect(profile(wallsOf(plan)[0])).toEqual([[0, 600, 3000], [1500, 600, 3000], [1500, 0, 3000], [5000, 0, 3000]]);
  });

  it("a foot stepped up over a door in the wall stays linked, and so does the door", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The door's opening cut out of the body from below: the wall's foot 2100 up over the door.
    const id = surfaceWall(f, "Over a door", elevationFaces([[0, 0], [1000, 0], [1000, 2100], [1900, 2100], [1900, 0], [3000, 0], [3000, 3000], [0, 3000]], 150));
    f.door("Level 1", id, [0, 0], 1450, 900, 2100, "D1");
    const plan = importIfc(f.text(), opts);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its foot steps up or slopes under a door or window in it", count: 1 }] });
  });
});

function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const loop = (pts: readonly P3[]) => f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  const ids = faces.map((pts) => f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop(pts)},.T.`)})`));
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((i) => `#${i}`).join(",")})`)}`);
}

describe("a brep wall of six faces whose two long faces have very many corners", () => {
  // The wall 6000 long, 200 thick; its top over `n` points along it, by `top(x)`. The top face is one quad, so the long
  // faces' top corners lie on its edges (T-junctions) only where the top is straight.
  function manyCorners(n: number, top: (x: number) => number): P3[][] {
    const [l, y0, y1] = [6000, -100, 100];
    const xs = Array.from({ length: n }, (_, i) => (l * (n - 1 - i)) / (n - 1));
    const face = (y: number): P3[] => [[0, y, 0], [l, y, 0], ...xs.map((x): P3 => [x, y, top(x)])];
    return [
      face(y0),
      face(y1).reverse(),
      [[0, y0, 0], [0, y1, 0], [l, y1, 0], [l, y0, 0]],
      [[0, y0, 0], [0, y0, top(0)], [0, y1, top(0)], [0, y1, 0]],
      [[l, y0, 0], [l, y1, 0], [l, y1, top(l)], [l, y0, top(l)]],
      [[0, y0, top(0)], [l, y0, top(l)], [l, y1, top(l)], [0, y1, top(0)]],
    ];
  }
  const planned = (faces: P3[][]) => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCWALL", "Many", [0, 0, 0], f.body([brep(f, faces)], "Body", "Brep"), ".STANDARD.", { axis: [1, 0, 0] });
    const text = f.text();
    return () => importIfc(text, opts);
  };
  /**
   * The plan for 12,000 corners, and how many times longer it takes than for 3,000: about 4 when time grows with the
   * corners, about 16 when every corner is checked against every edge. The least processor time of three tries each, in
   * turn, so neither the machine's speed nor what else it runs decides.
   */
  const grown = (top: (x: number) => number) => {
    const few = planned(manyCorners(3000, top)), many = planned(manyCorners(12_000, top));
    const spent = (run: () => unknown): number => {
      const start = process.cpuUsage();
      run();
      const { user, system } = process.cpuUsage(start);
      return user + system;
    };
    let [least, most] = [Infinity, Infinity];
    for (let i = 0; i < 3; i++) {
      least = Math.min(least, spent(few));
      most = Math.min(most, spent(many));
    }
    return { plan: many(), times: most / least };
  };

  it("a straight sloping top split into 12,000 corners on each long face converts, in time that grows with the corners", () => {
    const { plan, times } = grown((x) => 3000 - x / 20);
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 1, linked: [] });
    expect(profile(wallsOf(plan)[0])).toEqual([[0, 0, 3000], [6000, 0, 2700]]);
    expect(times).toBeLessThan(9);
  });

  it("a curved top over 12,000 corners under a flat top face doesn't close, and stays linked as quickly", () => {
    const { plan, times } = grown((x) => 3000 - 300 * Math.sin((Math.PI * x) / 6000));
    expect(classOf(plan, "arch.wall")).toMatchObject({ converted: 0, linked: [{ reason: "its shape is a mesh", count: 1 }] });
    expect(times).toBeLessThan(9);
  });
});
