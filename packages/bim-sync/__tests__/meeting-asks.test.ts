/** @jest-environment node */
import type { Actor, Changeset, Command } from "@permitzip/bim-kernel";
import { agentActor, AskBook, Sequencer, SyncClient, type AskPerson, type ConnectionPrincipal, type HeardAsk, type HeardAsks, type MeetingAct, type MeetingAsk, type MeetingEvent, type SyncHub } from "../src";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

function connect(hub: SyncHub, actor: Actor, id: string, principal: Partial<ConnectionPrincipal> = {}) {
  const events: MeetingEvent[] = [];
  const conn = { id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) },
    actor, { onMeeting: (m) => { if (m.type === "meeting") events.push(m.event); } }, 60_000, { modelId: "site-1", meter: null },
  );
  hub.join(conn, { actorId: actor.id, displayName: actor.name, canWrite: true, ...principal });
  client.opened();
  const asks = () => events.flatMap((e) => (e.kind === "asks" ? [e.asks] : []));
  return {
    client,
    say: async (act: MeetingAct) => { client.meet(act); await settle(); },
    sees: (): readonly MeetingAsk[] => asks().at(-1) ?? [],
    told: () => asks().length,
    changes: () => events.flatMap((e) => (e.kind === "ask_change" ? [{ id: e.id, count: e.count, drawn: e.drawn }] : [])),
    refused: () => events.flatMap((e) => (e.kind === "refused" ? [e.message] : [])),
    drop: () => { hub.leave(conn); client.closed(); },
  };
}
const assistantOf = (person: Actor, run = "run-1") => agentActor(person.id, run, `${person.name}'s assistant`);
const place = { at: { x: 1000, y: 2000, z: 1600 }, facing: ["wall-1"] };

async function meeting() {
  const { main: { hub, store } } = await startHost();
  const a = connect(hub, avery, "a");
  const b = connect(hub, jordan, "b");
  await settle();
  for (const p of [a, b]) await p.say({ kind: "join", start: true });
  return { hub, store, a, b };
}

it("wakes only that person's own assistant, and shows the others that it is at work", async () => {
  const { hub, store, a, b } = await meeting();
  const before = (await store.head()).revision;
  const mine = connect(hub, assistantOf(avery), "agent-a");
  const theirs = connect(hub, assistantOf(jordan), "agent-b");
  await settle();
  const heard = mine.client.listenForAsks(50_000);
  let other: HeardAsks | null = null;
  void theirs.client.listenForAsks(50_000).then((heard) => { other = heard; }, () => undefined);
  await settle();
  await a.say({ kind: "ask", text: "  put a door here ", place });
  const { asks: [ask] } = await heard;
  expect(ask).toMatchObject({ text: "put a door here", place });
  expect(other).toBeNull();
  expect(b.sees()).toEqual([{ id: ask?.id, from: "a", state: "working", text: "put a door here" }]);
  // Where they stand is for their assistant alone.
  expect(JSON.stringify(b.sees())).not.toContain("wall-1");
  expect(await mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a door" })).toBe(true);
  expect(b.sees()).toMatchObject([{ state: "ready", change: "Add a door" }]);
  expect(await theirs.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Not mine" })).toBe(false);
  expect(b.sees()).toMatchObject([{ change: "Add a door" }]);
  // Asking and reporting save nothing.
  expect((await store.head()).revision).toBe(before);
  theirs.drop();
});

it("keeps a request until the assistant comes, and forgets it when it is taken back", async () => {
  const { hub, a, b } = await meeting();
  await a.say({ kind: "ask", text: "one" });
  expect(a.sees()).toMatchObject([{ state: "waiting" }]);
  await a.say({ kind: "ask", text: "two" });
  const mine = connect(hub, assistantOf(avery), "agent-a");
  await settle();
  const { asks } = await mine.client.listenForAsks(0);
  expect(asks.map((ask) => ask.text)).toEqual(["two"]);
  await a.say({ kind: "withdraw" });
  expect(b.sees()).toEqual([]);
  expect(await mine.client.reportAsk(asks[0]?.id ?? "", { state: "ready" })).toBe(false);
  expect((await mine.client.listenForAsks(0)).asks).toEqual([]);
});

it("hands a request out twice, in case the first answer was lost, then says it stopped", async () => {
  const { hub, a } = await meeting();
  await a.say({ kind: "ask", text: "a slide" });
  const mine = connect(hub, assistantOf(avery), "agent-a");
  await settle();
  expect((await mine.client.listenForAsks(0)).asks[0]?.again).toBeUndefined();
  expect((await mine.client.listenForAsks(0)).asks[0]?.again).toBe(true);
  expect((await mine.client.listenForAsks(0)).asks).toEqual([]);
  expect(a.sees()).toMatchObject([{ state: "stopped" }]);
});

describe("a change that was brought", () => {
  async function brought() {
    const { hub, store, a, b } = await meeting();
    await a.say({ kind: "ask", text: "a level" });
    const mine = connect(hub, assistantOf(avery), "agent-a");
    await settle();
    const { asks: [ask] } = await mine.client.listenForAsks(0);
    await mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a level" });
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    const save = async (who: ReturnType<typeof connect>, label: string) => {
      const from = (await store.head()).revision;
      who.client.submit({ type: "batch_edits", label, commands: [{ type: "create_level", levelId: `level-${from}`, name: `Level ${from}`, elevationMm: 9000 + from * 1000 }] });
      await settle();
      expect((await store.head()).revision).toBe(from + 1);
    };
    return { hub, a, b, mine, save };
  }

  it("is over when that change is saved, for everyone, and not when something else is", async () => {
    const { hub, a, b, mine, save } = await brought();
    await save(mine, "Something else");
    await save(b, "Add a level");
    const theirs = connect(hub, assistantOf(jordan), "agent-b");
    await settle();
    await save(theirs, "Add a level");
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    const second = connect(hub, assistantOf(avery, "run-2"), "agent-2");
    await settle();
    await save(second, "Add a level");
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    await save(mine, "Add a level");
    expect([a.sees(), b.sees()]).toEqual([[], []]);
  });

  it("shows its person alone where it is approved, and never beside a newer change", async () => {
    const { a, b, mine } = await brought();
    const [ask] = a.sees();
    const ready = (result: string) => mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a level", result });
    await ready("first");
    expect(await mine.client.reportApproval({ result: "other", at: "https://bim.example/approvals/0" })).toBe(false);
    expect(await mine.client.reportApproval({ result: "first", at: "https://bim.example/approvals/1" })).toBe(true);
    expect(a.sees()).toMatchObject([{ approval: "https://bim.example/approvals/1" }]);
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    expect(JSON.stringify(b.sees())).not.toContain("approvals");
    // The assistant changed its mind. The first is still waiting, and even has the same name.
    await ready("second");
    expect(a.sees()[0]).not.toHaveProperty("approval");
    expect(await mine.client.reportApproval({ result: "first", at: "https://bim.example/approvals/1" })).toBe(false);
    expect(a.sees()[0]).not.toHaveProperty("approval");
  });

  it("goes with the answer given where the app asked, though the assistant never hears it", async () => {
    const { hub, a, b, mine } = await brought();
    const [ask] = a.sees();
    await mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a level", result: "first" });
    await mine.client.reportApproval({ result: "first", at: "https://bim.example/approvals/1" });
    hub.approvalAnswered("2", false);
    expect(b.sees()).toMatchObject([{ state: "ready", change: "Add a level" }]);
    hub.approvalAnswered("1", false);
    expect(b.sees()).toEqual([{ id: ask?.id, from: "a", state: "stopped", text: ask?.text }]);
    expect(a.sees()).toEqual(b.sees());
    // A new one brought for the same request, and saved from the page.
    await mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a level", result: "second" });
    await mine.client.reportApproval({ result: "second", at: "https://bim.example/approvals/3" });
    hub.approvalAnswered("3", true);
    expect([a.sees(), b.sees()]).toEqual([[], []]);
  });

  it("is over when the assistant that brought it listens again, saved or not", async () => {
    const { hub, a, b, mine } = await brought();
    const another = connect(hub, assistantOf(avery, "run-2"), "agent-2");
    await settle();
    expect((await another.client.listenForAsks(0)).asks).toEqual([]);
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    expect((await mine.client.listenForAsks(0)).asks).toEqual([]);
    expect([a.sees(), b.sees()]).toEqual([[], []]);
  });
});

describe("what a ready change would do", () => {
  const level = (levelId: string, elevationMm: number): Command => ({ type: "create_level", levelId, name: levelId, elevationMm });
  const batch = (...commands: Command[]) => ({ type: "batch_edits", label: "Add a level", commands }) as Command;
  async function ready(command: Command, first: (people: Pick<Awaited<ReturnType<typeof meeting>>, "a" | "b">) => void = () => undefined) {
    const { hub, store, a, b } = await meeting();
    first({ a, b });
    b.client.submit(level("L1", 0));
    await settle();
    await a.say({ kind: "ask", text: "a level" });
    const mine = connect(hub, assistantOf(avery), "agent-a");
    await settle();
    const { asks: [ask] } = await mine.client.listenForAsks(0);
    const before = await store.head();
    await mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Add a level", command });
    await settle();
    // Worked out, never saved.
    expect(await store.head()).toEqual(before);
    return { hub, store, a, b, id: ask?.id };
  }

  it("is sent to everyone signed in to the meeting, and to whoever comes later, once each", async () => {
    const { hub, a, b, id } = await ready(batch(level("L9", 30_000), level("L10", 33_000)));
    const c = connect(hub, { id: "user:casey", name: "Casey", kind: "human" }, "c");
    await settle();
    expect(c.changes()).toEqual([]);
    await c.say({ kind: "join", start: false });
    for (const p of [a, b, c]) {
      expect(p.changes()).toEqual([{ id, count: 2, drawn: { elements: [expect.objectContaining({ id: "L9", elevationMm: 30_000 }), expect.objectContaining({ id: "L10" })], removed: [] } }]);
    }
  });

  it("restores the drawing for everyone when the person who asked returns", async () => {
    const { a, b, id } = await ready(batch(level("L9", 30_000)));
    await a.say({ kind: "leave" });
    expect(b.sees()).toEqual([]);
    await a.say({ kind: "join", start: false });
    for (const p of [a, b]) {
      expect(p.sees()).toMatchObject([{ id, state: "ready" }]);
      expect(p.changes()).toHaveLength(2);
      expect(p.changes()[1]).toEqual(p.changes()[0]);
    }
  });

  it("lets the first report claim a waiting request and keeps its drawing with that run", async () => {
    const { hub, a, b } = await meeting();
    const mine = connect(hub, assistantOf(avery), "agent-a");
    const other = connect(hub, assistantOf(avery, "run-2"), "agent-2");
    await settle();
    await a.say({ kind: "ask", text: "a level" });
    const id = a.sees()[0]?.id ?? "";
    expect(await mine.client.reportAsk(id, { state: "ready", change: "One", command: batch(level("L9", 30_000)) })).toBe(true);
    await settle();
    expect(b.changes()).toMatchObject([{ id, drawn: { elements: [{ id: "L9" }] } }]);
    const plan = jest.spyOn(Sequencer.prototype, "propose");
    expect(await other.client.reportAsk(id, { state: "ready", change: "Two", command: batch(level("L10", 33_000)) })).toBe(false);
    await settle();
    expect(plan).not.toHaveBeenCalled();
    expect((await other.client.listenForAsks(0)).asks).toEqual([]);
    expect(b.sees()).toMatchObject([{ id, state: "ready", change: "One" }]);
    expect(b.changes()).toHaveLength(1);
    await mine.client.listenForAsks(0);
    expect(b.sees()).toEqual([]);
  });

  it("is worked out again when somebody edits what it touches, and left alone otherwise", async () => {
    const { a, b, id } = await ready(batch({ type: "update_level", levelId: "L1", name: "Lobby" } as Command));
    expect(a.changes()).toMatchObject([{ id, count: 1, drawn: { elements: [{ id: "L1", name: "Lobby" }] } }]);
    b.client.submit(level("L9", 30_000));
    await settle();
    expect(a.changes()).toHaveLength(1);
    b.client.submit({ type: "update_level", levelId: "L1", elevationMm: 250 } as Command);
    await settle();
    expect(a.changes().at(-1)).toMatchObject({ count: 1, drawn: { elements: [{ id: "L1", name: "Lobby", elevationMm: 250 }] } });
    expect(a.changes()).toHaveLength(2);
  });

  it("reaches someone who has only one level open as that level's part, and the rest not even as a number", async () => {
    const slab = (elementId: string, levelId: string) => ({ type: "create_element", elementId, levelId, kind: "slab", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }] }, size: { thicknessMm: 150 } }) as Command;
    const { a, b, id } = await ready(batch(level("L9", 30_000), slab("up", "L9"), slab("down", "L1")), (people) => people.b.client.setInterest({ areas: [{ level: "L1" }] }));
    expect(a.changes()).toMatchObject([{ id, count: 3 }]);
    const [seen] = b.changes();
    expect(seen).toMatchObject({ id, drawn: { removed: [] } });
    const ids = seen?.drawn?.elements.map((el) => el.id) ?? [];
    expect(ids).toContain("down");
    expect(ids).not.toContain("up");
    expect(seen?.count).toBe(ids.length);
    b.client.setInterest({ areas: [{ level: "L1" }, { level: "L9" }] });
    await settle();
    expect(b.changes().at(-1)?.drawn?.elements.map((el) => el.id)).toContain("up");
    b.client.setInterest({ areas: [{ level: "L1" }] });
    await settle();
    expect(b.changes().at(-1)).toEqual(seen);
    expect(a.changes()).toHaveLength(1);
  });

  /** Every plan waits until the test finishes it. The first one made is `plans[0]`. */
  function slowPlans() {
    const plans: { finish: () => Promise<void> }[] = [];
    const real = Sequencer.prototype.propose;
    jest.spyOn(Sequencer.prototype, "propose").mockImplementation(async function (this: Sequencer, ...input) {
      const answer = await real.apply(this, input);
      await new Promise<void>((go) => plans.push({ finish: async () => { go(); await settle(); } }));
      return answer;
    });
    return plans;
  }
  afterEach(() => { jest.restoreAllMocks(); });

  it("is the change it is ready with now, however late an older one is worked out", async () => {
    const { hub, a, b } = await meeting();
    await a.say({ kind: "ask", text: "a level" });
    const mine = connect(hub, assistantOf(avery), "agent-a");
    await settle();
    const { asks: [ask] } = await mine.client.listenForAsks(0);
    const plans = slowPlans();
    // From two connections of the same assistant, so neither report waits for the other.
    const other = connect(hub, assistantOf(avery), "agent-a2");
    await settle();
    void mine.client.reportAsk(ask?.id ?? "", { state: "ready", change: "One", command: batch(level("ONE", 30_000)) });
    await settle();
    void other.client.reportAsk(ask?.id ?? "", { state: "ready", change: "Two", command: batch(level("TWO", 40_000)) });
    await settle();
    // The newest first where both are at work, then the old one.
    for (let i = plans.length - 1; i >= 0; i--) await plans[i]?.finish();
    for (let i = 0; i < 4; i++) await plans.at(-1)?.finish();
    expect(b.sees()).toMatchObject([{ state: "ready", change: "Two" }]);
    expect(b.changes().map((c) => c.drawn?.elements.map((el) => el.id))).toEqual([["TWO"]]);
  });

  it("is worked out one at a time, and once more for all that was saved meanwhile", async () => {
    const { a, b } = await ready(batch({ type: "update_level", levelId: "L1", name: "Lobby" } as Command));
    const plans = slowPlans();
    for (const elevationMm of [100, 200, 300, 400, 500]) {
      b.client.submit({ type: "update_level", levelId: "L1", elevationMm } as Command);
      await settle();
    }
    expect(plans).toHaveLength(1);
    await plans[0]?.finish();
    expect(plans).toHaveLength(2);
    await plans[1]?.finish();
    expect(plans).toHaveLength(2);
    expect(a.changes().at(-1)).toMatchObject({ drawn: { elements: [{ id: "L1", name: "Lobby", elevationMm: 500 }] } });
  });

  it("goes from everyone the moment its person says no, and only that change", async () => {
    const { hub, a, b } = await meeting();
    await a.say({ kind: "ask", text: "a level" });
    const mine = connect(hub, assistantOf(avery), "agent-a");
    const another = connect(hub, assistantOf(avery, "run-2"), "agent-2");
    await settle();
    const { asks: [ask] } = await mine.client.listenForAsks(0);
    const id = ask?.id ?? "";
    await mine.client.reportAsk(id, { state: "ready", change: "Add a level", result: "hash-1", command: batch(level("L9", 30_000)) });
    await settle();
    expect(b.changes()).toHaveLength(1);
    expect(await mine.client.reportAsk(null, { state: "stopped", result: "hash-0" })).toBe(false);
    expect(await mine.client.reportAsk(null, { state: "stopped" })).toBe(false);
    expect(await another.client.reportAsk(null, { state: "stopped", result: "hash-1" })).toBe(false);
    expect(b.sees()).toMatchObject([{ state: "ready" }]);
    expect(await mine.client.reportAsk(null, { state: "stopped", result: "hash-1" })).toBe(true);
    for (const p of [a, b]) expect(p.sees()).toEqual([{ id, from: "a", state: "stopped", text: "a level" }]);
    // Whoever comes later isn't sent it either, and they can ask again.
    const c = connect(hub, { id: "user:casey", name: "Casey", kind: "human" }, "c");
    await settle();
    await c.say({ kind: "join", start: false });
    expect(c.changes()).toEqual([]);
    await a.say({ kind: "ask", text: "a lower level" });
    expect(b.sees()).toMatchObject([{ state: "waiting", text: "a lower level" }]);
  });

  it("says so when it can't be saved as the model is", async () => {
    const { a, b, id } = await ready(batch({ type: "update_level", levelId: "not-here", name: "Lobby" } as Command));
    for (const p of [a, b]) expect(p.changes()).toEqual([{ id, count: 0, drawn: null }]);
  });

  it("works nothing out for an assistant whose person asked for nothing", async () => {
    const { hub, a, b } = await meeting();
    const mine = connect(hub, assistantOf(avery), "agent-a");
    await settle();
    expect(await mine.client.reportAsk("made-up", { state: "ready", command: batch(level("L9", 30_000)) })).toBe(false);
    await settle();
    expect([a.changes(), b.changes()]).toEqual([[], []]);
  });
});

it("leaves a request with the assistant that took it, when the person has two", async () => {
  const { hub, a } = await meeting();
  const [first, second] = [connect(hub, assistantOf(avery, "run-1"), "agent-1"), connect(hub, assistantOf(avery, "run-2"), "agent-2")];
  await settle();
  await a.say({ kind: "ask", text: "a slide" });
  expect((await first.client.listenForAsks(0)).asks).toHaveLength(1);
  expect(await second.client.reportAsk(a.sees()[0]?.id ?? "", { state: "working" })).toBe(false);
  for (let i = 0; i < 3; i++) expect((await second.client.listenForAsks(0)).asks).toEqual([]);
  expect(a.sees()).toMatchObject([{ state: "working" }]);
});

it("holds one call for each person, and lets go of it when the assistant leaves", async () => {
  const { hub, a } = await meeting();
  const first = connect(hub, assistantOf(avery, "run-1"), "agent-1");
  const second = connect(hub, assistantOf(avery, "run-2"), "agent-2");
  await settle();
  const older = first.client.listenForAsks(50_000);
  await settle();
  const newer = second.client.listenForAsks(50_000);
  // Told so, or two assistants that both listened again would go on ending each other's calls.
  expect(await older).toEqual({ asks: [], replaced: true });
  second.drop();
  await expect(newer).rejects.toThrow("Lost the connection");
  await a.say({ kind: "ask", text: "still here?" });
  expect(a.sees()).toMatchObject([{ state: "waiting" }]);
});

it("is for people in the meeting who may edit, and a person can't listen as an assistant", async () => {
  const { hub, a, b } = await meeting();
  const looks = connect(hub, { id: "user-lee", name: "Lee", kind: "human" }, "c", { canWrite: false });
  const outside = connect(hub, { id: "user-sam", name: "Sam", kind: "human" }, "d");
  await settle();
  await looks.say({ kind: "join", start: false });
  await looks.say({ kind: "ask", text: "a pool" });
  await outside.say({ kind: "ask", text: "a pool" });
  expect(looks.refused()).toEqual(["You need to be able to edit this project to ask for a change."]);
  expect(outside.refused()).toEqual(["You aren't in the meeting."]);
  expect(a.sees()).toEqual([]);
  await expect(b.client.listenForAsks(0)).rejects.toThrow("Only a person's own assistant");
});

it("shows a late arrival what is open, and nobody a request whose person left", async () => {
  const { hub, a, b } = await meeting();
  await a.say({ kind: "ask", text: "a ramp" });
  const late = connect(hub, { id: "user-lee", name: "Lee", kind: "human" }, "c", { canWrite: false });
  await settle();
  await late.say({ kind: "join", start: false });
  expect(late.sees()).toMatchObject([{ from: "a", text: "a ramp" }]);
  await a.say({ kind: "leave" });
  expect(b.sees()).toEqual([]);
  // Back a moment later, with the request still open.
  await a.say({ kind: "join", start: false });
  expect(b.sees()).toMatchObject([{ from: "a", text: "a ramp" }]);
});

it("sends nothing about requests to a meeting where nobody asks", async () => {
  const { a, b } = await meeting();
  await b.say({ kind: "leave" });
  expect([a.told(), b.told()]).toEqual([0, 0]);
});

describe("without a hub", () => {
  const person = (id: string, more: Partial<AskPerson> = {}): AskPerson => ({ id, actorId: `account-${id}`, verified: true, ...more });
  function book(people: readonly AskPerson[]) {
    let now = 1_000_000;
    const sent = new Map<string, readonly MeetingAsk[]>();
    const asks = new AskBook({ people: () => people, asSeenBy: (_, cs) => cs, plan: () => Promise.resolve(null), now: () => now, send: (id, event) => { if (event.kind === "asks") sent.set(id, event.asks); } });
    const listen = (hearer: string | null, run = "run-1") => {
      let heard: readonly HeardAsk[] = [];
      asks.handle("agent", run, hearer, { type: "asks_listen", requestId: "r", waitMs: 0 }, (m) => { if (m.type === "asks_heard") heard = m.asks; });
      return heard;
    };
    return { asks, sent, listen, later: (ms: number) => { now += ms; } };
  }

  it("goes from a quiet room once it is too old", () => {
    jest.useFakeTimers();
    try {
      const host = person("a");
      const { asks, sent, later } = book([host]);
      asks.act(host, { kind: "ask", text: "add a door" });
      expect(sent.get("a")).toHaveLength(1);
      later(31 * 60_000);
      jest.advanceTimersByTime(31 * 60_000);
      expect(sent.get("a")).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("tells a guest nothing of it", () => {
    const [host, guest] = [person("a"), person("g", { guest: true })];
    const { asks, sent, listen } = book([host, guest]);
    asks.act(host, { kind: "ask", text: "move the safe behind the hidden door" });
    const [ask] = listen("account-a");
    asks.handle("agent", "run-1", "account-a", { type: "ask_report", requestId: "r", id: ask?.id ?? "", state: "ready", change: "Move the safe" }, () => undefined);
    expect(sent.get("a")).toEqual([{ id: ask?.id, from: "a", state: "ready", text: "move the safe behind the hidden door", change: "Move the safe" }]);
    expect(sent.has("g")).toBe(false);
  });

  it("sends each person the part of a change that is theirs to see, and a guest nothing of it", async () => {
    const [host, part, guest] = [person("a"), person("p"), person("g", { guest: true })];
    const got = new Map<string, MeetingEvent[]>();
    const wall = (id: string, pad = "") => ({ id, kind: "wall", pad });
    const changeset = (elements: readonly object[]) => ({ elements, readSet: {}, removedIds: ["old"] }) as unknown as Changeset;
    let would: Changeset;
    const asks = new AskBook({
      people: () => [host, part, guest], now: () => 1_000_000, plan: () => Promise.resolve(would),
      send: (id, event) => { got.set(id, [...(got.get(id) ?? []), event]); },
      asSeenBy: (id, cs) => (id === "p" ? { elements: cs.elements.slice(0, 1) } : cs),
    });
    const show = async (elements: readonly object[]) => {
      got.clear();
      asks.act(host, { kind: "ask", text: "build it" });
      let id = "";
      asks.handle("agent", "run-1", "account-a", { type: "asks_listen", requestId: "r", waitMs: 0 }, (m) => { if (m.type === "asks_heard") id = m.asks[0]?.id ?? ""; });
      asks.handle("agent", "run-1", "account-a", { type: "ask_report", requestId: "r", id, state: "ready", change: "Hide the safe" }, () => undefined);
      would = changeset(elements);
      asks.propose(id, {} as Command, avery);
      await settle();
      return (who: string) => (got.get(who) ?? []).flatMap((e) => (e.kind === "ask_change" ? [{ count: e.count, drawn: e.drawn }] : []));
    };
    const small = await show([wall("w1"), wall("w2")]);
    expect(small("a")).toEqual([{ count: 3, drawn: { elements: [wall("w1"), wall("w2")], removed: ["old"] } }]);
    expect(small("p")).toEqual([{ count: 1, drawn: { elements: [wall("w1")], removed: [] } }]);
    expect(got.has("g")).toBe(false);
    // Too many elements, and a few very heavy ones.
    expect((await show(Array.from({ length: 2_001 }, (_, i) => wall(`w${i}`))))("a")).toEqual([{ count: 2_002, drawn: null }]);
    expect((await show([wall("w1", "x".repeat(2_100_000))]))("a")).toEqual([{ count: 2, drawn: null }]);
  });

  it("keeps people the server can't name apart from those it can", () => {
    const [named, local] = [person("a"), person("l", { verified: false })];
    const { asks, listen } = book([named, local]);
    asks.act(named, { kind: "ask", text: "named" });
    asks.act(local, { kind: "ask", text: "local" });
    expect(listen(null).map((ask) => ask.text)).toEqual(["local"]);
    expect(listen("account-l")).toEqual([]);
    expect(listen("account-a").map((ask) => ask.text)).toEqual(["named"]);
  });

  it("forgets a request after half an hour, and slows down someone who asks without end", () => {
    const a = person("a");
    const { asks, listen, later } = book([a]);
    expect(Array.from({ length: 7 }, () => asks.act(a, { kind: "ask", text: "again" }) === null)).toEqual([true, true, true, true, true, false, false]);
    later(31 * 60_000);
    expect(listen("account-a")).toEqual([]);
    expect(asks.act(a, { kind: "ask", text: "and again" })).toBeNull();
  });
});
