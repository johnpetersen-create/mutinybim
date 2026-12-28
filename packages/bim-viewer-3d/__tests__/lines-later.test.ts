/**
 * @jest-environment jsdom
 *
 * The lines along a building's edges take longer to work out than all else
 * about drawing it. A building that opens stands first and gets them after.
 */
jest.mock("three", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessFragments());

import type * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import * as featureEdges from "../src/feature-edges";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

installFirstPartyAddOns();

const FLOORS = 30;

/** A round floor, `corners` around, each of its own size. */
function floor(like: BimElement, i: number, corners = 400): Record<string, BimElement> {
  const id = asElementId(`round-${i}`), radius = 2000 + i;
  const outline = Array.from({ length: corners }, (_, k) => ({ x: i * 6000 + radius * Math.cos((k / corners) * 2 * Math.PI), y: radius * Math.sin((k / corners) * 2 * Math.PI) }));
  return { [id]: { ...like, id, outline } as BimElement };
}

/** Enough parts to be drawn in groups, and many floors that are work to outline. */
function building(): { model: ModelState; edited: (i: number) => ModelState } {
  const m = twoLevels("round-floors");
  m.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", size: { thicknessMm: 150 },
    placement: { kind: "area", outline: [{ x: 0, y: -9000 }, { x: 1000, y: -9000 }, { x: 0, y: -8000 }] } });
  const like = m.head.elements[asElementId("floor")];
  if (!like) throw new Error("a floor should be drawn");
  const type = asElementId("post");
  const elements: Record<string, BimElement> = { ...m.head.elements };
  elements[type] = {
    id: type, version: 1, authoredRev: {}, kind: "part_type",
    definition: {
      familyName: "Post", typeName: "A", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "extrusion", profile: [[-60, -40], [60, -40], [60, 40]], z: 0, height: 90 }], symbol: [], tagFields: ["mark"], source: { kind: "authored" },
    },
  } as unknown as BimElement;
  for (let i = 0; i < 4100; i++) {
    const id = asElementId(`p${i}`);
    elements[id] = { id, version: 1, authoredRev: {}, kind: "part", typeId: type, levelId: "L1", partition: { level: "L1" }, position: { x: (i % 64) * 500, y: 5000 + Math.floor(i / 64) * 500 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} } as unknown as BimElement;
  }
  for (let i = 0; i < FLOORS; i++) Object.assign(elements, floor(like, i));
  const model = { ...m.head, elements };
  return { model, edited: (i) => ({ ...model, elements: { ...elements, ...floor({ ...like, version: like.version + 1 }, i, 300) } }) };
}

let page: ReturnType<typeof headlessViewer>, worked: jest.SpyInstance, model: ModelState, edited: ReturnType<typeof building>["edited"];
const groups = () => (page.viewer as unknown as { nativeRoot: THREE.Group }).nativeRoot.children.filter((child): child is SolidBatch => child instanceof SolidBatch);
const bare = () => groups().filter((group) => group.bare).length;

beforeEach(() => {
  // A shape's outline is remembered as long as the shape is, so each test has shapes of its own.
  ({ model, edited } = building());
  worked = jest.spyOn(featureEdges, "cleanEdgesGeometry");
  page = headlessViewer(ModelViewer3D);
});
afterEach(() => { page.dispose(); worked.mockRestore(); });

it("stands before its lines are made, gets them all in the next frames, and has an edit's at once", () => {
  page.viewer.setVisualStyle("shaded_edges");
  page.viewer.setAuthored(model);
  // Its parts come a little at a time too (parts-later.test.ts).
  (page.viewer as unknown as { makeDraws(): void }).makeDraws();
  expect(groups().reduce((sum, { solids }) => sum + solids.length, 0)).toBeGreaterThan(4100 + FLOORS);
  expect(bare()).toBeGreaterThan(0);
  expect(worked.mock.calls.length).toBeLessThan(FLOORS / 2);
  page.pass(10);
  expect(bare()).toBe(0);
  expect(groups().every(({ edges }) => edges !== null)).toBe(true);
  // Every shape once: the floors, the first one, and the post.
  expect(worked.mock.calls.length).toBe(FLOORS + 2);

  page.viewer.setAuthored(edited(3));
  expect(bare()).toBe(0);
  expect(worked.mock.calls.length).toBe(FLOORS + 3);
});

it("keeps on with the squares that stay when an edit comes before all lines are in", () => {
  page.viewer.setVisualStyle("shaded_edges");
  page.viewer.setAuthored(model);
  page.viewer.setAuthored(edited(3));
  page.pass(10);
  expect(bare()).toBe(0);
  expect(groups().every(({ edges }) => edges !== null)).toBe(true);
});

it("makes no lines for a style that shows none, and makes them once one does", () => {
  page.viewer.setVisualStyle("shaded");
  page.viewer.setAuthored(model);
  page.pass(1);
  expect([worked.mock.calls.length, bare()]).toEqual([0, groups().length]);
  page.viewer.setVisualStyle("shaded_edges");
  page.pass(10);
  expect([worked.mock.calls.length, bare()]).toEqual([FLOORS + 2, 0]);
});

it("has every line before the first picture of a video", async () => {
  page.viewer.setVisualStyle("shaded_edges");
  page.viewer.setAuthored(model);
  const inside = page.viewer as unknown as { withFlythroughHost<T>(record: () => Promise<T>): Promise<T> };
  expect(await inside.withFlythroughHost(() => Promise.resolve(bare()))).toBe(0);
});
