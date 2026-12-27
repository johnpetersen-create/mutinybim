/**
 * @jest-environment node
 *
 * A discovery query shares its memory cap with the kit and the reference it
 * reads. Once those nearly fill it, whether a search passes comes down to when
 * V8 collects garbage. This counts what is still in use after a full
 * collection, which is the same on every run. The child runs with a script's
 * larger cap here: close to its limit, V8 also drops compiled code, which
 * would hide the growth.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DISCOVERY_CAPS } from "@permitzip/bim-script";
import { buildScriptRunner } from "../src/build";
import { childEnv, childNodeArgs, SCRIPT_RUNNER_CAPS } from "../src/protocol";

/** Leaves a query 24 MB for its answers, their copies and garbage not yet collected. */
const MOST_USED_AT_START_MB = 104;

/** Reports the heap in use when the child says it is ready, before any query. */
const MEASURE = `
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (text, ...rest) => {
  if (String(text).startsWith('{"ready"')) { gc(); gc(); process.stderr.write("used " + process.memoryUsage().heapUsed); }
  return write(text, ...rest);
};
`;

it("starts a discovery query with room to work under its memory cap", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "discovery-headroom-")));
  try {
    const { child } = await buildScriptRunner(join(dir, "lib"), resolve(__dirname, "../../.."), { optInAddOns: [] });
    const measure = join(dir, "measure.cjs");
    writeFileSync(measure, MEASURE);
    const result = spawnSync(process.execPath, ["--expose-gc", `--allow-fs-read=${measure}`, "--require", measure, ...childNodeArgs(SCRIPT_RUNNER_CAPS, child), "--discovery"], {
      env: childEnv(), encoding: "utf8", input: JSON.stringify({ discover: "k => 1", offset: 0, addOns: [] }),
    });
    expect(result.stdout).toContain('"ok":true');
    const usedMb = Number(/used (\d+)/.exec(result.stderr)?.[1]) / 1048576;
    expect(usedMb).toBeGreaterThan(0);
    if (usedMb > MOST_USED_AT_START_MB) {
      throw new Error(`Discovery starts with ${usedMb.toFixed(1)} of its ${DISCOVERY_CAPS.memoryMb} MB in use, over the ${MOST_USED_AT_START_MB} MB this test allows. Searches will soon fail at random with "Discovery hit the memory limit". Make the script child load or keep less before it is ready (bim-script-runner's child.ts and build.ts). Don't raise either number.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
