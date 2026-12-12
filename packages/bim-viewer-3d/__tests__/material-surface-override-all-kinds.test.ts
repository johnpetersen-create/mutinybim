/**
 * @jest-environment node
 */
import {
  elementsOfKind,
  executeCommand,
  MATERIAL_ID_KEY,
  MATERIAL_PLANAR_REFLECTION_KEY,
  MATERIAL_UV_SCALE_U_KEY,
  recordsOfKinds,
  resolveElementFaceMaterials,
  resolveElementMaterial,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { elementSolids } from "../src/native-geometry";

const TEST_MAT_ID = "electrical.copper_busbar";

function applyAll(model: ModelState, commands: readonly Command[]): ModelState {
  let current = model;
  const features = new Set<string>(Object.values(PROTOCOL_FEATURES));
  withUpgradePolicy(
    (feature) => features.has(feature),
    () => {
      for (const cmd of commands) {
        const res = executeCommand(current, cmd, { actorId: "qc-test" });
        if (!res.ok) {
          throw new Error(`Command refused (${res.error.code}): ${res.error.message}`);
        }
        current = res.model;
      }
    },
  );
  return current;
}

describe("Universal surface material overrides across all physical element kinds", () => {
  const baseModel = createShowcaseDemoModel();

  it("overrides a Showcase wall even when its element_type carries a material.layer_set", () => {
    const wall = elementsOfKind(baseModel.elements, "wall")[0]!;
    expect(wall).toBeDefined();
    const updated = applyAll(baseModel, [
      { type: "set_element_values", elementIds: [wall.id], values: { [MATERIAL_ID_KEY]: TEST_MAT_ID } },
    ]);
    const el = updated.elements[wall.id]!;
    const faces = resolveElementFaceMaterials(updated, el);
    expect(faces.exterior?.id).toBe(TEST_MAT_ID);
    expect(faces.interior?.id).toBe(TEST_MAT_ID);
    const solids = elementSolids(el, undefined, updated).filter((s) => s.group !== "glazing");
    expect(solids.length).toBeGreaterThan(0);
    for (const s of solids) {
      expect(s.materialId).toBe(TEST_MAT_ID);
    }
  });

  it("overrides a Showcase floor slab even when its element_type carries a material.layer_set", () => {
    const slab = elementsOfKind(baseModel.elements, "slab")[0]!;
    expect(slab).toBeDefined();
    const updated = applyAll(baseModel, [
      { type: "set_element_values", elementIds: [slab.id], values: { [MATERIAL_ID_KEY]: TEST_MAT_ID } },
    ]);
    const el = updated.elements[slab.id]!;
    const faces = resolveElementFaceMaterials(updated, el);
    expect(faces.top?.id).toBe(TEST_MAT_ID);
    expect(faces.bottom?.id).toBe(TEST_MAT_ID);
    const solids = elementSolids(el, undefined, updated);
    expect(solids.length).toBeGreaterThan(0);
    for (const s of solids) {
      expect(s.materialId).toBe(TEST_MAT_ID);
    }
  });

  it("accepts material.id, UV, and planar reflection overrides on a placed library part and overrides its default feature material", () => {
    const part = elementsOfKind(baseModel.elements, "part").find((p) => p.planned === undefined)!;
    expect(part).toBeDefined();
    const updated = applyAll(baseModel, [
      {
        type: "set_element_values",
        elementIds: [part.id],
        values: {
          [MATERIAL_ID_KEY]: TEST_MAT_ID,
          [MATERIAL_UV_SCALE_U_KEY]: 2,
          [MATERIAL_PLANAR_REFLECTION_KEY]: true,
        },
      },
    ]);
    const el = updated.elements[part.id]!;
    expect(resolveElementMaterial(updated, el)?.id).toBe(TEST_MAT_ID);
    const solids = elementSolids(el, undefined, updated).filter((s) => s.group !== "glazing");
    expect(solids.length).toBeGreaterThan(0);
    for (const s of solids) {
      expect(s.materialId).toBe(TEST_MAT_ID);
    }
  });

  it("overrides a Showcase duct/pipe run_segment material and clears system tint when explicitly overridden", () => {
    const run = elementsOfKind(baseModel.elements, "run_segment")[0]!;
    expect(run).toBeDefined();
    const updated = applyAll(baseModel, [
      { type: "set_element_values", elementIds: [run.id], values: { [MATERIAL_ID_KEY]: TEST_MAT_ID } },
    ]);
    const el = updated.elements[run.id]!;
    const solids = elementSolids(el, undefined, updated).filter((s) => s.group !== "insulation");
    expect(solids.length).toBeGreaterThan(0);
    for (const s of solids) {
      expect(s.materialId).toBe(TEST_MAT_ID);
      expect(s.tint).toBeUndefined();
    }
  });

  it("overrides Showcase column, beam, ceiling, and architecture.roof materials cleanly", () => {
    const column = elementsOfKind(baseModel.elements, "column")[0]!;
    const beam = elementsOfKind(baseModel.elements, "beam")[0]!;
    const ceiling = elementsOfKind(baseModel.elements, "ceiling")[0]!;
    const roof = recordsOfKinds(baseModel.elements, ["architecture.roof"])[0]!;
    for (const target of [column, beam, ceiling, roof]) {
      expect(target).toBeDefined();
      const updated = applyAll(baseModel, [
        { type: "set_element_values", elementIds: [target.id], values: { [MATERIAL_ID_KEY]: TEST_MAT_ID } },
      ]);
      const el = updated.elements[target.id]!;
      const solids = elementSolids(el, undefined, updated).filter((s) => s.group !== "glazing");
      expect(solids.length).toBeGreaterThan(0);
      for (const s of solids) {
        expect(s.materialId).toBe(TEST_MAT_ID);
      }
    }
  });
});
