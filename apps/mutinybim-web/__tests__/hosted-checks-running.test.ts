/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command } from "@permitzip/bim-kernel";
import { mergeProposalChecks, unfinishedProposalChecks, type ProposalCheckRunner } from "@permitzip/bim-lint";
import type { PullRequestAction, PullRequestResult } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeRequest } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

/**
 * The checks of a branch that brings a whole building take minutes. A browser
 * is answered in time without them and told that they are still running, the
 * checks go on and run once, and nobody else's review waits for them.
 */
const ANSWER_MS = 300;

async function project() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-checks-running-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-checks-running";
  /** Checks that end when `release` is called, one gate for each run. */
  const gates: { readonly revision: number; readonly release: (finished?: boolean) => void }[] = [];
  let open = true;
  const run: ProposalCheckRunner = (model, { changedIds, ...options }, signal) => new Promise((resolve, reject) => {
    const release = (finished = true) => resolve(finished ? mergeProposalChecks(model, changedIds, options) : unfinishedProposalChecks(model, "The process that runs them failed."));
    signal?.addEventListener("abort", () => reject(signal.reason));
    gates.push({ revision: model.revision, release });
    if (open) release();
  });
  const store = new ModelStore(dir, undefined, undefined, db, true, { run, answerMs: ANSWER_MS });
  const userId = randomUUID(), tokenHash = randomUUID();
  await db.createUser({ id: userId, displayName: "Robin", email: "robin@example.test", passwordHash: null });
  await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
  await db.createModel({ id: projectId, ownerId: userId, name: "Sample Hall" });
  await store.create(projectId, "blank");
  const host = await store.host(projectId);
  const book = (await store.mergesFor(projectId))!;
  const edit = async (modelId: string, command: Command) => {
    const { sequencer } = (await host.open(modelId))!;
    const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor: { id: userId, kind: "human", name: "Robin" }, baseRevision: (await sequencer.head()).revision, command });
    expect(outcome.status).toBe("committed");
    return (await sequencer.head()).revision;
  };
  const send = async (request: PullRequestAction): Promise<PullRequestResult> => {
    const result = await book.handle({ userId, tokenHash }, mergeRequest.parse({ projectId, request }).request);
    if (!("pulls" in result)) throw new Error("Unexpected action result");
    return result;
  };
  const branch = async (name: string) => {
    const made = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: userId, name });
    const branchHead = await edit(made.modelId, { type: "create_level", levelId: name.toLowerCase(), name, elevationMm: 9000 });
    const pull = (await send({ action: "pullCreate", branchId: made.branchId, title: name, body: "", draft: false, reviewerIds: [], branchHead, mainHead: 0 })).pull!;
    return { ...made, pullId: pull.id, move: (mm: number) => edit(made.modelId, { type: "update_level", levelId: name.toLowerCase(), elevationMm: mm }) };
  };
  return {
    db, book, gates, send, branch, hold: () => { open = false; },
    editMain: () => edit(projectId, { type: "create_level", levelId: "main", name: "Main", elevationMm: 6000 }),
    read: async (id: string) => (await send({ action: "pullGet", id, live: true })).pull!,
    agent: { userId, actorId: `agent:${userId}:run`, actorName: "Assistant", mayComment: false, current: async () => true },
    async close() {
      for (const gate of gates) gate.release();
      await store.flush();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
const until = async (ready: () => boolean) => { while (!ready()) await new Promise((next) => setTimeout(next, 5)); };

test("a page is answered in time while checks run, the checks run once, and other reviews don't wait", async () => {
  const p = await project();
  try {
    const slow = await p.branch("Annex"), other = await p.branch("Study");
    p.hold();
    const head = await slow.move(9100);
    const runs = p.gates.length;
    const sides = jest.spyOn(p.book["sessions"].get(slow.modelId)!, "sides");

    // Three ask at once. Another branch's request and the list answer long before any of them.
    const asked = performance.now();
    const waiting = [p.read(slow.pullId), p.read(slow.pullId), p.read(slow.pullId)];
    await until(() => p.gates.length === runs + 1);
    expect((await p.send({ action: "pullGet", id: other.pullId })).pull).toMatchObject({ id: other.pullId, checks: { complete: true } });
    expect((await p.send({ action: "pullList" })).pulls).toHaveLength(2);
    expect(performance.now() - asked).toBeLessThan(ANSWER_MS);
    for (const row of await Promise.all(waiting)) {
      expect(row).toMatchObject({ branchHead: head, checks: null, checksRunning: true, canMerge: false, canReview: false });
    }
    expect(sides).toHaveBeenCalledTimes(1);

    // What needs the checks says so and saves nothing.
    const version = (await p.send({ action: "pullGet", id: slow.pullId })).pull!.version;
    await expect(p.send({ action: "pullTransition", id: slow.pullId, version, event: "refresh" })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("still running") });
    expect((await p.send({ action: "pullGet", id: slow.pullId })).pull!.version).toBe(version);
    expect(p.gates).toHaveLength(runs + 1);

    // They end: the next read has them, from that same run.
    p.gates.at(-1)!.release();
    const row = await p.read(slow.pullId);
    expect(row.checks).toMatchObject({ revision: head, complete: true });
    expect(row).not.toHaveProperty("checksRunning");
    expect(p.gates).toHaveLength(runs + 1);
  } finally { await p.close(); }
}, 60_000);

test("a live assistant read reuses its comparison across a check wait but never a grant or a moved head", async () => {
  const p = await project();
  try {
    const branch = await p.branch("Annex");
    const head = await branch.move(9100);
    const sides = jest.spyOn(p.book["sessions"].get(branch.modelId)!, "sides");
    const access = jest.spyOn(p.db, "accessTo");
    const request = { action: "pullGet", id: branch.pullId, live: true };
    const get = () => p.book.forAgent(p.agent, request);
    p.hold();
    const runs = p.gates.length;
    const reading = get();
    await until(() => p.gates.length === runs + 1);
    p.gates.at(-1)!.release();
    expect((await reading).pull).toMatchObject({ branchHead: head, mainHead: 0, checks: { revision: head, complete: true } });
    expect(sides).toHaveBeenCalledTimes(1);
    // Admission, admission after the wait and the final access check. No
    // extra access reads for blockers on the obsolete submission.
    expect(access).toHaveBeenCalledTimes(3);
    await expect(p.book.forAgent({ ...p.agent, current: async () => false }, request)).rejects.toMatchObject({ status: 404 });
    const mainHead = await p.editMain();
    expect((await get()).pull).toMatchObject({ mainHead, branchHead: head, submitted: { mainHead: 0 } });
    expect(sides).toHaveBeenCalledTimes(2);
    const changed = await branch.move(9200);
    const next = get();
    await until(() => p.gates.at(-1)?.revision === changed);
    p.gates.at(-1)!.release();
    expect((await next).pull).toMatchObject({ branchHead: changed, mainHead, checks: { revision: changed, complete: true } });
    expect(sides).toHaveBeenCalledTimes(3);
  } finally { await p.close(); }
}, 60_000);

test("a save on the branch starts new checks, and checks that didn't finish are never kept as a pass", async () => {
  const p = await project();
  try {
    const { pullId, branchId, move } = await p.branch("Annex");
    p.hold();
    await move(9100);
    // An assistant waits for the answer, however long that is.
    const plan = p.book.planForAgent(p.agent, branchId);
    const runs = p.gates.length;
    await until(() => p.gates.length > runs);
    await new Promise((later) => setTimeout(later, ANSWER_MS * 1.5));
    const head = await move(9200);
    await until(() => p.gates.at(-1)!.revision === head);
    p.gates.at(-1)!.release(false);
    expect(await plan).toMatchObject({ pin: { branchHead: head }, checks: { revision: head, complete: false } });

    // Nothing was kept: the next question runs them again, and this time they finish.
    const again = p.gates.length;
    const row = p.read(pullId);
    await until(() => p.gates.length === again + 1);
    p.gates.at(-1)!.release();
    expect((await row).checks).toMatchObject({ revision: head, complete: true });
  } finally { await p.close(); }
}, 60_000);
