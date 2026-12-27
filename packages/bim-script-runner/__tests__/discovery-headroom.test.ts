/**
 * @jest-environment node
 *
 * A discovery query shares its memory cap with the reference it reads. Once
 * that nearly fills it, whether a search passes comes down to when V8 collects
 * garbage. This counts what is still in use after a full collection, which is
 * the same on every run. The child runs with a script's larger cap here: close
 * to its limit, V8 also drops compiled code, which would hide the growth.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DISCOVERY_CAPS } from "@permitzip/bim-script";
import { buildScriptRunner } from "../src/build";
import { childEnv, childNodeArgs, SCRIPT_RUNNER_CAPS } from "../src/protocol";

/** The reference and its catalog use about 24 MB. The kernel's commands or one add-on's code would add more than the rest. */
const MOST_USED_AT_START_MB = 32;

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
      throw new Error(`Discovery starts with ${usedMb.toFixed(1)} of its ${DISCOVERY_CAPS.memoryMb} MB in use, over the ${MOST_USED_AT_START_MB} MB this test allows. First look for a new import: the reference reads the kernel, bim-calc and the library only through bim-script's reference-source.ts, and lookup-child.ts must not load an add-on. If the reference's own text has grown this much, keep less of it in memory before the ready signal.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
