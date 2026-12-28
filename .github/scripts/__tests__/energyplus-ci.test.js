/** @jest-environment node */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../../..");

it("runs the tests that use the EnergyPlus binary in the job that installs it", () => {
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const job = ci.split("\n  energyplus:\n")[1].split(/\n  \w[\w-]*:\n/)[0];
  const command = job.replace(/\\\n\s*/g, " ").match(/npx jest (.+)/)[1];
  const args = command.split(/\s+/);

  // The regular Jest shards can pass with every native case skipped.
  for (const pack of ["bim-mcp", "bim-pack-thermal"]) {
    const dir = `packages/${pack}/__tests__`;
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (!name.endsWith(".test.ts")) continue;
      const file = `${dir}/${name}`;
      if (fs.readFileSync(path.join(root, file), "utf8").includes("MUTINYBIM_ENERGYPLUS_BIN")) {
        expect(args).toContain(file);
      }
    }
  }
});
