/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { packagePlanWorker } from "../src/ifc-plan-package";

test("the packaged plan worker cuts a rotated IFC without a TS loader, shared cache or host credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ifc-worker-"));
  try {
    const worker = await packagePlanWorker(dir);
    await expect(packagePlanWorker(dir)).rejects.toMatchObject({ code: "EEXIST" });
    const file = fileURLToPath(new URL("../../../scripts/bim/studio.ifc", import.meta.url));
    const spec = {
      id: "studio", label: "Entry", discipline: "architecture",
      placement: [[0, -1, 0, 2], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
      cut: { kind: "plan", level: "Level 1", cutHeightMm: 1200 },
    };
    const { stdout } = await promisify(execFile)(process.execPath,
      ["--max-old-space-size=1536", worker, file, JSON.stringify(spec)], {
        cwd: dir, env: { PATH: process.env.PATH, TMPDIR: dir }, timeout: 45_000, killSignal: "SIGKILL",
      });
    expect(JSON.parse(stdout).plan).toMatchObject({
      id: "studio", bounds: { min: { x: -5315, y: -2134 }, max: { x: -3182, y: -2007 } },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
