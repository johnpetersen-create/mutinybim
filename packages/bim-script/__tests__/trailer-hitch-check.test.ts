/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// `checks.trailerHitch`, and the answers Showcase sheet G-477 charts. The seed runs no solver, so they are
// recorded here from the example: RECORD_TRAILER_HITCH=1 writes them again.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import * as moves from "@permitzip/bim-moves";
import { RECORDED_HITCHES } from "../../bim-first-party/src/seed/showcase-trailer-hitch.recorded";
import example from "../examples/check-trailer-hitch";
import { checks, runScript, searchReference, sliceModel, type TrailerHitchInput } from "../src";

jest.mock("@permitzip/bim-moves", () => {
  const real = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
  return { ...real, proveTrailerHitch: jest.fn(real.proveTrailerHitch) };
});
const real = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
const solve = jest.mocked(moves.proveTrailerHitch);
beforeEach(() => { solve.mockReset().mockImplementation(real.proveTrailerHitch); });

const input: TrailerHitchInput = { trailerAxleDistanceM: 8, initialAngleRad: [0.1, 0.1], limitRad: 0.3, segments: [{ signedLengthM: -2, curvaturePerM: 0 }] };
const rejected = (reason: string) => ({ witness: null, check: { status: "rejected", reason } });
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

it.each(["checks.trailerHitch", "hitch angle", "G-477"])("is found by %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("checks.trailerHitch");
});

it("solves once, then replays a stored receipt without solving", async () => {
  const answer = await checks.trailerHitch(input);
  expect(answer.check).toMatchObject({ status: "accepted", verdict: "within_declared_limit" });
  expect(solve).toHaveBeenCalledTimes(1);
  expect(await checks.trailerHitch(input, { witness: plain(answer.witness) })).toEqual(answer);
  expect(solve).toHaveBeenCalledTimes(1);
});

it("never solves in place of a receipt it can't read, and never runs its getters", async () => {
  const { witness } = await checks.trailerHitch(input) as { witness: Record<string, unknown> };
  solve.mockClear();
  const read = jest.fn(() => witness), sparse: unknown[] = [];
  sparse.length = 1;
  const shape: unknown[] = [
    null, {}, { witness: undefined }, { get witness() { return read(); } }, Object.create({ witness }),
    { witness: Object.defineProperty({ ...witness }, "request", { enumerable: true, get: read }) }, { witness: { ...witness, endpoints: sparse } },
  ];
  for (const replay of shape) expect(await checks.trailerHitch(input, replay as { witness: unknown })).toEqual(rejected("shape"));
  for (const wrong of [null, {}, { ...witness, extra: 1 }])
    expect(await checks.trailerHitch(input, { witness: wrong })).toEqual(rejected("invalid or stale declaration"));
  expect(await checks.trailerHitch({ ...input, limitRad: 0.4 }, { witness })).toEqual(rejected("invalid or stale declaration"));
  expect(await checks.trailerHitch(input, { witness: { ...witness, verdict: "not_proven" } })).toEqual(rejected("summary differs from checked endpoints"));
  expect(solve).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("refuses a declaration with a getter, a gap, a misspelled field or a path that is too long", async () => {
  const read = jest.fn(() => 8), segments: TrailerHitchInput["segments"][number][] = [];
  segments.length = 1;
  for (const wrong of [{ ...input, get trailerAxleDistanceM() { return read(); } }, { ...input, segments }])
    expect(await checks.trailerHitch(wrong)).toEqual(rejected("shape"));
  const leg = { signedLengthM: 15, curvaturePerM: 0 };
  for (const wrong of [{ ...input, limit: 1 }, { ...input, segments: [leg, leg, leg] }])
    expect(await checks.trailerHitch(wrong)).toEqual(rejected("unsupported hitch declaration"));
  expect(read).not.toHaveBeenCalled();
});

it("answers about the declaration and receipt as they were when it was called, and hands back its own copy", async () => {
  const answer = await checks.trailerHitch(input), before = plain(answer), mine = plain(input) as { limitRad: number } & TrailerHitchInput;
  const replay = { witness: plain(answer.witness) }, stored = replay.witness as { endpoints: [number, number][][] };
  const fresh = checks.trailerHitch(mine), replayed = checks.trailerHitch(mine, replay);
  mine.limitRad = 0.05;
  stored.endpoints[0]![0] = [1, 1];
  replay.witness = null;
  expect(await fresh).toEqual(before);
  const again = await replayed;
  expect(again).toEqual(before);
  // Changing the receipt afterwards doesn't change the angle already reported.
  const { endpoints } = again.witness as typeof stored;
  endpoints[0]!.at(-1)!.fill(1);
  expect(again.check).toEqual(before.check);
});

/** The top of the enclosure at the start and at 24 even steps of each leg, by distance traveled either way. */
function upperBounds({ request, endpoints }: moves.TrailerHitchWitness): [number, number][] {
  const points: [number, number][] = [[0, request.initialAngleRad[1]]];
  let before = 0;
  request.segments.forEach(({ signedLengthM }, leg) => {
    const states = endpoints[leg] ?? [], length = Math.abs(signedLengthM);
    for (let i = 1; i <= 24; i++) {
      const n = Math.round((states.length * i) / 24), state = states[n - 1];
      if (state) points.push([before + (length * n) / states.length, state[1]]);
    }
    before += length;
  });
  return points;
}

it("records what G-477 charts, from the example's own declarations", async () => {
  const asked = jest.spyOn(checks, "trailerHitch");
  const model: ModelState = { modelId: "g477", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads), values: {}, scriptHash: "sha256:g477" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  expect(out.steps).toBe(0);
  // Each path is solved, then replayed: the replay is the answer that counts.
  const calls = asked.mock.calls.filter(([, replay]) => replay !== undefined);
  const answers = await Promise.all(asked.mock.results.filter((_, i) => asked.mock.calls[i]?.[1] !== undefined).map((r) => r.value as ReturnType<typeof checks.trailerHitch>));
  const rows = answers.map(({ witness, check }, i) => {
    if (check.status !== "accepted") throw new Error(check.reason);
    const { verdict, endRad, rangeRad } = check;
    return { label: out.report?.[i]?.label, input: calls[i]?.[0], verdict, endRad, rangeRad, upper: upperBounds(witness as moves.TrailerHitchWitness) };
  });
  expect(out.report?.map((row) => row.value)).toEqual(rows.map((row) => row.verdict));
  expect(rows.map((row) => row.verdict)).toEqual(["within_declared_limit", "outside_declared_limit", "not_proven"]);
  // The second path ends inside the limit it passed on the way, near the exact angle 2 atan(tan(0.05) e^(12/8)).
  const there = rows[1]!;
  expect(there.endRad[1]).toBeLessThan(0.3);
  expect(there.rangeRad[1]).toBeCloseTo(2 * Math.atan(Math.tan(0.05) * Math.exp(1.5)), 2);
  if (process.env.RECORD_TRAILER_HITCH === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-trailer-hitch.recorded.ts"), `// SPDX-License-Identifier: Apache-2.0
// Recorded from the check-trailer-hitch example by packages/bim-script/__tests__/trailer-hitch-check.test.ts with RECORD_TRAILER_HITCH=1. Don't edit it by hand.
type Range = readonly [number, number];
interface RecordedHitch {
  readonly label: string;
  readonly input: { readonly trailerAxleDistanceM: number; readonly initialAngleRad: Range; readonly limitRad: number; readonly segments: readonly { readonly signedLengthM: number; readonly curvaturePerM: number }[] };
  readonly verdict: "within_declared_limit" | "outside_declared_limit" | "not_proven";
  readonly endRad: Range;
  readonly rangeRad: Range;
  /** Distance traveled in metres, and the top of the proven range there in radians. */
  readonly upper: readonly Range[];
}

export const RECORDED_HITCHES: readonly RecordedHitch[] = ${JSON.stringify(rows)};
`);
    return;
  }
  expect(RECORDED_HITCHES).toEqual(plain(rows));
});
