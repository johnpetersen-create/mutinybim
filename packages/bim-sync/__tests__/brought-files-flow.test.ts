/**
 * @jest-environment node
 *
 * What people do around a part whose file the server brings: edit on behind it, undo and redo it, place it first on a
 * branch, discard it there or merge it into Main. And who can't make the server copy a file at all.
 */
import { asElementId, meshFileNamed, meshFileOf, meshFilePartModel, pullRuleFor, type Command, type MeshFileInfo, type ModelState, type PartTypeDefinition, type PullRules } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryBranchHost, type ApprovalSnapshot, type FileBringer, type MergeApprovalSource, type MergeServerMessage, type SyncHub } from "../src";
import { attach, avery, expectAnswer, jordan, settle } from "./support/b8-branch-host";

const rock = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) }).info;
const typeOf = (file: MeshFileInfo): PartTypeDefinition => ({
  familyName: "Rock", typeName: "900", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
  source: { kind: "script" }, model: meshFilePartModel(file),
} as unknown as PartTypeDefinition);
const levelId = asElementId("lvl-1");
const demo = createDemoModel("site-1");
const start: ModelState = { ...demo, elements: { ...demo.elements, [levelId]: { id: levelId, kind: "level", version: 1, authoredRev: {}, name: "Ground", elevationMm: 0 } } };
const place = (partId: string, typeId = "lib.rock"): Command => ({ type: "place_part", partId, typeId, partType: typeOf(rock), levelId, position: { x: 0, y: 0 } });
const move = (id: string, x: number): Command => ({ type: "move_elements", ids: [id], delta: { x, y: 0 } });
const level = (id: string): Command => ({ type: "create_level", levelId: id, name: id, elevationMm: 90_000 });

/** A bringer that answers when the test lets it. */
function slow() {
  const asked: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const bring: FileBringer = async (modelId, digests) => {
    asked.push(modelId);
    await gate;
    return new Map(digests.includes(rock.digest) ? [[rock.digest, rock]] : []);
  };
  return { bring, asked, release };
}
const atOnce = () => { const one = slow(); one.release(); return one; };

const record = (model: ModelState) => meshFileNamed(model.elements, rock.digest);
const upgraded = (hub: SyncHub, host: { readonly sequencer: { setUpgradePolicy(policy: () => boolean): void } }) => { host.sequencer.setUpgradePolicy(() => true); return hub; };

describe("order", () => {
  test("what a person does right behind a part whose file is still being copied is decided after it, and nobody else waits", async () => {
    const files = slow();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring });
    const ann = attach(upgraded(host.main.hub, host.main), avery, "ann"), bob = attach(host.main.hub, jordan, "bob");
    await settle();
    expect(ann.client.submit(place("rock-1")).ok).toBe(true);
    expect(ann.client.submit(move("rock-1", 100)).ok).toBe(true);
    expect(ann.client.submit(place("rock-2")).ok).toBe(true);
    expect(ann.client.submit(level("upper")).ok).toBe(true);
    expect(bob.client.submit(level("roof")).ok).toBe(true);
    await settle();
    expect(bob.outcomes).toMatchObject([{ status: "committed" }]);
    expect(ann.outcomes).toEqual([]);
    files.release();
    await settle();
    expect(ann.outcomes.map((o) => o.status)).toEqual(["committed", "committed", "committed", "committed"]);
    const saved = await host.main.sequencer.changesSince(start.revision);
    expect(saved.map((cs) => [cs.actor.id, cs.command?.type])).toEqual([
      [jordan.id, "create_level"], [avery.id, "place_part"], [avery.id, "move_elements"], [avery.id, "place_part"], [avery.id, "create_level"]]);
    expect((await host.main.sequencer.head()).elements["rock-1"]).toMatchObject({ position: { x: 100, y: 0 } });
    expect(files.asked).toHaveLength(1);
  });

  test("an edit behind one that couldn't be saved is still decided, and one sent twice is saved once", async () => {
    let fail = () => {};
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: () => new Promise((resolve) => { fail = () => resolve({ refused: "There is no room for it." }); }) });
    host.main.sequencer.setUpgradePolicy(() => true);
    const send = (command: Command, idempotencyKey: string) => host.main.sequencer.submit({ idempotencyKey, baseRevision: start.revision, actor: avery, command });
    const all = [send(place("rock-1"), "key-rock-1"), send(level("upper"), "key-upper"), send(level("upper"), "key-upper")];
    await settle();
    fail();
    expect((await Promise.all(all)).map((o) => o.status)).toEqual(["rejected", "committed", "committed"]);
    expect((await host.main.sequencer.head()).revision).toBe(start.revision + 1);
  });
});

describe("a file store that never answers", () => {
  afterEach(() => { jest.useRealTimers(); });

  test("the edit is refused after a while, and what its sender did next goes on", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "performance", "Date"] });
    const said = jest.spyOn(console, "error").mockImplementation(() => {});
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: () => new Promise(() => {}) });
    host.main.sequencer.setUpgradePolicy(() => true);
    const send = (command: Command, idempotencyKey: string) => host.main.sequencer.submit({ idempotencyKey, baseRevision: start.revision, actor: avery, command });
    const all = [send(place("rock-1"), "key-rock-1"), send(level("upper"), "key-upper")];
    await new Promise((resolve) => setImmediate(resolve));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await Promise.all(all)).toMatchObject([{ status: "rejected", error: { message: expect.stringMatching(/Try again in a moment/) } }, { status: "committed" }]);
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });
});

describe("undo, redo, discard and merge", () => {
  test("an undo and placing them again sent right behind it, before the undo is decided", async () => {
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring });
    host.main.sequencer.setUpgradePolicy(() => true);
    const send = (command: Command, idempotencyKey: string) => host.main.sequencer.submit({ idempotencyKey, baseRevision: start.revision, actor: avery, command });
    expect(await send(place("rock-1"), "key-rock-1")).toMatchObject({ status: "committed" });
    const revision = start.revision + 1;
    const sent = await Promise.all([send(level("upper"), "key-upper"), send({ type: "undo", revision } as Command, "key-undo"), send(place("rock-2"), "key-rock-2")]);
    expect(sent.map((o) => o.status)).toEqual(["committed", "committed", "committed"]);
    expect(record(await host.main.sequencer.head())).toEqual(rock);
  });

  test("redo gives the file's record back, and placing them again after an undo brings it again", async () => {
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring });
    const ann = attach(upgraded(host.main.hub, host.main), avery, "ann");
    await settle();
    const at = async () => (await host.main.sequencer.head());
    const send = async (command: Command) => { expect(ann.client.submit(command).ok).toBe(true); await settle(); expect(ann.outcomes.at(-1)).toMatchObject({ status: "committed" }); return (await at()).revision; };
    const placed = await send(place("rock-1"));
    const undone = await send({ type: "undo", revision: placed } as Command);
    expect(record(await at())).toBeNull();
    const redone = await send({ type: "undo", revision: undone } as Command);
    expect(record(await at())).toEqual(rock);
    expect(record(ann.client.view()!)).toEqual(rock);
    await send({ type: "undo", revision: redone } as Command);
    expect(record(await at())).toBeNull();
    await send(place("rock-2"));
    expect(record(await at())).toEqual(rock);
    expect(files.asked).toHaveLength(2);
  });

  test("undoing the edit that brought a file leaves its record for a part type somebody else drew from the same file", async () => {
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: atOnce().bring });
    const ann = attach(upgraded(host.main.hub, host.main), avery, "ann"), bob = attach(host.main.hub, jordan, "bob");
    await settle();
    ann.client.submit(place("rock-1"));
    await settle();
    const { revision } = await host.main.sequencer.head();
    bob.client.submit(place("rock-2", "lib.other-rock"));
    await settle();
    expect(bob.outcomes).toMatchObject([{ status: "committed" }]);
    ann.client.submit({ type: "undo", revision } as Command);
    await settle();
    expect(ann.outcomes.at(-1)).toMatchObject({ status: "committed" });
    const head = await host.main.sequencer.head();
    expect([head.elements["rock-1"], head.elements["lib.rock"]]).toEqual([undefined, undefined]);
    expect(record(head)).toEqual(rock);
  });

  const PROPOSAL = "33333333-3333-4333-8333-333333333333";
  /** Main, and a branch where the rock was placed first. `land` approves the parts of these disciplines, or all, and merges. */
  async function onBranch(first: readonly Command[] = [place("rock-1")]) {
    const ref = { id: "" };
    const lead = { ref: "user-lead", label: "Lead" };
    const approvals: ApprovalSnapshot["approvals"][number][] = [];
    const base = (): ApprovalSnapshot => ({ responsibilities: [], approvals: [...approvals], leads: [lead], rules: {} });
    const source: MergeApprovalSource = {
      responsibilitiesFor: async () => base(),
      proposalFor: async ({ proposalId }) => proposalId === PROPOSAL ? { ...base(), proposal: { id: PROPOSAL, baseModelId: "site-1", branchId: ref.id, status: "open", proposedBy: avery.id } } : null,
    };
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, source, { bringFiles: files.bring });
    const main = attach(upgraded(host.main.hub, host.main), avery, "main", { modelId: "site-1" });
    await settle();
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "Rocks" }), "branch_saved");
    ref.id = branch.branchId;
    const copy = (await host.open(branch.modelId))!;
    const ann = attach(upgraded(copy.hub, copy), avery, "copy", { modelId: branch.modelId });
    await settle();
    for (const command of first) ann.client.submit(command);
    await settle();
    expect(ann.outcomes.map((o) => o.status)).toEqual(first.map(() => "committed"));
    const merge = async (message: Parameters<typeof ann.client.mergeRequest>[0]): Promise<MergeServerMessage> => ann.client.mergeRequest(message);
    const land = async (only?: string) => {
      const preview = await merge({ type: "merge_preview" });
      if (preview.type !== "merge_preview_result") throw new Error(JSON.stringify(preview));
      for (const part of preview.preview.parts) if (!only || part.discipline === only) {
        approvals.push({ responsibilityId: null, approverRef: lead.ref, approverLabel: lead.label, decision: "approved", seenBranchHead: preview.preview.branchHead, decidedAt: "2026-11-01T06:05:00Z", deltaDigest: part.deltaDigest });
      }
      const applied = await merge({ type: "merge_apply", proposalId: PROPOSAL });
      if (applied.type !== "merge_apply_result") throw new Error(JSON.stringify(applied));
      return { parts: preview.preview.parts, applied };
    };
    return { host, copy, ann, main, files, land };
  }

  test("merging a branch where somebody was placed first takes the file's record to Main", async () => {
    const { host, files, land } = await onBranch();
    const { applied, parts } = await land();
    // One part to approve: a file is reviewed with whoever is drawn from it.
    expect(parts.map((p) => [p.discipline, p.elementIds.length])).toEqual([["architecture", 3]]);
    expect(applied.allLanded).toBe(true);
    const head = await host.main.sequencer.head();
    expect(head.elements["rock-1"]).toMatchObject({ kind: "part" });
    expect(record(head)).toEqual(rock);
    // Copied once, for the branch.
    expect(files.asked).toHaveLength(1);
  });

  test("somebody of another discipline drawn from the same file doesn't land without its record, and says what it waits for", async () => {
    const pipe = { ...place("rock-2", "lib.wet-rock"), partType: { ...typeOf(rock), category: "plumbing_fixture" }, discipline: "plumbing" } as Command;
    const { host, land } = await onBranch([place("rock-1"), pipe]);
    const { applied, parts } = await land("plumbing");
    expect(parts.map((p) => p.discipline).sort()).toEqual(["architecture", "plumbing"]);
    expect(applied.landed).toEqual([]);
    expect(applied.waiting.find((w) => w.discipline === "plumbing")?.words).toMatch(/can't land alone/);
    expect((await land()).applied.allLanded).toBe(true);
    expect(record(await host.main.sequencer.head())).toEqual(rock);
  });

  test("placed first on the branch and on Main meanwhile: they merge, with one record", async () => {
    const { host, main, land } = await onBranch();
    main.client.submit(place("rock-9"));
    await settle();
    expect((await land()).applied.allLanded).toBe(true);
    const head = await host.main.sequencer.head();
    expect([head.elements["rock-1"]?.kind, head.elements["rock-9"]?.kind]).toEqual(["part", "part"]);
    expect(record(head)).toEqual(rock);
  });

  test("discarding the person on the branch, and taking the discard back", async () => {
    const { copy, ann } = await onBranch();
    const head = await copy.sequencer.head();
    // As the server decides it: the branch's start is read here, never sent.
    const discard = async (ids: string[]) => {
      const elements = Object.fromEntries(ids.map((id) => [id, start.elements[id] ?? null]));
      return copy.sequencer.submit({ idempotencyKey: `discard-${ids.length}-${(await copy.sequencer.head()).revision}`, baseRevision: (await copy.sequencer.head()).revision, actor: avery, command: { type: "discard_branch_changes", ids } as Command }, { branchBase: { revision: start.revision, elements, connections: [] } });
    };
    const mine = Object.keys(head.elements).filter((id) => !(id in start.elements));
    expect(await discard(mine)).toMatchObject({ status: "committed" });
    await settle();
    const gone = await copy.sequencer.head();
    expect([record(gone), gone.elements["rock-1"]]).toEqual([null, undefined]);
    ann.client.submit({ type: "undo", revision: gone.revision } as Command);
    await settle();
    expect(ann.outcomes.at(-1)).toMatchObject({ status: "committed" });
    expect(record(await copy.sequencer.head())).toEqual(rock);
    // The record alone can't go while somebody drawn from it stays.
    expect(await discard(mine.filter((id) => (head.elements[id]?.kind as string) === "mesh_file"))).toMatchObject({ status: "rejected" });
    expect(record(await copy.sequencer.head())).toEqual(rock);
  });
});

describe("who can't make the server copy a file", () => {
  const open = pullRuleFor(undefined, null);
  const locked: PullRules = { version: 1, defaults: open, branches: { main: { ...open, blockDirectEdits: true } } };
  const raw = (command: Command, actor = avery) => JSON.stringify({ type: "command", request: { idempotencyKey: `key-${Math.random()}`, baseRevision: start.revision, actor, command } });

  test("somebody who may only look, and somebody who isn't signed in to the model", async () => {
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring });
    upgraded(host.main.hub, host.main);
    const said: string[] = [];
    const conn = { id: "viewer", send: (data: string) => said.push(data) };
    host.main.hub.join(conn, { actorId: avery.id, canWrite: false });
    await host.main.hub.handle(conn, raw(place("rock-1")));
    expect(said.at(-1)).toMatch(/You can view this model but not edit it/);
    // The way a host that answers saves again later asks: the edit goes on to the queue, with the reason it is refused.
    expect(await host.main.sequencer.submit({ idempotencyKey: "key-viewer-1", baseRevision: start.revision, actor: avery, command: place("rock-1") }, { readOnlyReason: "You can only look." })).toMatchObject({ status: "rejected" });
    const guest = { id: "guest", send: (data: string) => said.push(data) };
    host.main.hub.join(guest, { actorId: "guest:g", displayName: "Guest", canWrite: false, guest: true });
    await host.main.hub.handle(guest, raw(place("rock-1")));
    await settle();
    expect(files.asked).toEqual([]);
    expect((await host.main.sequencer.head()).revision).toBe(start.revision);
  });

  test("rechecks before copying a missing file and again before saving the edit", async () => {
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring });
    upgraded(host.main.hub, host.main);
    const send = (idempotencyKey: string, recheck: () => Promise<string | null>) =>
      host.main.sequencer.submit({ idempotencyKey, baseRevision: start.revision, actor: avery, command: place("rock-1") }, { recheck });
    expect(await send("key-revoked-before", async () => "Access changed")).toMatchObject({ status: "rejected" });
    expect(files.asked).toEqual([]);
    expect(await send("key-revoked-during", async () => files.asked.length ? "Access changed" : null)).toMatchObject({ status: "rejected" });
    expect(files.asked).toEqual([start.modelId]);
    expect((await host.main.sequencer.head()).revision).toBe(start.revision);
  });

  test("somebody on a protected Main or a closed branch", async () => {
    const files = atOnce();
    const host = await InMemoryBranchHost.start(start, {}, null, { bringFiles: files.bring, pullRules: () => locked });
    const send = (key: string, partId: string) => ({ idempotencyKey: key, baseRevision: start.revision, actor: avery, command: place(partId) });
    host.main.sequencer.setUpgradePolicy(() => true);
    expect(await host.main.sequencer.submit(send("key-main-1", "rock-1"))).toMatchObject({ status: "rejected", error: { code: "forbidden" } });
    const branch = await host.registry.create({ baseModelId: "site-1", name: "Rocks", baseRevision: start.revision, createdBy: avery.id });
    const copy = (await host.open(branch.modelId))!;
    copy.sequencer.setUpgradePolicy(() => true);
    await host.registry.close(branch.modelId);
    expect(await copy.sequencer.submit(send("key-copy-1", "rock-1"))).toMatchObject({ status: "rejected", error: { code: "forbidden" } });
    expect(files.asked).toEqual([]);
  });
});
