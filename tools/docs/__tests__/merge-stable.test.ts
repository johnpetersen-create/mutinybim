/**
 * @jest-environment node
 *
 * The generated docs stay merge-friendly. Two pull requests that each add a
 * kit function, an example, a command, a calc, a read, a rule or a tool must
 * not both rewrite one shared line. A total ("530 functions") on an index
 * page or in a page intro is such a line: whichever PR merges first makes
 * every other open PR conflict on it. Each item already has its own line on
 * its own page, so no generated index or intro may state a running total.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { KitEntry } from "@permitzip/bim-script";
import {
  docFiles,
  liveReferenceInventory,
  publishedIndexPage,
  REFERENCE_DIR,
  renderPublishedIndexPage,
  renderTrackedReference,
  REPO_ROOT,
  type KitExampleItem,
  type ReferenceInventoryCounts,
} from "../generate";
import { COUNTS_END, COUNTS_START, countsBlock, withCounts, type ReadmeCount } from "../readme-counts";
import { staleOf } from "../write-docs";

/** A running total of things that pull requests add: "530 functions", "81 whole scripts", "168 tools". */
const TOTAL =
  /(?<!at most )\b\d+ (?:functions?|(?:whole )?scripts?|recipes?|worked tasks?|commands?|calc(?:ulation)?s?|reads?|(?:check )?rules?|packs?|(?:total )?tools?|families|add-ons?)\b/;

/** Every index page and intro paragraph the generator writes: the README, llms.txt and each page's first paragraph. */
function sharedLines(files: ReadonlyMap<string, string>): Map<string, string> {
  const shared = new Map<string, string>();
  for (const [path, text] of files) {
    if (path === `${REFERENCE_DIR}/README.md` || path === "llms.txt") {
      shared.set(path, text);
      continue;
    }
    // Check rules also has an intro for each pack. Ignore individual rule rows.
    const headings = path === `${REFERENCE_DIR}/check-rules.md` ? /^#{1,2} [^\n]*\n\n/m : /^# [^\n]*\n\n/m;
    const intros = text.split(headings).slice(1).map((section) => section.split("\n\n")[0]);
    if (intros.length) shared.set(path, intros.join("\n"));
  }
  return shared;
}

describe("generated docs stay merge-friendly", () => {
  it("the pattern catches the totals it is meant to keep out", () => {
    for (const line of ["- Script kit: 530 functions", "- [Example scripts](examples.md): 81 whole scripts to copy", "168 total tools", "12 families", ": 55 calcs.", "138 rules in 9 packs"]) {
      expect(line).toMatch(TOTAL);
    }
    expect("the core MCP server (at most 10 tools)").not.toMatch(TOTAL);
  });

  it("checks per-pack totals even if the page intro has no count", () => {
    const path = `${REFERENCE_DIR}/check-rules.md`;
    const text = "# Check rules\n\nAll rules.\n\n## architecture\n\n25 rules, from an add-on.\n\n| Rule |";
    expect(sharedLines(new Map([[path, text]])).get(path)).toBe("All rules.\n25 rules, from an add-on.");
  });

  it("no index page or page intro states a running total", async () => {
    const files = await docFiles();
    const offending = [...sharedLines(files)].flatMap(([path, text]) =>
      text.split("\n").filter((line) => TOTAL.test(line)).map((line) => `${path}: ${line}`),
    );
    expect(offending).toEqual([]);
    // It loads every package and lists every tool: slow on a shared runner.
  }, 120_000);
});

const README_TEMPLATE = `# Sample repo\n\n${COUNTS_START}\nplaceholder\n${COUNTS_END}\n`;

function makeEntry(name: string): KitEntry {
  return {
    name,
    summary: `Summary for ${name}.`,
    signature: `function ${name.split(".").pop() ?? name}(ctx: ScriptContext): void`,
    example: `// example for ${name}\n`,
    topics: [name],
  };
}

function makeExample(name: string, title = `Example ${name}`): KitExampleItem {
  return {
    name,
    title,
    builds: `Builds ${name}.`,
    topics: [name],
    source: `// ${name}\nexport default {};\n`,
  };
}

function makeInventoryCounts(examples: number, kitFunctions: number): ReferenceInventoryCounts {
  return {
    examples,
    kitFunctions,
    recipes: 12,
    commands: 34,
    calcs: 21,
    reads: 18,
    checkRules: 40,
    addOns: 9,
  };
}

// A hook can export the caller's repo and index. Changing cwd alone would
// let the fixture configure, stage or commit work in that repository.
function fixtureGitOptions(cwd: string, inherited: NodeJS.ProcessEnv = process.env) {
  const env = Object.fromEntries(Object.entries(inherited).filter(([name]) => !/^GIT_/i.test(name)));
  return {
    cwd,
    encoding: "utf8" as const,
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull },
  };
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], fixtureGitOptions(cwd));
}

function writeFileMap(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [rel, content] of files) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function listRefFiles(dir: string): string[] {
  const refRoot = join(dir, REFERENCE_DIR);
  const walk = (d: string): string[] => {
    if (!existsSync(d)) return [];
    return readdirSync(d).flatMap((name) => {
      const full = join(d, name);
      return statSync(full).isDirectory() ? walk(full) : [relative(dir, full)];
    });
  };
  return walk(refRoot);
}

function readDisk(dir: string): (rel: string) => string | undefined {
  return (rel) => {
    const full = join(dir, rel);
    return existsSync(full) ? readFileSync(full, "utf8") : undefined;
  };
}

function withTempGitRepo<T>(initialFiles: ReadonlyMap<string, string>, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "mutinybim-docs-merge-"));
  try {
    runGit(dir, ["init", "-q", "-b", "main"]);
    runGit(dir, ["config", "user.name", "MutinyBIM Test"]);
    runGit(dir, ["config", "user.email", "test@mutinybim.invalid"]);
    writeFileMap(dir, initialFiles);
    runGit(dir, ["add", "-A"]);
    runGit(dir, ["commit", "-q", "--no-verify", "-m", "base"]);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function commitBranch(dir: string, branch: string, files: ReadonlyMap<string, string>, message: string): void {
  runGit(dir, ["checkout", "-q", "-b", branch, "main"]);
  writeFileMap(dir, files);
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-q", "--no-verify", "-m", message]);
}

function mergeBranch(dir: string, target: string, source: string): { readonly ok: boolean; readonly output: string } {
  runGit(dir, ["checkout", "-q", target]);
  const res = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "merge", "--no-edit", "--no-verify", source], fixtureGitOptions(dir));
  return { ok: res.status === 0, output: `${res.stdout}${res.stderr}` };
}

describe("three-way git merges stay conflict-free and totals stay accurate (#1203)", () => {
  it("isolates the temporary repo from the caller's Git hook and configuration", () => {
    const { env } = fixtureGitOptions("fixture", {
      PATH: "bin", GIT_DIR: "parent/.git", GIT_WORK_TREE: "parent",
      GIT_INDEX_FILE: "parent/.git/index", GIT_CONFIG_GLOBAL: "user-config",
    });
    expect(env).toEqual({ PATH: "bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull });
  });

  const baseEntries: readonly KitEntry[] = [
    makeEntry("units.mm"),
    makeEntry("building.wall"),
    makeEntry("building.door"),
    makeEntry("routes.along"),
    makeEntry("routes.pipe"),
  ];
  const baseExamples: readonly KitExampleItem[] = [
    makeExample("base-first", "Base first example"),
    makeExample("base-middle-1", "Base middle one"),
    makeExample("base-middle-2", "Base middle two"),
    makeExample("base-last", "Base last example"),
  ];

  const branchAExample = makeExample("alpha-addition", "Alpha branch example");
  const branchBExample = makeExample("zeta-addition", "Zeta branch example");
  const branchAEntry = makeEntry("building.branchAFeature");
  const branchBEntry = makeEntry("routes.branchBFeature");

  it("merges two independent example additions without conflict and keeps all entries and totals accurate", () => {
    const readmeRows = (exampleCount: number): readonly ReadmeCount[] => [
      { what: "Example scripts", count: exampleCount, link: `${REFERENCE_DIR}/examples.md` },
      { what: "Script kit functions", count: 500 + baseEntries.length, link: `${REFERENCE_DIR}/README.md` },
    ];
    const baseFiles = renderTrackedReference({
      entries: baseEntries,
      examples: baseExamples,
      readmeTemplate: README_TEMPLATE,
      readmeCounts: readmeRows(65),
    });
    const branchAExamples = [branchAExample, ...baseExamples];
    const branchBExamples = [...baseExamples, branchBExample];
    const combinedExamples = [branchAExample, ...baseExamples, branchBExample];

    const branchAFiles = renderTrackedReference({
      entries: baseEntries,
      examples: branchAExamples,
      readmeTemplate: README_TEMPLATE,
      readmeCounts: readmeRows(66),
    });
    const branchBFiles = renderTrackedReference({
      entries: baseEntries,
      examples: branchBExamples,
      readmeTemplate: README_TEMPLATE,
      readmeCounts: readmeRows(66),
    });
    const expectedCombined = renderTrackedReference({
      entries: baseEntries,
      examples: combinedExamples,
      readmeTemplate: README_TEMPLATE,
      readmeCounts: readmeRows(67),
    });

    withTempGitRepo(baseFiles, (dir) => {
      commitBranch(dir, "branch-a", branchAFiles, "add alpha example");
      commitBranch(dir, "branch-b", branchBFiles, "add zeta example");

      // Neither branch touches docs/reference/README.md.
      expect(runGit(dir, ["diff", "--name-only", "main..branch-a"]).trim().split("\n")).not.toContain(`${REFERENCE_DIR}/README.md`);
      expect(runGit(dir, ["diff", "--name-only", "main..branch-b"]).trim().split("\n")).not.toContain(`${REFERENCE_DIR}/README.md`);

      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);

      const mergedExamplesMd = readFileSync(join(dir, `${REFERENCE_DIR}/examples.md`), "utf8");
      for (const ex of combinedExamples) {
        expect(mergedExamplesMd).toContain(`## ${ex.title}`);
        expect(mergedExamplesMd).toContain(`${ex.name}.ts`);
      }

      // Merged tree matches the combined source inventory with zero stale files.
      expect(staleOf(expectedCombined, listRefFiles(dir), readDisk(dir))).toEqual({ changed: [], extra: [] });

      // Publication-time index computes exact combined counts directly from the combined inventory.
      const published = renderPublishedIndexPage(baseEntries, makeInventoryCounts(combinedExamples.length, baseEntries.length));
      expect(published).toContain(`| [Example scripts](examples.md) | ${combinedExamples.length} |`);
    });
  });

  it("merges two independent kit additions without conflict and keeps all entries and totals accurate", () => {
    const baseFiles = renderTrackedReference({ entries: baseEntries, examples: baseExamples });
    const branchAEntries = [...baseEntries.slice(0, 3), branchAEntry, ...baseEntries.slice(3)];
    const branchBEntries = [...baseEntries, branchBEntry];
    const combinedEntries = [...baseEntries.slice(0, 3), branchAEntry, ...baseEntries.slice(3), branchBEntry];

    const branchAFiles = renderTrackedReference({ entries: branchAEntries, examples: baseExamples });
    const branchBFiles = renderTrackedReference({ entries: branchBEntries, examples: baseExamples });
    const expectedCombined = renderTrackedReference({ entries: combinedEntries, examples: baseExamples });

    withTempGitRepo(baseFiles, (dir) => {
      commitBranch(dir, "branch-a", branchAFiles, "add building.branchAFeature");
      commitBranch(dir, "branch-b", branchBFiles, "add routes.branchBFeature");

      expect(runGit(dir, ["diff", "--name-only", "main..branch-a"]).trim()).toBe(`${REFERENCE_DIR}/script-kit/building.md`);
      expect(runGit(dir, ["diff", "--name-only", "main..branch-b"]).trim()).toBe(`${REFERENCE_DIR}/script-kit/routes.md`);

      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);

      const buildingMd = readFileSync(join(dir, `${REFERENCE_DIR}/script-kit/building.md`), "utf8");
      const routesMd = readFileSync(join(dir, `${REFERENCE_DIR}/script-kit/routes.md`), "utf8");
      expect(buildingMd).toContain("## building.branchAFeature");
      expect(routesMd).toContain("## routes.branchBFeature");
      for (const entry of baseEntries) {
        const target = entry.name.startsWith("building.") ? buildingMd : entry.name.startsWith("routes.") ? routesMd : readFileSync(join(dir, `${REFERENCE_DIR}/script-kit/units.md`), "utf8");
        expect(target).toContain(`## ${entry.name}`);
      }

      expect(staleOf(expectedCombined, listRefFiles(dir), readDisk(dir))).toEqual({ changed: [], extra: [] });

      const published = renderPublishedIndexPage(combinedEntries, makeInventoryCounts(baseExamples.length, combinedEntries.length));
      expect(published).toContain(`| Script kit functions | ${combinedEntries.length} |`);
    });
  });

  it("merges two independent example additions and two independent kit additions together cleanly", () => {
    const baseFiles = renderTrackedReference({ entries: baseEntries, examples: baseExamples });
    const branchAEntries = [...baseEntries.slice(0, 3), branchAEntry, ...baseEntries.slice(3)];
    const branchBEntries = [...baseEntries, branchBEntry];
    const combinedEntries = [...baseEntries.slice(0, 3), branchAEntry, ...baseEntries.slice(3), branchBEntry];

    const branchAExamples = [branchAExample, ...baseExamples];
    const branchBExamples = [...baseExamples, branchBExample];
    const combinedExamples = [branchAExample, ...baseExamples, branchBExample];

    const branchAFiles = renderTrackedReference({ entries: branchAEntries, examples: branchAExamples });
    const branchBFiles = renderTrackedReference({ entries: branchBEntries, examples: branchBExamples });
    const expectedCombined = renderTrackedReference({ entries: combinedEntries, examples: combinedExamples });

    withTempGitRepo(baseFiles, (dir) => {
      commitBranch(dir, "branch-a", branchAFiles, "add alpha example and building function");
      commitBranch(dir, "branch-b", branchBFiles, "add zeta example and routes function");

      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);

      const mergedExamplesMd = readFileSync(join(dir, `${REFERENCE_DIR}/examples.md`), "utf8");
      for (const ex of combinedExamples) expect(mergedExamplesMd).toContain(`## ${ex.title}`);
      expect(readFileSync(join(dir, `${REFERENCE_DIR}/script-kit/building.md`), "utf8")).toContain("## building.branchAFeature");
      expect(readFileSync(join(dir, `${REFERENCE_DIR}/script-kit/routes.md`), "utf8")).toContain("## routes.branchBFeature");

      expect(staleOf(expectedCombined, listRefFiles(dir), readDisk(dir))).toEqual({ changed: [], extra: [] });

      const published = renderPublishedIndexPage(combinedEntries, makeInventoryCounts(combinedExamples.length, combinedEntries.length));
      expect(published).toContain(`| [Example scripts](examples.md) | ${combinedExamples.length} |`);
      expect(published).toContain(`| Script kit functions | ${combinedEntries.length} |`);
    });
  });

  it("handles the same-count-to-same-value clean Git merge case: docs:check catches silent staleness while tracked reference stays conflict-free and accurate", () => {
    // Part 1: Reproduce the #758 / 1d3d6451 + b5ca7c3 hazard where two branches both
    // change an exact count to the same value (65 -> 66, and README 18 -> 19) so Git
    // reports a clean merge with a stale total on disk. `staleOf` (docs:check) must flag it.
    const legacyIndex = (n: number) => `# MutinyBIM reference\n\n- [Example scripts](examples.md): ${n} whole scripts to copy\n`;
    const exactReadme = (n: number) => withCounts(README_TEMPLATE, countsBlock([{ what: "Example scripts", count: n, link: `${REFERENCE_DIR}/examples.md` }]));

    const hazardBase = new Map<string, string>([
      [`${REFERENCE_DIR}/README.md`, legacyIndex(65)],
      ["README.md", exactReadme(18)],
    ]);
    const hazardBranch = new Map<string, string>([
      [`${REFERENCE_DIR}/README.md`, legacyIndex(66)],
      ["README.md", exactReadme(19)],
    ]);
    const hazardCombinedExpected = new Map<string, string>([
      [`${REFERENCE_DIR}/README.md`, legacyIndex(67)],
      ["README.md", exactReadme(20)], // 20 renders as "20+"
    ]);

    withTempGitRepo(hazardBase, (dir) => {
      commitBranch(dir, "branch-a", hazardBranch, "branch A bumps 65->66 and 18->19");
      commitBranch(dir, "branch-b", hazardBranch, "branch B bumps 65->66 and 18->19");

      // Git reports a clean merge because both branches made the exact same line edit!
      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);
      expect(readFileSync(join(dir, `${REFERENCE_DIR}/README.md`), "utf8")).toContain("66 whole scripts");
      expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("| 19 |");

      // `staleOf` (used by `npm run docs:check` and `docs-current.test.ts`) detects both stale totals.
      expect(staleOf(hazardCombinedExpected, listRefFiles(dir), readDisk(dir))).toEqual({
        changed: [`${REFERENCE_DIR}/README.md`, "README.md"],
        extra: [],
      });
    });

    // Part 2: Verify the current generator avoids stale totals even when two branches
    // both cross a rounded step boundary (899 -> 900 on each branch, 901 combined) and
    // keeps docs/reference/README.md free of volatile totals (65 -> 66 -> 67).
    const stepRows = (n: number): readonly ReadmeCount[] => [{ what: "Example scripts", count: n, link: `${REFERENCE_DIR}/examples.md` }];
    const baseFiles = renderTrackedReference({
      entries: baseEntries,
      examples: baseExamples,
      readmeTemplate: README_TEMPLATE,
      readmeCounts: stepRows(899),
    });
    const branchAFiles = renderTrackedReference({
      entries: baseEntries,
      examples: [branchAExample, ...baseExamples],
      readmeTemplate: README_TEMPLATE,
      readmeCounts: stepRows(900),
    });
    const branchBFiles = renderTrackedReference({
      entries: baseEntries,
      examples: [...baseExamples, branchBExample],
      readmeTemplate: README_TEMPLATE,
      readmeCounts: stepRows(900),
    });
    const expectedCombined = renderTrackedReference({
      entries: baseEntries,
      examples: [branchAExample, ...baseExamples, branchBExample],
      readmeTemplate: README_TEMPLATE,
      readmeCounts: stepRows(901),
    });

    withTempGitRepo(baseFiles, (dir) => {
      commitBranch(dir, "branch-a", branchAFiles, "branch A bumps 899->900");
      commitBranch(dir, "branch-b", branchBFiles, "branch B bumps 899->900");

      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);
      expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("| 900+ |");
      expect(staleOf(expectedCombined, listRefFiles(dir), readDisk(dir))).toEqual({ changed: [], extra: [] });

      // Publication-time index computes exact combined total (901), never silently stuck at 900.
      const published = renderPublishedIndexPage(baseEntries, makeInventoryCounts(901, baseEntries.length));
      expect(published).toContain("| [Example scripts](examples.md) | 901 |");
    });
  });

  it("computes exact live totals at publication time while keeping the tracked index count-free", () => {
    const counts = liveReferenceInventory();
    const published = publishedIndexPage();
    expect(published).toContain(`| [Example scripts](examples.md) | ${counts.examples.toLocaleString("en-US")} |`);
    expect(published).toContain(`| Script kit functions | ${counts.kitFunctions.toLocaleString("en-US")} |`);
    expect(published).toContain(`| [Check rules](check-rules.md) | ${counts.checkRules.toLocaleString("en-US")} |`);
    expect(published).toContain(`| [Add-ons](add-ons.md) | ${counts.addOns.toLocaleString("en-US")} |`);

    // `write-examples.mjs --check` validates the committed examples.generated.ts against examples/*.ts.
    const check = spawnSync(process.execPath, [join(REPO_ROOT, "packages/bim-script/scripts/write-examples.mjs"), "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(check.status).toBe(0);
    expect(check.stdout).toContain("is current");
  });

  it("merges two independent example source files into examples.generated.ts without conflict and catches stale generated output", () => {
    const scriptUrl = new URL("../../../packages/bim-script/scripts/write-examples.mjs", pathToFileURL(__filename)).href;
    const renderExamplesModule = (pkgDir: string): string =>
      execFileSync(
        process.execPath,
        ["--input-type=module", "-e", `import { examplesModule } from ${JSON.stringify(scriptUrl)}; process.stdout.write(examplesModule(process.argv[1]));`, pkgDir],
        { encoding: "utf8" },
      );

    const buildPkg = (examples: Readonly<Record<string, string>>): Map<string, string> => {
      const stage = mkdtempSync(join(tmpdir(), "mutinybim-ex-stage-"));
      try {
        mkdirSync(join(stage, "examples/opt-in"), { recursive: true });
        for (const [name, src] of Object.entries(examples)) writeFileSync(join(stage, "examples", `${name}.ts`), src);
        const generated = renderExamplesModule(stage);
        const files = new Map<string, string>([
          ["src/examples.generated.ts", generated],
          ["examples/opt-in/.gitkeep", ""],
        ]);
        for (const [name, src] of Object.entries(examples)) files.set(`examples/${name}.ts`, src);
        return files;
      } finally {
        rmSync(stage, { recursive: true, force: true });
      }
    };

    const baseSources = {
      "base-first": "// base-first\nexport default 1;\n",
      "base-middle-1": "// base-middle-1\nexport default 2;\n",
      "base-middle-2": "// base-middle-2\nexport default 3;\n",
      "base-last": "// base-last\nexport default 4;\n",
    };
    const baseFiles = buildPkg(baseSources);
    const branchAFiles = buildPkg({ ...baseSources, "alpha-addition": "// alpha\nexport default 5;\n" });
    const branchBFiles = buildPkg({ ...baseSources, "zeta-addition": "// zeta\nexport default 6;\n" });

    withTempGitRepo(baseFiles, (dir) => {
      commitBranch(dir, "branch-a", branchAFiles, "add alpha example file");
      commitBranch(dir, "branch-b", branchBFiles, "add zeta example file");

      const merged = mergeBranch(dir, "branch-a", "branch-b");
      expect(merged.ok).toBe(true);

      const mergedGenerated = readFileSync(join(dir, "src/examples.generated.ts"), "utf8");
      const freshCombined = renderExamplesModule(dir);
      expect(mergedGenerated).toBe(freshCombined);
      expect(mergedGenerated).toContain('"alpha-addition"');
      expect(mergedGenerated).toContain('"zeta-addition"');

      // Mutating a source example without regenerating makes examples.generated.ts stale.
      writeFileSync(join(dir, "examples/alpha-addition.ts"), "// alpha updated\nexport default 99;\n");
      expect(readFileSync(join(dir, "src/examples.generated.ts"), "utf8")).not.toBe(renderExamplesModule(dir));
    });
  });
});
