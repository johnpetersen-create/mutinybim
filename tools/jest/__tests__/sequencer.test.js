/** @jest-environment node */
// @mutinybim-bare-kernel
import path from "node:path";
import config from "../../../jest.config.cjs";
import durations from "../durations.json";
import Sequencer from "../sequencer.cjs";
const rootDir = path.resolve(__dirname, "../../..");

const scale = "packages/bim-kernel/__tests__/scale-equivalence.test.ts";
const examples = "packages/bim-mcp/__tests__/examples-run.test.ts";
const assistant = "apps/mutinybim-web/__tests__/assistant-scripts.test.ts";
const heavy = [scale, examples, assistant];
const others = Array.from({ length: 40 }, (_, i) => `unmeasured/other-${i}.test.ts`);
const measured = Object.keys(durations);

const relative = (test) => path.relative(rootDir, test.path).split(path.sep).join("/");
const asTests = (paths) => paths.map(file => ({ path: path.join(rootDir, file), context: { config: { rootDir, cache: false }, hasteFS: { getSize: () => 1 } } }));

function partition(paths, shardCount) {
  const tests = asTests(paths);
  const sequencer = new Sequencer();
  return Array.from({ length: shardCount }, (_, i) => sequencer.shard(tests, { shardIndex: i + 1, shardCount }).map(relative));
}

const seconds = (shard) => shard.reduce((sum, file) => sum + (durations[file] ?? 0.65), 0);

it("is the sequencer Jest runs, with measured times for the longest suites", () => {
  expect(config.testSequencer).toBe("<rootDir>/tools/jest/sequencer.cjs");
  for (const file of heavy) expect(durations[file]).toBeGreaterThan(100);
});

it.each([
  ["every measured suite and unmeasured ones", [...measured, ...others], 2],
  ["three shards", [...measured, ...others], 3],
  ["one shard", [...heavy, ...others], 1],
  ["only unmeasured suites", others, 2],
  ["examples filtered out", [...others, scale, assistant], 2],
  ["empty selection", [], 2],
])("puts each file on exactly one shard: %s", (_case, paths, count) => {
  const shards = partition(paths, count);
  expect(shards.flat().sort()).toEqual([...paths].sort());
  // Every runner gets the same split whatever order Jest found the files in.
  expect(partition([...paths].reverse(), count)).toEqual(shards);
});

it("splits the measured time evenly and keeps the longest suites apart", () => {
  for (const count of [2, 3]) {
    const shards = partition([...measured, ...others], count);
    const times = shards.map(seconds);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(10);
    const of = (file) => shards.findIndex(shard => shard.includes(file));
    expect(of(examples)).not.toBe(of(assistant));
    if (count === 3) expect(new Set(heavy.map(of)).size).toBe(3);
  }
});

it("starts the long suites first, after any that failed last time, and keeps Jest's order for the rest", () => {
  const sequencer = new Sequencer();
  sequencer.hasFailed = (test) => relative(test) === others[1];
  const sorted = sequencer.sort(asTests([others[0], scale, others[1], examples, others[2], assistant])).map(relative);
  expect(sorted.slice(0, 4)).toEqual([others[1], examples, assistant, scale]);
  expect(sorted.slice(4).sort()).toEqual([others[0], others[2]]);
});
