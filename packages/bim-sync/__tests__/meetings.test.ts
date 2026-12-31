/** @jest-environment node */
import type { Actor } from "@permitzip/bim-kernel";
import { MEETING_MAX_PEOPLE, MEETINGS_FEATURE, MeetingRoom, SyncClient, serverProtocol, type ConnectionPrincipal, type MeetingAct, type MeetingEvent, type MeetingServerMessage, type SyncHub } from "../src";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

const person = (id: string): Actor => ({ id, name: id, kind: "human" });

function join(hub: SyncHub, actor: Actor, id: string, principal: Partial<ConnectionPrincipal> = {}) {
  const heard: MeetingServerMessage[] = [];
  let waiting = 0;
  const conn = { id, send: (data: string) => client.receive(data), waitingBytes: () => waiting };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) },
    actor, { onMeeting: (m) => heard.push(m) }, 60_000, { modelId: "site-1", meter: null },
  );
  hub.join(conn, { actorId: actor.id, displayName: `Account ${actor.id}`, canWrite: false, ...principal });
  client.opened();
  const events = () => heard.flatMap((m) => (m.type === "meeting" ? [m.event] : []));
  return {
    id, client, conn,
    say: async (act: MeetingAct) => { client.meet(act); await settle(); },
    events,
    last: <K extends MeetingEvent["kind"]>(kind: K) => events().filter((e): e is Extract<MeetingEvent, { kind: K }> => e.kind === kind).at(-1),
    count: () => heard.filter((m) => m.type === "meeting_status").at(-1),
    forget: () => { heard.length = 0; },
    fallBehind: (bytes: number) => { waiting = bytes; },
  };
}

async function room() {
  const host = await startHost();
  const hub = host.main.hub;
  const a = join(hub, avery, "a");
  const b = join(hub, jordan, "b");
  const c = join(hub, person("casey"), "c");
  await settle();
  return { host, hub, a, b, c };
}
const offer: MeetingAct = { kind: "signal", to: "b", data: { type: "offer", sdp: "v=0" } };

it("starts from any project page, tells everyone with the model open, and gives a late arrival all of it at once", async () => {
  const { host, hub, a, b, c } = await room();
  const before = (await host.main.store.head()).revision;
  expect(hub.meetingPeople()).toBe(0);
  expect(c.count()).toBeUndefined();
  await a.say({ kind: "join", start: true });
  expect(a.last("state")).toMatchObject({ you: "a", host: "a", people: [{ id: "a", muted: true }] });
  expect(c.count()).toEqual({ type: "meeting_status", people: 1 });
  expect(c.events()).toEqual([]);
  await a.say({ kind: "flags", muted: false, talking: true });
  a.forget();
  await b.say({ kind: "join", start: true });
  expect(b.events()).toHaveLength(1);
  expect(b.last("state")).toMatchObject({ you: "b", host: "a", people: [{ id: "a", muted: false, talking: true }, { id: "b" }] });
  expect(a.events()).toEqual([{ kind: "person", person: expect.objectContaining({ id: "b" }) }]);
  const later = join(hub, person("drew"), "d");
  await settle();
  expect(later.count()).toEqual({ type: "meeting_status", people: 2 });
  await a.say({ kind: "leave" });
  await b.say({ kind: "leave" });
  expect(c.count()).toEqual({ type: "meeting_status", people: 0 });
  expect((await host.main.store.head()).revision).toBe(before);
});

it("names people from the host's account records, whatever their page says", async () => {
  const { hub, a } = await room();
  const liar = join(hub, { id: "user-lee", name: "Avery", kind: "human" }, "lee");
  const unnamed = join(hub, { id: "user-sam", name: "Avery", kind: "human" }, "sam", { displayName: undefined });
  await settle();
  for (const p of [a, liar, unnamed]) await p.say({ kind: "join", start: true });
  expect(a.events().flatMap((e) => (e.kind === "person" ? [[e.person.actorId, e.person.name]] : []))).toEqual([["user-lee", "Account user-lee"], ["user-sam", "Project member"]]);
});

it("passes hosting to whoever has been in longest, and back to the starter when they return", async () => {
  const { hub, a, b, c } = await room();
  for (const p of [a, b, c]) await p.say({ kind: "join", start: true });
  hub.leave(a.conn);
  expect(b.last("host")).toEqual({ kind: "host", id: "b" });
  expect(c.last("host")).toEqual({ kind: "host", id: "b" });
  await c.say({ kind: "mute", id: "b" });
  expect(c.last("refused")).toMatchObject({ act: "mute" });
  const back = join(hub, avery, "a2");
  await settle();
  await back.say({ kind: "join", start: false });
  expect(back.last("state")?.host).toBe("a2");
  expect(c.last("host")).toEqual({ kind: "host", id: "a2" });
});

it("does not restart an ended meeting for a page that comes back", async () => {
  const { hub, a } = await room();
  await a.say({ kind: "join", start: false });
  expect(a.last("over")).toEqual({ kind: "over", reason: "ended" });
  expect(hub.meetingPeople()).toBe(0);
});

it("relays signals only between people who are both in, stamped with the real sender", async () => {
  const { a, b, c } = await room();
  await a.say(offer);
  await b.say({ kind: "join", start: true });
  await a.say(offer);
  expect(b.last("signal")).toBeUndefined();
  await a.say({ kind: "join", start: true });
  await a.say(offer);
  expect(b.last("signal")).toEqual({ kind: "signal", from: "a", data: { type: "offer", sdp: "v=0" } });
  await b.say({ kind: "signal", to: "c", data: { type: "answer", sdp: "v=0" } });
  expect(c.events()).toEqual([]);
});

it("cuts a removed or revoked person off at once, and keeps a removed account out until the meeting ends", async () => {
  const { hub, a, b, c } = await room();
  for (const p of [a, b, c]) await p.say({ kind: "join", start: true });
  await b.say({ kind: "remove", id: "c" });
  expect(b.last("refused")).toMatchObject({ act: "remove" });
  await a.say({ kind: "remove", id: "b" });
  expect(b.last("over")).toEqual({ kind: "over", reason: "removed" });
  hub.revoke("c", "Your access was removed.");
  expect(c.last("over")).toEqual({ kind: "over", reason: "access" });
  b.forget();
  c.forget();
  await a.say(offer);
  await a.say({ kind: "signal", to: "c", data: { type: "offer", sdp: "v=0" } });
  await a.say({ kind: "chat", text: "just us" });
  await a.say({ kind: "gather" });
  await a.say({ kind: "flags", muted: false, talking: false });
  expect([...b.events(), ...c.events()]).toEqual([]);
  expect(a.events().filter((e) => e.kind === "gone").map((e) => e.id)).toEqual(["b", "c"]);
  const again = join(hub, jordan, "b2");
  await settle();
  await again.say({ kind: "join", start: true });
  expect(again.last("refused")?.message).toContain("removed you");
  await c.say({ kind: "join", start: true });
  expect(hub.meetingPeople()).toBe(1);
  await a.say({ kind: "end" });
  await again.say({ kind: "join", start: true });
  expect(again.last("state")?.host).toBe("b2");
});

it("lets the host mute people and call them over, and only the host or the model's owner end it", async () => {
  const { hub, a, b, c } = await room();
  const owner = join(hub, person("owner"), "o", { canManage: true });
  await settle();
  for (const p of [a, b, c]) await p.say({ kind: "join", start: true });
  await b.say({ kind: "flags", muted: false, talking: true });
  await a.say({ kind: "mute", id: "b" });
  expect(b.last("muted")).toEqual({ kind: "muted" });
  expect(c.last("person")?.person).toMatchObject({ id: "b", muted: true, talking: false });
  await a.say({ kind: "gather" });
  expect(b.last("gather")).toEqual({ kind: "gather", to: "a" });
  expect(a.last("gather")).toBeUndefined();
  for (const act of [{ kind: "gather" }, { kind: "end" }] as const) {
    await c.say(act);
    expect(c.last("refused")).toMatchObject({ act: act.kind });
  }
  expect(hub.meetingPeople()).toBe(3);
  await owner.say({ kind: "end" });
  for (const p of [a, b, c]) expect(p.last("over")).toEqual({ kind: "over", reason: "ended" });
  expect(owner.count()).toEqual({ type: "meeting_status", people: 0 });
});

it("moves the same account to its newest tab instead of adding it twice", async () => {
  const { hub, a, b } = await room();
  await a.say({ kind: "join", start: true });
  await b.say({ kind: "join", start: true });
  const phone = join(hub, avery, "a-phone");
  await settle();
  await phone.say({ kind: "join", start: true });
  expect(a.last("over")).toEqual({ kind: "over", reason: "moved" });
  expect(phone.last("state")).toMatchObject({ host: "a-phone", people: [{ id: "b" }, { id: "a-phone" }] });
  // The new place says which one it takes, and comes first, so nobody is told that Avery left or joined.
  expect(b.events().slice(-3)).toMatchObject([{ kind: "person", person: { id: "a-phone" }, was: "a" }, { kind: "gone", id: "a" }, { kind: "host", id: "a-phone" }]);
  expect(hub.meetingPeople()).toBe(2);
});

it("caps people, message sizes, bursts and how far behind a listener may fall", async () => {
  const { hub, a, b } = await room();
  const crowd = Array.from({ length: MEETING_MAX_PEOPLE - 2 }, (_, i) => join(hub, person(`p${i}`), `p${i}`));
  await settle();
  for (const p of [a, b, ...crowd]) await p.say({ kind: "join", start: true });
  const extra = join(hub, person("extra"), "x");
  await settle();
  await extra.say({ kind: "join", start: true });
  expect(extra.last("refused")?.message).toContain("full");
  expect(hub.meetingPeople()).toBe(MEETING_MAX_PEOPLE);

  const got = () => b.events().filter((e) => e.kind === "signal").length;
  await a.say({ kind: "signal", to: "b", data: { type: "offer", sdp: "x".repeat(20_000) } });
  expect(got()).toBe(0);
  b.fallBehind(2 * 1024 * 1024);
  await a.say(offer);
  expect(got()).toBe(0);
  b.fallBehind(0);
  for (let i = 0; i < 400; i++) a.client.meet(offer);
  await settle();
  await settle();
  expect(got()).toBeGreaterThanOrEqual(300);
  expect(got()).toBeLessThan(340);
  expect(a.last("refused")).toMatchObject({ act: "signal" });
  b.forget();
  for (let i = 0; i < 12; i++) a.client.meet({ kind: "chat", text: `line ${i}` });
  await settle();
  expect(b.events().filter((e) => e.kind === "chat").length).toBeLessThan(8);
  expect(a.last("refused")).toMatchObject({ act: "chat" });
});

it("sends nothing to an older page or a script, and an older server is never asked", async () => {
  const { hub, a } = await room();
  const heard: string[] = [];
  const old = { id: "old", send: (data: string) => void heard.push(data) };
  hub.join(old, { actorId: "user-old", canWrite: true });
  const features = serverProtocol().features.filter((f) => f !== MEETINGS_FEATURE);
  await hub.handle(old, JSON.stringify({ type: "hello", actor: person("user-old"), lastRevision: -1, protocol: { version: 1, features } }));
  const script = join(hub, { id: "agent:user-avery:1", name: "Script", kind: "agent" }, "script", { actorKind: "agent" });
  await settle();
  await a.say({ kind: "join", start: true });
  expect(heard.some((raw) => raw.includes('"meeting'))).toBe(false);
  await script.say({ kind: "join", start: true });
  expect(script.last("refused")?.message).toContain("people");
  expect(script.count()).toBeUndefined();

  const sent: string[] = [];
  const client = new SyncClient({ send: (data) => void sent.push(data), close() {} }, avery, {}, 60_000, { modelId: "site-1", meter: null });
  client.opened();
  const welcome = heard.find((raw) => raw.startsWith('{"type":"welcome"'));
  client.receive(JSON.stringify({ ...(JSON.parse(welcome ?? "{}") as object), protocol: { version: 1, features } }));
  sent.length = 0;
  expect(client.meet({ kind: "join", start: true })).toBe(false);
  expect(sent).toEqual([]);
});

it("keeps meetings on different copies apart", async () => {
  const one = await room();
  const two = await room();
  await one.a.say({ kind: "join", start: true });
  await two.b.say({ kind: "join", start: true });
  await one.a.say(offer);
  await one.a.say({ kind: "chat", text: "only here" });
  expect(two.b.events().map((e) => e.kind)).toEqual(["state"]);
  expect(two.b.last("state")?.host).toBe("b");
});

it("lets a server-admitted guest into a meeting that is on, who never starts, hosts or outlasts it", () => {
  const heard = new Map<string, MeetingEvent[]>();
  const room = new MeetingRoom({
    send: (id, message) => {
      if (message.type === "meeting") heard.set(id, [...(heard.get(id) ?? []), message.event]);
    },
    announce: () => undefined, behind: () => false, now: () => 0, voice: () => true,
  });
  const member = (actorId: string) => ({ actorId, name: actorId, verified: true, manages: false });
  // Even one wrongly marked as managing the model gets nothing a guest shouldn't have.
  const guest = { actorId: "guest-1", name: "Sam at the front desk", verified: true, manages: true, guest: true };
  const last = (id: string) => heard.get(id)?.at(-1);

  room.handle("g", guest, { kind: "join", start: true });
  expect(last("g")).toEqual({ kind: "over", reason: "ended" });
  expect(room.people()).toBe(0);

  room.handle("a", member("avery"), { kind: "join", start: true });
  room.handle("g", guest, { kind: "join", start: false });
  expect(last("g")).toMatchObject({ kind: "state", host: "a", canEnd: false });
  expect(last("a")).toMatchObject({ kind: "person", person: { id: "g", name: "Sam at the front desk", guest: true } });
  room.handle("b", member("blake"), { kind: "join", start: false });
  room.handle("g", guest, { kind: "end" });
  expect(last("g")).toMatchObject({ kind: "refused", act: "end" });
  room.handle("g", guest, { kind: "signal", to: "a", data: { type: "retry" } });
  expect(last("a")).toEqual({ kind: "signal", from: "g", data: { type: "retry" } });

  // The guest joined before Blake, and hosting still passes to Blake.
  room.gone("a");
  expect(last("b")).toEqual({ kind: "host", id: "b" });
  room.handle("b", member("blake"), { kind: "remove", id: "g" });
  room.handle("g", guest, { kind: "join", start: false });
  expect(last("g")).toMatchObject({ kind: "refused", act: "join" });
  room.handle("h", { ...guest, actorId: "guest-2" }, { kind: "join", start: false });
  room.gone("b");
  expect(last("h")).toEqual({ kind: "over", reason: "ended" });
  expect(room.people()).toBe(0);
});

it("gives everyone in one voice key, a new one when somebody is out, and never the new one to them", async () => {
  const { hub, a, b, c } = await room();
  await a.say({ kind: "join", start: true });
  const first = a.last("state")?.voiceKey;
  expect(first).toMatchObject({ epoch: 1 });
  expect(Buffer.from(first?.key ?? "", "base64")).toHaveLength(32);
  await b.say({ kind: "join", start: true });
  await c.say({ kind: "join", start: true });
  expect([b.last("state")?.voiceKey, c.last("state")?.voiceKey]).toEqual([first, first]);

  const newest = [first?.key];
  const out = async (go: () => unknown, epoch: number, inside: readonly (typeof a)[], outside: typeof a) => {
    outside.forget();
    await go();
    await settle();
    const now = inside[0]?.last("key")?.voiceKey;
    expect(now?.epoch).toBe(epoch);
    expect(newest).not.toContain(now?.key);
    newest.push(now?.key);
    for (const p of inside) expect(p.last("key")?.voiceKey).toEqual(now);
    expect(JSON.stringify(outside.events())).not.toContain(now?.key);
    expect(outside.last("key")).toBeUndefined();
  };
  await out(() => c.say({ kind: "leave" }), 2, [a, b], c);
  await c.say({ kind: "join", start: true });
  expect(c.last("state")?.voiceKey?.epoch).toBe(2);
  await out(() => a.say({ kind: "remove", id: "c" }), 3, [a, b], c);
  await out(() => hub.revoke("b", "No longer shared"), 4, [a], b);
});

it("names a voice afresh on every join, even on the same connection", async () => {
  const { a, b } = await room();
  await a.say({ kind: "join", start: true });
  await b.say({ kind: "join", start: true });
  const voice = () => b.last("state")?.people.find((p) => p.id === "b")?.voice;
  const names = [voice()];
  await b.say({ kind: "join", start: true });
  names.push(voice());
  expect(a.last("person")?.person.voice).toBe(names[1]);
  await b.say({ kind: "leave" });
  await b.say({ kind: "join", start: true });
  names.push(voice());
  expect(new Set(names).size).toBe(3);
});

it("with voice turned off hands out no key and passes no connection notes, and the rest works", () => {
  const sent: Array<{ to: string; event: MeetingEvent }> = [];
  const meeting = new MeetingRoom({
    send: (to, message) => { if (message.type === "meeting") sent.push({ to, event: message.event }); },
    announce: () => undefined, behind: () => false, now: () => 1, voice: () => false,
  });
  const actor = (id: string) => ({ actorId: id, name: id, verified: true, manages: false });
  meeting.handle("a", actor("a"), { kind: "join", start: true });
  meeting.handle("b", actor("b"), { kind: "join", start: true });
  meeting.handle("a", actor("a"), offer);
  meeting.handle("a", actor("a"), { kind: "gather" });
  meeting.handle("a", actor("a"), { kind: "chat", text: "No sound needed" });
  meeting.handle("b", actor("b"), { kind: "leave" });
  expect(sent.map(({ event }) => event.kind)).toEqual(["state", "state", "person", "gather", "chat", "chat", "over", "gone"]);
  expect(JSON.stringify(sent)).not.toContain("voiceKey");
});

it("only the host shares a cost snapshot with current attendees and can clear it", async () => {
  const { a, b, c } = await room();
  const estimate = { basis: "allowances" as const, currency: "USD", missing: 1, warnings: 0,
    rows: [{ name: "Site", labor: 1100, material: 900, other: 50, unsplit: 0 }] };
  await a.say({kind:"join", start:true});
  await b.say({kind:"join", start:false});
  await b.say({kind:"estimate", estimate});
  expect(b.last("refused")?.act).toEqual("estimate");
  expect(a.last("estimate")).toBeUndefined();
  await a.say({kind:"estimate", estimate});
  expect(b.last("estimate")?.estimate).toEqual(estimate);
  expect(c.last("estimate")).toBeUndefined();
  await c.say({kind:"join", start:false});
  expect(c.last("estimate")).toBeUndefined();
  await a.say({kind:"estimate", estimate:null});
  expect(b.last("estimate")?.estimate).toBeNull();
  await a.say({kind:"end"});
});
