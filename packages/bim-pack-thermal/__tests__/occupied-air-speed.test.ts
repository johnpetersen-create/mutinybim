// SPDX-License-Identifier: Apache-2.0
import { occupiedAirSpeed, type OccupiedAirSpeedSpec } from "../src/airflow/occupied-air-speed";
import { screenOccupiedCells } from "../src/airflow/occupied-air-speed";
import { velocityPlaybackCommand, type VelocityPlayback } from "../src/velocity-playback";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";

const spec: OccupiedAirSpeedSpec = { viewId: "v", runId: "one", limitMps: 0.4, cells: [[0,0,0]] };
const data: VelocityPlayback = {
  runId: "one", spaceId: "room", unit: "m/s", solver: "sample", ranAt: "2026-01-01T00:00:00Z", watchedIds: [], inputDigest: "demo",
  printFrame: 0, printLayer: 0, grid: { nx: 1, ny: 1, x0Mm: 100, y0Mm: 0, dxMm: 200, dyMm: 200, zMm: [900] },
  frames: [{ seconds: 0, vectors: [null] }, { seconds: 10, vectors: [[0.3,0.4,0]] }],
};
it("preserves missing samples and locates the peak", () => {
  expect(screenOccupiedCells(data, spec)).toMatchObject({ missing: 1, aboveLimit: 1, peak: { seconds: 10, speedMps: 0.5, xMm: 100 } });
  expect(screenOccupiedCells(data, { ...spec, limitMps: 1 }).status).toBe("incomplete");
  expect(() => screenOccupiedCells(data, { ...spec, runId: "changed" })).toThrow(/changed/);
  expect(() => occupiedAirSpeed({ modelId: "a", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, spec)).toThrow(/view/);
});

it("requires a live playback plan even when the watched room is still current", () => {
  const plan = { id: "v", name: "Plan", kind: "view", viewType: "floor_plan", props: { level: "Ground" } };
  const model = { modelId: "test", settings: DEFAULT_SETTINGS, revision: asRevision(1), connections: [], elements: {
    v: plan,
    floor: { id: "floor", kind: "level", name: "Ground", elevationMm: 0 },
    room: { id: "room", kind: "space", levelId: "floor", ceilingHeightMm: 2700, name: "Room" },
  } } as unknown as ModelState;
  const command = velocityPlaybackCommand(model, "v", {
    runId: data.runId, spaceId: "room", unit: "m/s", solver: "sample", ranAt: data.ranAt,
    printFrame: 0, printLayer: 0, grid: data.grid,
    frames: [{ seconds: 0, vectors: [[0, 0, 0]] }, { seconds: 1, vectors: [[0, 0, 0.5]] }],
  });
  const saved = { ...plan, props: { ...plan.props, ...command.props } };
  const withPlan = (deleted: boolean) => ({
    ...model, elements: { ...model.elements, v: { ...saved, deleted } },
  } as unknown as ModelState);
  expect(occupiedAirSpeed(withPlan(false), spec)).toMatchObject({ status: "exceeds", sampled: 2, aboveLimit: 1 });
  expect(() => occupiedAirSpeed(withPlan(true), spec)).toThrow(/view/);
});

it("refuses extra coordinates instead of silently dropping one", () => {
  const cells = [[0, 0, 0, 1]] as unknown as OccupiedAirSpeedSpec["cells"];
  expect(() => screenOccupiedCells(data, { ...spec, cells })).toThrow(/cell/);
});
