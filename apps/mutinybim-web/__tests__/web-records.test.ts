/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, access, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { createApp, type App, type VerifiedWebSession } from "../src/app";
import { assistantTokenDigest, digest } from "../src/secrets";
import { openDb } from "../src/db";
import type { WebConfig } from "../src/config";
import { createLocalWebStorage } from "../src/web-storage";

let root: string;
let app: App | undefined;
const config = (dataDir: string): WebConfig => ({
  port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:3100", dataDir,
  modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false, scripts: { mode: "off" },
});
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "web-records-")); });
afterEach(async () => { await app?.close(); app = undefined; await rm(root, { recursive: true, force: true }); });

test.each([true, false])("public editor files do not query the account store (verified session adapter %s)", async verified => {
  jest.replaceProperty(process, "env", { ...process.env, MUTINYBIM_WEB_BUILD: undefined, MUTINYBIM_OPT_IN_ADDONS: undefined });
  const out = path.join(root, "editor-build");
  await mkdir(path.join(out, "chunks"), { recursive: true });
  await writeFile(path.join(out, "report.json"), JSON.stringify({ builtAt: new Date().toISOString(), inputs: [] }));
  await writeFile(path.join(out, "build.json"), "{}");
  await writeFile(path.join(out, "app.js"), "export {}");
  await writeFile(path.join(out, "styles.css"), "body {}");
  await writeFile(path.join(out, "chunks/study-ABC12345.js"), "export const study = 1");
  app = createApp(config(root), verified ? { editor: true, withVerifiedSession: (_session, action) => action() } : { editor: true });
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const base = `http://127.0.0.1:${address.port}`;
  const session = jest.spyOn(app.db, "session"), user = jest.spyOn(app.db, "userBySession");
  const cookie = "mutinybim_session=expired";
  const get = (file: string, headers: Record<string, string> = {}) => fetch(base + file, { headers: { cookie, ...headers } });
  const js = await get("/dist/app.js");
  expect(await js.text()).toBe("export {}");
  expect(js.headers.get("cache-control")).toBe("private, no-cache");
  expect((await get("/dist/app.js", { "if-none-match": js.headers.get("etag")! })).status).toBe(304);
  expect(await (await get("/dist/chunks/study-ABC12345.js")).text()).toBe("export const study = 1");
  expect(await (await get("/dist/styles.css")).text()).toBe("body {}");
  expect((await get("/assets/bim-ui/mutiny-icon.svg")).headers.get("content-type")).toContain("image/svg+xml");
  expect(session).not.toHaveBeenCalled();
  expect(user).not.toHaveBeenCalled();
  // A normalized URL outside the public directory must take the regular route.
  expect((await get("/dist/../api/projects/private/building-model")).status).toBe(401);
  expect(user).toHaveBeenCalledTimes(1);
  expect(session).toHaveBeenCalledTimes(verified ? 1 : 0);
});

test("an explicit records store is shared with storage and owns account requests and cleanup", async () => {
  const settings = config(path.join(root, "app"));
  const records = openDb(path.join(root, "chosen-records.sqlite"));
  const close = jest.spyOn(records, "close");
  let constructions = 0;
  app = createApp(settings, {
    editor: false,
    records: (supplied) => { expect(supplied).toBe(settings); constructions++; return records; },
    storage: (context) => {
      expect(context.db).toBe(records);
      return createLocalWebStorage(context);
    },
  });
  expect(app.db).toBe(records);
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const response = await fetch(`http://127.0.0.1:${address.port}/signup`, {
    method: "POST", redirect: "manual",
    headers: { origin: settings.origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name: "Records fixture", email: "records@example.test", password: "correct-horse" }),
  });
  expect(response.status).toBe(303);
  expect(await records.userByEmail("records@example.test")).toMatchObject({ display_name: "Records fixture" });
  await expect(access(path.join(settings.dataDir, "accounts.sqlite"))).rejects.toMatchObject({ code: "ENOENT" });
  await app.close(); app = undefined;
  expect(constructions).toBe(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test("explicit records are closed even when injected storage cleanup rejects", async () => {
  const records = openDb(path.join(root, "chosen-records.sqlite"));
  const close = jest.spyOn(records, "close");
  app = createApp(config(path.join(root, "app")), {
    editor: false, records: () => records,
    storage: (context) => {
      const local = createLocalWebStorage(context);
      return { ...local, close: async () => { await local.close(); throw new Error("Storage cleanup failed"); } };
    },
  });
  await expect(app.close()).rejects.toThrow("Storage cleanup failed"); app = undefined;
  expect(close).toHaveBeenCalledTimes(1);
});

test("omitting records retains the default local account database", async () => {
  app = createApp(config(root), { editor: false });
  await expect(access(path.join(root, "accounts.sqlite"))).resolves.toBeUndefined();
});


test("a failed session lookup closes a joined socket and stops queued messages", async () => {
  app = createApp(config(root), { editor: false, withVerifiedSession: (_session, action) => action() });
  const userId = randomUUID();
  const modelId = randomUUID();
  const token = randomUUID();
  await app.db.createUser({ id: userId, email: "socket@example.test", displayName: "Socket fixture", passwordHash: null });
  await app.db.createSession(createHash("sha256").update(token).digest("hex"), userId, new Date(Date.now() + 60_000), "password");
  await app.db.createModel({ id: modelId, ownerId: userId, name: "Studio" });
  await app.models.create(modelId, "blank");
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/sync`, { headers: { cookie: "mutinybim_session=" + token } });
  try {
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const welcome = new Promise<void>((resolve) => socket.on("message", (data) => {
      if (data.toString().includes('"type":"welcome"')) resolve();
    }));
    socket.send(JSON.stringify({ type: "hello", lastRevision: -1, modelId, actor: { id: userId, name: "Fixture", kind: "human" } }));
    await welcome;
    const result = Promise.withResolvers<number | string>();
    socket.once("close", (code) => result.resolve(code));
    const lookup = jest.spyOn(app.db, "session")
      .mockRejectedValueOnce(new Error("Records unavailable"))
      .mockImplementationOnce(async () => { result.resolve("processed next message"); return null; });
    socket.send(JSON.stringify({ type: "heartbeat" }));
    socket.send(JSON.stringify({ type: "heartbeat" }));
    expect(await result.promise).toBe(1011);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally { socket.terminate(); }
});

test.each([
  ["summaryOf", "current"], ["head", "current"],
  ["summaryOf", "legacy"], ["head", "legacy"],
] as const)("verified native session context stays with each HTTP operation and socket message via %s (%s)", async (method, format) => {
  const scope = new AsyncLocalStorage<VerifiedWebSession | null>();
  const observed: { read: "summaryOf" | "head"; model: string; user: string | null }[] = [];
  const sockets: WebSocket[] = [];
  const handled = Promise.withResolvers<void>();
  const settings = config(root);
  app = createApp(settings, {
    editor: false,
    withVerifiedSession: (session, action) => scope.run(session, action),
    storage: (context) => {
      const local = createLocalWebStorage(context);
      const observe = async (read: "summaryOf" | "head", model: string) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        observed.push({ read, model, user: scope.getStore()?.userId ?? null });
      };
      // The local store provides summaryOf. Other WebModels implementations can omit it.
      if (method === "head") Object.defineProperty(local.models, "summaryOf", { value: undefined });
      else {
        const summaryOf = local.models.summaryOf.bind(local.models);
        jest.spyOn(local.models, "summaryOf").mockImplementation(async (id) => {
          await observe("summaryOf", id);
          return summaryOf(id);
        });
      }
      const head = local.models.head.bind(local.models);
      jest.spyOn(local.models, "head").mockImplementation(async (id) => {
        await observe("head", id);
        return head(id);
      });
      const hubFor = local.models.hubFor.bind(local.models);
      const wrapped = new Set<object>();
      jest.spyOn(local.models, "hubFor").mockImplementation(async (...args) => {
        const hub = await hubFor(...args);
        if (hub && !wrapped.has(hub)) {
          wrapped.add(hub);
          const handle = hub.handle.bind(hub);
          jest.spyOn(hub, "handle").mockImplementation(async (connection, raw) => {
            const current = scope.getStore();
            expect(current?.id).toBeTruthy();
            expect(current?.userId).toBe(users[0]!.id);
            await handle(connection, raw);
            handled.resolve();
          });
        }
        return hub;
      });
      return local;
    },
  });
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const base = `http://127.0.0.1:${address.port}`;
  const users: { id: string; cookie: string; model: string }[] = [];
  const post = (route: string, body: Record<string, string>, cookie = "") => fetch(base + route, {
    method: "POST", redirect: "manual", headers: { origin: settings.origin, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  for (let i = 0; i < 2; i++) {
    const email = `native-${i}@example.test`;
    const signup = await post("/signup", { name: "Native fixture", email, password: "correct-horse" });
    expect(signup.status).toBe(303);
    const cookie = signup.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
    if (!cookie) throw new Error("Missing native cookie");
    const person = await app.db.userByEmail(email);
    const made = await post("/models", { name: `Native model ${i}`, start: "blank", userId: "untrusted-body-id" }, cookie);
    const model = made.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
    if (!model || !person) throw new Error("Missing native model");
    users.push({ id: person.id, cookie, model });
  }
  await Promise.all(users.map(async ({ model, cookie }) => {
    const response = await fetch(`${base}/api/hosted/models/${model}/summary`, { headers: { cookie } });
    expect(response.status).toBe(200);
  }));
  for (const { id, model } of users) expect(observed).toContainEqual({ read: method, model, user: id });
  expect(observed.every(({ model, user }) => users.some((record) => record.model === model && record.id === user))).toBe(true);
  // A cookie must never lend native-human authority to another person's bearer.
  const token = "synthetic-assistant-access-token";
  const current = assistantTokenDigest(token);
  const accessHash = format === "current" ? current : digest(token);
  await app.db.saveAssistantClient({ clientId: "mixed-credentials", clientName: "Mixed fixture", redirectUris: ["https://example.test/callback"], kind: "registered" });
  await app.db.createAssistantGrant({ id: randomUUID(), userId: users[1]!.id, clientId: "mixed-credentials", clientName: "Mixed fixture",
    resource: settings.origin + "/mcp", scope: "models", accessHash,
    accessExpiresAt: new Date(Date.now() + 60000), refreshHash: "synthetic-refresh-digest", refreshExpiresAt: new Date(Date.now() + 60000) });
  const lookup = app.db.assistantGrantByAccess.bind(app.db);
  const verifiedAssistant = jest.spyOn(app.db, "assistantGrantByAccess").mockImplementation(async (hash) => {
    expect(scope.getStore()).toBeNull();
    const found = await lookup(hash);
    if (format === "legacy" && hash === current) expect(found).toBeNull();
    else expect(found?.user.id).toBe(users[1]!.id);
    return found;
  });
  const nativeReads = jest.spyOn(app.db, "session");
  const nativeReviews = jest.spyOn(app.db, "assistantApprovalsOf");
  const mixed = await fetch(base + "/mcp", { method: "POST", headers: { cookie: users[0]!.cookie, authorization: "Bearer " + token,
    "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
  expect(mixed.status).toBe(400); // The token was accepted, but {} is not a session initializer.
  expect(nativeReads).not.toHaveBeenCalled();
  expect(nativeReviews).not.toHaveBeenCalled();
  expect(verifiedAssistant.mock.calls).toEqual(format === "current" ? [[current]] : [[current], [accessHash]]);
  const first = users[0]!;
  const socket = new WebSocket(base.replace("http", "ws") + "/sync", { headers: { cookie: first.cookie } });
  sockets.push(socket);
  try {
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    socket.send(JSON.stringify({ type: "hello", lastRevision: -1, modelId: first.model, actor: { id: first.id, name: "Native fixture", kind: "human" } }));
    await handled.promise;
    await app.db.revokeAccountCredentials(first.id);
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    socket.send(JSON.stringify({ type: "heartbeat" }));
    expect(await closed).toBe(4401);
    const before = observed.length;
    await fetch(`${base}/api/hosted/models/${first.model}/summary`, { headers: { cookie: first.cookie }, redirect: "manual" });
    expect(observed).toHaveLength(before);
  } finally { for (const active of sockets) active.terminate(); }
});
