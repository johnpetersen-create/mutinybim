/**
 * @jest-environment node
 *
 * Verifies that `KindSolidShape` form `"swept_disk"` and `SOLID_LOOKS` `"translucent"`
 * flow cleanly through 3D viewer solid generation (`elementSolids`) and binary GLB export.
 */
import { CLASS_POINT, ELEMENT_KIND_POINT, SURFACE_GROUP_LOOK, type BimElement, CLASS_SOLIDS_POINT, type ClassSolidPart, type ModelState } from "@permitzip/bim-kernel";
import { exportGlb } from "@permitzip/bim-kernel/formats";
import { withPackSet, bindModelPacks, contribute, definePack, PackSet, unbindModelPacks } from "../../bim-kernel/src/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MATERIAL_POINT } from "../../bim-kernel/src/materials";
import { castsShadow } from "../src/group-style";
import { classBodySolids, elementSolids, modelSolids } from "../src/native-geometry";

it("lets light through the envelope while leaving the core and opaque closures solid", () => {
  expect(SURFACE_GROUP_LOOK.translucent.opacity).toBe(0.28);
  expect(castsShadow("translucent")).toBe(false);
  expect(castsShadow("equipment")).toBe(true);
  expect(castsShadow("closure")).toBe(true);
  expect(castsShadow("glazing")).toBe(false);
  expect(castsShadow("mounting_plane")).toBe(false);
});

const SWEPT_PACK = definePack({ id: "zzsd", name: "ZZ swept disk and translucent test", version: "1.0.0", kernel: "^1.14.0" }, [
  contribute(MATERIAL_POINT, [{ id: "zzsd.grey", name: "Grey", color: "#777777", opacity: 0.6 }]),
  contribute(CLASS_POINT, [{ id: "zzsd.host", label: "Translucent host with swept core", discipline: "structure" }]),
  contribute(CLASS_SOLIDS_POINT, [
    {
      classId: "zzsd.host",
      label: "Translucent envelope and swept-disk rods",
      solids(el, ctx) {
        if (el.kind !== "component") return null;
        return [
          {
            look: "translucent",
            shape: {
              form: "prism",
              outline: [
                { x: 0, y: 0 },
                { x: 1000, y: 0 },
                { x: 1000, y: 500 },
                { x: 0, y: 500 },
              ],
              z0: ctx.floorMm,
              z1: ctx.floorMm + 600,
              category: "structure",
              role: "architecture",
            },
          },
          {
            look: "solid",
            shape: {
              form: "swept_disk",
              paths: [
                {
                  pointsMm: [
                    { x: 100, y: 100, z: ctx.floorMm + 100 },
                    { x: 900, y: 100, z: ctx.floorMm + 100 },
                    { x: 900, y: 100, z: ctx.floorMm + 500 },
                  ],
                  radiusMm: 8,
                  filletRadiusMm: 32,
                },
              ],

              category: "structure",
              role: "equipment",
            },
          },
        ] satisfies ClassSolidPart[];
      },
    },
  ]),
]);

afterEach(() => {
  unbindModelPacks("sd-model");
});

describe("swept_disk and translucent look in 3D viewer and GLB export", () => {
  it("emits translucent envelope solid and swept-disk mesh solid and exports valid binary GLB", () => {
    const packSet = PackSet.create([SWEPT_PACK]);
    bindModelPacks("sd-model", packSet);
    const m = twoLevels("sd-model");
    m.ok({
      type: "create_element",
      elementId: "c1",
      kind: "component",
      category: "footing",
      levelId: "L1",
      placement: { kind: "point", position: { x: 500, y: 250 }, rotationDeg: 0 },
      size: { widthMm: 1000, depthMm: 500 },
    });
    m.ok({ type: "set_element_class", elementIds: ["c1"], classId: "zzsd.host" });
    const model = m.head as ModelState;
    const el = model.elements.c1!;

    const solids = elementSolids(el, undefined, model);
    expect(solids.map((s) => s.group).sort()).toEqual(["equipment", "translucent"]);
    const rod = solids.find((s) => s.group === "equipment")!;
    expect(rod.shape).toBe("mesh");
    expect(rod.mesh?.positions.length).toBeGreaterThan(24);
    expect(rod.mesh?.indices.length).toBeGreaterThan(24);
    const cached = modelSolids(model);
    expect(modelSolids({ ...model, elements: { ...model.elements } })).toEqual(cached);
    const body = { form: "swept_disk", category: "structure", role: "equipment", paths: [] } as const;
    expect(classBodySolids(el, [{ shape: body }])).toEqual([]);
    if (el.kind !== "component") throw Error("missing footing");
    const material = { ...el, values: { "material.id": "zzsd.grey" } };
    const visible = withPackSet(packSet, () => elementSolids(material, undefined, model));
    expect(visible.find(s => s.group === "equipment")?.materialId).toBe("zzsd.grey");
    expect(visible.find(s => s.group === "translucent")?.materialId).toBeUndefined();
    const painted = exportGlb({ ...model, elements: { ...model.elements, c1: material } }, { kind: "model" }, { detail: "fine" });
    expect(painted.scene.materials.map(m => m.baseColorFactor[3])).toEqual([0.6, 0.28]);
    // The envelope exports as the 3D editor shows it, not in the paint of what holds it.
    expect(painted.scene.materials[1]).toMatchObject({ hexColor: `#${SURFACE_GROUP_LOOK.translucent.color.toString(16)}`, doubleSided: true });

    const glb = exportGlb(model, { kind: "model" }, { detail: "fine" });
    expect(glb.bytes.byteLength).toBeGreaterThan(200);
    const bytes = Buffer.from(glb.bytes);
    const json = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
    expect(json.meshes).toHaveLength(1);
    const primitives = json.meshes[0].primitives;
    expect(primitives.map(({ material }: { material: number }) => json.materials[material].pbrMetallicRoughness.baseColorFactor[3])).toEqual([1, 0.28]);
    expect(json.materials[primitives[1].material]).toMatchObject({ alphaMode: "BLEND", doubleSided: true });
    // The same ranges drive federation and GLB. Each primitive owns only its group's vertices.
    const groups = glb.scene.nodes[0]!.materialGroups!;
    expect(groups).toHaveLength(2);
    for (const [i, group] of groups.entries()) {
      const primitive = primitives[i];
      expect(group.materialIndex).toBe(primitive.material);
      expect(group.vertexCount).toBe(json.accessors[primitive.attributes.POSITION].count);
      expect(group.indexCount).toBe(json.accessors[primitive.indices].count);
    }
    expect(json.accessors[primitives[0].indices].count + json.accessors[primitives[1].indices].count).toBe(3 * glb.scene.triangleCount);
    // Magic bytes "glTF"
    expect(String.fromCharCode(glb.bytes[0]!, glb.bytes[1]!, glb.bytes[2]!, glb.bytes[3]!)).toBe("glTF");
    expect(glb.scene.triangleCount).toBeGreaterThan(40);
  });
});

it("continues to render add-on prisms alongside the new swept body type", () => {
  const shape = { form: "prism", outline: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 80 }],
    z0: 0, z1: 200, role: "architecture", category: "structure" } as const;
  const pack = definePack({ id: "zzplain", name: "Plain", version: "1.0.0", kernel: "^1.14.0" }, [
    contribute(CLASS_POINT, [{ id: "zzplain.base", label: "Base", discipline: "structure" }]),
    contribute(ELEMENT_KIND_POINT, [{ kind: "zzplain.base", classId: "zzplain.base", label: "Base", solid: () => shape }]),
  ]);
  const el = { kind: "zzplain.base", version: 1, id: "plain" } as unknown as BimElement;
  const model = twoLevels("ordinary-prism").head;
  expect(withPackSet(PackSet.create([pack]), () => elementSolids(el, undefined, model))).toHaveLength(1);
});
