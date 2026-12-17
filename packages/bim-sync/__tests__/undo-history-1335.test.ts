/**
 * @jest-environment node
 *
 * #1335: an agent undoes its own saved revision from a fresh session. The
 * server serves `undo_history` (this model's or this branch's committed
 * changesets from a revision on), the agent's client learns it before it
 * predicts the undo, and the server decides the bare `undo` on its own
 * history with the kernel's rules unchanged.
 */
import { type Actor, type BranchRef } from "@permitzip/bim-kernel";
import {
  AgentSession,
  BranchService,
  InMemoryCommitStore,
  PROTOCOL_FEATURES,
  Sequencer,
  SyncHub,
  UNDO_HISTORY_MAX_CHANGESETS,
  agentActor,
  principalFor,
  storeHistory,
  type AgentSocketFactory,
  type HistoryReader,
} from "../src";
import { InMemoryBranchRegistry } from "../src/branches/registry";
import "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";

async function setup(withBranches = true) {
  const store = new InMemoryCommitStore(createDemoModel());
  const sequencer = await Sequencer.start(store);
  const head = await sequencer.head();
  const hub = new SyncHub(sequencer, {
    authorize: async (hello) => {
      const userId = hello.token?.startsWith("token-") ? hello.token.slice("token-".length) : null;
      if (!userId) return { ok: false, reason: "Sign in first" };
      const decision = principalFor(hello.actor, userId);
      return decision.ok ? { ok: true, principal: { actorId: decision.actorId, canWrite: true } } : { ok: false, reason: decision.reason };
    },
    ...(withBranches ? { branches: new BranchService({ modelId: head.modelId, registry: new InMemoryBranchRegistry(), history: storeHistory(store) }) } : {}),
  });
  let nextId = 0;
  const factory: AgentSocketFactory = (_url, handlers) => {
    const conn = { id: `conn-${++nextId}`, send: (data: string) => setImmediate(() => handlers.onMessage(data)) };
    hub.join(conn);
    setImmediate(() => handlers.onOpen());
    return { send: (data) => setImmediate(() => void hub.handle(conn, data)), close: () => hub.leave(conn) };
  };
  const open = (actor: Actor, userId: string) => AgentSession.open({ url: "ws://local/sync", token: `token-${userId}`, modelId: head.modelId, actor, socketFactory: factory });
  return { sequencer, open };
}

const agent = agentActor("pat", "run-1", "Agent");
const pat: Actor = { id: "pat", name: "Pat", kind: "human" };
let key = 0;
const k = () => `undo-1335-${++key}`;

async function saved(session: AgentSession, command: Parameters<AgentSession["edit"]>[0]): Promise<number> {
  const result = await session.edit(command, { idempotencyKey: k() });
  if (result.status !== "saved") throw new Error(`not saved: ${JSON.stringify(result)}`);
  return result.revision;
}

describe("undo_history and an agent's undo from a fresh session (#1335)", () => {
  it("advertises history:undo_reads with branches and reads changesets from a revision on", async () => {
    expect(PROTOCOL_FEATURES.historyUndoReads).toBe("history:undo_reads");
    const { open } = await setup();
    const first = await open(agent, "pat");
    const rev = await saved(first, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 410 });
    first.close();
    const fresh = await open(agent, "pat");
    expect(fresh.undoHistoryAvailable()).toBe(true);
    const read = await fresh.undoHistory(rev);
    expect(read.ok && read.changesets.map((cs) => cs.revision)).toEqual([rev]);
    expect(read.ok && read.changesets[0]?.actor.id).toBe(agent.id);
    expect(await fresh.undoHistory(rev + 5)).toEqual({ ok: false, reason: expect.stringMatching(/isn't saved on this model yet/) });
    fresh.close();
  });

  it("undoes the agent's own saved revision from a fresh session, restoring a deleted element with its original id", async () => {
    const { open, sequencer } = await setup();
    const person = await open(pat, "pat");
    const before = (await sequencer.head()).elements["sd-2"];
    const run = await open(agent, "pat");
    const deletedAt = await saved(run, { type: "delete_elements", ids: ["sd-2"], policy: "disconnect" });
    run.close();
    expect((await sequencer.head()).elements["sd-2"]).toBeUndefined();
    const fresh = await open(agent, "pat");
    const undone = await fresh.edit({ type: "undo", revision: deletedAt }, { idempotencyKey: k() });
    expect(undone).toMatchObject({ status: "saved", revision: deletedAt + 1, changedIds: expect.arrayContaining(["sd-2"]) });
    expect((await sequencer.head()).elements["sd-2"]).toMatchObject({ id: "sd-2", kind: before?.kind });
    fresh.close();
    person.close();
  });

  it("refuses another person's revision and a revision someone changed since, with the kernel's words", async () => {
    const { open } = await setup();
    const person = await open(pat, "pat");
    const patRev = await saved(person, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 380 });
    const run = await open(agent, "pat");
    const agentRev = await saved(run, { type: "set_terminal_cfm", terminalId: "sd-2", cfm: 390 });
    run.close();
    await saved(person, { type: "set_terminal_cfm", terminalId: "sd-2", cfm: 395 });
    const fresh = await open(agent, "pat");
    expect(await fresh.edit({ type: "undo", revision: patRev }, { idempotencyKey: k() })).toMatchObject({
      status: "refused", code: "undo_refused", message: expect.stringMatching(/You can only undo your own changes; Pat made revision/),
    });
    expect(await fresh.edit({ type: "undo", revision: agentRev }, { idempotencyKey: k() })).toMatchObject({
      status: "refused", code: "undo_refused", message: expect.stringMatching(/Pat changed this since .*undo would overwrite their work/),
    });
    fresh.close();
    person.close();
  });

  it("is served on Main by a hub with no branch service too, from its own sequencer", async () => {
    const { open, sequencer } = await setup(false);
    const run = await open(agent, "pat");
    const rev = await saved(run, { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 405 });
    run.close();
    const fresh = await open(agent, "pat");
    expect(fresh.undoHistoryAvailable()).toBe(true);
    expect(fresh.branchesAvailable()).toBe(false);
    expect(await fresh.undoHistory(rev)).toMatchObject({ ok: true, changesets: [{ revision: rev }] });
    expect(await fresh.undoHistory(rev + 1)).toEqual({ ok: false, reason: expect.stringMatching(/isn't saved on this model yet/) });
    expect(await fresh.edit({ type: "undo", revision: rev }, { idempotencyKey: k() })).toMatchObject({ status: "saved", revision: rev + 1 });
    expect((await sequencer.head()).revision).toBe(rev + 1);
    fresh.close();
  });
});

describe("undo_history on a branch reads only that branch (#1335)", () => {
  const onBranch: BranchRef = { branchId: "opt", modelId: "m-1~opt", baseModelId: "m-1", baseRevision: 4, name: "Option", createdBy: "pat", createdAt: "2026-12-01T00:00:00Z", state: "open" };
  const asked: Array<[number, number]> = [];
  const history: HistoryReader = {
    headRevision: async () => 8,
    elementsAt: async () => ({}),
    changesBetween: async (from, to) => {
      asked.push([from, to]);
      return Array.from({ length: to - from }, (_, i) => ({ revision: from + 1 + i }) as never);
    },
  };
  const service = new BranchService({ modelId: onBranch.modelId, registry: new InMemoryBranchRegistry(), history, branch: onBranch });
  const who = { actorId: "pat", canWrite: true };

  it("reads the branch's own history from the revision to the head", async () => {
    const answer = await service.handle({ type: "undo_history", requestId: "u1", revision: 6 }, who);
    expect(answer).toMatchObject({ type: "undo_history_result", requestId: "u1" });
    expect(answer.type === "undo_history_result" && answer.changesets.map((cs) => cs.revision)).toEqual([6, 7, 8]);
    expect(asked).toContainEqual([5, 8]);
  });

  it("refuses a Main revision from before the branch started", async () => {
    expect(await service.handle({ type: "undo_history", requestId: "u2", revision: 3 }, who)).toEqual({
      type: "request_refused", requestId: "u2", reason: expect.stringMatching(/saved on Main before this branch started \(Rev 4\); undo it on Main instead/),
    });
  });

  it("stops at the head the caller can see and at the read limit", async () => {
    const pending = await service.handle({ type: "undo_history", requestId: "u3", revision: 6 }, who, () => 6);
    expect(pending.type === "undo_history_result" && pending.changesets.map((cs) => cs.revision)).toEqual([6]);
    const deep: HistoryReader = { ...history, headRevision: async () => 4 + UNDO_HISTORY_MAX_CHANGESETS + 1 };
    const far = new BranchService({ modelId: onBranch.modelId, registry: new InMemoryBranchRegistry(), history: deep, branch: onBranch });
    expect(await far.handle({ type: "undo_history", requestId: "u4", revision: 5 }, who)).toEqual({
      type: "request_refused", requestId: "u4", reason: expect.stringMatching(/saves back on this branch; an undo reads at most the last 300/),
    });
  });
});
