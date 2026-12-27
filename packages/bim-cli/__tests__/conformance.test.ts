/**
 * @jest-environment node
 *
 * `mutiny conformance` (#2269, first slice): three profiles built from checks
 * the repository already runs. Each profile passes on this build; a pack that
 * rewrites another add-on's records fails the open-values check with a clear
 * reason; an example that throws fails the kit profile; the command prints
 * one result per check and exits 1 on any failure.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { contribute, definePack, FIRST_PARTY_PACK_IDS, type Pack } from "@permitzip/bim-kernel/packs";
import { FINDING_SOURCE_POINT, type FindingSourceRow } from "@permitzip/bim-kernel/findings";
import { starterModel } from "@permitzip/bim-mcp/local";
import { LOAD_CLASS_POINT } from "@permitzip/bim-pack-electrical";
import { PLANTER_PACK } from "@permitzip/bim-pack-tutorial";
import { runMutiny, type MutinyIo } from "../src/cli";
import {
  CONFORMANCE_SUITE_VERSION,
  conformanceText,
  openValuesProblems,
  packsOfModule,
  runConformance,
  UNKNOWN_ADDON_ID,
  type ConformanceDeps,
  type ConformanceReport,
} from "../src/conformance";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const TUTORIAL = path.join(REPO_ROOT, "packages/bim-pack-tutorial");

const statusOf = (report: ConformanceReport, id: string) => report.results.find((r) => r.id === id);

/** A pack whose problem source reads every record, as a real one would; `act` is what it does to the records it doesn't own. */
function sourcePack(id: string, act: (record: Record<string, unknown>) => void): Pack {
  const row: FindingSourceRow = {
    id: `${id}.audit`,
    label: "Audit",
    all: ({ model }) => {
      for (const el of Object.values(model.elements)) if (!String(el.kind).startsWith(`${id}.`)) act(el as unknown as Record<string, unknown>);
      return [];
    },
  };
  return definePack({ id, name: id.toUpperCase(), version: "1.0.0", kernel: "^1.0.0" }, [contribute(FINDING_SOURCE_POINT, [row])]);
}

async function mutiny(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: MutinyIo = {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async () => {
      throw new Error("conformance writes no file");
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  const code = await runMutiny(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("conformance: the pack profile", () => {
  it("passes for every first-party pack this build installs", async () => {
    const report = await runConformance({ profile: "pack", repoRoot: REPO_ROOT });
    expect(report).toMatchObject({ suite: CONFORMANCE_SUITE_VERSION, profile: "pack", failed: 0 });
    expect(report.results.filter((r) => r.status === "failed")).toEqual([]);
    for (const id of ["electrical", "mechanical", "plumbing_gas", "fire_protection", "architecture", "struct", "civil"]) {
      expect(statusOf(report, `pack:conformance:${id}`)?.status).toBe("passed");
      expect(statusOf(report, `pack:open-values:${id}`)?.status).toBe("passed");
    }
  }, 120_000);

  it("passes for the tutorial pack's package folder, and runs no tests it doesn't have", async () => {
    const report = await runConformance({ profile: "pack", target: TUTORIAL, repoRoot: REPO_ROOT, deps: { importModule: async () => ({ PLANTER_PACK }) } });
    expect(report.results).toEqual([
      { id: "pack:load", status: "passed" },
      { id: "pack:conformance:garden", status: "passed" },
      { id: "pack:open-values:garden", status: "passed" },
      { id: "pack:tests", status: "skipped", reason: "The package has no test script." },
    ]);
    expect(report.failed).toBe(0);
  });

  it("a pack that rewrites another add-on's records fails open-values, naming the record and the stage", () => {
    const strips = sourcePack("zzstrip", (el) => {
      for (const key of Object.keys(el)) if (key.startsWith(`${UNKNOWN_ADDON_ID}.`)) delete el[key];
    });
    const problems = openValuesProblems([strips]);
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(new RegExp(`^after the reads on open, record ${UNKNOWN_ADDON_ID}-record-1 from add-on ${UNKNOWN_ADDON_ID} changed`)),
      expect.stringMatching(new RegExp(`^after the reads on open, record ${UNKNOWN_ADDON_ID}-record-2 from add-on ${UNKNOWN_ADDON_ID} changed`)),
    ]));
  });

  it("a pack that throws on a record it doesn't know fails open-values with its error", () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const throws = sourcePack("zzthrow", (el) => {
      if (String(el.kind).startsWith(`${UNKNOWN_ADDON_ID}.`)) throw new Error(`no idea what ${String(el.kind)} is`);
    });
    expect(openValuesProblems([throws])).toEqual([`reading findings on open threw: no idea what ${UNKNOWN_ADDON_ID}.widget is`]);
  });

  it("a pack that only reads them passes", () => {
    expect(openValuesProblems([sourcePack("zzread", (el) => void JSON.stringify(el))])).toEqual([]);
  });

  it("a module with no pack, or one that doesn't load, fails pack:load and stops", async () => {
    const none = await runConformance({ profile: "pack", target: TUTORIAL, repoRoot: REPO_ROOT, deps: { importModule: async () => ({ notAPack: { id: "x" } }) } });
    expect(none.results).toEqual([{ id: "pack:load", status: "failed", reason: "The module exports no pack. Export the value definePack returns." }]);
    const missing = await runConformance({ profile: "pack", target: path.join(REPO_ROOT, "no-such-pack"), repoRoot: REPO_ROOT });
    expect(missing.results).toEqual([{ id: "pack:load", status: "failed", reason: expect.stringContaining("neither a module file nor a package folder") }]);
    expect(missing.failed).toBe(1);
  });

  it("finds packs in named, default and list exports, each once", () => {
    expect(packsOfModule({ default: PLANTER_PACK, PLANTER_PACK, ALL: [PLANTER_PACK], other: 3 })).toEqual([PLANTER_PACK]);
  });

  it("reports malformed pack exports without accepting the valid exports alone", async () => {
    for (const bad of [{ manifest: { id: "bad" }, contributions: [] }, { manifest: PLANTER_PACK.manifest, contributions: [null] }]) {
      const report = await runConformance({ profile: "pack", target: TUTORIAL, repoRoot: REPO_ROOT, deps: { importModule: async () => ({ PLANTER_PACK, bad }) } });
      expect(report.results).toEqual([{ id: "pack:load", status: "failed", reason: expect.stringContaining("Invalid pack export") }]);
    }
  });

  it("checks a target against installed points even when the target doesn't export them", async () => {
    const ev = definePack({ id: "evx", name: "EV", version: "1.0.0", kernel: "^1.11.0" },
      [contribute(LOAD_CLASS_POINT, [{ id: "ev_charging", label: "EV charging" }])]);
    const report = await runConformance({ profile: "pack", target: TUTORIAL, repoRoot: REPO_ROOT, deps: { importModule: async () => ({ ev }) } });
    expect(statusOf(report, "pack:conformance:evx")).toEqual({ id: "pack:conformance:evx", status: "passed" });
  });

  it("imports the compiled entry selected by conditional root exports", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-exports-"));
    try {
      const conditions = { types: "./index.d.ts", node: { require: "./index.cjs", import: "./dist/index.js" }, default: "./fallback.js" };
      for (const exports of [conditions, { ".": conditions }]) {
        await writeFile(path.join(dir, "package.json"), JSON.stringify({ exports }));
        const importModule = jest.fn(async (_entry: string) => ({ PLANTER_PACK }));
        const report = await runConformance({ profile: "pack", target: dir, repoRoot: REPO_ROOT, deps: { importModule } });
        expect(importModule).toHaveBeenCalledWith(path.join(dir, "dist/index.js"));
        expect(report.failed).toBe(0);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs the pack's own test script and fails with the end of its output", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-pack-"));
    try {
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "acme-garden", exports: { ".": "./index.js" }, scripts: { test: "jest" } }));
      const calls: string[] = [];
      const deps: Partial<ConformanceDeps> = {
        importModule: async () => ({ PLANTER_PACK }),
        runCommand: async (command, args, cwd) => {
          calls.push(`${path.basename(command)} ${args.join(" ")} in ${path.basename(cwd)}`);
          return { code: 1, output: "PASS a\nFAIL garden.test.ts\n  expected 2 planters\n" };
        },
      };
      const report = await runConformance({ profile: "pack", target: dir, repoRoot: REPO_ROOT, deps });
      expect(calls).toEqual([`${process.platform === "win32" ? "npm.cmd" : "npm"} test in ${path.basename(dir)}`]);
      expect(statusOf(report, "pack:tests")).toEqual({ id: "pack:tests", status: "failed", reason: "npm test exited with 1. PASS a FAIL garden.test.ts   expected 2 planters" });
      expect(report.failed).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("conformance: the kit profile", () => {
  const level1 = starterModel("kit");
  const examples = [{ name: "ok", source: "a" }, { name: "throws", source: "b" }, { name: "no-level", source: "c" }];
  const deps: Partial<ConformanceDeps> = {
    kitExamples: () => examples,
    kitRunner: async () => ({
      run: async (name) => {
        if (name === "throws") throw new Error("bim_run_script: The script threw: boom");
        return name === "no-level" ? { ...level1, elements: {} } : level1;
      },
      dispose: () => {},
    }),
  };

  it("checks the catalogue against the examples folder, then fails each example that throws or loses Level 1", async () => {
    const report = await runConformance({ profile: "kit", repoRoot: REPO_ROOT, deps });
    expect(report.results).toEqual([
      { id: "kit:catalogue", status: "passed" },
      { id: "kit:example:ok", status: "passed" },
      { id: "kit:example:throws", status: "failed", reason: "bim_run_script: The script threw: boom" },
      { id: "kit:example:no-level", status: "failed", reason: "The model it left has no Level 1; it should keep the one level-1 a new model starts with." },
    ]);
    expect(report).toMatchObject({ passed: 2, failed: 2, skipped: 0 });
  });

  it("reads the installed kit catalogue from the scoped script package", async () => {
    const report = await runConformance({ profile: "kit", repoRoot: path.join(REPO_ROOT, "node_modules"), only: ["ok"], deps });
    expect(statusOf(report, "kit:catalogue")).toEqual({ id: "kit:catalogue", status: "passed" });
  });

  it("--only runs just the examples named, and refuses a name it doesn't know", async () => {
    const report = await runConformance({ profile: "kit", repoRoot: REPO_ROOT, only: ["ok"], deps });
    expect(report.results.map((r) => r.id)).toEqual(["kit:catalogue", "kit:example:ok"]);
    await expect(runConformance({ profile: "kit", repoRoot: REPO_ROOT, only: ["nope"], deps })).rejects.toThrow("No kit example named nope");
  });

  it("refuses a target: the kit profile tests the build it runs from", async () => {
    await expect(runConformance({ profile: "kit", target: "elsewhere", repoRoot: REPO_ROOT, deps })).rejects.toThrow("tests the build you run it from");
  });

  it("runs real examples through the core tools", async () => {
    const report = await runConformance({ profile: "kit", repoRoot: REPO_ROOT, only: ["small-office", "resize-door"] });
    // In catalogue order, as `mutiny examples` lists them.
    expect(report.results).toEqual([
      { id: "kit:catalogue", status: "passed" },
      { id: "kit:example:resize-door", status: "passed" },
      { id: "kit:example:small-office", status: "passed" },
    ]);
  }, 180_000);
});

describe("conformance: the interchange profile", () => {
  it("the Showcase exports, reads back with no dangling reference, and round-trips with nothing dropped", async () => {
    const report = await runConformance({ profile: "interchange", repoRoot: REPO_ROOT });
    expect(report.results).toEqual([
      { id: "interchange:export", status: "passed" },
      { id: "interchange:readback", status: "passed" },
      { id: "interchange:round-trip", status: "passed" },
      { id: "interchange:placement", status: "passed" },
    ]);
  }, 240_000);

  it("a target that isn't a model fails the export check with the reason", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-ifc-"));
    try {
      const file = path.join(dir, "broken.model.json");
      await writeFile(file, "{ not json");
      const report = await runConformance({ profile: "interchange", target: file, repoRoot: REPO_ROOT });
      expect(report.results).toEqual([{ id: "interchange:export", status: "failed", reason: expect.stringContaining("The model file didn't load") }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("conformance: the command", () => {
  it("prints one line per check and a summary with the suite version", () => {
    const text = conformanceText({
      suite: "1.0.0", profile: "kit", passed: 1, failed: 1, skipped: 0,
      results: [{ id: "kit:example:a", status: "passed" }, { id: "kit:example:b", status: "failed", reason: "it threw" }],
    });
    expect(text).toBe("pass  kit:example:a\nFAIL  kit:example:b  it threw\n\nconformance 1.0.0, profile kit: 1 passed, 1 failed");
  });

  it("--json checks every first-party pack in a fresh CLI process", () => {
    // The test host already has add-ons installed. The CLI must install its own.
    const bin = path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs");
    const run = spawnSync(process.execPath, [bin, "conformance", "--profile", "pack", "--json"], {
      encoding: "utf8", timeout: 110_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
    const report = JSON.parse(run.stdout) as ConformanceReport;
    expect(report.failed).toBe(0);
    for (const id of FIRST_PARTY_PACK_IDS) {
      expect(statusOf(report, `pack:conformance:${id}`)?.status).toBe("passed");
      expect(statusOf(report, `pack:open-values:${id}`)?.status).toBe("passed");
    }
  }, 120_000);

  it("rejects an empty kit selection instead of checking only the catalogue", async () => {
    const result = await mutiny("conformance", "--profile", "kit", "--only", " , ");
    expect(result.code).toBe(2);
    expect(result.err).toContain("--only needs at least one kit example name");
  });

  it("--json gives the report and exits 0 when everything passed", async () => {
    const { code, out } = await mutiny("conformance", "--profile", "pack", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ suite: CONFORMANCE_SUITE_VERSION, profile: "pack", failed: 0 });
  }, 120_000);

  it("exits 1 on any failure and 2 on a request it doesn't understand", async () => {
    const failed = await mutiny("conformance", "--profile", "pack", "--target", path.join(REPO_ROOT, "no-such-pack"));
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("FAIL  pack:load");
    expect(failed.out).toContain(`conformance ${CONFORMANCE_SUITE_VERSION}, profile pack`);
    expect((await mutiny("conformance")).code).toBe(2);
    expect((await mutiny("conformance", "--profile", "score")).code).toBe(2);
    expect((await mutiny("conformance", "--profile", "pack", "--only", "a")).code).toBe(2);
  }, 60_000);
});
