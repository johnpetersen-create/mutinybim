/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** `layerTakeoff` on roofs: area along the slope, volume from the plan area and the plumb thickness, less openings. */
import { DEFAULT_SETTINGS, executeCommand, layerTakeoff, measuredValue, withUpgradePolicy, type LayerTakeoff, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_LAYER_SETS, ARCHITECTURE_PACK, ROOF_KIND } from "../src";

const packs = PackSet.create([ARCHITECTURE_PACK]);
const run = <T>(f: () => T): T => withUpgradePolicy(() => true, () => withPackSet(packs, f));
const SET = ARCHITECTURE_LAYER_SETS.find((s) => s.id === "architecture.roof_standing_seam_r30")!;
const THICK = SET.layers.reduce((t, l) => t + l.thicknessMm, 0);
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

function measureRoof(values: Record<string, number | string>, holes: Vec2[][] = []): { takeoff: LayerTakeoff; volume: number } {
  return run(() => {
    let model: ModelState = { modelId: "roof-layers", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of [
      { type: "create_level" as const, levelId: "L1", name: "Roof", elevationMm: 3000 },
      { type: "create_element" as const, elementId: "roof", kind: ROOF_KIND, levelId: "L1", size: { thicknessMm: THICK }, placement: { kind: "area" as const, outline: rect(0, 0, 10000, 8000), ...(holes.length ? { holes } : {}) }, values: { "material.layer_set": SET.id, ...values } },
    ]) {
      const done = executeCommand(model, command);
      if (!done.ok) throw new Error(done.error.message);
      model = done.model;
    }
    return { takeoff: layerTakeoff(model.elements), volume: measuredValue(model.elements, "roof", "qto.volume") ?? NaN };
  });
}

it.each<{ name: string; values: Record<string, number | string>; holes: Vec2[][]; plan: number; slope: number }>([
  { name: "flat", values: {}, holes: [], plan: 80, slope: 1 },
  { name: "shed rising 3 in 4", values: { "architecture.roof_form": "shed", "architecture.slope_rise": 0.75 }, holes: [], plan: 80, slope: 1.25 },
  { name: "gable with an opening", values: { "architecture.roof_form": "gable", "architecture.slope_rise": 0.75 }, holes: [rect(1000, 1000, 3000, 2000)], plan: 78, slope: 1.25 },
])("measures a $name roof's layers along the slope and by plan volume", ({ values, holes, plan, slope }) => {
  const { takeoff, volume } = measureRoof(values, holes);
  expect(takeoff.notMeasured).toEqual([]);
  expect(takeoff.thicknessMismatch).toEqual([]);
  expect(takeoff.lines.reduce((n, l) => n + l.layerCount, 0)).toBe(SET.layers.length);
  for (const line of takeoff.lines) {
    expect(line).toMatchObject({ kind: ROOF_KIND, elementIds: ["roof"] });
    expect(line.areaM2).toBeCloseTo(plan * slope * line.layerCount, 8);
    expect(line.nominalVolumeM3).toBeCloseTo((plan * line.thicknessMm * line.layerCount) / 1000, 9);
  }
  expect(takeoff.lines.reduce((sum, l) => sum + (l.nominalVolumeM3 ?? NaN), 0)).toBeCloseTo(volume, 9);
});
