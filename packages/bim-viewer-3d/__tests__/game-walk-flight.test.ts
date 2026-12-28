/** @mutinybim-bare-kernel Local viewer input and collision geometry. */
import * as THREE from "three";
import { DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";

function slab(top: number, depth = 0.05) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(12, depth, 12), new THREE.MeshBasicMaterial());
  mesh.position.y = top - depth / 2;
  return mesh;
}

function rig(extra: THREE.Mesh[] = []) {
  const camera = new THREE.PerspectiveCamera();
  camera.position.y = 1.65;
  const walk = new GameWalkController();
  const floor = slab(0);
  const change = jest.fn();
  const canvas = document.createElement("canvas");
  walk.start(camera, canvas, () => [floor, ...extra], undefined, undefined, undefined, change);
  const look = (dy: number) => {
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientY: dy }));
    document.dispatchEvent(new MouseEvent("mouseup"));
  };
  const tick = (n = 1) => { for (let i = 0; i < n; i++) walk.step(0.1); };
  const y = () => walk.pose()?.y;
  return { camera, walk, change, tick, y, look };
}

function key(code: string, type = "keydown", at = 1, repeat = false, target: EventTarget = window) {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, repeat });
  Object.defineProperty(event, "timeStamp", { value: at });
  target.dispatchEvent(event);
  return event;
}

function doubleTap(at = 1) {
  key("Space", "keydown", at);
  key("Space", "keyup", at + 40);
  key("Space", "keydown", at + 120);
}

it("jumps once on the floor, publishes airborne feet, and lands through a held Space", () => {
  const { camera, walk, change, tick, y } = rig();
  try {
    expect(key("Space").defaultPrevented).toBe(true);
    tick(2);
    expect(y()).toBeGreaterThan(0.4);
    expect(camera.position.y - 1.65).toBeCloseTo(y() ?? -1);
    key("Space", "keydown", 160, true);
    tick(12);
    expect(y()).toBeCloseTo(0);
    expect(change).not.toHaveBeenCalled();
  } finally { walk.stop(); }
});

it("flies, hovers, descends with Q and returns to gravity", () => {
  const { walk, change, tick, y } = rig();
  try {
    doubleTap();
    tick(8);
    key("Space", "keyup");
    const high = y();
    tick(4);
    expect(y()).toBe(high);
    expect(high).toBeGreaterThan(2);
    key("KeyQ");
    tick();
    expect(y()).toBeCloseTo(2.24);
    key("KeyQ", "keyup");
    doubleTap(1200);
    tick(12);
    expect(y()).toBeCloseTo(0);
    expect(change.mock.calls).toEqual([[true], [false]]);
  } finally { walk.stop(); }
});

it("rises with E in flight only, hovers on release, and E with Q cancels", () => {
  const { walk, tick, y } = rig();
  try {
    expect(key("KeyE").defaultPrevented).toBe(false);
    tick(3);
    expect(y()).toBeCloseTo(0);
    key("KeyE", "keyup");
    doubleTap();
    key("Space", "keyup");
    tick(2);
    const low = y() ?? 0;
    expect(key("KeyE").defaultPrevented).toBe(true);
    tick(5);
    const high = y() ?? 0;
    expect(high).toBeGreaterThan(low + 1);
    // Space with it is no faster.
    key("Space", "keydown", 5000);
    const from = y() ?? 0;
    tick();
    expect((y() ?? 0) - from).toBeCloseTo(0.32);
    key("Space", "keyup");
    key("KeyQ");
    const held = y();
    tick(3);
    expect(y()).toBe(held);
    key("KeyE", "keyup");
    tick(3);
    expect(y()).toBeLessThan(high);
    key("KeyQ", "keyup");
    const rest = y();
    tick(3);
    expect(y()).toBe(rest);
  } finally { walk.stop(); }
});

it("leaves E to what is offered in reach, and holding it on doesn't then start to rise", () => {
  const { walk, tick, y } = rig();
  let offered = true;
  walk.setUseKeyTaken(() => offered);
  try {
    doubleTap();
    key("Space", "keyup");
    tick(2);
    const height = y();
    expect(key("KeyE").defaultPrevented).toBe(false);
    offered = false;
    expect(key("KeyE", "keydown", 2, true).defaultPrevented).toBe(false);
    tick(3);
    expect(y()).toBe(height);
    key("KeyE", "keyup");
    // Rising past something that is offered goes on rising.
    key("KeyE");
    offered = true;
    expect(key("KeyE", "keydown", 3, true).defaultPrevented).toBe(true);
    tick(3);
    expect(y()).toBeGreaterThan((height ?? 0) + 0.5);
  } finally { walk.stop(); }
});

it("flies three times as fast with Shift held, level, up and down, and Shift alone hovers", () => {
  const { camera, walk, tick, y } = rig();
  try {
    doubleTap();
    tick(20);
    key("Space", "keyup");
    const high = y() ?? 0;
    let now = 1000;
    const flown = (code: string, fast: boolean, axis: "y" | "z") => {
      if (fast) key("ShiftLeft");
      key(code, "keydown", (now += 1000));
      tick(8);
      const from = camera.position[axis];
      tick(4);
      const far = Math.abs(camera.position[axis] - from);
      key(code, "keyup");
      if (fast) key("ShiftLeft", "keyup");
      tick(8);
      return far;
    };
    key("ShiftLeft");
    tick(5);
    expect(y()).toBe(high);
    key("ShiftLeft", "keyup");
    expect(flown("KeyW", true, "z") / flown("KeyW", false, "z")).toBeCloseTo(3, 1);
    // Up first, so there is height to come down through.
    expect(flown("Space", true, "y") / flown("Space", false, "y")).toBeCloseTo(3, 1);
    expect(flown("KeyQ", true, "y")).toBeGreaterThan(3.5);
  } finally { walk.stop(); }
});

it("steers flight up and down as the camera pitches with W held", () => {
  const { camera, walk, tick, look, y } = rig();
  try {
    doubleTap();
    tick(4);
    key("Space", "keyup");
    key("KeyW");
    tick(3);
    const level = camera.position.clone();
    look(-350);
    tick(5);
    const high = camera.position.clone();
    expect(high.y).toBeGreaterThan(level.y + 0.5);
    expect(high.z).toBeLessThan(level.z - 0.5);
    expect(y()).toBeCloseTo(high.y - 1.65);
    look(700);
    tick(5);
    expect(camera.position.y).toBeLessThan(high.y - 0.5);
    expect(camera.position.z).toBeLessThan(high.z - 0.5);
    expect(y()).toBeCloseTo(camera.position.y - 1.65);
  } finally { walk.stop(); }
});

it.each([["KeyW", "ShiftLeft"], ["KeyW", "ShiftRight"]])("boosts %s along the gaze and hovers when movement stops", (forward, shift) => {
  const { camera, walk, tick, look } = rig();
  try {
    doubleTap();
    key("Space", "keyup");
    look(-220);
    key(forward);
    tick(8);
    const slow = camera.position.clone();
    tick();
    expect(camera.position.distanceTo(slow)).toBeCloseTo(0.32);
    key(shift);
    tick(6);
    const fast = camera.position.clone();
    tick();
    const advance = camera.position.clone().sub(fast);
    expect(advance.length()).toBeCloseTo(DEFAULT_GAME_WALK_CONFIG.sprintSpeedMps * 0.1);
    expect(advance.normalize().dot(camera.getWorldDirection(new THREE.Vector3()))).toBeCloseTo(1);
    key(forward, "keyup");
    const altitude = camera.position.y;
    tick(4);
    expect(camera.position.y).toBeCloseTo(altitude);
    key(shift, "keyup");
    key(forward);
    tick(6);
    const normal = camera.position.clone();
    tick();
    expect(camera.position.distanceTo(normal)).toBeCloseTo(0.32);
  } finally { walk.stop(); }
});

it("keeps walking and strafing level while reverse flight backs away from a downward gaze", () => {
  const { camera, walk, tick, look } = rig();
  try {
    look(-350);
    key("KeyW");
    tick(5);
    expect(camera.position.y).toBeCloseTo(1.65);
    expect(camera.position.z).toBeLessThan(-1);
    key("KeyW", "keyup");
    look(700);
    doubleTap();
    tick(4);
    key("Space", "keyup");
    const level = camera.position.y;
    key("KeyD");
    tick(5);
    expect(camera.position.x).toBeGreaterThan(1);
    expect(camera.position.y).toBeCloseTo(level);
    key("KeyD", "keyup");
    const before = camera.position.z;
    key("KeyS");
    tick(5);
    expect(camera.position.z).toBeGreaterThan(before + 0.5);
    expect(camera.position.y).toBeGreaterThan(level + 0.5);
  } finally { walk.stop(); }
});

it("sweeps against thin ceilings, walls and an elevated floor at maximum pace", () => {
  const wall = new THREE.Mesh(new THREE.BoxGeometry(5, 6, 0.02), new THREE.MeshBasicMaterial());
  wall.position.set(0, 4, -1);
  const { camera, walk, tick, y } = rig([slab(3, 0.02), slab(5.6, 0.02), wall]);
  try {
    camera.position.y = 4.65;
    walk.resetFromCamera();
    walk.setSpeedScale(10);
    doubleTap();
    key("KeyW");
    tick(3);
    expect(camera.position.z).toBeGreaterThan(-1);
    expect(camera.position.y).toBeLessThan(5.58);
    expect(y()).toBeGreaterThan(3.5);
    key("Space", "keyup");
    key("KeyQ");
    tick(3);
    expect(y()).toBeCloseTo(3);
  } finally { walk.stop(); }
});

it("ignores controls and delayed taps, clears holds and double taps on blur, and resets on teleport and exit", () => {
  const { walk, change, tick, y } = rig();
  try {
    for (const tag of ["input", "button", "textarea", "select"]) {
      const target = document.body.appendChild(document.createElement(tag));
      expect(key("Space", "keydown", 1, false, target).defaultPrevented).toBe(false);
      if (tag === "button") {
        expect(key("KeyW", "keydown", 1, false, target).defaultPrevented).toBe(true);
        key("KeyW", "keyup");
      }
      target.remove();
    }
    tick();
    expect(y()).toBeCloseTo(0);
    key("Space");
    key("Space", "keyup");
    key("Space", "keydown", 500);
    window.dispatchEvent(new Event("blur"));
    key("Space", "keydown", 600);
    expect(change).not.toHaveBeenCalled();
    key("Space", "keyup");
    doubleTap(1000);
    tick();
    window.dispatchEvent(new Event("blur"));
    const height = y();
    tick();
    expect(y()).toBe(height);
    walk.resetFromCamera();
    expect(y()).toBeCloseTo(0);
    doubleTap(1500);
    walk.stop();
    expect(change.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(key("Space").defaultPrevented).toBe(false);
  } finally { walk.stop(); }
});

it("keeps the head below a low ceiling when standing up during a hover", () => {
  const underside = 2.48;
  const { walk, camera, tick, y } = rig([slab(2.5, 0.02)]);
  try {
    walk.setCrouch(true);
    tick(8);
    doubleTap();
    tick(6);
    key("Space", "keyup");
    const feet = y();
    expect(feet).toBeCloseTo(1.21, 2);
    expect(camera.position.y).toBeCloseTo(underside - 0.12, 2);
    walk.setCrouch(false);
    tick(6);
    expect(camera.position.y).toBeLessThanOrEqual(underside - 0.12 + 0.001);
    // Once there is headroom the requested standing height is possible again.
    key("KeyQ");
    tick(3);
    key("KeyQ", "keyup");
    tick(6);
    expect(camera.position.y - (y() ?? -1)).toBeCloseTo(1.65, 2);
  } finally { walk.stop(); }
});

it("sweeps the actual diagonal head path past a shallow overhang at maximum flight speed", () => {
  const lip = new THREE.Mesh(new THREE.BoxGeometry(2, 0.02, 0.16), new THREE.MeshBasicMaterial());
  lip.position.set(0, 1.82, -0.1);
  const { camera, walk, tick, look } = rig([lip]);
  try {
    walk.setSpeedScale(10);
    doubleTap();
    key("Space", "keyup");
    look(-357);
    key("ShiftRight");
    key("KeyW");
    tick();
    expect(camera.position.z).toBeLessThan(-0.18);
    expect(camera.position.y).toBeLessThanOrEqual(1.81 - 0.12 + 0.001);
    // Once past it, steering up again must work.
    tick(2);
    expect(camera.position.y).toBeGreaterThan(1.83);
  } finally { walk.stop(); }
});
