/**
 * @jest-environment node
 *
 * Steel framing in an IFC file: unsaved framing carries the bodies the model draws, at the height it draws them, and
 * saved members are joists, rafters, tracks and posts instead of unnamed proxies, and come back as those.
 */
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep } from "../src";
import { landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { building, structural } from "@permitzip/bim-script";
import { cfsSolids, cfsWallOf, savedCfsDeckPartIds } from "@permitzip/bim-pack-structural";
import { pieceZ } from "../../bim-pack-structural/src/cfs/cfs-deck-members";
import { edit, empty, floor, ft, inch, read, roof, shed } from "../../bim-pack-structural/__tests__/fixtures/steel-deck";

const host = { model: { ...empty(), modelId: "h" }, referenceId: "ref", sourceKey: "s", sourceId: "v1", label: "Round trip", disciplines: ["structure"] };
const write = (model: ModelState) => {
  const out = exportIfc({ model, project: { id: "p", name: "Steel" }, timeStamp: "2026-12-26T00:00:00" });
  expect(danglingReferences(readStep(out.text))).toEqual([]);
  return out;
};
interface P3 { readonly x: number; readonly y: number; readonly z: number }
const box = (points: readonly P3[]) => (["x", "y", "z"] as const).flatMap((k) => [Math.min(...points.map((p) => p[k])), Math.max(...points.map((p) => p[k]))]);
const products = (text: string) => readIfcSource(text, host).products;
/** A product's body as another program reads it, in the building's own coordinates: its solids and their box. */
function body(text: string, entity: string) {
  const [p, more] = products(text).filter((x) => x.entity === entity);
  if (!p || more) throw new Error(`expected one ${entity}`);
  const corners = p.geometry.extrusions.flatMap((x) => x.base.flatMap((q) => [q, { x: q.x + x.along.x, y: q.y + x.along.y, z: q.z + x.along.z }]));
  return { solids: p.geometry.extrusions.length, box: box(corners) };
}
const near = (a: readonly number[], b: readonly number[]) => { expect(a).toHaveLength(b.length); a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 1)); };
const kinds = (text: string) => { const out: Record<string, number> = {}; for (const p of products(text)) if (/Beam|Member|Proxy/.test(p.entity)) { const k = `${p.entity} ${p.predefinedType}`; out[k] = (out[k] ?? 0) + 1; } return out; };

describe("unsaved framing", () => {
  // The floor is on Level 2 at 10 ft and its joists hang below it. The roofs slope, so every piece is a sheared prism.
  it.each([["floor above grade", floor, "SF"], ["gable roof", roof, "SR"], ["shed roof", shed, "SR"]] as const)("writes a %s piece for piece where it is drawn", async (_name, make, id) => {
    const model = await make();
    const drawn = read(model, id).members.flatMap((m) => m.pieces);
    const out = body(write(model).text, "IfcElementAssembly");
    expect(out.solids).toBe(drawn.length);
    near(out.box, box(drawn.flatMap((p) => p.outline.flatMap((q) => [p.z0, p.z1].map((z) => ({ x: q.x, y: q.y, z: pieceZ(p, z, q) }))))));
  });

  it("writes a steel wall on an upper level at that level", async () => {
    const model = await edit(empty(), (ctx) => {
      const level = building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
      const wall = building.wall(ctx, { id: "W", level, from: { x: ft(0), y: ft(0) }, to: { x: ft(8), y: ft(0) }, thickness: inch(6), height: ft(9) });
      structural.steelWall(ctx, { wallId: wall, id: "SW", layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing" } });
    });
    const drawn = cfsSolids(cfsWallOf(model.elements, model.elements["SW"]!)!);
    const out = body(write(model).text, "IfcElementAssembly");
    expect(out.solids).toBe(drawn.length);
    near(out.box, box(drawn.flatMap((s) => s.outline.flatMap((q) => [s.z0, s.z1].map((z) => ({ x: q.x, y: q.y, z: z + 3048 }))))));
  });
});

describe("supplier trusses", () => {
  it("are written as trusses, each member a chord or a web in its place, none of them an unnamed proxy", async () => {
    const model = await edit(empty(), (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const t = building.steelTruss(ctx, { mark: "T1", configuration: "king_post", span: ft(12), pitch: 6, heel: inch(8), sections: { topChord: "350S162-54", bottomChord: "350S162-54", webs: "350S162-43" }, bearings: [{ from: inch(0), width: inch(5.5) }, { from: inch(138.5), width: inch(5.5) }] });
      building.placeWoodTrusses(ctx, { truss: t.type, id: "T", level, at: { x: ft(0), y: ft(0) }, height: ft(8), count: 1 });
    });
    const out = write(model).text;
    expect(out).toMatch(/IFCELEMENTASSEMBLY\([^;]*'T1'[^;]*\.TRUSS\.\);/);
    expect(kinds(out)).toEqual({ "IfcMember CHORD": 3, "IfcMember MEMBER": 1 });
    // Each member is its web and two flanges. 12 ft long, its feet at 8 ft and its peak a heel and half the span's rise above.
    const solids = products(out).flatMap((p) => p.geometry.extrusions);
    expect(solids).toHaveLength(4 * 3);
    const [x0, x1, , , z0, z1] = box(solids.flatMap((x) => x.base.flatMap((q) => [q, { x: q.x + x.along.x, y: q.y + x.along.y, z: q.z + x.along.z }])));
    near([x0!, x1!, z0!, z1!], [0, 3657.6, 2438.4, 2438.4 + (8 + 36) * 25.4]);
  });
});

describe("saved members", () => {
  it("are written as the joists, girders and tracks they are, and read back as the same shapes", async () => {
    const model = await edit(await floor(), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const out = write(model);
    expect(kinds(out.text)).toEqual({ "IfcBeam JOIST": 9, "IfcBeam BEAM": 8, "IfcBeam EDGEBEAM": 4 });
    const plan = importIfc(out.text, host);
    const back = withUpgradePolicy(() => true, () => landImport(host.model, plan.records)).model;
    const parts = Object.values(back.elements).filter((e) => e.kind === "part");
    expect(parts).toHaveLength(savedCfsDeckPartIds(model.elements, "SF").length);
    expect(new Set(parts.map((p) => p.classId))).toEqual(new Set(["struct.cfs_joist", "struct.cfs_beam", "struct.cfs_edge_track"]));
    // The copy belongs to no framing set, so saving a set again never replaces it. Its mark still says which member it was.
    expect(savedCfsDeckPartIds(back.elements, "SF")).toEqual([]);
    expect(parts.map((p) => p.mark)).toContain("J1:wW-1>wE-1");
    expect(kinds(write(back).text)).toEqual(kinds(out.text));
  });

  it("are written as rafters, posts, a ridge and bracing", async () => {
    const model = await edit(await roof({ layout: { bridging: { widthIn: 1.5, mils: 54, rowsMm: [84 * 25.4] } } }), (ctx) => void structural.saveSteelRoof(ctx, "RF"));
    expect(kinds(write(model).text)).toEqual({ "IfcMember RAFTER": 32, "IfcBeam BEAM": 4, "IfcMember POST": 6, "IfcMember BRACE": expect.any(Number) });
  });

  it("leaves another program's joist a beam: only a file that names the class brings it back", async () => {
    const model = await edit(await floor(), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
    const foreign = write(model).text.replace(/'struct\.cfs_\w+'/g, "'unknown.class'");
    const plan = importIfc(foreign, host);
    expect(plan.report.classes.filter((c) => c.classId?.startsWith("struct.cfs_"))).toEqual([]);
  });
});
