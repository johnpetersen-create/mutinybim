/**
 * @jest-environment node
 *
 * The checks behind a pull request page read a whole model on the thread that
 * answers everyone. The first ones after a start also build the solid of every
 * part type they meet, which for a model of many types took most of a minute.
 * They run in turns, one solid or element at a time, with the same answer.
 */
import { MeshCache, type SolidEngine } from "@permitzip/bim-geometry";
import { exampleRooftopUnit, setPartMeshProvider, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { LintEngine, ProposalCheckReuse, mergeProposalChecks, mergeProposalChecksAsync } from "../src";
import { FT, IN, Model, RETURN, SUPPLY } from "./fixtures";

const UNITS = 8;
/** Each type has its own length, so no solid is another's. The intersection is a shape only the solid engine can give. */
const unitType = (n: number): PartTypeDefinition => {
  const unit = exampleRooftopUnit();
  const { model } = unit;
  if (!model || "schema" in model) throw new Error("expected the sketch example");
  return {
    ...unit, typeName: `Unit ${n}`, typeValues: { ...unit.typeValues, length: (90 + n) * IN },
    model: { ...model, features: [...model.features, { kind: "extrude", id: "trim", name: "Trim", operation: "intersect", sketch: "footprint", start: 0, end: 5000 }] },
  };
};

/** Units of `UNITS` part types in a row, each with a duct through its casing. */
function units(): { head: Model["head"]; changed: string[] } {
  const m = new Model();
  const changed: string[] = [];
  for (let n = 0; n < UNITS; n += 1) {
    const x = 20 + n * 40;
    changed.push(...m.ok({ type: "place_part", partId: `rtu-${n}`, typeId: `unit-${n}`, partType: unitType(n), levelId: "lvl-roof", position: { x: x * FT, y: 20 * FT }, mark: `RTU-${n}` }));
    changed.push(...m.duct(`sa${n}`, SUPPLY, [[x - 1, 20], [x + 1, 20]], (34 * IN) / FT, { shape: "rect", width: 6 * IN, height: 4 * IN }, "lvl-roof"));
  }
  return { head: m.head, changed };
}

/** Two branches of one model, each with its own crossing. */
function branches() {
  const main = new Model();
  for (let i = 0; i < 6; i += 1) main.duct(`sa${i}`, SUPPLY, [[10, 10 + i * 40], [50, 10 + i * 40]], 9);
  return [0, 1].map((b) => {
    const m = new Model(false);
    m.head = { ...main.head, modelId: `${main.head.modelId}~b${b}` };
    const changed = m.duct(`ra${b}`, RETURN, [[30, b * 40], [30, 30 + b * 40]], 9);
    return { head: m.head, changed };
  });
}

/** Every step takes longer than a turn, so each pause the checks offer is taken. */
function pauseAlways(): void {
  let now = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (now += 50));
}

afterEach(() => {
  jest.restoreAllMocks();
  setPartMeshProvider(null);
});

it("builds one part's solid at a time, and answers others between two", async () => {
  const engine = await nodeManifoldEngine();
  const turns: number[] = [0];
  const counted: SolidEngine = { ...engine, convexPieces: (program, options) => { turns[turns.length - 1]! += 1; return engine.convexPieces(program, options); } };
  const { head, changed } = units();
  setPartMeshProvider(new MeshCache(counted));
  pauseAlways();
  let on = true;
  const other = () => { turns.push(0); if (on) setTimeout(other, 0); };
  setTimeout(other, 0);
  const checks = await mergeProposalChecksAsync(head, changed);
  on = false;
  expect(turns.reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(UNITS);
  expect(Math.max(...turns)).toBe(1);
  expect(checks.checks.clash.error).toBeGreaterThanOrEqual(UNITS);
  expect(checks).toEqual(mergeProposalChecks(head, changed));
}, 60_000);

it("gives two checks that overlap the answer each gives alone, on one kept index", async () => {
  const [a, b] = branches();
  const alone = [a, b].map((x) => mergeProposalChecks(x!.head, x!.changed));
  expect(alone.map((c) => c.checks.clash.error)).toEqual([1, 1]);
  const reuse = new ProposalCheckReuse();
  // Hold an index first, so both would move it.
  mergeProposalChecks(a!.head, [], { reuse });
  mergeProposalChecks(a!.head, a!.changed.slice(0, 1), { reuse, top: 1 });
  pauseAlways();
  // No queue: the second starts in the first one's pauses. A check in one piece comes in between too.
  const together = { reuse, queue: <T,>(work: () => Promise<T>) => work() };
  const steps = LintEngine.prototype.checkSteps;
  let inOnePiece: unknown;
  jest.spyOn(LintEngine.prototype, "checkSteps").mockImplementationOnce(function* (this: LintEngine, options) {
    yield;
    inOnePiece = mergeProposalChecks(b!.head, b!.changed, { reuse, top: 9 });
    return yield* steps.call(this, options);
  });
  const both = await Promise.all([a, b].map((x) => mergeProposalChecksAsync(x!.head, x!.changed, together)));
  expect(both).toEqual(alone);
  expect(inOnePiece).toEqual(alone[1]);
  // The index kept afterwards stands at the model it says it does.
  for (const [i, x] of [a, b].entries()) expect(mergeProposalChecks(x!.head, x!.changed, { reuse, top: 8 })).toEqual(alone[i]);
});

it("runs one check at a time, shares one run between two who ask the same, and lets a kept answer through", async () => {
  const [a, b] = branches();
  const reuse = new ProposalCheckReuse();
  let running = 0, most = 0;
  const steps = LintEngine.prototype.checkSteps;
  const seen = jest.spyOn(LintEngine.prototype, "checkSteps").mockImplementation(function* (this: LintEngine, options) {
    most = Math.max(most, ++running);
    try { yield; return yield* steps.call(this, options); } finally { running -= 1; }
  });
  pauseAlways();
  await mergeProposalChecksAsync(a!.head, a!.changed, { reuse });
  const order: string[] = [];
  const ask = (name: string, x: typeof a) => mergeProposalChecksAsync(x!.head, x!.changed, { reuse }).then((c) => { order.push(name); return c; });
  const [one, two] = await Promise.all([ask("first", b), ask("second", b), ask("kept", a)]);
  expect(one).toEqual(two);
  expect(order).toEqual(["kept", "first", "second"]);
  expect(seen).toHaveBeenCalledTimes(2);
  expect(most).toBe(1);
});

it("stops at the next step once told to, and the next check answers as it should", async () => {
  const [a, b] = branches();
  const reuse = new ProposalCheckReuse();
  const stop = new AbortController();
  const steps = LintEngine.prototype.checkSteps;
  let ended = false;
  jest.spyOn(LintEngine.prototype, "checkSteps").mockImplementationOnce(function* (this: LintEngine, options) {
    stop.abort(new Error("newer revision"));
    yield;
    ended = true;
    return yield* steps.call(this, options);
  });
  await expect(mergeProposalChecksAsync(a!.head, a!.changed, { reuse }, stop.signal)).rejects.toThrow("newer revision");
  expect(ended).toBe(false);
  expect(await mergeProposalChecksAsync(b!.head, b!.changed, { reuse })).toEqual(mergeProposalChecks(b!.head, b!.changed));
});
