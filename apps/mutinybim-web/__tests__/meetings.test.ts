/**
 * @jest-environment node
 *
 * Meetings on the hosted app: who sees one on /meet, who may join, who gets relay access.
 * The meeting's own rules (hosting, limits, what is passed on) are tested in packages/bim-sync.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clientProtocol, InMemoryBranchHost, SyncHub } from "@permitzip/bim-sync";
import { branchModelId } from "@permitzip/bim-kernel";
import { meetingServerMessageSchema, type MeetingAct, type MeetingEvent } from "@permitzip/bim-sync/meetings";
import WebSocket from "ws";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { shareByInvitation } from "../__fixtures__/invitation";

let dataDir = "";
let app: App;
let base = "";
let asked: number[] = [];
const sockets: WebSocket[] = [];
/** Session cookie to account id. */
const accounts = new Map<string, string>();

function config(port: number): WebConfig {
  return {
    port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false,
    meetingIce: (expires) => {
      asked.push(expires);
      return Promise.resolve([{ urls: "turn:relay.example.test", username: "short", credential: "lived" }]);
    },
  };
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-meet-"));
  asked = [];
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), { editor: false });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function post(pathname: string, form: Record<string, string>, cookie = "", origin = base): Promise<Response> {
  return fetch(base + pathname, { method: "POST", redirect: "manual", headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

async function signUp(name: string): Promise<string> {
  const response = await post("/signup", { name, email: `${name.toLowerCase()}@example.test`, password: "correct-horse" });
  const cookie = response.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
  const account = await app.db.userByEmail(`${name.toLowerCase()}@example.test`);
  if (!cookie || !account) throw new Error("no session");
  accounts.set(cookie, account.id);
  return cookie;
}

async function makeModel(cookie: string, name: string): Promise<string> {
  const id = (await post("/models", { name, start: "blank" }, cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model");
  return id;
}

const share = (owner: string, recipient: string, name: string, modelId: string) =>
  shareByInvitation(base, dataDir, { owner, recipient, modelId, email: `${name}@example.test`, role: "view" });

/** The project page's own connection, claiming a name that isn't theirs. */
async function open(cookie: string, modelId: string, id = accounts.get(cookie)) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/sync`, { headers: { cookie, origin: base } });
  sockets.push(ws);
  const events: MeetingEvent[] = [];
  const counts: number[] = [];
  const waiting = new Set<() => void>();
  let closed = false;
  let denied = false;
  let welcomed = () => {};
  const wake = () => { for (const check of waiting) check(); };
  ws.on("close", () => { closed = true; welcomed(); wake(); });
  ws.on("error", () => undefined);
  ws.on("message", (raw) => {
    const message: { type?: unknown } = JSON.parse(raw.toString());
    if (message.type === "denied") denied = true;
    if (message.type === "welcome" || denied) welcomed();
    const read = meetingServerMessageSchema.safeParse(message);
    if (read.success && read.data.type === "meeting") events.push(read.data.event);
    else if (read.success && read.data.type === "meeting_status") counts.push(read.data.people);
    wake();
  });
  await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  const welcome = new Promise<void>((resolve) => { welcomed = resolve; });
  ws.send(JSON.stringify({ type: "hello", modelId, token: "local", lastRevision: 0, actor: { id, name: "The Mayor", kind: "human" }, protocol: clientProtocol() }));
  await welcome;
  return {
    events, counts,
    act: (act: MeetingAct) => ws.send(JSON.stringify({ type: "meeting", act })),
    until(done: () => boolean): Promise<void> {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (!done()) return;
          clearTimeout(timer);
          waiting.delete(check);
          resolve();
        };
        const timer = setTimeout(() => { waiting.delete(check); reject(new Error(`waited too long; saw ${JSON.stringify(events)}`)); }, 8000);
        waiting.add(check);
        check();
      });
    },
    closed: () => closed,
    denied: () => denied,
  };
}

const meetPage = async (cookie: string) => (await fetch(`${base}/meet`, { headers: { cookie } })).text();
const row = (page: string, modelId: string) => page.match(new RegExp(`data-meet-model="${modelId}".*?</li>`, "s"))?.[0].replace(/<!-- -->/g, "");
const ice = (cookie: string, modelId: string, origin = base) => post(`/api/models/${modelId}/meeting/ice`, {}, cookie, origin);

test("/meet lists only projects the person can open, live meetings first, and people join under their account's name", async () => {
  const [avery, blake, casey] = [await signUp("Avery"), await signUp("Blake"), await signUp("Casey")];
  const [clinic, garage, school] = [await makeModel(avery, "Clinic"), await makeModel(avery, "Garage"), await makeModel(casey, "School")];
  await share(avery, blake, "blake", clinic);

  const signedOut = await fetch(`${base}/meet`, { redirect: "manual" });
  expect([signedOut.status, signedOut.headers.get("location")]).toEqual([303, "/login?return_to=%2Fmeet"]);

  const host = await open(avery, clinic);
  host.act({ kind: "join", start: true });
  await host.until(() => host.events.some((e) => e.kind === "state"));
  const other = await open(casey, school);
  other.act({ kind: "join", start: true });
  await other.until(() => other.events.some((e) => e.kind === "state"));

  // Two meetings at once, and each person sees only theirs.
  const mine = await meetPage(avery);
  expect(row(mine, clinic)).toContain("1 person in now · Join");
  expect(row(mine, clinic)).toContain(`href="/m/${clinic}?view=3d&amp;meet=1"`);
  expect(row(mine, garage)).toContain(">Start</a>");
  expect(mine.indexOf(clinic)).toBeLessThan(mine.indexOf(garage));
  expect(mine).not.toContain(school);
  const shared = await meetPage(blake);
  expect(row(shared, clinic)).toContain("1 person in now · Join");
  expect(shared).toContain("Avery&#x27;s");
  expect(shared).not.toContain(garage);
  expect(shared).not.toContain(school);
  const unrelated = await meetPage(casey);
  expect(row(unrelated, school)).toContain("1 person in now · Join");
  expect(unrelated).not.toContain(clinic);
  expect(unrelated).not.toContain("Clinic");

  // A view-only person joins, and is named by their account whatever their page says.
  const guest = await open(blake, clinic);
  guest.act({ kind: "join", start: false });
  await host.until(() => host.events.some((e) => e.kind === "person"));
  expect(host.events.flatMap((e) => (e.kind === "person" ? [e.person.name] : []))).toEqual(["Blake"]);
  expect(row(await meetPage(blake), clinic)).toContain("2 people in now · Join");
  expect(other.events.filter((e) => e.kind !== "state")).toEqual([]);

  // Claiming to be another account gets nowhere at all.
  const poser = await open(blake, clinic, "someone-else");
  poser.act({ kind: "join", start: false });
  expect(poser.denied()).toBe(true);
  expect(row(await meetPage(blake), clinic)).toContain("2 people in now · Join");
});

test("someone whose access is taken away leaves the meeting, hears no more of it, and loses it from /meet and the relay", async () => {
  const [avery, blake] = [await signUp("Avery"), await signUp("Blake")];
  const clinic = await makeModel(avery, "Clinic");
  await share(avery, blake, "blake", clinic);
  const host = await open(avery, clinic);
  host.act({ kind: "join", start: true });
  await host.until(() => host.events.some((e) => e.kind === "state"));
  const guest = await open(blake, clinic);
  guest.act({ kind: "join", start: false });
  await host.until(() => host.events.some((e) => e.kind === "person"));
  expect((await ice(blake, clinic)).status).toBe(200);

  const person = await app.db.userByEmail("blake@example.test");
  if (!person) throw new Error("no account");
  expect((await post(`/models/${clinic}/share/${person.id}/delete`, {}, avery)).status).toBeLessThan(400);
  await guest.until(() => guest.closed());
  await host.until(() => host.events.some((e) => e.kind === "gone"));
  const heard = guest.events.length;
  host.act({ kind: "chat", text: "Are they out?" });
  await host.until(() => host.events.some((e) => e.kind === "chat"));
  expect(guest.events).toHaveLength(heard);

  expect(await meetPage(blake)).not.toContain(clinic);
  expect((await ice(blake, clinic)).status).toBe(404);
  // Trying again with the old page gets nowhere.
  const back = await open(blake, clinic);
  back.act({ kind: "join", start: false });
  expect(back.denied()).toBe(true);
  expect(row(await meetPage(avery), clinic)).toContain("1 person in now · Join");
  expect(back.events.filter((e) => e.kind !== "refused")).toEqual([]);
});

test("relay access needs a sign-in, access to that project and this site, is never stored, ends within two hours and is limited", async () => {
  const [avery, casey] = [await signUp("Avery"), await signUp("Casey")];
  const clinic = await makeModel(avery, "Clinic");
  expect((await ice("", clinic)).status).toBe(401);
  expect((await ice(casey, clinic)).status).toBe(404);
  expect((await ice(avery, clinic, "https://elsewhere.example")).status).toBe(403);
  expect((await fetch(`${base}/api/models/${clinic}/meeting/ice`, { headers: { cookie: avery } })).status).toBe(405);
  expect(asked).toEqual([]);

  const before = Date.now();
  const response = await ice(avery, clinic);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ iceServers: [{ urls: "turn:relay.example.test", username: "short", credential: "lived" }], expiresAt: asked[0] });
  expect((asked[0] ?? 0) - before).toBeGreaterThan(0);
  expect((asked[0] ?? 0) - before).toBeLessThanOrEqual(2 * 60 * 60_000 + 5000);

  for (let i = 1; i < 20; i++) expect((await ice(avery, clinic)).status).toBe(200);
  expect((await ice(avery, clinic)).status).toBe(429);
  expect(asked).toHaveLength(20);
});

test("a no on the Approvals page reaches the meeting without the assistant asking for it", async () => {
  const avery = await signUp("Avery");
  const [clinic, garage] = [await makeModel(avery, "Clinic"), await makeModel(avery, "Garage")];
  const told = jest.spyOn(SyncHub.prototype, "approvalAnswered");
  const decline = async (modelId: string) => {
    const id = randomUUID();
    await app.db.saveAssistantApproval({ id, user_id: accounts.get(avery) ?? "", client_name: "Test Assistant", model_id: modelId, model_name: "Clinic", summary: "Add a door", details: [], kind: "retry", key: "checked", state: "waiting", outcome: null, landing: null, created_at: Date.now() });
    expect((await post(`/approvals/${id}`, { decision: "decline" }, avery)).status).toBe(200);
    return id;
  };
  try {
    const host = await open(avery, clinic);
    host.act({ kind: "join", start: true });
    await host.until(() => host.events.some((e) => e.kind === "state"));
    const id = await decline(clinic);
    await new Promise((resolve) => setImmediate(resolve));
    expect(told.mock.calls).toEqual([[id, false]]);
    // Nobody has these open, and nothing is opened to say so.
    const opens = jest.spyOn(InMemoryBranchHost.prototype, "open");
    await decline(garage);
    await decline(branchModelId(clinic, "br-quiet1"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(opens).not.toHaveBeenCalled();
    expect(told).toHaveBeenCalledTimes(1);
  } finally {
    jest.restoreAllMocks();
  }
});
