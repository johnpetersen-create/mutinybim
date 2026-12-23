// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Which layer of a wall is stud space, and where each layer lies across the
 * wall: `studSpace` on the layer decides, saved with a project layer set.
 */
import { isStudSpaceLayer, layerBandsMm, layerSetIn, materialLayerSetRowProblems, readMaterialLayerSet, type MaterialLayer } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

const SET = "project.w";

function model(layers: readonly Record<string, unknown>[], side?: "left" | "right") {
  const m = twoLevels("stud-space-layer");
  for (const [id, category] of [["project.framing", "framing"], ["project.board", "finish"]] as const) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id, category, color: "#cccccc" } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: SET, name: "W", layers } });
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", values: { "material.layer_set": SET, ...(side ? { "material.exterior_side": side } : {}) }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 120, heightMm: 3000 } });
  return m.head;
}
const board = { materialId: "project.board", thicknessMm: 15 };

describe("MaterialLayer.studSpace", () => {
  it("is kept by a project layer set, and refused unless true or false", () => {
    const layers = [board, { materialId: "project.board", thicknessMm: 90, studSpace: true }, { ...board, studSpace: false }];
    expect(layerSetIn(model(layers).elements, SET)?.layers.map((l) => l.studSpace)).toEqual([undefined, true, false]);
    expect(() => model([{ ...board, studSpace: "yes" }])).toThrow(/studSpace/);
    expect(materialLayerSetRowProblems([{ id: "zz.w", layers: [{ ...board, studSpace: "yes" } as unknown as MaterialLayer] }])).toEqual(["material layer set zz.w layer 1 studSpace must be true or false"]);
    expect(readMaterialLayerSet({ type: "material_layer_set", id: SET, name: "W", layers: [{ ...board, studSpace: 1 }] })).toMatchObject({ ok: false, reason: expect.stringContaining("studSpace") });
  });

  it("decides before the material, and only a stud's depth of framing counts without it", () => {
    const { elements } = model([board]);
    const says = (layer: MaterialLayer) => isStudSpaceLayer(elements, layer);
    expect(says({ materialId: "project.board", thicknessMm: 90, studSpace: true })).toBe(true);
    expect(says({ materialId: "project.framing", thicknessMm: 90 })).toBe(true);
    expect(says({ materialId: "project.framing", thicknessMm: 90, studSpace: false })).toBe(false);
    expect(says({ materialId: "project.framing", thicknessMm: 13 })).toBe(false);
    expect(says({ materialId: "project.board", thicknessMm: 90, function: "structure" })).toBe(false);
    expect(says({ materialId: "project.missing", thicknessMm: 90 })).toBe(false);
  });
});

describe("layerBandsMm", () => {
  const layers = [{ materialId: "project.board", thicknessMm: 30 }, { materialId: "project.framing", thicknessMm: 90 }];
  const bands = (head: ReturnType<typeof model>, width = 120) => {
    const placed = layerBandsMm(head.elements, element(head, "w"), width);
    return placed && { sided: placed.sided, bands: placed.bands.map((b) => [b.outerMm, b.innerMm]) };
  };

  it("places each layer from the exterior face inward, positive to the wall's left", () => {
    expect(bands(model(layers, "left"))).toEqual({ sided: true, bands: [[60, 30], [30, -60]] });
    expect(bands(model(layers, "right"))).toEqual({ sided: true, bands: [[-60, -30], [-30, 60]] });
  });

  it("says when the side is a guess, and places none that don't add up", () => {
    expect(bands(model([board, { materialId: "project.framing", thicknessMm: 90 }, board]))).toEqual({ sided: false, bands: [[60, 45], [45, -45], [-45, -60]] });
    expect(bands(model(layers))).toBeNull();
    expect(bands(model([board]))).toBeNull();
  });
});
