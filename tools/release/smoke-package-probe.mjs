// Copied into the isolated install and executed with that install's SDK.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const modelId = "package-smoke";
const client = new Client({ name: "package-smoke", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [process.argv[2], "--model", modelId, "--read-only"],
  cwd: process.cwd(),
  stderr: "inherit",
});
const deadline = { timeout: 10_000 };
let step = "start the installed entrypoint";
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, deadline);
  assert.equal(result.isError ?? false, false, `The installed server must answer ${name}.`);
  const content = result.content.find((item) => item.type === "text");
  assert.ok(content, `The ${name} response did not contain text.`);
  return JSON.parse(content.text);
}
try {
  await client.connect(transport, { timeout: 45_000 });
  step = "list the default tools";
  const { tools } = await client.listTools(undefined, deadline);
  const names = tools.map(({ name }) => name).sort();
  assert.ok(names.includes("bim_model_summary"), "The default pack must have the model summary tool.");
  assert.ok(names.length <= 10, "The local default must stay within the core tool budget.");
  step = "read the seeded model";
  const summary = await call("bim_model_summary", { model_id: modelId });
  assert.equal(summary.modelId, modelId);
  assert.equal(summary.revision, 0);
  assert.equal(summary.elementCount, 1, "The synthetic model must have its starter level.");
  const args = {
    model_id: modelId, script: {
      reads: { levels: true },
      source: [
        'import { defineScript } from "@permitzip/bim-script";',
        'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
        '  ctx.report("Packaged levels", ctx.model.levels().map(({ id, name }) => ({ id, name })));',
        '} });',
      ].join("\n"),
    },
  };
  step = "check the packaged script";
  const checked = await call("bim_check_output", args);
  assert.equal(checked.status, "ok");
  step = "run the packaged read-only script";
  const reported = await call("bim_run_script", args);
  assert.equal(reported.status, "reported");
  assert.equal(reported.nothing_changed, true);
  assert.equal(reported.apply_with, undefined);
  assert.equal(reported.report.length, 1);
  assert.equal(reported.report[0].label, "Packaged levels");
  const levels = reported.report[0].value;
  assert.ok(Array.isArray(levels) && levels.length === 1, "The script must read the synthetic model's actual level.");
  assert.equal(levels[0].name, "Level 1");
  assert.ok(typeof levels[0].id === "string" && levels[0].id.length > 0);
  step = "verify the model stayed at its saved revision";
  const after = await call("bim_model_summary", { model_id: modelId });
  assert.equal(after.revision, summary.revision);
  assert.equal(after.elementCount, summary.elementCount);
  console.log(JSON.stringify({
    server: client.getServerVersion(), tools: names,
    model: { id: modelId, revision: summary.revision, elements: summary.elementCount },
    script: { status: reported.status, levelCount: levels.length, unchangedRevision: after.revision },
  }));
} catch (error) {
  process.stderr.write(`Package smoke could not ${step}. ${error.message}\n`);
  process.exitCode = 1;
} finally {
  await client.close();
}
