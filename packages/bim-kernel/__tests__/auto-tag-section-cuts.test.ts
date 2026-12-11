/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, planAutoTags, type Command, type ModelState } from "../src";

function fixture(splitGap: boolean, start: number, centre: number, annotationCrop?: boolean): ModelState {
  const seed: ModelState = { modelId: "section-tag-obstacle", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_view",
      viewId: "plan",
      name: "Plan",
      viewType: "floor_plan",
      crop: { min: { x: 0, y: 0 }, max: { x: 10000, y: 8000 } },
      props: { level: "Level 1", scale: 100, ...(annotationCrop !== undefined ? { annotationCrop } : {}) },
    },
    {
      type: "create_view",
      viewId: "section",
      name: "Section",
      viewType: "section",
      props: { level: "Level 1", section: { start: { x: start, y: 4000 }, end: { x: 9000, y: 4000 }, direction: 1, depthMm: 1000, splitGap } },
    },
    {
      type: "create_space",
      spaces: [{ spaceId: "space", levelId: "L1", number: "1", name: "Office", outline: [
        { x: centre - 600, y: 3400 }, { x: centre + 600, y: 3400 }, { x: centre + 600, y: 4600 }, { x: centre - 600, y: 4600 },
      ] }],
    },
  ];
  return commands.reduce((model, command) => {
    const res = executeCommand(model, command);
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  }, seed);
}

function place(splitGap: boolean, start = 1000, centre = 5000, annotationCrop?: boolean) {
  const plan = planAutoTags(fixture(splitGap, start, centre, annotationCrop), "plan", { categories: ["space"], idPrefix: "test" });
  expect(plan.skipped).toEqual([]);
  expect(plan.items).toHaveLength(1);
  return plan.items[0]!;
}

describe("automatic labels and printed section cuts", () => {
  it("keeps a tag centred in the unprinted middle of a split cut", () => {
    expect(place(true)).toMatchObject({ at: { x: 5000, y: 4000 } });
    expect(place(true).crosses).toBeUndefined();
  });

  it("still avoids a continuous cut, a split stub, or a split cut that loses an endpoint to clipping", () => {
    expect(place(false).at).not.toEqual({ x: 5000, y: 4000 });
    expect(place(true, 1000, 1700).at).not.toEqual({ x: 1700, y: 4000 });
    expect(place(true, -4000).at).not.toEqual({ x: 5000, y: 4000 });
  });
  it("opens the split gap only when the annotation margin keeps the start visible", () => {
    // An endpoint 5 paper mm outside the model crop is inside the default
    // active annotation margin (6 mm), but not inside a disabled/default crop.
    const centre = { x: 5000, y: 4000 };
    expect(place(true, -500).at).not.toEqual(centre);
    expect(place(true, -500, 5000, false).at).not.toEqual(centre);
    expect(place(true, -500, 5000, true)).toMatchObject({ at: centre });
    expect(place(true, -500, 5000, true).crosses).toBeUndefined();
  });

});
