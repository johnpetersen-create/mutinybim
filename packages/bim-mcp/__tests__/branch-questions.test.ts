/**
 * @jest-environment node
 *
 * Reading questions across a model's branches through the script tools: how
 * much one read may open, what happens when a branch can't be opened (before,
 * during and after a run), and a model server without branches.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { AgentSession } from "@permitzip/bim-sync";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { readOrderedVariants } from "../src/ordered-variants";
import { readBranchQuestions } from "../src/branch-questions";
import { createApplyLedger, reportLongCallProgress } from "../src/scripts/apply-ledger";

const REPO_ROOT = resolve(__dirname, "../../..");
const model_id = "branch-questions-demo";
type Body = Record<string, unknown>;

const script = (body: string, reads = "{ branchQuestions: true }") =>
  `import { branches, defineScript, documents } from "@permitzip/bim-script";\nexport default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ${body} } });`;
const READ = script('ctx.report("read", branches.questions(ctx));');

it("bounds the whole saved-choice read when a host never opens the base", async () => {
  const opened: string[] = [];
  const result = await readOrderedVariants({
    withModel: async (_extra, args) => {
      opened.push(args.model_id);
      return new Promise<never>(() => {});
    },
  }, {}, "local", model_id, {
    base: { lineageId: "main", versionId: "base", revision: 9 },
    order: [{ id: "A", saved: { lineageId: "other", versionId: "choice", revision: 10 } }],
    selected: ["A"],
  }, 50);
  expect(opened).toEqual([model_id]);
  expect(result).toEqual({ state: "not_reviewed", reason: "unavailable" });
});

interface Fixture {
  readonly host: ReturnType<typeof createLocalHost>;
  readonly models: LocalModelServer;
  readonly client: Client;
  /** Every line opened, and which of them now refuse. */
  readonly opened: string[];
  readonly refuse: Set<string>;
  readonly readable: Set<string>;
  /** What a branch's server does with a read of it: never answer, or fail. */
  readonly trouble: Map<string, "silent" | "fails">;
  /** Refuse `modelId` from its next opening after this many. */
  readonly refuseAfter: Map<string, number>;
  call(name: string, args: Body): Promise<Body>;
}

async function fixture(branches: boolean): Promise<Fixture> {
  const readable = new Set<string>();
  const models = startInMemoryModelServer({
    branches, seededModelsOnly: true,
    authorize: async (hello) => {
      const lineageId = hello.modelId?.split("~")[1] ?? "main";
      const rights = new Map([...readable].map((id) => [id, new Set(["read"] as const)]));
      return { ok: true, principal: { actorId: "*", canWrite: true,
        ...(rights.size ? { lineage: { lineageId, rights, rightsOf: () => rights } } : {}),
      } };
    },
  });
  await models.seed(starterModel(model_id));
  const local = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
  const opened: string[] = [];
  const refuse = new Set<string>();
  const refuseAfter = new Map<string, number>();
  const trouble = new Map<string, "silent" | "fails">();
  const struggle = (id: string): Promise<never> | null => {
    const kind = trouble.get(id);
    return kind === undefined ? null : kind === "fails" ? Promise.reject(new Error("the branch's store failed")) : new Promise<never>(() => {});
  };
  // A read of another branch over the open session names it in the message.
  const troubled = (session: AgentSession): AgentSession => {
    const request = session.request.bind(session);
    session.request = ((message: Parameters<typeof request>[0]) => {
      const named = [...trouble.keys()].find((id) => JSON.stringify(message).includes(`"${id.split("~")[1]}"`));
      return (named && struggle(named)) ?? request(message);
    }) as typeof session.request;
    return session;
  };
  // The local server serves everyone alike. Refuse a branch as a hosted one refuses a caller it isn't shared with.
  const withModel: typeof local.withModel = (extra, args, work) => local.withModel(extra, args, async (session) => {
    const id = session.model().modelId;
    opened.push(id);
    const left = refuseAfter.get(id);
    if (left !== undefined) refuseAfter.set(id, left - 1);
    if (refuse.has(id) || (left !== undefined && left <= 0)) throw new Error(`No access to ${id}`);
    await struggle(id);
    return work(troubled(session));
  });
  const withArea: typeof local.withArea = (extra, args, work) => local.withArea(extra, args, (session, ...rest) => work(troubled(session), ...rest));
  const server = createBimToolServer({ host: { ...local, withModel, withArea }, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  const client = new Client({ name: "branch-questions", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  const call = async (name: string, args: Body): Promise<Body> => {
    const result = (await client.callTool({ name, arguments: args })) as { content?: { text?: string }[] };
    const text = result.content?.[0]?.text ?? "";
    return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
  };
  return { host: local, models, client, opened, readable, refuse, refuseAfter, trouble, call };
}

const reported = (body: Body) => (body.report as { label: string; value: Body }[] | undefined)?.find((r) => r.label === "read")?.value;

describe("questions on a model's other branches", () => {
  let f: Fixture;
  const ids = new Map<string, string>();
  const run = (source: string, branch: string) => f.call("bim_run_script", { model_id, branch, script: { source } });
  const apply = (body: Body) => f.call("bim_apply_output", (body.apply_with as { args: Body }).args);
  const save = async (source: string, branch: string) => {
    const preview = await run(source, branch);
    expect(preview).toMatchObject({ status: "previewed" });
    const saved = await apply(preview);
    expect(saved).toMatchObject({ status: "saved" });
    return { preview, saved };
  };
  const branch = async (name: string) => {
    const { saved } = await save(script(`branches.create(ctx, { name: ${JSON.stringify(name)} });`, "{}"), "main");
    ids.set(name, `${model_id}~${(saved.branch as { id: string }).id}`);
  };

  beforeAll(async () => {
    installFirstPartyAddOns();
    f = await fixture(true);
    for (const name of ["Electrical", "Mechanical", "Plumbing"]) await branch(name);
    const level = Object.values((await f.models.head(model_id))!.elements).find((e) => e.kind === "level")!.id;
    await save(script(`documents.addQuestion(ctx, { id: "q-1", text: "Which side is the disconnect?", askOf: "Mechanical", elementIds: ["${level}"] });`, "{ levels: true }"), "Electrical");
  }, 240_000);

  afterAll(async () => {
    await f.client.close();
    await f.models.close();
  });

  it("reports authorized branch distances through BIM Script and keeps the read separate from mutations", async () => {
    const id = ids.get("Electrical")!.split("~")[1]!;
    const report = 'ctx.report("read", { rows: branches.status(ctx) });';
    const reads = JSON.stringify({ branchStatus: [id, "missing"] });
    expect(reported(await run(script(report, reads), "main"))).toMatchObject({
      rows: [{ branchId: id, parentBranchId: null, status: "ahead", ahead: 1, behind: 0 }],
    });
    expect(JSON.stringify(await run(script(report, "{}"), "main"))).toContain("reads.branchStatus");
    const rejected = await run(script('branches.create(ctx, { name: "Unexpected" });', reads), "main");
    expect(JSON.stringify(rejected)).toContain("Branch status supports reports only");
    expect(rejected.apply_with).toBeUndefined();
  });

  it("checks a saved sequence through the script runner and withholds a receipt after revocation", async () => {
    const electrical = ids.get("Electrical");
    if (!electrical) throw new Error("Expected the electrical copy.");
    const pin = async (id: string, lineageId: string) => f.host.withModel({}, {
      model_id: id, project_id: "local", ...(id === model_id ? { branch: "main" } : {}),
    }, async (session) => {
      const saved = await session.request({ type: "version_save", name: "Tender " + lineageId });
      if (saved.type !== "version_saved") throw new Error("Could not save the review version.");
      return { lineageId, versionId: saved.version.versionId, revision: saved.version.revision };
    });
    const base = await pin(model_id, "main");
    const saved = await pin(electrical, electrical.slice(model_id.length + 1));
    const order = [{ id: "A", saved }, { id: "B", saved: { lineageId: "private", versionId: "unread", revision: 100 } }];
    const source = (selected: string[], body = 'ctx.report("read", branches.orderedVariants(ctx));') =>
      script(body, JSON.stringify({ orderedVariants: { base, order, selected } }));
    f.opened.length = 0;
    const skipped = await run(source(["B"]), "main");
    expect(skipped).toMatchObject({ status: "reported", report: [{ label: "read", value: { state: "not_reviewed", reason: "selection" } }] });
    expect(f.opened).not.toContain(electrical);
    expect(reported(await run(source(["A"]), "main"))).toEqual({ state: "not_reviewed", reason: "unavailable" });
    f.readable.add(base.lineageId);
    f.readable.add(saved.lineageId);
    try {
      const verified = await run(source(["A"]), "main");
      expect(verified).toMatchObject({ status: "reported", report: [{ label: "read", value: { state: "verified_prefix", purpose: "review_only" } }] });
      expect(f.opened).not.toContain(model_id + "~private");
      f.refuseAfter.set(electrical, 1);
      const denied = await run(source(["A"]), "main");
      expect(JSON.stringify(denied)).toContain("The saved choices or your access changed");
      expect(JSON.stringify(denied)).not.toContain("verified_prefix");
      expect(reported(await run(source(["A"]), "main"))).toEqual({ state: "not_reviewed", reason: "unavailable" });
    } finally {
      f.readable.clear();
      f.refuseAfter.clear();
    }
    const edit = await run(source(["A"], 'branches.create(ctx, { name: "Unexpected" });'), "main");
    expect(JSON.stringify(edit)).toContain("supports reports only");
    expect(edit.apply_with).toBeUndefined();
    expect((await f.models.head(electrical))?.revision).toBe(saved.revision);
  }, 180_000);

  it("says what could not be opened and nothing of what it holds", async () => {
    expect(reported(await run(READ, "Mechanical"))).toMatchObject({ total: 1, waiting: 1, branchesRead: [{ name: "Main" }, { name: "Electrical" }, { name: "Plumbing" }] });
    f.refuse.add(ids.get("Electrical")!);
    try {
      const read = reported(await run(READ, "Mechanical"))!;
      expect(read).toMatchObject({ total: 0, waiting: 0, notRead: { count: 1, names: ["Electrical"] } });
      expect(JSON.stringify(read)).not.toContain("disconnect");
      expect(JSON.stringify(await f.call("bim_model_summary", { model_id, branch: "Mechanical" }))).not.toContain("disconnect");
    } finally {
      f.refuse.clear();
    }
  }, 120_000);

  it.each(["silent", "fails"] as const)("still answers the summary when a branch's server %s", async (kind) => {
    f.trouble.set(ids.get("Plumbing")!, kind);
    try {
      const started = Date.now();
      const summary = await f.call("bim_model_summary", { model_id, branch: "Mechanical" });
      // Three seconds for the other branches, and the rest of the summary on a busy computer.
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(summary).toMatchObject({ revision: expect.any(Number), questions_on_other_branches: { branches_not_read: { names: ["Plumbing"] } } });
      // The question on a branch that does answer isn't lost to one that fails.
      expect(summary.questions_on_other_branches).toMatchObject({ waiting_for_this_branch: 1, rows: [{ id: "q-1" }] });
    } finally {
      f.trouble.clear();
    }
  }, 120_000);

  it("gives nothing back when access ends while the script runs", async () => {
    // Opened once for the read; refused when checked again after the run.
    f.refuseAfter.set(ids.get("Electrical")!, 1);
    try {
      const body = await run(READ, "Mechanical");
      expect(JSON.stringify(body)).toContain("Access to another branch changed while the script ran");
      expect(JSON.stringify(body)).not.toContain("disconnect");
    } finally {
      f.refuseAfter.clear();
    }
  }, 120_000);

  it("retains a pending render when access to a quoted branch is withdrawn before reconnect", async () => {
    const target = { model_id, branch: "Mechanical" };
    const source = `import { branches, defineScript, rendering } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { branchQuestions: true }, parameters: {}, run(ctx) {
        ctx.report("read", branches.questions(ctx));
        rendering.renderStill(ctx, { width: 64, height: 36, samples: 1, bounces: 1, lighting: "noon", label: "Review" });
      } });`;
    const checked = await f.call("bim_check_output", { ...target, script: { source, reads: { branchQuestions: true } } });
    expect(checked.script_id).toEqual(expect.any(String));
    const args = { ...target, script: { id: checked.script_id } };
    const finish = Promise.withResolvers<void>();
    const exportFiles = jest.fn(async () => {
      reportLongCallProgress({ done: 0.5, message: "Rendering" });
      await finish.promise;
      return [];
    });
    const applyResume = { ledger: createApplyLedger(), scopeId: "review", renders: createApplyLedger({ tool: "bim_run_script", answerMs: 50 }) };
    const electrical = ids.get("Electrical")!;
    const withModel: typeof f.host.withModel = (extra, input, work) => f.host.withModel(extra, input, async session => {
      if (f.refuse.has(session.model().modelId)) throw new Error("No access");
      return work(session);
    });
    const poll = async () => {
      const server = createBimToolServer({ host: { ...f.host, withModel, applyResume, exportFiles }, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
      const client = new Client({ name: "render-review", version: "1.0.0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(b), client.connect(a)]);
      try {
        const read = await client.callTool({ name: "bim_run_script", arguments: args });
        return JSON.parse((read.content as { text: string }[])[0]!.text) as Body;
      } finally {
        await client.close();
      }
    };
    try {
      const pending = await poll();
      expect(pending).toMatchObject({ status: "pending", waiting_for: "rendering" });
      // The script still succeeds with a partial question list and the same render request.
      f.refuse.add(electrical);
      finish.resolve();
      const denied = await poll();
      expect(denied.status).toBe("refused");
      expect(denied).not.toHaveProperty("report");
      expect(denied).not.toHaveProperty("exported_files");
      f.refuse.delete(electrical);
      const permitted = await poll();
      expect(permitted).toMatchObject({ status: "reported", run_id: pending.run_id });
      expect(reported(permitted)).toMatchObject({ total: 1 });
      expect(exportFiles).toHaveBeenCalledTimes(1);
    } finally {
      f.refuse.delete(electrical);
      finish.resolve();
    }
  }, 120_000);

  it("replies on its own branch, and a repeated apply needs the same access", async () => {
    const before = (await f.models.head(ids.get("Electrical")!))!.revision;
    const { preview } = await save(script('ctx.report("read", documents.replyQuestion(ctx, { questionId: "q-1", text: "East side, within sight." }));'), "Mechanical");
    expect((await f.models.head(ids.get("Electrical")!))!.revision).toBe(before);
    expect(await apply(preview)).toMatchObject({ status: "saved" });
    f.refuse.add(ids.get("Electrical")!);
    try {
      const refused = await apply(preview);
      expect(refused.status).not.toBe("saved");
      expect(JSON.stringify(refused)).not.toContain("disconnect");
    } finally {
      f.refuse.clear();
    }
    expect(reported(await run(READ, "Electrical"))).toMatchObject({ waiting: 1, questions: [{ id: "q-1", onThisLine: true, replies: [{ text: "East side, within sight.", line: { name: "Mechanical" } }] }] });
  }, 180_000);

  it("replies on the thread of a question this branch has, and says what to read when it can't", async () => {
    await save(script('documents.replyQuestion(ctx, { questionId: "q-1", text: "Is it lockable?" });', '{ kinds: ["question", "question_answer", "question_reply"] }'), "Electrical");
    expect(Object.values((await f.models.head(ids.get("Electrical")!))!.elements).filter((e) => e.kind === "question")).toHaveLength(1);
    const partial = await run(script('documents.replyQuestion(ctx, { questionId: "q-1", text: "And labelled?" });', '{ kinds: ["question"] }'), "Electrical");
    expect(JSON.stringify(partial)).toContain("question_reply");
    const unread = await run(script('documents.replyQuestion(ctx, { questionId: "q-none", text: "Hello" });'), "Mechanical");
    expect(JSON.stringify(unread)).toContain("reads.branchQuestions");
  }, 180_000);

  it("runs the shipped example on a branch", async () => {
    const body = await run(KIT_EXAMPLE_SOURCES["branch-messages"]!, "Mechanical");
    expect(JSON.stringify(body.report)).toContain("Which side is the disconnect?");
  }, 120_000);

  it("opens only the branches it quotes, finds an old question among many, and names what a limit left out", async () => {
    // The question is on the oldest branch. 21 newer ones say nothing.
    for (let i = 0; i < 21; i++) await branch(`Study ${i}`);
    const others = () => f.opened.filter((id) => id !== ids.get("Mechanical"));
    // What the tool opens for a run that reads no messages.
    f.opened.length = 0;
    await run(script('ctx.report("read", { none: true });', "{}"), "Mechanical");
    const plain = others();
    f.opened.length = 0;
    const read = reported(await run(READ, "Mechanical"))!;
    expect(read).toMatchObject({ total: 1, questions: [{ id: "q-1", line: { name: "Electrical" } }] });
    expect(read.branchesRead as unknown[]).toHaveLength(24);
    expect(read).not.toHaveProperty("notRead");
    // Once to confirm, once more after the run.
    expect(others()).toEqual([...plain, ids.get("Electrical"), ids.get("Electrical")]);
    f.opened.length = 0;
    expect(await f.call("bim_model_summary", { model_id, branch: "Mechanical" })).toMatchObject({ questions_on_other_branches: { count: 1, rows: [{ id: "q-1" }] } });
    expect(others()).toEqual([...plain, ids.get("Electrical")]);

    const session = { model_id, project_id: "local", branch: "Mechanical" };
    const limited = await f.host.withModel({}, session, async (s) => {
      const listed = await s.request({ type: "branch_list" });
      if (listed.type !== "branches") throw new Error("no branches");
      const limits = { branches: 3, questions: 5, replies: 1, opens: 5, waitMs: 20_000 };
      return { cut: await readBranchQuestions(f.host, {}, session, s, listed.branches, true, limits), noOpens: await readBranchQuestions(f.host, {}, session, s, listed.branches, true, { ...limits, branches: 60, opens: 0 }) };
    });
    expect(limited.cut).toMatchObject({ ok: true, read: { total: 0, notRead: { count: 21, names: expect.any(Array) } } });
    expect(limited.cut?.ok && limited.cut.read.notRead?.names).toHaveLength(10);
    // A branch that could not be confirmed is not quoted, and is named as unread.
    expect(limited.noOpens).toMatchObject({ ok: true, read: { total: 0, notRead: { count: 1, names: ["Electrical"] } } });

    expect(reported(await run(script('ctx.report("read", branches.questions(ctx));', '{ branchQuestions: ["Electrical"] }'), "Mechanical"))).toMatchObject({ total: 1, branchesRead: [{ name: "Electrical" }] });
    expect(JSON.stringify(await run(script('ctx.report("read", branches.questions(ctx));', '{ branchQuestions: ["Nowhere"] }'), "Mechanical"))).toContain("Nowhere");
  }, 300_000);

  it("shows a reply another branch made to a question asked on Main, without leaving it waiting for this branch", async () => {
    const own = await fixture(true);
    try {
      const go = async (source: string, branchName: string) => {
        const preview = await own.call("bim_run_script", { model_id, branch: branchName, script: { source } });
        expect(await own.call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
      };
      const level = Object.values((await own.models.head(model_id))!.elements).find((e) => e.kind === "level")!.id;
      await go(script(`documents.addQuestion(ctx, { id: "q-m", text: "Is the shaft fixed?", askOf: "Structural", elementIds: ["${level}"] });`, "{ levels: true }"), "main");
      for (const name of ["One", "Two"]) await go(script(`branches.create(ctx, { name: "${name}" });`, "{}"), "main");
      await go(script('documents.replyQuestion(ctx, { questionId: "q-m", text: "We need 2 ft more." });', '{ kinds: ["question", "question_answer", "question_reply"] }'), "Two");
      const body = await own.call("bim_run_script", { model_id, branch: "One", script: { source: READ } });
      expect(reported(body)).toMatchObject({ total: 1, waiting: 0, questions: [{ id: "q-m", onThisLine: true, replies: [{ text: "We need 2 ft more.", line: { name: "Two" } }] }] });
      expect(reported(await own.call("bim_run_script", { model_id, branch: "main", script: { source: READ } }))).toMatchObject({ total: 1, waiting: 1 });

      // "Three" can't be opened. Its older reply isn't quoted, and isn't counted either.
      await go(script('branches.create(ctx, { name: "Three" });', "{}"), "main");
      const reply = (text: string) => script(`documents.replyQuestion(ctx, { questionId: "q-m", text: "${text}" });`, '{ kinds: ["question", "question_answer", "question_reply"] }');
      await go(reply("From a branch you can't open."), "Three");
      for (const text of ["A", "B", "C"]) await go(reply(text), "Two");
      const row = async () => (reported(await own.call("bim_run_script", { model_id, branch: "One", script: { source: READ } }))!.questions as Body[])[0]!;
      expect(await row()).toMatchObject({ earlierReplies: 2, replies: [{ text: "A" }, { text: "B" }, { text: "C" }] });
      const listed = await own.host.withModel({}, { model_id, project_id: "local", branch: "main" }, (s) => s.request({ type: "branch_list" }));
      if (listed.type !== "branches") throw new Error("no branches");
      own.refuse.add(listed.branches.find((b) => b.name === "Three")!.modelId);
      expect(await row()).toMatchObject({ earlierReplies: 1 });
    } finally {
      await own.client.close();
      await own.models.close();
    }
  }, 180_000);

  it("answers null on a model server without branches, and the summary is as it was", async () => {
    const plain = await fixture(false);
    try {
      const body = await plain.call("bim_run_script", { model_id, script: { source: script('ctx.report("read", { none: branches.questions(ctx) === null });') } });
      expect(reported(body)).toEqual({ none: true });
      expect(await plain.call("bim_model_summary", { model_id })).not.toHaveProperty("questions_on_other_branches");
    } finally {
      await plain.client.close();
      await plain.models.close();
    }
  }, 120_000);
});
