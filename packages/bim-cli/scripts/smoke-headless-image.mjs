#!/usr/bin/env node
// Smoke-test a built mutinybim-headless container image end to end:
//   node packages/bim-cli/scripts/smoke-headless-image.mjs <image-tag>
//
// Verifies non-root execution, `mutiny doctor`, `mutiny examples`, `mutiny new`
// + `mutiny check` + `mutiny export ifc`, `mutiny check` and a read-only example
// on the Showcase inside the image, and a live `mutiny mcp` stdio round-trip
// (<= 10 tools, read-only `bim_run_script`, read back from a fresh client).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const image = process.argv[2];
if (!image) {
  process.stderr.write("usage: smoke-headless-image.mjs <docker-image-tag>\n");
  process.exit(2);
}

const MAX_CORE_TOOLS = 10;
const MCP_TIMEOUT = { timeout: 90_000 };
const READ_ONLY_SCRIPT = [
  'import { defineScript } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
  '  ctx.report("Headless levels", ctx.model.levels().map(({ id, name }) => ({ id, name })));',
  "} });",
].join("\n");

const workDir = fs.mkdtempSync(path.join(tmpdir(), "mutiny-headless-smoke-"));
// Container runs as non-root `node` (UID 1000); allow it to write into the temp mount.
fs.chmodSync(workDir, 0o777);

function dockerRun(args, { allowExitCodes = [0], timeout = 240_000 } = {}) {
  const result = spawnSync("docker", ["run", "--rm", ...args], {
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!allowExitCodes.includes(result.status ?? -1)) {
    throw new Error(`docker run ${args.join(" ")} exited ${String(result.status)}:\n${result.stderr || result.stdout}`);
  }
  return result;
}

async function callToolJson(client, name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, MCP_TIMEOUT);
  assert.equal(result.isError ?? false, false, `Tool ${name} returned an error.`);
  const text = result.content.find((item) => item.type === "text")?.text;
  assert.ok(text, `Tool ${name} did not return text.`);
  return JSON.parse(text);
}

try {
  // 1. Non-root user and CLI health.
  const uid = execFileSync("docker", ["run", "--rm", "--entrypoint", "id", image, "-u"], { encoding: "utf8" }).trim();
  assert.notEqual(uid, "0", "Headless image must not run as root.");
  const doctor = JSON.parse(dockerRun([image, "doctor", "--json"]).stdout);
  assert.equal(doctor.checks.find((c) => c.id === "cli")?.status, "ok", "mutiny doctor cli check must pass.");

  // 2. Examples catalog (using `mutiny <cmd>` entrypoint form).
  const examples = JSON.parse(dockerRun([image, "mutiny", "examples", "--json"]).stdout);
  assert.ok(Array.isArray(examples) && examples.some((e) => e.name === "small-office"), "mutiny examples must list small-office.");

  // 3. Clean model: new -> check (exit 0) -> export ifc.
  const created = JSON.parse(dockerRun(["-v", `${workDir}:/work`, image, "mutiny", "new", "/work/office.model.json", "--example", "small-office", "--json"]).stdout);
  assert.equal(created.status, "made");
  assert.ok(created.countsByKind.wall > 0);

  const officeCheck = JSON.parse(dockerRun(["-v", `${workDir}:/work`, image, "mutiny", "check", "/work/office.model.json", "--json"]).stdout);
  assert.equal(officeCheck.status, "pass");
  assert.equal(officeCheck.model_checks.total, 0);
  assert.equal(officeCheck.coordination.by_severity.error, 0);

  const exported = JSON.parse(dockerRun(["-v", `${workDir}:/work`, image, "mutiny", "export", "ifc", "/work/office.model.json", "--out", "/work/office.ifc", "--json"]).stdout);
  assert.equal(exported.status, "written");
  assert.ok(fs.readFileSync(path.join(workDir, "office.ifc"), "utf8").startsWith("ISO-10303-21;"), "Exported IFC must start with STEP header.");

  // 4. Showcase snapshot inside the built image: `mutiny check` + one read-only example.
  const makeShowcase = [
    'import { writeFileSync } from "node:fs";',
    'import { installFirstPartyAddOns } from "@permitzip/bim-first-party";',
    'import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";',
    'import { modelFileText } from "@permitzip/bim-cli";',
    "installFirstPartyAddOns();",
    'const model = createShowcaseDemoModel("showcase");',
    'writeFileSync("/work/showcase.model.json", modelFileText(model));',
    "console.log(JSON.stringify({ modelId: model.modelId, elements: Object.keys(model.elements).length }));",
    "process.exit(0);",
  ].join("\n");
  const showcaseOut = dockerRun(
    ["-v", `${workDir}:/work`, "--entrypoint", "sh", image, "-c", `cd /app && node --import tsx --input-type=module -e '${makeShowcase}'`],
    { timeout: 300_000 },
  ).stdout.trim();
  const showcaseMeta = JSON.parse(showcaseOut.split("\n").at(-1) ?? "{}");
  assert.ok(showcaseMeta.elements > 1000, "Showcase snapshot must contain the full campus model.");

  const showcaseCheckRun = dockerRun(
    ["-v", `${workDir}:/work`, image, "mutiny", "check", "/work/showcase.model.json", "--json"],
    { allowExitCodes: [0, 1], timeout: 240_000 },
  );
  const showcaseCheck = JSON.parse(showcaseCheckRun.stdout);
  assert.equal(showcaseCheck.model_checks.total, 0, "Showcase must have zero model invariant issues.");
  assert.equal(showcaseCheckRun.status, showcaseCheck.status === "pass" ? 0 : 1, "mutiny check exit code must match pass/fail status.");

  const showcaseExample = JSON.parse(
    dockerRun(["-v", `${workDir}:/work`, image, "mutiny", "run", "envelope-compiler-notes", "--model", "/work/showcase.model.json", "--json"], { timeout: 240_000 }).stdout,
  );
  assert.equal(showcaseExample.status, "reported");
  assert.equal(showcaseExample.nothing_changed, true);

  // 5. Core MCP server over stdio inside the image: file-backed round-trip + fresh client readback.
  const officeBefore = fs.readFileSync(path.join(workDir, "office.model.json"), "utf8");
  const firstClient = new Client({ name: "headless-smoke-1", version: "1.0.0" });
  const firstTransport = new StdioClientTransport({
    command: "docker",
    args: ["run", "--rm", "-i", "-v", `${workDir}:/work`, image, "mutiny", "mcp", "/work/office.model.json", "--read-only"],
    stderr: "inherit",
  });
  let toolNames = [];
  let reportedLevels = 0;
  try {
    await firstClient.connect(firstTransport, MCP_TIMEOUT);
    const { tools } = await firstClient.listTools(undefined, MCP_TIMEOUT);
    toolNames = tools.map((t) => t.name).sort();
    assert.ok(toolNames.length <= MAX_CORE_TOOLS, `Expected <= ${MAX_CORE_TOOLS} tools, got ${toolNames.length}.`);
    assert.ok(toolNames.includes("bim_run_script") && toolNames.includes("bim_model_summary"));

    const scriptArgs = { model_id: "office", script: { source: READ_ONLY_SCRIPT, reads: { levels: true } } };
    const checked = await callToolJson(firstClient, "bim_check_output", scriptArgs);
    assert.equal(checked.status, "ok");

    const ran = await callToolJson(firstClient, "bim_run_script", scriptArgs);
    assert.equal(ran.status, "reported");
    assert.equal(ran.nothing_changed, true);
    assert.equal(ran.apply_with, undefined);
    reportedLevels = ran.report?.[0]?.value?.length ?? 0;
    assert.ok(reportedLevels >= 2, `Expected >= 2 levels in small-office, got ${reportedLevels}.`);
  } finally {
    await firstClient.close();
  }
  assert.equal(fs.readFileSync(path.join(workDir, "office.model.json"), "utf8"), officeBefore, "Read-only MCP run must leave model file unchanged.");

  // Fresh client readback on the same file.
  const freshClient = new Client({ name: "headless-smoke-2", version: "1.0.0" });
  const freshTransport = new StdioClientTransport({
    command: "docker",
    args: ["run", "--rm", "-i", "-v", `${workDir}:/work`, image, "mutiny", "mcp", "/work/office.model.json", "--read-only"],
    stderr: "inherit",
  });
  try {
    await freshClient.connect(freshTransport, MCP_TIMEOUT);
    const summary = await callToolJson(freshClient, "bim_model_summary", { model_id: "office" });
    assert.equal(summary.modelId, "office");
    assert.equal(summary.revision, 1);
  } finally {
    await freshClient.close();
  }

  // 6. Ephemeral in-memory `mutiny mcp --read-only` (no <file>).
  const memClient = new Client({ name: "headless-smoke-mem", version: "1.0.0" });
  const memTransport = new StdioClientTransport({
    command: "docker",
    args: ["run", "--rm", "-i", image, "mutiny", "mcp", "--read-only"],
    stderr: "inherit",
  });
  try {
    await memClient.connect(memTransport, MCP_TIMEOUT);
    const { tools } = await memClient.listTools(undefined, MCP_TIMEOUT);
    assert.ok(tools.length <= MAX_CORE_TOOLS);
    const summary = await callToolJson(memClient, "bim_model_summary", { model_id: "demo" });
    assert.equal(summary.modelId, "demo");
    assert.equal(summary.revision, 0);
  } finally {
    await memClient.close();
  }

  console.log(JSON.stringify({
    image,
    uid,
    examplesCount: examples.length,
    officeCheck: officeCheck.status,
    showcase: {
      elements: showcaseMeta.elements,
      checkStatus: showcaseCheck.status,
      checkExit: showcaseCheckRun.status,
      modelIssues: showcaseCheck.model_checks.total,
      coordErrors: showcaseCheck.coordination.by_severity.error,
      exampleStatus: showcaseExample.status,
    },
    mcp: { toolCount: toolNames.length, tools: toolNames, reportedLevels },
  }, null, 2));
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
