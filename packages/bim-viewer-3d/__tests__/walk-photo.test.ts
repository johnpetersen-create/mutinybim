/** Walk the real scene. Only the graphics card and browser PNG encoder are stand-ins. */
import { AHEAD, leave, walkIn } from "./wall-walk";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

afterEach(() => {
  jest.restoreAllMocks();
  leave();
});

it("copies the live cutaway before releasing 3, without moving the walker or switching styles", async () => {
  const { viewer, pass, canvas } = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit3" }));
  pass(0.25);
  const pose = viewer.camera3dState(), style = viewer.getVisualStyle();
  const events: string[] = [];
  jest.spyOn(viewer.renderer, "render").mockImplementation((scene) => {
    if (scene.getObjectByName("Look inside")?.children.length) events.push("open");
  });
  const png = new Blob(["photo"], { type: "image/png" });
  const dataUrl = jest.spyOn(canvas, "toDataURL");
  jest.spyOn(canvas, "toBlob").mockImplementation((save, type) => {
    events.push(String(type));
    save(png);
  });
  const photo = viewer.captureWalkPhoto();
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "Digit3" }));
  expect(events).toEqual(["open", "image/png"]);
  await expect(photo).resolves.toBe(png);
  expect(dataUrl).not.toHaveBeenCalled();
  expect(viewer.camera3dState()).toEqual(pose);
  expect(viewer.getVisualStyle()).toBe(style);
  pass(0.1);
  expect(viewer.scene.getObjectByName("Look inside")?.children).toHaveLength(0);
});

it("draws dimensions over the frame at CSS scale through the rear camera and restores the eyes on failure", async () => {
  const { viewer, pass, canvas } = walkIn([0, 0], [0, 5000], "metric", AHEAD);
  viewer.setWalkBehind(true);
  pass(1);
  const eyes = viewer.camera3dState();
  Object.defineProperties(canvas.parentElement, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  canvas.width = 1600;
  canvas.height = 1200;
  const drawImage = jest.fn(), scale = jest.fn();
  const context: Pick<CanvasRenderingContext2D, "drawImage" | "scale"> = { drawImage, scale };
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as CanvasRenderingContext2D);
  const encode = jest.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((save) => save(null));
  const dataUrl = jest.spyOn(HTMLCanvasElement.prototype, "toDataURL");
  await expect(viewer.captureWalkPhoto(() => {
    expect(drawImage).toHaveBeenCalledWith(canvas, 0, 0);
    expect(scale).toHaveBeenCalledWith(2, 2);
    expect(viewer.camera3dState()?.eye).not.toEqual(eyes?.eye);
    expect(encode).not.toHaveBeenCalled();
  })).rejects.toThrow("Could not save");
  expect(viewer.camera3dState()).toEqual(eyes);
  expect(encode).toHaveBeenCalledTimes(1);
  expect(dataUrl).not.toHaveBeenCalled();
  expect(encode.mock.contexts[0]).not.toBe(canvas);
  viewer.setGameWalk(false);
  await expect(viewer.captureWalkPhoto()).rejects.toThrow("walk");
  expect(encode).toHaveBeenCalledTimes(1);
});
