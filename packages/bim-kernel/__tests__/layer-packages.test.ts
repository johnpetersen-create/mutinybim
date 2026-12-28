/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Whole packages by layer. Four walls on a 6 × 4 m centreline, 3 m high, less a 0.9 × 2.1 m door: 58.11 m² a face. */
import { layerPackageTakeoff, type LayerProduct, type MaterialLayer } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

const BOARD = "project.board";
const layers: readonly MaterialLayer[] = [
  { materialId: BOARD, thicknessMm: 16, function: "finish" }, { materialId: "project.wool", thicknessMm: 100, function: "insulation" }, { materialId: BOARD, thicknessMm: 16, function: "finish" },
];
function room(set: readonly MaterialLayer[] = layers): Log {
  const m = twoLevels();
  for (const id of new Set(set.map((l) => l.materialId))) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id.slice(8), category: "finish", color: "#aaaaaa" } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: set } });
  const p = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] as const;
  p.forEach(([x, y], i) => {
    const [ex, ey] = p[(i + 1) % 4]!;
    m.ok({ type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x, y }, end: { x: ex, y: ey } }, size: { heightMm: 3000, thicknessMm: 132 }, values: { "material.layer_set": "project.set" } });
  });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w0", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  return m;
}
const product = (extra: Partial<LayerProduct> = {}): LayerProduct => ({ materialId: BOARD, coversM2: 2.88, wasteRatio: 0.1, ...extra });
const take = (m: Log, products: readonly LayerProduct[], elementIds?: readonly string[]) => layerPackageTakeoff(m.head.elements, { products, ...(elementIds ? { elementIds } : {}) });

describe("layerPackageTakeoff", () => {
  it("counts board on both faces, with waste, rounded up once", () => {
    // 2 × 58.11 = 116.22, + 10% = 127.842, over 2.88 = 44.39: 45 boards. Rounding each face alone would give 46.
    const t = take(room(), [product()]);
    expect(t.packages).toHaveLength(1);
    expect(t.packages[0]).toMatchObject({ materialId: BOARD, material: "board", thicknessMm: 16, count: 45, elementIds: ["w0", "w1", "w2", "w3"] });
    expect(t.packages[0]?.areaM2).toBeCloseTo(116.22, 9);
    expect(t.packages[0]?.wasteM2).toBeCloseTo(11.622, 9);
    expect(t.packages[0]?.spareM2).toBeCloseTo(45 * 2.88 - 127.842, 9);
  });

  it("orders nothing extra when the pieces fit exactly", () => {
    // One wall, 6 × 3 m, both faces: 36 m² in 3 m² boards.
    const m = room();
    expect(take(m, [product({ coversM2: 3, wasteRatio: 0 })], ["w2"]).packages[0]).toMatchObject({ count: 12, spareM2: 0 });
  });

  it("names the layers and products left over, and elements it can't measure", () => {
    const m = room();
    m.ok({ type: "create_element", elementId: "plain", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 9000, y: 0 }, end: { x: 12000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 } });
    const t = take(m, [product(), product({ materialId: "project.tile" })], ["w1", "plain", "gone"]);
    expect(t.unordered).toMatchObject([{ materialId: "project.wool", thicknessMm: 100, areaM2: 12 }]);
    expect(t.unused.map((p) => p.materialId)).toEqual(["project.tile"]);
    expect(t.notMeasured).toEqual([{ elementId: "gone", reason: "not_found" }, { elementId: "plain", reason: "no_layer_set" }]);
  });

  it("asks for a thickness when a material comes in two, and then counts each", () => {
    const m = room([{ ...layers[0]!, thicknessMm: 13 }, { ...layers[1]!, thicknessMm: 103 }, layers[2]!]);
    expect(() => take(m, [product()])).toThrow(/more than one thickness/);
    expect(take(m, [product({ thicknessMm: 13 }), product({ thicknessMm: 15.875 })]).packages.map((p) => p.areaM2.toFixed(2))).toEqual(["58.11", "58.11"]);
  });

  it("orders 12.7 and 13 mm separately when each layer matches one product", () => {
    const m = room([{ ...layers[0]!, thicknessMm: 12.7 }, { ...layers[1]!, thicknessMm: 106.3 }, { ...layers[2]!, thicknessMm: 13 }]);
    expect(() => take(m, [product()])).toThrow(/more than one thickness/);
    const thin = product({ thicknessMm: 12.7 });
    const thick = product({ thicknessMm: 13 });
    for (const order of [[thin, thick], [thick, thin]]) {
      const t = take(m, order);
      expect(t.packages.map((p) => p.thicknessMm)).toEqual(order.map((p) => p.thicknessMm));
      expect(t.packages.map((p) => p.count)).toEqual([23, 23]);
      expect(t.unused).toEqual([]);
      expect(t.unordered.map((l) => l.materialId)).toEqual(["project.wool"]);
    }
  });

  it("checks the whole thickness range when the middle thickness comes first", () => {
    const m = room([
      { ...layers[0]!, thicknessMm: 12.85 },
      { materialId: BOARD, thicknessMm: 12.7, function: "insulation" },
      { materialId: BOARD, thicknessMm: 13, function: "insulation" },
      { ...layers[1]!, thicknessMm: 93.45 },
    ]);
    expect(() => take(m, [product()])).toThrow(/more than one thickness/);
  });

  it("refuses a measured layer in the overlap of two products", () => {
    const m = room([{ ...layers[0]!, thicknessMm: 12.85 }, { ...layers[1]!, thicknessMm: 119.15 }]);
    expect(() => take(m, [product({ thicknessMm: 12.7 }), product({ thicknessMm: 13 })])).toThrow(/a layer that matches more than one product/);
    expect(() => take(m, [product({ thicknessMm: 12.85 }), product({ thicknessMm: 12.85 })])).toThrow(/listed twice/);
  });

  it("refuses inputs it can't count with", () => {
    const m = room();
    expect(() => take(m, [])).toThrow(/at least one product/);
    expect(() => take(m, [product({ coversM2: 0 })])).toThrow(/above 0/);
    expect(() => take(m, [product({ wasteRatio: -0.1 })])).toThrow(/waste/);
    expect(() => take(m, [product(), product()])).toThrow(/listed twice/);
    expect(() => take(m, [product({ thicknessMm: 0 })])).toThrow(/thickness/);
  });
});
