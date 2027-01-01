/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readIfcFile } from "@permitzip/bim-ifc";
import { cutInput } from "../src/ifc-plan-input";
import { placement } from "../src/ifc-references";
import { linkedReaderLaunch, packageLinkedReader, packagePlanWorker } from "../src/ifc-plan-package";
import { webChildProcessReader } from "../src/ifc-proposals";

// Lets one test point the server at a reader packaged in its own folder.
jest.mock("../src/ifc-plan-package", () => {
  const real = jest.requireActual<typeof import("../src/ifc-plan-package")>("../src/ifc-plan-package");
  return { ...real, linkedReaderLaunch: jest.fn(real.linkedReaderLaunch) };
});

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
    const run = (file: string) => promisify(execFile)(process.execPath,
      ["--max-old-space-size=1536", worker, file, JSON.stringify(spec)], {
        cwd: dir, env: { PATH: process.env.PATH, TMPDIR: dir }, timeout: 45_000, killSignal: "SIGKILL",
      });
    const { stdout } = await run(file);
    expect(JSON.parse(stdout).plan).toMatchObject({
      id: "studio", bounds: { min: { x: -5315, y: -2134 }, max: { x: -3182, y: -2007 } },
    });

    const fixture = await readFile(file, "utf8");
    const sample = join(dir, "sample.ifc");
    // A stray direction in the body emits a web-ifc diagnostic alongside the valid extrusion.
    await writeFile(sample, fixture.replace("(#46)", "(#46,#11)"));
    const noisy = await run(sample);
    expect(noisy.stderr).toContain("[WEB-IFC]");
    expect(JSON.parse(noisy.stdout).plan.layers).toEqual(JSON.parse(stdout).plan.layers);

    // Nothing in the file has a shape: there is nothing to misplace, so the plan is empty.
    await writeFile(sample, fixture.replace("#49,#48,", "#49,$,"));
    expect(JSON.parse((await run(sample)).stdout).plan).toMatchObject({ id: "studio", layers: [] });

    // Its storeys can be listed, but a body no mesh can be read from still draws nothing at all.
    await writeFile(sample, fixture.replace("(#46)", "(#90)").replace("ENDSEC;\nEND-ISO", "#90=IFCFACETEDBREP(#91);\n#91=IFCCLOSEDSHELL(());\nENDSEC;\nEND-ISO"));
    expect(JSON.parse((await run(sample)).stdout)).toEqual({ failure: "frame" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

test("the plan worker accepts host placements and rejects incomplete matrices", () => {
  const input = { id: "studio", label: "Entry", discipline: "architecture", cut: { kind: "plan", level: "Level 1", cutHeightMm: 1200 } };
  const matrix = placement({ x: 2, y: 0, z: 0, rotationDeg: 90 });
  expect(cutInput.parse({ ...input, placement: matrix }).placement).toEqual(matrix);
  expect(cutInput.parse({ ...input, placement: null }).placement).toBeNull();
  expect(cutInput.safeParse({ ...input, placement: matrix?.slice(1) }).success).toBe(false);
  expect(cutInput.safeParse({ ...input, placement: matrix?.map(row => row.slice(1)) }).success).toBe(false);
});

test("a proposal reads the file with the packaged reader, without tsx, and still checks the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ifc-reader-"));
  try {
    expect(linkedReaderLaunch(dir)).toEqual({ worker: expect.stringMatching(/linked-read\.ts$/), loader: ["--import", "tsx"] });
    const file = await packageLinkedReader(dir);
    await expect(packageLinkedReader(dir)).rejects.toMatchObject({ code: "EEXIST" });
    const packaged = linkedReaderLaunch(dir);
    expect(packaged).toEqual({ worker: file, loader: [] });
    jest.mocked(linkedReaderLaunch).mockClear().mockReturnValue(packaged);

    const bytes = await readFile(new URL("../../../scripts/bim/services.ifc", import.meta.url));
    const ifcPath = join(dir, "services.ifc");
    await writeFile(ifcPath, bytes);
    const read = { sourceId: "services", label: "Services", disciplines: ["mechanical", "plumbing"], collectObjectEvidence: true };
    const run = (expectedSha256: string) => webChildProcessReader({ ifcPath, expectedSha256, read }).result;
    const source = readIfcFile(bytes.toString("utf8"), `sha384:${createHash("sha384").update(bytes).digest("hex")}`, read);
    expect(source.products.length).toBeGreaterThan(0);
    expect(await run(createHash("sha256").update(bytes).digest("hex"))).toEqual(source);
    await expect(run("0".repeat(64))).rejects.toThrow(/no longer matches/);
    expect(linkedReaderLaunch).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
