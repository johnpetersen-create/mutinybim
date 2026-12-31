/** The same place and aim in a saved camera and in Walk, across movement and a new session. */
import { camera3dSchema, walkPhotoCamera, walkPhotoPoseSchema, WALK_MAX_PITCH_RAD } from "@permitzip/bim-kernel";
import { AHEAD, leave, walkIn } from "./wall-walk";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

afterEach(leave);

it("returns to the photographed crouch and lens at once, and stays there after the next frame", () => {
  const { viewer, pass, walk } = walkIn([2500, -4250], [0, 0], "metric");
  viewer.teleportCamera(2500, -4250, 1650, 90, 30);
  walk("KeyC", 1);
  viewer.setFovDeg(62);
  const photo = walkPhotoPoseSchema.parse(viewer.walkPhotoPose());
  expect(photo).toMatchObject({
    feetMm: { x: 2500, y: -4250, z: expect.closeTo(0) }, eyeHeightMm: expect.closeTo(1150),
    yawRad: expect.closeTo(Math.PI / 2), pitchRad: expect.closeTo(Math.PI / 6),
    fovDeg: 62, behind: false, flying: false, crouched: true,
  });
  const camera = camera3dSchema.parse(walkPhotoCamera(photo));
  expect(camera.eye).toEqual({ x: 2500, y: -4250, z: expect.closeTo(1150) });
  expect(camera.target).toEqual({ x: expect.closeTo(2500 - Math.sqrt(3) * 2000), y: -4250, z: expect.closeTo(3150) });
  expect(camera.orthoHeightMm).toBeCloseTo(8000 * Math.tan(31 * Math.PI / 180));
  const eyes = viewer.camera3dState();
  viewer.teleportCamera(-3000, 1000, 1650, -35, -15);
  viewer.setFovDeg(85);
  viewer.setWalkBehind(true);
  pass(0.5);
  expect(viewer.camera3dState()).not.toEqual(eyes);
  expect(viewer.restoreWalkPhoto(photo)).toBe(true);
  expect(viewer.camera3dState()?.eye).toEqual({ ...camera.eye, z: expect.closeTo(camera.eye.z) });
  expect(viewer.camera3dState()?.target).toEqual({
    x: expect.closeTo(eyes!.target.x), y: expect.closeTo(eyes!.target.y), z: expect.closeTo(eyes!.target.z),
  });
  pass(0.5);
  expect(viewer.gameWalking()).toBe(true);
  expect(viewer.walkPhotoPose()).toMatchObject({
    ...photo, feetMm: { ...photo.feetMm, z: expect.closeTo(photo.feetMm.z, 9) },
    yawRad: expect.closeTo(photo.yawRad, 9), pitchRad: expect.closeTo(photo.pitchRad, 9),
  });
});

it("restores a flying rear view in a fresh walk without granting flight to someone who cannot fly", () => {
  const { viewer, pass, turn, walk } = walkIn([1500, 3500], [0, 0], "metric");
  turn(-0.7);
  walk("ArrowUp", 2);
  viewer.setWalkBehind(true);
  walk("Space", 0);
  walk("Space", 0.5);
  pass(0.1);
  const photo = walkPhotoPoseSchema.parse(viewer.walkPhotoPose());
  expect(photo).toMatchObject({ flying: true, behind: true, pitchRad: expect.closeTo(WALK_MAX_PITCH_RAD) });
  expect(photo.feetMm.z).toBeGreaterThan(100);
  viewer.setGameWalk(false);
  expect(viewer.walkPhotoPose()).toBeNull();
  expect(viewer.restoreWalkPhoto(photo)).toBe(false);
  viewer.setWalkBehind(false);
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 });
  const flights: boolean[] = [];
  viewer.onGameFlightChange((on) => flights.push(on));
  expect(viewer.restoreWalkPhoto(photo)).toBe(true);
  pass(0.5);
  expect(viewer.restoreWalkPhoto(photo)).toBe(true);
  pass(0.5);
  expect(flights).toEqual([true]);
  expect(viewer.walkPhotoPose()).toMatchObject({
    flying: true, behind: true, feetMm: { x: 1500, y: 3500, z: expect.closeTo(photo.feetMm.z) },
    yawRad: expect.closeTo(photo.yawRad), pitchRad: expect.closeTo(photo.pitchRad),
  });
  viewer.setGameWalkProfile({ abilities: { fly: false } });
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 });
  const before = viewer.walkPhotoPose();
  expect(before?.behind).toBe(false);
  expect(viewer.restoreWalkPhoto(photo)).toBe(false);
  expect(viewer.walkPhotoPose()).toEqual(before);
});

it("shows nearby cameras in sight, hiding markers behind the walker and on the far side of walls", () => {
  const { viewer, pass, canvas } = walkIn([0, -1000], [0, 1000], "metric", AHEAD);
  Object.defineProperties(canvas.parentElement, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  const measure = jest.fn();
  const markers = jest.fn();
  const stop = viewer.onWalkFrame(measure);
  viewer.onWalkFrame(markers);
  pass(0.1);
  expect(measure).toHaveBeenCalled();
  expect(markers).toHaveBeenCalledTimes(measure.mock.calls.length);
  stop();
  const project = (y: number) => viewer.walkPhotoMarker({ x: 0, y, z: 1500 });
  expect(project(0)).toEqual(viewer.canvasPointOf(0, 0, 1500));
  expect(project(0)).not.toBeNull();
  expect(project(-2000)).toBeNull();
  expect(project(2000)).toBeNull();
  expect(project(-1000)).toBeNull();
  viewer.setGameWalk(false);
  expect(project(0)).toBeNull();
});

it("keeps the camera fixed while Live Edit has paused Walk navigation", () => {
  const { viewer } = walkIn([2500, -4250], [0, 0], "metric");
  const photo = walkPhotoPoseSchema.parse(viewer.walkPhotoPose());
  viewer.teleportCamera(-3000, 1000, 1650, -35, -15);
  viewer.setWalkNavigationPaused(true);
  const before = viewer.walkPhotoPose();
  expect(before).not.toEqual(photo);
  expect(viewer.restoreWalkPhoto(photo)).toBe(false);
  expect(viewer.walkPhotoPose()).toEqual(before);
  expect(viewer.walkNavigationPaused()).toBe(true);
  viewer.setWalkNavigationPaused(false);
  expect(viewer.restoreWalkPhoto(photo)).toBe(true);
});
