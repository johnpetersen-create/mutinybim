/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { solveVehicleSteer } from "@permitzip/bim-moves";
import steeringExample from "../examples/check-vehicle-steer";
import { VEHICLE_STEER_SHOWCASE } from "../../bim-first-party/src/seed/showcase-vehicle-steer";
import { isShowcaseStudyGroup } from "../../bim-first-party/src/seed/showcase-takeoff";
import { units, checks, kitDeclarations, kitExample, runScript, searchReference, sliceModel, type VehicleSteerInput } from "../src";
import { typeCheck } from "./support/type-check";

jest.mock("@permitzip/bim-moves", () => {
  const actual = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
  return { ...actual, solveVehicleSteer: jest.fn(actual.solveVehicleSteer) };
});

/** Neither the replay wrapper nor stored receipt fields may run user code during a check. */
async function checkReplayData(
  run: (replay: { witness: unknown }) => Promise<{ witness: unknown; check: unknown }>,
  answer: { witness: unknown; check: unknown },
  key: "travel" | "request",
  rejected: object,
): Promise<void> {
  const witness = answer.witness as Record<string, unknown>;
  expect(await run({ witness: JSON.parse(JSON.stringify(witness)) })).toEqual(answer);
  const read = jest.fn(() => witness);
  const getter = { get witness() { return read(); } };
  const inherited = Object.create({ witness }) as { witness: unknown };
  const nested = Object.defineProperty({ ...witness }, key, {
    enumerable: true, get() { read(); return witness[key]; },
  });
  for (const replay of [getter, inherited, { witness: nested }, { witness: undefined }]) {
    expect(await run(replay)).toMatchObject({ witness: null, check: rejected });
    expect(read).not.toHaveBeenCalled();
  }
}

const declaredSpin = {
  kind: "differential", start: { x: units.mm(0), y: units.mm(0), yaw: 0 }, body: [units.mm(-400), units.mm(400), units.mm(-100), units.mm(100)],
  wheelRadius: units.mm(300), track: units.mm(600), maxTurningDiameter: units.mm(900),
  program: [{ duration: Math.PI / 2, left: -1, right: 1 }], obstacles: [],
} satisfies VehicleSteerInput;

it("exposes declared steering with independent replay and never solves bad stored evidence", async () => {
  expect(searchReference("checks.vehicleSteer", 3).map(hit => hit.name)).toContain("checks.vehicleSteer");
  const spy = jest.mocked(solveVehicleSteer);
  spy.mockClear();
  const input = { ...declaredSpin, obstacles: [{ id: "diagonal", rect: [units.mm(245), units.mm(255), units.mm(245), units.mm(255)] as const }] };
  const answer = await checks.vehicleSteer(input);
  expect(answer.check).toMatchObject({ ok: true, verdict: "Blocked" });
  expect(spy).toHaveBeenCalledTimes(1);
  await checkReplayData(replay => checks.vehicleSteer(input, replay), answer, "travel", { ok: false });
  const witness: unknown = JSON.parse(JSON.stringify(answer.witness));
  expect(await checks.vehicleSteer(declaredSpin, { witness })).toEqual({ witness: null, check: { ok: false, reason: "stale" } });
  expect(await checks.vehicleSteer(input, { witness: null })).toEqual({ witness: null, check: { ok: false, reason: "shape" } });
  expect(await checks.vehicleSteer(input, { witness: { digest: "unreadable" } })).toMatchObject({ witness: null, check: { ok: false } });
  const getInput = jest.fn(() => input.obstacles);
  const impure = { ...input, get obstacles() { return getInput(); } };
  expect(await checks.vehicleSteer(impure, { witness })).toEqual({ witness: null, check: { ok: false, reason: "shape" } });
  expect(getInput).not.toHaveBeenCalled();
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await checks.vehicleSteer(declaredSpin)).check).toMatchObject({ ok: true, verdict: "Clear", turning: "met" });
  expect(spy).toHaveBeenCalledTimes(2);
});

it("normalizes SI and millimetre declarations to the same replay and rejects bare or wrong dimensions", async () => {
  const result = await checks.vehicleSteer(declaredSpin);
  const metres = { ...declaredSpin, wheelRadius: units.m(0.3), track: units.m(0.6), maxTurningDiameter: units.m(0.9) };
  expect(await checks.vehicleSteer(metres, { witness: result.witness })).toEqual(result);
  const spy = jest.mocked(solveVehicleSteer);
  spy.mockClear();
  // @ts-expect-error A bare SI value must not be read as millimetres.
  expect(await checks.vehicleSteer({ ...declaredSpin, track: 0.6 })).toMatchObject({ check: { ok: false } });
  expect(await checks.vehicleSteer({ ...declaredSpin, track: units.acFt(3) })).toMatchObject({ check: { ok: false } });
  expect(spy).not.toHaveBeenCalled();
});

it("keeps unsupported hinge transitions not proven rather than adding unlanded slew capability", async () => {
  const input: VehicleSteerInput = {
    kind: "articulated", start: { x: units.mm(0), y: units.mm(0), yaw: 0 }, obstacles: [], maxTurningDiameter: units.mm(12000),
    frontBody: [units.mm(0), units.mm(850), units.mm(-300), units.mm(300)], rearBody: [units.mm(-1200), units.mm(0), units.mm(-300), units.mm(300)], frontAxle: units.mm(700), rearAxle: units.mm(1100), hingeLimit: 0.6,
    program: [{ duration: 3, speed: units.of("velocity", 0.7, "m/s"), hinge: -0.45 }, { duration: 1, speed: units.of("velocity", 0.7, "m/s"), hinge: -0.3 }],
  };
  const answer = await checks.vehicleSteer(input);
  expect(answer.check).toMatchObject({ ok: true, verdict: "Not proven", verifiedRange: [0, 3], clearRange: [0, 3] });
  expect(await checks.vehicleSteer(input, { witness: answer.witness })).toEqual(answer);
});

it("runs the discoverable steering example with no model reads or edits", async () => {
  expect(isShowcaseStudyGroup(VEHICLE_STEER_SHOWCASE.groupId)).toBe(true);
  const example = kitExample("check-vehicle-steer");
  expect(example?.source).toContain("checks.vehicleSteer");
  if (!example) throw Error("Missing steering example");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/steer.ts", example.source]]), { skipLibCheck: false })).toEqual([]);
  const empty: ModelState = { modelId: "declared-steering", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = await runScript(steeringExample, { slice: sliceModel(empty, steeringExample.manifest.reads), values: {}, scriptHash: "sha256:declared-steering" });
  expect(result).toMatchObject({ kind: "edits", steps: 0, batches: [], report: VEHICLE_STEER_SHOWCASE.cases.map(({ id, verdict, turning, clearRange }) => ({ label: id, value: { verdict, turning, clearRange } })) });
});

it("snapshots declarations and stored witnesses before the asynchronous import", async () => {
  const input = { ...declaredSpin, obstacles: [{ id: "diagonal", rect: [units.mm(245), units.mm(255), units.mm(245), units.mm(255)] as const }] };
  const original = await checks.vehicleSteer(input);
  const fresh = { ...input, obstacles: [...input.obstacles] };
  const pendingFresh = checks.vehicleSteer(fresh);
  fresh.obstacles.length = 0;
  expect(await pendingFresh).toEqual(original);
  const replayInput = { ...input, obstacles: [...input.obstacles] };
  const witness = JSON.parse(JSON.stringify(original.witness));
  const pendingReplay = checks.vehicleSteer(replayInput, { witness });
  replayInput.obstacles.length = 0;
  witness.travel.input.maxTurningDiameter = 1;
  expect(await pendingReplay).toEqual(original);
});
