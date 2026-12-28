/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// `checks.steerSlew`, and the answers Showcase sheet G-474 prints. The seed runs no solver, so they are
// recorded here from the example: RECORD_STEER_SLEW=1 writes them again.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import * as moves from "@permitzip/bim-moves";
import { RECORDED_SLEWS } from "../../bim-first-party/src/seed/showcase-steer-slew.recorded";
import example from "../examples/check-steer-slew";
import { checks, runScript, searchReference, sliceModel, type SteerSlewInput } from "../src";

jest.mock("@permitzip/bim-moves", () => {
  const real = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
  return { ...real, proveSteerSlew: jest.fn(real.proveSteerSlew) };
});
const real = jest.requireActual<typeof import("@permitzip/bim-moves")>("@permitzip/bim-moves");
const solve = jest.mocked(moves.proveSteerSlew);
beforeEach(() => { solve.mockReset().mockImplementation(real.proveSteerSlew); });

const input: SteerSlewInput = {
  axleSpanMm: 500, frontBody: [0, 1600, -50, 50], rearBody: [-850, 0, -50, 50], hingeLimitRad: 0.61,
  legs: [{ toRad: 0.5, durationS: 1 }], obstacles: [{ id: "far", rect: [3000, 3100, 0, 100] }],
};
const REJECTED = { witness: null, check: { ok: false, reason: "shape" } };
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

it.each(["checks.steerSlew", "articulated steering", "G-474"])("is found by %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("checks.steerSlew");
});

it("solves once, then replays a stored receipt without solving", async () => {
  const answer = await checks.steerSlew(input);
  expect(answer.check).toEqual({ ok: true, verdict: "clear", checkedRange: { leg: 0, toRad: 0.5 } });
  expect(solve).toHaveBeenCalledTimes(1);
  expect(await checks.steerSlew(input, { witness: plain(answer.witness) })).toEqual(answer);
  expect(solve).toHaveBeenCalledTimes(1);
});

it("never solves in place of a receipt it can't read, and never runs its getters", async () => {
  const { witness } = await checks.steerSlew(input) as { witness: Record<string, unknown> };
  solve.mockClear();
  const read = jest.fn(() => witness), sparse: unknown[] = [];
  sparse.length = 2;
  const bad: unknown[] = [
    null, {}, { witness: undefined }, { witness: null }, { witness: {} }, { witness: { ...witness, extra: 1 } }, { witness: { ...witness, assumes: sparse } },
    { get witness() { return read(); } }, Object.create({ witness }),
    { witness: Object.defineProperty({ ...witness }, "travel", { enumerable: true, get: read }) },
  ];
  for (const replay of bad) expect(await checks.steerSlew(input, replay as { witness: unknown })).toEqual(REJECTED);
  expect(await checks.steerSlew({ ...input, axleSpanMm: 600 }, { witness })).toEqual({ witness: null, check: { ok: false, reason: "receiving" } });
  expect(await checks.steerSlew(input, { witness: { ...witness, digest: "sha384:0" } })).toEqual({ witness: null, check: { ok: false, reason: "seal" } });
  expect(solve).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("refuses a declaration with a getter, a gap or a misspelled field", async () => {
  const read = jest.fn(() => 500), legs: SteerSlewInput["legs"][number][] = [];
  legs.length = 1;
  for (const wrong of [{ ...input, get axleSpanMm() { return read(); } }, { ...input, legs }, { ...input, hingeLimit: 1 }])
    expect(await checks.steerSlew(wrong)).toEqual(REJECTED);
  expect(read).not.toHaveBeenCalled();
});

it("answers about the declaration and receipt as they were when it was called", async () => {
  const answer = await checks.steerSlew(input), mine = plain(input) as { axleSpanMm: number } & SteerSlewInput;
  const replay = { witness: plain(answer.witness) }, stored = replay.witness as { verdict?: string; assumes: string[] };
  const fresh = checks.steerSlew(mine), replayed = checks.steerSlew(mine, replay);
  mine.axleSpanMm = 900;
  stored.assumes[0] = "changed";
  replay.witness = null;
  expect(await fresh).toEqual(answer);
  expect(await replayed).toEqual(answer);
});

it("records what G-474 prints, from the example's own declarations", async () => {
  const asked = jest.spyOn(checks, "steerSlew");
  const model: ModelState = { modelId: "g474", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads), values: {}, scriptHash: "sha256:g474" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  expect(out.steps).toBe(0);
  // Each case is solved, then replayed: the replay is the answer that counts.
  const calls = asked.mock.calls.filter(([, replay]) => replay !== undefined);
  const answers = await Promise.all(asked.mock.results.filter((_, i) => asked.mock.calls[i]?.[1] !== undefined).map((r) => r.value as ReturnType<typeof checks.steerSlew>));
  const rows = answers.map(({ witness, check }, i) => {
    if (!check.ok) throw new Error(check.reason);
    const { obstacles } = witness as moves.SteerSlewWitness;
    return { label: out.report?.[i]?.label, input: calls[i]?.[0], verdict: check.verdict, checkedRange: check.checkedRange, cells: obstacles.cells.length, contact: obstacles.contact };
  });
  expect(out.report?.map((row) => row.value)).toEqual(rows.map((row) => row.verdict));
  expect(rows).toMatchObject([
    { verdict: "clear", contact: null }, { verdict: "blocked", contact: { obstacle: "post", body: "front" } },
    { verdict: "not proven", contact: null }, { verdict: "clear", cells: 2, checkedRange: { leg: 0, toRad: 0.1 } },
  ]);
  if (process.env.RECORD_STEER_SLEW === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-steer-slew.recorded.ts"), `// SPDX-License-Identifier: Apache-2.0
// Recorded from the check-steer-slew example by packages/bim-script/__tests__/steer-slew-check.test.ts with RECORD_STEER_SLEW=1. Don't edit it by hand.
type Rect = readonly [number, number, number, number];
interface RecordedSlew {
  readonly label: string;
  readonly input: {
    readonly axleSpanMm: number; readonly frontBody: Rect; readonly rearBody: Rect; readonly hingeLimitRad: number;
    readonly legs: readonly { readonly toRad: number; readonly durationS: number }[]; readonly obstacles: readonly { readonly id: string; readonly rect: Rect }[];
  };
  readonly verdict: "clear" | "blocked" | "not proven";
  readonly checkedRange: { readonly leg: number; readonly toRad: number } | null;
  readonly cells: number;
  readonly contact: { readonly leg: number; readonly atRad: number; readonly body: "front" | "rear"; readonly obstacle: string; readonly pointMm: readonly [number, number] } | null;
}

export const RECORDED_SLEWS: readonly RecordedSlew[] = ${JSON.stringify(rows, null, 2)};
`);
    return;
  }
  expect(RECORDED_SLEWS).toEqual(plain(rows));
});
