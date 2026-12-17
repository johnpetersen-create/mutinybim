const path = require("node:path");
const JestSequencer = require("@jest/test-sequencer").default;

const scale = "packages/bim-kernel/__tests__/scale-equivalence.test.ts";
const examples = "packages/bim-mcp/__tests__/examples-run.test.ts";
const assistant = "apps/mutinybim-web/__tests__/assistant-scripts.test.ts";

// These three long suites have repeatedly timed out together on shard 2 (#1202).
// Let Jest own hashing and sorting. Only separate them when that collision recurs.
module.exports = class TestSequencer extends JestSequencer {
  shard(tests, options) {
    const selected = super.shard(tests, options);
    if (options.shardCount !== 2) return selected;

    // Both runners must make the same decision, including for filtered test runs.
    const first = options.shardIndex === 1;
    const onFirst = new Set(first ? selected : []);
    const second = first ? tests.filter(test => !onFirst.has(test)) : selected;
    const byPath = new Map(second.map(test => [
      path.relative(test.context.config.rootDir, test.path).split(path.sep).join("/"),
      test,
    ]));
    if (!byPath.has(scale) || !byPath.has(examples) || !byPath.has(assistant)) return selected;
    // The full example replay now takes longer than scale and assistant combined.
    // Keep it away from the assistant suite. The first runner has spare capacity.
    const move = [byPath.get(scale), byPath.get(examples)];
    return first ? [...selected, ...move] : selected.filter(test => !move.includes(test));
  }
};
