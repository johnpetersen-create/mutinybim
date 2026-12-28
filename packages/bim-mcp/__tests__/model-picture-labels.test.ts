/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, estimatedTextBox, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { modelPicture } from "../src/render/model-picture";

it("keeps the whole mark beside a door, but skips a view with words alone", () => {
  let model: ModelState = { modelId: "plan-label", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  function add(command: Command) {
    const done = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!done.ok) throw new Error(done.error.message);
    model = { ...done.model, revision: asRevision(model.revision + 1) };
  }
  add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  add({ type: "create_view", viewId: "plan", name: "Site", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } }, props: { level: "Level 1", scale: 100 } });
  add({ type: "add_drawing_item", itemId: "label", ownerId: "plan", shape: "text", text: "Dining exit", points: [{ x: 3000, y: 4200 }] });
  expect(modelPicture(model, ["floor_plan"], 640).scene.primitives).toHaveLength(0);
  add({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: { x: 2000, y: 5000 }, end: { x: 8000, y: 5000 } } });
  add({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "X-1", hostId: "wall", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  const { scene, region } = modelPicture(model, ["floor_plan"], 640);
  const label = scene.primitives.find((p) => p.kind === "text" && p.text.includes("X-1"));
  if (label?.kind !== "text") throw new Error("The plan did not draw the door mark");
  for (const pt of estimatedTextBox(label)) {
    expect(pt.x).toBeGreaterThanOrEqual(region.min.x);
    expect(pt.x).toBeLessThanOrEqual(region.max.x);
    expect(pt.y).toBeGreaterThanOrEqual(region.min.y);
    expect(pt.y).toBeLessThanOrEqual(region.max.y);
  }
});
