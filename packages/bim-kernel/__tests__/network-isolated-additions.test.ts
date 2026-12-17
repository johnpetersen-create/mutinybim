/** @jest-environment node */
import { validateModel, type ModelState } from "../src";
import { networkOf } from "../src/network";
import { firstIssueAfter } from "../src/validate";
import { element, twoLevels } from "./a13a-fixtures";

test("a new wall shares topology, still checks its length and acquires dependencies when a door is added", () => {
  const m = twoLevels();
  const base = m.head;
  const before = networkOf(base);
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } });
  expect(networkOf(m.head)).toBe(before);
  expect(validateModel(m.head)).toEqual([]);
  const wall = element(m.head, "w");
  if (wall.kind !== "wall") throw new Error("missing wall");
  const shortened = (model: ModelState, x: number): ModelState => ({
    ...model, elements: { ...model.elements, w: { ...wall, end: { x, y: 0 } } },
  });
  const invalidAddition = shortened(base, 1);
  const length = firstIssueAfter(base, invalidAddition, [wall.id]);
  expect(length?.code).toBe("min_straight_length");
  expect(length).toEqual(validateModel(invalidAddition)[0]);

  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 } });
  expect(networkOf(m.head).dependents(wall.id)).toEqual(["d"]);
  const invalidEdit = shortened(m.head, 1000);
  const opening = firstIssueAfter(m.head, invalidEdit, [wall.id]);
  expect(opening?.code).toBe("outside_host");
  expect(opening).toEqual(validateModel(invalidEdit)[0]);
});
