/**
 * @jest-environment node
 *
 * A file request its format can't write is refused before any work is done
 * (#1958). IFC writes the whole model, one level, one view or chosen elements,
 * so IFC of one sheet can never succeed.
 *
 * Fails on main: a script that edits the model and asks for that file is
 * offered for approval, the edit is saved, and only then does the file fail.
 * A read-only batch builds its earlier files before reaching the bad one.
 */
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import type { Command } from "@permitzip/bim-kernel";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import { exportScopeIssue, exportScriptRequests } from "../src/scripts/export-files";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const MODEL_IFC: ScriptExportRequest = { target: "ifc", scope: { kind: "model" }, label: "Whole model" };
const SHEET_IFC: ScriptExportRequest = { target: "ifc", scope: { kind: "sheet", sheetId: "S-1" }, label: "Sheet S-1 only" };
const LEVEL_GLB: ScriptExportRequest = { target: "glb", scope: { kind: "level", levelId: "L1" }, label: "Level 1 mesh" };

const script = (edit: boolean, requests: readonly ScriptExportRequest[], commands: readonly Command[] = []) => ({
  reads: { levels: true },
  source: [
    'import { defineScript } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
    ...(edit ? ['  ctx.edit({ type: "create_level", levelId: "roof-9", name: "Roof 9", elevationMm: 30000 });'] : []),
    ...commands.map((c) => `  ctx.edit(${JSON.stringify(c)});`),
    ...requests.map((r) => `  ctx.export(${JSON.stringify(r)});`),
    "} });",
  ].join("\n"),
});

const chosenIfc = (...ids: string[]) => ({
  reads: { levels: true },
  source: [
    'import { defineScript } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {',
    '  ctx.edit({ type: "create_element", kind: "slab", elementId: "new-slab", levelId: "level-1",',
    '    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] }, size: { thicknessMm: 200 } });',
    '  ctx.edit({ type: "create_element", kind: "wall", elementId: "new-wall", levelId: "level-1",',
    '    placement: { kind: "line", start: { x: 0, y: 6000 }, end: { x: 5000, y: 6000 } }, size: { thicknessMm: 200, heightMm: 3000 } });',
    '  ctx.edit({ type: "create_hosted", elementId: "new-door", kind: "opening", openingType: "door", hostId: "new-wall", s: 2500, side: 1, size: { widthMm: 900, heightMm: 2100 } });',
    `  ctx.export({ target: "ifc", scope: { kind: "elements", ids: ${JSON.stringify(ids)} }, label: "One piece" });`,
    "} });",
  ].join("\n"),
});

describe("file requests a format can't write", () => {
  let models: LocalModelServer;
  let client: Client;
  let exporterCalls = 0;
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ seededModelsOnly: true });
    await models.seed(starterModel("demo"));
    const host = {
      ...createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" }),
      exportFiles: async (_extra: unknown, _args: unknown, model: Parameters<typeof exportScriptRequests>[0], requests: readonly ScriptExportRequest[]) => {
        exporterCalls++;
        return exportScriptRequests(model, requests);
      },
    };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "export-scope-preflight", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("does not offer an edit for approval when its file can never be written", async () => {
    const before = (await models.head("demo"))!.revision;
    const preview = await call("bim_run_script", { model_id: "demo", script: script(true, [SHEET_IFC]) });
    expect(preview).toMatchObject({ status: "has_issues", export_manifest: { status: "not_ready" } });
    expect(preview.message).toBe('File request "Sheet S-1 only" can\'t be written: IFC writes the whole model or one level or one view or chosen elements, not one sheet.');
    expect(preview.apply_with).toBeUndefined();
    expect((await models.head("demo"))!.revision).toBe(before);
    expect(exporterCalls).toBe(0);
  }, 120_000);

  it("counts a newly placed PDF in every CAD ZIP before offering an edit for approval", async () => {
    const before = (await models.head("demo"))!.revision;
    const calls = exporterCalls;
    const pdf = await PDFDocument.create();
    pdf.addPage([100, 100]).drawText("Detail");
    const uri = await pdf.saveAsBase64({ dataUri: true });
    const ids = Array.from({ length: 32 }, (_, i) => "review-" + i);
    const commands: Command[] = ids.map((sheetId, i) => ({ type: "create_sheet", sheetId, number: "S-" + i, name: "Review " + i }));
    commands.push({
      type: "add_drawing_item", itemId: "detail", ownerId: "review-0", shape: "figure",
      points: [{ x: 20, y: 20 }, { x: 70, y: 70 }],
      figure: { kind: "pdf", pdf: { name: "Detail.pdf", uri, page: 1, aspect: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 } } },
    });
    const zip: ScriptExportRequest = { target: "dwg", scope: { kind: "sheet", sheetId: "review-0" }, label: "Detail", zip: true };
    const preview = (pages: number, ...archives: ScriptExportRequest[]) => call("bim_run_script", { model_id: "demo",
      script: script(false, [{ target: "pdf", scope: { kind: "sheets", sheetIds: ids.slice(0, pages) }, label: "Review" }, ...archives], commands),
    });
    for (const answer of [await preview(32, zip), await preview(31, zip, { ...zip, target: "dxf" })]) {
      expect(answer).toMatchObject({ status: "has_issues", export_manifest: { status: "not_ready" } });
      expect(answer.message).toContain("32 PDF sheets");
      expect(answer.apply_with).toBeUndefined();
    }
    expect(await preview(31, zip)).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    expect((await models.head("demo"))!.revision).toBe(before);
    expect(exporterCalls).toBe(calls);
  }, 120_000);

  it("refuses a proposed wall chosen without the door proposed in it, before approval or saving", async () => {
    const before = (await models.head("demo"))!.revision;
    const calls = exporterCalls;
    const preview = await call("bim_run_script", { model_id: "demo", script: chosenIfc("new-wall") });
    expect(preview).toMatchObject({ status: "has_issues", export_manifest: { status: "not_ready" } });
    expect(preview.message).toMatch(/One piece.*"new-wall" has "new-door" cut in it\. Choose it too/);
    expect(preview.apply_with).toBeUndefined();
    expect((await models.head("demo"))!.revision).toBe(before);
    expect(exporterCalls).toBe(calls);
  }, 120_000);

  it("checks a chosen slab, wall and door on the proposed model and exports them only after approval", async () => {
    const calls = exporterCalls;
    const preview = await call("bim_run_script", { model_id: "demo", script: chosenIfc("new-slab", "new-wall", "new-door") });
    expect(preview).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    expect((await models.head("demo"))!.elements["new-slab"]).toBeUndefined();
    expect(exporterCalls).toBe(calls);
    const saved = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    expect(saved.export_note).toBeUndefined();
    expect(saved.exported_files).toHaveLength(1);
    expect((await models.head("demo"))!.elements["new-slab"]?.kind).toBe("slab");
    expect((await models.head("demo"))!.elements["new-door"]?.kind).toBe("opening");
    expect(exporterCalls).toBe(calls + 1);
  }, 120_000);

  it("still offers an edit whose files can be written, and writes them after approval", async () => {
    const preview = await call("bim_run_script", { model_id: "demo", script: script(true, [LEVEL_GLB, MODEL_IFC]) });
    expect(preview).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    const saved = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    expect(saved.export_note).toBeUndefined();
    expect(saved.exported_files).toHaveLength(2);
  }, 120_000);

  it("names the bad request of a read-only batch", async () => {
    const answer = await call("bim_run_script", { model_id: "demo", script: script(false, [MODEL_IFC, SHEET_IFC]) });
    expect(answer.exported_files).toBeUndefined();
    expect(answer.export_note).toContain('File request "Sheet S-1 only" can\'t be written: IFC writes the whole model or one level or one view or chosen elements, not one sheet. Nothing was written.');
  }, 120_000);

  it("refuses before the first file of the batch is built", async () => {
    const model = (await models.head("demo"))!;
    // Building any file reads the project's name first; the refusal comes before that.
    const project = { id: "p", get name(): string { throw new Error("a file was built"); } };
    await expect(exportScriptRequests(model, [MODEL_IFC, SHEET_IFC], { project })).rejects.toThrow(/Sheet S-1 only.*Nothing was written\./);
  });

  it.each(["glb", "obj", "stl", "usdz"])("refuses a wholly missing %s selection before writing a batch, but keeps partial selections", async (target) => {
    const model = await models.head("demo");
    if (!model) throw new Error("Expected demo model");
    const selection = (ids: string[]): ScriptExportRequest => ({ target, scope: { kind: "elements", ids }, label: "Equipment" });
    await expect(exportScriptRequests(model, [MODEL_IFC, selection(["absent"])], {}))
      .rejects.toThrow(/Equipment.*None of the selected elements.*Nothing was written/);
    expect(await exportScopeIssue(model, [selection(["absent", "level-1"])])).toBeNull();
  });

  it("leaves unknown formats to the host at preview, and refuses a PDF of a level", async () => {
    const model = (await models.head("demo"))!;
    expect(await exportScopeIssue(model, [{ target: "acme.scan", scope: { kind: "level", levelId: "L1" }, label: "Scan" }])).toBeNull();
    expect(await exportScopeIssue(model, [{ target: "pdf", scope: { kind: "sheet", sheetId: "s1" }, label: "M-101" }])).toBeNull();
    expect(await exportScopeIssue(model, [{ target: "pdf", scope: { kind: "view", viewId: "v1" }, label: "Plan" }])).toBeNull();
    expect(await exportScopeIssue(model, [{ target: "png", scope: { kind: "sheet", sheetId: "s1" }, label: "M-101" }])).toBeNull();
    expect(await exportScopeIssue(model, [{ target: "png", scope: { kind: "view", viewId: "v1" }, label: "Plan" }])).toBeNull();
    expect(await exportScopeIssue(model, [{ target: "pdf", scope: { kind: "level", levelId: "L1" }, label: "Plan" }]))
      .toBe('File request "Plan" can\'t be written: PDF requires a sheet or view scope, not one level.');
    expect(await exportScopeIssue(model, [{ target: "png", scope: { kind: "model" }, label: "Whole" }]))
      .toBe('File request "Whole" can\'t be written: PNG requires a sheet or view scope, not the whole model.');
  });
});
