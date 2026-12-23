/** @mutinybim-bare-kernel Camera input is independent of model add-ons. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";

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

  it.each(["KeyW", "ArrowUp"])("can turn while holding %s", code => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    wheel({ deltaX: 30 });
    walk.step(1 / 30);
    window.dispatchEvent(new KeyboardEvent("keyup", { code }));
    expect(camera.position.z).toBeLessThan(3);
    expect(camera.rotation.y).toBeGreaterThan(0);
  });
});
