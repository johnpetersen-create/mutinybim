/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";

const FPS = 120;

function rig(walls: readonly THREE.Mesh[] = []) {
  const block = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
    mesh.position.set(x, y, z);
    return mesh;
  };
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.y = 1.65;
  const walk = new GameWalkController();
  const floor = block(200, 0.2, 200, 0, -0.1, 0);
  walk.start(camera, null, () => [floor, ...walls]);
  let clock = 1000;
  const key = (type: "keydown" | "keyup", code: string) => {
    const event = new KeyboardEvent(type, { code, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: clock });
    window.dispatchEvent(event);
  };
  /** Runs, and says how far along the floor that went, forward positive. */
  const run = (seconds: number, see?: () => void) => {
    const from = camera.position.z;
    for (let i = 0; i < Math.round(seconds * FPS); i++) { walk.step(1 / FPS); clock += 1000 / FPS; see?.(); }
    return from - camera.position.z;
  };
  const jump = () => { key("keydown", "Space"); key("keyup", "Space"); };
  const airborne = () => walk.pose()?.stance === "air";
  return { camera, walk, key, run, jump, airborne };
}

const { matchMedia } = window;
let last: ReturnType<typeof rig> | null = null;
const start = (walls?: readonly THREE.Mesh[]) => (last = rig(walls));
afterEach(() => { for (const code of ["KeyW", "KeyS", "ShiftLeft", "KeyC", "Space"]) last?.key("keyup", code); last?.walk.stop(); last = null; window.matchMedia = matchMedia; });

it.each(["radio", "tab", "option", "treeitem", "menuitemradio", "menuitemcheckbox"])("leaves Space to a focused %s", role => {
  const { airborne, jump, run } = start();
  const control = document.body.appendChild(document.createElement("div"));
  try {
    control.setAttribute("role", role);
    const icon = control.appendChild(document.createElement("span"));
    expect(icon.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true, cancelable: true }))).toBe(true);
    run(0.1);
    expect(airborne()).toBe(false);
    jump();
    run(0.1);
    expect(airborne()).toBe(true);
  } finally { control.remove(); }
});

it.each(["listbox", "tree", "combobox"])("leaves Space with focus on a %s using an active descendant", role => {
  const { walk, camera, key } = start();
  const control = document.body.appendChild(document.createElement("div"));
  try {
    control.tabIndex = 0;
    control.setAttribute("role", role);
    const item = control.appendChild(document.createElement("div"));
    item.id = "walk-choice";
    item.setAttribute("role", role === "tree" ? "treeitem" : "option");
    control.setAttribute("aria-activedescendant", item.id);
    control.focus();
    walk.ride(camera.rotation.y);
    expect(control.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true, cancelable: true }))).toBe(true);
    expect(walk.steering().brake).toBe(false);
    key("keydown", "Space");
    expect(walk.steering().brake).toBe(true);
    key("keyup", "Space");
    expect(walk.steering().brake).toBe(false);
  } finally { control.remove(); }
});

it("keeps its way through a jump when the keys come up, and stops once it lands", () => {
  const { key, run, jump, airborne } = start();
  key("keydown", "KeyW");
  run(0.6);
  jump();
  run(0.1);
  key("keyup", "KeyW");
  // Nothing in the air stops anyone: 0.4 s at 3.2 m/s.
  expect(run(0.4)).toBeGreaterThan(1.1);
  run(0.3);
  expect(airborne()).toBe(false);
  run(0.3);
  expect(run(0.2)).toBeCloseTo(0, 3);
});

it("carries a sprint over a gap: letting go of Shift in the air doesn't slow it, and pressing it doesn't speed it up", () => {
  const { key, run, jump } = start();
  key("keydown", "KeyW");
  key("keydown", "ShiftLeft");
  run(0.8);
  jump();
  key("keyup", "ShiftLeft");
  expect(run(0.5) / 0.5).toBeGreaterThan(9);
  run(0.8);
  expect(run(0.2) / 0.2).toBeCloseTo(3.2, 1);
  jump();
  key("keydown", "ShiftLeft");
  expect(run(0.5) / 0.5).toBeCloseTo(3.2, 1);
});

it("can still be steered back in the air, only not at once", () => {
  const { key, run, jump } = start();
  key("keydown", "KeyW");
  run(0.6);
  jump();
  key("keyup", "KeyW");
  key("keydown", "KeyS");
  expect(run(0.1)).toBeGreaterThan(0.1);
  run(0.2);
  expect(run(0.2)).toBeLessThan(-0.2);
});

it("comes to rest against a wall it drifts into", () => {
  const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2), new THREE.MeshBasicMaterial());
  wall.position.set(0, 1.5, -3);
  const { camera, key, run, jump } = start([wall]);
  key("keydown", "KeyW");
  run(0.5);
  jump();
  run(0.05);
  key("keyup", "KeyW");
  run(0.6);
  expect(camera.position.z).toBeGreaterThan(-2.9 + 0.3);
  expect(run(0.4)).toBeCloseTo(0, 3);
});

it("bends the knees on landing, deeper from higher, and stands up again without slowing a run", () => {
  const { walk, key, run, jump } = start();
  const eye = () => walk.pose()?.eyeHeight ?? 0;
  const dip = (act: () => void) => { let low = 1.65; act(); run(3, () => { low = Math.min(low, eye()); }); return 1.65 - low; };
  const small = dip(jump);
  expect(small).toBeGreaterThan(0.04);
  expect(small).toBeLessThan(0.08);
  expect(eye()).toBeCloseTo(1.65, 3);
  const big = dip(() => walk.launch(9));
  expect(big).toBeGreaterThan(small * 1.4);
  expect(big).toBeLessThan(0.13);
  key("keydown", "KeyW");
  key("keydown", "ShiftLeft");
  run(0.8);
  jump();
  let slowest = Infinity;
  let from = 0;
  run(0.7);
  for (let i = 0; i < 40; i++) { from = run(1 / FPS); slowest = Math.min(slowest, from * FPS); }
  expect(slowest).toBeGreaterThan(9);
});

it("lands level for someone who asks for less motion", () => {
  const less = Object.assign(Object.create(window.matchMedia("print")) as MediaQueryList, { matches: true });
  window.matchMedia = () => less;
  const { walk, run, jump } = start();
  let low = Infinity;
  jump();
  run(1.5, () => { low = Math.min(low, walk.pose()?.eyeHeight ?? 0); });
  expect(low).toBe(1.65);
});

it("keeps the eyes in range when standing up on the landing step", () => {
  const { walk, run, jump, airborne } = start();
  walk.setEyeHeight(0.15, 0.1);
  walk.setCrouch(true);
  run(2);
  jump();
  run(88 / FPS);
  expect(airborne()).toBe(true);
  expect(walk.pose()?.eyeHeight).toBeCloseTo(0.1, 6);
  walk.setCrouch(false);
  run(1 / FPS);
  expect(airborne()).toBe(false);
  expect(walk.pose()?.eyeHeight).toBeGreaterThanOrEqual(0.1);
});

it.each([0.1, 0.15, 0.4])("bends short knees less, so eyes %s m up stay where a shared walk can carry them", (eyeM) => {
  const { walk, run, jump } = start();
  walk.setEyeHeight(eyeM, eyeM);
  run(2);
  let low = Infinity;
  jump();
  run(1.5, () => { low = Math.min(low, walk.pose()?.eyeHeight ?? 0); });
  walk.launch(9);
  run(3, () => { low = Math.min(low, walk.pose()?.eyeHeight ?? 0); });
  expect(low).toBeGreaterThanOrEqual(0.1 - 1e-9);
});

it("isn't thrown by being moved out of something built around them in mid-air", () => {
  const built: THREE.Mesh[] = [];
  const { camera, walk, run, jump, airborne } = start(built);
  jump();
  run(0.08);
  expect(airborne()).toBe(true);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 6, 0.4), new THREE.MeshBasicMaterial());
  wall.position.set(0, 3, -0.3);
  walk.modelChanging();
  built.push(wall);
  run(1 / FPS);
  const moved = camera.position.clone();
  expect(moved.z).toBeGreaterThan(0.1);
  run(0.5);
  expect(Math.hypot(camera.position.x - moved.x, camera.position.z - moved.z)).toBeLessThan(0.001);
});

it("gives stand interactions the landing before taking a buffered jump, even on a long frame", () => {
  const { walk, run, jump } = start();
  jump();
  run(0.66);
  jump();
  walk.step(0.1);
  // WalkPlay checks the feet once per frame and launches from a bounce pad.
  expect(walk.standingAt()?.y).toBeCloseTo(0);
  expect(walk.launch(9)).toBe(true);
  run(0.4);
  expect(walk.pose()?.y).toBeGreaterThan(2);
});

it("still enters flight on a second tap while a jump is buffered", () => {
  const { walk, run, jump, airborne } = start();
  jump();
  run(0.66);
  jump();
  run(0.04);
  jump();
  const hover = walk.pose()?.y;
  run(1);
  expect(airborne()).toBe(true);
  expect(walk.pose()?.y).toBe(hover);
  jump();
  run(0.04);
  jump();
  run(0.3);
  expect(airborne()).toBe(false);
});

it("forgets a buffered jump when the window loses focus", () => {
  const { jump, run, airborne } = start();
  jump();
  run(0.66);
  jump();
  window.dispatchEvent(new Event("blur"));
  run(0.3);
  expect(airborne()).toBe(false);
});

it("takes a jump pressed just before landing, and forgets one pressed too early", () => {
  const { run, jump, airborne } = start();
  jump();
  // 0.73 s in the air.
  run(0.66);
  expect(airborne()).toBe(true);
  jump();
  run(0.3);
  expect(airborne()).toBe(true);
  run(1);
  expect(airborne()).toBe(false);
  jump();
  run(0.45);
  jump();
  run(0.5);
  expect(airborne()).toBe(false);
});
