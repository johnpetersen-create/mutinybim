/**
 * Regression for #660: `npm run demo` failed on Windows because the demo scripts
 * set the model with the POSIX prefix form (`BIM_DEV_MODEL=showcase node ...`),
 * which cmd.exe and PowerShell do not understand. Every demo script must run
 * without an inline environment-variable assignment.
 */
import * as fs from "node:fs";
import * as path from "node:path";

describe("demo npm scripts are cross-platform (#660)", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as {
    name?: string;
    scripts?: Record<string, string>;
  };
  const demoScripts = Object.entries(pkg.scripts ?? {}).filter(([name]) => name === "demo" || name.startsWith("demo:"));

  it("has demo scripts to check in the standalone MutinyBIM workspace", () => {
    // When packages/bim-devserver is synced into a host monorepo, root package.json belongs to the host app and has no demo scripts.
    if (pkg.name !== "mutinybim" && demoScripts.length === 0) return;
    expect(demoScripts.length).toBeGreaterThan(0);
  });

  if (demoScripts.length > 0) {
    it.each(demoScripts)("%s does not use an inline VAR=value prefix", (_name, command) => {
      expect(command).not.toMatch(/(^|\s|&&)[A-Z_][A-Z0-9_]*=\S/);
    });
  }
});
