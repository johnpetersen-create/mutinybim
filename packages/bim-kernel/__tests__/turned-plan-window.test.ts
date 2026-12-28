/**
 * @jest-environment node
 *
 * The window of a plan turned on the page is a turned rectangle on paper. It
 * was taken as the box between two of its corners, which left every placed
 * note off a turned plan, and off a plan turned 45 degrees every detail part.
 */
import { DEFAULT_SETTINGS, buildViewScene, type ModelState, type Vec2 } from "../src";
import { commit, FT, rect } from "./c7c-fixtures";

/** A square plan turned `deg`, with a note and a break line at each of `points` (ft). */
function printed(deg: number, points: Readonly<Record<string, Vec2>>) {
  let m: ModelState = { modelId: "turned", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const [min, , max] = rect(-20 * FT, -20 * FT, 20 * FT, 20 * FT);
  const at = (q: Vec2) => ({ x: q.x * FT, y: q.y * FT });
  for (const command of [
    { type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 },
    ...(deg ? [{ type: "set_true_north", angleDeg: deg }] : []),
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min, max }, props: { level: "Level 1", scale: 48, orientation: "true_north" } },
    ...Object.entries(points).flatMap(([name, q]) => [
      { type: "add_drawing_item", itemId: `note-${name}`, ownerId: "plan", shape: "text", text: name, points: [at(q)] },
      { type: "add_drawing_item", itemId: `part-${name}`, ownerId: "plan", shape: "component", points: [at(q)], component: { symbolId: "break_line", widthMm: 300 } },
    ]),
  ]) m = commit(m, command);
  const { scene } = buildViewScene(m, "plan");
  return {
    notes: Object.keys(points).filter((name) => JSON.stringify(scene.textBlocks ?? []).includes(name)),
    lines: scene.primitives.filter((p) => p.kind === "line").length,
  };
}

const INSIDE = { MIDDLE: { x: 0, y: 0 }, WEST: { x: -13, y: 0 }, EAST: { x: 13, y: 0 }, NORTH: { x: 0, y: 13 }, SOUTH: { x: 0, y: -13 } };

it.each([30, 45, 90, 180, 270])("prints the notes and detail parts of a plan turned %i degrees", (deg) => {
  const square = printed(0, INSIDE);
  expect(square.notes).toEqual(Object.keys(INSIDE));
  expect(square.lines).toBeGreaterThan(0);
  expect(printed(deg, INSIDE)).toEqual(square);
});

it("leaves off a note past the crop of a turned plan, though it is in the box around it", () => {
  expect(printed(45, { IN: { x: 0, y: 0 }, PAST: { x: 25, y: 0 } }).notes).toEqual(["IN"]);
});
