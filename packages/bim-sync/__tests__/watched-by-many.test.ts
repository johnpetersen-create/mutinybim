/**
 * @jest-environment node
 *
 * After a lost line everybody watching a model comes back at once, and each
 * is sent all of it. It used to be written out again for each of them, one
 * after another with nothing else let in: the whole server stood still.
 */
import type { Actor, BimElement, ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_SETTINGS, onTimedWork } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryBranchHost, PROTOCOL_FEATURES, SyncClient, SyncHub, type ConnectionPrincipal, type HubConnection } from "../src";

const people = 12;
const actor = (id: string): Actor => ({ id, name: id, kind: "human" });
const note = {
  id: "note-1", kind: "determination", version: 1, authoredRev: {},
  determination: { subject: { kind: "model" }, key: "made.up", value: "yes", title: "Made up", inputs: [], reasoning: "Public words", privateNote: "Private words", decidedBy: "Sam", confidence: "medium", status: "recorded" },
} as unknown as BimElement;
const large: ModelState = {
  modelId: "m-watched", revision: 0 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
  elements: {
    ...Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`L${i}`, { id: `L${i}`, kind: "level", name: `Level ${i} "é" \u{1F3E2} ${"x".repeat(200)}`, elevationMm: i, version: 1, authoredRev: {} } as unknown as BimElement])),
    "note-1": note,
  },
};

interface Watcher {
  readonly conn: HubConnection;
  readonly frames: string[];
  readonly hello: () => Promise<void>;
}

async function watched() {
  const host = await InMemoryBranchHost.start(large);
  const { sequencer } = (await host.open(large.modelId))!;
  const hub = new SyncHub(sequencer);
  const join = (id: string, rights: Partial<ConnectionPrincipal> = {}, protocol = clientProtocol()): Watcher => {
    const frames: string[] = [];
    const conn: HubConnection = { id, send: (data) => { frames.push(data); } };
    hub.join(conn, { actorId: id, canWrite: true, ...rights });
    return { conn, frames, hello: () => hub.handle(conn, JSON.stringify({ type: "hello", actor: actor(id), lastRevision: -1, token: "t", modelId: large.modelId, protocol })) };
  };
  const level = (id: string) => sequencer.submit({ idempotencyKey: id, baseRevision: 0 as ModelState["revision"], actor: actor("writer"), command: { type: "create_level", levelId: id, name: id, elevationMm: 9000 } });
  return { hub, join, level };
}

function modelIn(frames: readonly string[], modelId = large.modelId): ModelState | undefined {
  const client = new SyncClient({ send: () => undefined, close: () => undefined }, actor("reader"), {}, 0, { modelId });
  client.opened();
  for (const frame of frames) if (frame.startsWith('{"type":"welcome') || isChange(frame)) client.receive(frame);
  const model = client.confirmedModel() ?? undefined;
  client.closed();
  return model;
}
const isChange = (frame: string) => frame.startsWith('{"type":"changeset"');
const isWhole = (frame: string) => frame.startsWith('{"type":"welcome_part","index":0,') || frame.startsWith('{"type":"welcome",');

test("everybody who comes back at once is sent the model from one text, and other work gets a turn between them", async () => {
  const { join } = await watched();
  const watchers = Array.from({ length: people }, (_, i) => join(`p${i}`));
  let written = 0;
  const stop = onTimedWork(({ what }) => { if (what === "write a whole model") written += 1; });
  // How many people had the model each time something else got a turn.
  const turns: number[] = [];
  let going = true;
  const turn = () => {
    turns.push(watchers.filter(({ frames }) => frames.some(isWhole)).length);
    if (going) setImmediate(turn);
  };
  setImmediate(turn);
  await Promise.all(watchers.map(({ hello }) => hello()));
  going = false;
  stop();
  expect(written).toBe(1);
  expect(Math.max(...turns.map((now, i) => now - (turns[i - 1] ?? 0)))).toBeLessThanOrEqual(2);
  for (const { frames } of watchers) expect(modelIn(frames)?.elements).toEqual(large.elements);
});

test("the shared text keeps apart who may read private notes, and who reads an older protocol", async () => {
  const { join } = await watched();
  const owner = join("owner"), viewer = join("viewer", { canWrite: false, privateNotesHidden: true }), again = join("viewer-2", { canWrite: false, privateNotesHidden: true });
  const { features, ...rest } = clientProtocol();
  const whole = join("whole", {}, { ...rest, features: features.filter((feature) => feature !== PROTOCOL_FEATURES.welcomeParts) });
  for (const { hello } of [owner, viewer, again, owner, whole]) await hello();
  expect(owner.frames.join("").includes("Private words")).toBe(true);
  for (const { frames } of [viewer, again]) {
    expect(frames.join("").includes("Private words")).toBe(false);
    expect(frames.join("").includes("Public words")).toBe(true);
    expect(Object.keys(modelIn(frames)!.elements)).toEqual(Object.keys(large.elements));
  }
  expect(whole.frames.filter(isWhole)).toHaveLength(1);
  expect(whole.frames.join("").includes("Private words")).toBe(true);
});

test("a model that was edited is written again", async () => {
  const { join, level } = await watched();
  const first = join("first"), second = join("second");
  await first.hello();
  expect((await level("new-level")).status).toBe("committed");
  await second.hello();
  expect(modelIn(second.frames)?.elements["new-level"]).toBeDefined();
  expect(modelIn(first.frames)?.elements["new-level"]).toBeDefined();
});

test("an edit while people wait for the model is in what they are sent, and never comes before it", async () => {
  const { join, level } = await watched();
  const watchers = Array.from({ length: people }, (_, i) => join(`p${i}`));
  const all = Promise.all(watchers.map(({ hello }) => hello()));
  await new Promise((resolve) => setImmediate(resolve));
  expect((await level("meanwhile")).status).toBe("committed");
  await all;
  for (const { frames } of watchers) {
    expect(isChange(frames[0]!)).toBe(false);
    expect(modelIn(frames)?.elements.meanwhile).toBeDefined();
  }
});

test("one save goes to everybody as one text", async () => {
  const { join, level } = await watched();
  const watchers = Array.from({ length: people }, (_, i) => join(`p${i}`));
  await Promise.all(watchers.map(({ hello }) => hello()));
  const stringify = jest.spyOn(JSON, "stringify");
  expect((await level("saved")).status).toBe("committed");
  const times = stringify.mock.calls.filter(([value]) => typeof value === "object" && value !== null && "type" in value && value.type === "changeset").length;
  stringify.mockRestore();
  expect(times).toBe(1);
  for (const { frames } of watchers) expect(frames.filter(isChange)).toHaveLength(1);
});

test("an edit made while a branch goes out anew to everybody never reaches a page that still shows the old one", async () => {
  const host = await InMemoryBranchHost.start(large);
  const ask = (hub: SyncHub, conn: HubConnection, message: object) => hub.handle(conn, JSON.stringify(message));
  const sam = actor("sam");
  const hello = (modelId: string) => ({ type: "hello", actor: sam, lastRevision: -1, token: "t", modelId, protocol: clientProtocol() });
  const command = (id: string) => ({ idempotencyKey: id, baseRevision: 0 as ModelState["revision"], actor: sam, command: { type: "create_level" as const, levelId: id, name: id, elevationMm: 9000 } });
  const heard: string[] = [];
  const maker: HubConnection = { id: "maker", send: (data) => { heard.push(data); } };
  host.main.hub.join(maker, { actorId: sam.id, canWrite: true });
  await ask(host.main.hub, maker, hello(large.modelId));
  await ask(host.main.hub, maker, { type: "branch_create", requestId: "r1", name: "Watched" });
  const made = heard.find((data) => data.startsWith('{"type":"branch_saved"'))!;
  const { branch } = JSON.parse(made) as { branch: { modelId: string } };
  const { hub, sequencer } = (await host.open(branch.modelId))!;
  expect((await sequencer.submit(command("on-branch"))).status).toBe("committed");
  const pages = Array.from({ length: 4 }, (_, i) => {
    const frames: string[] = [];
    // As long as a much larger model takes to send.
    const conn: HubConnection = { id: `page-${i}`, filterBeforeSplit: (data) => { for (const until = performance.now() + 45; performance.now() < until;); return data; }, send: (data) => { frames.push(data); } };
    hub.join(conn, { actorId: sam.id, canWrite: true });
    return { conn, frames };
  });
  for (const { conn } of pages) await ask(hub, conn, hello(branch.modelId));
  expect((await host.main.sequencer.submit(command("on-main"))).status).toBe("committed");
  for (const { frames } of pages) frames.length = 0;
  const anew = ask(hub, pages[0]!.conn, { type: "branch_rebase", requestId: "r2" });
  while (!pages[0]!.frames.some(isWhole)) await new Promise((resolve) => setImmediate(resolve));
  expect((await sequencer.submit(command("meanwhile"))).status).toBe("committed");
  await anew;
  for (const { frames } of pages) {
    const order = frames.filter((frame) => isWhole(frame) || isChange(frame)).map(isChange);
    expect(order[0]).toBe(false);
    expect(modelIn(frames, branch.modelId)?.elements).toHaveProperty("meanwhile");
  }
});
