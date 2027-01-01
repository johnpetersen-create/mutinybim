/**
 * @jest-environment node
 *
 * A rebase counts a branch's revisions again from its parent's, so the same number can hold other work. What was
 * approved on the first must not reach the second: an analysis written back, a file exported, a merge proposed.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ElementId, ModelState, Revision } from "@permitzip/bim-kernel";
import { AgentSession, agentActor, type MergeApprovalSource } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;
type During = (() => Promise<unknown>) | undefined;

const script = (body: string) => `import { branches, defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true, undo: true }, parameters: {}, run(ctx) { ${body} } });`;
const rename = (name: string, then = "") => script(`ctx.edit({ type: "update_level", levelId: "level-1", name: "${name}" }); ${then}`);
const level = (id: string, elevationMm: number) => script(`ctx.edit({ type: "create_level", levelId: "${id}", name: "${id}", elevationMm: ${elevationMm} });`);
const ANALYZE = 'ctx.analyze({ engine: "mock-energy", writeback: true });';
const EXPORT = 'ctx.export({ target: "glb", scope: { kind: "model" }, label: "Saved model", fileName: "saved.glb" });';
const PROPOSE = script('branches.proposeMerge(ctx, { summary: "Reviewed levels" });');

const argsOf = (preview: Body): Body => {
  expect(preview).toMatchObject({ status: "previewed" });
  return (preview.apply_with as { args: Body }).args;
};
const nameIn = (model: ModelState) => (model.elements["level-1"] as { name?: string }).name;
const reviews: MergeApprovalSource = {
  responsibilitiesFor: async () => ({ responsibilities: [], approvals: [], leads: [], rules: {} }),
  proposalFor: async () => null,
};

describe("work approved before a rebase reuses the branch's revision numbers", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  /** What another session does while a person decides, while an analysis runs, or between a save and what follows it. */
  let whileDeciding: During, whileAnalyzing: During, afterSaving: During, whileWriting: During;
  let analyzed: string[] = [];
  let exported: (string | undefined)[] = [];
  let nextModel = 0;
  const clients: Client[] = [];

  async function connect() {
    const watched: BimToolHost = {
      ...host,
      approvals: {
        ...host.approvals,
        decide: async (...asked) => {
          const during = whileDeciding;
          whileDeciding = undefined;
          await during?.();
          return host.approvals.decide(...asked);
        },
      },
      exportFiles: async (_extra, _target, model, requests) => {
        const during = whileWriting;
        whileWriting = undefined;
        await during?.();
        exported.push(nameIn(model));
        return requests.map((r) => ({ label: r.label, target: r.target, fileName: "saved.glb", mime: "model/gltf-binary", sizeBytes: 1, sha256: "0", revision: model.revision, scope: r.scope }));
      },
      edit: (tool, extra, args, editArgs, build, afterSave) => host.edit(tool, extra, args, editArgs, build, afterSave && (async (saved, readFile) => {
        const during = afterSaving;
        afterSaving = undefined;
        await during?.();
        return afterSave(saved, readFile);
      })),
    };
    const client = new Client({ name: "effects-after-rebase", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    // Saving files always asks the person, even in the auto-approve demo: this client answers yes.
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    clients.push(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createBimToolServer({ host: watched, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE }).connect(b), client.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      // A slow, still-running approval can include another session's rebase.
      // Repeat the same request to join that work before checking the model.
      for (let turn = 0; turn < 20; turn++) {
        const answer = await client.callTool({ name, arguments: args });
        const text = (answer.content as { text?: string }[])[0]?.text ?? "";
        const body: Body = text.trimStart().startsWith("{") ? JSON.parse(text) : { message: text };
        if (body.status !== "pending") return body;
      }
      throw new Error("The request did not settle");
    };
    const preview = (target: Body, source: string) => call("bim_run_script", { ...target, script: { source } });
    const apply = (args: Body) => call("bim_apply_output", args);
    return {
      preview, apply,
      save: async (target: Body, source: string) => {
        const saved = await apply(argsOf(await preview(target, source)));
        expect(saved).toMatchObject({ status: "saved" });
        return saved;
      },
    };
  }


  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true, merges: reviews });
    host = createLocalHost({
      server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto",
      runAnalyses: async ({ model, dryRun }) => {
        const read = nameIn(model) ?? "";
        if (!dryRun) {
          analyzed.push(read);
          const during = whileAnalyzing;
          whileAnalyzing = undefined;
          await during?.();
        }
        return [{ engine: "mock-energy", status: "completed", writebackCommands: [{ type: "update_level", levelId: "level-1", name: `Result for ${read}` }] }];
      },
    });
    await expect(host.runner(undefined).availability()).resolves.toMatchObject({ ok: true });
  }, 120_000);
  beforeEach(() => { analyzed = []; exported = []; });
  afterEach(async () => {
    whileDeciding = whileAnalyzing = afterSaving = whileWriting = undefined;
    for (const client of clients.splice(0)) await client.close();
  });
  afterAll(async () => {
    host.dispose();
    await models.close();
  });

  // The operation under review always runs via MCP. Set up its competing
  // edits through a second live sync session so they can commit while the
  // script waits for its approval, even with a single runner available.
  async function inSession<T>(modelId: string, run: (editor: AgentSession) => Promise<T>): Promise<T> {
    const editor = await AgentSession.open({
      url: models.url, modelId, token: "local", socketFactory: models.socketFactory,
      actor: agentActor(host.person, host.runId, "Local agent"),
    });
    try { return await run(editor); }
    finally { editor.close(); }
  }

  /** Main at Rev 0 and an empty branch from it. */
  async function study() {
    const model_id = `effects-${++nextModel}`;
    await models.seed(starterModel(model_id));
    const made = await inSession(model_id, (editor) => editor.request({ type: "branch_create", name: "Study" }));
    if (made.type !== "branch_saved") throw new Error(JSON.stringify(made));
    return { main: { model_id, branch: "main" }, branch: { model_id, branch: made.branch.branchId } };
  }
  type At = Awaited<ReturnType<typeof study>>;

  async function relabel(modelId: string, name: string) {
    const saved = await inSession(modelId, (editor) => editor.edit({
      type: "update_level", levelId: "level-1" as ElementId, name,
    }, { idempotencyKey: `relabel-${modelId}-${name}` }));
    expect(saved).toMatchObject({ status: "saved" });
  }

  /** Take back each branch edit and rebase onto the same number of new Main edits. */
  async function swap(at: At, revision: number) {
    const id = `${at.branch.model_id}~${at.branch.branch}`;
    await inSession(id, async (editor) => {
      for (let r = revision; r > 0; r--) {
        const saved = await editor.edit({ type: "undo", revision: r as Revision }, { idempotencyKey: `undo-${id}-${r}` });
        expect(saved).toMatchObject({ status: "saved" });
      }
      for (let r = 1; r <= revision; r++) await relabel(at.main.model_id, `Main ${r}`);
      expect(await editor.request({ type: "branch_rebase" })).toMatchObject({
        type: "branch_rebase_result", status: "rebased", branchHead: revision,
      });
    });
  }
  const nameOn = async (at: At) => nameIn((await models.head(`${at.branch.model_id}~${at.branch.branch}`))!);

  describe("an analysis written back", () => {
    it.each([
      ["saves its result when the branch didn't change", "Result for Study work", async () => {}],
      ["saves nothing when the branch moved on", "Later work", async (at: At) => { await relabel(`${at.branch.model_id}~${at.branch.branch}`, "Later work"); }],
      ["saves nothing when the branch was rebased onto the same number", "Main 1", (at: At) => swap(at, 1)],
    ] as const)("%s", async (_name, expected, during) => {
      const session = await connect();
      const at = await study();
      await session.save(at.branch, rename("Study work"));
      const args = argsOf(await session.preview(at.branch, script(ANALYZE)));
      whileAnalyzing = () => during(at);
      const result = await session.apply(args);
      expect(analyzed).toEqual(["Study work"]);
      expect(result.status === "saved").toBe(expected === "Result for Study work");
      expect(await nameOn(at)).toBe(expected);
    }, 180_000);

    it("saves nothing when the rebase lands while the analysis that follows a save runs", async () => {
      const session = await connect();
      const at = await study();
      const args = argsOf(await session.preview(at.branch, rename("Study work", ANALYZE)));
      whileAnalyzing = () => swap(at, 1);
      expect(await session.apply(args)).toMatchObject({ status: "saved" });
      expect(analyzed).toEqual(["Study work"]);
      expect(await nameOn(at)).toBe("Main 1");
    }, 180_000);
  });

  describe("a work claim after a save", () => {
    it.each([false, true])("keeps the claim on its original branch history (rebased: %s)", async (rebased) => {
      const session = await connect();
      const at = await study();
      const source = rename("Study work", 'branches.claimWork(ctx, { summary: "Review the first floor", scope: { disciplines: ["structure"] } });')
        .replace("undo: true", "undo: true, coordination: true");
      const args = argsOf(await session.preview(at.branch, source));
      if (rebased) afterSaving = () => swap(at, 1);
      const saved = await session.apply(args);
      expect(saved.status).toBe("saved");
      if (rebased) {
        expect(saved.coordination_note).toContain("rebased");
        expect(saved.coordination_results).toBeUndefined();
      } else {
        expect(saved.coordination_results).toHaveLength(1);
      }
    }, 180_000);
  });

  describe("a file exported after a save", () => {
    it.each([["exports the work it saved", false], ["exports nothing once a rebase gave the number to other work", true]] as const)("%s", async (_name, rebased) => {
      const session = await connect();
      const at = await study();
      const args = argsOf(await session.preview(at.branch, rename("Study work", EXPORT)));
      if (rebased) afterSaving = () => swap(at, 1);
      const saved = await session.apply(args);
      expect(saved).toMatchObject({ status: "saved" });
      expect(exported).toEqual(rebased ? [] : ["Study work"]);
      if (rebased) expect(saved.export_note).toContain("rebased");
    }, 180_000);
  });

  describe("a file being written when the rebase lands", () => {
    it.each([["after a save", false, false], ["after a save, rebased meanwhile", false, true], ["without a save, rebased meanwhile", true, true]] as const)("holds the approved work and says when its revision number moved on: %s", async (_name, readOnly, rebased) => {
      const session = await connect();
      const at = await study();
      if (rebased) whileWriting = () => swap(at, 1);
      let result: Body;
      if (readOnly) {
        await session.save(at.branch, rename("Study work"));
        result = await session.preview(at.branch, script(EXPORT));
      } else result = await session.apply(argsOf(await session.preview(at.branch, rename("Study work", EXPORT))));
      expect(exported).toEqual(["Study work"]);
      expect(result.exported_files).toEqual([expect.objectContaining({ file_name: "saved.glb", revision: 1 })]);
      if (rebased) {
        expect(await nameOn(at)).toBe("Main 1");
        expect(result.export_note).toMatch(/hold revision 1 as it was read.*rebased meanwhile.*other work now/);
      } else expect(result.export_note).toBeUndefined();
    }, 180_000);
  });

  describe("a merge proposed", () => {
    it.each(["never", "before the apply", "while the person decides"] as const)("branch rebased onto the same number: %s", async (when) => {
      const session = await connect();
      const at = await study();
      await session.save(at.branch, level("own", 3000));
      const args = argsOf(await session.preview(at.branch, PROPOSE));
      if (when === "before the apply") await swap(at, 1);
      if (when === "while the person decides") whileDeciding = () => swap(at, 1);
      const answer = await session.apply(args);
      if (when === "never") {
        expect(answer).toMatchObject({ status: "saved" });
      } else {
        expect(answer).toMatchObject({ status: when === "before the apply" ? "stale_preview" : "refused", nothing_changed: true });
      }
      const listed = await (await connect()).preview(at.main, script('ctx.report("proposals", branches.list(ctx).filter((b) => b.proposal).length);'));
      expect(JSON.stringify(listed.report)).toContain(when === "never" ? '"value":1' : '"value":0');
    }, 180_000);
  });
});
