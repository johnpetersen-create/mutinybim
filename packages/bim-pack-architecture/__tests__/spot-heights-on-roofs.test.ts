/**
 * @jest-environment node
 *
 * An untied spot elevation on a roof plan reads the roof at its arrow, up the
 * slope and not at the ridge. On the plan of the floor under it, a roof drawn on
 * that same level isn't what the point is on.
 */
import { DEFAULT_SETTINGS, dimensionValues, executeCommand, type BimElement, type Command, type DrawingItem, type ModelState, type Revision, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { ARCHITECTURE_PACK, ROOF_KIND } from "../src";

const SET = PackSet.create([ARCHITECTURE_PACK]);
const box = (w: number, d: number): Vec2[] => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }];
const partition = (level: string) => ({ level, zone: "*", discipline: "architecture" });
/** A gable over 10 m by 6 m, its ridge along x, rising 1 in 4 from the eaves. */
const gable = (id: string, level: string, levelId: string, baseOffsetMm: number) => ({
  id, kind: ROOF_KIND, version: 1, authoredRev: {}, partition: partition(level), levelId, outline: box(10_000, 6000), thicknessMm: 200, baseOffsetMm,
  form: "gable", slope: { directionDeg: 90, rise: 0.25 },
}) as unknown as BimElement;
const floor = { id: "floor", kind: "slab", version: 1, authoredRev: {}, partition: partition("Attic"), outline: box(10_000, 6000), thickness: 200, placement: { kind: "area", levelId: "A", outline: box(10_000, 6000), offsetMm: 0, vertical: "top" } } as unknown as BimElement;

const model = withPackSet(SET, () => ([
  { type: "create_level", levelId: "A", name: "Attic", elevationMm: 3000 },
  { type: "create_level", levelId: "R", name: "Roof", elevationMm: 6000 },
  ...["Attic", "Roof"].map((level) => ({ type: "create_view", viewId: level, name: level, viewType: "floor_plan", props: { scale: 50, level } })),
] as unknown as Command[]).reduce<ModelState>((m, c) => {
  const res = executeCommand(m, c);
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}, { modelId: "spot-roofs", revision: 0 as Revision, elements: { floor, over: gable("over", "Attic", "A", 2500), main: gable("main", "Roof", "R", 0) }, connections: [], settings: DEFAULT_SETTINGS }));

const read = (view: string, x: number, y: number) => withPackSet(SET, () =>
  dimensionValues(model, model.elements[view] as ViewElement, { id: "s", dim: { kind: "spot_elevation", offsetMm: 0 }, points: [{ x, y }, { x: x + 500, y }] } as unknown as DrawingItem));

it("reads the roof at the arrow on the roof's plan", () => {
  const [eave = 0, middle = 0, ridge = 0] = [0, 1500, 3000].flatMap((y) => read("Roof", 5000, y));
  expect(eave).toBeGreaterThan(6000);
  expect(middle - eave).toBeCloseTo(375, 3);
  expect(ridge - eave).toBeCloseTo(750, 3);
  expect(read("Roof", 5000, 9000)).toEqual([]);
});

it("reads the floor, not the roof over it, on the attic's plan", () => {
  expect(read("Attic", 5000, 3000)).toEqual([3000]);
});
