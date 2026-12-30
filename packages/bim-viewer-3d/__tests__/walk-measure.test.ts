/** @jest-environment jsdom */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

installFirstPartyAddOns();

function room(options: { withPipe?: boolean; fitted?: boolean } = {}) {
  const model = twoLevels("walk-measure");
  const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 5000 }, { x: 0, y: 5000 }];
  model.ok({
    type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", size: { thicknessMm: 150 },
    placement: { kind: "area", outline },
  });
  model.ok({
    type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 4000, y: 3000 } },
  });
  if (options.withPipe) model.ok({
    type: "route_run", idPrefix: "pipe", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" },
    elevationMm: 1650, system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 500, y: 3000 }, { x: 3500, y: 3000 }],
  });
  if (options.fitted) {
    model.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "wall", s: 2000, side: 1,
      size: { widthMm: 1200, heightMm: 1500 }, values: { "opening.sill_mm": 900 } });
    model.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "ceiling", levelId: "L1", outline, heightMm: 2700 }] });
    model.ok({ type: "create_element", elementId: "deck", levelId: "L2", kind: "slab", classId: "struct.roof_deck",
      placement: { kind: "area", outline }, size: { thicknessMm: 50 } });
  }
  return model.head;
}

it("picks the glazing, floor, ceiling and the underside of the deck above the open ceiling", () => {
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  try {
    viewer.setAuthored(room({ fitted: true }));
    viewer.dropIntoGameWalk({ x: 2, y: 0, z: -1 }, { x: 2, y: 0, z: -3 });
    pass(0.3);
    const walk = viewer["gameWalk"];
    const pose = walk.pose();
    if (!pose) throw new Error("Expected an active walk.");
    const look = (x: number, pitch: number) => {
      walk.adopt({ ...pose, x, pitch });
      pass(0.1);
      const point = viewer.walkMeasurePoint();
      if (!point) throw new Error("No surface under the aim.");
      return point;
    };
    const left = look(1.6, 0), right = look(2.4, 0);
    expect(viewer.walkPlace()?.elementId).toBe("window");
    expect(left.y).toBeCloseTo(right.y);
    expect(right.x - left.x).toBeCloseTo(800);
    const floor = look(2, -1.3), ceiling = look(2, 1.3);
    expect(floor.z).toBeCloseTo(0);
    expect(ceiling.z - floor.z).toBeCloseTo(2700);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit3" }));
    pass(0.3);
    expect(viewer.walkMeasurePoint()?.z).toBeCloseTo(3950);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Digit3" }));
  } finally {
    dispose();
  }
});

it("measures the nearest transformed linked face and skips it when clipped", () => {
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  try {
    viewer.setAuthored(room());
    const linked = new THREE.Group();
    linked.position.set(2, 1.65, -2);
    linked.rotation.y = Math.PI / 2;
    linked.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 1, 2)));
    viewer["referenceRoot"].add(linked);
    linked.updateMatrixWorld(true);
    viewer.dropIntoGameWalk({ x: 2, y: 0, z: -1 }, { x: 2, y: 0, z: -3 });
    pass(0.3);
    expect(viewer.walkMeasurePoint()?.y).toBeCloseTo(1900);
    viewer.setPlanCrop({ min: { x: 0, y: 2300 }, max: { x: 4000, y: 5000 } });
    expect(viewer.walkMeasurePoint()?.y).toBeCloseTo(2900);
  } finally {
    dispose();
  }
});

it.each([false, true])("measures the visible face in model mm, including inside a wall (pipe present: %s)", (withPipe) => {
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  try {
    viewer.setAuthored(room({ withPipe }));
    expect(viewer.walkMeasurePoint()).toBeNull();
    viewer.dropIntoGameWalk({ x: 2, y: 0, z: -1 }, { x: 2, y: 0, z: -3 });
    pass(0.3);
    const near = viewer.walkMeasurePoint();
    expect(near).toEqual({ x: expect.closeTo(2000), y: expect.closeTo(2900), z: expect.closeTo(1650) });
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit3" }));
    pass(0.3);
    // The pipe is in front of the cut's back face. Without it we can measure the entire 200 mm thickness.
    const inside = viewer.walkMeasurePoint();
    if (withPipe) {
      expect(inside?.y).toBeGreaterThan(2960);
      expect(inside?.y).toBeLessThan(2990);
    } else expect(inside?.y).toBeCloseTo(3100);
    // Aiming and collision still meet the whole wall.
    expect(viewer.walkPlace()?.toward).toEqual(near);
    viewer.setPlanCrop({ min: { x: 0, y: 3200 }, max: { x: 4000, y: 5000 } });
    expect(viewer.walkMeasurePoint()).toBeNull();
    viewer.setPlanCrop(null);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Digit3" }));
    pass(0.1);
    expect(viewer.walkMeasurePoint()).toEqual(near);
    viewer.setGameWalk(false);
    expect(viewer.walkMeasurePoint()).toBeNull();
  } finally {
    dispose();
  }
});
