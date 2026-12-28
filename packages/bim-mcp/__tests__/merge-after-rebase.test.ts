/**
 * @jest-environment node
 *
 * A rebase counts a branch's revisions again from its parent's, so a merge source can read Rev 1 twice with
 * different work under it. A merge approved on the first must not land the second.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;

const script = (body: string) => `import { branches, defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true, undo: true }, parameters: {}, run(ctx) { ${body} } });`;
const level = (id: string, elevationMm: number) => script(`ctx.edit({ type: "create_level", levelId: "${id}", name: "${id}", elevationMm: ${elevationMm} });`);
const undo = (revision: number) => script(`branches.undo(ctx, { revision: ${revision} });`);
const REBASE = script("branches.rebase(ctx);");
const MEZZANINE = level("mezzanine", 4500);

const argsOf = (preview: Body): Body => {
  expect(preview).toMatchObject({ status: "previewed" });
  return (preview.apply_with as { args: Body }).args;
};

describe("branches.mergeInto after a rebase reuses the source's revision numbers", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  let checksAfterSave = 0;
  /** What happens while a person decides on the next apply. */
  let whileDeciding: (() => Promise<unknown>) | undefined;
  let nextModel = 0;
  const clients: Client[] = [];

  /** A separate MCP session on the same host: nothing it answers comes from another session's receipts. */
  async function connect() {
    const counted: BimToolHost = {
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
      edit: (tool, extra, args, editArgs, build, afterSave) => host.edit(tool, extra, args, editArgs, build,
        afterSave && ((saved, readFile) => { checksAfterSave += 1; return afterSave(saved, readFile); })),
    };
    const server = createBimToolServer({ host: counted, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "apply-after-rebase", version: "1.0.0" });
    clients.push(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      const answer = await client.callTool({ name, arguments: args });
      const text = (answer.content as { text?: string }[])[0]?.text ?? "";
      return text.trimStart().startsWith("{") ? JSON.parse(text) as Body : { message: text };
    };
    const preview = (target: Body, source: string) => call("bim_run_script", { ...target, script: { source } });
    return {
      call, preview,
      apply: (args: Body) => call("bim_apply_output", args),
      save: async (target: Body, source: string) => {
        const saved = await call("bim_apply_output", argsOf(await preview(target, source)));
        expect(saved).toMatchObject({ status: "saved" });
        return saved;
      },
    };
  }
  type Session = Awaited<ReturnType<typeof connect>>;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
  });
  afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });
  afterAll(async () => {
    host.dispose();
    await models.close();
  });

  const newBranch = async (session: Session, model_id: string, name: string) => {
    const saved = await session.save({ model_id, branch: "main" }, script(`branches.create(ctx, { name: "${name}" });`));
    return { model_id, branch: (saved.branch as { id: string }).id };
  };

  /** Main at Rev 0 and a branch from it at Rev 1, holding one level of its own. */
  async function branchAtRev1(session: Session) {
    const model_id = `demo-${++nextModel}`;
    await models.seed(starterModel(model_id));
    const branch = await newBranch(session, model_id, "Study");
    expect(await session.save(branch, level("own", 3000))).toMatchObject({ revision: 1 });
    return { main: { model_id, branch: "main" }, branch };
  }

  /** What a session that never saved anything reads. */
  async function levelsRead(target: Body): Promise<string[]> {
    const fresh = await connect();
    const read = await fresh.preview(target, script('ctx.report("levels", ctx.model.levels().map((l) => l.id).sort());'));
    return (read.report as { label: string; value: string[] }[]).find((r) => r.label === "levels")!.value;
  }

  const MERGE = script('branches.mergeInto(ctx, { source: "Study", target: "Target" });');
  /** Study holds "own" at Rev 1; Target is empty at Rev 0. */
  async function twoBranches(session: Session) {
    const at = await branchAtRev1(session);
    const target = await newBranch(session, at.main.model_id, "Target");
    return { ...at, target };
  }
  /** Study is taken back and rebased onto new Main work: Rev 1 again, holding something else. */
  async function swapStudy(session: Session, at: { main: Body; branch: Body }) {
    await session.save(at.branch, undo(1));
    await session.save(at.main, level("from-main", 9000));
    expect(await session.save(at.branch, REBASE)).toMatchObject({ branch_head: 1 });
  }

  it("lands what was previewed when neither branch changed", async () => {
    const session = await connect();
    const at = await twoBranches(session);
    const p = await session.preview(at.target, MERGE);
    expect(await session.apply(argsOf(p))).toMatchObject({ status: "saved" });
    expect(await levelsRead(at.target)).toEqual(["level-1", "own"]);
  }, 180_000);

  it("refuses a source that has moved on", async () => {
    const session = await connect();
    const at = await twoBranches(session);
    const args = argsOf(await session.preview(at.target, MERGE));
    await session.save(at.branch, MEZZANINE);
    expect(await session.apply(args)).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(await levelsRead(at.target)).toEqual(["level-1"]);
  }, 180_000);

  it("refuses a source rebased onto the same number before the apply", async () => {
    const session = await connect();
    const at = await twoBranches(session);
    const args = argsOf(await session.preview(at.target, MERGE));
    await swapStudy(session, at);
    expect(await session.apply(args)).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(await levelsRead(at.target)).toEqual(["level-1"]);
  }, 180_000);

  it("refuses a source rebased onto the same number while the person decides", async () => {
    const session = await connect();
    const at = await twoBranches(session);
    const args = argsOf(await session.preview(at.target, MERGE));
    whileDeciding = async () => swapStudy(await connect(), at);
    const refused = await session.apply(args);
    expect(refused.status).not.toBe("saved");
    expect(JSON.stringify(refused)).toContain("Preview the merge again");
    expect(await levelsRead(at.target)).toEqual(["level-1"]);
  }, 180_000);
});
