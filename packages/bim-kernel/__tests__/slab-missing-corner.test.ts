/** @jest-environment node */
import {
  asElementId, asRevision, buildViewScene, DEFAULT_SETTINGS, executeCommand, structureAboveAt, withUpgradePolicy,
  type Command, type ModelState, type ViewElement,
} from "../src";

function levelWithSlab(): ModelState {
  let model: ModelState = { modelId: "slab-read", revision: asRevision(0), elements: {}, settings: DEFAULT_SETTINGS, connections: [] };
  const plan: ViewElement = {
    id: asElementId("plan"), version: 1, authoredRev: {}, kind: "view", name: "Upper floor", viewType: "floor_plan",
    cropMin: { x: -1000, y: -1000 }, cropMax: { x: 11000, y: 6000 }, props: { level: "L2", discipline: "structure" },
  };
  const commands: Command[] = [
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", elementId: asElementId("deck"), levelId: "L2", kind: "slab", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 5000 }, { x: 0, y: 5000 }] } },
  ];
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return { ...model, elements: { ...model.elements, plan } };
}

const print = (m: ModelState) => buildViewScene(m, "plan").scene.primitives;
const above = (m: ModelState) => structureAboveAt(m, { x: 500, y: 4500 }, 0);

test.each([null, undefined, {}, { x: NaN, y: 5000 }])("reads a whole placement when a mirrored corner is %p", (corner) => {
  const model = levelWithSlab();
  const slab = model.elements.deck;
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing slab");
  const outline = [...slab.outline.slice(0, 3), corner];
  const damaged = { ...model, elements: Object.assign({ ...model.elements }, { deck: { ...slab, outline } }) };
  expect(above(damaged)?.elevationMm).toBe(3850);
  expect(print(model).length).toBeGreaterThan(0);
  expect(print(damaged)).toEqual(print(model));
  // If neither outline is whole, don't invent a diagonal or a bearing surface.
  const lost = { ...model, elements: Object.assign({ ...model.elements }, { deck: { ...slab, outline, placement: { ...slab.placement, outline } } }) };
  expect(structureAboveAt(lost, { x: 8000, y: 500 }, 0)).toBeNull();
  const { deck, ...rest } = model.elements;
  expect(deck).toBe(slab);
  expect(print(lost)).toEqual(print({ ...model, elements: rest }));
  expect(outline[3]).toBe(corner);
});

test("preserves valid openings and refuses unknown support without losing a neighboring slab", () => {
  const model = levelWithSlab();
  const deck = model.elements.deck;
  if (deck?.kind !== "slab" || deck.placement?.kind !== "area") throw new Error("Missing slab");
  const placement = deck.placement;
  const next = placement.outline.map(({ x, y }) => ({ x: x + 12000, y }));
  const neighbor = { ...deck, id: asElementId("next"), outline: next, placement: { ...placement, outline: next } };
  const hole = [{ x: 100, y: 4200 }, { x: 900, y: 4200 }, { x: 900, y: 4900 }, { x: 100, y: 4900 }];
  const sparse = hole.slice(0, 3);
  sparse.length = 4;
  const punched = { ...deck, placement: { ...placement, holes: [hole] } };
  const held = { ...model, elements: { ...model.elements, deck: punched, next: neighbor } };
  expect(above(held)).toBeNull();
  const inside = { x: 9000, y: 500 };
  expect(structureAboveAt(held, inside, 0)?.elevationMm).toBe(3850);
  for (const bad of [
    { ...deck, placement: { ...placement, holes: [hole, sparse] } },
    { ...deck, outline: sparse, placement: { ...placement, outline: sparse } },
  ]) {
    const m = { ...held, elements: { ...held.elements, deck: bad } };
    expect(above(m)).toBeNull();
    expect(structureAboveAt(m, inside, 0)).toBeNull();
    expect(structureAboveAt(m, { x: 12500, y: 4500 }, 0)?.element.id).toBe("next");
  }
});
