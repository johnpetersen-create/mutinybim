/**
 * A saved game and an ordinary door in the real viewer's own wiring: the lock
 * holds on the door, opening it sets a rule off, and starting over shuts it.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, executeCommand, UsableIndex, walkGameSchema, withUpgradePolicy, type ModelState, type UseEvent } from "@permitzip/bim-kernel";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { WalkAvatars } from "../src/walk-avatars";
import { WalkEffects } from "../src/walk-effects";
import type { WalkGameView } from "../src/walk-game";
import { WalkPlay } from "../src/walk-play";

const model = (() => {
  let state: ModelState = { modelId: "game-door", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 100, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
    { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1000, side: 1, mark: "D-1", size: { widthMm: 900, heightMm: 2100 } },
  ] as const) {
    const result = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.model;
  }
  return state;
})();

const game = walkGameSchema.parse({
  version: 1, title: "Way out",
  bindings: { levels: { floor: "L1" }, parts: { door: "d" }, places: { start: { level: "floor", x: 1000, y: -1200, turnDeg: 90 } } },
  roles: [{ id: "me", name: "Me", start: "start" }],
  counters: [{ id: "keys", label: "Keys" }],
  locks: [{ part: "door", if: [{ kind: "counter", counter: "keys", atLeast: 1 }], say: "Wait for the key" }],
  rules: [
    { id: "key", when: [{ kind: "timer", seconds: 2 }], do: [{ kind: "count", counter: "keys", by: 1 }] },
    { id: "out", when: [{ kind: "state", part: "door", interaction: "door", state: "Open" }], do: [{ kind: "count", counter: "score", by: 5 }] },
  ],
});

function rig(readNow = true) {
  const el = model.elements[asElementId("d")];
  if (!el) throw new Error("no door");
  const viewer = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const useListeners = new Set<(event: UseEvent) => void>();
  const usables = new UsableIndex();
  usables.read(model.elements);
  const perspective = new THREE.PerspectiveCamera(60, 1.6, 0.01, 100);
  const floor = new THREE.Mesh(new THREE.BoxGeometry(40, 0.1, 40), new THREE.MeshBasicMaterial());
  floor.position.y = -0.05;
  floor.updateMatrixWorld(true);
  const gameWalk = new GameWalkController();
  gameWalk.start(perspective, null, () => [floor]);
  const walkPlayHost = {
    part: () => null, partIds: () => [], partIdOf: () => null, solids: () => [], mesh: () => new THREE.Mesh(), hide: () => [], settled: () => {},
    usesOf: (id: string) => usables.usesOf(id), usableIds: () => usables.ids(), near: () => false,
    move: (id: string, values: Parameters<NonNullable<ModelViewer3D["walkUse"]>["move"]>[1]) => { viewer["walkUse"]?.move(id, values); },
    used: (event: UseEvent) => { for (const tell of useListeners) tell(event); },
  };
  const restored = jest.fn();
  const scene = new THREE.Scene();
  Object.assign(viewer, {
    scene, perspective, renderer: { domElement: document.createElement("canvas") }, gameWalkOn: true, walkProfile: { eyeHeightMm: 1700 }, gameWalk, gameRun: null,
    avatars: new WalkAvatars({ definition: () => null, types: () => [], meshes: () => [], skins: () => [], material: () => new THREE.MeshBasicMaterial() }),
    walkPlayHost, walkPlay: new WalkPlay(walkPlayHost), usables, useListeners, walkEffects: new WalkEffects({ changed: () => {}, linked: () => {}, near: () => [], nameOf: (id) => id }), lastAuthored: { view: model },
    solidsById: new Map([["d", elementSolids(el, DEFAULT_ELEVATIONS, model)]]), nativeEntriesByElement: new Map([["d", [{ object: { visible: true } }]]]), instanceSlotsByElement: new Map(),
    takeOverDrawing: () => ({ door: { step() {} }, restore: restored }),
  });
  const hints: string[] = [];
  const views: (WalkGameView | null)[] = [];
  const stopUse = viewer.startWalkUse((hint) => hints.push(hint));
  // The real viewer advances link discovery in its frame loop.
  const finishReading = () => viewer["walkEffects"].step(() => true);
  if (readNow) finishReading();
  const controls = viewer.startWalkGame(game, (view) => views.push(view));
  if (!controls || !stopUse) throw new Error("the walk should be on");
  const tick = (seconds: number) => {
    for (let t = 0; t < seconds - 1e-9; t += 0.05) {
      viewer["walkPlay"].step(0.05, gameWalk, perspective);
      viewer["walkUse"]?.step(0.05);
      viewer["gameRun"]?.step(gameWalk.pose(), perspective, 0.05);
    }
  };
  const press = () => { window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" })); tick(0.2); };
  return { viewer, controls, finishReading, hints, tick, press, restored, useListeners, score: () => views.at(-1)?.status.score, said: () => views.at(-1)?.said.map((s) => s.text), door: () => viewer["walkPlay"].play.stateOf("d", "door"), done: () => { controls.dispose(); stopUse(); gameWalk.stop(); } };
}

it("locks an ordinary door, hears it open, and shuts it when the game starts over", () => {
  const { controls, hints, tick, press, restored, useListeners, score, said, door, done } = rig();
  try {
    controls.begin("me");
    tick(0.2);
    expect(hints.at(-1)).toBe("Locked · D-1");
    press();
    expect([door(), said()]).toEqual(["Closed", ["Wait for the key"]]);
    tick(2);
    expect(hints.at(-1)).toMatch(/^Open door/);
    press();
    expect([door(), score(), restored.mock.calls.length]).toEqual(["Open", 5, 0]);
    tick(1.5);

    controls.begin("me");
    expect([door(), score(), restored.mock.calls.length]).toEqual(["Closed", 0, 1]);
    tick(0.2);
    expect(hints.at(-1)).toBe("Locked · D-1");
    tick(2);
    press();
    expect([door(), score()]).toEqual(["Open", 5]);
  } finally {
    done();
  }
  expect(useListeners.size).toBe(0);
});

it("waits for wiring before starting a round", () => {
  const { controls, tick, score, finishReading, done } = rig(false);
  try {
    controls.begin("me");
    tick(0.2);
    expect(score()).toBeUndefined();
    finishReading();
    tick(0.2);
    expect(score()).toBe(0);
  } finally { done(); }
});

it("cancels a pending start on exit while reading links", () => {
  const { controls, tick, score, finishReading, done } = rig(false);
  try {
    controls.begin(null);
    tick(0.2);
    expect(score()).toBeUndefined();
    controls.end();
    finishReading();
    tick(0.2);
    expect(score()).toBeUndefined();
  } finally { done(); }
});
