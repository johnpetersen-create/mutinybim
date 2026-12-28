/**
 * @jest-environment node
 *
 * A chosen-pieces IFC whose native slab would get a GlobalId an earlier import already holds is refused at preview,
 * naming both slabs, before anyone is asked to approve (#2786). Generated GlobalIds come from the project the host
 * writes under, so the check takes the host's project ID; under another project the same slabs don't clash.
 *
 * Fails on main: the scope check doesn't know the project, so the preview offers the edit for approval and the
 * export is refused only when the file is written.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { LOCAL_PROJECT_ID, LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import { exportScopeIssue, exportScriptRequests } from "../src/scripts/export-files";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const NATIVE: ScriptExportRequest = { target: "ifc", scope: { kind: "elements", ids: ["native-slab"] }, label: "Native slab" };

const script = (lines: readonly string[]) => ({
  reads: { levels: true },
  source: [
    'import { defineScript } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
    ...lines,
    "} });",
  ].join("\n"),
});

const SLAB = '  ctx.edit({ type: "create_element", kind: "slab", elementId: "native-slab", levelId: "level-1",'
  + ' placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] }, size: { thicknessMm: 200 } });';

describe("a chosen slab whose generated GlobalId an import already holds", () => {
  let models: LocalModelServer;
  let client: Client;
  let clash: ModelState;
  let generated: string;
  let exporterCalls = 0;
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ seededModelsOnly: true });
    await models.seed(starterModel("pieces"));
    const local = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    // Build the isolated runner before starting the first timed MCP request.
    await expect(local.runner(undefined).availability()).resolves.toEqual({ ok: true });
    const host = {
      ...local,
      // The local host's own project rule, counted: nothing may be written for a refused request.
      exportFiles: async (_extra: unknown, args: { project_id: string; model_id?: string }, model: ModelState, requests: readonly ScriptExportRequest[]) => {
        exporterCalls++;
        return exportScriptRequests(model, requests, { project: { id: local.exportProjectId!(args, model) } });
      },
    };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "export-globalid-preflight", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    // A native slab, then a second model where an earlier import holds the GlobalId that slab is generated under "local".
    const preview = await call("bim_run_script", { model_id: "pieces", script: script([SLAB]) });
    expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
    const head = (await models.head("pieces"))!;
    const native = head.elements["native-slab"];
    if (native?.kind !== "slab") throw new Error("Expected the native slab");
    const id = exportIfc({ model: head, project: { id: LOCAL_PROJECT_ID, name: "" }, timeStamp: "2026-12-28T00:00:00Z" }).report.globalIds["native-slab"];
    if (!id) throw new Error("Expected a generated GlobalId");
    generated = id;
    const imported = { ...native, id: asElementId("imported-slab"), provenance: { ifcGlobalId: generated } };
    clash = { ...head, modelId: "clash", elements: { "imported-slab": imported, ...head.elements } };
    await models.seed(clash);
  }, 240_000);

  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it.each([{ ids: ["native-slab"] }, { ids: ["native-slab", "imported-slab"] }])("refuses at preview with $ids selected, naming both slabs without approval", async ({ ids }) => {
    const before = (await models.head("clash"))!.revision;
    const calls = exporterCalls;
    const preview = await call("bim_run_script", { model_id: "clash", script: script([
      '  ctx.edit({ type: "create_level", levelId: "roof-9", name: "Roof 9", elevationMm: 30000 });',
      `  ctx.export(${JSON.stringify({ ...NATIVE, scope: { kind: "elements", ids } })});`,
    ]) });
    expect(preview).toMatchObject({ status: "has_issues", export_manifest: { status: "not_ready" } });
    expect(preview.message).toBe(`File request "Native slab" can't be written: IFC can't write "native-slab": the GlobalId it would get, ${generated}, already belongs to "imported-slab".`);
    expect(preview.apply_with).toBeUndefined();
    expect((await models.head("clash"))!.revision).toBe(before);
    expect(exporterCalls).toBe(calls);
  }, 120_000);

  it("names both slabs for a read-only run and writes nothing", async () => {
    const calls = exporterCalls;
    const answer = await call("bim_run_script", { model_id: "clash", script: script([`  ctx.export(${JSON.stringify(NATIVE)});`]) });
    expect(answer.exported_files).toBeUndefined();
    expect(answer.export_note).toContain(`the GlobalId it would get, ${generated}, already belongs to "imported-slab". Nothing was written.`);
    // A read-only run hands its files straight to the host's exporter, which refuses before building any.
    expect(exporterCalls).toBe(calls + 1);
  }, 120_000);

  it("finds no clash under another project, and the writer agrees", async () => {
    expect(await exportScopeIssue(clash, [NATIVE], LOCAL_PROJECT_ID)).toMatch(/native-slab.*imported-slab/);
    expect(await exportScopeIssue(clash, [NATIVE], "other-project")).toBeNull();
    // Without the host's project the check uses the default writer's, the model's own ID: no clash there either.
    expect(await exportScopeIssue(clash, [NATIVE])).toBeNull();
    const [file] = await exportScriptRequests(clash, [NATIVE], { project: { id: "other-project" } });
    expect(file?.fileName).toMatch(/\.ifc$/);
    await expect(exportScriptRequests(clash, [NATIVE], { project: { id: LOCAL_PROJECT_ID } })).rejects.toThrow(/imported-slab.*Nothing was written\./);
  }, 120_000);

  it("still exports the whole model", async () => {
    expect(await exportScopeIssue(clash, [{ target: "ifc", scope: { kind: "model" }, label: "Whole" }], LOCAL_PROJECT_ID)).toBeNull();
  }, 120_000);
});
