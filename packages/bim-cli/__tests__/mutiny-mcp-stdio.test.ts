/**
 * @jest-environment node
 *
 * `mutiny mcp` over stdio (#2270): starts the core MCP server (at most 10
 * tools, no new MCP tools) either in ephemeral local in-memory mode (`mutiny mcp`)
 * or backed by a model file (`mutiny mcp <file>`), supports clean `--help` /
 * exit codes, runs a read-only `bim_run_script`, and reads back cleanly from a
 * fresh client.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CORE_TOOL_BUDGET } from "@permitzip/bim-mcp";
import { runMutiny, type MutinyIo } from "../src/cli";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MUTINY_BIN = path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs");

const READ_ONLY_LEVELS_SCRIPT = [
  'import { defineScript } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
  '  ctx.report("levels", ctx.model.levels().map((l) => ({ id: l.id, name: l.name })));',
  "} });",
].join("\n");

const TOOL_TIMEOUT = { timeout: 90_000 };

async function callJson(client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args }, undefined, TOOL_TIMEOUT);
  expect(result.isError ?? false).toBe(false);
  const content = (result.content as readonly { readonly type: string; readonly text?: string }[]).find((c) => c.type === "text");
  expect(content?.text).toBeTruthy();
  return JSON.parse(content?.text ?? "{}") as Record<string, unknown>;
}

async function runCliInProcess(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: MutinyIo = {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async (f, bytes) => {
      await writeFile(f, bytes);
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  const code = await runMutiny(argv, io);
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

describe("mutiny mcp stdio", () => {
  it("prints usage and exits 0 on --help, and exits 2 on unknown flags", async () => {
    const help = spawnSync(process.execPath, [MUTINY_BIN, "mcp", "--help"], { cwd: REPO_ROOT, encoding: "utf8", timeout: 30_000 });
    expect(help.error).toBeUndefined();
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/^usage: mutiny mcp/);
    expect(help.stderr).toBe("");

    const bad = await runCliInProcess(["mcp", "--not-a-real-flag"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("Unknown option --not-a-real-flag");
  });

  it("starts in-memory core MCP over stdio with no file, stays within 10 tools, and runs a read-only script", async () => {
    const client = new Client({ name: "mutiny-stdio-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MUTINY_BIN, "mcp", "--read-only"],
      cwd: REPO_ROOT,
      stderr: "pipe",
    });
    try {
      await client.connect(transport, TOOL_TIMEOUT);
      const { tools } = await client.listTools(undefined, TOOL_TIMEOUT);
      const names = tools.map((t) => t.name);
      expect(names.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
      expect(names).toEqual(expect.arrayContaining(["bim_script_reference", "bim_check_output", "bim_run_script", "bim_model_summary"]));

      const summary = await callJson(client, "bim_model_summary", { model_id: "demo" });
      expect(summary).toMatchObject({ modelId: "demo", revision: 0, elementCount: 1 });

      const scriptArgs = { model_id: "demo", script: { source: READ_ONLY_LEVELS_SCRIPT, reads: { levels: true } } };
      const checked = await callJson(client, "bim_check_output", scriptArgs);
      expect(checked.status).toBe("ok");

      const ran = await callJson(client, "bim_run_script", scriptArgs);
      expect(ran).toMatchObject({
        status: "reported",
        nothing_changed: true,
        report: [{ label: "levels", value: [expect.objectContaining({ name: "Level 1" })] }],
      });
      expect(ran.apply_with).toBeUndefined();

      const after = await callJson(client, "bim_model_summary", { model_id: "demo" });
      expect(after).toMatchObject({ modelId: "demo", revision: 0, elementCount: 1 });
    } finally {
      await client.close();
    }
  }, 180_000);

  it("serves a model file over stdio and reads back cleanly from a fresh client", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mutiny-mcp-stdio-"));
    const modelPath = path.join(dir, "headless-check.model.json");
    try {
      const created = await runCliInProcess(["new", modelPath, "--json"]);
      expect(created.code).toBe(0);
      const beforeBytes = readFileSync(modelPath, "utf8");

      const first = new Client({ name: "mutiny-stdio-first", version: "1.0.0" });
      const firstTransport = new StdioClientTransport({
        command: process.execPath,
        args: [MUTINY_BIN, "mcp", modelPath, "--read-only"],
        cwd: REPO_ROOT,
        stderr: "pipe",
      });
      try {
        await first.connect(firstTransport, TOOL_TIMEOUT);
        const { tools } = await first.listTools(undefined, TOOL_TIMEOUT);
        expect(tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
        const ran = await callJson(first, "bim_run_script", {
          model_id: "headless-check",
          script: { source: READ_ONLY_LEVELS_SCRIPT, reads: { levels: true } },
        });
        expect(ran).toMatchObject({ status: "reported", nothing_changed: true });
      } finally {
        await first.close();
      }
      expect(readFileSync(modelPath, "utf8")).toBe(beforeBytes);

      const second = new Client({ name: "mutiny-stdio-fresh", version: "1.0.0" });
      const secondTransport = new StdioClientTransport({
        command: process.execPath,
        args: [MUTINY_BIN, "mcp", modelPath, "--read-only"],
        cwd: REPO_ROOT,
        stderr: "pipe",
      });
      try {
        await second.connect(secondTransport, TOOL_TIMEOUT);
        const summary = await callJson(second, "bim_model_summary", { model_id: "headless-check" });
        expect(summary).toMatchObject({ modelId: "headless-check", revision: 0, elementCount: 1 });
      } finally {
        await second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
