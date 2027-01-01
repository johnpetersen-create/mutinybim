// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build, chatgptConnection } from "./build.mjs";

test("ChatGPT gets the model workflow, both contributor guides and one hosted connection", t => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = build(dir);
  const read = name => execFileSync("unzip", ["-p", path, name]);
  assert.deepEqual(execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).trim().split("\n").sort(),
    [
      "assets/icon.png", "mcp.json", "plugin.json",
      "skills/feature-qc/SKILL.md",
      "skills/feature-qc/references/discovery.md",
      "skills/feature-qc/references/evidence.md",
      "skills/feature-qc/references/mutiny-bim.md",
      "skills/kernel-lens/SKILL.md",
      "skills/kernel-lens/references/mutiny-os.md",
      "skills/mutinybim/SKILL.md",
    ]);
  for (const name of ["kernel-lens", "feature-qc"]) {
    const text = read(`skills/${name}/SKILL.md`).toString();
    assert.ok(text.includes("name: " + name + "\n"));
    assert.match(text, /github\.com\/permitzip\/mutinybim\/blob\/main\/CONTRIBUTING.md/);
    assert.doesNotMatch(text, /hermes:|\]\(\.\.\/\.\.\//);
  }
  assert.match(read("skills/feature-qc/references/discovery.md").toString(), /blob\/main\/\.agents\/skills\/feature-qc\/scripts\/replay-discovery.mjs/);
  assert.deepEqual(read("skills/mutinybim/SKILL.md"), readFileSync(new URL("./mutinybim/skills/mutinybim/SKILL.md", import.meta.url)));
  const listing = JSON.parse(read("plugin.json")).extensions["com.openai"];
  assert.equal(listing.interface.defaultPrompt.length, 3);
  assert.equal(listing.review.test_cases.positive.length, 5);
  assert.equal(listing.review.test_cases.negative.length, 3);
  const icon = read("assets/icon.png");
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);
  const { mutinybim } = JSON.parse(read("mcp.json")).mcpServers;
  const { auth } = mutinybim.extensions["com.openai"];
  assert.equal(auth.type, "oauth");
  assert.deepEqual(auth.client, { mode: "dcr" });
  assert.equal(auth.resource, mutinybim.url);
  assert.deepEqual(auth.baseScopes, ["models"]);
  for (const [key, route] of Object.entries({ authorizationUrl: "authorize", tokenUrl: "token", registrationUrl: "register" })) {
    assert.equal(auth[key], "https://app.mutinybim.com/oauth/" + route);
  }
});

test("refuse extra servers, credentials and alternate hosts in a public build", () => {
  const core = JSON.parse(readFileSync(new URL("../../packages/bim-plugin/mcp.json", import.meta.url)));
  const server = core.mcpServers.mutinybim;
  for (const mcpServers of [
    { mutinybim: server, extra: server },
    { mutinybim: { ...server, headers: { Authorization: "example" } } },
    { mutinybim: { ...server, url: "https://example.org/mcp" } },
  ]) assert.throws(() => chatgptConnection({ ...core, mcpServers }), assert.AssertionError);
});

test("CI stamps the same version on the archive and manifest, independent of runner permissions", t => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = build(dir, "42");
  const { version } = JSON.parse(execFileSync("unzip", ["-p", path, "plugin.json"]));
  assert.match(version, /^\d+\.\d+\.42$/);
  assert.equal(path, join(dir, `MutinyBIM-ChatGPT-${version}.zip`));
  const first = readFileSync(path);
  const mask = process.umask(0o077);
  try {
    assert.deepEqual(readFileSync(build(dir, "42")), first);
  } finally {
    process.umask(mask);
  }
  assert.throws(() => build(dir, "invalid"), assert.AssertionError);
});
