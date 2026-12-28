import { cameraPathSchema, sampleCameraPath } from "../src/camera-path";

const at = (timeSec: number) => ({ timeSec, eyeMm: { x: 0, y: 0, z: 0 }, targetMm: { x: 1000, y: 0, z: 0 }, fovDeg: 45 });
const problems = (keyframes: unknown[]) =>
  cameraPathSchema.safeParse({ id: "tour", name: "Tour", keyframes }).error?.issues.map((i) => i.path.join(".")) ?? [];

describe("camera path keyframes", () => {
  it("refuses an empty list as an input problem instead of crashing", () => {
    expect(problems([])).toEqual(["keyframes"]);
    expect(() => sampleCameraPath({ id: "tour", name: "Tour", fps: 30, loop: false, keyframes: [] }, 0)).toThrow("no keyframes");
    // The neighbouring checks still stand.
    expect(problems([at(0), at(2)])).toEqual([]);
    expect(problems([at(2), at(0), at(3)])).toEqual(["keyframes.1.timeSec"]);
    expect(problems([at(1), at(1)])).toEqual(["keyframes"]);
  });
});
