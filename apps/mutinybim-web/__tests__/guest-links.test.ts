/**
 * @jest-environment node
 *
 * Guest links on the hosted app: who can make one, who it lets in, and that
 * they are out at once when it ends. What a guest may say and hear once in is
 * tested in packages/bim-sync.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { asElementId, type Command } from "@permitzip/bim-kernel";
import { clientProtocol, GUEST_OUT } from "@permitzip/bim-sync";
import type { MeetingAct } from "@permitzip/bim-sync/meetings";
import WebSocket from "ws";
import { createApp, type App } from "../src/app";
import { GuestLinks, MAX_GUESTS } from "../src/guest-links";
import { GUEST_CLOSED, GUEST_LINE } from "../src/walk-contract";
import type { WebConfig } from "../src/config";
import { shareByInvitation } from "../__fixtures__/invitation";

let dataDir = "";
let app: App;
let base = "";
let relays = 0;
const sockets: WebSocket[] = [];

const config = (port: number): WebConfig => ({
  port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false,
  meetingIce: () => {
    relays += 1;
    return Promise.resolve([{ urls: "turn:relay.example.test", username: "short", credential: "lived" }]);
  },
});

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-guests-"));
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), { editor: false });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
}, 60_000);
afterEach(() => { for (const ws of sockets.splice(0)) ws.terminate(); });
afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

const send = (pathname: string, body: unknown, cookie = "", origin = base) =>
  fetch(base + pathname, { method: "POST", redirect: "manual", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
const form = (pathname: string, fields: Record<string, string>, cookie = "") =>
  fetch(base + pathname, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

async function signUp(name: string): Promise<{ cookie: string; id: string }> {
  const email = `${name.toLowerCase()}@example.test`;
  const cookie = (await form("/signup", { name, email, password: "correct-horse" })).headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
  const account = await app.db.userByEmail(email);
  if (!cookie || !account) throw new Error("no session");
  return { cookie, id: account.id };
}

interface Told { readonly type: string; readonly [key: string]: unknown }

/** One page's line: a member's (cookie) or a guest's (session). */
async function line(hello: object, options: { cookie?: string; session?: string; origin?: string }) {
  const protocols = options.session ? [GUEST_LINE, options.session] : [];
  const ws = new WebSocket(`${base.replace("http", "ws")}/sync`, protocols, { headers: { origin: options.origin ?? base, ...(options.cookie ? { cookie: options.cookie } : {}) } });
  sockets.push(ws);
  const heard: Told[] = [];
  let closed: { code: number; reason: string } | null = null;
  ws.on("message", (raw) => heard.push(JSON.parse(raw.toString()) as Told));
  ws.on("close", (code, reason) => { closed = { code, reason: reason.toString() }; });
  const open = await new Promise<boolean>((resolve) => {
    ws.once("open", () => resolve(true));
    ws.on("error", () => resolve(false));
  });
  const say = (message: object) => ws.send(JSON.stringify(message));
  if (open) say({ type: "hello", lastRevision: 0, protocol: clientProtocol(), ...hello });
  return {
    open, heard, say, protocol: ws.protocol,
    closed: () => closed,
    act: (act: MeetingAct) => say({ type: "meeting", act }),
    of: (type: string) => heard.filter((m) => m.type === type),
    async until(done: () => boolean): Promise<void> {
      for (let i = 0; i < 400; i += 1) {
        if (done()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`waited too long; heard ${JSON.stringify(heard).slice(0, 2000)}`);
    },
  };
}

const nobody = { id: "someone", name: "Someone", kind: "human" };
const asGuest = (session: string, origin?: string) => line({ actor: nobody, modelId: "another-model" }, { session, ...(origin ? { origin } : {}) });

interface Active { readonly key: string; readonly expires: number; readonly leftOut: unknown; readonly linkedModels: number }
async function copyLink(modelId: string, cookie: string): Promise<Active> {
  const answer = await send(`/api/models/${modelId}/walk/copy`, {}, cookie);
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { active: Active }).active;
}
async function join(key: string, name: string): Promise<string> {
  const answer = await send("/api/walk/join", { key, name });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(answer.headers.has("set-cookie")).toBe(false);
  return ((await answer.json()) as { session: string }).session;
}

test("the owner's link lets people without an account into the session they are in, and ending it puts everyone out at once", async () => {
  const [owner, editor] = [await signUp("Avery"), await signUp("Blake")];
  const modelId = (await form("/models", { name: "Confidential title", start: "blank" }, owner.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  await shareByInvitation(base, dataDir, { owner: owner.cookie, recipient: editor.cookie, modelId, email: "blake@example.test", role: "edit" });
  const { main } = await app.models.host(modelId);
  const wall: Command = { type: "create_element", elementId: asElementId("wall-1"), kind: "wall", levelId: "level-1", size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } };
  expect((await main.sequencer.submit({ actor: { id: owner.id, name: "Avery", kind: "human" }, idempotencyKey: "wall", baseRevision: 0, command: wall })).status).toBe("committed");

  const at = `/api/models/${modelId}/walk/`;
  for (const action of ["copy", "status", "keep", "end"]) {
    expect((await send(at + action, {})).status).toBe(401);
    expect((await send(at + action, {}, editor.cookie)).status).toBe(403);
    expect((await send(at + action, {}, owner.cookie, "https://elsewhere.example")).status).toBe(403);
  }
  const link = await copyLink(modelId, owner.cookie);
  expect(link).toMatchObject({ key: expect.stringMatching(/^[\w-]{43}$/), leftOut: { kinds: {}, fileParts: 0, pictures: 0, sounds: 0, lamps: 0 }, linkedModels: 0 });
  // The same link again, not another one.
  expect((await copyLink(modelId, owner.cookie)).key).toBe(link.key);
  expect(await (await send(at + "status", {}, owner.cookie)).text()).not.toContain(link.key);

  expect((await send("/api/walk/join", { key: link.key, name: "  " })).status).toBe(400);
  expect((await send("/api/walk/join", { key: "x".repeat(43), name: "Sam" })).status).toBe(410);
  const session = await join(link.key, "Sam");

  // The key opens nothing by itself, and a page from another site can't use a session.
  expect((await asGuest(link.key)).open).toBe(false);
  expect((await asGuest(session, "https://elsewhere.example")).open).toBe(false);
  const host = await line({ actor: { ...nobody, id: owner.id }, modelId }, { cookie: owner.cookie });
  const guest = await asGuest(session);
  expect(guest.protocol).toBe(GUEST_LINE);
  await guest.until(() => guest.of("play_copy").length > 0);
  // Whatever model the page names, they are in the one their link is for.
  const copy = gunzipSync(Buffer.concat(guest.of("play_copy").map((m) => Buffer.from(String(m.data), "base64")))).toString();
  expect(copy).toContain("wall-1");
  for (const secret of [modelId, owner.id, "Confidential title", "avery@example.test"]) expect(copy + JSON.stringify(guest.heard)).not.toContain(secret);
  expect(guest.of("welcome")).toEqual([]);

  // Keeping it open changes when it ends and nothing else, and everyone on it hears.
  expect(guest.of("guest_link")).toHaveLength(1);
  const kept = ((await (await send(at + "keep", {}, owner.cookie)).json()) as { active: Active }).active;
  expect(kept.expires).toBeGreaterThan(link.expires);
  await guest.until(() => guest.of("guest_link").length === 2);
  expect(guest.closed()).toBeNull();
  expect((await copyLink(modelId, owner.cookie)).key).toBe(link.key);

  // Relay access comes with a place in the meeting, not with the link.
  expect((await send("/api/walk/ice", { session })).status).toBe(403);
  await host.until(() => host.of("welcome").length + host.of("welcome_part").length > 0);
  host.act({ kind: "join", start: true });
  await host.until(() => host.of("meeting").length > 0);
  guest.act({ kind: "join", start: false });
  await guest.until(() => JSON.stringify(guest.of("meeting")).includes('"kind":"state"'));
  const relay = await send("/api/walk/ice", { session });
  expect([relay.status, relay.headers.get("cache-control"), relays]).toEqual([200, "no-store", 1]);
  await host.until(() => JSON.stringify(host.of("meeting")).includes('"name":"Sam"'));
  expect(JSON.stringify(host.of("meeting"))).toContain('"guest":true');

  // The host takes one out: they are gone, they can't come back, and nobody new gets in. Whoever is in stays.
  const other = await join(link.key, "Rae");
  const stays = await asGuest(other);
  const connection = String(JSON.stringify(host.of("meeting")).match(/"id":"([\w-]+)","actorId":"guest:/)?.[1]);
  host.act({ kind: "remove", id: connection });
  await guest.until(() => guest.closed() !== null);
  expect(guest.closed()).toEqual({ code: GUEST_CLOSED, reason: GUEST_OUT.removed });
  expect((await asGuest(session)).open).toBe(false);
  expect((await send("/api/walk/ice", { session })).status).toBe(403);
  expect((await send("/api/walk/join", { key: link.key, name: "Sam again" })).status).toBe(410);
  expect(stays.closed()).toBeNull();
  const again = await copyLink(modelId, owner.cookie);
  expect(again.key).not.toBe(link.key);

  expect((await send(at + "end", {}, owner.cookie)).status).toBe(200);
  await stays.until(() => stays.closed() !== null);
  expect(stays.closed()).toEqual({ code: GUEST_CLOSED, reason: GUEST_OUT.ended });
  expect((await asGuest(other)).open).toBe(false);
  expect((await send("/api/walk/join", { key: again.key, name: "Late" })).status).toBe(410);
}, 60_000);

test("copying the saved arrival from a plan then from 3D keeps the key and connected guests", async () => {
  const owner = await signUp("Taylor");
  const modelId = (await form("/models", { name: "Walk", start: "blank" }, owner.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  const { main } = await app.models.host(modelId);
  for (const id of ["guest-start", "another"]) {
    const command: Command = { type: "create_view", viewId: asElementId(id), name: id, viewType: "three_d", props: { cropView: false } };
    const baseRevision = (await main.sequencer.head()).revision;
    expect((await main.sequencer.submit({ actor: { id: owner.id, name: "Taylor", kind: "human" }, idempotencyKey: id, baseRevision, command })).status).toBe("committed");
  }
  const link = await copyLink(modelId, owner.cookie);
  const guest = await asGuest(await join(link.key, "Sam"));
  try {
    await guest.until(() => guest.of("play_copy").length > 0);
    const copy = (startViewId: string) => send(`/api/models/${modelId}/walk/copy`, { startViewId }, owner.cookie);
    for (const view of ["guest-start", "another", "guest-start"]) {
      const reply = await copy(view);
      if (view === "another") expect(reply.status).toBe(409);
      else expect(await reply.json()).toMatchObject({ active: { key: link.key, guests: 1 } });
    }
    expect(guest.closed()).toBeNull();
    expect(guest.of("play_copy")).toHaveLength(1);
  } finally {
    await send(`/api/models/${modelId}/walk/end`, {}, owner.cookie);
  }
});

test("what a link leaves out is said as the building is now, not as it was when the link was made", async () => {
  const owner = await signUp("Quinn");
  const modelId = (await form("/models", { name: "Shed", start: "blank" }, owner.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  expect(await copyLink(modelId, owner.cookie)).toMatchObject({ leftOut: { fileParts: 0 } });
  const { main } = await app.models.host(modelId);
  const status = async () => ((await (await send(`/api/models/${modelId}/walk/status`, {}, owner.cookie)).json()) as { active: Active }).active.leftOut;
  const edit = async (idempotencyKey: string, command: Command) => {
    const { revision } = await main.sequencer.head();
    expect(await main.sequencer.submit({ actor: { id: owner.id, name: "Quinn", kind: "human" }, idempotencyKey, baseRevision: revision, command })).toMatchObject({ status: "committed" });
  };
  const until = async (fileParts: number) => {
    for (let i = 0; i < 100 && ((await status()) as { fileParts: number }).fileParts !== fileParts; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await status()).toMatchObject({ fileParts });
  };
  const partType = {
    familyName: "Statue", typeName: "Statue", category: "generic" as const, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "circle" as const, center: [0, 0] as [number, number], radius: 250 }], tagFields: [],
    geometry: [{ kind: "box" as const, center: [0, 0, 500] as [number, number, number], size: [500, 500, 1000] as [number, number, number] }],
    visualAsset: { format: "glb" as const, uri: "/api/files/statue.glb" }, source: { kind: "builtin" as const, libraryVersion: "test" },
  };
  await edit("statue", { type: "place_part", partId: asElementId("statue-1"), typeId: asElementId("statue"), partType, levelId: asElementId("level-1"), position: { x: 0, y: 0 } });
  await until(1);
  await edit("no-statue", { type: "delete_elements", ids: [asElementId("statue-1")], policy: "cascade" });
  await until(0);
}, 60_000);

test("a link made on a branch opens that branch and ends with it", async () => {
  const owner = await signUp("Casey");
  const modelId = (await form("/models", { name: "Clinic", start: "blank" }, owner.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  const host = await app.models.host(modelId);
  const actor = { id: owner.id, name: "Casey", kind: "human" as const };
  const member = await line({ actor, modelId }, { cookie: owner.cookie });
  await member.until(() => member.heard.length > 0);
  member.say({ type: "branch_create", requestId: "b", name: "Play" });
  await member.until(() => member.heard.some((m) => m.requestId === "b"));
  const [branch] = await host.registry.list(modelId);
  if (!branch) throw new Error(`no branch: ${JSON.stringify(member.heard).slice(0, 500)}`);
  const link = await copyLink(branch.modelId, owner.cookie);
  // Main has no link of its own by that.
  expect(await (await send(`/api/models/${modelId}/walk/status`, {}, owner.cookie)).json()).toEqual({ active: null });
  const guest = await asGuest(await join(link.key, "Sam"));
  await guest.until(() => guest.of("play_copy").length > 0);
  const served = await host.open(branch.modelId);
  const added = await served?.sequencer.submit({ actor, idempotencyKey: "w2", baseRevision: (await served.sequencer.head()).revision, command: { type: "create_element", elementId: asElementId("branch-wall"), kind: "wall", levelId: "level-1", size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } } });
  expect(added?.status).toBe("committed");
  await guest.until(() => JSON.stringify(guest.of("play_change")).includes("branch-wall"));
  member.say({ type: "branch_close", requestId: "c", branchId: branch.branchId });
  await guest.until(() => guest.closed() !== null);
  expect(guest.closed()).toEqual({ code: GUEST_CLOSED, reason: GUEST_OUT.ended });
}, 60_000);

test("a guest who floods the line before it is read is cut off, deleting the model puts everyone out, and one link's relay use is counted together", async () => {
  const owner = await signUp("Devon");
  const modelId = (await form("/models", { name: "Arcade", start: "blank" }, owner.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  const { key } = await copyLink(modelId, owner.cookie);
  const flood = await asGuest(await join(key, "Flood"));
  const other = await asGuest(await join(key, "Sam"));
  await other.until(() => other.of("play_copy").length > 0);
  // The hub is busy with their first message, so the rest can only wait.
  const { hub } = (await app.models.host(modelId)).main;
  const free = Promise.withResolvers<void>();
  const busy = jest.spyOn(hub, "handle").mockReturnValue(free.promise);
  for (let i = 0; i < 20; i += 1) flood.say({ type: "heartbeat", lastRevision: 0, sentAt: i, note: "x".repeat(40_000) });
  await flood.until(() => flood.closed() !== null);
  busy.mockRestore();
  free.resolve();
  // Cut off, not told they are out: a page that only stalled comes back.
  expect(flood.closed()?.code).toBe(1006);
  expect(other.closed()).toBeNull();

  const host = await line({ actor: { ...nobody, id: owner.id }, modelId }, { cookie: owner.cookie });
  await host.until(() => host.of("welcome").length + host.of("welcome_part").length > 0);
  host.act({ kind: "join", start: true });
  await host.until(() => host.of("meeting").length > 0);
  const sessions: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const session = await join(key, `G${i}`);
    const one = await asGuest(session);
    await one.until(() => one.of("guest_welcome").length > 0);
    one.act({ kind: "join", start: false });
    await one.until(() => JSON.stringify(one.of("meeting")).includes('"kind":"state"'));
    sessions.push(session);
  }
  const before = relays;
  for (let i = 0; i < 27; i += 1) await send("/api/walk/ice", { session: sessions[i % sessions.length] });
  expect(relays - before).toBe(24);

  expect((await form(`/models/${modelId}/delete`, { confirm: "Arcade", name: "Arcade" }, owner.cookie)).status).toBeLessThan(400);
  await other.until(() => other.closed() !== null);
  expect(other.closed()).toEqual({ code: GUEST_CLOSED, reason: GUEST_OUT.ended });
}, 60_000);

test("copying again with no 3D view open gives the same link, which never opens on more than it did", async () => {
  const opened: { startViewId: string | null; removed(id: string): void }[] = [];
  /** The view the model has for guests when the owner has none open. */
  const arrival = "arrival";
  const hub = {
    join: jest.fn(), handle: jest.fn(async () => {}), leave: jest.fn(async () => {}), putOut: jest.fn(), inMeeting: () => true, closeToGuests: jest.fn(),
    openToGuests: jest.fn(async (guests: (typeof opened)[number]) => { opened.push(guests); return guests.startViewId ?? arrival; }),
    leftOutForGuests: async () => ({ kinds: {}, fileParts: 0, pictures: 0, sounds: 0, lamps: 0 }), guestsKept: jest.fn(), membersHere: () => true,
  };
  const links = new GuestLinks({ modelById: async () => ({ owner_id: "host" }) as never }, { hubFor: async () => hub as never });
  const copy = async (startViewId?: string) => links.copy({ base: "m", model: "m", owner: "host", hub: hub as never, body: { startViewId } });
  const keyOf = (made: Awaited<ReturnType<typeof copy>>) => "active" in made ? made.active?.key : undefined;
  try {
    const key = keyOf(await copy("narrow"));
    expect(key).toBeTruthy();
    // From a plan or a sheet.
    expect(keyOf(await copy())).toBe(key);
    expect(await copy("another")).toMatchObject({ status: 409 });
    const joined = await links.join({ key: key ?? "", name: "Sam" });
    if (!("session" in joined) || !joined.session) throw new Error("not let in");
    await (await links.admit(joined.session))?.arrive({ id: "sam", send: () => {} }, () => {});
    // Taking someone out ends the key. The next one is for the same view.
    opened[0]?.removed("sam");
    const next = keyOf(await copy());
    expect(next).toBeTruthy();
    expect(next).not.toBe(key);
    expect(opened.map(({ startViewId }) => startViewId)).toEqual(["narrow", "narrow"]);
    // Copied from a plan first: it opens in the model's own view for guests, and is the same link from there.
    links.finish("m", "host");
    const [fromPlan, atOnce] = await Promise.all([copy(), copy("arrival")]);
    expect(keyOf(fromPlan)).toBeTruthy();
    expect(keyOf(atOnce)).toBe(keyOf(fromPlan));
    const early = await links.join({ key: keyOf(fromPlan) ?? "", name: "Sam" });
    expect(keyOf(await copy("arrival"))).toBe(keyOf(fromPlan));
    expect(await copy("narrow")).toMatchObject({ status: 409 });
    expect("session" in early && early.session && await links.admit(early.session)).toMatchObject({ name: "Sam" });
    expect(opened).toHaveLength(3);
  } finally {
    links.close();
  }
});

test("a pending copy ends with its link when the model changes hands", async () => {
  let owner = "first";
  const hub = {
    join: jest.fn(), handle: jest.fn(async () => {}), leave: jest.fn(async () => {}), putOut: jest.fn(), inMeeting: () => true, closeToGuests: jest.fn(),
    openToGuests: async () => "arrival", leftOutForGuests: async () => ({ kinds: {}, fileParts: 0, pictures: 0, sounds: 0, lamps: 0 }),
    guestsKept: jest.fn(), membersHere: () => true,
  };
  const links = new GuestLinks({ modelById: async () => ({ owner_id: owner }) as never }, { hubFor: async () => hub as never });
  const copy = () => links.copy({ base: "m", model: "m", owner, hub: hub as never, body: { startViewId: "arrival" } });
  try {
    const first = copy();
    const pending = copy();
    owner = "second";
    const replacement = copy();
    expect(await first).toMatchObject({ status: 410 });
    expect(await pending).toMatchObject({ status: 410 });
    expect(await replacement).toMatchObject({ active: { key: expect.any(String) } });
  } finally {
    links.close();
  }
});

test("a link ends when its owner no longer has the model, holds so many people, and gives one person one place", async () => {
  jest.useFakeTimers({ now: 0 });
  try {
    let record: { owner_id: string } | null = { owner_id: "host" };
    const out: string[] = [];
    const hub = {
      join: jest.fn(), handle: jest.fn(async () => {}), leave: jest.fn(async () => {}), putOut: jest.fn((id: string, why: string) => { out.push(`${id} ${why}`); }),
      inMeeting: () => true, closeToGuests: jest.fn(), openToGuests: jest.fn(async () => null), leftOutForGuests: async () => ({ kinds: { "pack.thing": 2 }, fileParts: 1, pictures: 3, sounds: 0, lamps: 0 }), guestsKept: jest.fn(), membersHere: () => here,
    };
    let here = true;
    let served: unknown = hub;
    const links = new GuestLinks({ modelById: async () => record as never }, { hubFor: async () => served as never });
    const open = () => links.copy({ base: "m", model: "m", owner: "host", hub: hub as never, body: {} });
    const [first, second] = await Promise.all([open(), open()]);
    // Two clicks at once wait for the same building.
    expect(second).toEqual(first);
    expect(await links.copy({ base: "m", model: "m", owner: "host", hub: hub as never, body: { startViewId: "narrow" } })).toMatchObject({ status: 409, error: expect.stringContaining("different view") });
    expect(hub.openToGuests).toHaveBeenCalledTimes(1);
    if (!("active" in first) || !first.active?.key) throw new Error("no link");
    expect(first.active.leftOut).toEqual({ kinds: { "pack.thing": 2 }, fileParts: 1, pictures: 3, sounds: 0, lamps: 0 });
    const key = first.active.key;
    const sessions: string[] = [];
    for (let i = 0; i < MAX_GUESTS; i += 1) {
      const got = await links.join({ key, name: `G${i}` });
      if (!("session" in got) || !got.session) throw new Error("not let in");
      sessions.push(got.session);
    }
    expect(await links.join({ key, name: "One more" })).toMatchObject({ status: 429 });
    const closed: string[] = [];
    const conn = (id: string) => ({ id, send: () => {} });
    const admission = await links.admit(sessions[0] ?? "");
    await admission?.arrive(conn("a"), (why) => closed.push(`a ${why}`));
    await (await links.admit(sessions[0] ?? ""))?.arrive(conn("b"), (why) => closed.push(`b ${why}`));
    expect([closed, out]).toEqual([["a again"], ["a again"]]);
    await admission?.receive(conn("a"), "{}");
    expect(hub.handle).not.toHaveBeenCalled();
    // Places nobody came to are free again, and the one person who is here stays.
    await jest.advanceTimersByTimeAsync(130_000);
    expect(await links.status("m", "host")).toMatchObject({ active: { guests: 1 } });
    record = { owner_id: "someone-else" };
    await jest.advanceTimersByTimeAsync(5_000);
    expect(closed).toEqual(["a again", "b ended"]);
    expect(hub.closeToGuests).toHaveBeenCalledWith("ended");
    expect(await links.join({ key, name: "Sam" })).toMatchObject({ status: 410 });

    record = { owner_id: "host" };
    const next = await open();
    await jest.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(hub.closeToGuests).toHaveBeenLastCalledWith("expired");
    expect("active" in next && next.active?.key ? await links.join({ key: next.active.key, name: "Sam" }) : null).toMatchObject({ status: 410 });

    // Kept open, it is the same link with the same people for two more hours, as long as someone from the team is there.
    const long = await open();
    const same = "active" in long ? long.active?.key : undefined;
    const got = await links.join({ key: same, name: "Sam" });
    await (await links.admit("session" in got && got.session ? got.session : ""))?.arrive(conn("c"), (why) => closed.push(`c ${why}`));
    await jest.advanceTimersByTimeAsync(110 * 60_000);
    here = false;
    expect(await links.extend("m", "host")).toMatchObject({ status: 409 });
    here = true;
    expect(await links.extend("m", "somebody")).toMatchObject({ status: 410 });
    expect(await links.extend("m", "host")).toMatchObject({ active: { guests: 1 } });
    await jest.advanceTimersByTimeAsync(110 * 60_000);
    expect(await open()).toMatchObject({ active: { key: same, guests: 1 } });
    await jest.advanceTimersByTimeAsync(110 * 60_000);
    expect(closed).toEqual(["a again", "b ended"]);
    // The model is served from somewhere else now, so nobody they could meet is where they are.
    served = {};
    await jest.advanceTimersByTimeAsync(5_000);
    expect(closed.at(-1)).toBe("c ended");
    expect(hub.closeToGuests).toHaveBeenLastCalledWith("ended");
    links.close();
  } finally {
    jest.useRealTimers();
  }
});
