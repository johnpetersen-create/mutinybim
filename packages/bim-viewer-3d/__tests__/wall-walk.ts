/** Someone who stands by walls in the whole viewer, with no graphics card. The test file mocks three and Fragments as `headless-viewer.ts` says. */
import * as THREE from "three";
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { ModelViewer3D } from "../src/viewer";
import type { WallTouch, WristText } from "../src/walk-wrist";
import { headlessViewer } from "./headless-viewer";

type Plan = readonly [x: number, y: number];
type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const point = ([x, y]: Plan) => ({ x, y });
export const wall = (elementId: string, start: Plan, end: Plan, thicknessMm: number): Command =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: point(start), end: point(end) }, size: { thicknessMm, heightMm: 2700 } });
export const thick = (id: string, thicknessMm: number): Command => ({ type: "set_element_thickness", elementIds: [id], thicknessMm });
const SITE: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [[-10_000, -10_000], [10_000, -10_000], [10_000, 10_000], [-10_000, 10_000]].map(([x, y]) => ({ x, y })) }, size: { thicknessMm: 150 } },
];

const open = new Set<() => void>();
/** After each test. */
export function leave(): void {
  for (const close of open) close();
  open.clear();
}

/** Someone at `at`, looking level toward `to`. */
export function walkIn(at: Plan, to: Plan, unitSystem: UnitSystem, ...built: readonly Command[]) {
  let model: ModelState = { modelId: "wrist", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
  let n = 0;
  const run = (commands: readonly Command[]) => {
    for (const command of commands) {
      const request = { idempotencyKey: `edit-${++n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
      const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-24T00:00:00.000Z", []));
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      model = done.model;
    }
  };
  run([...SITE, ...built]);
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  open.add(dispose);
  viewer.setAuthored(model);
  const scene = ([x, y]: Plan) => ({ x: x / 1000, y: 0, z: -y / 1000 });
  viewer.dropIntoGameWalk(scene(at), scene(to));
  viewer.startWalkUse(() => {});
  const heard: (WallTouch | null)[] = [];
  viewer.onWallTouch((touch) => heard.push(touch));
  const inside = viewer as unknown as {
    walkUse: { wrist: { text: WristText | null }; hands: { hands: readonly { busy(): boolean }[] } };
    gameWalk: { pose(): { readonly x: number; readonly z: number; readonly yaw: number; readonly pitch: number }; adopt(pose: object): void };
    ghostRoot: THREE.Group;
    renderer: { domElement: HTMLCanvasElement };
  };
  pass(1);
  return {
    viewer, pass, heard,
    text: () => inside.walkUse.wrist.text,
    /** Which hands are on something: left, right. */
    hands: () => inside.walkUse.hands.hands.map((hand) => hand.busy()),
    canvas: inside.renderer.domElement,
    /** The box round what is only tried, in plan millimeters. Null for nothing. */
    tried: () => {
      const { min, max } = new THREE.Box3().setFromObject(inside.ghostRoot);
      return min.z > max.z ? null : { from: -max.z * 1000, to: -min.z * 1000 };
    },
    ghosts: () => inside.ghostRoot.children.length,
    stand: (next: Plan, seconds = 1) => { inside.gameWalk.adopt({ ...inside.gameWalk.pose(), x: next[0] / 1000, z: -next[1] / 1000 }); pass(seconds); },
    /** Where they stand, in plan. */
    at: () => { const { x, z } = inside.gameWalk.pose(); return { x: x * 1000, y: -z * 1000 }; },
    head: () => { const { yaw, pitch } = inside.gameWalk.pose(); return [yaw, pitch]; },
    walk: (code: string, seconds: number) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code }));
      pass(seconds);
      window.dispatchEvent(new KeyboardEvent("keyup", { code }));
    },
    turn: (yaw: number) => { inside.gameWalk.adopt({ ...inside.gameWalk.pose(), yaw }); pass(1); },
    edit: (...commands: readonly Command[]) => { run(commands); viewer.setAuthored(model); pass(0.05); },
  };
}

/** Its near face is 650 mm off from the origin, and the walker looks at it square. */
export const AHEAD = wall("w", [-3000, 712], [3000, 712], 124);
