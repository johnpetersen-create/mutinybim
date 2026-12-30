/** @mutinybim-bare-kernel Camera input is independent of model add-ons. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";

import { GAME_WALK_HELP, walkKeyOf } from "../src/walk-keys";

it("describes the same movement and flight keys in every walk HUD", () => {
  const keys = GAME_WALK_HELP.move;
  expect([...keys].map(letter => walkKeyOf("Key" + letter))).toEqual(["forward", "left", "back", "right"]);
  const down = GAME_WALK_HELP.flight.match(/([A-Z]) to descend/)?.[1];
  expect(walkKeyOf("Key" + down)).toBe("down");
  expect(GAME_WALK_HELP.flight).toContain("Shift to boost");
  const up = GAME_WALK_HELP.flight.match(/([A-Z]) or Space to rise/)?.[1];
  expect(walkKeyOf("Key" + up)).toBe("up");
  expect(GAME_WALK_HELP.ground).toContain("Arrows to look");
});

describe("laptop controls in grounded Walk", () => {
  const walk = new GameWalkController();
  const camera = new THREE.PerspectiveCamera();
  const canvas = document.createElement("canvas");
  const speed = jest.fn();
  const lens = jest.fn((degrees: number, _settle: boolean) => { camera.fov = degrees; });
  const wheel = (options: WheelEventInit) => canvas.dispatchEvent(new WheelEvent("wheel", { cancelable: true, ...options }));
  const gesture = (type: string, scale: number) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale }));

  beforeEach(() => {
    camera.fov = 60;
    camera.position.set(1, 1.65, 3);
    camera.rotation.set(0, 0, 0);
    walk.start(camera, canvas, () => [], undefined, speed, lens);
    walk.step(1 / 60);
  });
  afterEach(() => {
    walk.stop();
    jest.clearAllMocks();
  });

  it("leaves Escape and movement to an open dialog until focus returns to Walk", () => {
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.open = true;
    const button = dialog.appendChild(document.createElement("button"));
    const key = (code: string) => new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true });
    try {
      expect(button.dispatchEvent(key("KeyW"))).toBe(true);
      expect(button.dispatchEvent(key("Escape"))).toBe(true);
      expect(walk.pose()).not.toBeNull();
    } finally {
      dialog.remove();
    }
    expect(window.dispatchEvent(key("Escape"))).toBe(false);
    expect(walk.pose()).toBeNull();
  });

  it("pinching changes only the lens, reverses cleanly and settles once on exit", () => {
    const eye = camera.position.clone();
    const rotation = camera.quaternion.toArray();
    expect(wheel({ ctrlKey: true, deltaY: 10 })).toBe(false);
    expect(camera.fov).toBeGreaterThan(60);
    wheel({ ctrlKey: true, deltaY: -10 });
    expect(camera.fov).toBeCloseTo(60);
    walk.step(1 / 60);
    expect(camera.position).toEqual(eye);
    expect(camera.quaternion.toArray()).toEqual(rotation);
    expect(speed).not.toHaveBeenCalled();
    walk.stop();
    expect(lens.mock.calls.map(([, settle]) => settle)).toEqual([false, false, true]);
    expect(wheel({ ctrlKey: true, deltaY: -10 })).toBe(true);
    expect(lens).toHaveBeenCalledTimes(3);
  });

  it("uses Safari's cumulative pinch scale and ignores invalid samples", () => {
    gesture("gesturestart", 1);
    gesture("gesturechange", 1.5);
    gesture("gesturechange", Number.NaN);
    gesture("gesturechange", 2);
    expect(camera.fov).toBeCloseTo(32.20423);
    gesture("gesturechange", 1);
    gesture("gestureend", 1);
    expect(camera.fov).toBeCloseTo(60);
    expect(lens).toHaveBeenLastCalledWith(camera.fov, true);
    expect(speed).not.toHaveBeenCalled();
  });

  it("two fingers turn and tilt without a button, even across a large vertical sample", () => {
    wheel({ deltaX: 28, deltaY: 0 });
    wheel({ deltaY: 120 });
    walk.step(1 / 60);
    expect(camera.rotation.y).toBeGreaterThan(0);
    expect(camera.rotation.x).toBeGreaterThan(0);
    expect(speed).not.toHaveBeenCalled();
    expect(lens).not.toHaveBeenCalled();
  });

  it("releases movement even if a newly focused control takes the keyup", () => {
    const field = document.body.appendChild(document.createElement("input"));
    try {
      field.addEventListener("keyup", event => event.stopPropagation());
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      expect(walk.steering().throttle).toBe(1);
      field.focus();
      field.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW", bubbles: true }));
      expect(walk.steering().throttle).toBe(0);
      field.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", bubbles: true }));
      expect(walk.steering().throttle).toBe(0);
    } finally { field.remove(); }
  });

  it("recognizes a Chromium wheel notch by its legacy delta", () => {
    const event = new WheelEvent("wheel", { deltaY: -100 });
    Object.defineProperty(event, "wheelDeltaY", { value: 120 });
    canvas.dispatchEvent(event);
    expect(speed).toHaveBeenCalledWith(1);
    expect(lens).not.toHaveBeenCalled();
  });

  it("a notched wheel still adjusts speed, and a pinch during that stream never does", () => {
    wheel({ deltaY: -100 });
    wheel({ deltaY: -10, ctrlKey: true });
    wheel({ deltaY: 3, deltaMode: 1 });
    expect(speed.mock.calls).toEqual([[1], [-1]]);
    expect(camera.fov).toBeLessThan(60);
  });

  it("drops held input on page hide even when there was no window blur", () => {
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      document.dispatchEvent(new Event("visibilitychange"));
      expect(walk.steering().throttle).toBe(1);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(walk.isSteering()).toBe(false);
    } finally { hidden.mockRestore(); }
  });

  it("free look works without clicking and skips the first movement after reentry", () => {
    document.body.append(canvas);
    const move = (target: HTMLElement) => {
      const event = new MouseEvent("mousemove", { bubbles: true, buttons: 0 });
      Object.defineProperties(event, { movementX: { value: 30 }, movementY: { value: 12 } });
      target.dispatchEvent(event);
      walk.step(1 / 60);
    };
    try {
      move(canvas);
      expect(camera.rotation.y).toBeLessThan(0);
      expect(camera.rotation.x).toBeLessThan(0);
      const direction = camera.quaternion.toArray();
      canvas.dispatchEvent(new MouseEvent("mouseleave"));
      move(document.body);
      move(canvas);
      expect(camera.quaternion.toArray()).toEqual(direction);
      move(canvas);
      expect(camera.quaternion.toArray()).not.toEqual(direction);
      const after = camera.quaternion.toArray();
      window.dispatchEvent(new Event("blur"));
      move(canvas);
      expect(camera.quaternion.toArray()).toEqual(after);
    } finally {
      canvas.remove();
    }
  });

  it("keeps a primary drag through a secondary release and stops on primary release", () => {
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup", { button: 2, buttons: 1 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 40, buttons: 1 }));
    walk.step(1 / 60);
    expect(camera.rotation.y).toBeLessThan(0);
    const yaw = camera.rotation.y;
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 80 }));
    walk.step(1 / 60);
    expect(camera.rotation.y).toBe(yaw);
  });

  it("dragging looks without capturing the pointer, then a click requests free look", () => {
    const lock = jest.fn();
    canvas.requestPointerLock = lock;
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 40 }));
    document.dispatchEvent(new MouseEvent("mouseup"));
    canvas.click();
    walk.step(1 / 60);
    expect(camera.rotation.y).toBeLessThan(0);
    expect(lock).not.toHaveBeenCalled();
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup"));
    canvas.click();
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it("can turn while holding W", () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    wheel({ deltaX: 30 });
    walk.step(1 / 30);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    expect(camera.position.z).toBeLessThan(3);
    expect(camera.rotation.y).toBeGreaterThan(0);
  });
});

describe("looking with the arrow keys", () => {
  const press = (code: string, type = "keydown", init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  };
  const walked = (act: (walk: GameWalkController, camera: THREE.PerspectiveCamera) => void) => {
    const walk = new GameWalkController();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.65, 0);
    walk.start(camera, document.createElement("canvas"), () => []);
    try { act(walk, camera); } finally { walk.stop(); }
  };
  const run = (walk: GameWalkController, seconds: number, fps = 60) => { for (let i = 0; i < Math.round(seconds * fps); i++) walk.step(1 / fps); };

  it.each([["ArrowLeft", 1, 0], ["ArrowRight", -1, 0], ["ArrowUp", 0, 1], ["ArrowDown", 0, -1]])("%s turns or tilts on the spot and settles when let go", (code, yaw, pitch) => walked((walk, camera) => {
    expect(press(code).defaultPrevented).toBe(true);
    run(walk, 0.5);
    const held = walk.pose()!;
    expect(Math.sign(held.yaw)).toBe(yaw);
    expect(Math.sign(held.pitch)).toBe(pitch);
    expect(camera.position.toArray()).toEqual([0, 1.65, 0]);
    expect(walk.isSteering()).toBe(false);
    press(code, "keyup");
    run(walk, 1);
    const rest = walk.pose()!;
    expect(Math.abs(rest.yaw + rest.pitch - held.yaw - held.pitch)).toBeLessThan(0.12);
    expect(walk.step(1 / 60)).toBe(false);
    expect(walk.pose()).toEqual(rest);
  }));

  it("turns as far at any frame rate, and never tilts past the limit", () => {
    const turned = [15, 60, 240].map(fps => {
      let yaw = 0;
      walked(walk => { press("ArrowLeft"); run(walk, 0.8, fps); yaw = walk.pose()!.yaw; });
      return yaw;
    });
    expect(turned[0]).toBeGreaterThan(1);
    expect(turned[1]).toBeCloseTo(turned[0]!, 6);
    expect(turned[2]).toBeCloseTo(turned[0]!, 6);
    walked(walk => { press("ArrowUp"); run(walk, 5); expect(walk.pose()!.pitch).toBeCloseTo(THREE.MathUtils.degToRad(82)); });
  });

  it("walks a curve with W and an arrow held, and opposite arrows cancel", () => walked((walk, camera) => {
    press("KeyW");
    press("ArrowRight");
    run(walk, 0.7);
    expect(camera.position.x).toBeGreaterThan(0.3);
    expect(camera.position.z).toBeLessThan(-0.3);
    const { yaw } = walk.pose()!;
    press("ArrowLeft");
    run(walk, 1);
    const settled = walk.pose()!.yaw;
    expect(Math.abs(settled - yaw)).toBeLessThan(0.12);
    run(walk, 0.5);
    expect(walk.pose()!.yaw).toBeCloseTo(settled, 6);
  }));

  it("looks round at the wheel without steering, while W A S D drive", () => walked(walk => {
    press("ArrowLeft");
    press("ArrowUp");
    run(walk, 0.2);
    expect(walk.steering()).toEqual({ throttle: 0, steer: 0, brake: false });
    expect(walk.pose()!.yaw).toBeGreaterThan(0);
    press("KeyW");
    press("KeyA");
    expect(walk.steering()).toEqual({ throttle: 1, steer: 1, brake: false });
  }));

  it.each(["dialog", "grid", "listbox", "tree", "slider", "toolbar", "spinbutton", "treegrid"])("leaves the arrow keys to a focused %s", role => walked(walk => {
    const panel = document.body.appendChild(document.createElement("div"));
    panel.setAttribute("role", role);
    const button = panel.appendChild(document.createElement("button"));
    try {
      button.focus();
      expect(button.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowRight", bubbles: true, cancelable: true }))).toBe(true);
      run(walk, 0.2);
      expect(walk.pose()!.yaw).toBeCloseTo(0);
    } finally {
      panel.remove();
    }
    expect(press("ArrowRight").defaultPrevented).toBe(true);
    run(walk, 0.2);
    expect(walk.pose()!.yaw).toBeLessThan(0);
  }));

  it("leaves an arrow with Cmd held or in a field alone, and stops when the window loses focus", () => walked(walk => {
    const field = document.body.appendChild(document.createElement("input"));
    expect(press("ArrowLeft", "keydown", { metaKey: true }).defaultPrevented).toBe(false);
    field.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowLeft", bubbles: true }));
    field.remove();
    run(walk, 0.2);
    expect(walk.pose()!.yaw).toBeCloseTo(0);
    press("ArrowLeft");
    run(walk, 0.2);
    window.dispatchEvent(new Event("blur"));
    const { yaw } = walk.pose()!;
    run(walk, 0.2);
    expect(walk.pose()!.yaw).toBe(yaw);
  }));
});

describe("visible cursor Walk", () => {
  it.each([[true, "visible"], [false, "visible"], [true, "capture"]] as const)("steers with one canvas finger while walking (movement first: %s, cursor: %s)", (movementFirst, cursorMode) => {
    const walk = new GameWalkController({ cursorMode });
    const camera = new THREE.PerspectiveCamera();
    const canvas = document.createElement("canvas");
    const touch = (type: string, pointerId: number, x: number, y: number) => {
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerType: "touch", pointerId, isPrimary: !movementFirst && pointerId === 2,
        clientX: x, clientY: y, buttons: 1, movementX: 0, movementY: 0,
      }));
    };
    camera.position.set(0, 1.65, 0);
    walk.start(camera, canvas, () => []);
    try {
      if (movementFirst) walk.holdDirection("forward", true);
      touch("pointerdown", 2, 200, 100);
      if (!movementFirst) walk.holdDirection("forward", true);
      touch("pointerdown", 3, 600, 100);
      touch("pointermove", 3, 100, 300);
      touch("pointerup", 3, 100, 300);
      expect(walk.pose()?.yaw).toBe(0);
      touch("pointermove", 2, 240, 80);
      walk.step(0.04);
      expect(camera.position.z).toBeLessThan(0);
      expect(camera.rotation.y).toBeLessThan(0);
      expect(camera.rotation.x).toBeGreaterThan(0);

      for (const stop of ["pointercancel", "lostpointercapture", "pointerup", "blur"]) {
        const yaw = walk.pose()?.yaw;
        if (stop === "blur") window.dispatchEvent(new Event("blur"));
        else touch(stop, 2, 240, 80);
        touch("pointermove", 2, 0, 0);
        expect(walk.pose()?.yaw).toBe(yaw);
        touch("pointerdown", 2, 300, 200);
        touch("pointermove", 2, 315, 200);
        expect(walk.pose()?.yaw).not.toBe(yaw);
      }
    } finally {
      walk.stop();
    }
  });

  it.each([
    [20, 240, 1, 0], [820, 240, -1, 0], [420, 40, 0, 1], [420, 440, 0, -1], [20, 440, 1, -1],
  ])("continues at (%i, %i) without capture and stops on leave or blur", (x, y, yaw, pitch) => {
    const walk = new GameWalkController({ cursorMode: "visible" });
    const camera = new THREE.PerspectiveCamera();
    const canvas = document.createElement("canvas");
    canvas.requestPointerLock = jest.fn();
    canvas.getBoundingClientRect = () => new DOMRect(20, 40, 800, 400);
    const hover = () => canvas.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
    document.body.append(canvas);
    try {
      walk.start(camera, canvas, () => []);
      canvas.click();
      expect(canvas.requestPointerLock).not.toHaveBeenCalled();
      for (const stop of [() => canvas.dispatchEvent(new MouseEvent("mouseleave")), () => window.dispatchEvent(new Event("blur")),
        () => canvas.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 420, clientY: 240 }))]) {
        hover();
        walk.step(0.02);
        const before = walk.pose()!;
        walk.step(0.02);
        const after = walk.pose()!;
        expect(Math.sign(after.yaw - before.yaw)).toBe(yaw);
        expect(Math.sign(after.pitch - before.pitch)).toBe(pitch);
        stop();
        walk.step(0.02);
        expect(walk.pose()).toEqual(after);
      }
    } finally {
      walk.stop();
      canvas.remove();
    }
  });
});
