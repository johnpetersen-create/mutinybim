/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, diffSheetScenes, executeCommand, type Command, type ModelState } from "../src";

const run = (model: ModelState, command: Command): ModelState => {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
};

/** A sheet of `count` short lines, all starting at `x`. */
function sheetOfLines(count: number, x: number): ModelState {
  let model: ModelState = { modelId: "dense", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_sheet", sheetId: "s", number: "G-001", name: "Dense" });
  model = run(model, { type: "add_drawing_item", itemId: "i", ownerId: "s", shape: "line", points: [{ x: 20, y: 20 }, { x: 25, y: 20 }] });
  const { i: line, ...rest } = model.elements;
  if (line?.kind !== "drawing_item") throw new Error("no line was drawn");
  const copies = Array.from({ length: count }, (_, k) => {
    const y = 20 + k / 1000;
    return [`i${k}`, { ...line, id: asElementId(`i${k}`), points: [{ x, y }, { x: x + 5, y }] }] as const;
  });
  return { ...model, elements: { ...rest, ...Object.fromEntries(copies) } };
}

test.each([1_000, 70_000])("compares a sheet where all %i lines moved", (count) => {
  const diff = diffSheetScenes(sheetOfLines(count, 20), sheetOfLines(count, 40), "s");
  expect(diff.changedPrimitiveCount).toBe(count * 2);
  expect(diff.box?.min).toEqual({ x: 18, y: 18 });
  expect(diff.box?.max.x).toBe(47);
});
