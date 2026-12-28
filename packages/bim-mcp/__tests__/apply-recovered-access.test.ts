/**
 * @jest-environment node
 *
 * After a restart, the same apply finds what it saved in the branch's own
 * history. That answer is kept and read again like any other, so it is bound
 * to the same branch, branch start and permissions as the answer of a run,
 * whichever way the edit was saved.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer, outputHash, type BimToolHost } from "../src";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;

const script = (body: string, reads = "levels: true") => `import { branches, defineScript, documents } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { ${reads} }, parameters: {}, run(ctx) { ${body} } });`;
const level = (id: string, elevationMm: number, reads?: string) => script(`ctx.edit({ type: "create_level", levelId: "${id}", name: "${id}", elevationMm: ${elevationMm} });`, reads);

const LINKED: LinkedSurfaceSource = {
  modelId: "ifc-made-up", label: "Made-up structure.ifc", revision: "rev-1", discipline: "structure", storeys: [{ name: "Level 1", elevationMm: 0 }],
  elements: [{ globalId: "linked-wall", name: "Linked wall", ifcClass: "IfcWall", kind: "wall", storey: "Level 1", box: [90_000, 0, 0, 90_200, 8000, 3000] }],
};

/** An outside client's call: it ran the script itself. */
function outsideCall(target: Body, base_revision: number): Body {
  const label = "Add the loft";
  const output = { kind: "edits" as const, label, steps: 1, batches: [{ type: "batch_edits" as const, label, commands: [{ type: "create_level" as const, levelId: "loft", name: "Loft", elevationMm: 15_000 }] }] };
  return {
    ...target, base_revision, output, provenance: { script_hash: `sha256:${"a".repeat(64)}`, kit_version: "0.1.0", client: "test-outside" },
    output_hash: outputHash(output), label, steps: 1, changes: { creates: 1, edits: 0, deletes: 0 }, approval: "ask_every_time",
  };
}

describe("an apply recovered from the branch's history after a restart", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  let nextModel = 0;
  const allowed = { script: true, privateNotes: true };
  /** Scripts run, by any server. */
  let runs = 0;
  /** The key each edit was saved under. */
  const saveKeys: (string | undefined)[] = [];
  /** What happens between the check of the next edit and its save. */
  let beforeSave: (() => Promise<unknown>) | undefined;
  const clients: Client[] = [];

  /** A server with nothing kept in memory, on the same models: what a restart leaves. */
  async function start() {
    const runner = host.runner(undefined);
    const guarded: BimToolHost = {
      ...host,
      runner: () => ({ ...runner, run: (...asked) => { runs += 1; return runner.run(...asked); } }),
      authorize: async () => allowed.script ? { ok: true } : { ok: false, reason: "Scripts were turned off for you." },
      includePrivateNotes: async () => allowed.privateNotes,
      linkedSurfaces: async () => ({ sources: [LINKED], note: null }),
      edit: async (...asked) => {
        const first = beforeSave;
        beforeSave = undefined;
        await first?.();
        saveKeys.push(asked[2].save_key);
        return host.edit(...asked);
      },
    };
    const client = new Client({ name: "apply-recovered", version: "1.0.0" });
    clients.push(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createBimToolServer({ host: guarded, schemas: LOCAL_SCHEMAS }).connect(b), client.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      const answer = await client.callTool({ name, arguments: args });
      const text = (answer.content as { text?: string }[])[0]?.text ?? "";
      return text.trimStart().startsWith("{") ? JSON.parse(text) as Body : { message: text };
    };
    const apply = (args: Body) => call("bim_apply_output", args);
    const preview = async (target: Body, source: string | Body) => {
      const made = await call("bim_run_script", { ...target, script: typeof source === "string" ? { source } : source });
      expect(made).toMatchObject({ status: "previewed" });
      return (made.apply_with as { args: Body }).args;
    };
    /** `older`: the arguments an earlier version gave, which didn't say whether the preview read private notes. */
    const save = async (target: Body, source: string, older = false) => {
      const { private_notes, ...rest } = await preview(target, source);
      const args: Body = older || private_notes === undefined ? rest : { ...rest, private_notes };
      const saved = await apply(args);
      expect(saved).toMatchObject({ status: "saved" });
      return { args, saved };
    };
    return { apply, preview, save };
  }

  beforeAll(() => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
  });
  beforeEach(() => { allowed.script = allowed.privateNotes = true; });
  afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });
  afterAll(async () => {
    host.dispose();
    await models.close();
  });

  /** One edit saved on a branch, then a restart. */
  async function savedThenRestarted(source = level("attic", 9000), older = false) {
    const model_id = `recovered-${++nextModel}`;
    await models.seed(starterModel(model_id));
    const first = await start();
    const main = { model_id, branch: "main" };
    const { saved: made } = await first.save(main, script('branches.create(ctx, { name: "Study" });'));
    const branch = { model_id, branch: (made.branch as { id: string }).id };
    const { args, saved } = await first.save(branch, source, older);
    const restarted = await start();
    runs = 0;
    return { main, branch, args, saved, restarted };
  }
  /** A new branch, and what it holds. */
  async function newBranch() {
    const at = await savedThenRestarted(level("own", 3000));
    // Named as a preview names it: a reviewed action is bound to the model id its preview was given.
    const branch = { model_id: `${at.branch.model_id}~${at.branch.branch}` };
    const head = async () => {
      const model = await models.head(branch.model_id);
      return { revision: model?.revision, attic: model?.elements.attic !== undefined, loft: model?.elements.loft !== undefined };
    };
    return { branch, revision: Number(at.saved.revision), head };
  }

  const recovered = (saved: Body) => ({ status: "saved", already_saved: true, revision: saved.revision, changedIds: saved.changedIds });
  const withheld = async (answer: Promise<Body>) => {
    const read = await answer;
    expect(read).toMatchObject({ status: "refused", message: expect.stringContaining("Cannot verify access") });
    expect(read).not.toHaveProperty("revision");
    expect(read).not.toHaveProperty("changedIds");
  };

  it("answers again on an unchanged branch, and runs no script", async () => {
    const { args, saved, restarted } = await savedThenRestarted();
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    expect(runs).toBe(0);
  }, 120_000);

  it("says the branch was numbered again when it is rebased after the recovery", async () => {
    const { main, branch, args, saved, restarted } = await savedThenRestarted();
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    const other = await start();
    await other.save(main, level("from-main", 12_000));
    expect((await other.save(branch, script("branches.rebase(ctx);"))).saved).toMatchObject({ branch_result: "rebased" });
    expect(await restarted.apply(args)).toMatchObject({ status: "refused", code: "branch_rebased", nothing_changed: true, message: expect.stringContaining("numbered again") });
  }, 120_000);

  it("doesn't read a save as current when the branch was rebased before the recovery", async () => {
    const { main, branch, args, restarted } = await savedThenRestarted();
    const other = await start();
    await other.save(main, level("from-main", 12_000));
    await other.save(branch, script("branches.rebase(ctx);"));
    const answer = await restarted.apply(args);
    expect(answer).toMatchObject({ nothing_changed: true });
    expect(answer.status).not.toBe("saved");
  }, 120_000);

  it("checks script permission and private notes again before the kept answer is read", async () => {
    const { args, saved, restarted } = await savedThenRestarted();
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    allowed.script = false;
    await withheld(restarted.apply(args));
    allowed.script = true;
    allowed.privateNotes = false;
    await withheld(restarted.apply(args));
    allowed.privateNotes = true;
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    expect(runs).toBe(0);
  }, 120_000);

  it("checks script permission before the recovery itself answers", async () => {
    const { args, saved, restarted } = await savedThenRestarted();
    allowed.script = false;
    await withheld(restarted.apply(args));
    allowed.script = true;
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    expect(runs).toBe(0);
  }, 120_000);

  /** The same apply sent twice after a restart, with the notes closed before the first of them or after it. */
  async function readAroundALoss(at: { args: Body; restarted: Awaited<ReturnType<typeof start>> }) {
    allowed.privateNotes = false;
    const lostBefore = await at.restarted.apply(at.args);
    allowed.privateNotes = true;
    const readable = await at.restarted.apply(at.args);
    allowed.privateNotes = false;
    const lostAfter = await at.restarted.apply(at.args);
    return { lostBefore, readable, lostAfter };
  }

  it("withholds the answer whether private notes closed before the recovery or after it", async () => {
    const at = await savedThenRestarted();
    expect(at.args.private_notes).toBe(true);
    const { lostBefore, readable, lostAfter } = await readAroundALoss(at);
    await withheld(Promise.resolve(lostBefore));
    await withheld(Promise.resolve(lostAfter));
    expect([lostBefore.status, lostBefore.message]).toEqual([lostAfter.status, lostAfter.message]);
    // It is in the history, so the answer that found it there doesn't say nothing changed.
    expect(lostBefore).not.toHaveProperty("nothing_changed");
    expect(readable).toMatchObject(recovered(at.saved));
    expect(runs).toBe(0);
  }, 120_000);

  it("answers for a shared-only script whenever private notes close", async () => {
    const at = await savedThenRestarted(level("attic", 9000, "levels: true, sharedOnly: true"));
    expect(at.args.private_notes).toBe(false);
    for (const answer of Object.values(await readAroundALoss(at))) expect(answer).toMatchObject(recovered(at.saved));
    expect(runs).toBe(0);
  }, 120_000);

  it("answers someone who never had private notes, and keeps answering once they do", async () => {
    allowed.privateNotes = false;
    const at = await savedThenRestarted();
    expect(at.args.private_notes).toBe(false);
    for (const answer of Object.values(await readAroundALoss(at))) expect(answer).toMatchObject(recovered(at.saved));
    expect(runs).toBe(0);
  }, 120_000);

  it("still finds a save whose arguments didn't say, and counts it as one that read private notes", async () => {
    const at = await savedThenRestarted(undefined, true);
    expect(at.args).not.toHaveProperty("private_notes");
    const { lostBefore, readable, lostAfter } = await readAroundALoss(at);
    await withheld(Promise.resolve(lostBefore));
    await withheld(Promise.resolve(lostAfter));
    expect(readable).toMatchObject(recovered(at.saved));

    const shared = await savedThenRestarted(level("attic", 9000, "levels: true, sharedOnly: true"), true);
    for (const answer of Object.values(await readAroundALoss(shared))) expect(answer).toMatchObject(recovered(shared.saved));
    expect(runs).toBe(0);
  }, 180_000);

  it("saves once however the access changes between tries, and never saves on notes the caller can't read", async () => {
    const at = await savedThenRestarted();
    for (const open of [false, true, false, true]) {
      allowed.privateNotes = open;
      const again = await start();
      await again.apply(at.args);
    }
    expect(runs).toBe(0);

    allowed.privateNotes = true;
    const session = await start();
    const unsaved = await session.preview(at.branch, level("loft", 15_000));
    expect(unsaved).toMatchObject({ private_notes: true, base_revision: at.saved.revision });
    allowed.privateNotes = false;
    expect(await session.apply(unsaved)).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringContaining("internal notes") });
  }, 180_000);

  const reviewed = script('ctx.edit({ type: "create_level", levelId: "attic", name: "attic", elevationMm: 9000 }); ctx.reviewActions();');
  const LIBRARY = { key: "sample.add_attic", version: "1.0.0" };

  /** Every way a script's edit is saved under the key of its apply. */
  const ways: Record<string, (session: Awaited<ReturnType<typeof start>>, branch: Body) => Promise<Body>> = {
    "a script sent whole": async (session, branch) => ({ ...await session.preview(branch, level("attic", 9000)), script: { source: level("attic", 9000) }, values: {} }),
    "a library script": async (session, branch) => {
      const lib = await host.library(undefined);
      await lib.saveScript("firm", {
        id: LIBRARY.key, revision: 1, ...LIBRARY, name: "Add the attic", language: "typescript", kit: ">=0.1.0", license: "Apache-2.0",
        manifest: { kind: "layout", reads: { levels: true }, parameters: {}, presets: [] }, source: level("attic", 9000), authors: [host.author(undefined, lib.callerId)],
      });
      return session.preview(branch, LIBRARY);
    },
    "a reviewed action": async (session, branch) => {
      const args = await session.preview(branch, reviewed);
      expect(args.action_receipt_id).toEqual(expect.any(String));
      return args;
    },
    "a script that reads linked models": (session, branch) => session.preview(branch, level("attic", 9000, "levels: true, linked: true")),
    "an edit run again because the branch moved as it saved": async (session, branch) => {
      const args = await session.preview(branch, level("attic", 9000));
      beforeSave = async () => (await start()).save(branch, level("meanwhile", 6000));
      return args;
    },
  };

  it.each(Object.keys(ways))("recovers %s with the notes it read, and only for someone who can read them", async (way) => {
    const { branch, revision } = await newBranch();
    const session = await start();
    const args = await ways[way]!(session, branch);
    expect(args).toMatchObject({ private_notes: true, base_revision: revision });
    const saved = await session.apply(args);
    expect(saved).toMatchObject({ status: "saved", revision: revision + (way.includes("moved") ? 2 : 1), changedIds: ["attic"] });
    const restarted = await start();
    runs = 0;
    const { lostBefore, readable, lostAfter } = await readAroundALoss({ args, restarted });
    await withheld(Promise.resolve(lostBefore));
    await withheld(Promise.resolve(lostAfter));
    expect(readable).toMatchObject(recovered(saved));
    expect(JSON.stringify(readable)).not.toMatch(/linked-wall|Linked wall|Made-up structure/);
    expect(runs).toBe(0);
  }, 180_000);

  it.each([["read them", true], ["didn't", false]])("saves no reviewed action that %s when its call says otherwise", async (_, open) => {
    const { branch, revision, head } = await newBranch();
    allowed.privateNotes = open;
    const session = await start();
    const args = await session.preview(branch, reviewed);
    expect(args.private_notes).toBe(open);
    const before = saveKeys.length;
    expect(await session.apply({ ...args, private_notes: !open })).toMatchObject({
      status: "stale_preview", nothing_changed: true, message: expect.stringContaining("private_notes"), next: expect.stringContaining("bim_run_script again"),
      action_receipt: { status: "unattempted" },
    });
    expect(saveKeys).toHaveLength(before);
    expect(await head()).toEqual({ revision, attic: false, loft: false });

    const saved = await session.apply(args);
    expect(saved).toMatchObject({ status: "saved", revision: revision + 1 });
    const restarted = await start();
    runs = 0;
    expect(await restarted.apply(args)).toMatchObject(recovered(saved));
    expect(runs).toBe(0);
  }, 180_000);

  it("saves a shared-only reviewed action, and one that doesn't say counts as having read the notes", async () => {
    const shared = await newBranch();
    const session = await start();
    const args = await session.preview(shared.branch, reviewed.replace("levels: true", "levels: true, sharedOnly: true"));
    expect(args.private_notes).toBe(false);
    const saved = await session.apply(args);
    expect(saved).toMatchObject({ status: "saved" });
    for (const answer of Object.values(await readAroundALoss({ args, restarted: await start() }))) expect(answer).toMatchObject(recovered(saved));

    allowed.privateNotes = true;
    const older = await newBranch();
    const { private_notes: _said, ...unsaid } = await session.preview(older.branch, reviewed);
    const kept = await session.apply(unsaid);
    expect(kept).toMatchObject({ status: "saved" });
    const { lostBefore, readable, lostAfter } = await readAroundALoss({ args: unsaid, restarted: await start() });
    await withheld(Promise.resolve(lostBefore));
    await withheld(Promise.resolve(lostAfter));
    expect(readable).toMatchObject(recovered(kept));
  }, 180_000);

  it("saves no outside output whose call says the server read notes for it", async () => {
    const { branch, revision, head } = await newBranch();
    const session = await start();
    const args = outsideCall(branch, revision);
    expect(await session.apply({ ...args, private_notes: true })).toMatchObject({ status: "stale_preview", nothing_changed: true, message: expect.stringContaining("private_notes") });
    expect(await head()).toEqual({ revision, attic: false, loft: false });
    expect(await session.apply({ ...args, private_notes: false })).toMatchObject({ status: "saved", revision: revision + 1 });
  }, 120_000);

  it("holds nothing from another branch whose questions the script read", async () => {
    const { main, branch } = await savedThenRestarted(level("own", 3000));
    const session = await start();
    const { saved: made } = await session.save(main, script('branches.create(ctx, { name: "Asking" });'));
    const asking = { model_id: main.model_id, branch: (made.branch as { id: string }).id };
    await session.save(asking, script('documents.addQuestion(ctx, { id: "q-1", text: "Which side is the disconnect?", askOf: "Mechanical", elementIds: [ctx.model.levels()[0].id] });'));
    const { args, saved } = await session.save(branch, script(`const read = branches.questions(ctx);
      if (!JSON.stringify(read).includes("disconnect")) throw new Error("the question wasn't read");
      ctx.report("read", read); ctx.edit({ type: "create_level", levelId: "attic", name: "attic", elevationMm: 9000 });`, "levels: true, branchQuestions: true"));
    runs = 0;
    const answer = await (await start()).apply(args);
    expect(answer).toMatchObject(recovered(saved));
    expect(JSON.stringify(answer)).not.toMatch(/disconnect|q-1|Asking/);
    expect(Object.keys(answer).filter((key) => !["status", "already_saved", "revision", "rebased", "changedIds", "message", "note", "model_id", "landed_on"].includes(key))).toEqual([]);
    expect(runs).toBe(0);
  }, 180_000);

  it("runs a branch action again, because it isn't saved under the apply's key", async () => {
    const { main } = await savedThenRestarted();
    const session = await start();
    const before = saveKeys.length;
    const { args } = await session.save(main, script('branches.create(ctx, { name: "Second" });'));
    expect(args).not.toHaveProperty("private_notes");
    expect(saveKeys).toHaveLength(before);
    runs = 0;
    expect(await (await start()).apply(args)).not.toHaveProperty("already_saved");
    expect(runs).toBeGreaterThan(0);
  }, 120_000);

  it("asks only for what the call read: no notes for a shared-only script, no script permission for an outside output", async () => {
    const shared = await savedThenRestarted(level("attic", 9000, "levels: true, sharedOnly: true"));
    expect(await shared.restarted.apply(shared.args)).toMatchObject(recovered(shared.saved));
    allowed.privateNotes = false;
    expect(await shared.restarted.apply(shared.args)).toMatchObject(recovered(shared.saved));

    const { branch, saved } = shared;
    const outside = outsideCall(branch, Number(saved.revision));
    const landed = await shared.restarted.apply(outside);
    expect(landed).toMatchObject({ status: "saved" });
    allowed.script = false;
    const later = await start();
    expect(await later.apply(outside)).toMatchObject(recovered(landed));
    expect(await later.apply(outside)).toMatchObject(recovered(landed));
  }, 120_000);
});
