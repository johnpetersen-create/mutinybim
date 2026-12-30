/**
 * Synthetic end-to-end Walk test: toggling Show hands hides ONLY the first-person
 * hand meshes while real door opening/closing, doorway passage/collision, wall
 * touch readout, and interaction feedback continue to work identically without
 * mutating authored model state or revision.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";
import { madeHands } from "./made-hands";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

installFirstPartyAddOns();
beforeAll(() => { madeHands(); });

type Command = { readonly type: string } & Readonly<Record<string, unknown>>;

function buildDoorModel(): ModelState {
  let model: ModelState = {
    modelId: "walk-show-hands-synthetic",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
  const commands: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_element", elementId: "floor", levelId: "L1", kind: "slab",
      placement: { kind: "area", outline: [[-6000, -6000], [6000, -6000], [6000, 6000], [-6000, 6000]].map(([x, y]) => ({ x, y })) },
      size: { thicknessMm: 150 },
    },
    {
      type: "create_element", elementId: "wall-1", levelId: "L1", kind: "wall",
      placement: { kind: "line", start: { x: -4000, y: 0 }, end: { x: 4000, y: 0 } },
      size: { thicknessMm: 200, heightMm: 3000 },
    },
    {
      type: "create_hosted", elementId: "door-1", kind: "opening", openingType: "door", mark: "101",
      hostId: "wall-1", s: 4000, side: 1, size: { widthMm: 1000, heightMm: 2100 },
      values: { "architecture.door_operation": "SINGLE_SWING_LEFT" },
    },
  ];
  let n = 0;
  for (const command of commands) {
    const request = {
      idempotencyKey: `door-fixture-${++n}`,
      baseRevision: model.revision,
      actor: { id: "agent:test", name: "Test", kind: "agent" },
      command,
    } as unknown as Parameters<typeof planCommit>[2];
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-30T00:00:00.000Z", []));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  return model;
}

interface ViewerProbe {
  peopleInFrame(on: boolean, skipRestingHands?: boolean): void;
  walkUse?: {
    hands: { group: THREE.Group; isShown(): boolean; busy(): boolean };
    pending?: { readonly id: string; readonly kind: string; readonly value: number; readonly seq: number };
  };
  gameWalk: {
    pose(): { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number; readonly pitch: number };
    adopt(pose: { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number; readonly pitch: number }): void;
  };
  lastAuthored?: { readonly view: ModelState };
}

test("opening and closing a real door works identically with Show hands ON and OFF, without changing authored model state", async () => {
  const model = buildDoorModel();
  const initialRevision = model.revision;
  const initialDoorSnapshot = JSON.stringify(model.elements["door-1"]);
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  const probe = viewer as unknown as ViewerProbe;
  const hints: Array<{ text: string; usable: boolean }> = [];
  const changes: boolean[] = [];
  const offChange = viewer.onWalkShowHandsChange((shown) => changes.push(shown));
  try {
    viewer.setAuthored(model);
    // Stand 1.3 m in front of the door (door is at x=0, z=0 in scene coords) facing straight at it.
    viewer.dropIntoGameWalk({ x: 0, y: 0, z: 1.3 }, { x: 0, y: 0, z: -2 });
    const stopUse = viewer.startWalkUse((text, usable) => hints.push({ text, usable }), "walker-1");
    pass(0.25);
    // Flush the mocked async shader warm-up promise.
    await Promise.resolve();
    pass(0.05);

    const handsVisibility = () => {
      probe.peopleInFrame(true);
      const group = probe.walkUse?.hands.group;
      const mesh = group?.children[0];
      const result = { group: Boolean(group?.visible), mesh: Boolean(mesh?.visible) };
      probe.peopleInFrame(false);
      return result;
    };

    const walkForward = (seconds: number) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      pass(seconds);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    };

    const exerciseDoor = (expectedHandsVisible: boolean) => {
      // Position back in front of the closed door facing -Z.
      const pose = probe.gameWalk.pose();
      probe.gameWalk.adopt({ ...pose, x: 0, y: 0, z: 1.3, yaw: 0, pitch: 0 });
      pass(0.2);

      expect(handsVisibility()).toEqual({ group: expectedHandsVisible, mesh: expectedHandsVisible });
      expect(hints.at(-1)).toMatchObject({ usable: true });
      expect(hints.at(-1)?.text).toMatch(/Open/i);

      // Closed door blocks walking through the doorway (z stays > 0).
      walkForward(0.5);
      expect(probe.gameWalk.pose().z).toBeGreaterThan(0);

      // Step back to reach and press E to open the door.
      probe.gameWalk.adopt({ ...probe.gameWalk.pose(), x: 0, y: 0, z: 1.2, yaw: 0, pitch: 0 });
      pass(0.2);
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
      expect(probe.walkUse?.pending).toMatchObject({ id: "door-1", kind: "door", value: 1 });
      // Even mid-reach while the hand is busy, visibility must follow Show hands.
      expect(probe.walkUse?.hands.busy()).toBe(true);
      expect(handsVisibility()).toEqual({ group: expectedHandsVisible, mesh: expectedHandsVisible });

      // Let the door swing fully open.
      pass(1.2);
      expect(hints.at(-1)).toMatchObject({ usable: true });
      expect(hints.at(-1)?.text).toMatch(/Close/i);

      // Now walk straight through the open doorway (z crosses past 0 into the room).
      walkForward(0.8);
      expect(probe.gameWalk.pose().z).toBeLessThan(-0.2);

      // Return to the front and close the door.
      probe.gameWalk.adopt({ ...probe.gameWalk.pose(), x: 0, y: 0, z: 1.2, yaw: 0, pitch: 0 });
      pass(0.2);
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
      expect(probe.walkUse?.pending).toMatchObject({ id: "door-1", kind: "door", value: 0 });
      pass(1.2);
      expect(hints.at(-1)).toMatchObject({ usable: true });
      expect(hints.at(-1)?.text).toMatch(/Open/i);
    };

    // 1. Default: Show hands ON.
    expect(viewer.walkShowHands()).toBe(true);
    exerciseDoor(true);

    // 2. Toggle Show hands OFF: hands disappear, door & collision work identically.
    viewer.setWalkShowHands(false);
    expect(viewer.walkShowHands()).toBe(false);
    expect(changes).toEqual([false]);
    exerciseDoor(false);

    // Wall touch readout still works with Show hands OFF while the hand mesh stays hidden.
    probe.gameWalk.adopt({ ...probe.gameWalk.pose(), x: 2.0, y: 0, z: 0.75, yaw: 0, pitch: 0 });
    pass(0.8);
    expect(viewer.touchedWall()).toMatchObject({ wallId: "wall-1", thicknessMm: 200 });
    expect(handsVisibility()).toEqual({ group: false, mesh: false });

    // Preference survives exiting and re-entering Walk.
    stopUse?.();
    viewer.setGameWalk(false);
    viewer.dropIntoGameWalk({ x: 0, y: 0, z: 1.3 }, { x: 0, y: 0, z: -2 });
    const stopAgain = viewer.startWalkUse((text, usable) => hints.push({ text, usable }), "walker-1");
    pass(0.25);
    await Promise.resolve();
    pass(0.05);
    expect(viewer.walkShowHands()).toBe(false);
    expect(handsVisibility()).toEqual({ group: false, mesh: false });

    // 3. Toggle Show hands back ON: hands immediately reappear cleanly.
    viewer.setWalkShowHands(true);
    expect(viewer.walkShowHands()).toBe(true);
    expect(changes).toEqual([false, true]);
    expect(handsVisibility()).toEqual({ group: true, mesh: true });

    // Authored model state and revision are completely untouched.
    expect(probe.lastAuthored?.view.revision).toBe(initialRevision);
    expect(JSON.stringify(probe.lastAuthored?.view.elements["door-1"])).toBe(initialDoorSnapshot);
    stopAgain?.();
  } finally {
    offChange();
    dispose();
  }
});

test("headless Object.create(ModelViewer3D.prototype) safely handles walkShowHands methods", () => {
  const bare = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  expect(bare.walkShowHands()).toBe(true);
  const seen: boolean[] = [];
  const off = bare.onWalkShowHandsChange((shown) => seen.push(shown));
  bare.setWalkShowHands(false);
  expect(bare.walkShowHands()).toBe(false);
  bare.setWalkShowHands(false); // No-op on repeat.
  bare.setWalkShowHands(true);
  expect(bare.walkShowHands()).toBe(true);
  expect(seen).toEqual([false, true]);
  off();
  bare.setWalkShowHands(false);
  expect(seen).toEqual([false, true]);
});
