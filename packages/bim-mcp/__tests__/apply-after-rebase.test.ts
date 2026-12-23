/**
 * @jest-environment node
 *
 * A rebase folds a branch's own revisions and counts again from its parent's,
 * so a branch can read Rev 1 twice with different work under it. An apply
 * must not answer the second one from the first one's receipt: it saves, or
 * says in plain words why it won't. A true retry still reads the first result
 * and never saves twice.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, outputHash, type BimToolHost } from "../src";
import type { ApprovalProposal } from "../src/approvals";
import { branchStartOf } from "../src/branches";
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

/** An outside client's call: it ran the script itself, so no preview here told it which line it read. */
function outsideCall(target: Body, baseRevision: number, label = "Add the loft"): Body {
  const output = {
    kind: "edits" as const, label, steps: 1,
    batches: [{ type: "batch_edits" as const, label, commands: [{ type: "create_level" as const, levelId: "loft", name: "Loft", elevationMm: 7000 }] }],
  };
  return {
    ...target, base_revision: baseRevision, output, provenance: { script_hash: `sha256:${"a".repeat(64)}`, kit_version: "0.1.0", client: "test-outside" },
    output_hash: outputHash(output), label, steps: 1, changes: { creates: 1, edits: 0, deletes: 0 }, approval: "ask_every_time",
  };
}

describe("bim_apply_output after a rebase reuses a branch's revision numbers", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  let checksAfterSave = 0;
  /** What happens while a person decides on the next apply. */
  let whileDeciding: (() => Promise<unknown>) | undefined;
  let nextModel = 0;
  const clients: Client[] = [];

  /** A separate MCP session on the same host: nothing it answers comes from another session's receipts. */
  async function connect() {
    let evidence: ApprovalProposal["outputEvidence"];
    const counted: BimToolHost = {
      ...host,
      approvals: {
        ...host.approvals,
        decide: async (...asked) => {
          evidence = asked[1].outputEvidence;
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
      call, preview, approvalEvidence: () => evidence,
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

  /** From Rev 2, take both of the branch's saves back and rebase: the branch is Main's Rev 1, a different Rev 1. */
  async function undoAndRebaseToRev1(session: Session, at: { main: Body; branch: Body }) {
    await session.save(at.branch, undo(2));
    await session.save(at.branch, undo(1));
    await session.save(at.main, level("from-main", 9000));
    expect(await session.save(at.branch, REBASE)).toMatchObject({ branch_result: "rebased", base_revision: 1, branch_head: 1 });
  }

  /** What a session that never saved anything reads. */
  async function levelsRead(target: Body): Promise<string[]> {
    const fresh = await connect();
    const read = await fresh.preview(target, script('ctx.report("levels", ctx.model.levels().map((l) => l.id).sort());'));
    return (read.report as { label: string; value: string[] }[]).find((r) => r.label === "levels")!.value;
  }

  it("saves the same script again once undo and a rebase bring the branch back to the same number", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const first = argsOf(await session.preview(at.branch, MEZZANINE));
    expect(await session.apply(first)).toMatchObject({ status: "saved", revision: 2 });
    await undoAndRebaseToRev1(session, at);

    const second = argsOf(await session.preview(at.branch, MEZZANINE));
    // The same script on the same number makes the same output: only where the numbers start tells them apart.
    expect([second.script, second.base_revision, second.output_hash]).toEqual([first.script, 1, first.output_hash]);
    checksAfterSave = 0;
    const saved = await session.apply(second);
    expect(saved).toMatchObject({ status: "saved", revision: 2, verification: { verdict: "verified" } });
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1", "mezzanine"]);
    // "Verified" is this save's own readback, not the first one's.
    expect(checksAfterSave).toBe(1);

    // A retry of the second save reads it; the first call's receipt is about numbers the branch no longer has.
    expect(await session.apply(second)).toEqual(saved);
    expect(await session.apply(first)).toMatchObject({
      status: "refused", code: "branch_rebased", nothing_changed: true, message: expect.stringMatching(/saved as Rev 2, but the branch has been rebased since.*saved nothing/),
    });
    expect(checksAfterSave).toBe(1);
  }, 180_000);

  it("reads an outside client's output that can't be told from a retry as neither saved nor new", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const outside = outsideCall(at.branch, 1);
    expect(await session.apply(outside)).toMatchObject({ status: "saved", revision: 2 });
    await undoAndRebaseToRev1(session, at);

    const again = await session.apply(outside);
    expect(again).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringMatching(/Rev 2.*rebased/) });
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1"]);
    // The way on the refusal names: another label makes it another output.
    expect(await session.apply(outsideCall(at.branch, 1, "Add the loft again"))).toMatchObject({ status: "saved", revision: 2 });
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1", "loft"]);
  }, 180_000);

  it("checks what landed again for a client that reconnected after the rebase", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const outside = outsideCall(at.branch, 1);
    expect(await session.apply(outside)).toMatchObject({ status: "saved", revision: 2 });
    const first = session.approvalEvidence();
    expect(first).toMatchObject({ baseRevision: 1, outputHash: outside.output_hash, previewHash: expect.any(String) });
    await undoAndRebaseToRev1(session, at);

    checksAfterSave = 0;
    const reconnected = await connect();
    expect(await reconnected.apply(outside)).toMatchObject({ status: "saved", revision: 2, verification: { verdict: "verified" } });
    // A host retaining approvals must distinguish the two previews on Rev 1.
    const second = reconnected.approvalEvidence();
    expect(second).toMatchObject({ baseRevision: 1, outputHash: outside.output_hash, previewHash: expect.any(String) });
    expect(second?.previewHash).not.toBe(first?.previewHash);
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1", "loft"]);
    expect(checksAfterSave).toBe(1);
  }, 180_000);

  it("gives a true retry its first result, after later saves and after an undo, and never saves twice", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const args = argsOf(await session.preview(at.branch, MEZZANINE));
    const outside = outsideCall(at.branch, 2);
    const first = await session.apply(args);
    expect(first).toMatchObject({ status: "saved", revision: 2 });
    const firstOutside = await session.apply(outside);
    expect(firstOutside).toMatchObject({ status: "saved", revision: 3 });
    await session.save(at.main, level("from-main", 9000)); // Main moving on renumbers nothing here.
    checksAfterSave = 0;
    expect(await session.apply(args)).toEqual(first);
    expect(await session.apply(outside)).toEqual(firstOutside);

    // An undo adds a revision and reuses none: the old call is still a retry, and a new preview is new work.
    await session.save(at.branch, undo(2));
    expect(checksAfterSave).toBe(1);
    expect(await session.apply(args)).toEqual(first);
    expect(await levelsRead(at.branch)).toEqual(["level-1", "loft", "own"]);
    const again = argsOf(await session.preview(at.branch, MEZZANINE));
    expect(again.base_revision).toBe(4);
    expect(await session.apply(again)).toMatchObject({ status: "saved", revision: 5 });
    expect(await levelsRead(at.branch)).toEqual(["level-1", "loft", "mezzanine", "own"]);
  }, 180_000);

  it("refuses a preview made before the rebase, even on the same revision number", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const waiting = argsOf(await session.preview(at.branch, MEZZANINE));
    await session.save(at.branch, undo(1));
    await session.save(at.main, level("from-main", 9000));
    expect(await session.save(at.branch, REBASE)).toMatchObject({ branch_head: 1 });
    expect(await session.apply(waiting)).toMatchObject({
      status: "stale_preview", code: "branch_rebased", nothing_changed: true, message: expect.stringContaining("rebased since the preview"),
    });
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1"]);
  }, 180_000);

  it("saves nothing when the rebase lands on the same number while the person decides", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const args = argsOf(await session.preview(at.branch, MEZZANINE));
    whileDeciding = async () => {
      const other = await connect();
      await other.save(at.branch, undo(1));
      await other.save(at.main, level("from-main", 9000));
      expect(await other.save(at.branch, REBASE)).toMatchObject({ branch_head: 1 });
    };
    expect(await session.apply(args)).toMatchObject({ status: "stale_preview", code: "branch_rebased", nothing_changed: true });
    expect(await levelsRead(at.branch)).toEqual(["from-main", "level-1"]);
  }, 180_000);

  it("saves on a branch opened again under the name of a closed one", async () => {
    const session = await connect();
    const at = await branchAtRev1(session);
    const byName = outsideCall({ model_id: at.main.model_id, branch: "Study" }, 1);
    const first = argsOf(await session.preview(at.branch, MEZZANINE));
    expect(await session.apply(byName)).toMatchObject({ status: "saved", revision: 2 });
    await session.save(at.main, script('branches.close(ctx, { target: "Study" });'));
    const branch = await newBranch(session, String(at.main.model_id), "Study");
    await session.save(branch, level("own", 3000));

    const second = argsOf(await session.preview(branch, MEZZANINE));
    expect(second.base_revision).toBe(first.base_revision);
    expect(second.model_id).not.toBe(first.model_id);
    // A call that only names the branch can't tell the two apart: never the closed one's receipt.
    expect(await session.apply(byName)).toMatchObject({ status: "refused", nothing_changed: true });
    expect(await session.apply(second)).toMatchObject({ status: "saved", revision: 2 });
    expect(await levelsRead(branch)).toEqual(["level-1", "mezzanine", "own"]);
  }, 180_000);
});

it("tells apart the same base number of two parents, as when a branch moves to Main once its parent merged", () => {
  const ref = { branchId: "child", modelId: "demo~child", baseModelId: "demo", baseRevision: 4, name: "Child", createdBy: "sam", createdAt: "2026-01-01T00:00:00Z", state: "open" as const };
  const starts = [branchStartOf(ref, [{ ...ref, parentBranchId: "parent" }]), branchStartOf(ref, [ref]), branchStartOf({ ...ref, baseRevision: 5 }, [ref])];
  expect(new Set(starts).size).toBe(3);
  expect(branchStartOf(null, [])).toBeNull();
});
