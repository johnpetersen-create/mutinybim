/**
 * @jest-environment node
 *
 * A slab whose body is a faceted brep (ArchiCAD writes slabs this way with "elements with junctions" exported as
 * BRep) converts like an extruded slab when the brep is one footprint pushed straight up: its outline, thickness and
 * the height of its top, with any holes cut right through it (a stair or shaft opening) as the slab's holes. A slab
 * written as layers stacked one on the next, each the same footprint, is one slab as thick as them all. A sloped or
 * stepped brep slab stays linked as a mesh. Synthetic STEP only.
 *
 * Fails on main: every brep slab stayed linked as "its shape is a mesh", and a layered one as "it isn't flat".
 */
import type { Slab, Vec2 } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Breps", disciplines: ["architecture"] };

/** A faceted brep of the given faces, each one loop of corners; `holes` adds inner loops to a face. */
function brep(f: IfcText, faces: readonly (readonly P3[])[], holes: ReadonlyMap<number, readonly (readonly P3[])[]> = new Map()): number {
  const loop = (pts: readonly P3[]) => f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
  const ids = faces.map((pts, i) => {
    const outer = `#${f.add("IFCFACEOUTERBOUND", `#${loop(pts)},.T.`)}`;
    const inner = (holes.get(i) ?? []).map((hole) => `,#${f.add("IFCFACEBOUND", `#${loop(hole)},.F.`)}`).join("");
    return f.add("IFCFACE", `(${outer}${inner})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/** One upright face per edge of `outline`, from `z0` up by `height`. */
function sideFaces(outline: readonly P2[], z0: number, height: number): P3[][] {
  const z1 = z0 + height;
  return outline.map(([x, y], i): P3[] => {
    const [nx, ny] = outline[(i + 1) % outline.length] as P2;
    return [[x, y, z0], [nx, ny, z0], [nx, ny, z1], [x, y, z1]];
  });
}

/** The faces of `outline` pushed up from `z0` by `height`: bottom, top and one upright face per edge. */
function prismFaces(outline: readonly P2[], z0: number, height: number): P3[][] {
  return [[...outline].reverse().map(([x, y]): P3 => [x, y, z0]), outline.map(([x, y]): P3 => [x, y, z0 + height]), ...sideFaces(outline, z0, height)];
}

/** `outline` pushed up, with each of `holes` cut right through it: the holes as inner loops of the bottom and top. */
function holedBrep(f: IfcText, outline: readonly P2[], holes: readonly (readonly P2[])[], z0: number, height: number): number {
  const faces = [...prismFaces(outline, z0, height), ...holes.flatMap((h) => sideFaces(h, z0, height))];
  const at = (z: number) => holes.map((h) => h.map(([x, y]): P3 => [x, y, z]));
  return brep(f, faces, new Map([[0, at(z0)], [1, at(z0 + height)]]));
}

function brepSlab(f: IfcText, name: string, at: P3, items: readonly number[]): number {
  return f.product("Level 1", "IFCSLAB", name, at, f.body(items, "Body", "Brep"), ".FLOOR.");
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

/** The one slab the plan brings in. */
function slabOf(plan: ReturnType<typeof importIfc>): Slab {
  const slab = plan.records.find((r): r is Slab => r.kind === "slab");
  if (!slab) throw new Error("no slab");
  return slab;
}

/** A loop's corners, sorted, so loops that start at different corners compare equal. */
const corners = (loop: readonly Vec2[]): string[] => loop.map((p) => `${p.x},${p.y}`).sort();

const RECT: P2[] = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]];

describe("a slab drawn as a faceted brep", () => {
  it("a box converts as a slab with its outline, thickness and the height of its top", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Floor", [1000, 2000, 2750], [brep(f, prismFaces(RECT, 0, 250))]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const slab = slabOf(plan);
    expect(slab).toMatchObject({ thickness: 250, placement: { kind: "area", offsetMm: 3000, vertical: "top" } });
    expect(corners(slab.outline)).toEqual(corners([{ x: 1000, y: 2000 }, { x: 7000, y: 2000 }, { x: 7000, y: 6000 }, { x: 1000, y: 6000 }]));
  });

  it("holes cut right through it come with it, as the slab's holes", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const stair: P2[] = [[1000, 1000], [3500, 1000], [3500, 2000], [1000, 2000]];
    const shaft: P2[] = [[4500, 2500], [5000, 2500], [5000, 3000], [4500, 3000]];
    brepSlab(f, "Floor with openings", [0, 0, -250], [holedBrep(f, RECT, [stair, shaft], 0, 250)]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const slab = slabOf(plan);
    expect(slab.thickness).toBe(250);
    expect(corners(slab.outline)).toEqual(corners(RECT.map(([x, y]) => ({ x, y }))));
    expect(slab.placement).toMatchObject({ kind: "area", levelId: "L1", offsetMm: 0, vertical: "top" });
    const holes = slab.placement?.kind === "area" ? slab.placement.holes ?? [] : [];
    expect(holes.map(corners).sort()).toEqual([stair, shaft].map((h) => corners(h.map(([x, y]) => ({ x, y })))).sort());
  });

  it("layers stacked one on the next, each the same footprint, are one slab as thick as them all", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Layered", [0, 0, 0], [brep(f, prismFaces(RECT, -333, 133)), brep(f, prismFaces(RECT, -200, 200))]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "slab")).toMatchObject({ thickness: 333 });
    expect(plan.records.find((r) => r.kind === "slab")).not.toHaveProperty("placement");
  });

  it("layers of different footprints, or with a gap between them, stay linked and say so", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Narrower layer", [0, 0, 0], [brep(f, prismFaces(RECT, -333, 133)), brep(f, prismFaces([[0, 0], [5000, 0], [5000, 4000], [0, 4000]], -200, 200))]);
    brepSlab(f, "Apart", [0, 0, 0], [brep(f, prismFaces(RECT, -500, 100)), brep(f, prismFaces(RECT, -200, 200))]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(Array(2).fill("it is made of several solids that aren't layers of one footprint stacked one on the next"));
  });

  it("a sloped slab and a stepped edge come in as generic prisms, not slabs; a pocket whose floor is missing stays linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Sloped: a roof plate whose top and bottom rise 1 m along x.
    const sloped: P3[][] = [
      [[0, 0, 0], [0, 4000, 0], [6000, 4000, 1000], [6000, 0, 1000]],
      [[0, 0, 200], [6000, 0, 1200], [6000, 4000, 1200], [0, 4000, 200]],
      [[0, 0, 0], [6000, 0, 1000], [6000, 0, 1200], [0, 0, 200]],
      [[0, 4000, 0], [0, 4000, 200], [6000, 4000, 1200], [6000, 4000, 1000]],
      [[0, 0, 0], [0, 0, 200], [0, 4000, 200], [0, 4000, 0]],
      [[6000, 0, 1000], [6000, 4000, 1000], [6000, 4000, 1200], [6000, 0, 1200]],
    ];
    brepSlab(f, "Sloped", [0, 0, 0], [brep(f, sloped)]);
    // Stepped: a rebate 100 mm deep along one edge, so the section has three heights.
    const section: P2[] = [[0, 0], [6000, 0], [6000, 150], [5800, 150], [5800, 250], [0, 250]];
    const along = section.map(([x, z], i): P3[] => {
      const [nx, nz] = section[(i + 1) % section.length] as P2;
      return [[x, 0, z], [x, 4000, z], [nx, 4000, nz], [nx, 0, nz]];
    });
    brepSlab(f, "Stepped", [0, 0, 0], [brep(f, [section.map(([x, z]): P3 => [x, 0, z]), section.map(([x, z]): P3 => [x, 4000, z]).reverse(), ...along])]);
    // A pocket: a hole in the top only, its sides going part way down (the pocket's floor left out: its sides rule it out).
    const pocket: P2[] = [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]];
    const faces = [...prismFaces(RECT, 0, 250), ...sideFaces(pocket, 100, 150)];
    brepSlab(f, "Pocket", [0, 0, 0], [brep(f, faces, new Map([[1, [pocket.map(([x, y]): P3 => [x, y, 250])]]]))]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its shape is a mesh that isn't one closed solid: it isn't closed: 4 edges border only one triangle"]);
    // Both are one outline pushed along y, so they need nowhere to keep a mesh.
    const parts = plan.records.filter((r) => r.kind === "part");
    expect(parts.map((p) => ("provenance" in p ? p.kind : null))).toEqual(["part", "part"]);
    expect(plan.records.flatMap((r) => (r.kind === "part_type" ? [r.definition.geometry.map((g) => g.kind)] : []))).toEqual([["extrusion"], ["extrusion"]]);
  });
});
