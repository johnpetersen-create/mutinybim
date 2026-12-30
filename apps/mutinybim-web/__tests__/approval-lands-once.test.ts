/**
 * @jest-environment node
 *
 * An approved change is applied exactly once, or its page says it wasn't confirmed. The account database can be
 * across a network, so the assistant's wait can end, the person can press again and the app can stop while one of
 * its answers is on the way. These tests hold that answer back.
 */
import type { ApprovalStanding } from "../src/approval-plan";
import { ApprovalBook, APPROVAL_KEEP_MS, type PendingApproval } from "../src/assistant-approvals";
import { openDb, type Db } from "../src/db";

const person = "synthetic-reviewer";
const change = { command: { type: "create_level" }, idempotencyKey: "edit-example" };
const ask = { userId: person, clientName: "Example assistant", modelId: "example", modelName: "Example model", summary: "Add a level", details: [] };
const edit = { ...ask, kind: "edit" as const, key: null, landing: change };
const script = { ...ask, kind: "retry" as const, key: "checked-output" };
const WAIT_MS = 50_000;

let db: Db;
let landed: unknown[];

function open(land = async () => ({ applied: true, words: "Approved and applied (model revision 2)." })): ApprovalBook {
  const book = new ApprovalBook(db, async () => true);
  book.setLander(async (item: PendingApproval) => {
    landed.push(item.landing);
    return land();
  });
  return book;
}

/** Holds the next call's reply (`before`: the call itself) until `release`. */
function hold(name: "assistantApproval" | "updateAssistantApproval" | "saveAssistantApproval", before = false) {
  const reached = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  const real = (db[name] as (...args: unknown[]) => Promise<unknown>).bind(db);
  jest.spyOn(db, name).mockImplementationOnce((async (...args: unknown[]) => {
    const reply = before ? undefined : await real(...args);
    reached.resolve();
    await go.promise;
    return before ? real(...args) : reply;
  }) as never);
  return { reached: reached.promise, release: go.resolve };
}

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate"] });
  jest.spyOn(console, "error").mockImplementation(() => {});
  landed = [];
  db = openDb(":memory:");
  await db.createUser({ id: person, email: "reviewer@example.test", displayName: "Synthetic reviewer", passwordHash: null });
});

afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  await db.close();
});

test.each([
  ["read", "assistantApproval", false],
  ["about to be recorded", "updateAssistantApproval", true],
  ["recorded", "updateAssistantApproval", false],
] as const)("a change is applied once when the call stops waiting while its approval is being %s", async (_when, name, before) => {
  const book = open();
  const item = await book.create(edit);
  const call = book.wait(item, WAIT_MS, () => {});
  const held = hold(name, before);
  const answer = book.answer(person, item.id, true);
  await held.reached;
  await jest.advanceTimersByTimeAsync(WAIT_MS);
  expect(await call).toBe("timeout");
  held.release();
  expect(await answer).toMatchObject({ state: "landed" });
  expect(landed).toEqual([change]);
  expect(await book.get(person, item.id)).toMatchObject({ state: "landed", outcome: "Approved and applied (model revision 2)." });
});

test("a waiting call that hears the approval applies the change itself, and the page says how it ended", async () => {
  const book = open();
  const item = await book.create(edit);
  const call = book.wait(item, WAIT_MS, () => {});
  await book.answer(person, item.id, true);
  expect(await call).toBe("approved");
  expect(landed).toEqual([]);
  expect(await book.get(person, item.id)).toMatchObject({ state: "approved", outcome: "Approved. Applying it now." });
  await book.settle(person, item.id, true, "Approved and applied by your assistant.");
  expect(await book.get(person, item.id)).toMatchObject({ state: "landed", outcome: "Approved and applied by your assistant." });
});

test("pressing Approve twice applies the change once", async () => {
  const book = open();
  const item = await book.create(edit);
  const held = hold("updateAssistantApproval");
  const presses = [book.answer(person, item.id, true), book.answer(person, item.id, true)];
  await held.reached;
  held.release();
  expect(await Promise.all(presses)).toMatchObject([{ state: "landed" }, { state: "landed" }]);
  expect(landed).toHaveLength(1);
});

test("whoever else listens hears a no at once, and a yes only when it was applied from here", async () => {
  const heard: unknown[] = [];
  for (const applied of [true, false]) {
    const book = open(async () => ({ applied, words: "" }));
    book.setAnswered((item, saved) => heard.push([item.id, saved]));
    const no = await book.create(script);
    await book.answer(person, no.id, false);
    await book.answer(person, no.id, false);
    const yes = await book.create(edit);
    await book.answer(person, yes.id, true);
    expect(heard.splice(0)).toEqual([[no.id, false], ...(applied ? [[yes.id, true]] : [])]);
  }
});

test("a decline recorded as the call stops waiting applies nothing", async () => {
  const book = open();
  const item = await book.create(edit);
  const call = book.wait(item, WAIT_MS, () => {});
  const held = hold("updateAssistantApproval");
  const answer = book.answer(person, item.id, false);
  await held.reached;
  await jest.advanceTimersByTimeAsync(WAIT_MS);
  expect(await call).toBe("timeout");
  held.release();
  await answer;
  expect(await book.answer(person, item.id, true)).toMatchObject({ state: "declined" });
  expect(landed).toEqual([]);
});

test("the first of two answers counts, and the second is told which one that was", async () => {
  const book = open();
  for (const [first, state] of [[true, "approved"], [false, "declined"]] as const) {
    const { id } = await book.create(script);
    expect(await book.answer(person, id, first)).toMatchObject({ state });
    expect(await book.answer(person, id, !first)).toMatchObject({ state });
    expect(await book.get(person, id)).toMatchObject({ state });
  }
});

test("a change the model refuses is shown as not applied", async () => {
  const book = open(async () => { throw new Error("the level is locked"); });
  const item = await book.create(edit);
  await book.answer(person, item.id, true);
  const shown = await book.get(person, item.id);
  expect(shown?.state).toBe("failed");
  expect(shown?.outcome).toContain("couldn't be applied: the level is locked");
});

test("an applied change is still shown as applied when the database is away as it ends", async () => {
  const book = open();
  const item = await book.create(edit);
  jest.spyOn(db, "saveAssistantApproval").mockRejectedValueOnce(new Error("the account database did not answer"));
  await book.answer(person, item.id, true);
  expect(await book.get(person, item.id)).toMatchObject({ state: "approved", outcome: "Approved. Applying it now." });
  await jest.advanceTimersByTimeAsync(5_000);
  expect(await book.get(person, item.id)).toMatchObject({ state: "landed" });
  expect(landed).toHaveLength(1);
});

test("a change the app was applying when it stopped is shown as unconfirmed, not as being applied", async () => {
  const stopped = open(() => new Promise(() => {}));
  const item = await stopped.create(edit);
  const landing = stopped.answer(person, item.id, true);
  void landing;
  while (landed.length === 0) await new Promise((r) => setImmediate(r));
  const restarted = open();
  const shown = await restarted.get(person, item.id);
  expect(shown?.outcome).toContain("interrupted before it could confirm the change");
  expect(await restarted.answer(person, item.id, true)).toMatchObject({ state: "approved" });
  expect(landed).toHaveLength(1);
});

test("an applied change is shown as unconfirmed when the database never takes how it ended", async () => {
  const book = open();
  const item = await book.create(edit);
  const save = jest.spyOn(db, "saveAssistantApproval").mockRejectedValue(new Error("the account database did not answer"));
  await book.answer(person, item.id, true);
  await jest.advanceTimersByTimeAsync(10 * 60_000);
  const shown = await book.get(person, item.id);
  expect(shown?.outcome).toContain("interrupted before it could confirm the change");
  const tries = save.mock.calls.length;
  await jest.advanceTimersByTimeAsync(10 * 60_000);
  expect(save).toHaveBeenCalledTimes(tries);
  expect(landed).toHaveLength(1);
});

test("an approval whose end was never saved can't be used again", async () => {
  // Another request with a plan makes every reading wait for its access check.
  const plan = { format: "script-plan/v1", recipientGrant: "synthetic-grant", baseRevision: 7, plan: { omitted: 0, panels: [{ level: "Level 1", before: "M10.00 10.00L20.00 20.00", after: "", unchanged: "" }] } };
  const access = Promise.withResolvers<boolean>();
  const book = new ApprovalBook(db, () => access.promise);
  const planned = await book.create({ ...script, key: "another-output" });
  const item = await book.create(script);
  const call = book.wait(item, WAIT_MS, () => {});
  await book.answer(person, item.id, true);
  expect(await call).toBe("approved");
  jest.spyOn(db, "saveAssistantApproval").mockRejectedValue(new Error("the account database did not answer"));
  await book.settle(person, item.id, true, "Approved and applied by your assistant.");
  await db.updateAssistantApproval({ ...(await db.assistantApproval(planned.id))!, landing: plan }, "waiting");
  // Read while it is still being applied, by a retry that goes on after the last try to save its end.
  const again = book.takeApprovedRetry(person, script.key, true);
  await jest.advanceTimersByTimeAsync(2 * 60_000);
  access.resolve(true);
  expect(await again).toBeNull();
  expect(await book.takeApprovedRetry(person, script.key, true)).toBeNull();
  expect((await book.get(person, item.id))?.outcome).toContain("interrupted before it could confirm the change");
});

test("an approval heard by a call that began waiting as it was recorded can't be used again", async () => {
  const book = open();
  const item = await book.create(script);
  const held = hold("updateAssistantApproval");
  const answer = book.answer(person, item.id, true);
  await held.reached;
  const call = book.wait(item, WAIT_MS, () => {});
  held.release();
  await answer;
  expect(await call).toBe("approved");
  jest.spyOn(db, "saveAssistantApproval").mockRejectedValue(new Error("the account database did not answer"));
  await book.settle(person, item.id, true, "Approved and applied by your assistant.");
  await jest.advanceTimersByTimeAsync(2 * 60_000);
  expect((await book.get(person, item.id))?.outcome).toContain("interrupted before it could confirm the change");
  expect(await book.takeApprovedRetry(person, script.key, true)).toBeNull();
  // Nor after a restart.
  expect(await open().takeApprovedRetry(person, script.key, true)).toBeNull();
});

test("a script the app was applying when it stopped can't use the same approval again", async () => {
  const stopped = open();
  const item = await stopped.create(script);
  await stopped.answer(person, item.id, true);
  expect(await stopped.takeApprovedRetry(person, script.key, true)).toMatchObject({ id: item.id });
  const restarted = open();
  expect(await restarted.takeApprovedRetry(person, script.key, true)).toBeNull();
  expect((await restarted.get(person, item.id))?.outcome).toContain("interrupted before it could confirm the change");
});

test("an earlier call that stops waiting doesn't take the answer away from a later one", async () => {
  const book = open();
  const item = await book.create(script);
  const first = book.wait(item, WAIT_MS, () => {});
  await jest.advanceTimersByTimeAsync(WAIT_MS / 2);
  const second = book.wait(item, WAIT_MS, () => {});
  await jest.advanceTimersByTimeAsync(WAIT_MS / 2);
  expect(await first).toBe("timeout");
  await book.answer(person, item.id, true);
  expect(await second).toBe("approved");
});

test("a script approved as its call stops waiting can be sent again, once", async () => {
  const book = open();
  const item = await book.create(script);
  const call = book.wait(item, WAIT_MS, () => {});
  const held = hold("updateAssistantApproval");
  const answer = book.answer(person, item.id, true);
  await held.reached;
  await jest.advanceTimersByTimeAsync(WAIT_MS);
  expect(await call).toBe("timeout");
  held.release();
  expect(await answer).toMatchObject({ outcome: expect.stringContaining("send it again") as string });
  expect(await book.takeApprovedRetry(person, script.key, true)).toMatchObject({ id: item.id });
  expect(await book.takeApprovedRetry(person, script.key, true)).toBeNull();
});

test.each([
  ["its approval", "updateAssistantApproval"],
  ["how it ended", "saveAssistantApproval"],
] as const)("a script sent again while the database is still saving %s is not applied twice", async (_what, name) => {
  const book = open();
  const item = await book.create(script);
  const call = book.wait(item, WAIT_MS, () => {});
  let held = name === "updateAssistantApproval" ? hold(name) : null;
  const answer = book.answer(person, item.id, true);
  let again: PendingApproval | null | undefined;
  if (held) {
    await held.reached;
    again = await book.takeApprovedRetry(person, script.key);
    held.release();
  }
  await answer;
  expect(await call).toBe("approved");
  if (!held) held = hold(name, true);
  const settled = book.settle(person, item.id, true, "Approved and applied by your assistant.");
  if (again === undefined) {
    await held.reached;
    again = await book.takeApprovedRetry(person, script.key);
    held.release();
  }
  await settled;
  expect(again).toBeNull();
  expect(await book.takeApprovedRetry(person, script.key)).toBeNull();
});

test("a script sent again on an old reading of its approval is not applied twice", async () => {
  const book = open();
  const item = await book.create(script);
  await book.answer(person, item.id, true);
  const rows = await db.assistantApprovalsOf(person);
  expect(await book.takeApprovedRetry(person, script.key, true)).toMatchObject({ id: item.id });
  await book.settle(person, item.id, true, "Approved and applied by your assistant.");
  jest.spyOn(db, "assistantApprovalsOf").mockResolvedValueOnce(rows);
  expect(await book.takeApprovedRetry(person, script.key, true)).toBeNull();
});

test("two app processes can claim a checked retry only once while it is applying", async () => {
  const first = open();
  const second = open();
  const item = await first.create(script);
  await first.answer(person, item.id, true);
  const claims = await Promise.all([first, second].map((book) => book.takeApprovedRetry(person, script.key, true)));
  expect(claims.filter(Boolean)).toMatchObject([{ id: item.id }]);
});

test("an unconfirmed change cannot reuse its approval after a restart", async () => {
  const book = open();
  const item = await book.create(script);
  await book.answer(person, item.id, true);
  expect(await book.takeApprovedRetry(person, script.key, true)).toMatchObject({ id: item.id });
  await book.settle(person, item.id, false, "Check whether the host saved it.", true);
  expect(await open().takeApprovedRetry(person, script.key, true)).toBeNull();
});

test("a waiting call stops when its request can never be approved again, and not on one unproven look", async () => {
  const later = { state: "rebased", onto: 3, later: 1 } as const;
  const looks: (ApprovalStanding | Error)[] = [{ state: "current" }, { state: "stale" }, new Error("The model couldn't be read."), later, { state: "stale" }, later];
  let last: ApprovalStanding = { state: "current" };
  const book = new ApprovalBook(db, async () => true, async () => {
    const next = looks.shift() ?? last;
    if (next instanceof Error) throw next;
    return next;
  });
  const panel = { level: "Level 1", before: "", after: "M1.00 1.00L2.00 2.00", unchanged: "" };
  const item = await book.create({ ...script, landing: { format: "script-plan/v1", baseRevision: 1, plan: { omitted: 0, panels: [panel] }, touchedIds: ["finish"] } });
  let answer: string | undefined;
  void book.wait(item, 30 * 60_000, () => {}).then((said) => { answer = said; });
  while (looks.length > 0) await jest.advanceTimersByTimeAsync(10_000);
  expect(answer).toBeUndefined();
  last = { state: "conflict", onto: 4, ids: ["finish"] };
  await jest.advanceTimersByTimeAsync(10_000);
  expect(answer).toBe("outdated");
  // The person still sees it, with the reason, until they dismiss it.
  expect(await book.waiting(person)).toMatchObject([{ id: item.id, hasPlan: true, outdated: expect.stringContaining("Nothing was saved") }]);
  expect(await book.answer(person, item.id, false)).toMatchObject({ state: "declined" });
});

const planPanel = { level: "Level 1", before: "", after: "M1.00 1.00L2.00 2.00", unchanged: "" };
const planOf = (over: Readonly<Record<string, unknown>> = {}) => ({ format: "script-plan/v1", baseRevision: 5, plan: { omitted: 0, panels: [planPanel] }, touchedIds: ["finish"], recipientGrant: "connection", work: "same-script", ...over });

test("the approvals page shares one access check per model without reusing it on the next poll", async () => {
  let allowed = true;
  const canReview = jest.fn(async (_user: string, modelId: string) => allowed && modelId === ask.modelId);
  const book = new ApprovalBook(db, canReview);
  const closed = await book.create(script);
  await book.answer(person, closed.id, false);
  jest.advanceTimersByTime(1);
  const first = await book.create({ ...script, landing: planOf() });
  jest.advanceTimersByTime(1);
  const second = await book.create({ ...script, key: "second", landing: planOf() });
  await book.create({ ...script, modelId: "different-branch", landing: planOf() });
  canReview.mockClear();
  const list = jest.spyOn(db, "assistantApprovalsOf");
  const { pending, waiting } = await book.forPage(person);
  expect(pending.map(row => row.id)).toEqual([second.id, first.id, closed.id]);
  expect(list).toHaveBeenCalledTimes(1);
  expect(canReview).toHaveBeenCalledTimes(2);
  expect(waiting.map(row => row.id)).toEqual([first.id, second.id]);
  allowed = false;
  expect(await book.waiting(person)).toEqual([]);
  expect(canReview).toHaveBeenCalledTimes(4);
  expect(list).toHaveBeenLastCalledWith(person, "waiting");
  expect((await db.assistantApprovalsOf(person, "waiting")).some(row => row.id === closed.id)).toBe(false);
});

test("submitting a decision does not wait for a new list of unrelated requests", async () => {
  const book = open();
  const current = await book.create(edit);
  const list = jest.spyOn(db, "assistantApprovalsOf").mockRejectedValue(new Error("Unrelated list unavailable"));
  const changed = jest.fn();
  book.onChange(changed);
  expect(await book.answer(person, current.id, true)).toMatchObject({ state: "landed" });
  expect(landed).toHaveLength(1);
  expect(changed).toHaveBeenCalledWith(person);
  expect(list).not.toHaveBeenCalled();
});

test("saving a script closes its older previews with the revision, and nothing else", async () => {
  const book = open();
  const request = async (key: string, landing: unknown, modelId = ask.modelId) => {
    jest.advanceTimersByTime(1);
    return book.create({ ...script, key, modelId, landing });
  };
  const older = await request("older", planOf());
  const kept = [
    await request("another script", planOf({ work: "another-script" })),
    await request("another connection", planOf({ recipientGrant: "another-connection" })),
    await request("another branch", planOf(), "example~branch"),
    await request("kept by an older version", planOf({ work: undefined })),
  ];
  let answer: string | undefined;
  void book.wait(older, 30 * 60_000, () => {}).then((said) => { answer = said; });
  const newer = await request("newer", planOf({ baseRevision: 6 }));
  kept.push(await request("newest", planOf({ baseRevision: 7 })));

  void book.wait(newer, WAIT_MS, () => {});
  expect(await book.answer(person, newer.id, true)).toMatchObject({ state: "approved" });
  // Approved is not saved: the older one still waits.
  expect(await book.get(person, older.id)).toMatchObject({ state: "waiting" });
  await book.settle(person, newer.id, true, "Approved and applied by your assistant.", undefined, 8);

  expect(await book.get(person, older.id)).toMatchObject({ state: "expired", outcome: "Already saved as Rev 8, from a newer preview of the same script. There is nothing left to approve here." });
  await Promise.resolve();
  expect(answer).toBe("saved");
  for (const item of kept) expect(await book.get(person, item.id)).toMatchObject({ state: "waiting", outcome: null });
  // It can't be answered any more.
  expect(await book.answer(person, older.id, true)).toMatchObject({ state: "expired" });
  expect(await book.takeApprovedRetry(person, "older")).toBeNull();
});

test.each([
  ["refused", false, undefined, 8],
  ["unconfirmed", false, true, 8],
  ["applied without a revision", true, undefined, undefined],
  ["applied as a revision before its preview", true, undefined, 6],
] as const)("an older preview is never called saved when the newer one was %s", async (_, applied, unconfirmed, revision) => {
  const book = open();
  const older = await book.create({ ...script, key: "older", landing: planOf() });
  const newer = await book.create({ ...script, key: "newer", landing: planOf({ baseRevision: 6 }) });
  void book.wait(newer, WAIT_MS, () => {});
  await book.answer(person, newer.id, true);
  await book.settle(person, newer.id, applied, "How it ended.", unconfirmed, revision);
  expect(await book.get(person, older.id)).toMatchObject({ state: "waiting", outcome: null });
});

test("a closed older preview stays hidden from a person who can no longer change the model", async () => {
  let allowed = true;
  const book = new ApprovalBook(db, async () => allowed);
  const older = await book.create({ ...script, key: "older", landing: planOf() });
  const newer = await book.create({ ...script, key: "newer", landing: planOf({ baseRevision: 6 }) });
  void book.wait(newer, WAIT_MS, () => {});
  await book.answer(person, newer.id, true);
  await book.settle(person, newer.id, true, "Approved and applied by your assistant.", undefined, 7);
  expect((await book.of(person)).map((item) => item.id)).toContain(older.id);
  allowed = false;
  expect((await book.of(person)).map((item) => item.id)).not.toContain(older.id);
});

test("detail reads skip maintenance writes but cannot approve a request past its cutoff", async () => {
  const book = open();
  const item = await book.create(edit);
  const sweep = jest.spyOn(db, "expireAssistantApprovals");
  expect((await book.get(person, item.id))?.state).toBe("waiting");
  jest.advanceTimersByTime(APPROVAL_KEEP_MS);
  expect((await book.get(person, item.id))?.state).toBe("waiting");
  expect(sweep).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(await book.answer(person, item.id, true)).toMatchObject({ state: "expired", landing: null });
  expect(landed).toEqual([]);
  expect(sweep).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(APPROVAL_KEEP_MS);
  expect(await book.get(person, item.id)).toBeNull();
});

test("waiting plans share fresh comparisons without a full cache scan per plan", async () => {
  const compare = jest.fn(async (): Promise<ApprovalStanding> => ({ state: "current" }));
  const book = new ApprovalBook(db, async () => true, compare);
  const count = 30;
  for (let i = 0; i < count; i++) await book.create({ ...script, key: String(i), landing: planOf() });
  await book.waiting(person);
  let visited = 0;
  for (const entry of book["standings"].values()) {
    const stamp = entry.at;
    Object.defineProperty(entry, "at", { get: () => { visited++; return stamp; } });
  }
  await book.waiting(person);
  expect(compare).toHaveBeenCalledTimes(count);
  expect(visited).toBeLessThanOrEqual(count);
  jest.advanceTimersByTime(2_001);
  await book.waiting(person);
  expect(compare).toHaveBeenCalledTimes(count * 2);
});
