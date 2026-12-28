/**
 * @jest-environment node
 *
 * One rule colors every surface: what the 3D editor draws, what a shaded view
 * prints on a sheet and what a 3D file holds are the same colors, for a wall
 * finished differently on each side, a slab, a window, a duct in its system's
 * color, a painted pipe, a part with materials of its own, and a section swept
 * along an alignment.
 *
 * Fails on the previous code: sheets printed grays, and files gave an element
 * with no material a color of their own.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene, CLASS_POINT, ELEMENT_KIND_POINT, lookOfSurface, serviceById, sweepSectionAlongAlignment, type BimElement, type ModelState, type SurfaceLook } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withModelPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { rack, RACK_COLORS } from "../../bim-kernel/__tests__/surface-color-fixture";
import { elementSolids } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";

installFirstPartyAddOns();
const OAK = "architecture.wood_oak";
const PVC = "plumbing_gas.pvc_white";

function building(): Log {
  const m = twoLevels("surface-agreement");
  const at = (x: number, y: number) => ({ x, y });
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: at(0, 0), end: at(6000, 0) }, values: { "material.exterior_id": OAK, "material.interior_id": "architecture.curtain_wall_glass" } });
  m.ok({ type: "create_element", elementId: "plain", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: at(0, 9000), end: at(6000, 9000) } });
  m.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "plain", s: 2000, side: 1, size: { widthMm: 1200, heightMm: 1500 }, values: { "opening.sill_mm": 900 } });
  m.ok({ type: "create_element", elementId: "slab", kind: "slab", levelId: "L1", placement: { kind: "area", outline: [at(0, 0), at(6000, 0), at(6000, 9000), at(0, 9000)] }, size: { thicknessMm: 150 } });
  m.ok({ type: "place_part", partId: "rack", typeId: "t.rack", partType: rack, levelId: "L1", position: at(3000, 4000) });
  m.ok({ type: "route_run", idPrefix: "D", levelId: "L1", domain: "duct", size: { shape: "rect", width: 400, height: 300 }, system: { id: "sys-sa", kind: "supply_air", name: "Supply" }, elevationMm: 2700, points: [at(500, 6000), at(5500, 6000)] });
  m.ok({ type: "route_run", idPrefix: "P", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "pvc" }, system: { id: "sys-cond", kind: "condensate", name: "Condensate" }, elevationMm: 2400, points: [at(500, 7000), at(5500, 7000)] });
  m.ok({ type: "set_element_values", elementIds: ["P-s1"], values: { "material.id": PVC } });
  return m;
}

const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, "0")}`;
const uniq = (colors: readonly string[]) => [...new Set(colors.map((c) => c.toLowerCase()))].sort();

const inEditor = (model: ModelState, id: string): SurfaceLook[] =>
  withModelPacks(model.modelId, () => elementSolids(model.elements[id]!, undefined, model).map((s) => lookOfSurface(model, s)));
function inFile(model: ModelState, id: string) {
  const scene = extractExportScene(model, { kind: "model" }, { detail: "fine", separatePartMaterials: true });
  const node = scene.nodes.find((n) => n.id === id)!;
  return (node.materialGroups ?? [{ materialIndex: node.materialIndex }]).map((g) => scene.materials[g.materialIndex]!);
}
/** The colors one element prints in, as shaded, in a view of its own discipline (another would print it paler). */
function printed(m: Log, id: string, lookFrom: string, visualStyle: "shaded" | "realistic" = "shaded"): readonly (readonly number[])[] {
  m.ok({ type: "create_3d_view", viewId: `v-${id}-${lookFrom}`, name: `${id} ${lookFrom}`, lookFrom, projection: "orthographic", cropBox: { center: { x: 3000, y: 4500, z: 1500 }, halfSize: { x: 4000, y: 6000, z: 2000 }, rotationDeg: 0 } });
  const others = Object.values(m.head.elements).filter((e) => e.id !== id && e.kind !== "view" && e.kind !== "level" && (id !== "window" || e.id !== "plain")).map((e) => e.id);
  m.ok({ type: "set_view_properties", viewId: `v-${id}-${lookFrom}`, props: { visualStyle, discipline: ["wall", "plain", "slab", "window"].includes(id) ? "architecture" : null, hiddenElementIds: others } });
  return buildViewScene(m.head, `v-${id}-${lookFrom}`).scene.primitives.flatMap((p) => (p.kind === "fill" && p.color ? [[1, 3, 5].map((i) => parseInt(p.color!.slice(i, i + 2), 16))] : []));
}
/** Whether a printed color is `own`, only darker. */
const shadeOf = (print: readonly number[], own: number) => {
  const c = [own >> 16, (own >> 8) & 255, own & 255];
  const f = print.reduce((s, v) => s + v, 0) / c.reduce((s, v) => s + v, 0);
  return f > 0.6 && f < 1.02 && c.every((v, i) => Math.abs(v * f - print[i]!) < 2.5);
};

describe("a surface's color in the editor, on a sheet and in a 3D file", () => {
  const m = building();

  test.each(["plain", "slab", "window", "rack", "D-s1", "P-s1"])("%s has the editor's colors in a file", (id) => {
    expect(uniq(inFile(m.head, id).map((x) => x.hexColor))).toEqual(uniq(inEditor(m.head, id).map((x) => hex(x.color))));
  });

  test.each(["wall", "plain", "slab", "window", "rack", "D-s1", "P-s1"])("%s prints in the editor's colors", (id) => {
    const looks = inEditor(m.head, id).map((x) => x.color);
    const fills = ["south_west", "north_east"].flatMap((from) => printed(m, id, from));
    expect(fills.length).toBeGreaterThan(0);
    const allowed = id === "window" ? [...looks, ...inEditor(m.head, "plain").map((x) => x.color)] : looks;
    expect({ fills: fills.filter((fill) => !allowed.some((own) => shadeOf(fill, own))), missing: looks.filter((own) => !fills.some((fill) => shadeOf(fill, own))) }).toEqual({ fills: [], missing: [] });
  });

  test("a realistic view shows what an unfinished duct and light are made of, on screen and on the sheet, not their system or drawing colors", () => {
    const real = building();
    const { materials: _own, ...bare } = rack;
    real.ok({ type: "place_part", partId: "light", typeId: "t.light", partType: { ...bare, category: "lighting_fixture", geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 100] }] }, levelId: "L1", position: { x: 3000, y: 2000 } });
    // The 3D editor's own material for a solid, as `drawSolid` asks for it.
    const screen = Object.assign(Object.create(ModelViewer3D.prototype) as { material(group: string, tint?: number, of?: { materialId?: string }): { color: { getHex(): number }; userData: Record<string, unknown> } }, { visualStyle: "realistic", materials: new Map(), coarseCorners: false, authoredDraw: 1, lastAuthored: null });
    for (const id of ["D-s1", "light"]) {
      const [solid] = withModelPacks(real.head.modelId, () => elementSolids(real.head.elements[id]!, undefined, real.head));
      const shown = screen.material(solid!.group, solid!.tint, solid!.materialId ? { materialId: solid!.materialId } : {});
      const own = typeof shown.userData.surfaceColor === "number" ? shown.userData.surfaceColor : shown.color.getHex();
      expect(own).toBe(lookOfSurface(real.head, solid!, true).color);
      expect(own).not.toBe(lookOfSurface(real.head, solid!).color);
      const fills = printed(real, id, "south_west", "realistic");
      expect(fills.length).toBeGreaterThan(0);
      expect(fills.filter((fill) => !shadeOf(fill, own))).toEqual([]);
    }
  });

  test("the rack keeps the four materials it brings, glass see-through in all three", () => {
    expect(uniq(inEditor(m.head, "rack").map((x) => hex(x.color)))).toEqual(uniq(Object.values(RACK_COLORS).map(hex)));
    expect(inEditor(m.head, "rack").filter((x) => x.opacity === 0.4)).toHaveLength(1);
    expect(inFile(m.head, "rack").filter((x) => x.alphaMode === "BLEND" && Math.abs(x.baseColorFactor[3] - 0.4) < 1e-6)).toHaveLength(1);
  });

  test("a file names a shared service color for the service, not for one of its systems", () => {
    expect(inFile(m.head, "D-s1").map((x) => x.name)).toEqual([serviceById("supply_air")?.label]);
  });

  test.each([undefined, OAK])("a section swept along an alignment has one color in all three (material %s)", (materialId) => {
    const box = (half: number, top: number) => [{ x: -half, y: 0 }, { x: half, y: 0 }, { x: half, y: top }, { x: -half, y: top }];
    const mesh = sweepSectionAlongAlignment(
      { id: "a", horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 5000 }] },
      [{ distanceAlongMm: 0, outer: box(500, 1000) }, { distanceAlongMm: 5000, outer: box(500, 600) }],
    )!;
    const pack = definePack({ id: "zzdeck", name: "Deck", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(CLASS_POINT, [{ id: "zzdeck.deck", label: "Deck", discipline: "architecture" }]),
      contribute(ELEMENT_KIND_POINT, [{ kind: "zzdeck.deck", classId: "zzdeck.deck", label: "Deck", solid: () => ({ form: "mesh", ...mesh, category: "structure", role: "architecture", ...(materialId ? { materialId } : {}) }) }]),
    ]);
    const l = twoLevels("swept-section");
    l.ok({ type: "create_3d_view", viewId: "v", name: "Deck", lookFrom: "south_west", projection: "orthographic", cropBox: { center: { x: 2500, y: 0, z: 500 }, halfSize: { x: 4000, y: 2000, z: 2000 }, rotationDeg: 0 } });
    l.ok({ type: "set_view_properties", viewId: "v", props: { visualStyle: "shaded", discipline: "architecture" } });
    const deck = { kind: "zzdeck.deck", version: 1, id: "deck", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, partition: { level: "L1", discipline: "architecture" } } as unknown as BimElement;
    const model: ModelState = { ...l.head, elements: { ...l.head.elements, deck } };
    withPackSet(PackSet.create([pack]), () => {
      const [solid] = elementSolids(deck, undefined, model);
      const own = lookOfSurface(model, solid!).color;
      expect(inFile(model, "deck").map((x) => x.hexColor.toLowerCase())).toEqual([hex(own)]);
      const fills = buildViewScene(model, "v").scene.primitives.flatMap((p) => (p.kind === "fill" && p.color ? [[1, 3, 5].map((k) => parseInt(p.color!.slice(k, k + 2), 16))] : []));
      expect(fills.length).toBeGreaterThan(1);
      expect(fills.filter((fill) => !shadeOf(fill, own))).toEqual([]);
      if (materialId) expect(solid!.materialId).toBe(OAK);
    });
  });
});
