/**
 * @jest-environment node
 *
 * The open MutinyBIM tool server end to end, as an outside agent uses it: an
 * MCP client connects to `createBimToolServer` with the open local host (an
 * in-memory model server, the real local script runner, approvals asked
 * through MCP elicitation) and walks the script workflow: reference → check
 * → run (a preview that changes nothing) → apply (the person approves in the
 * client) → the model changed. Then the same server over streamable HTTP.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { KIT_ENTRIES, KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { elementsOfKind, quantityHandoff } from "@permitzip/bim-kernel";
import { CORE_TOOLS, LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, MemoryScriptLibrary, createLocalHost, serveHttp, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");

const SCRIPT = [
  'import { defineScript } from "@permitzip/bim-script";',
  "export default defineScript({",
  '  kind: "layout",',
  "  reads: { levels: true },",
  "  parameters: {},",
  "  run(ctx) {",
  '    ctx.edit({ type: "create_level", levelId: "level-2", name: "Level 2", elevationMm: 4000 });',
  "  },",
  "});",
  "",
].join("\n");

type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

describe("oss-local-end-to-end: an MCP client runs a script through the open tool server and the model changes", () => {
  let models: LocalModelServer;
  const asked: string[] = [];
  let answer: "approve" | "decline" = "approve";

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
  });
  afterAll(() => models.close());

  async function connect(waitForPerson?: () => Promise<void>, exportsDir?: string, approve: "ask" | "auto" = "ask"): Promise<Client> {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve, ...(exportsDir ? { exportsDir } : {}) });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "oss-e2e", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push(request.params.message);
      await waitForPerson?.();
      return answer === "approve" ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  }

  it("lists exactly the core pack", async () => {
    const client = await connect();
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([...CORE_TOOLS]);
    await client.close();
  });

  it("reference → check → run (nothing changes) → apply after the person approves → the model has the new level", async () => {
    const prompted = Promise.withResolvers<void>();
    const confirm = Promise.withResolvers<void>();
    const client = await connect(async () => { prompted.resolve(); await confirm.promise; });
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));

    const reference = await call("bim_script_reference", {});
    expect(reference.script_machine).toEqual({ ready: true });
    expect(reference.kit).toEqual(expect.arrayContaining([expect.any(String)]));

    const checked = await call("bim_check_output", { model_id: "demo", script: { source: SCRIPT, reads: { levels: true } } });
    expect(checked).toMatchObject({ status: "ok", findings: [] });

    const before = await models.head("demo");
    const preview = await call("bim_run_script", { model_id: "demo", script: { source: SCRIPT, reads: { levels: true } } });
    expect(preview).toMatchObject({ status: "previewed", kind: "edits", changes: { creates: 1, edits: 0, deletes: 0 }, approval: "session_allowed" });
    expect(await models.head("demo")).toEqual(before);

    const applyWith = preview.apply_with as { tool: string; args: Body };
    expect(applyWith.tool).toBe("bim_apply_output");
    const applying = call(applyWith.tool, applyWith.args);
    void applying.catch(() => {});
    try {
      await prompted.promise;
      expect(await models.head("demo")).toEqual(before);
    } finally {
      confirm.resolve();
    }
    const applied = await applying;
    expect(applied).toMatchObject({ status: "saved" });
    expect(asked).toEqual([expect.stringContaining('land "')]);

    const after = await models.head("demo");
    if (!before || !after) throw new Error("no model head");
    expect(after.elements["level-2"]).toMatchObject({ id: "level-2", kind: "level", name: "Level 2", elevationMm: 4000 });
    expect(Number(after.revision)).toBe(Number(before.revision) + 1);
    const { "level-2": _created, ...others } = after.elements;
    expect({ ...after, revision: before.revision, elements: others }).toEqual(before);
    await client.close();
  }, 120_000);

  it("a declined approval lands nothing", async () => {
    answer = "decline";
    const client = await connect();
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const source = SCRIPT.replace(/level-2/g, "level-3").replace("Level 2", "Level 3").replace("4000", "8000");
    const preview = await call("bim_run_script", { model_id: "demo", script: { source, reads: { levels: true } } });
    const before = await models.head("demo");
    const declined = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(declined).toMatchObject({ status: "not_approved", nothing_changed: true });
    expect(await models.head("demo")).toEqual(before);
    answer = "approve";
    await client.close();
  }, 120_000);

  it("rehearses the quantity handoff on a clean model, without writing until approval", async () => {
    const modelId = "quantity-approval";
    await models.seed(starterModel(modelId));
    const client = await connect();
    try {
      const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
      const source = KIT_EXAMPLE_SOURCES["quantity-handoff"]!;
      const script = { source, reads: { levels: true } };
      expect(await call("bim_check_output", { model_id: modelId, script })).toMatchObject({ status: "ok", findings: [] });
      const before = (await models.head(modelId))!;
      const args = { model_id: modelId, script };
      const preview = await call("bim_run_script", args);
      expect(preview).toMatchObject({ status: "previewed" });
      expect(await models.head(modelId)).toEqual(before);
      answer = "decline";
      expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "not_approved" });
      expect(await models.head(modelId)).toEqual(before);
      answer = "approve";
      const again = await call("bim_run_script", args);
      expect(await call("bim_apply_output", (again.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
      const after = (await models.head(modelId))!;
      const [u] = elementsOfKind(after.elements, "drawing_underlay");
      expect(u?.referenceMeasurements?.map((row) => [row.kind, row.quantity.value, row.review])).toEqual([
        ["length", 5, "accepted"], ["count", 2, "pending"], ["area", 15, "pending"],
      ]);
      const handoff = quantityHandoff(after, { observedDigests: new Map([[u!.id, u!.source.sourceDigest!]]) });
      expect(handoff.pdfMeasurements).toHaveLength(3);
      expect(handoff.referenceCounts).toMatchObject({ accepted: 1, pending: 2 });
      expect(handoff.modelQuantities.find((row) => row.measure === "qto.length")?.value).toBe(5);
    } finally {
      answer = "approve";
      await client.close();
    }
  }, 120_000);

  it("a part script previews part types and saves them to the library after the person approves", async () => {
    const client = await connect();
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const part = KIT_ENTRIES.find((e) => e.name === "PartBuilder.connector")?.example ?? "";
    const preview = await call("bim_run_script", { script: { source: part, reads: {} } });
    expect(preview).toMatchObject({ status: "previewed", kind: "part_types", approval: "ask_every_time" });
    const args = { ...(preview.apply_with as { args: Body }).args, save_as: { key: "local.sample_part", name: "Sample part", version: "1.0.0" } };
    const saved = await call("bim_save_part_type", args);
    expect(saved).toMatchObject({ status: "saved", library: "firm", script: { key: "local.sample_part", result: "saved" } });
    expect(asked.at(-1)).toContain("save 1 part type");
    const listed = await call("bim_script_reference", { library: "list" });
    expect(listed.scripts).toEqual([expect.objectContaining({ key: "local.sample_part", yours: true })]);
    await client.close();
  }, 120_000);

  it("saves what is painted on a part and leaves its picture file in the project, and says so before and after", async () => {
    const opened = jest.spyOn(MemoryScriptLibrary.prototype, "forCaller");
    const client = await connect();
    try {
      const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
      const plain = KIT_ENTRIES.find((e) => e.name === "PartBuilder.material")?.example ?? "";
      const source = plain.replace("marks: [", `marks: [{ kind: "picture", picture: { fileId: "private-file", contentHash: "sha384:${"0".repeat(96)}" }, x: 0, y: 0, width: 64, height: 64 },`);
      expect(source).not.toBe(plain);
      const preview = await call("bim_run_script", { script: { source, reads: {} } });
      const saved = await call("bim_save_part_type", { ...(preview.apply_with as { args: Body }).args, save_as: { key: "local.pictured", name: "Pictured", version: "1.0.0" } });
      expect(saved).toMatchObject({ status: "saved", message: expect.stringContaining("Its picture stays in this project") });
      expect(asked.at(-1)).toContain("Its picture stays in this project");
      const library = opened.mock.results.at(-1)?.value as ReturnType<MemoryScriptLibrary["forCaller"]>;
      const kept = JSON.stringify((await library.partTypes()).filter(({ body }) => body.key === "example.crate").map(({ body }) => body.definition));
      expect(kept).toContain("part.wood");
      expect(kept).toContain('"TOP"');
      expect(kept).not.toContain("private-file");
    } finally {
      opened.mockRestore();
      await client.close();
    }
  }, 120_000);

  it("publishes the approved editing export once, then serves a read-only export directly from the saved model", async () => {
    const modelId = "file-approval";
    await models.seed(starterModel(modelId));
    const exportsDir = await mkdtemp(join(tmpdir(), "mutinybim-export-"));
    const client = await connect(undefined, exportsDir, "auto");
    try {
      const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
      const source = KIT_EXAMPLE_SOURCES["export-3d-object"]!;
      const before = (await models.head(modelId))!;
      const preview = await call("bim_run_script", { model_id: modelId, script: { source, reads: { levels: true } } });
      expect(preview).toMatchObject({
        status: "previewed", approval: "ask_every_time",
        export_manifest: { source: "saved_model", base_revision: before.revision, status: "pending_approval", files: expect.arrayContaining([
          expect.objectContaining({ file_name: "AHU-1.obj", target: "obj", scope: { kind: "elements", ids: [expect.any(String)] }, options: { center_at_origin: true, detail: "fine", unit: "in" } }),
        ]) },
      });
      expect(preview.exported_files).toBeUndefined();
      expect(await readdir(exportsDir)).toEqual([]);
      expect(await models.head(modelId)).toEqual(before);
      const args = (preview.apply_with as { args: Body }).args;
      const promptCount = asked.length;
      expect(await call("bim_apply_output", { ...args, approval: "session_allowed" })).toMatchObject({ status: "refused" });
      expect(await call("bim_apply_output", { ...args, base_revision: before.revision + 1 })).toMatchObject({ status: "stale_preview" });
      expect(asked).toHaveLength(promptCount);
      answer = "decline";
      expect(await call("bim_apply_output", args)).toMatchObject({ status: "not_approved" });
      expect(asked.at(-1)).toContain("AHU-1.obj");
      expect(await readdir(exportsDir)).toEqual([]);
      expect(await models.head(modelId)).toEqual(before);
      answer = "approve";
      const saved = await call("bim_apply_output", args);
      const head = (await models.head(modelId))!;
      expect(saved).toMatchObject({ status: "saved", revision: before.revision + 1 });
      expect(head.revision).toBe(saved.revision);
      const files = saved.exported_files as { file_path: string; target: string; revision: number; sha256: string }[];
      expect(files).toHaveLength(3);
      for (const file of files) {
        expect(file.revision).toBe(head.revision);
        const bytes = await readFile(file.file_path);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
        if (file.target === "glb") expect(bytes.subarray(0, 4).toString()).toBe("glTF");
        if (file.target === "obj") expect(bytes.toString()).toMatch(/^f /m);
      }
      const modelExportsDir = join(exportsDir, modelId);
      const names = await readdir(modelExportsDir);
      expect(await call("bim_apply_output", args)).toEqual(expect.not.objectContaining({ status: "saved" }));
      expect(await readdir(modelExportsDir)).toEqual(names);
      const beforeRead = asked.length;
      const readOnly = `import { defineScript } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
          ctx.export({ target: "glb", scope: { kind: "model" }, label: "Saved model", fileName: "saved.glb" });
        } });`;
      const read = await call("bim_run_script", { model_id: modelId, script: { source: readOnly, reads: {} } });
      expect(read).toMatchObject({ status: "reported", exported_files: [expect.objectContaining({ revision: head.revision })] });
      expect(asked).toHaveLength(beforeRead);
      expect(await models.head(modelId)).toEqual(head);
      expect(await readdir(modelExportsDir)).toHaveLength(names.length + 1);
    } finally {
      answer = "approve";
      await client.close();
      await rm(exportsDir, { recursive: true, force: true });
    }
  }, 120_000);

  it("waits for the saved firm part type before exporting it and refuses unrelated scopes", async () => {
    const exportsDir = await mkdtemp(join(tmpdir(), "mutinybim-part-export-"));
    const client = await connect(undefined, exportsDir);
    try {
      const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
      const source = `import { defineScript, parts, units } from "@permitzip/bim-script";
        export default defineScript({ kind: "part", reads: {}, parameters: {}, run(ctx) {
          const part = parts.part("Export Fixture", { type: "Box", category: "mechanical_equipment" });
          part.box({ length: units.mm(300), width: units.mm(200), height: units.mm(100) });
          ctx.parts.define("example.export-box", part.build());
          ctx.export({ target: "glb", scope: { kind: "elements", ids: ["example.export-box"] }, label: "Exact part", fileName: "part.glb" });
        } });`;
      const invalid = await call("bim_run_script", { script: { source: source.replace('{ kind: "elements", ids: ["example.export-box"] }', '{ kind: "model" }'), reads: {} } });
      expect(invalid).toMatchObject({ export_manifest: { status: "not_ready" } });
      expect(invalid.apply_with).toBeUndefined();
      const mixed = await call("bim_run_script", { script: { source: source.replace('ids: ["example.export-box"]', 'ids: ["example.export-box", "unrelated"]'), reads: {} } });
      expect(mixed).toMatchObject({ status: "has_issues", message: expect.stringContaining("only select the part-type IDs saved by this script"), export_manifest: { status: "not_ready" } });
      expect(mixed.apply_with).toBeUndefined();
      expect(await readdir(exportsDir)).toEqual([]);
      const preview = await call("bim_run_script", { script: { source, reads: {} } });
      expect(preview).toMatchObject({ status: "previewed", export_manifest: { source: "saved_part_types", status: "pending_approval" } });
      expect(preview.exported_files).toBeUndefined();
      const args = { ...(preview.apply_with as { args: Body }).args, save_as: { key: "local.export_example", name: "Export fixture", version: "1.0.0" } };
      answer = "decline";
      expect(await call("bim_save_part_type", args)).toMatchObject({ status: "not_approved" });
      expect(await readdir(exportsDir)).toEqual([]);
      answer = "approve";
      const saved = await call("bim_save_part_type", args);
      if (!saved.exported_files) throw new Error(JSON.stringify(saved));
      expect(saved).toMatchObject({
        status: "saved", export_source: { kind: "saved_part_types", parts: [{ type_id: "example.export-box", library_revision: expect.any(Number) }] },
        exported_files: [expect.objectContaining({ target: "glb", file_path: expect.any(String) })],
      });
      const [file] = saved.exported_files as { file_path: string }[];
      expect((await readFile(file!.file_path)).subarray(0, 4).toString()).toBe("glTF");
    } finally {
      answer = "approve";
      await client.close();
      await rm(exportsDir, { recursive: true, force: true });
    }
  }, 120_000);

  it("the same server over streamable HTTP", async () => {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
    const http = await serveHttp(() => createBimToolServer({ host, schemas: LOCAL_SCHEMAS }));
    try {
      const client = new Client({ name: "oss-e2e-http", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(http.url)));
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...CORE_TOOLS]);
      const summary = bodyOf(await client.callTool({ name: "bim_model_summary", arguments: { model_id: "demo" } }));
      expect(summary).toMatchObject({ modelId: "demo", countsByKind: { level: 2 } });
      await client.close();
    } finally {
      await http.close();
    }
  }, 60_000);
});
