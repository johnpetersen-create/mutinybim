#!/usr/bin/env node
/**
 * Refreshes tools/jest/durations.json, the seconds each unit-test suite takes,
 * which the sequencer uses to split CI's shards evenly. Feed it the results
 * of a full run (or of each shard); suites it doesn't mention keep their old
 * value, and suites that no longer exist are dropped.
 *
 *   npx jest --json --outputFile=jest-results.json
 *   node tools/jest/durations.cjs jest-results.json [more-results.json ...]
 *
 * Only the ratios matter, so a local run serves. Suites under 2 s are left
 * out and counted as UNMEASURED in sequencer.cjs.
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const FILE = path.join(__dirname, "durations.json");
const MIN_SECONDS = 2;

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node tools/jest/durations.cjs <jest --json results> [...]");
  process.exit(2);
}
const durations = JSON.parse(fs.readFileSync(FILE, "utf8"));
for (const file of files) {
  for (const suite of JSON.parse(fs.readFileSync(file, "utf8")).testResults) {
    if (!suite.startTime || !suite.endTime) continue;
    const name = path.relative(ROOT, suite.name).split(path.sep).join("/");
    durations[name] = (suite.endTime - suite.startTime) / 1000;
  }
}
const kept = {};
for (const name of Object.keys(durations).sort()) {
  if (durations[name] >= MIN_SECONDS && fs.existsSync(path.join(ROOT, name))) kept[name] = Math.round(durations[name]);
}
fs.writeFileSync(FILE, `${JSON.stringify(kept, null, 2)}\n`);
console.log(`${path.relative(ROOT, FILE)}: ${Object.keys(kept).length} suites of ${MIN_SECONDS} s or more`);
