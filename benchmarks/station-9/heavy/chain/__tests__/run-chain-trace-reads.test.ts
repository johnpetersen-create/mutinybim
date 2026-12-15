/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * run-chain.mts --trace-reads: each step's run report names what it read (its source file and hash, the reads it
 * declared, the model it was given and the model it ran on), and chain-reads.json names the files the runner read.
 * One tiny synthetic step, so the rebuild doesn't match the export (exit 1); the reports are written before that check.
 * Every digest the trace writes is algorithm-tagged ("sha512:<hex>"); a later untraced run into the same folder
 * removes the trace, so it can't be mistaken for that run's.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(__dirname, "..", "..", "..", "..", "..");
const RUNNER = join(REPO, "benchmarks", "station-9", "heavy", "chain", "run-chain.mts");
const TSX = join(REPO, "node_modules", "tsx", "dist", "cli.mjs");
const sha512 = (data: string | Buffer) => `sha512:${createHash("sha512").update(data).digest("hex")}`;
const DIGEST = /^sha512:[0-9a-f]{128}$/;

const STEP = `import { building, defineScript, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    if (ctx.model.levels().some((l) => l.id === "trace-L1")) { ctx.report("Trace level: already built", { levels: 1 }); return; }
    building.level(ctx, { id: "trace-L1", name: "Trace level", elevation: units.mm(0) });
  },
});
`;

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "run-chain-trace-"));
  writeFileSync(join(dir, "01-trace-step.ts"), STEP);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function run(out: string, flags: readonly string[]) {
  const result = spawnSync(process.execPath, ["--no-warnings", TSX, RUNNER, out, ...flags, join(dir, "01-trace-step.ts")], { cwd: REPO, encoding: "utf8", timeout: 170_000 });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

describe("run-chain --trace-reads", () => {
  test("each step's report names its source, its declared reads and the model it read", () => {
    const out = join(dir, "traced");
    const { status, output } = run(out, ["--trace-reads"]);
    expect({ status, setupError: /SETUP ERROR/.test(output) }).toEqual({ status: 1, setupError: false });
    const steps = JSON.parse(readFileSync(join(out, "chain-steps.json"), "utf8"));
    expect(steps.map((s: any) => s.pass)).toEqual([1, 2]);
    for (const s of steps) {
      expect(s.reads.source).toEqual({ path: expect.stringMatching(/01-trace-step\.ts$/), digest: sha512(STEP) });
      expect(s.reads.declared).toEqual({ levels: true });
      expect(s.reads.slice.digest).toMatch(DIGEST);
      expect(s.reads.modelIn.digest).toMatch(DIGEST);
      // No bare, untagged hash field in the evidence.
      expect(JSON.stringify(s.reads)).not.toMatch(/"sha256"/);
    }
    // The first pass read an empty model; the second read the level the first pass made.
    expect(steps[0].reads.slice.elements).toBe(0);
    expect(steps[1].reads.slice.elements).toBe(1);
    expect(steps[1].reads.modelIn.digest).not.toBe(steps[0].reads.modelIn.digest);

    const reads = JSON.parse(readFileSync(join(out, "chain-reads.json"), "utf8"));
    const paths = reads.runner.map((r: any) => r.path);
    expect(paths).toEqual(["benchmarks/station-9/heavy/chain/expected.json", "benchmarks/station-9/model/station9-c44-public.json.gz"]);
    expect(reads.runner.map((r: any) => r.digest)).toEqual(paths.map((p: string) => sha512(readFileSync(join(REPO, p)))));
    expect(reads.steps).toEqual([steps[0].reads.source]);
  }, 180_000);

  test("without the flag the reports stay as they were, and an earlier run's trace in the same folder is removed", () => {
    // Seed stale evidence independently so the cleanup check also works in isolation.
    const out = join(dir, "untraced");
    mkdirSync(out);
    writeFileSync(join(out, "chain-reads.json"), JSON.stringify({ runner: [], steps: [] }));
    expect(existsSync(join(out, "chain-reads.json"))).toBe(true);
    const { status } = run(out, []);
    expect(status).toBe(1);
    const steps = JSON.parse(readFileSync(join(out, "chain-steps.json"), "utf8"));
    expect(steps.every((s: any) => s.reads === undefined)).toBe(true);
    expect(existsSync(join(out, "chain-reads.json"))).toBe(false);
  }, 180_000);

  test("a step file that changes between passes is listed once per version, each with its own digest", () => {
    // The runner reads a step once per pass. This step authors level A, then rewrites its own file to a version that
    // authors level B, so the second pass reads different bytes from the same path.
    const file = join(dir, "02-changing-step.ts");
    const level = (id: string) => `building.level(ctx, { id: "${id}", name: "${id}", elevation: units.mm(0) });`;
    const second = `import { building, defineScript, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ${level("trace-B")}
  },
});
`;
    const first = `import { writeFileSync } from "node:fs";
import { building, defineScript, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ${level("trace-A")}
    writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(second)});
  },
});
`;
    writeFileSync(file, first);
    const out = join(dir, "changing");
    const result = spawnSync(process.execPath, ["--no-warnings", TSX, RUNNER, out, "--trace-reads", file], { cwd: REPO, encoding: "utf8", timeout: 170_000 });
    expect({ status: result.status, setupError: /SETUP ERROR/.test(`${result.stdout}\n${result.stderr}`) }).toEqual({ status: 1, setupError: false });
    const steps = JSON.parse(readFileSync(join(out, "chain-steps.json"), "utf8"));
    expect(steps.map((s: any) => s.reads.source.digest)).toEqual([sha512(first), sha512(second)]);
    // Both versions ran: each authored its own level.
    const model = JSON.parse(readFileSync(join(out, "chain-model.json"), "utf8"));
    const levels = Object.values(model.elements).filter((e: any) => e.kind === "level").map((e: any) => e.id).sort();
    expect(levels).toEqual(["trace-A", "trace-B"]);
    // The aggregate keeps both versions, in the order they were read.
    const reads = JSON.parse(readFileSync(join(out, "chain-reads.json"), "utf8"));
    expect(reads.steps).toEqual([steps[0].reads.source, steps[1].reads.source]);
    expect(reads.steps[0].path).toBe(reads.steps[1].path);
  }, 180_000);
});
