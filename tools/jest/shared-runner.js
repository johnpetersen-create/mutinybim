// Share only the default checkout build. Explicit outputs, installed packages,
// custom path maps and opt-in inventories must still get their own builds.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = path.resolve(__dirname, "../..");
const BUILD = "../../packages/bim-script-runner/src/build";

export async function sharedRunner(folder, build) {
  fs.mkdirSync(folder, { recursive: true });
  const dir = path.join(fs.realpathSync(folder), "script-runner");
  const partial = dir + ".building";
  const deadline = Date.now() + 120_000;
  while (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(partial);
    } catch (err) {
      if (err.code !== "EEXIST" || Date.now() >= deadline) throw err;
      await delay(50);
      continue;
    }
    try {
      // Another worker may have published between existsSync and mkdirSync.
      if (!fs.existsSync(dir)) {
        await build(partial, ROOT);
        fs.renameSync(partial, dir);
      }
    } finally {
      fs.rmSync(partial, { recursive: true, force: true });
    }
  }
  return { runner: path.join(dir, "script-runner.cjs"), child: path.join(dir, "script-child.cjs"), inventory: path.join(dir, "opt-in-addons.json"), optInAddOns: [] };
}

const folder = process.env.MUTINYBIM_JEST_RUN_FOLDER;
if (folder && !expect.getState().testPath.includes(path.join("packages", "bim-script-runner"))) {
  jest.doMock(BUILD, () => {
    const actual = jest.requireActual(BUILD);
    return {
      ...actual,
      buildScriptRunner(out, root, options) {
        if (root !== ROOT || options?.tsconfig !== undefined || options?.optInAddOns !== undefined || process.env.MUTINYBIM_OPT_IN_ADDONS ||
            !path.basename(path.dirname(out)).startsWith("mutinybim-script-runner-") || path.basename(out) !== "lib") {
          return actual.buildScriptRunner(out, root, options);
        }
        return sharedRunner(folder, actual.buildScriptRunner);
      },
    };
  });
}
