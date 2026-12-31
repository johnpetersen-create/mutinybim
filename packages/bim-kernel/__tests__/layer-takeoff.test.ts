/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * `layerTakeoff`: each material layer's area and volume, by material, function, thickness and kind. The layers here
 * are the model's own project records, so no add-on is needed. Roofs are an add-on kind, tested in the architecture add-on.
 */
import { layerTakeoff, measuredValue, newWorkLayerTakeoff, takeoffTotals, type BimElement, type LayerTakeoff, type MaterialLayer } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

const SET = "project.test_wall";
const layer = (materialId: string, thicknessMm: number, extra: Partial<MaterialLayer> = {}): MaterialLayer => ({ materialId, thicknessMm, ...extra });
/** 22 + 140 + 90 + 16 = 268 mm. */
const WALL: readonly MaterialLayer[] = [
  layer("project.cedar", 22, { function: "finish" }), layer("project.batt", 140, { function: "insulation" }),
  layer("project.block", 90, { function: "structure" }), layer("project.plaster", 16, { function: "finish" }),
];

function model(sets: Readonly<Record<string, readonly MaterialLayer[]>> = { [SET]: WALL }): Log {
  const m = twoLevels();
  for (const id of new Set(Object.values(sets).flat().map((l) => l.materialId))) {
    m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id.slice(8), category: "finish", color: "#aaaaaa" } });
  }
  for (const [id, layers] of Object.entries(sets)) m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id, name: id, layers } });
  return m;
}

const wall = (m: Log, elementId: string, a: readonly [number, number], b: readonly [number, number], thicknessMm = 268, values: Record<string, unknown> = { "material.layer_set": SET }) =>
  m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } }, size: { heightMm: 3000, thicknessMm }, values });
const slab = (m: Log, elementId: string, thicknessMm: number, extra: Record<string, unknown> = {}) =>
  m.ok({ type: "create_element", elementId, kind: "slab", levelId: "L1", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }], ...extra }, size: { thicknessMm }, values: { "material.layer_set": SET } });

/** Four walls on a 6 × 4 m centreline, 3 m high: 60 m² of face, less a 0.9 × 2.1 m door = 58.11 m². */
function room(m = model()): Log {
  wall(m, "S", [0, 0], [6000, 0]);
  wall(m, "E", [6000, 0], [6000, 4000]);
  wall(m, "N", [6000, 4000], [0, 4000]);
  wall(m, "W", [0, 4000], [0, 0]);
  m.ok({ type: "create_hosted", elementId: "D", kind: "opening", openingType: "door", hostId: "S", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  return m;
}

const line = (t: LayerTakeoff, material: string, kind = "wall") => {
  const found = t.lines.filter((l) => l.materialId === `project.${material}` && l.kind === kind);
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("layerTakeoff", () => {
  it("filters new work before measuring and keeps the ordinary takeoff intact", () => {
    const m = model();
    wall(m, "new", [0, 0], [4000, 0]);
    wall(m, "old", [0, 5000], [4000, 5000], 268, {});
    wall(m, "gone", [0, 8000], [4000, 8000]);
    m.ok({ type: "set_element_phases", ids: ["old", "gone"], phaseCreated: "phase-existing" });
    m.ok({ type: "set_element_phases", ids: ["gone"], phaseDemolished: "phase-new" });
    const elements = m.head.elements;
    const result = newWorkLayerTakeoff(elements);
    expect(result.existingElementCount).toBe(1);
    expect(result.takeoff).toEqual(layerTakeoff(elements, { elementIds: ["new"] }));
    expect(layerTakeoff(elements).notMeasured).toContainEqual({ elementId: "old", reason: "no_layer_set" });
    const subset = newWorkLayerTakeoff(elements, { elementIds: ["old", "old", "gone", "absent"] });
    expect(subset.existingElementCount).toBe(1);
    expect(subset.takeoff.lines).toEqual([]);
    expect(subset.takeoff.notMeasured).toEqual([{ elementId: "absent", reason: "not_found" }]);
  });

  it("measures four walls and a door, layer by layer, and adds up to the ordinary wall volume", () => {
    const m = room();
    const t = layerTakeoff(m.head.elements);
    const volumes: Readonly<Record<string, number>> = { cedar: 58.11 * 0.022, batt: 58.11 * 0.14, block: 58.11 * 0.09, plaster: 58.11 * 0.016 };
    for (const [name, m3] of Object.entries(volumes)) {
      expect(line(t, name)).toMatchObject({ material: name, layerCount: 4, layersFit: true, space: "solid", elementIds: ["E", "N", "S", "W"] });
      expect(line(t, name).areaM2).toBeCloseTo(58.11, 9);
      expect(line(t, name).solidVolumeM3).toBeCloseTo(m3, 9);
    }
    const wallVolume = ["S", "E", "N", "W"].reduce((sum, id) => sum + (measuredValue(m.head.elements, id, "qto.volume") ?? NaN), 0);
    expect(wallVolume).toBeCloseTo(15.57348, 5);
    expect(t.lines.reduce((sum, l) => sum + (l.nominalVolumeM3 ?? NaN), 0)).toBeCloseTo(wallVolume, 9);
    expect(t.notMeasured).toEqual([]);
    expect(t.thicknessMismatch).toEqual([]);
  });

  it("counts a layer twice only when the set lists it twice", () => {
    const m = room(model({ [SET]: [layer("project.board", 16, { function: "finish" }), layer("project.core", 236, { function: "structure" }), layer("project.board", 16, { function: "finish" })] }));
    const t = layerTakeoff(m.head.elements);
    expect(line(t, "board")).toMatchObject({ layerCount: 8, elementIds: ["E", "N", "S", "W"] });
    expect(line(t, "board").areaM2).toBeCloseTo(2 * 58.11, 9);
    expect(line(t, "core").areaM2).toBeCloseTo(58.11, 9);
  });

  it("gives a stud space and an air gap no solid volume, only the space they take", () => {
    const m = room(model({ [SET]: [layer("project.brick", 100, { function: "finish" }), layer("project.air", 50, { function: "air_gap" }), layer("project.batt", 118, { function: "insulation", studSpace: true })] }));
    const t = layerTakeoff(m.head.elements);
    expect(line(t, "brick").solidVolumeM3).toBeCloseTo(5.811, 9);
    expect(line(t, "air")).toMatchObject({ space: "cavity", solidVolumeM3: null });
    expect(line(t, "air").nominalVolumeM3).toBeCloseTo(58.11 * 0.05, 9);
    expect(line(t, "batt")).toMatchObject({ space: "framed", solidVolumeM3: null });
    expect(line(t, "batt").nominalVolumeM3).toBeCloseTo(58.11 * 0.118, 9);
  });

  it("keeps the area and withholds the volume when the layers miss the thickness by more than the tolerance", () => {
    const m = model();
    wall(m, "at", [0, 0], [1000, 0], 278);
    wall(m, "over", [0, 5000], [1000, 5000], 278.5);
    const t = layerTakeoff(m.head.elements);
    expect(t.thicknessMismatch).toEqual([{ elementId: "over", layerSet: SET, layersMm: 268, bodyMm: 278.5, toleranceMm: 10 }]);
    const batts = t.lines.filter((l) => l.materialId === "project.batt");
    expect(batts.find((l) => l.layersFit)).toMatchObject({ elementIds: ["at"], areaM2: 3, nominalVolumeM3: expect.closeTo(0.42, 9) });
    expect(batts.find((l) => !l.layersFit)).toMatchObject({ elementIds: ["over"], areaM2: 3, nominalVolumeM3: null, solidVolumeM3: null });
  });

  it("names every element it leaves out, and why", () => {
    const m = room();
    wall(m, "plain", [9000, 0], [12000, 0], 150, {});
    wall(m, "lost", [9000, 3000], [12000, 3000], 268, { "material.layer_set": "project.gone" });
    const { S } = m.head.elements;
    if (S?.kind !== "wall") throw new Error("no wall");
    const odd = { ...m.head.elements, flat: { ...S, id: "flat", height: 0 }, thin: { ...S, id: "thin", thickness: 0 } } as unknown as Readonly<Record<string, BimElement>>;
    const t = layerTakeoff(odd, { elementIds: ["S", "S", "plain", "lost", "flat", "thin", "D", "nobody"] });
    expect(t.notMeasured).toEqual([
      { elementId: "D", reason: "not_layered" }, { elementId: "flat", reason: "no_area" }, { elementId: "lost", reason: "unknown_layer_set" },
      { elementId: "nobody", reason: "not_found" }, { elementId: "plain", reason: "no_layer_set" }, { elementId: "thin", reason: "no_thickness" },
    ]);
    // Asked for twice, measured once.
    expect(line(t, "cedar").areaM2).toBeCloseTo(18 - 1.89, 9);
  });

  it("filters by layer function without hiding a mismatch", () => {
    const m = room();
    wall(m, "over", [9000, 0], [12000, 0], 328);
    const t = layerTakeoff(m.head.elements, { functions: ["insulation"] });
    expect(new Set(t.lines.map((l) => l.materialId))).toEqual(new Set(["project.batt"]));
    expect(t.thicknessMismatch.map((x) => x.elementId)).toEqual(["over"]);
  });

  it("takes holes out of a slab and keeps slabs apart from walls", () => {
    const m = room();
    slab(m, "F", 268, { holes: [[{ x: 1000, y: 1000 }, { x: 2000, y: 1000 }, { x: 2000, y: 3000 }, { x: 1000, y: 3000 }]] });
    const t = layerTakeoff(m.head.elements);
    expect(line(t, "batt", "slab")).toMatchObject({ areaM2: 18, elementIds: ["F"] });
    expect(line(t, "batt", "slab").solidVolumeM3).toBeCloseTo(18 * 0.14, 9);
    expect(line(t, "batt").areaM2).toBeCloseTo(58.11, 9);
  });

  it("reports a turned-down edge's concrete apart from the layers", () => {
    const m = room();
    slab(m, "F", 268);
    m.ok({ type: "set_slab_edge_thickening", slabId: "F", thickeningId: "t1", thickening: { edge: 0, widthMm: 300, depthMm: 400 } });
    const { elements } = m.head;
    const edge = measuredValue(elements, "F", "qto.volume_edge_thickening") ?? NaN;
    expect(edge).toBeGreaterThan(0);
    const t = layerTakeoff(elements);
    expect(t.edgeThickening).toEqual([{ elementId: "F", volumeM3: edge }]);
    const layers = t.lines.filter((l) => l.kind === "slab").reduce((sum, l) => sum + (l.nominalVolumeM3 ?? NaN), 0);
    expect(layers).toBeCloseTo(20 * 0.268, 9);
    expect(layers + edge).toBeCloseTo(measuredValue(elements, "F", "qto.volume") ?? NaN, 9);
  });

  it("leaves ceilings out and the ordinary takeoff as it was", () => {
    const m = room();
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "C", levelId: "L1", form: "flat", heightMm: 2700, outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 3000 }, { x: 0, y: 3000 }] }] });
    const before = JSON.stringify(takeoffTotals(m.head.elements));
    const t = layerTakeoff(m.head.elements);
    expect(JSON.stringify(takeoffTotals(m.head.elements))).toBe(before);
    expect(JSON.stringify(t)).not.toContain('"C"');
  });

  it("reads a set from the wall's type", () => {
    const m = model();
    m.ok({ type: "create_element_type", typeId: "T", name: "Cedar wall", forKinds: ["wall"], values: { "material.layer_set": SET } });
    m.ok({ type: "create_element", elementId: "typed", kind: "wall", levelId: "L1", typeId: "T", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 268 } });
    expect(line(layerTakeoff(m.head.elements), "cedar").elementIds).toEqual(["typed"]);
  });
});

describe("layerTakeoff on the exact tolerance limit", () => {
  // 11.3 + 128.3 + 70.4 = 210 mm on a 200 mm body: exactly 10 mm over, the limit (max(10, 2% of 200)).
  // A plain floating-point sum gives 10.000000000000028 and called it a mismatch, dropping the nominal volumes.
  const EXACT = "project.exact_wall";
  const layers = (last: number): readonly MaterialLayer[] => [
    layer("project.board", 11.3, { function: "finish" }), layer("project.batt", 128.3, { function: "insulation" }), layer("project.block", last, { function: "structure" }),
  ];
  const one = (last: number) => {
    const m = model({ [EXACT]: layers(last) });
    wall(m, "A", [0, 0], [5000, 0], 200, { "material.layer_set": EXACT });
    return { m, t: layerTakeoff(m.head.elements) };
  };

  it("accepts 70.4 mm, exactly on the limit, with nominal and solid volumes", () => {
    expect(11.3 + 128.3 + 70.4 - 200).toBeGreaterThan(10);
    const { m, t } = one(70.4);
    expect(t.thicknessMismatch).toEqual([]);
    const area = measuredValue(m.head.elements, "A", "qto.area_net") ?? measuredValue(m.head.elements, "A", "qto.area");
    expect(area).toBeCloseTo(15, 9);
    for (const [name, mm] of [["board", 11.3], ["batt", 128.3], ["block", 70.4]] as const) {
      expect(line(t, name)).toMatchObject({ layersFit: true });
      expect(line(t, name).nominalVolumeM3).toBeCloseTo((15 * mm) / 1000, 9);
      expect(line(t, name).solidVolumeM3).toBeCloseTo((15 * mm) / 1000, 9);
    }
  });

  it("rejects 70.401 mm, 1 µm past the limit, and reports the mismatch", () => {
    const { t } = one(70.401);
    expect(t.thicknessMismatch).toEqual([{ elementId: "A", layerSet: EXACT, layersMm: 210.001, bodyMm: 200, toleranceMm: 10 }]);
    for (const name of ["board", "batt", "block"]) {
      expect(line(t, name)).toMatchObject({ layersFit: false, nominalVolumeM3: null });
    }
  });
});
