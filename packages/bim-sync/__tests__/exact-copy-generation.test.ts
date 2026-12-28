/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, planCommit, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, PROTOCOL_FEATURES, SavedInMemoryCommitStore, Sequencer, SyncClient, SyncHub, clientProtocol, serverProtocol, type CommitOutcome } from "../src";
import { attach, avery, jordan, expectAnswer, settle, startHost } from "./support/b8-branch-host";

const empty: ModelState = { modelId: "site-1", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const level = (id: string, elevationMm = 0): Command & { type: "create_level" } => ({ type: "create_level", levelId: id, name: id, elevationMm });
const strong = (id: string, rev: number, generation?: string): Command => ({
  type: "batch_edits", expectedRevision: rev, exactCopy: generation ? { generation } : {}, commands: [level(id)],
});
const token = (client: SyncClient) => {
  const found = client.confirmedCopyGeneration();
  if (!found) throw new Error("Missing exact-copy generation");
  return found;
};

it("requires typed copy identity and revision inside the actual decision, while generic numeric batches and lost ACK replay still work", async () => {
  const store = new InMemoryCommitStore(empty);
  const seq = await Sequencer.start(store);
  const send = (key: string, command: Command, baseRevision = 0) => seq.submit({ actor: avery, command, idempotencyKey: key, baseRevision });
  const first = await seq.headSnapshot();
  expect(first.copyGeneration).toBeDefined();
  const generation = first.copyGeneration!;
  expect(planCommit(empty, [], { actor: avery, idempotencyKey: "direct-unverified", baseRevision: 0, command: strong("direct", 0, generation) })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await send("missing-copy", strong("missing", 0))).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  expect(await send("wrong-copy-1", strong("wrong", 0, globalThis.crypto.randomUUID()))).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  expect(await send("no-revision1", { type: "batch_edits", exactCopy: { generation }, commands: [level("no-revision")] })).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  expect((await store.head()).revision).toBe(0);
  const numeric: Command = { type: "batch_edits", expectedRevision: 0, commands: [level("numeric")] };
  expect(await send("numeric-save", numeric)).toMatchObject({ status: "committed", revision: 1 });
  expect((await seq.headSnapshot()).copyGeneration).toBe(generation);
  expect(await send("wrong-rev-01", strong("old", 0, generation))).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  const saved = strong("fresh", 1, generation);
  expect(await send("fresh-save01", saved, 1)).toMatchObject({ status: "committed", revision: 2 });
  // Delivered command, lost ACK: replay must return the first actual outcome, not recheck its now-old revision.
  expect(await send("fresh-save01", saved, 1)).toMatchObject({ status: "committed", revision: 2 });
  expect((await store.head()).revision).toBe(2);
  // A cold owner deliberately issues a new token, even with the same numerical revision.
  const reopened = new InMemoryCommitStore(await store.head(), await store.changesSince(0));
  const next = await Sequencer.start(reopened);
  expect((await next.headSnapshot()).copyGeneration).not.toBe(generation);
  expect(await next.submit({ actor: avery, command: strong("restart-old", 2, generation), idempotencyKey: "restart-old1", baseRevision: 2 })).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  expect(await next.submit({ actor: avery, command: strong("restart-fresh", 2, (await next.headSnapshot()).copyGeneration), idempotencyKey: "restart-new1", baseRevision: 2 })).toMatchObject({ status: "committed", revision: 3 });
});

it("the saved in-memory replacement changes its copy generation even at the same revision", async () => {
  const store = new SavedInMemoryCommitStore(empty, [], async () => {});
  const seq = await Sequencer.start(store);
  const before = await seq.headSnapshot();
  await seq.serialize(() => store.installSavedBranchState({ ...empty, elements: {} }, []));
  const after = await seq.headSnapshot();
  expect(after.model.revision).toBe(before.model.revision);
  expect(after.copyGeneration).not.toBe(before.copyGeneration);
  expect(await seq.submit({ actor: avery, command: strong("old", 0, before.copyGeneration), idempotencyKey: "saved-old1", baseRevision: 0 })).toMatchObject({ status: "rejected", error: { code: "conflict" } });
  expect(await seq.submit({ actor: avery, command: strong("fresh", 0, after.copyGeneration), idempotencyKey: "saved-new1", baseRevision: 0 })).toMatchObject({ status: "committed", revision: 1 });
});

it.each([false, true])("real hub: parent rebase, changed-number=%s, old packet remains refused; fresh plan saves", async (changedNumber) => {
  const host = await startHost(empty);
  const main = attach(host.main.hub, jordan, "main-B", { modelId: empty.modelId });
  await settle();
  const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "Exact copy" }), "branch_saved");
  const served = await host.open(branch.modelId);
  if (!served) throw new Error("Missing branch");
  const b = attach(served.hub, jordan, "branch-B", { modelId: branch.modelId });
  let holding = false;
  const held: string[] = [];
  const outcomes: CommitOutcome[] = [];
  const conn = { id: "A", send: (data: string) => a.receive(data) };
  const a = new SyncClient({
    send: (data) => {
      if (holding && JSON.parse(data).type === "command") held.push(data);
      else void served.hub.handle(conn, data);
    },
    close: () => served.hub.leave(conn),
  }, avery, { onOutcome: (_req, outcome) => outcomes.push(outcome) }, 60_000, { modelId: branch.modelId, clientSessionId: "A-tab", meter: null });
  served.hub.join(conn, { actorId: avery.id, canWrite: true });
  a.opened();
  const edit = async (client: SyncClient, command: Command) => {
    expect(client.submit(command).ok).toBe(true);
    await settle();
  };
  try {
    await settle();
    await edit(b.client, level("branch-a", 1000));
    await edit(b.client, level("branch-b", 2000));
    const old = a.confirmedRevision();
    const generation = token(a);
    expect(old).toBe(2);
    holding = true;
    expect(a.submit(strong("late", old, generation)).ok).toBe(true);
    const original = held[0]!;
    await edit(main.client, level("main-a", 3000));
    if (changedNumber) await edit(main.client, level("main-b", 4000));
    const rebased = expectAnswer(await b.client.request({ type: "branch_rebase" }), "branch_rebase_result");
    expect(rebased.status).toBe("rebased");
    await settle();
    const after = await served.store.head();
    expect(after.revision).toBe(old + Number(changedNumber));
    expect(token(a)).not.toBe(generation);
    expect(a.view()?.elements.late).toBeUndefined(); // stale optimistic geometry is gone
    expect(held.length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(held.at(-1)!).request.command).toEqual(JSON.parse(original).request.command);
    holding = false;
    await served.hub.handle(conn, original); // original packet, not just auto-resend
    await settle();
    expect(outcomes.at(-1)).toMatchObject({ status: "rejected", error: { code: "conflict" } });
    // Retry after a lost refusal is the same keyed outcome, not a second edit.
    await served.hub.handle(conn, held.at(-1)!);
    await settle();
    expect((await served.store.head()).elements.late).toBeUndefined();
    expect((await served.store.head()).revision).toBe(after.revision);
    await edit(a, strong("late", after.revision, token(a)));
    expect((await served.store.head()).elements.late).toBeDefined();
    expect((await served.store.head()).revision).toBe(after.revision + 1);
  } finally {
    a.dispose(); b.client.dispose(); main.client.dispose();
  }
});

it("pairs the captured head with its original generation even across an immediate replacement", async () => {
  const store = new InMemoryCommitStore(empty);
  const initial = await store.headSnapshot();
  const joining = store.headSnapshot();
  await store.replaceBranchState({ ...empty, elements: {} }, []);
  expect(await joining).toEqual(initial);
  expect((await store.headSnapshot()).copyGeneration).not.toBe(initial.copyGeneration);
});

it("rejects invalid welcome identity before making a copy editable", () => {
  const client = new SyncClient({ send: () => {}, close: () => {} }, avery, {}, 60_000, { modelId: empty.modelId, meter: null });
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    client.opened();
    for (const copyGeneration of [42, null, "not-a-uuid"]) {
      client.receive(JSON.stringify({ type: "welcome", model: empty, protocol: serverProtocol(), copyGeneration }));
      expect(client.confirmedCopyGeneration()).toBeUndefined();
      expect(client.view()).toBeFalsy();
    }
  } finally { errors.mockRestore(); client.dispose(); }
});

it("old authority cannot receive a strong submit or resend; downgrading leaves an unconfirmed receipt instead of silently losing its field", () => {
  const sent: string[] = [];
  const client = new SyncClient({ send: data => sent.push(data), close: () => {} }, avery, {}, 60_000, { modelId: empty.modelId, meter: null });
  const generation = globalThis.crypto.randomUUID();
  const current = serverProtocol();
  const old = { ...current, features: current.features.filter(feature => feature !== PROTOCOL_FEATURES.exactBatchCopyGeneration) };
  const welcome = (protocol: typeof current, copyGeneration?: string) => client.receive(JSON.stringify({ type: "welcome", model: empty, protocol, ...(copyGeneration ? { copyGeneration } : {}) }));
  const commands = () => sent.map(data => JSON.parse(data)).filter(msg => msg.type === "command");
  try {
    client.opened();
    expect(clientProtocol().features).toContain(PROTOCOL_FEATURES.exactBatchCopyGeneration);
    welcome(old);
    expect(client.confirmedCopyGeneration()).toBeUndefined();
    expect(client.submit(strong("unsafe", 0, generation)).ok).toBe(false);
    expect(commands()).toHaveLength(0);
    welcome(current, generation);
    expect(client.submit(strong("safe", 0, generation)).ok).toBe(true);
    expect(commands()).toHaveLength(1);
    expect(client.view()?.elements.safe).toBeDefined();
    // Server downgraded during reconnect before save receipt. No stripped strong commands on old wire.
    client.closed();
    client.resendPending();
    client.opened();
    expect(client.confirmedCopyGeneration()).toBeUndefined();
    client.resendPending();
    expect(commands()).toHaveLength(1);
    welcome(old);
    expect(commands()).toHaveLength(1);
    expect(client.view()?.elements.safe).toBeUndefined();
    expect(client.saveState()).toMatchObject({ pending: 1, unconfirmed: true, message: expect.stringMatching(/exact-copy save is unconfirmed/) });
    welcome(current, globalThis.crypto.randomUUID());
    expect(commands()).toHaveLength(2);
    expect(commands()[1]?.request.command).toEqual(commands()[0]?.request.command); // old token is never relabelled
    expect(client.view()?.elements.safe).toBeUndefined();
  } finally { client.dispose(); }
});


it("an existing numeric-only MCP-style wall edit retains its advertised legacy semantics", async () => {
  const host = await startHost(empty);
  const page = attach(host.main.hub, avery, "legacy-mcp", { modelId: empty.modelId });
  try {
    await settle();
    const edit = async (command: Command, revision: number) => {
      const submitted = page.client.submit(command);
      if (!submitted.ok) throw new Error(submitted.error.message);
      await settle();
      expect(page.outcomes.at(-1)).toMatchObject({ status: "committed", revision });
    };
    await edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, 1);
    await edit({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 124, heightMm: 2700 } }, 2);
    const old: Command = { type: "batch_edits", expectedRevision: 2, commands: [{ type: "set_element_thickness", elementIds: ["wall"], thicknessMm: 190 }] };
    await edit(old, 3);
    expect((await host.main.store.head()).elements.wall).toMatchObject({ thickness: 190 });
  } finally { page.client.dispose(); }
  // This is numeric-only by intent. The unmarked old command must not be advertised as lineage safe.
});

it("a store unable to vouch for copy generation does not advertise the stronger contract", async () => {
  const store = new InMemoryCommitStore(empty);
  // A legacy/custom store advertises no actual identity for the decision head.
  jest.spyOn(store, "copyGenerationFor").mockReturnValue(undefined);
  const hub = new SyncHub(await Sequencer.start(store));
  const page = attach(hub, avery, "unsupported", { modelId: empty.modelId });
  try {
    await settle();
    expect(page.client.serverProtocolOf()?.features).not.toContain(PROTOCOL_FEATURES.exactBatchCopyGeneration);
    expect(page.client.confirmedCopyGeneration()).toBeUndefined();
    expect(page.client.submit(strong("unsafe", 0, globalThis.crypto.randomUUID())).ok).toBe(false);
    expect(page.client.submit({ type: "batch_edits", expectedRevision: 0, commands: [level("legacy")] }).ok).toBe(true);
    await settle();
    expect(page.outcomes.at(-1)).toMatchObject({ status: "committed", revision: 1 });
  } finally { page.client.dispose(); }
});
