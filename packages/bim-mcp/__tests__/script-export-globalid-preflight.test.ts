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
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { IfcText } from "../../bim-ifc/__tests__/i9-fixtures";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { made, reed } from "../../bim-kernel/__tests__/fixtures/reed";
import { asElementId, executeCommand, landImport, meshFileBodies, meshFileRecord, setPartMeshProvider, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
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

  it("reports the products the local export project can write, including a project-specific GlobalId clash", async () => {
    const count = (id: string) => exportIfc({ model: clash, project: { id, name: "" }, timeStamp: "2026-12-28T00:00:00Z" }).report.counts.elements;
    expect(count(clash.modelId)).toBe(count(LOCAL_PROJECT_ID) + 1);
    const answer = await call("bim_run_script", { model_id: "clash", script: {
      reads: { all: true },
      source: [
        'import { defineScript, ifc } from "@permitzip/bim-script";',
        'export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {',
        '  ctx.report("elements", ifc.exportReport(ctx).counts.elements);',
        '} });',
      ].join("\n"),
    } });
    expect(answer.report).toContainEqual({ label: "elements", value: count(LOCAL_PROJECT_ID) });
  }, 120_000);

  it("uses only this model's loaded mesh bodies in the isolated IFC report", async () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const points = f.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(1000.,0.,0.),(1000.,800.,0.),(0.,800.,0.),(500.,400.,1200.)),$");
    const mesh = f.add("IFCTRIANGULATEDFACESET", `#${points},$,.T.,((1,3,2),(1,4,3),(1,2,5),(2,3,5),(3,4,5),(4,1,5)),$`);
    f.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Pyramid", [0, 0, 0], f.body([mesh], "Body", "Tessellation"), "$");
    const host = starterModel("pyramid");
    const plan = importIfc(f.text(), { model: host, sourceId: "v1", sourceKey: "mesh", referenceId: "ref", label: "Pyramid", disciplines: ["architecture"], meshFiles: true });
    const { model } = withUpgradePolicy(() => true, () => landImport(host, plan.records));
    const part = Object.values(model.elements).find((e) => e.kind === "part");
    if (!part) throw new Error("Expected imported pyramid");
    const release = meshFileBodies.open(model.modelId);
    try {
      for (const [digest, bytes] of plan.meshFiles ?? []) expect(meshFileBodies.add(model.modelId, digest, bytes)).toBeNull();
      const out = exportIfc({ model, project: { id: LOCAL_PROJECT_ID, name: "" }, timeStamp: "2026-12-28T00:00:00Z" });
      expect(out.text).toContain("IFCTRIANGULATEDFACESET");
      for (const modelId of [model.modelId, "other-model"]) {
        await models.seed({ ...model, modelId });
        const answer = await call("bim_run_script", { model_id: modelId, script: {
          reads: { all: true },
          source: [
            'import { defineScript, ifc } from "@permitzip/bim-script";',
            'export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {',
            `  ctx.report("loaded", ifc.mesh(ctx, ${JSON.stringify(part.id)})?.loaded);`,
            '  ctx.report("warnings", ifc.exportReport(ctx).warnings);',
            '} });',
          ].join("\n"),
        } });
        expect(answer.report).toContainEqual({ label: "loaded", value: modelId === model.modelId });
        if (modelId === model.modelId) expect(answer.report).toContainEqual({ label: "warnings", value: out.report.warnings });
      }
    } finally {
      release();
    }
  }, 120_000);

  it("matches the host IFC warnings for Reed with and without a loaded surface", async () => {
    const host = starterModel("reed");
    const file = made();
    const record = meshFileRecord(file.info);
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    const release = meshFileBodies.open(host.modelId);
    try {
      expect(meshFileBodies.add(host.modelId, file.info.digest, file.bytes)).toBeNull();
      const placed = withUpgradePolicy(() => true, () => executeCommand({
        ...host, elements: { ...host.elements, [record.id]: record },
      }, {
        type: "place_part", partId: "reed-1", typeId: "reed-type", partType: reed(file),
        levelId: "level-1", position: { x: 5000, y: 3000 }, mark: "Reed",
      }));
      if (!placed.ok) throw new Error(placed.error.message);
      const { model } = placed;
      const out = exportIfc({ model, project: { id: LOCAL_PROJECT_ID, name: "" }, timeStamp: "2026-12-28T00:00:00Z" });
      expect(out.text).toContain("IFCTRIANGULATEDFACESET");
      expect(out.report.warnings.join(" ")).not.toContain("no body");
      const calls = exporterCalls;
      const check = (modelId: string) => call("bim_run_script", { model_id: modelId, script: {
        reads: { all: true },
        source: [
          'import { defineScript, ifc } from "@permitzip/bim-script";',
          'export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {',
          '  ctx.report("warnings", ifc.exportReport(ctx).warnings);',
          '} });',
        ].join("\n"),
      } });
      // The same records with no loaded surface really do write a warning.
      const unavailable = { ...model, modelId: "reed-without-file" };
      await models.seed(unavailable);
      const missing = await check(unavailable.modelId);
      expect(missing.report).toContainEqual({ label: "warnings", value: expect.arrayContaining([expect.stringMatching(/reed-1.*no body/i)]) });
      await models.seed(model);
      const answer = await check(model.modelId);
      expect(answer.report).toContainEqual({ label: "warnings", value: out.report.warnings });
      expect(missing.apply_with).toBeUndefined();
      expect(answer.apply_with).toBeUndefined();
      expect(exporterCalls).toBe(calls);
    } finally {
      release();
      setPartMeshProvider(null);
    }
  }, 120_000);

  it("still exports the whole model", async () => {
    expect(await exportScopeIssue(clash, [{ target: "ifc", scope: { kind: "model" }, label: "Whole" }], LOCAL_PROJECT_ID)).toBeNull();
  }, 120_000);
});
