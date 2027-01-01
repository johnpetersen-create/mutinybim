/**
 * @jest-environment node
 *
 * A script's file export follows the model the run read.
 *
 * The run resolves `branch: "<name>"`, `branch: "main"` or the thread's current
 * branch once. Its exports must name that same model: the branch copy
 * `<base>~<branchId>` when the run read a branch, Main otherwise. Before the
 * fix, the export re-opened the base id without the branch, so a read-only
 * export on a branch was refused ("exact saved revision is no longer the
 * current model") or a host's identity check refused the file ("source is not
 * the selected model or copy"), and only a composite model_id worked.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import {
  LOCAL_RUNS_WHERE,
  createLocalHost,
  startInMemoryModelServer,
  starterModel,
  type LocalModelServer,
} from "@permitzip/bim-mcp/local";
import { runConnectedScript } from "../src/examples";
import { exportScriptRequests } from "../src/scripts/export-files";
import type { Revision } from "@permitzip/bim-kernel";
import { exportTargets } from "@permitzip/bim-kernel/formats";
import type { AgentSession } from "@permitzip/bim-sync";
import type { ScriptToolHost } from "../src/host";
import { BRANCH_REBASED, branchStartAtRead } from "../src/branches";
import { confirmedExportModel, exportSourceArgs, exportsAfterSave, writeScriptExports } from "../src/scripts/deferred-export";

const REPO_ROOT = resolve(__dirname, "../../..");

type Body = Record<string, unknown>;
type ExportedRow = { readonly revision: number; readonly target: string };

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const SCRIPT_HEAD = ['import { defineScript, branches } from "@permitzip/bim-script";', "export default defineScript({", '  kind: "layout",'];

function branchScript(body: string): string {
  return [...SCRIPT_HEAD, "  reads: {},", "  parameters: {},", "  run(ctx) {", `    ${body}`, "  },", "});", ""].join("\n");
}

const EXPORT_ONLY = branchScript('ctx.export({ target: "glb", scope: { kind: "model" }, label: "Branch file", fileName: "branch-file.glb" });');

function levelScript(levelId: string, elevationMm: number, withExport = false): string {
  return [
    ...SCRIPT_HEAD,
    "  reads: { levels: true },",
    "  parameters: {},",
    "  run(ctx) {",
    `    ctx.edit({ type: "create_level", levelId: ${JSON.stringify(levelId)}, name: ${JSON.stringify(levelId)}, elevationMm: ${elevationMm} });`,
    ...(withExport ? ['    ctx.export({ target: "glb", scope: { kind: "model" }, label: "After edit", fileName: "after-edit.glb" });'] : []),
    "  },",
    "});",
    "",
  ].join("\n");
}

describe("exportSourceArgs", () => {
  it("names the branch copy the run read, or Main", () => {
    expect(exportSourceArgs({ project_id: "p", model_id: "demo" }, "demo~opt1")).toEqual({ project_id: "p", model_id: "demo~opt1" });
    expect(exportSourceArgs({ project_id: "p", model_id: "demo~opt1" }, "demo~opt1")).toEqual({ project_id: "p", model_id: "demo~opt1" });
    expect(exportSourceArgs({ project_id: "p", model_id: "demo" }, "demo")).toEqual({ project_id: "p", model_id: "demo", branch: "main" });
    expect(exportSourceArgs({ project_id: "p" }, "library")).toEqual({ project_id: "p" });
  });

  it("never substitutes Main, another copy or an unrelated base when the source is missing or inconsistent", () => {
    const copy = { project_id: "p", model_id: "demo~opt1" };
    for (const source of ["", "demo", "demo~opt2", "other~opt1", "demo~opt1~extra"]) {
      expect(() => exportSourceArgs(copy, source)).toThrow(/source/);
    }
    expect(() => exportSourceArgs({ project_id: "p" }, "demo~opt1")).toThrow(/saved model/);
    expect(() => exportSourceArgs({ project_id: "p", model_id: "demo", branch: "main" }, "demo~opt1")).toThrow(/source/);
    expect(() => exportSourceArgs({ project_id: "p", model_id: "demo" }, "other~opt1")).toThrow(/source/);
  });
});

describe("a rebase while reading the branch list", () => {
  const ref = { branchId: "child", modelId: "demo~child", baseModelId: "demo", baseRevision: 4, name: "Child", state: "open" as const, createdAt: "2026-01-01", createdBy: "sam" };
  const moved = { ...ref, baseRevision: 5 };

  it("refuses a newer session or a newer list even when the model revision is unchanged", () => {
    expect(branchStartAtRead(ref, [{ ...ref, parentBranchId: "parent" }], ref)).toBe("parent@4");
    expect(branchStartAtRead(ref, [ref], moved)).toBeUndefined();
    expect(branchStartAtRead(ref, [moved], ref)).toBeUndefined();
    expect(branchStartAtRead(ref, [ref], null)).toBeUndefined();
  });

  it("stops a stale batch before the host can write any registered format", async () => {
    installFirstPartyAddOns();
    const requests = exportTargets().map(({ id, label }) => ({ target: id, label, scope: { kind: "model" as const } }));
    expect(requests.map((r) => r.target)).toContain("glb");
    const exportFiles = jest.fn();
    const session = {
      model: () => ({ modelId: ref.modelId, revision: 5 }), branch: () => ref,
      branchesAvailable: () => true, request: async () => ({ type: "branches", branches: [moved] }),
    } as unknown as AgentSession;
    const host = {
      withModel: async <T>(_extra: unknown, _args: unknown, work: (s: AgentSession) => Promise<T>) => work(session),
      exportFiles,
    } as unknown as ScriptToolHost;
    const afterSave = exportsAfterSave(host, {}, { project_id: "local", model_id: ref.modelId },
      { modelId: ref.modelId, revision: 4 as Revision }, "main@4", requests, async () => {});
    const result = await afterSave!({ status: "saved", revision: 5, rebased: false, changedIds: [] });
    expect(result.export_note).toContain(BRANCH_REBASED);
    expect(exportFiles).not.toHaveBeenCalled();
  });
});

describe("script exports on a branch (hosted identity check)", () => {
  let models: LocalModelServer;
  let client: Client;
  /** Each export as the host saw it: the destination id and the model the bytes came from. */
  const seen: { readonly destination: string | undefined; readonly source: string }[] = [];
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
  const apply = async (preview: Body) => call("bim_apply_output", (preview.apply_with as { args: Body }).args);

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    await models.seed(starterModel("demo"));
    const local = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    // Build the local runner before the MCP client starts its request clock.
    await expect(local.runner(undefined).availability()).resolves.toMatchObject({ ok: true });
    // The hosted app refuses a file whose destination is not the exact model it was made from.
    const host = {
      ...local,
      exportFiles: async (_extra: unknown, args: { project_id: string; model_id?: string }, model: Parameters<typeof exportScriptRequests>[0], requests: Parameters<typeof exportScriptRequests>[1]) => {
        seen.push({ destination: args.model_id, source: model.modelId });
        if (args.model_id !== model.modelId) throw new Error("The generated file's source is not the selected model or copy.");
        return exportScriptRequests(model, requests);
      },
    };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    // Saving files always asks the person, even in the auto-approve demo: this client answers yes.
    client = new Client({ name: "branch-export-target", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("checks revision, identity and permission again before file generation", async () => {
    const local = createLocalHost({ server: models, repoRoot: REPO_ROOT, readOnly: true });
    const args = { project_id: "local", model_id: "demo" };
    const head = (await models.head("demo"))!;
    try {
      await expect(confirmedExportModel(local, {}, args, { modelId: "demo", revision: head.revision + 1 })).rejects.toThrow(/exact saved revision/);
      // The same revision number after a rebase is other work.
      await expect(confirmedExportModel(local, {}, args, { modelId: "demo", revision: head.revision, branchStart: null })).resolves.toMatchObject({ revision: head.revision });
      await expect(confirmedExportModel(local, {}, args, { modelId: "demo", revision: head.revision, branchStart: "4" })).rejects.toThrow(BRANCH_REBASED);
      const denied = { ...local, withModel: async () => { throw new Error("No copy access"); } };
      await expect(confirmedExportModel(denied, {}, args, { modelId: "demo~restricted", revision: head.revision })).rejects.toThrow(/No copy access/);
      const exportFiles = jest.fn();
      await expect(writeScriptExports({ ...local, exportFiles }, {}, { ...args, model_id: "demo~other" }, head, [], false)).rejects.toThrow(/source/);
      expect(exportFiles).not.toHaveBeenCalled();
    } finally {
      local.dispose();
    }
  });

  it("exports the branch for a branch name, the thread's branch and Main, and after an approved edit", async () => {
    const created = await apply(await call("bim_run_script", { model_id: "demo", script: { source: branchScript('branches.create(ctx, { name: "Export option" });'), reads: {} } }));
    expect(created).toMatchObject({ status: "saved", action: "create", thread: "not_switched" });
    expect(await apply(await call("bim_run_script", { model_id: "demo", script: { source: branchScript('branches.checkout(ctx, { target: "Export option" });'), reads: {} } }))).toMatchObject({ status: "saved", action: "checkout", thread: "switched" });
    const branchId = (created.branch as { id: string }).id;
    const copyId = `demo~${branchId}`;
    expect((await models.head("demo"))!.revision).toBe((await models.head(copyId))!.revision);
    // The thread can switch between a preview and approval. Both generated
    // calls must retain the original destination, even at matching revisions.
    const editAndFile = { source: levelScript("pinned", 12000, true), reads: { levels: true } };
    const pinnedCopy = await call("bim_run_script", { model_id: "demo", script: editAndFile });
    expect(pinnedCopy).toMatchObject({ export_manifest: { destination: { model_id: copyId } }, apply_with: { args: { model_id: copyId } } });
    const pinnedMain = await call("bim_run_script", { model_id: "demo", branch: "main", script: editAndFile });
    expect(pinnedMain).toMatchObject({ export_manifest: { destination: { model_id: "demo" } }, apply_with: { args: { model_id: "demo", branch: "main" } } });

    // Move the branch ahead of Main so a wrong source shows as a wrong revision.
    expect(await apply(await call("bim_run_script", { model_id: "demo", script: { source: levelScript("branch-only", 4000), reads: { levels: true } } }))).toMatchObject({ status: "saved" });
    const branchRev = (await models.head(copyId))!.revision;
    const mainRev = (await models.head("demo"))!.revision;
    expect(branchRev).not.toBe(mainRev);

    const exportOnly = (extra: Body) => call("bim_run_script", { model_id: "demo", ...extra, script: { source: EXPORT_ONLY, reads: {} } });
    const fileOf = (result: Body) => (result.exported_files as ExportedRow[] | undefined)?.[0];

    // The thread is on the branch; the base id alone exports the branch copy.
    seen.length = 0;
    const onThread = await exportOnly({});
    expect(onThread.export_note).toBeUndefined();
    expect(onThread).toMatchObject({ status: "reported", branch: { id: branchId } });
    expect(fileOf(onThread)).toMatchObject({ target: "glb", revision: branchRev });
    expect(seen).toEqual([{ destination: copyId, source: copyId }]);

    // branch: "main" while the thread is on the branch exports Main, not the thread's branch.
    seen.length = 0;
    const onMain = await exportOnly({ branch: "main" });
    expect(onMain.export_note).toBeUndefined();
    expect(fileOf(onMain)).toMatchObject({ revision: mainRev });
    expect(seen).toEqual([{ destination: "demo", source: "demo" }]);

    // Back on Main, a branch named by name exports that branch copy.
    expect(await apply(await call("bim_run_script", { model_id: "demo", script: { source: branchScript('branches.checkout(ctx, { target: "main" });'), reads: {} } }))).toMatchObject({ status: "saved", action: "checkout" });
    seen.length = 0;
    const byName = await exportOnly({ branch: "Export option" });
    expect(byName.export_note).toBeUndefined();
    expect(byName).toMatchObject({ status: "reported", branch: { id: branchId } });
    expect(fileOf(byName)).toMatchObject({ revision: branchRev });
    expect(seen).toEqual([{ destination: copyId, source: copyId }]);

    seen.length = 0;
    for (const branch of ["missing", `other~${branchId}`]) {
      const missing = await exportOnly({ branch });
      expect(missing.exported_files).toBeUndefined();
      expect(missing.status).not.toBe("reported");
    }
    expect(seen).toEqual([]);

    // The composite id keeps working.
    seen.length = 0;
    expect(fileOf(await call("bim_run_script", { model_id: copyId, script: { source: EXPORT_ONLY, reads: {} } }))).toMatchObject({ revision: branchRev });
    expect(seen).toEqual([{ destination: copyId, source: copyId }]);

    const part = `import { defineScript, parts, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "part", reads: {}, parameters: {}, run(ctx) {
        const part = parts.part("Branch fixture", { type: "Box", category: "mechanical_equipment" });
        part.box({ length: units.mm(300), width: units.mm(200), height: units.mm(100) });
        ctx.parts.define("example.branch-box", part.build());
        ctx.export({ target: "glb", scope: { kind: "elements", ids: ["example.branch-box"] }, label: "Box" });
      } });`;
    const planned = await call("bim_run_script", { model_id: "demo", branch: "Export option", script: { source: part, reads: {} } });
    expect(planned).toMatchObject({ status: "previewed", export_manifest: { destination: { model_id: copyId } },
      apply_with: { tool: "bim_save_part_type", args: { model_id: copyId } } });

    // An approved edit with an export on the named branch saves the file from the saved branch revision.
    seen.length = 0;
    const preview = await call("bim_run_script", { model_id: "demo", branch: "Export option", script: { source: levelScript("with-file", 5000, true), reads: { levels: true } } });
    expect(preview).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval", destination: { model_id: copyId } },
      apply_with: { args: { model_id: copyId } } });
    const saved = await apply(preview);
    expect(saved).toMatchObject({ status: "saved", revision: branchRev + 1 });
    expect(saved.export_note).toBeUndefined();
    expect((saved.exported_files as ExportedRow[])[0]).toMatchObject({ target: "glb", revision: branchRev + 1 });
    expect(seen).toEqual([{ destination: copyId, source: copyId }]);
    expect((await models.head("demo"))!.revision).toBe(mainRev);
    expect((await models.head("demo"))!.elements["with-file"]).toBeUndefined();
    // The example client rejects retargeted calls but must accept an
    // explicitly pinned Main export when its own preview was on Main.
    const main = await runConnectedScript(client, { model_id: "demo" }, levelScript("main-example", 7800, true), { apply: true });
    expect(main).toMatchObject({ ok: true, preview: { branch: null, apply_with: { args: { branch: "main" } } },
      applied: { status: "saved", exported_files: [{ revision: mainRev + 1 }] } });
    expect((await models.head(copyId))!.elements["main-example"]).toBeUndefined();
  }, 180_000);
});
