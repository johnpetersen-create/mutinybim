/** @jest-environment node */
// @mutinybim-bare-kernel
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { API } from "@typescript/native/sync";
import { scripts } from "../../package.json";

const root = resolve(__dirname, "../..");
const typescript = new API();
afterAll(() => typescript.close());

/** The files left out. A new file fails, even beside these. */
const UNREAD = [
  // Station 9's generated steps. 15 of the 28 have 107 type errors between them.
  ...[
    "01-station9b", "02-opening-hosts-b", "03-structure", "04-electrical",
    "05-neon-mep-stageb", "06-civil-b", "07-sprinklers-b", "08-plumbing-b",
    "09-mep-systems-b", "10-fitout-b", "11-arch-complete-b", "13-electrical-systems-b",
    "14-site-landscape-b", "15-plumbing-connections-b", "16-s9eq-equipment-specialties-b", "17-finishes-doors-b",
    "18-assemblies-b", "19-structure-complete", "20-stairs-guards-b", "21-reads-apply-b",
    "22-criteria-code-b", "23-furnish-b", "24-origin-apply-b", "26-door-ratings-review-b",
    "27-controls-points-b", "28-plan-details-b", "29-bay-elevations-b", "30-bay-door-b",
  ].map((step) => `benchmarks/station-9/heavy/chain/steps/${step}.ts`),
  "eslint/typed-lint-canary/canary.ts", // Wrong on purpose. `npm run lint:types` reads it.
  // Its packages are installed separately.
  "tools/docs-site/.vitepress/config.mts",
  "tools/docs-site/.vitepress/theme/index.ts",
];

it("typechecks every tracked TypeScript file", () => {
  const commands: Readonly<Record<string, string>> = scripts;
  const projects = [...scripts.typecheck.matchAll(/npm run (\S+)/g)]
    .flatMap(([, name]) => [...commands[name!]!.matchAll(/ -p (\S+)/g)].map((match) => match[1]!));
  const read = new Set(projects.flatMap((project) => {
    const path = resolve(root, project);
    const { fileNames, errors } = typescript.parseConfigFile(path.endsWith(".json") ? path : join(path, "tsconfig.json"));
    expect(errors).toEqual([]);
    return fileNames.map((file) => relative(root, file).replaceAll("\\", "/"));
  }));
  // This throws if git fails or isn't there.
  const tracked = execFileSync("git", ["ls-files", "-z", "*.ts", "*.tsx", "*.mts", "*.cts"], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\0").filter(Boolean);
  // The repo had 11,081 in December 2026. A short list means git didn't show them all, so nothing below would prove much.
  expect(tracked.length).toBeGreaterThan(10_000);

  // If you deleted or moved a file, stage that too.
  expect(tracked.filter((file) => !existsSync(join(root, file)))).toEqual([]);
  // A new folder belongs in the `include` of the nearest tsconfig that a typecheck script runs.
  expect(tracked.filter((file) => !read.has(file)).sort()).toEqual([...UNREAD].sort());
});
