/** @jest-environment jsdom */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import { GameWalkController } from "../src/game-walk";
import { WalkUse } from "../src/walk-use";

function makeFlatFloor(): THREE.Mesh {
  const geom = new THREE.BoxGeometry(20, 0.2, 20);
  const mat = new THREE.MeshBasicMaterial();
  const floor = new THREE.Mesh(geom, mat);
  floor.position.set(0, -0.1, 0);
  floor.updateMatrixWorld(true);
  return floor;
}

describe("GameWalkController navigation pause for Walk Live Edit (#4512)", () => {
  it("defaults to unpaused, releases pointer lock on pause, preserves exact camera pose, blocks movement/look/Esc while paused, and resumes cleanly", () => {
    const floor = makeFlatFloor();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    camera.position.set(2, 1.65, 3);
    camera.quaternion.setFromEuler(new THREE.Euler(-0.15, 0.65, 0, "YXZ"));
    camera.updateMatrixWorld(true);

    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    const requestPointerLock = jest.fn();
    Object.defineProperty(canvas, "requestPointerLock", { value: requestPointerLock, configurable: true });
    const exitPointerLock = jest.fn();
    Object.defineProperty(document, "exitPointerLock", { value: exitPointerLock, configurable: true });

    const onExit = jest.fn();
    const ctrl = new GameWalkController();
    ctrl.start(camera, canvas, () => [floor], onExit);

    // Default: unpaused
    expect(ctrl.isActive()).toBe(true);
    expect(ctrl.isNavigationPaused()).toBe(false);

    // Simulate active pointer lock
    Object.defineProperty(document, "pointerLockElement", { value: canvas, configurable: true });
    document.dispatchEvent(new Event("pointerlockchange"));
    expect(ctrl.isPointerLocked()).toBe(true);

    // Capture exact camera pose before pausing
    const poseBefore = ctrl.pose();
    const posBefore = camera.position.clone();
    const quatBefore = camera.quaternion.clone();

    // Pause navigation for Live Edit
    ctrl.setNavigationPaused(true);
    expect(ctrl.isNavigationPaused()).toBe(true);
    expect(ctrl.isActive()).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(ctrl.isPointerLocked()).toBe(false);

    // Clear mock pointerLockElement to simulate browser release
    Object.defineProperty(document, "pointerLockElement", { value: null, configurable: true });

    // Clicking canvas while paused must NOT re-lock pointer (allows element picking!)
    canvas.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(requestPointerLock).not.toHaveBeenCalled();

    // Navigation keys (WASD, arrows, Space, C) and mouse move must NOT move or rotate the camera
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", key: "w", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowLeft", key: "ArrowLeft", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { movementX: 80, movementY: 40, bubbles: true }));
    expect(ctrl.step(0.1)).toBe(false);

    expect(camera.position.distanceTo(posBefore)).toBe(0);
    expect(camera.quaternion.angleTo(quatBefore)).toBe(0);
    expect(ctrl.pose()).toEqual(poseBefore);

    // Escape while paused must NOT exit Walk (Live Edit owns Escape while active)
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", key: "Escape", bubbles: true }));
    expect(ctrl.isActive()).toBe(true);
    expect(onExit).not.toHaveBeenCalled();

    // Resume Walk navigation: camera pose stays identical before new movement
    ctrl.setNavigationPaused(false);
    expect(ctrl.isNavigationPaused()).toBe(false);
    expect(ctrl.isActive()).toBe(true);
    expect(camera.position.distanceTo(posBefore)).toBe(0);
    expect(camera.quaternion.angleTo(quatBefore)).toBe(0);
    expect(ctrl.pose()).toEqual(poseBefore);

    // Ordinary Walk movement works again once resumed
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", key: "w", bubbles: true }));
    expect(ctrl.step(0.1)).toBe(true);
    expect(camera.position.distanceTo(posBefore)).toBeGreaterThan(0.05);

    ctrl.stop();
    canvas.remove();
  });

  it("suspends WalkUse ordinary door/thermostat interactions while paused and restores them on resume (#2453 separation)", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    camera.position.set(0, 1.65, 2);
    camera.lookAt(0, 1.65, 0);
    camera.updateMatrixWorld(true);
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);

    const reports: Array<{ text: string; usable: boolean }> = [];
    const use = new WalkUse(
      scene,
      camera,
      canvas,
      () => true,
      (text, usable) => reports.push({ text, usable }),
      undefined,
      "tester",
    );
    const opened = jest.fn();
    use.setTargets([
      {
        id: asElementId("door-1"),
        kind: "door",
        mark: "D101",
        point: new THREE.Vector3(0, 1.5, 0.8),
        standoff: 0.4,
        visible: () => true,
        open: () => ({
          door: {
            step: opened,
          },
          restore: () => undefined,
        }),
      },
    ]);

    // Normal Walk: stepping focuses the door and offers E
    use.step(0.15);
    expect(use.offersUse()).toBe(true);

    // Pause for Live Edit: hint clears, offersUse becomes false, E does NOT open the door
    use.setPaused(true);
    expect(use.offersUse()).toBe(false);
    expect(reports[reports.length - 1]).toEqual({ text: "", usable: false });
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE", key: "e", bubbles: true }));
    expect(opened).not.toHaveBeenCalled();

    // Resume normal Walk: door interaction is offered and works again
    use.setPaused(false);
    use.step(0.15);
    expect(use.offersUse()).toBe(true);

    use.dispose();
    canvas.remove();
  });
});
