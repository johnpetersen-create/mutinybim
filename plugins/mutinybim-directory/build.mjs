// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpJsonProblems, pluginJsonProblems, skillProblems } from "@permitzip/bim-plugin";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const read = path => readFileSync(join(root, path));
const source = path => readFileSync(join(here, "mutinybim", path));
const skillPath = "skills/mutinybim/SKILL.md";

// Validate the portable transport first. OpenAI requires auth on the server entry.
export function chatgptConnection(core) {
  assert.deepEqual(mcpJsonProblems(core), []);
  const origin = "https://app.mutinybim.com";
  assert.deepEqual(core.mcpServers, { mutinybim: { type: "streamable-http", url: origin + "/mcp" } });
  const server = core.mcpServers.mutinybim;
  const auth = {
    type: "oauth",
    authorizationUrl: origin + "/oauth/authorize",
    tokenUrl: origin + "/oauth/token",
    registrationUrl: origin + "/oauth/register",
    client: { mode: "dcr" },
    resource: server.url,
    baseScopes: ["models"],
  };
  return { ...core, mcpServers: { mutinybim: { ...server, extensions: { "com.openai": { auth } } } } };
}

// Bundle the contributor guides from their canonical sources. Keep references
// inside the bundle local and link repository-only files (including scripts).
function contributorGuides() {
  const files = {};
  for (const skill of ["kernel-lens", "feature-qc"]) {
    const folder = `skills/${skill}`;
    const refs = readdirSync(join(root, ".agents", folder, "references"))
      .filter(file => file.endsWith(".md")).sort().map(file => "references/" + file);
    for (const file of ["SKILL.md", ...refs]) {
      const path = `${folder}/${file}`;
      let text = read(".agents/" + path).toString("utf8");
      if (file === "SKILL.md") {
        // Portable skills use flat metadata. Drop the nested Hermes-only hints.
        text = text.replace(/^  hermes:\n(?:    .*\n)+/m, "");
        assert.deepEqual(skillProblems(skill, text), []);
      }
      files[path] = text;
    }
  }
  for (const [path, text] of Object.entries(files)) {
    files[path] = text.replace(/\]\(([^)]+)\)/g, (link, target) => {
      if (/^(https:\/\/|#)/.test(target)) return link;
      const [ref, hash] = target.split("#");
      const dest = posix.join(posix.dirname(path), ref);
      if (Object.hasOwn(files, dest)) return link;
      const repoPath = posix.join(".agents", dest);
      assert(!repoPath.startsWith("../") && existsSync(join(root, repoPath)), `Broken link in ${path}: ${target}`);
      return `](https://github.com/permitzip/mutinybim/blob/main/${repoPath}${hash ? "#" + hash : ""})`;
    });
  }
  return files;
}

export function build(outDir, buildNumber = process.env.PLUGIN_BUILD_NUMBER) {
  const manifest = source("plugin.json");
  const plugin = JSON.parse(manifest);
  const skill = source(skillPath);
  assert.deepEqual(pluginJsonProblems(plugin), []);
  assert.equal(plugin.name, "mutinybim");
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(skillProblems(plugin.name, skill.toString("utf8")), []);
  if (buildNumber !== undefined) {
    assert.match(buildNumber, /^[1-9]\d*$/);
    plugin.version = plugin.version.replace(/\d+$/, buildNumber);
  }
  const listing = plugin.extensions["com.openai"].interface;
  assert.equal(listing.logo, "./assets/icon.png");
  assert.equal(listing.composerIcon, listing.logo);
  const connection = chatgptConnection(JSON.parse(read("packages/bim-plugin/mcp.json")));
  const files = {
    "plugin.json": JSON.stringify(plugin, null, 2) + "\n",
    "mcp.json": JSON.stringify(connection, null, 2) + "\n",
    "assets/icon.png": read("packages/bim-ui/assets/mutiny-icon-512.png"),
    [skillPath]: skill,
    ...contributorGuides(),
  };

  // Stage only public files. A fresh archive avoids retaining entries from prior builds.
  const stage = mkdtempSync(join(tmpdir(), "mutinybim-chatgpt-"));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      const path = join(stage, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      chmodSync(path, 0o644);
      utimesSync(path, 946684800, 946684800);
    }
    const archive = execFileSync("zip", ["-qX", "-", ...Object.keys(files)], {
      cwd: stage, env: { ...process.env, TZ: "UTC" }, maxBuffer: 10 * 1024 * 1024,
    });
    mkdirSync(outDir, { recursive: true });
    const output = join(outDir, `MutinyBIM-ChatGPT-${plugin.version}.zip`);
    writeFileSync(output, archive);
    return output;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(build(join(here, "dist")));
