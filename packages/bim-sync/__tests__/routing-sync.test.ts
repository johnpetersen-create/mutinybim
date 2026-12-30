/**
 * @jest-environment node
 *
 * Routing over live sync (CP3 slice 2): a route is predicted at once, saved
 * whole and lands identically for another person; the same person's second
 * tab resizing from an old base gets a conflict (not last-write-wins); an
 * agent's preview of a route saves nothing and its edit goes through the
 * same sequencer.
 */
import { DEFAULT_SETTINGS, builtinPartType, canonicalJson, executeCommand, type Actor, type Command, type LibraryEntry, type ModelState } from "@permitzip/bim-kernel";
import { AgentSession, InMemoryCommitStore, PROTOCOL_FEATURES, Sequencer, SyncClient, SyncHub, commandDigest, serverProtocol, type ClientMessage, type CommitOutcome } from "../src";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const priya: Actor = { id: "user-priya", name: "Priya", kind: "human" };
const FT = 304.8;
const IN = 25.4;

function lib(id: string): LibraryEntry {
  const t = builtinPartType(id);
  if (!t) throw new Error(`no ${id} in the starter library`);
  return t;
}
const RTU = lib("builtin:rtu-5-ton@1");
const DIFFUSER = lib("builtin:supply-diffuser-24@1");

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

function attach(hub: SyncHub, actor: Actor, id: string) {
  const outcomes: CommitOutcome[] = [];
  const conn = { id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) },
    actor,
    { onOutcome: (_req, outcome) => outcomes.push(outcome) },
    60_000,
    { clientSessionId: `${id}-session`, meter: null },
  );
  hub.join(conn, { actorId: actor.id, canWrite: true });
  client.opened();
  return { client, outcomes };
}

function last<T>(items: readonly T[]): T {
  const item = items[items.length - 1];
  if (item === undefined) throw new Error("nothing yet");
  return item;
}

const empty: ModelState = { modelId: "routing-sync", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

const setup: Command[] = [
  { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 },
  { type: "place_part", partId: "rtu", typeId: RTU.id, partType: RTU.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 12 * FT, mark: "RTU-1" },
  { type: "place_part", partId: "sd-1", typeId: DIFFUSER.id, partType: DIFFUSER.definition, levelId: "lvl-1", position: { x: 20 * FT, y: 0 }, offsetMm: 8 * FT, mark: "SD-1" },
];

const route: Command = {
  type: "route_run",
  idPrefix: "trunk",
  levelId: "lvl-1",
  domain: "duct",
  size: { shape: "rect", width: 14 * IN, height: 10 * IN },
  elevationMm: 10 * FT,
  system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" },
  points: [],
  from: { kind: "part", partId: "rtu", connectorId: "supply" },
  to: { kind: "part", partId: "sd-1", connectorId: "neck" },
};

async function startWithParts() {
  const store = new InMemoryCommitStore(empty);
  const sequencer = await Sequencer.start(store);
  const hub = new SyncHub(sequencer);
  const a = attach(hub, avery, "a");
  await settle();
  for (const c of setup) {
    expect(a.client.submit(c).ok).toBe(true);
    await settle();
  }
  return { hub, store, a };
}

describe("routing over live sync", () => {
  it("a route is predicted at once, saved whole, and lands identically on another person's screen", async () => {
    const { hub, store, a } = await startWithParts();
    const b = attach(hub, priya, "b");
    await settle();
    expect(a.client.submit(route).ok).toBe(true);
    // The author sees the whole run before the server answers.
    expect(a.client.view()?.elements["trunk-s2"]?.kind).toBe("run_segment");
    await settle();
    expect(last(a.outcomes).status).toBe("committed");
    const head = await store.head();
    expect(head.elements["trunk-s3"]?.kind).toBe("run_segment");
    expect(canonicalJson(b.client.confirmedModel())).toBe(canonicalJson(head));
  });

  it("the same person's other tab resizing from an old base is a conflict, not last-write-wins", async () => {
    const { hub, store, a } = await startWithParts();
    a.client.submit(route);
    await settle();
    const tab2 = attach(hub, avery, "a-tab-2");
    await settle();
    const base = (await store.head()).revision;
    a.client.submit({ type: "resize_run", segmentId: "trunk-s2", profile: { shape: "rect", width: 16 * IN, height: 10 * IN } });
    await settle();
    expect(last(a.outcomes).status).toBe("committed");
    const sent = tab2.client.submit({ type: "resize_run", segmentId: "trunk-s2", profile: { shape: "rect", width: 18 * IN, height: 10 * IN } }, { baseRevision: base });
    // The tab predicts it fine on its own view; the sequencer decides against the newer head.
    expect(sent.ok).toBe(true);
    await settle();
    const outcome = last(tab2.outcomes);
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") expect(outcome.error.code).toBe("conflict");
    const head = await store.head();
    const seg = head.elements["trunk-s2"];
    expect(seg?.kind === "run_segment" && seg.size).toEqual({ shape: "rect", width: 16 * IN, height: 10 * IN });
  });

  it("an agent previews a route without saving, then routes it through the same sequencer", async () => {
    const { hub, store } = await startWithParts();
    const session = await AgentSession.open({
      url: "ws://test.invalid",
      token: "t",
      modelId: "routing-sync",
      actor: { id: "agent:user-avery:run-1", name: "Agent", kind: "agent" },
      timeoutMs: 2000,
      socketFactory: (_url, handlers) => {
        const conn = { id: "agent", send: (data: string) => handlers.onMessage(data) };
        hub.join(conn, { actorId: "agent:user-avery:run-1", canWrite: true });
        setImmediate(() => handlers.onOpen());
        return { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) };
      },
    });
    const before = (await store.head()).revision;
    const preview = session.preview(route);
    expect(preview.status).toBe("would_save");
    expect((await store.head()).revision).toBe(before);
    const result = await session.edit(route, { idempotencyKey: "agent-route-trunk-key", baseRevision: before });
    expect(result.status).toBe("saved");
    expect((await store.head()).elements["trunk-s1"]?.kind).toBe("run_segment");
    session.close();
  });

  // The browser's kernel predicted a 104 ft riser, the server's message check threw it away, and the page said "Saving…" for good.
  it("refuses at once an edit the server's checks would throw away, so nothing is left saving", async () => {
    const { store, a } = await startWithParts();
    const before = (await store.head()).revision;
    const result = a.client.submit({
      type: "route_run",
      idPrefix: "tall",
      levelId: "lvl-1",
      domain: "duct",
      size: { shape: "rect", width: 14 * IN, height: 10 * IN },
      elevationMm: 9 * FT,
      system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" },
      points: [{ x: 0, y: 10 * FT }, { x: 10 * FT, y: 10 * FT, elevationMm: 104 * FT }, { x: 20 * FT, y: 10 * FT }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: "invalid_value", elementIds: ["lvl-1"] });
      expect(result.error.message).toContain(`104'-0" above Level 1, the highest level. A run can go up to 98'-5 1/8" above it.`);
    }
    expect(a.client.pendingCount()).toBe(0);
    await settle();
    expect((await store.head()).revision).toBe(before);
  });
});

describe("grade-sensitive drag across reconnect", () => {
  const feature = PROTOCOL_FEATURES.routingDragGrade;
  const current = serverProtocol();
  const legacy = { ...current, features: current.features.filter(f => f !== feature) };
  const shorten = { type: "drag_run", elementId: "drain-s1", grip: "end", delta: { x: -FT, y: 0, z: 0 } } as const;
  const batch: Command = { type: "batch_edits", commands: [shorten] };
  const height = (model: ModelState | null) => {
    const segment = model?.elements["drain-s1"];
    if (segment?.kind !== "run_segment") throw new Error("Missing drain");
    return segment.end.z;
  };

  async function fixture() {
    const start = executeCommand(empty, setup[0]!);
    if (!start.ok) throw new Error(start.error.message);
    const routed = executeCommand(start.model, {
      type: "route_run", idPrefix: "drain", levelId: "lvl-1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 4 * IN, material: "pvc" },
      elevationMm: 900, system: { id: "san", kind: "sanitary", name: "Sanitary" },
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }], slopeInPerFt: 0.125,
    });
    if (!routed.ok) throw new Error(routed.error.message);
    const saved: number[] = [];
    const store = new InMemoryCommitStore(routed.model, [], model => { saved.push(height(model)); });
    const seq = await Sequencer.start(store);
    const sent: string[] = [];
    const outcomes: CommitOutcome[] = [];
    let hub: SyncHub;
    let hold = false;
    let loseAnswers = false;
    const reads: string[] = [];
    const readSaveReceipt = async (connId: string, key: string, digest: string): Promise<CommitOutcome | null> => {
      reads.push(digest);
      const cs = (await store.changesSince(0)).find(c => c.actor.id === avery.id && c.idempotencyKey === key);
      if (connId !== "drain-tab" || !cs || commandDigest(cs.command) !== digest) return null;
      return { status: "committed", revision: cs.revision, rebased: cs.rebased };
    };
    const conn = { id: "drain-tab", send: (data: string) => { if (!loseAnswers) client.receive(data); } };
    const client: SyncClient = new SyncClient({
      send(data) {
        const message: ClientMessage = JSON.parse(data);
        if (message.type === "command") {
          sent.push(message.request.idempotencyKey);
          if (hold) return;
        }
        void hub.handle(conn, data);
      },
      close: () => hub.leave(conn),
    }, avery, { onOutcome: (_request, result) => outcomes.push(result) }, 60_000, { meter: null });
    const connect = async (grade: boolean, receipts = false, canWrite = true) => {
      loseAnswers = false;
      hub = new SyncHub(seq, { protocol: grade ? current : legacy, ...(receipts ? { readSaveReceipt } : {}) });
      hub.join(conn, { actorId: avery.id, canWrite, reportWriteAccess: true });
      client.opened();
      await settle();
      expect(hub.peerProtocolOf(conn.id).features).toContain(feature);
      expect(client.serverProtocolOf()?.features.includes(feature)).toBe(grade);
    };
    const disconnect = () => { hub.leave(conn); client.closed(); hold = false; };
    return { client, store, saved, sent, outcomes, connect, disconnect, reads, dropNext: () => { hold = true; }, loseReplies: () => { loseAnswers = true; } };
  }

  it("recovers a committed grip on an incompatible writer connection without replay", async () => {
    const f = await fixture();
    try {
      const key = "lost-grip-answer";
      await f.connect(true, true);
      f.loseReplies();
      expect(f.client.submit(shorten, { idempotencyKey: key }).ok).toBe(true);
      await settle();
      expect(f.saved).toEqual([839.675]);
      expect(f.outcomes).toEqual([]);
      f.disconnect();
      await f.connect(false, true);
      expect(f.reads).toEqual([commandDigest(shorten)]);
      expect(f.outcomes).toMatchObject([{ status: "committed" }]);
      expect(f.client.saveState()).toMatchObject({ pending: 0, retrying: 0 });
      f.client.resendPending();
      expect(f.sent).toEqual([key]);
      expect(height(f.client.view())).toBe(839.675);
    } finally { f.client.dispose(); }
  });

  it.each([true, false])("checks a missing grip receipt without forgetting write access (%s)", async canWrite => {
    const f = await fixture();
    try {
      const key = "missing-grip-answer";
      await f.connect(true, true);
      f.dropNext();
      expect(f.client.submit(shorten, { idempotencyKey: key }).ok).toBe(true);
      f.disconnect();
      await f.connect(false, true, canWrite);
      expect(f.reads).toEqual([commandDigest(shorten)]);
      expect(f.client.saveState()).toMatchObject({ pending: 1, unconfirmed: true });
      // A withheld grip can still be saved later, so undo has to wait for it.
      expect(f.client.unfoundSaves()).toEqual(canWrite ? [] : [key]);
      expect(f.saved).toEqual([]);
      f.disconnect();
      await f.connect(true, true);
      expect(f.sent).toEqual(canWrite ? [key, key] : [key]);
      expect(f.saved).toEqual(canWrite ? [839.675] : []);
      expect(f.client.saveState().pending).toBe(canWrite ? 0 : 1);
      expect(f.reads).toHaveLength(canWrite ? 1 : 2);
    } finally { f.client.dispose(); }
  });

  it.each([false, true])("matches prediction when the hub advertises drag grade support %s", async grade => {
    const f = await fixture();
    try {
      await f.connect(grade);
      expect(f.client.submit(shorten).ok).toBe(true);
      const expected = grade ? 839.675 : 836.5;
      expect(height(f.client.view())).toBe(expected);
      await settle();
      expect(f.saved).toEqual([expected]);
      expect(height(await f.store.head())).toBe(expected);
    } finally { f.client.dispose(); }
  });

  it.each([
    { grade: false, offline: true }, { grade: false, offline: false },
    { grade: true, offline: true }, { grade: true, offline: false },
  ])("holds the original grip across server changes (grade=$grade offline=$offline)", async ({ grade, offline }) => {
    const f = await fixture();
    try {
      await f.connect(grade);
      if (offline) f.disconnect();
      else f.dropNext();
      const key = "pending-grip-test";
      expect(f.client.submit(offline ? batch : shorten, { idempotencyKey: key }).ok).toBe(true);
      const predicted = grade ? 839.675 : 836.5;
      expect(height(f.client.view())).toBe(predicted);
      if (!offline) f.disconnect();
      expect(f.sent.length).toBe(offline ? 0 : 1);
      await f.connect(!grade);
      f.client.resendPending();
      await settle();
      expect(f.saved).toEqual([]);
      expect(f.sent.length).toBe(offline ? 0 : 1);
      expect(height(f.client.view())).toBe(836.5);
      expect(f.client.saveState()).toMatchObject({ pending: 1, unconfirmed: true, message: expect.stringMatching(/pipe/i) });
      f.disconnect();
      await f.connect(grade);
      expect(f.sent.at(-1)).toBe(key);
      expect(f.saved).toEqual([predicted]);
      expect(height(f.client.confirmedModel())).toBe(predicted);
      expect(f.outcomes).toMatchObject([{ status: "committed" }]);
      expect(f.client.saveState().pending).toBe(0);
    } finally { f.client.dispose(); }
  });

  it("keeps dependent edits behind a held grade batch but lets unrelated edits save", async () => {
    const f = await fixture();
    try {
      await f.connect(true);
      f.disconnect();
      const floor = { type: "create_level", levelId: "aux", name: "Auxiliary", elevationMm: 3000 } as const;
      expect(f.client.submit({ type: "batch_edits", commands: [shorten, floor] }, { idempotencyKey: "held-grip" }).ok).toBe(true);
      const rename = { type: "update_level", levelId: "aux", name: "Penthouse" } as const;
      expect(f.client.submit(rename, { idempotencyKey: "held-rename" }).ok).toBe(true);
      expect(f.client.view()?.elements.aux).toMatchObject({ name: "Penthouse" });
      await f.connect(false);
      expect(f.sent).toEqual([]);
      expect(f.client.saveState().pending).toBe(2);
      // A nonzero rise is exact under either protocol, but this one targets the same drain.
      expect(f.client.submit({ ...shorten, delta: { x: -FT, y: 0, z: 3.175 } }).ok).toBe(false);
      expect(f.client.submit({ ...floor, levelId: "other", name: "Independent", elevationMm: 6000 }).ok).toBe(true);
      await settle();
      expect((await f.store.head()).elements.other).toMatchObject({ name: "Independent" });
      expect(f.client.saveState().pending).toBe(2);
      f.disconnect();
      await f.connect(true);
      expect(f.sent.slice(-2)).toEqual(["held-grip", "held-rename"]);
      expect((await f.store.head()).elements.aux).toMatchObject({ name: "Penthouse" });
      expect(height(await f.store.head())).toBe(839.675);
      expect(f.client.saveState().pending).toBe(0);
    } finally { f.client.dispose(); }
  });
});
