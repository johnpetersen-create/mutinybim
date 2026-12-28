/**
 * @jest-environment jsdom
 *
 * The viewer's live plan and the printed plan name a column alike: on a level
 * stored by its name, with the view's tags off, and with the column already
 * tagged on this view or on another one.
 */
jest.mock("three", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessFragments());

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, buildViewScene, sceneToSvg, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

installFirstPartyAddOns();

function building(tagOn: "none" | "plan" | "elsewhere", off: boolean): ModelState {
  const m = new Log({ modelId: "live-plan-key-parity", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  m.ok({ type: "create_element", kind: "column", elementId: "C1", levelId: "L1", classId: "struct.column_steel", placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 203, depthMm: 203, heightMm: 3600 }, values: { "struct.section": "W10X33", mark: "C-7" } });
  for (const viewId of ["plan", "elsewhere"]) m.ok({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop: { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 } }, props: { level: "Level 1", scale: 96, discipline: "structure", ...(off && viewId === "plan" ? { hiddenCategories: ["tags"] } : {}) } });
  if (tagOn !== "none") m.ok({ type: "add_drawing_item", itemId: "tag", ownerId: tagOn, shape: "tag", points: [{ x: 500, y: 500 }], tag: { elementId: "C1", template: "mark", leader: false } });
  return m.head;
}

/** Whether each plan names the column by its section: [live, printed]. */
function named(model: ModelState): [boolean, boolean] {
  const h = headlessViewer(ModelViewer3D);
  h.viewer.setAuthored(model);
  h.viewer.setCategoryView(model.elements["plan" as keyof typeof model.elements] as ViewElement);
  // The live plan draws its words on a 2D canvas, which jsdom lacks: one that takes every call and draws nothing.
  const pen = new Proxy({}, { get: (_t, key) => (key === "measureText" ? () => ({ width: 10 }) : key === "getImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : () => undefined), set: () => true });
  HTMLCanvasElement.prototype.getContext = (() => pen) as unknown as HTMLCanvasElement["getContext"];
  h.viewer.setMode("plan", 1200);
  const live = document.querySelector("canvas")?.dataset.planTexts ?? "";
  h.dispose();
  return [live.includes("W10X33"), sceneToSvg(buildViewScene(model, "plan").scene).includes(">W10X33<")];
}

describe("the live plan keys a column as the printed plan does", () => {
  it("on a level the view stores by its name", () => expect(named(building("none", false))).toEqual([true, true]));
  it("not with the view's tags off", () => expect(named(building("none", true))).toEqual([false, false]));
  it("not where this view already tags it", () => expect(named(building("plan", false))).toEqual([false, false]));
  it("still where only another view tags it", () => expect(named(building("elsewhere", false))).toEqual([true, true]));
});
