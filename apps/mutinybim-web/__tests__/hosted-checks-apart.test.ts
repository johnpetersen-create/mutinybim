/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { mergeProposalChecks, type ProposalCheckRunner } from "@permitzip/bim-lint";
import { proposalChecksApart, RenderJobError, ShortOfMemoryError } from "@permitzip/bim-mcp";
import type { PullRequestAction, PullRequestResult } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { CHECKS_RETRY_MS, hostedChecks, SHORT_RETRY_MS } from "../src/hosted-checks";
import { mergeRequest } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

/**
 * The hosted app hands a branch's checks to a process apart. Whatever happens
 * to it, a branch whose checks didn't finish never reads as checked.
 */
const here: ProposalCheckRunner = async (model, { changedIds, ...options }) => mergeProposalChecks(model, changedIds, options);
const model = { modelId: "m-sample", revision: 3, elements: {}, connections: [], settings: {} } as unknown as ModelState;

describe("checks that could not finish", () => {
  let logged: jest.SpyInstance;
  beforeEach(() => { logged = jest.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => logged.mockRestore());

  test("are never a pass, aren't started again at every read, and are tried again later", async () => {
    let now = 0;
    const run = jest.fn<ReturnType<ProposalCheckRunner>, Parameters<ProposalCheckRunner>>()
      .mockRejectedValueOnce(new RenderJobError("Checking the branch ran out of memory and was stopped."))
      .mockImplementation(here);
    const checks = hostedChecks(run, () => now);
    const first = await checks.run(model, { changedIds: ["a"] });
    expect(first).toMatchObject({ complete: false, revision: 3, checks: { clash: { ran: false }, validation: { ran: false }, sheet: { ran: false } } });
    expect(first.words).toBe("The checks could not finish. Checking the branch ran out of memory and was stopped. To check the branch again, wait 5 minutes. " +
      "Then choose Recheck revisions, or Submit current revisions for review, on the pull request, or run the proposal again.");
    now = CHECKS_RETRY_MS - 1;
    expect(await checks.run(model, { changedIds: ["a"] })).toBe(first);
    expect(run).toHaveBeenCalledTimes(1);
    // Another set of changes, a new branch head, or the time passed: they run again.
    expect((await checks.run({ ...model }, { changedIds: ["a"] })).complete).toBe(true);
    now = CHECKS_RETRY_MS;
    expect((await checks.run(model, { changedIds: ["a"] })).complete).toBe(true);
    expect(run).toHaveBeenCalledTimes(3);
  });

  test("say to try again when the machine was short of memory, and can a minute later", async () => {
    let now = 0;
    const run = jest.fn<ReturnType<ProposalCheckRunner>, Parameters<ProposalCheckRunner>>()
      .mockRejectedValueOnce(new ShortOfMemoryError("The server is short of memory, so it couldn't check the branch."))
      .mockImplementation(here);
    const checks = hostedChecks(run, () => now);
    const refused = await checks.run(model, { changedIds: ["a"] });
    expect(refused).toMatchObject({ complete: false, total: 0, checks: { clash: { ran: false }, validation: { ran: false }, sheet: { ran: false } } });
    expect(refused.words).toMatch(/^The checks could not finish\. The server is short of memory, so it couldn't check the branch\. To check the branch again, wait 1 minute\. Then choose Recheck revisions/);
    now = SHORT_RETRY_MS;
    expect((await checks.run(model, { changedIds: ["a"] })).complete).toBe(true);
  });

  test("never put another error's words in the log or the answer", async () => {
    const checks = hostedChecks(async () => { throw new Error("Room 12 of a made-up clinic"); });
    const answer = await checks.run(model, { changedIds: ["a"] });
    expect(answer.complete).toBe(false);
    expect(JSON.stringify([answer, logged.mock.calls])).not.toContain("clinic");
  });
});

test("a branch is checked once for everyone waiting, blocks a merge until checks finish, and a restart saves nothing", async () => {
  const logged = jest.spyOn(console, "error").mockImplementation(() => {});
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-checks-apart-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-checks-apart";
  let act: ProposalCheckRunner = here;
  const run = jest.fn<ReturnType<ProposalCheckRunner>, Parameters<ProposalCheckRunner>>((...args) => act(...args));
  let now = 0;
  const checks = hostedChecks(run, () => now);
  const store = new ModelStore(dir, undefined, undefined, db, true, checks);
  try {
    const userId = randomUUID(), tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName: "Robin", email: "robin@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    await db.createModel({ id: projectId, ownerId: userId, name: "Sample Hall" });
    await store.create(projectId, "blank");
    const host = await store.host(projectId);
    const book = (await store.mergesFor(projectId))!;
    const branch = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: userId, name: "Study" });
    const edit = async (command: Command) => {
      const { sequencer } = (await host.open(branch.modelId))!;
      const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor: { id: userId, kind: "human", name: "Robin" }, baseRevision: (await sequencer.head()).revision, command });
      expect(outcome.status).toBe("committed");
      return (await sequencer.head()).revision;
    };
    const send = async (request: PullRequestAction): Promise<PullRequestResult> => {
      const result = await book.handle({ userId, tokenHash }, mergeRequest.parse({ projectId, request }).request);
      if (!("pulls" in result)) throw new Error("Unexpected action result");
      return result;
    };
    const agent = { userId, actorId: `agent:${userId}:run`, actorName: "Assistant", mayComment: false, current: async () => true };

    // Two ask the same: one run, and the same findings as this process gives.
    let branchHead = await edit({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 9000 });
    const [one, two] = await Promise.all([book.planForAgent(agent, branch.branchId), book.planForAgent(agent, branch.branchId)]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(one.checks).toEqual(two.checks);
    const [checked, input] = run.mock.calls[0]!;
    expect(one.checks.checks).toEqual((await here(checked, input)).checks);

    // The branch is saved while its checks run: that run is stopped, and the new head is the one checked.
    let started = Promise.withResolvers<void>();
    act = (_model, _input, signal) => new Promise((_resolve, reject) => {
      started.resolve();
      signal!.addEventListener("abort", () => reject(new RenderJobError("The checks were stopped.")));
    });
    branchHead = await edit({ type: "update_level", levelId: "roof", elevationMm: 9100 });
    const moved = book.planForAgent(agent, branch.branchId);
    await started.promise;
    act = here;
    branchHead = await edit({ type: "update_level", levelId: "roof", elevationMm: 9200 });
    expect((await moved).checks).toMatchObject({ revision: branchHead, complete: true });

    const rule = { reviewerIds: [], minimumApprovals: 0, requireResolved: false, blockDirectEdits: false, requireChecks: true };
    await send({ action: "pullRules", rules: { version: 0, defaults: rule, branches: { main: rule } } });
    // The process crashes: the pull request says so, and a target that asks for passing checks refuses the merge.
    act = async () => { throw new RenderJobError("The view renderer stopped early (SIGSEGV)."); };
    branchHead = await edit({ type: "update_level", levelId: "roof", elevationMm: 9300 });
    const pull = (await send({ action: "pullCreate", branchId: branch.branchId, title: "Roof", body: "", draft: false, reviewerIds: [], branchHead, mainHead: 0 })).pull!;
    expect(pull.checks).toMatchObject({ complete: false, checks: { sheet: { ran: false } } });
    expect(pull.checks!.words).toContain("could not finish");
    expect(pull.canMerge).toBe(false);
    expect(pull.blockers.join(" ")).toMatch(/checks/i);

    // Nothing checks an unchanged pull request again by itself, so its words send the person to the button.
    // Asked too early, the same answer still holds.
    const byHand = /To check the branch again, wait 5 minutes\. Then choose Recheck revisions/;
    const live = async () => (await send({ action: "pullGet", id: pull.id, live: true })).pull!;
    const refresh = async () => (await send({ action: "pullTransition", event: "refresh", id: pull.id, version: (await live()).version })).pull!;
    act = here;
    const runs = run.mock.calls.length;
    now = CHECKS_RETRY_MS - 1;
    const early = await refresh();
    expect(early).toMatchObject({ canMerge: false, checks: { complete: false, words: expect.stringMatching(byHand) } });
    expect(early.blockers.join(" ")).toMatch(/checks/i);
    now = CHECKS_RETRY_MS;
    const read = await live();
    expect(read).toMatchObject({ canMerge: false, checks: { complete: false, words: expect.stringMatching(byHand) } });
    expect(read.checks!.words).not.toMatch(/tries again|automatic/i);
    expect(run).toHaveBeenCalledTimes(runs);
    const rechecked = await refresh();
    // Only the approval is left, which no check gives.
    expect(rechecked).toMatchObject({ blockers: ["The model owner must approve the changes."], checks: { complete: true, revision: branchHead } });
    expect(run).toHaveBeenCalledTimes(runs + 1);

    // A machine short of memory blocks the merge too, without starting a process.
    act = (model, input, signal) => proposalChecksApart(model, input, signal, () => 2_000);
    await edit({ type: "update_level", levelId: "roof", elevationMm: 9350 });
    const short = await refresh();
    expect(short).toMatchObject({ canMerge: false, checks: { complete: false, words: expect.stringMatching(/short of memory.*wait 1 minute\. Then choose Recheck revisions/) } });
    expect(short.blockers.join(" ")).toMatch(/checks/i);

    // An assistant can ask again too, after the same wait, and that resets no approval.
    const approved = (await send({ action: "pullReview", id: pull.id, version: short.version, decision: "approved" })).pull!;
    expect(approved.blockers).toEqual(["Checks must pass on the latest branch revision."]);
    act = here;
    expect((await book.planForAgent(agent, branch.branchId)).checks.complete).toBe(false);
    now += SHORT_RETRY_MS;
    const plan = await book.planForAgent(agent, branch.branchId);
    expect(plan).toMatchObject({ refreshes: pull.id, checks: { complete: true } });
    expect(await book.proposeForAgent(agent, plan.pin)).toMatchObject({ refreshed: true });
    expect(await live()).toMatchObject({ canMerge: true, blockers: [], checks: { complete: true } });
    await expect(book.planForAgent(agent, branch.branchId)).rejects.toMatchObject({ status: 409, message: "This pull request already has the latest revisions." });

    // The server goes down mid-run: whoever waits is told, and nothing is recorded.
    started = Promise.withResolvers<void>();
    act = (_model, _input, signal) => new Promise((_resolve, reject) => {
      started.resolve();
      signal!.addEventListener("abort", () => reject(new RenderJobError("The checks were stopped.")));
    });
    await edit({ type: "update_level", levelId: "roof", elevationMm: 9400 });
    const before = (await send({ action: "pullGet", id: pull.id })).pull!;
    const waiting = book.planForAgent(agent, branch.branchId);
    const refused = expect(waiting).rejects.toMatchObject({ status: 503, message: expect.stringContaining("restarting") });
    await started.promise;
    checks.stop();
    await refused;
    await expect(book.planForAgent(agent, branch.branchId)).rejects.toMatchObject({ status: 503 });
    expect((await send({ action: "pullGet", id: pull.id })).pull).toEqual(before);
  } finally {
    logged.mockRestore();
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
