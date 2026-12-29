/**
 * @jest-environment node
 *
 * A flat slab drawn as a faceted brep with shallow notches, slots or rebates cut into it (ArchiCAD writes Schependomlaan's
 * insulated flat roofs so: a 6 mm slot from below, a 7 mm rebate along a top edge) converts as its outline pushed up,
 * the notches filled in, when they are shallow (every corner within 20 mm of the bottom or top), narrow (every
 * corner within 10 mm of the outline) and small (the brep fills at least 97% of the prism read for it). A deeper step,
 * as in a gutter, or notches taking more than that share, comes in as its own shape, not a slab. Synthetic STEP only.
 *
 * Fails on main: every notched slab stayed linked as "its shape is a mesh".
 */
import type { Slab } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Notched", disciplines: ["architecture"] };

/** A faceted brep of the given faces, each one loop of corners. */
function brep(f: IfcText, faces: readonly (readonly P3[])[]): number {
  const ids = faces.map((pts) => {
    const loop = f.add("IFCPOLYLOOP", `(${pts.map(([x, y, z]) => `#${f.pt(x, y, z)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return f.add("IFCFACETEDBREP", `#${f.add("IFCCLOSEDSHELL", `(${ids.map((id) => `#${id}`).join(",")})`)}`);
}

/**
 * A section across the slab, in (x, z), pushed along y from 0 to `length`: its two ends and one face per edge. The
 * section's shape is the slab's notches seen end on.
 */
function sectionFaces(section: readonly P2[], length: number): P3[][] {
  const at = ([x, z]: P2, y: number): P3 => [x, y, z];
  const sides = section.map((p, i) => {
    const q = section[(i + 1) % section.length] as P2;
    return [at(p, 0), at(p, length), at(q, length), at(q, 0)];
  });
  return [section.map((p) => at(p, 0)), [...section].reverse().map((p) => at(p, length)), ...sides];
}

function brepSlab(f: IfcText, name: string, faces: readonly (readonly P3[])[]): number {
  return f.product("Level 1", "IFCSLAB", name, [0, 0, 3000], f.body([brep(f, faces)], "Body", "Brep"), ".FLOOR.");
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

/** The solids of the generic models a file gives: each of these sections, pushed along y, is a prism lying level, and needs no mesh file. */
const solidsOf = (plan: ReturnType<typeof importIfc>) => plan.records.flatMap((r) => (r.kind === "part_type" ? r.definition.geometry : []));

describe("a flat slab drawn as a brep with shallow notches", () => {
  it("a flat roof with a rebate along a top edge converts as its full outline and thickness", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 3000 wide, 171 thick, a rebate 8 mm wide and 6 mm deep along the top of its far edge.
    brepSlab(f, "Flat roof", sectionFaces([[0, 0], [3000, 0], [3000, 165], [2992, 165], [2992, 171], [0, 171]], 6000));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const slab = plan.records.find((r): r is Slab => r.kind === "slab");
    expect(slab).toMatchObject({ thickness: 171, placement: { kind: "area", offsetMm: 3171, vertical: "top" } });
    expect(slab?.outline.map((p) => `${p.x},${p.y}`).sort()).toEqual(["0,0", "0,6000", "3000,0", "3000,6000"]);
  });

  it("a floor with a narrow slot cut up into its underside converts as its outline", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A 6 mm slot from below, stopping 19 mm under the top, 1000 mm in from one edge.
    brepSlab(f, "Floor", sectionFaces([[0, 0], [1000, 0], [1000, 152], [1006, 152], [1006, 0], [3000, 0], [3000, 171], [0, 171]], 6000));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.find((r) => r.kind === "slab")).toMatchObject({ thickness: 171 });
  });

  it("a gutter with a channel deeper than a notch comes in as its exact shape, not a slab", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Gutter", sectionFaces([[0, 0], [700, 0], [700, 100], [500, 100], [500, 52], [200, 52], [200, 100], [0, 100]], 6000));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(solidsOf(plan)).toMatchObject([{ kind: "extrusion", profile: { length: 8 }, height: 6000 }]);
  });

  it("shallow notches that take more than 3% of it are kept in its exact shape, not a slab's", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A strip 100 wide and 100 thick, a 10 × 20 mm rebate along both top edges: 4% of it.
    brepSlab(f, "Strip", sectionFaces([[0, 0], [100, 0], [100, 80], [90, 80], [90, 100], [10, 100], [10, 80], [0, 80]], 6000));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(solidsOf(plan)).toMatchObject([{ kind: "extrusion", profile: { length: 8 }, height: 6000 }]);
  });

  it("a thin slab with a notch deeper than 20% of its thickness comes in as its exact shape, not a slab", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 3000 wide, 40 thick screed with an 8 mm wide, 15 mm deep rebate (37.5% of thickness, < 3% of volume).
    brepSlab(f, "Thin screed", sectionFaces([[0, 0], [3000, 0], [3000, 25], [2992, 25], [2992, 40], [0, 40]], 6000));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(solidsOf(plan)).toMatchObject([{ kind: "extrusion", profile: { length: 6 }, height: 6000 }]);
  });

  it("an edge cut on a slant isn't a notch: the slab isn't squared off, however little the slant takes", () => {
    // 3000 wide and 100 thick, one edge leaning 12 mm over its height, with a rebate on the other: under 3% of it. Both ends are square.
    const leaning: P2[] = [[0, 0], [3000, 0], [2988, 100], [8, 100], [8, 94], [0, 94]];
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Leaning edge", sectionFaces(leaning, 6000));
    const plan = importIfc(f.text(), { ...opts, meshFiles: true });
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "part")).toHaveLength(1);
  });

  /** A 3000 × 6000 slab `h` thick whose top is drawn `lean` mm in from its bottom on one long side, or on all four. */
  function leaningSlab(lean: number, allSides: boolean, h = 200): ReturnType<typeof importIfc> {
    const [w, l] = [3000, 6000];
    const bottom: P3[] = [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0]];
    const top: P3[] = allSides ? [[lean, lean, h], [w - lean, lean, h], [w - lean, l - lean, h], [lean, l - lean, h]] : [[0, 0, h], [w - lean, 0, h], [w - lean, l, h], [0, l, h]];
    const sides = bottom.map((p, i) => [p, bottom[(i + 1) % 4]!, top[(i + 1) % 4]!, top[i]!]);
    const f = IfcText.start();
    f.storey("Level 1", 0);
    brepSlab(f, "Floor", [[...bottom].reverse(), top, ...sides]);
    return importIfc(f.text(), { ...opts, meshFiles: false });
  }

  // The limit is a lean in mm, whatever the slab's thickness: thin, ordinary and thick slabs on each side of it.
  const sides = [false, true].flatMap((allSides) => [100, 200, 600].map((h) => [allSides, h] as const));

  it.each(sides)("a lean up to 10 mm is drawing noise, squared off as a notch would be: still a native slab (all sides: %s, %s thick)", (allSides, h) => {
    for (const lean of [0.6, 1, 9.9]) {
      const plan = leaningSlab(lean, allSides, h);
      expect(linkedReasons(plan)).toEqual([]);
      expect(plan.records.filter((r) => r.kind === "slab")).toHaveLength(1);
    }
  });

  it.each(sides)("a lean past 10 mm is the slab's own shape: not squared off into a slab (all sides: %s, %s thick)", (allSides, h) => {
    const plan = leaningSlab(10.1, allSides, h);
    expect(plan.records.filter((r) => r.kind === "slab")).toEqual([]);
  });
});
