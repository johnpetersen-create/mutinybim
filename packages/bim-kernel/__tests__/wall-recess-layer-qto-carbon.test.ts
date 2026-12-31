/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #2365 Gap A: per-layer wall volume and embodied carbon deduction for wall recesses.
 * Both `layerTakeoff` and `designMetricsCarbon` share `wallLayerVolumesM3` so a
 * recess removes volume only from the material layers it physically intersects
 * from its recessed face, and per-layer volumes sum to `qto.volume`.
 */
import {
  designMetricsCarbon,
  layerTakeoff,
  measuredValue,
  wallLayerVolumesM3,
  type LayerTakeoff,
  type MaterialLayer,
  type Wall,
} from "../src";
import type { CarbonFactorSourceDef } from "../src/qto/carbon";
import { twoLevels, type Log } from "./a13a-fixtures";

const SET = "project.recess_layers";
const SYM_SET = "project.sym_layers";
const SYM_DIFF_MAT_SET = "project.sym_diff_mat";

const layer = (materialId: string, thicknessMm: number, extra: Partial<MaterialLayer> = {}): MaterialLayer => ({ materialId, thicknessMm, ...extra });

/** 22 + 140 + 90 + 16 = 268 mm (exterior -> interior). */
const ASYM_LAYERS: readonly MaterialLayer[] = [
  layer("project.cedar", 22, { function: "finish" }),
  layer("project.batt", 140, { function: "insulation" }),
  layer("project.block", 90, { function: "structure" }),
  layer("project.plaster", 16, { function: "finish" }),
];

/** 16 + 92 + 16 = 124 mm (symmetric in thickness, material, function, and space). */
const SYM_LAYERS: readonly MaterialLayer[] = [
  layer("project.board", 16, { function: "finish" }),
  layer("project.stud", 92, { function: "structure", studSpace: true }),
  layer("project.board", 16, { function: "finish" }),
];

/** 16 + 92 + 16 = 124 mm (symmetric thickness, DIFFERENT outer materials). */
const SYM_DIFF_MAT_LAYERS: readonly MaterialLayer[] = [
  layer("project.cedar", 16, { function: "finish" }),
  layer("project.block", 92, { function: "structure" }),
  layer("project.plaster", 16, { function: "finish" }),
];

const DENSITIES: Readonly<Record<string, number>> = {
  "project.cedar": 450,
  "project.batt": 30,
  "project.block": 2000,
  "project.plaster": 800,
  "project.board": 700,
  "project.stud": 500,
};

const FACTORS: Readonly<Record<string, number>> = {
  "project.cedar": 0.4,
  "project.batt": 1.2,
  "project.block": 0.15,
  "project.plaster": 0.25,
  "project.board": 0.3,
  "project.stud": 0.5,
};

const TEST_CARBON_SOURCE: CarbonFactorSourceDef = {
  id: "test.recess_carbon",
  name: "Test recess carbon factors",
  version: "1.0.0",
  illustrative: true,
  factors: () => Object.entries(FACTORS).map(([materialId, kgCo2ePerUnit]) => ({
    id: `f:${materialId}`,
    materialId,
    module: "A1-A3" as const,
    declaredUnit: "kg" as const,
    kgCo2ePerUnit,
    source: "Test",
    sourceVersion: "1",
  })),
};

function setupModel(): Log {
  const m = twoLevels("recess-layer-qto");
  for (const [id, densityKgPerM3] of Object.entries(DENSITIES)) {
    m.ok({
      type: "save_catalog_entry",
      entry: { type: "material", id, name: id.slice(8), category: "finish", color: "#aaaaaa", densityKgPerM3 },
    });
  }
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: SET, name: "Asymmetric wall", layers: ASYM_LAYERS } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: SYM_SET, name: "Symmetric partition", layers: SYM_LAYERS } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: SYM_DIFF_MAT_SET, name: "Diff outer materials", layers: SYM_DIFF_MAT_LAYERS } });
  return m;
}

const addWall = (m: Log, id: string, thicknessMm: number, values: Record<string, unknown>) =>
  m.ok({
    type: "create_element",
    elementId: id,
    kind: "wall",
    levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    size: { heightMm: 3000, thicknessMm },
    values,
  });

const lineOf = (t: LayerTakeoff, material: string) => {
  const found = t.lines.filter((l) => l.materialId === `project.${material}` && l.kind === "wall");
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("wall recesses in layerTakeoff and wallLayerVolumesM3 (#2365)", () => {
  it("deducts a shallow interior recess only from the interior finish layer and matches qto.volume", () => {
    const m = setupModel();
    // 6 m x 3 m = 18 m²; exterior_side = "left" -> cedar [+112,+134], batt [-28,+112], block [-118,-28], plaster [-134,-118].
    addWall(m, "W1", 268, { "material.layer_set": SET, "material.exterior_side": "left" });
    // 2 m x 1.5 m = 3 m² recess, 16 mm deep on right (interior) face -> removes only plaster.
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "panel",
      cut: { kind: "recess", face: "right", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 16 },
    });

    const t = layerTakeoff(m.head.elements);
    expect(lineOf(t, "cedar").solidVolumeM3).toBeCloseTo(18 * 0.022, 9);
    expect(lineOf(t, "batt").solidVolumeM3).toBeCloseTo(18 * 0.14, 9);
    expect(lineOf(t, "block").solidVolumeM3).toBeCloseTo(18 * 0.09, 9);
    expect(lineOf(t, "plaster").solidVolumeM3).toBeCloseTo(15 * 0.016, 9);
    // Face area stays unchanged (18 m²).
    expect(lineOf(t, "plaster").areaM2).toBeCloseTo(18, 9);

    const wallVol = measuredValue(m.head.elements, "W1", "qto.volume") ?? NaN;
    const layerSum = t.lines.reduce((s, l) => s + (l.nominalVolumeM3 ?? NaN), 0);
    expect(layerSum).toBeCloseTo(wallVol, 9);
  });

  it("splits a deeper recess across multiple layers and honors opposing-face recesses", () => {
    const m = setupModel();
    addWall(m, "W1", 268, { "material.layer_set": SET, "material.exterior_side": "left" });
    // Right face: 2 m x 1.5 m = 3 m², 66 mm deep -> all 16 mm of plaster + 50 mm of block.
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "cab",
      cut: { kind: "recess", face: "right", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 66 },
    });
    // Left (exterior) face: 1 m x 2 m = 2 m², 52 mm deep -> all 22 mm of cedar + 30 mm of batt.
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "meter",
      cut: { kind: "recess", face: "left", fromMm: 4000, toMm: 5000, bottomMm: 500, topMm: 2500, depthMm: 52 },
    });

    const t = layerTakeoff(m.head.elements);
    expect(lineOf(t, "cedar").solidVolumeM3).toBeCloseTo(18 * 0.022 - 2 * 0.022, 9);
    expect(lineOf(t, "batt").solidVolumeM3).toBeCloseTo(18 * 0.14 - 2 * 0.03, 9);
    expect(lineOf(t, "block").solidVolumeM3).toBeCloseTo(18 * 0.09 - 3 * 0.05, 9);
    expect(lineOf(t, "plaster").solidVolumeM3).toBeCloseTo(18 * 0.016 - 3 * 0.016, 9);

    const wallVol = measuredValue(m.head.elements, "W1", "qto.volume") ?? NaN;
    const layerSum = t.lines.reduce((s, l) => s + (l.nominalVolumeM3 ?? NaN), 0);
    expect(layerSum).toBeCloseTo(wallVol, 9);
  });

  it("flips cut layers when material.exterior_side is right", () => {
    const m = setupModel();
    // exterior_side = "right" -> cedar is on the right face, plaster on the left face.
    addWall(m, "W1", 268, { "material.layer_set": SET, "material.exterior_side": "right" });
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "r",
      cut: { kind: "recess", face: "right", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 22 },
    });

    const t = layerTakeoff(m.head.elements);
    expect(lineOf(t, "cedar").solidVolumeM3).toBeCloseTo(15 * 0.022, 9);
    expect(lineOf(t, "plaster").solidVolumeM3).toBeCloseTo(18 * 0.016, 9);
    expect(t.lines.reduce((s, l) => s + (l.nominalVolumeM3 ?? NaN), 0)).toBeCloseTo(
      measuredValue(m.head.elements, "W1", "qto.volume") ?? NaN,
      9,
    );
  });

  it("does not double-deduct a door enclosed inside a full-length recess", () => {
    const m = setupModel();
    addWall(m, "W1", 268, { "material.layer_set": SET, "material.exterior_side": "left" });
    // Door 1 m x 2 m = 2 m²; net face = 18 - 2 = 16 m².
    m.ok({
      type: "create_hosted",
      elementId: "D1",
      kind: "opening",
      openingType: "door",
      hostId: "W1",
      s: 3000,
      side: 1,
      size: { widthMm: 1000, heightMm: 2000 },
    });
    // End-to-end recess 2.5 m tall (15 m² gross, minus 2 m² door = 13 m² additional removed), 22 mm deep on left (cedar).
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "full",
      cut: { kind: "recess", face: "left", bottomMm: 0, topMm: 2500, depthMm: 22 },
    });

    const t = layerTakeoff(m.head.elements);
    // Remaining cedar face is only the 0.5 m strip above the 2.5 m recess: 6 * 0.5 = 3 m².
    expect(lineOf(t, "cedar").solidVolumeM3).toBeCloseTo(3 * 0.022, 9);
    expect(lineOf(t, "plaster").solidVolumeM3).toBeCloseTo(16 * 0.016, 9);
    expect(t.lines.reduce((s, l) => s + (l.nominalVolumeM3 ?? NaN), 0)).toBeCloseTo(
      measuredValue(m.head.elements, "W1", "qto.volume") ?? NaN,
      9,
    );
  });

  it("deducts accurately on symmetric layers without material.exterior_side", () => {
    const m = setupModel();
    addWall(m, "W1", 124, { "material.layer_set": SYM_SET });
    // 2 m x 1.5 m = 3 m², 40 mm deep on left -> 16 mm board + 24 mm stud.
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "r",
      cut: { kind: "recess", face: "left", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 40 },
    });

    const t = layerTakeoff(m.head.elements);
    // Two 16 mm board layers total 2 * 18 * 0.016, minus 3 * 0.016 from the recessed face.
    expect(lineOf(t, "board").solidVolumeM3).toBeCloseTo(2 * 18 * 0.016 - 3 * 0.016, 9);
    // Stud is framed: nominalVolumeM3 = 18 * 0.092 - 3 * 0.024, solidVolumeM3 = null.
    expect(lineOf(t, "stud").solidVolumeM3).toBeNull();
    expect(lineOf(t, "stud").nominalVolumeM3).toBeCloseTo(18 * 0.092 - 3 * 0.024, 9);
    expect(t.lines.reduce((s, l) => s + (l.nominalVolumeM3 ?? NaN), 0)).toBeCloseTo(
      measuredValue(m.head.elements, "W1", "qto.volume") ?? NaN,
      9,
    );
  });

  it("withholds per-layer volumes without guessing when asymmetric layers lack material.exterior_side", () => {
    const m = setupModel();
    addWall(m, "W1", 268, { "material.layer_set": SET });
    addWall(m, "W2", 124, { "material.layer_set": SYM_DIFF_MAT_SET });
    for (const wallId of ["W1", "W2"]) {
      m.ok({
        type: "set_wall_cut",
        wallId,
        cutId: "r",
        cut: { kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: 20 },
      });
    }

    const w1 = m.head.elements.W1 as Wall;
    const w2 = m.head.elements.W2 as Wall;
    expect(wallLayerVolumesM3(m.head.elements, w1, ASYM_LAYERS, 18, 18, 6000)).toEqual({ ok: false, reason: "unsided" });
    expect(wallLayerVolumesM3(m.head.elements, w2, SYM_DIFF_MAT_LAYERS, 18, 18, 6000)).toEqual({ ok: false, reason: "unsided" });

    const t = layerTakeoff(m.head.elements, { elementIds: ["W1"] });
    for (const name of ["cedar", "batt", "block", "plaster"]) {
      expect(lineOf(t, name)).toMatchObject({ areaM2: 18, layersFit: true, nominalVolumeM3: null, solidVolumeM3: null });
    }
  });
});

describe("wall recesses in embodied carbon (designMetricsCarbon) (#2365)", () => {
  it("reduces carbon only for the cut material layers and updates cleanly across edits", () => {
    const m = setupModel();
    addWall(m, "W1", 268, { "material.layer_set": SET, "material.exterior_side": "left" });

    const carbonOf = () => {
      const res = designMetricsCarbon(m.head, TEST_CARBON_SOURCE);
      if (res.state !== "estimated") throw new Error(`Expected estimated carbon, got ${res.state}`);
      return Object.fromEntries(res.byMaterial.map((l) => [l.materialId, l.kgCo2e]));
    };

    const before = carbonOf();
    // Cut 16 mm plaster only (3 m² -> 0.048 m³ * 800 kg/m³ = 38.4 kg * 0.25 = 9.6 kgCO2e).
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "panel",
      cut: { kind: "recess", face: "right", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 16 },
    });
    const afterShallow = carbonOf();
    expect(afterShallow["project.cedar"]).toBeCloseTo(before["project.cedar"]!, 3);
    expect(afterShallow["project.batt"]).toBeCloseTo(before["project.batt"]!, 3);
    expect(afterShallow["project.block"]).toBeCloseTo(before["project.block"]!, 3);
    expect(before["project.plaster"]! - afterShallow["project.plaster"]!).toBeCloseTo(9.6, 3);

    // Deepen to 66 mm -> cuts 50 mm of block (3 m² * 0.05 m = 0.15 m³ * 2000 kg/m³ = 300 kg * 0.15 = 45.0 kgCO2e).
    m.ok({
      type: "set_wall_cut",
      wallId: "W1",
      cutId: "panel",
      cut: { kind: "recess", face: "right", fromMm: 1000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 66 },
    });
    const afterDeep = carbonOf();
    expect(afterDeep["project.cedar"]).toBeCloseTo(before["project.cedar"]!, 3);
    expect(afterDeep["project.batt"]).toBeCloseTo(before["project.batt"]!, 3);
    expect(before["project.block"]! - afterDeep["project.block"]!).toBeCloseTo(45.0, 3);
    expect(before["project.plaster"]! - afterDeep["project.plaster"]!).toBeCloseTo(9.6, 3);
  });
});
