/**
 * @jest-environment node
 *
 * An older import left a level without a partition beside the one kept in step. Drawings pass over the old one, so
 * approvals and question holds must too: its height may be long out of date. Fails when they read every level.
 */
import { DEFAULT_SETTINGS, asRevision, buildViewScene, sheetMembership, viewShowsQuestion, type BimElement, type ModelState, type Question, type ViewElement } from "../src";

const GLOBAL = { level: "*", zone: "*", discipline: "*" };
const level = (id: string, name: string, elevationMm: number, partition: object | undefined = GLOBAL) => ({ id, kind: "level", version: 1, authoredRev: {}, name, elevationMm, ...(partition ? { partition } : {}) });
const wall = (id: string, at: string, y: number) => ({ id, kind: "wall", version: 1, authoredRev: {}, partition: { level: at, zone: "Z1", discipline: "architecture" }, start: { x: 0, y }, end: { x: 6000, y }, thickness: 200, height: 3000, baseOffset: 0 });
const { partition: _none, ...old } = level("old", "Level 1", 900);
const records = [
  old, level("L1", "Level 1", 0), level("LS", "Slab level", 0), level("LR", "Raised", 900),
  wall("same-floor", "Slab level", 0), wall("other-floor", "Raised", 3000),
  { id: "v", kind: "view", version: 1, authoredRev: {}, partition: GLOBAL, name: "Plan", viewType: "floor_plan", cropMin: { x: -9000, y: -9000 }, cropMax: { x: 9000, y: 9000 }, props: { scale: 48, level: "Level 1", levelElevationMm: 0 } },
  { id: "s", kind: "sheet", version: 1, authoredRev: {}, partition: GLOBAL, number: "A-1", name: "Plan", viewIds: ["v"] },
];
const modelOf = (ids?: readonly string[]) => ({ modelId: "m", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS, elements: Object.fromEntries(records.filter((r) => !ids?.includes(r.id)).map((r) => [r.id, r])) }) as unknown as ModelState;
const model = modelOf();
const view = model.elements.v as ViewElement;
const lines = (m: ModelState) => buildViewScene(m, view.id).scene.primitives.length;
const on = { "same-floor": true, "other-floor": false };

it.each(Object.entries(on))("%s: the drawing, the approvals and the question holds agree", (id, shown) => {
  expect(lines(modelOf([id])) !== lines(model)).toBe(shown);
  expect(sheetMembership(model)(model.elements[id] as BimElement).includes("s")).toBe(shown);
  expect(viewShowsQuestion(model, view, { anchor: { elementIds: [id] } } as unknown as Question)).toBe(shown);
});
