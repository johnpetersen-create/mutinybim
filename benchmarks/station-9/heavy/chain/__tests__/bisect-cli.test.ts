/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("Station 9 bisect setup", () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const run = (good: string) => spawnSync(process.execPath, ["--experimental-strip-types", "bisect.mts", good, "HEAD", "--work", "."], {
    cwd: dir, encoding: "utf8", timeout: 10_000,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "s9-setup-"));
    git("init", "--quiet", "-b", "main");
    git("config", "user.name", "Station 9");
    git("config", "user.email", "station9@example.invalid");
    git("config", "commit.gpgsign", "false");
    for (const file of ["bisect.mts", "bisect-core.mts"]) copyFileSync(join(__dirname, "..", file), join(dir, file));
    writeFileSync(join(dir, "notes"), "saved");
    git("add", ".");
    git("commit", "-qm", "base");
    git("commit", "--allow-empty", "-qm", "tip");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("refuses to use an ordinary checkout as scratch before changing files or HEAD", () => {
    writeFileSync(join(dir, "notes"), "unsaved");
    const result = run("HEAD~1");
    expect(readFileSync(join(dir, "notes"), "utf8")).toBe("unsaved");
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("scratch worktree");
  });

  it("refuses a good commit reached only through a second parent", () => {
    git("switch", "-qc", "side", "HEAD~1");
    git("commit", "--allow-empty", "-qm", "side");
    git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "side");
    const result = run("side");
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("first-parent");
  });

  it("returns a setup error for an unknown revision", () => {
    const result = run("unknown-revision");
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("unknown-revision");
  });
});
