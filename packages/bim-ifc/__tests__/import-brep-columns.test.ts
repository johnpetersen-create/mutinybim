/**
 * @jest-environment node
 *
 * A column whose body is a faceted brep (ArchiCAD writes its steel columns this way) converts like an extruded
 * column when the brep is one solid footprint pushed straight up. A tube (square or round) stays linked: a native
 * column is solid, so converting it would fill the hole. A sloped top, or a wall with a shaft through it, stays linked
 * too. Synthetic STEP only.
 *
 * Fails on main: every brep column stayed linked as "its shape is a mesh".
 */
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Breps", disciplines: ["architecture", "structure"] };

/** A faceted brep of faces, each an outer loop and any inner loops (holes). */
function brep(f: IfcText, faces: readonly (readonly (readonly P3[])[])[]): number {
  const loop = (pts: readonly P3[]) => f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  const ids = faces.map(([outer, ...inner]) => {
    const bounds = [`#${f.add("IFCFACEOUTERBOUND", `#${loop(outer ?? [])},.T.`)}`, ...inner.map((h) => `#${f.add("IFCFACEBOUND", `#${loop(h)},.F.`)}`)];
    return f.add("IFCFACE", `(${bounds.join(",")})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** One upright face per edge of `outline`, from z0 to z1. */
const sides = (outline: readonly P2[], z0: number, z1: number): P3[][][] =>
  outline.map(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length] as P2;
    return [[[x, y, z0], [nx, ny, z0], [nx, ny, z1], [x, y, z1]]];
  });

/** `outline` pushed up by `height`, with `hole` (if any) cut straight through it: caps with an inner loop, and the hole's own sides. */
function tubeFaces(outline: readonly P2[], height: number, hole?: readonly P2[]): P3[][][] {
  const at = (pts: readonly P2[], z: number): P3[] => pts.map(([x, y]): P3 => [x, y, z]);
  const bottom = [at([...outline].reverse(), 0), ...(hole ? [at(hole, 0)] : [])];
  const top = [at(outline, height), ...(hole ? [at([...hole].reverse(), height)] : [])];
  return [bottom, top, ...sides(outline, 0, height), ...(hole ? sides([...hole].reverse(), 0, height) : [])];
}

const square = (half: number): P2[] => [[-half, -half], [half, -half], [half, half], [-half, half]];
const polygon = (r: number, n: number): P2[] => Array.from({ length: n }, (_, i): P2 => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);

function brepColumn(f: IfcText, name: string, at: P3, faces: P3[][][]): number {
  return f.product("Level 1", "IFCCOLUMN", name, at, f.body([brep(f, faces)], "Body", "Brep"), ".COLUMN.");
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

describe("a column drawn as a faceted brep", () => {
  it("a solid box converts like an extruded column", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepColumn(f, "Box", [2000, 1000, 0], tubeFaces(square(150), 3000));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "column")).toMatchObject({ position: { x: 2000, y: 1000 }, size: { x: 300, y: 300 }, height: 3000 });
  });

  it("a square tube stays linked: a native column is solid, so the hole would be lost", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepColumn(f, "K80/80/4", [3835, 4600, 500], tubeFaces(square(40), 3610, square(36)));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "column")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is an outline with holes"]);
  });

  it("a round tube stays linked as an outline with holes", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepColumn(f, "K152,4/12,5", [0, 0, 0], tubeFaces(polygon(76.2, 18), 2682, polygon(63.7, 18)));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "column")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is an outline with holes"]);
  });

  it("a sloped top stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const faces: P3[][][] = [
      [[[-100, -100, 0], [-100, 100, 0], [100, 100, 0], [100, -100, 0]]],
      [[[-100, -100, 220], [100, -100, 270], [100, 100, 270], [-100, 100, 220]]],
      [[[-100, -100, 0], [100, -100, 0], [100, -100, 270], [-100, -100, 220]]],
      [[[100, -100, 0], [100, 100, 0], [100, 100, 270], [100, -100, 270]]],
      [[[100, 100, 0], [-100, 100, 0], [-100, 100, 220], [100, 100, 270]]],
      [[[-100, 100, 0], [-100, -100, 0], [-100, -100, 220], [-100, 100, 220]]],
    ];
    brepColumn(f, "HEB220", [0, 0, 0], faces);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "column")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh"]);
  });

  it("a wall with a shaft straight through it is not read as solid: it stays linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const outline: P2[] = [[0, -200], [4000, -200], [4000, 200], [0, 200]];
    const shaft: P2[] = [[1000, -100], [1200, -100], [1200, 100], [1000, 100]];
    f.product("Level 1", "IFCWALL", "Shaft", [0, 0, 0], f.body([brep(f, tubeFaces(outline, 3000, shaft))], "Body", "Brep"), ".STANDARD.");
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "wall")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is an outline with holes"]);
  });
});

it("recovers a solid column after merging coplanar side triangles", () => {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const triangles = tubeFaces(square(150), 3000).flatMap(face => {
    const q = face[0]!;
    return [[[q[0]!, q[1]!, q[2]!]], [[q[0]!, q[2]!, q[3]!]]];
  });
  brepColumn(f, "Triangulated", [2000, 1000, 0], triangles);
  const plan = importIfc(f.text(), opts);
  expect(linkedReasons(plan)).toEqual([]);
  expect(plan.records.find(r => r.kind === "column")).toMatchObject({ size: { x: 300, y: 300 }, height: 3000 });
});
