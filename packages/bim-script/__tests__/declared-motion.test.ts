/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { LIFT_REPORT, MOMENT_REPORT } from "../../bim-first-party/src/seed/showcase-motion.recorded";
import momentExample from "../examples/check-moment-balance";
import liftExample from "../examples/check-scissor-lift";
import { checks, runScript, sliceModel, searchReference, type ScriptDefinition, type ScissorLiftInput, type HeldTrackInput, type LoadHandoverInput, type RoutedTensionFixture, type TierFixture } from "../src";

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

it("finds the driven motion check and binds the witness to the declared obstacle", async () => {
  expect(searchReference("driven motion", 3).map((hit) => hit.name)).toContain("checks.drivenMotion");
  const fixture: TierFixture = {
    drivers: [{ id: "stroke", unit: "m", range: [0, 1] }],
    joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, offset: 0, terms: [{ kind: "direct", driver: 0, factor: 1 }] }],
    bodies: [{ id: "cart", frame: 0, center: [0, 0, 0], half: [0.1, 0.1, 0.1] }],
    obstacles: [{ id: "stop", min: [0.45, -0.1, -0.1], max: [0.55, 0.1, 0.1] }],
    requirements: [], maxDepth: 8, maxLeaves: 128,
  };
  const answer = await checks.drivenMotion(fixture);
  expect(answer.check).toMatchObject({ status: "ok", summary: { verdict: "blocked", contact: { body: "cart", obstacle: "stop" } } });
  await checkReplayData((replay) => checks.drivenMotion(fixture, replay), answer, "travel", { status: "rejected" });
  const stored = { witness: JSON.parse(JSON.stringify(answer.witness)) };
  expect((await checks.drivenMotion(fixture, stored)).check).toEqual(answer.check);
  expect((await checks.drivenMotion({ ...fixture, obstacles: [{ id: "stop", min: [2, 0, 0], max: [3, 1, 1] }] }, stored)).check)
    .toEqual({ status: "rejected", reason: "stale" });
  expect((await checks.drivenMotion(fixture, { witness: undefined })).check.status).toBe("rejected");
});

it("finds heldTrack and rejects a stale receipt", async () => {
  expect(searchReference("checks.heldTrack", 3).map((hit) => hit.name)).toContain("checks.heldTrack");
  const input: HeldTrackInput = {
    range: [0, 1], radiusMm: 40, pinRadiusMm: 5, slotHalfLengthMm: 50, slotHalfWidthMm: 6,
    strokeMm: [-1, 41], preloadN: 12, rateNPerMm: 0.2, maxReturnTorqueNm: 0.7, maxDepth: 8,
  };
  const result = await checks.heldTrack(input);
  expect(result.check).toMatchObject({ ok: true, verdict: "met" });
  await checkReplayData((replay) => checks.heldTrack(input, replay), result, "travel", { ok: false });
  expect((await checks.heldTrack({ ...input, radiusMm: 50 }, { witness: result.witness })).check).toEqual({ ok: false, reason: "stale" });
});

it("finds loadedHandover and rejects a stale receipt", async () => {
  expect(searchReference("checks.loadedHandover", 3).map((hit) => hit.name)).toContain("checks.loadedHandover");
  const input: LoadHandoverInput = {
    domain: [0, 2], loadN: [100, 100],
    holders: [{ id: "forks", engages: [0, 0], releases: [2, 2], capacityN: [100, 100] }],
  };
  const result = await checks.loadedHandover(input);
  expect(result.check).toMatchObject({ accepted: true, verdict: "met" });
  await checkReplayData((replay) => checks.loadedHandover(input, replay), result, "request", { accepted: false });
  expect((await checks.loadedHandover({ ...input, loadN: [110, 110] }, { witness: result.witness })).check).toMatchObject({ accepted: false });
});

it("rejects a loadedHandover replay getter without letting it change the load", async () => {
  const input = {
    domain: [0, 2], loadN: [100, 100],
    holders: [{ id: "forks", engages: [0, 0], releases: [2, 2], capacityN: [100, 100] }],
  } satisfies LoadHandoverInput;
  const heavy = { ...input, loadN: [200, 200] } satisfies LoadHandoverInput;
  const short = await checks.loadedHandover(heavy);
  expect(short.check).toMatchObject({ accepted: true, verdict: "short", stop: "drop" });
  expect(await checks.loadedHandover(heavy, { witness: short.witness })).toEqual(short);

  const replay = {
    get witness() {
      input.loadN = heavy.loadN;
      return short.witness;
    },
  };
  expect(await checks.loadedHandover(input, replay)).toEqual({ witness: null, check: { accepted: false, reason: "shape" } });
  expect(input.loadN).toEqual([100, 100]);
});

it("replays a declared cord from stored data without invoking a receipt getter", async () => {
  const fixture: RoutedTensionFixture = {
    graph: {
      drivers: [{ id: "Take up m", range: [0, 0.04] }], joints: [], seed: [], constraints: [],
      rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 6, maxLeaves: 64,
    },
    members: [{
      id: "Cord", route: { kind: "eyes", anchors: [{ frame: -1, point: [0, 0, 0] }, { frame: -1, point: [0.65, 0, 0] }] },
      mode: "taut", freeM: [0.6, 0.61], stiffnessNPerM: [100, 120], capN: 15,
      takeUp: { baseM: 0, driver: 0, mPerUnit: 1 }, takeUpLimitsM: [-0.01, 0.05],
    }],
  };
  const result = await checks.routedTension(fixture);
  expect(result.verdict).toBe("clear");
  const receipt: unknown = JSON.parse(JSON.stringify(result.receipt));
  expect(await checks.routedTension(fixture, { receipt })).toEqual(result);
  const read = jest.fn(() => receipt);
  const inherited = Object.create({ receipt }) as { receipt: unknown };
  for (const replay of [{ get receipt() { return read(); } }, inherited, { receipt: undefined }]) {
    expect(await checks.routedTension(fixture, replay)).toMatchObject({ receipt: null, verdict: "rejected" });
  }
  expect(read).not.toHaveBeenCalled();
});

async function comparisonRows(script: ScriptDefinition) {
  const model: ModelState = { modelId: "g446", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const answer = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:g446" });
  if (answer.kind !== "edits") throw new Error("Expected a declared comparison");
  expect(answer.steps).toBe(0);
  return answer.report;
}

it("replays the G-446 lift and hinge comparisons without reading or editing any vehicles", async () => {
  const rows = await comparisonRows(liftExample);
  const hinge = await comparisonRows(momentExample);
  if (process.env.RECORD_MOTION === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-motion.recorded.ts"), [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded by packages/bim-script/__tests__/declared-motion.test.ts with RECORD_MOTION=1.",
      "export const LIFT_REPORT = " + JSON.stringify(rows, null, 2) + " as const;",
      "export const MOMENT_REPORT = " + JSON.stringify(hinge, null, 2) + " as const;",
      "",
    ].join("\n"));
  }
  expect(rows).toEqual(LIFT_REPORT);
  expect(hinge).toEqual(MOMENT_REPORT);
});

it("checks the scissor lift against the retained section and rejects altered or dynamic receipts", async () => {
  expect(searchReference("scissor lift", 3).map(hit => hit.name)).toContain("checks.scissorLift");
  const input: ScissorLiftInput = {
    stages: 1, armLengthM: 1, baseHeightM: 0, deckOffsetM: 0, atM: 0, angleRad: [Math.PI / 9, 7 * Math.PI / 18],
    ram: { baseM: [0.5, 0.5], alongM: 1, offM: 0, lengthM: [0.4, 1] }, deck: [], obstacles: [],
  };
  const answer = await checks.scissorLift(input);
  expect(answer.check).toMatchObject({ status: "ok", verdict: "blocked" });
  await checkReplayData(replay => checks.scissorLift(input, replay), answer, "request", { status: "rejected" });
  const replay = { witness: answer.witness };
  expect((await checks.scissorLift({ ...input, angleRad: [Math.PI / 6, Math.PI / 3] }, replay)).check.status).toBe("rejected");
  const changed = { ...input };
  const pending = checks.scissorLift(changed, replay);
  changed.angleRad = [Math.PI / 6, Math.PI / 3];
  replay.witness = null;
  expect(await pending).toEqual(answer);
});
