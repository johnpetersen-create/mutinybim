/**
 * @jest-environment node
 *
 * A wall whose body is a faceted brep (ArchiCAD writes walls this way with "elements with junctions" exported as
 * BRep) converts like an extruded wall when the brep is one footprint pushed straight up: a box, or a piece whose
 * ends are cut at an angle, however its sides are split into faces. Any other brep wall stays linked as a mesh, and
 * a brep beam isn't read as an upright prism. Synthetic STEP only.
 *
 * Fails on main: every brep wall stayed linked as "its shape is a mesh", and the door in one with it.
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

  it("a stepped section, a sloped top or a recess in a face stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Stepped: an L-shaped section (a 1 m high upstand on the inner half) pushed 4 m along x.
    const section: P2[] = [[-100, 0], [100, 0], [100, 1000], [0, 1000], [0, 3000], [-100, 3000]];
    const along = section.map(([y, z], i): P3[] => {
      const [ny, nz] = section[(i + 1) % section.length] as P2;
      return [[0, y, z], [4000, y, z], [4000, ny, nz], [0, ny, nz]];
    });
    brepWall(f, "Stepped", [0, 0, 0], brep(f, [section.map(([y, z]): P3 => [0, y, z]), section.map(([y, z]): P3 => [4000, y, z]).reverse(), ...along]));
    // Sloped: a top that runs from 3000 to 3500 along its length.
    const s: P3[][] = [
      [[0, -100, 0], [0, 100, 0], [4000, 100, 0], [4000, -100, 0]],
      [[0, -100, 3000], [4000, -100, 3500], [4000, 100, 3500], [0, 100, 3000]],
      [[0, -100, 0], [4000, -100, 0], [4000, -100, 3500], [0, -100, 3000]],
      [[0, 100, 0], [0, 100, 3000], [4000, 100, 3500], [4000, 100, 0]],
      [[0, -100, 0], [0, -100, 3000], [0, 100, 3000], [0, 100, 0]],
      [[4000, -100, 0], [4000, 100, 0], [4000, 100, 3500], [4000, -100, 3500]],
    ];
    brepWall(f, "Sloped", [0, 2000, 0], brep(f, s));
    // A recess: the outer face has a hole in it (the recess's own faces left out: the hole alone rules it out).
    const box = prismFaces([[0, -100], [4000, -100], [4000, 100], [0, 100]], 0, 3000);
    brepWall(f, "Recess", [0, 4000, 0], brep(f, box, new Map([[2, [[1000, -100, 2200], [1100, -100, 2200], [1100, -100, 2203], [1000, -100, 2203]]]])));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "wall")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh", "its shape is a mesh", "its shape is a mesh"]);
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
