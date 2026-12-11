/**
 * @jest-environment node
 *
 * A ceiling whose body is a closed set of faces (IfcFaceBasedSurfaceModel, as Revit writes "Compound Ceiling"
 * coverings, Duplex's among them) converts like an extruded ceiling when the faces are one flat footprint pushed
 * straight up: its outline and the height of its underside. A face set that isn't closed (a side or the bottom
 * missing) says nothing honest about a solid, so it stays linked as a mesh, and so does a sloped one.
 *
 * Fails on main: every ceiling drawn as a surface model stayed linked as "its shape is a mesh".
 */
import type { Ceiling, Vec2 } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Ceilings", disciplines: ["architecture"] };

/** The faces of `outline` pushed up from `z0` by `height`: bottom, top and one upright face per edge. */
function prismFaces(outline: readonly P2[], z0: number, height: number): P3[][] {
  const z1 = z0 + height;
  const sides = outline.map(([x, y], i): P3[] => {
    const [nx, ny] = outline[(i + 1) % outline.length] as P2;
    return [[x, y, z0], [nx, ny, z0], [nx, ny, z1], [x, y, z1]];
  });
  return [[...outline].reverse().map(([x, y]): P3 => [x, y, z0]), outline.map(([x, y]): P3 => [x, y, z1]), ...sides];
}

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

function ceilingCovering(f: IfcText, name: string, faces: readonly (readonly P3[])[]): number {
  return f.product("Level 1", "IFCCOVERING", name, [0, 0, 0], f.body([surfaceModel(f, faces)], "Body", "SurfaceModel"), ".CEILING.");
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

const corners = (loop: readonly Vec2[]): string[] => loop.map((p) => `${p.x},${p.y}`).sort();

// An L-shaped room's ceiling, 57 mm thick, its underside 2600 mm up (Duplex's gypsum board ceilings are like this).
const L_SHAPE: P2[] = [[0, 0], [6000, 0], [6000, 3000], [2500, 3000], [2500, 5000], [0, 5000]];

describe("a ceiling drawn as a surface model", () => {
  it("a closed flat prism of faces converts as a ceiling with its outline and the height of its underside", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    ceilingCovering(f, "Compound Ceiling:Gypsum Board", prismFaces(L_SHAPE, 2600, 57));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const ceiling = plan.records.find((r): r is Ceiling => r.kind === "ceiling");
    expect(ceiling).toMatchObject({ form: "flat", heightMm: 2600, levelId: "L1" });
    expect(corners(ceiling?.outline ?? [])).toEqual(corners(L_SHAPE.map(([x, y]) => ({ x, y }))));
  });

  it("faces that don't close round a solid (its bottom or a side missing) stay linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const [bottom, top, ...sides] = prismFaces(L_SHAPE, 2600, 57);
    ceilingCovering(f, "No bottom", [top as P3[], ...sides]);
    ceilingCovering(f, "No side", [bottom as P3[], top as P3[], ...sides.slice(1)]);
    ceilingCovering(f, "Half a bottom", [[[0, 0, 2600], [2500, 0, 2600], [2500, 5000, 2600], [0, 5000, 2600]], top as P3[], ...sides]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "ceiling")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(Array(3).fill("its shape is a mesh"));
  });

  it("a sloped face set stays linked as a mesh", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const faces = prismFaces([[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 2600, 57).map((face) => face.map(([x, y, z]): P3 => [x, y, z + x / 10]));
    ceilingCovering(f, "Sloped", faces);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "ceiling")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh"]);
  });
});
