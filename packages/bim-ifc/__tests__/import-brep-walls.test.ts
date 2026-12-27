/**
 * @jest-environment node
 *
 * A wall whose body is a faceted brep (ArchiCAD writes walls this way with "elements with junctions" exported as
 * BRep) converts like an extruded wall when the brep is one footprint pushed straight up: a box, or a piece whose
 * ends are cut at an angle, however its sides are split into faces. Any other brep wall stays linked as a mesh, and
 * a brep beam isn't read as an upright prism. Synthetic STEP only.
 *
 * Fails on main: every brep wall stayed linked as "its shape is a mesh", and the door in one with it. A box with thin
 * slots cut into it (#930) stayed linked that way too.
 */
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Breps", disciplines: ["architecture"] };

/** A faceted brep of the given faces, each one loop of corners; `holes` adds an inner loop to a face. */
function brep(f: IfcText, faces: readonly (readonly P3[])[], holes: ReadonlyMap<number, readonly P3[]> = new Map()): number {
  const loop = (pts: readonly P3[]) => f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  const ids = faces.map((pts, i) => {
    const outer = `#${f.add("IFCFACEOUTERBOUND", `#${loop(pts)},.T.`)}`;
    const hole = holes.get(i);
    const inner = hole ? `,#${f.add("IFCFACEBOUND", `#${loop(hole)},.F.`)}` : "";
    return f.add("IFCFACE", `(${outer}${inner})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** The faces of `outline` pushed up from `z0` by `height`: bottom, top and one upright face per edge. */
function prismFaces(outline: readonly P2[], z0: number, height: number): P3[][] {
  const z1 = z0 + height;
  const sides = outline.map(([x, y], i): P3[] => {
    const [nx, ny] = outline[(i + 1) % outline.length] as P2;
    return [[x, y, z0], [nx, ny, z0], [nx, ny, z1], [x, y, z1]];
  });
  return [[...outline].reverse().map(([x, y]): P3 => [x, y, z0]), outline.map(([x, y]): P3 => [x, y, z1]), ...sides];
}

/** The five faces of a box-shaped recess cut into a face at `y0`, reaching back to `y1`: floor, ceiling, back and ends. */
function recess(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): P3[][] {
  return [
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
    [[x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
    [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]],
  ];
}

function brepWall(f: IfcText, name: string, at: P3, faces: number, axis?: P3): number {
  return f.product("Level 1", "IFCWALL", name, at, f.body([faces], "Body", "Brep"), ".STANDARD.", axis ? { axis } : {});
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

describe("a wall drawn as a faceted brep", () => {
  it("a box converts like an extruded wall, and the door in it with it", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const wall = brepWall(f, "Box", [0, 0, 0], brep(f, prismFaces([[0, -100], [8000, -100], [8000, 100], [0, 100]], 0, 3000)));
    f.door("Level 1", wall, [0, 0], 3000, 900, 2100, "D1");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "wall")).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thickness: 200, height: 3000 });
    expect(plan.records.find((r) => r.kind === "opening")).toMatchObject({ offset: 3000 });
  });

  it("turned and raised off its level, it keeps its line, base and height", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepWall(f, "Turned", [1000, 2000, 500], brep(f, prismFaces([[0, -50], [4000, -50], [4000, 50], [0, 50]], 0, 2500)), [0, 1, 0]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "wall")).toMatchObject({
      start: { x: 1000, y: 2000 }, end: { x: 1000, y: 6000 }, thickness: 100, height: 2500,
      placement: { startOffsetMm: 500, endOffsetMm: 500 },
    });
  });

  it("a piece with angled ends, its inner side split into two faces, converts as the extruded one does", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepWall(f, "Mitred", [0, 0, 0], brep(f, prismFaces([[0, 0], [8000, 0], [7800, 200], [4125, 200], [200, 200]], 0, 3000)));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "wall")).toMatchObject({ start: { x: 100, y: 100 }, end: { x: 7900, y: 100 }, thickness: 200, height: 3000 });
  });

  it("a stepped section or a recess in a face stays linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Stepped: an L-shaped section (a 1 m high upstand on the inner half) pushed 4 m along x.
    const section: P2[] = [[-100, 0], [100, 0], [100, 1000], [0, 1000], [0, 3000], [-100, 3000]];
    const along = section.map(([y, z], i): P3[] => {
      const [ny, nz] = section[(i + 1) % section.length] as P2;
      return [[0, y, z], [4000, y, z], [4000, ny, nz], [0, ny, nz]];
    });
    brepWall(f, "Stepped", [0, 0, 0], brep(f, [section.map(([y, z]): P3 => [0, y, z]), section.map(([y, z]): P3 => [4000, y, z]).reverse(), ...along]));
    // A top that slopes along its length converts with that top: see import-wall-tops.test.ts.
    // A recess: the outer face has a hole in it (the recess's own faces left out: the hole alone rules it out). It is
    // 200 mm high: a slot no higher than 20 mm is left out instead (see "a box with thin slots cut into it" below).
    const box = prismFaces([[0, -100], [4000, -100], [4000, 100], [0, 100]], 0, 3000);
    brepWall(f, "Recess", [0, 4000, 0], brep(f, box, new Map([[2, [[1000, -100, 2200], [1100, -100, 2200], [1100, -100, 2400], [1000, -100, 2400]]]])));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "wall")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its top isn't the same across its thickness (sloped across it, or cut over part of it)", "its shape is a mesh"]);
  });

  it("a box with thin slots cut into it converts as the box (ArchiCAD writes 3 mm slots into some walls)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A 3 mm slot 100 mm wide and 41 mm deep in the outer face, with its own five faces.
    const box = prismFaces([[0, -100], [4000, -100], [4000, 100], [0, 100]], 0, 3000);
    const slot = recess(1000, 1100, -100, -59, 2200, 2203);
    brepWall(f, "Slot", [0, 0, 0], brep(f, [...box, ...slot], new Map([[2, [[1000, -100, 2200], [1000, -100, 2203], [1100, -100, 2203], [1100, -100, 2200]]]])));
    // A 3 mm notch at the start's corner, 150 mm long and 43 mm deep: the side and end faces go round it.
    const z0 = 2287;
    const z1 = 2290;
    const notched: P3[][] = [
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
    brepWall(f, "Notch", [0, 2000, 0], brep(f, notched));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "wall")).toMatchObject([
      { start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 200, height: 3000 },
      { start: { x: 0, y: 2000 }, end: { x: 4000, y: 2000 }, thickness: 200, height: 3000 },
    ]);
  });

  it("a slot higher than 20 mm, a window's hole, a shaft or a slot reaching to the top stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const box = (): P3[][] => prismFaces([[0, -100], [4000, -100], [4000, 100], [0, 100]], 0, 3000);
    const holeIn = (x0: number, x1: number, z0: number, z1: number): P3[] => [[x0, -100, z0], [x0, -100, z1], [x1, -100, z1], [x1, -100, z0]];
    // A 25 mm slot.
    brepWall(f, "High slot", [0, 0, 0], brep(f, [...box(), ...recess(1000, 1100, -100, -59, 2200, 2225)], new Map([[2, holeIn(1000, 1100, 2200, 2225)]])));
    // A window's hole right through, 1000 by 1200.
    const through = box();
    const back = [[1000, 100, 900], [2000, 100, 900], [2000, 100, 2100], [1000, 100, 2100]] as P3[];
    const reveals = recess(1000, 2000, -100, 100, 900, 2100).filter((face) => !face.every(([, y]) => y === 100));
    brepWall(f, "Window", [0, 2000, 0], brep(f, [...through, ...reveals], new Map([[2, holeIn(1000, 2000, 900, 2100)], [4, back]])));
    // A 100 by 100 shaft through its full height: the bottom and top have a hole in them.
    const shaft: P3[] = [[2000, -50, 0], [2000, 50, 0], [2100, 50, 0], [2100, -50, 0]];
    const shafted = box();
    const sides = shaft.map(([x, y], i): P3[] => {
      const [nx, ny] = shaft[(i + 1) % shaft.length] as P3;
      return [[x, y, 0], [x, y, 3000], [nx, ny, 3000], [nx, ny, 0]];
    });
    brepWall(f, "Shaft", [0, 4000, 0], brep(f, [...shafted, ...sides], new Map([[0, shaft], [1, shaft.map(([x, y]): P3 => [x, y, 3000])]])));
    // A thin band at the top: the slot reaches the top face, so the top isn't the whole footprint.
    const topped: P3[][] = [
      [[0, -100, 0], [0, 100, 0], [4000, 100, 0], [4000, -100, 0]],
      [[0, -59, 3000], [4000, -59, 3000], [4000, 100, 3000], [0, 100, 3000]],
      [[0, -100, 0], [4000, -100, 0], [4000, -100, 2997], [0, -100, 2997]],
      [[0, -100, 2997], [4000, -100, 2997], [4000, -59, 2997], [0, -59, 2997]],
      [[0, -59, 2997], [4000, -59, 2997], [4000, -59, 3000], [0, -59, 3000]],
      [[0, 100, 0], [0, 100, 3000], [4000, 100, 3000], [4000, 100, 0]],
      [[0, -100, 0], [0, -100, 2997], [0, -59, 2997], [0, -59, 3000], [0, 100, 3000], [0, 100, 0]],
      [[4000, -100, 0], [4000, 100, 0], [4000, 100, 3000], [4000, -59, 3000], [4000, -59, 2997], [4000, -100, 2997]],
    ];
    brepWall(f, "Rebate at the top", [0, 6000, 0], brep(f, topped));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "wall")).toEqual([]);
    // The shaft's brep reads as an outline with a hole in it (see import-brep-slabs.test.ts), which a wall doesn't take;
    // the rebate at the top as a top that isn't the same across the wall (see import-wall-tops.test.ts).
    expect(linkedReasons(plan).sort()).toEqual([
      ...Array<string>(2).fill("its shape is a mesh"),
      "its shape is an outline with holes",
      "its top isn't the same across its thickness (sloped across it, or cut over part of it)",
    ]);
  });

  it("several breps, each a prism, laid side by side as layers: one wall as thick as them (import-layered-walls.test.ts)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const inner = brep(f, prismFaces([[0, 0], [4000, 0], [4000, 100], [0, 100]], 0, 3000));
    const outer = brep(f, prismFaces([[0, -100], [4000, -100], [4000, 0], [0, 0]], 0, 3000));
    f.product("Level 1", "IFCWALL", "Layers", [0, 0, 0], f.body([inner, outer], "Body", "Brep"), ".STANDARD.");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "wall")).toMatchObject([{ start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 200, height: 3000 }]);
  });

  it("several breps, each a prism, that aren't one piece together stay linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The outer layer stops 100 short of the inner one: a stepped end.
    const inner = brep(f, prismFaces([[0, 0], [4000, 0], [4000, 100], [0, 100]], 0, 3000));
    const outer = brep(f, prismFaces([[0, -100], [3900, -100], [3900, 0], [0, 0]], 0, 3000));
    f.product("Level 1", "IFCWALL", "Layers", [0, 0, 0], f.body([inner, outer], "Body", "Brep"), ".STANDARD.");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual(["it isn't one straight, upright piece"]);
  });

  it("a brep beam isn't stood on its end: it is read along its length (import-brep-beams.test.ts)", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCBEAM", "Beam", [0, 0, 2600], f.body([brep(f, prismFaces([[0, -100], [4000, -100], [4000, 100], [0, 100]], 0, 400))], "Body", "Brep"), ".BEAM.");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind !== "level")).toMatchObject([{ kind: "beam", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, placement: { startOffsetMm: 3000 } }]);
  });
});

it("merges the triangles of a faceted solid before retrying its wall profile", () => {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const faces = prismFaces([[0, -100], [8000, -100], [8000, 100], [0, 100]], 0, 3000);
  const triangles = faces.flatMap(q => [[q[0]!, q[1]!, q[2]!], [q[0]!, q[2]!, q[3]!]]);
  brepWall(f, "Triangulated", [0, 0, 0], brep(f, triangles));
  const plan = importIfc(f.text(), opts);
  expect(linkedReasons(plan)).toEqual([]);
  expect(plan.records.find(r => r.kind === "wall")).toMatchObject({ thickness: 200, height: 3000 });
});
