/** @jest-environment node */
// @mutinybim-bare-kernel
import path from "node:path";
import config from "../../../jest.config.cjs";
import Sequencer from "../sequencer.cjs";
const JestSequencer = require("@jest/test-sequencer").default;
const rootDir = path.resolve(__dirname, "../../..");

const scale = "packages/bim-kernel/__tests__/scale-equivalence.test.ts";
const examples = "packages/bim-mcp/__tests__/examples-run.test.ts";
const assistant = "apps/mutinybim-web/__tests__/assistant-scripts.test.ts";
const heavy = [scale, examples, assistant];
// These three sort ahead of the heavy suites in Jest's default hash partition.
const others = ["other-0.test.ts", "other-2.test.ts", "other-6.test.ts"];

function partition(SequencerClass, paths, shardCount) {
  const tests = paths.map(file => ({ path: path.join(rootDir, file), context: { config: { rootDir } } }));
  const sequencer = new SequencerClass();
  return Array.from({ length: shardCount }, (_, i) =>
    sequencer.shard(tests, { shardIndex: i + 1, shardCount })
      .map(test => path.relative(rootDir, test.path).split(path.sep).join("/")),
  );
}

it("moves scale-equivalence and examples when the three collide on shard 2, retaining every file exactly once", () => {
  const paths = [...heavy, ...others];
  const [first, second] = partition(JestSequencer, paths, 2);
  expect(second).toEqual(expect.arrayContaining(heavy));
  const shards = partition(Sequencer, paths, 2);
  expect(shards.flat().sort()).toEqual([...paths].sort());
  expect(shards).toEqual([[...first, scale, examples], second.filter(file => file !== scale && file !== examples)]);
  expect(config.testSequencer).toBe("<rootDir>/tools/jest/sequencer.cjs");
  expect(Sequencer.prototype.sort).toBe(JestSequencer.prototype.sort);
});

it.each([
  ["already split", heavy, 2],
  ["all on shard 1", [...heavy, "other-1.test.ts", "other-13.test.ts"], 2],
  ["examples filtered out", [...others, scale, assistant], 2],
  ["assistant filtered out", [...others, scale, examples], 2],
  ["scale filtered out", [...others, examples, assistant], 2],
  ["one shard", [...heavy, ...others], 1],
  ["three shards", [...heavy, ...others], 3],
  ["empty selection", [], 2],
])("keeps the default partition with %s", (_case, paths, count) => {
  expect(partition(Sequencer, paths, count)).toEqual(partition(JestSequencer, paths, count));
});
