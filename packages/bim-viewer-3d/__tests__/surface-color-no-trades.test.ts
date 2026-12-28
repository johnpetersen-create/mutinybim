/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * What ducts, pipe, conduit and equipment look like comes from their trades'
 * add-ons. With none installed, a run and a part still have one plain look,
 * and the editor, a sheet and a 3D file still agree on it.
 */
import { buildViewScene, lookOfSurface, NETWORK_ADAPTER_POINT, surfaceGroupLook, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { rack } from "../../bim-kernel/__tests__/surface-color-fixture";
import { elementSolids } from "../src/native-geometry";

const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, "0")}`;
/** A run of each domain and an equipment part, none with a material. */
function plain(): ModelState {
  const m = twoLevels("no-trades");
  for (const [idPrefix, y] of [["D", 0], ["P", 1000]] as const) {
    m.ok({ type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, system: { id: `sys-${idPrefix}`, kind: "other", name: idPrefix }, elevationMm: 2700, points: [{ x: 0, y }, { x: 5000, y }] });
  }
  const { materials: _own, ...bare } = rack;
  m.ok({ type: "place_part", partId: "unit", typeId: "t.unit", partType: { ...bare, category: "mechanical_equipment", geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000] }] }, levelId: "L1", position: { x: 2000, y: 4000 } });
  m.ok({ type: "create_3d_view", viewId: "v", name: "All", lookFrom: "south_west", projection: "orthographic", cropBox: { center: { x: 2500, y: 2000, z: 1500 }, halfSize: { x: 4000, y: 4000, z: 2000 }, rotationDeg: 0 } });
  m.ok({ type: "set_view_properties", viewId: "v", props: { visualStyle: "shaded" } });
  // Nothing here can draw a duct, but a model that has one still opens.
  const duct = m.head.elements["D-s1"];
  if (duct?.kind !== "run_segment") throw new Error("no run");
  return { ...m.head, elements: { ...m.head.elements, "D-s1": { ...duct, domain: "duct", size: { shape: "rect", width: 400, height: 300 } } } };
}
const inEditor = (model: ModelState, id: string) => elementSolids(model.elements[id]!, undefined, model).map((s) => hex(lookOfSurface(model, s).color));
function inFile(model: ModelState, id: string) {
  const scene = extractExportScene(model, { kind: "model" }, { detail: "fine" });
  return scene.materials[scene.nodes.find((n) => n.id === id)!.materialIndex]!.hexColor;
}

test("with no trade add-on, runs and parts share the kernel's plain looks in all three", () => {
  const model = plain();
  withPackSet(PackSet.create([]), () => {
    const unit = hex(surfaceGroupLook("furnishing").color);
    expect(inEditor(model, "unit")).toEqual([unit]);
    expect(inFile(model, "unit")).toBe(unit);
    for (const id of ["D-s1", "P-s1"]) {
      expect(new Set(inEditor(model, id)).size).toBe(1);
      expect(inFile(model, id)).toBe(inEditor(model, id)[0]);
      expect(elementSolids(model.elements[id]!, undefined, model).every((s) => s.group === "pipe" && s.materialId === undefined)).toBe(true);
    }
    const fills = buildViewScene(model, "v").scene.primitives.filter((p) => p.kind === "fill");
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((p) => p.color !== undefined)).toBe(true);
  });
});

test("an add-on of any trade gives its runs and parts a look of their own", () => {
  const model = plain();
  const mine = definePack({ id: "tst", name: "Test", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(NETWORK_ADAPTER_POINT, [{
      id: "tst.net",
      surfaces: {
        groups: { gear: { label: "Gear", color: 0x123456, roughness: 0.5, metalness: 0 } },
        parts: { mechanical_equipment: "gear" },
        runs: { duct: { segment: "gear", useSystemColor: false, material: () => undefined } },
      },
    }]),
  ]);
  withPackSet(PackSet.create([mine]), () => {
    for (const id of ["unit", "D-s1"]) {
      expect(inEditor(model, id)).toEqual(["#123456"]);
      expect(inFile(model, id)).toBe("#123456");
    }
  });
});
