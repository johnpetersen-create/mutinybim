/**
 * @jest-environment node
 *
 * A script can check for clashes, edit, and check again (#483). Its checks share one index, moved along by each edit,
 * and the same question on the same model is answered once. Every answer must be the one an index built from nothing gives.
 */
import { DEFAULT_SETTINGS, executeCommand, importedBodiesChanged, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine } from "@permitzip/bim-lint";
import { checks, defineScript, runScript, sliceModel, type ScriptContext } from "../src";
import { evaluateClashes, evaluateClashReport, type RawClashReportOptions } from "../src/kit-checks";

const cabinet = {
  familyName: "Cabinet", typeName: "Standard", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  source: { kind: "builtin", libraryVersion: "test" },
};
const place = (id: string, x: number) => ({ type: "place_part", partId: id, typeId: "cabinet", levelId: "l1", position: { x, y: 0 }, mark: id, partType: cabinet });
const wall = (id: string, x: number) => ({
  type: "create_element", elementId: id, levelId: "l1", kind: "wall",
  placement: { kind: "line", start: { x, y: -1000 }, end: { x, y: 1000 } }, size: { heightMm: 3000, thicknessMm: 100 },
});

function apply(model: ModelState, ...commands: unknown[]): ModelState {
  return commands.reduce<ModelState>((at, command) => {
    const made = withUpgradePolicy(() => true, () => executeCommand(at, command as Command));
    if (!made.ok) throw new Error(made.error.message);
    return made.model;
  }, model);
}

const base = apply(
  { modelId: "repeat", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
  // p0 and p1 overlap, and w1 runs through p2. p3 stands clear of everything.
  place("p0", 0), place("p1", 500), place("p2", 3000), place("p3", 6000), wall("w1", 3000), wall("w2", 9000),
);

async function run(body: (ctx: ScriptContext) => void): Promise<void> {
  const script = defineScript({ kind: "transaction", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("ran", 1); } });
  await runScript(script, { slice: sliceModel(base, script.manifest.reads), values: {}, scriptHash: "repeat" });
}

/** The same question put to an index built from nothing. */
const fresh = (model: ModelState, options: RawClashReportOptions = {}, touched: readonly string[] = []) =>
  evaluateClashes(model, options, touched, sliceModel(base, { all: true }));
const hard = (list: readonly { rule: string; elementIds: readonly string[] }[]) =>
  list.filter((f) => f.rule.startsWith("clash")).map((f) => [...f.elementIds].sort().join("+")).sort();

/** Moves p3 onto the second wall: a clash that wasn't there. */
const intoWall = { type: "move_elements", ids: ["p3"], delta: { x: 3000, y: 0 } } as unknown as Command;

let builds: jest.SpyInstance;
let checked: jest.SpyInstance;
beforeEach(() => {
  builds = jest.spyOn(LintEngine.prototype, "buildSteps");
  checked = jest.spyOn(LintEngine.prototype, "checkSteps");
});
afterEach(() => jest.restoreAllMocks());

it("answers the same question once, and both answers are the full one", async () => {
  const answers: unknown[] = [];
  await run((ctx) => { answers.push(checks.clashes(ctx), checks.clashes(ctx)); });
  expect([builds.mock.calls.length, checked.mock.calls.length]).toEqual([1, 1]);
  expect(answers[0]).toEqual(fresh(base));
  expect(answers[1]).toEqual(answers[0]);
  expect(hard(answers[1] as never)).toEqual(["p0+p1", "p2+w1"]);
});

it("finds a clash the script just made, and drops one it just cleared, without a second index", async () => {
  const after: string[][] = [];
  await run((ctx) => {
    checks.clashes(ctx);
    ctx.edit(intoWall);
    after.push(hard(checks.clashes(ctx)));
    ctx.edit({ type: "delete_elements", ids: ["p1"], policy: "cascade" } as unknown as Command);
    after.push(hard(checks.clashes(ctx)));
    ctx.edit(place("p4", 300) as unknown as Command);
    after.push(hard(checks.clashes(ctx)));
  });
  expect(builds).toHaveBeenCalledTimes(1);
  expect(after).toEqual([["p0+p1", "p2+w1", "p3+w2"], ["p2+w1", "p3+w2"], ["p0+p4", "p2+w1", "p3+w2"]]);
});

const moved = apply(base, intoWall);
it("agrees with an index built from nothing after an edit", async () => {
  let got: unknown;
  await run((ctx) => { checks.clashes(ctx); ctx.edit(intoWall); got = checks.clashes(ctx); });
  expect(got).toEqual(fresh(moved));
});

it("never answers one scope or option with another's findings", async () => {
  const asked: RawClashReportOptions[] = [
    {}, { ids: ["p0"] }, { ids: ["p2"] }, { types: ["hard"] }, { minSeverity: "error" }, { skipRules: ["clash-hard"] }, { onlyRules: ["clash-hard"] }, { scope: "touched" }, {},
  ];
  const got: unknown[] = [];
  await run((ctx) => { ctx.edit(intoWall); for (const options of asked) got.push(checks.clashes(ctx, options as never)); });
  expect(got).toEqual(asked.map((options) => fresh(moved, options, ["p3"])));
  // Everything, p0, p2 and no hard clashes: four different answers.
  expect(new Set(got.map((list) => JSON.stringify(list))).size).toBe(4);
});

it("reports the same as from nothing, compared with the model the script was given", async () => {
  const got: unknown[] = [];
  await run((ctx) => {
    ctx.edit(intoWall);
    got.push(checks.clashReport(ctx), checks.clashReport(ctx), checks.clashReport(ctx, { compare: true }), checks.clashes(ctx));
  });
  const slice = sliceModel(base, { all: true });
  const plain = evaluateClashReport(moved, {}, ["p3"], slice);
  expect(got).toEqual([plain, plain, evaluateClashReport(moved, { compare: true }, ["p3"], slice), fresh(moved, {}, ["p3"])]);
});

it("shares one check between clashes and clashReport", async () => {
  await run((ctx) => { checks.clashes(ctx); checks.clashReport(ctx); });
  expect([builds.mock.calls.length, checked.mock.calls.length]).toEqual([1, 1]);
});

it("keeps its answer whole when the script changes the list it got", async () => {
  const counts: number[] = [];
  await run((ctx) => {
    const first = checks.clashes(ctx) as unknown[];
    counts.push(first.length);
    first.length = 0;
    counts.push(checks.clashes(ctx).length);
  });
  expect(counts[1]).toBe(counts[0]);
  expect(counts[0]).toBeGreaterThan(0);
});

it("checks again once a part's shape has loaded, though nothing was edited", async () => {
  await run((ctx) => { checks.clashes(ctx); importedBodiesChanged(); checks.clashes(ctx); });
  expect(checked).toHaveBeenCalledTimes(2);
});

it("shares nothing between two scripts", async () => {
  await run((ctx) => { checks.clashes(ctx); });
  await run((ctx) => { checks.clashes(ctx); });
  expect([builds.mock.calls.length, checked.mock.calls.length]).toEqual([2, 2]);
});
