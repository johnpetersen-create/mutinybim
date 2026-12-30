/**
 * @jest-environment node
 *
 * One person's assistants keep at most ten sessions open, and making room for a new one closes the longest unused.
 * A session with work running isn't unused: closing it lost the answer, and lost the click of a person who had just
 * approved in the chat. So room is made from sessions with nothing running, more than ten stay open while they work,
 * and thirty is the most. Ending access still closes them all at once.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { createApp, type App } from "../src/app";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { WebConfig } from "../src/config";
import { ModelsBusy } from "../src/open-models";
import { SessionWork } from "../src/session-work";
import { localScripts, type HostedScripts } from "../src/script-sandbox";

const REDIRECT = "https://assistant.example/oauth/callback";
const runner = new LocalScriptRunner({ repoRoot: path.resolve(__dirname, "../../..") });
const local = localScripts(runner);
/** Scripts that have started and wait to be let go, oldest first, while `holding`. */
let holding = false;
const held: { readonly go: () => void; readonly fail: () => void }[] = [];
const scripts: HostedScripts = {
  ...local,
  async run(userId, request) {
    if (holding) await new Promise<void>((resolve, reject) => held.push({ go: resolve, fail: () => reject(new Error("the script machine went away")) }));
    return local.run(userId, request);
  },
};

let dataDir = "";
let port = 0;
let app: App;
let base = "";

async function start(applyAnswerMs?: number, restartGraceMs = 100): Promise<void> {
  const config = (p: number): WebConfig => ({ port: p, host: "127.0.0.1", origin: `http://127.0.0.1:${p}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
  if (!port) {
    const probe = createApp(config(0), { editor: false, scripts });
    await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
    const address = probe.server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    port = address.port;
    await probe.close();
  }
  app = createApp(config(port), { editor: false, scripts, approvalWaitMs: 60_000, restartGraceMs, ...(applyAnswerMs === undefined ? {} : { applyAnswerMs }) });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
}

async function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}

async function makeModel(cookie: string, name: string): Promise<string> {
  const response = await post("/models", { name, start: "blank" }, cookie);
  const id = response.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model id");
  return id;
}

/** Registers "Test Assistant", the person allows it, and the code is swapped for an access token. */
async function signInAssistant(cookie: string, scope = "models"): Promise<string> {
  const registered = (await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) })).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", scope, resource });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const token = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() });
  return ((await token.json()) as { access_token: string }).access_token;
}

async function connect(access: string, box?: () => Promise<boolean>): Promise<Client> {
  const client = new Client({ name: "test-assistant", version: "1.0.0" }, box ? { capabilities: { elicitation: {} } } : {});
  if (box) client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: await box() } }));
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  clients.push(client);
  return client;
}

type Body = Record<string, unknown>;

async function call(client: Client, name: string, args: Body, signal?: AbortSignal): Promise<Body> {
  const result = await client.callTool({ name, arguments: args }, undefined, signal ? { signal } : {});
  const text = ((result as { content?: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const addLevel = `import { defineScript } from "@permitzip/bim-script";
  export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
    ctx.edit({ type: "create_level", levelId: "level-once", name: "Once", elevationMm: 9000 });
  } });`;

const clients: Client[] = [];
const later = (ms: number) => new Promise<"nothing yet">((resolve) => setTimeout(() => resolve("nothing yet"), ms));
const until = async (what: string, done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await later(50);
  }
  throw new Error(`never happened: ${what}`);
};

/** Someone with one model and an assistant signed in. */
async function person() {
  const cookie = await signUp("sam@example.test", "Sam");
  const modelId = await makeModel(cookie, "Workshop");
  const access = await signInAssistant(cookie);
  const preview = (client: Client, signal?: AbortSignal) =>
    call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: addLevel } }, signal);
  const waiting = async () => (await (await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie } })).text()).match(/\/approvals\/([0-9a-f-]{36})"/)?.[1];
  const revision = async () => (await app.models.head(modelId)).revision;
  const more = async (count: number) => { for (let i = 0; i < count; i++) await connect(access); };
  return { cookie, modelId, access, preview, waiting, revision, more };
}

/** An apply of one new level that waits for the person. */
async function waitingApply(sam: Awaited<ReturnType<typeof person>>, client: Client) {
  const previewed = await sam.preview(client);
  expect(previewed).toMatchObject({ status: "previewed" });
  const answer = call(client, "bim_apply_output", (previewed.apply_with as { args: Body }).args);
  let id: string | undefined;
  await until("an approval request", async () => Boolean(id = await sam.waiting()));
  return { answer, id: String(id) };
}

// Compile the local script bundle outside the first client's request deadline,
// including when an individual restart or approval regression runs on its own.
beforeAll(async () => {
  expect(await runner.availability()).toMatchObject({ ok: true });
}, 120_000);

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-busy-"));
  port = 0;
  holding = false;
  held.length = 0;
});

afterEach(async () => {
  for (const one of held) one.go();
  await Promise.all(clients.splice(0).map((client) => client.close().catch(() => {})));
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

afterAll(() => runner.dispose());

test("a call that waits for an approval on the page gets its answer after ten more sessions start", async () => {
  await start(30_000);
  const sam = await person();
  const { answer, id } = await waitingApply(sam, await connect(sam.access));
  await sam.more(10);
  expect((await post(`/approvals/${id}`, { decision: "approve" }, sam.cookie)).ok).toBe(true);
  expect(await Promise.race([answer, later(15_000)])).toMatchObject({ status: "saved" });
  expect(await sam.revision()).toBe(1);
}, 120_000);

// An apply answers "pending" while its box stays open, so the box has to keep the session, not only the call.
test.each([["while the call waits", 30_000], ["after the call answered pending", 8_000]])("a yes in the chat's box counts after ten more sessions start, %s", async (when, answerMs) => {
  await start(answerMs);
  const sam = await person();
  const box = Promise.withResolvers<boolean>();
  let shown = false;
  const { answer } = await waitingApply(sam, await connect(sam.access, () => { shown = true; return box.promise; }));
  await until("the box in the chat", () => shown);
  const answeredFirst = when === "after the call answered pending";
  if (answeredFirst) expect(await answer).toMatchObject({ status: "pending" });
  await sam.more(10);
  box.resolve(true);
  if (!answeredFirst) expect(await Promise.race([answer, later(15_000)])).toMatchObject({ status: "saved" });
  await until("the approved change", async () => await sam.revision() === 1);
  expect(await sam.waiting()).toBeUndefined();
}, 120_000);

test("a preview that is running gets its answer after thirty more sessions start, and its session carries on after it is closed", async () => {
  await start();
  const sam = await person();
  holding = true;
  const client = await connect(sam.access);
  const answer = sam.preview(client);
  await until("the script starts", () => held.length === 1);
  await sam.more(30);
  held[0]?.go();
  expect(await Promise.race([answer, later(15_000)])).toMatchObject({ status: "previewed" });
  // It is the one unused for longest now, so the next start closes it. Its next call brings it back from its stored record.
  holding = false;
  await sam.more(1);
  expect(await sam.preview(client).catch((err: unknown) => String(err))).toMatchObject({ status: "previewed" });
}, 240_000);

test("thirty sessions can work at once, the next is told to wait, and a call that ends in any way makes room", async () => {
  await start();
  const sam = await person();
  // This test measures session admission. Run this person's preview once,
  // then give each identical request a separate copy of its real script
  // result. All clients still pass through the gate and preview the edits
  // against the model. Releasing the gate won't start 30 child processes.
  const first = await connect(sam.access);
  const run = jest.spyOn(local, "run");
  expect(await sam.preview(first)).toMatchObject({ status: "previewed" });
  expect(run).toHaveBeenCalledTimes(1);
  const inputs = run.mock.calls[0]!;
  const result = await run.mock.results[0]!.value;
  expect(result).toMatchObject({ ok: true });
  run.mockImplementation(async (...args) => {
    expect(args).toStrictEqual(inputs);
    return structuredClone(result);
  });

  holding = true;
  const busy: { readonly client: Client; readonly stop: AbortController; readonly answer: Promise<unknown> }[] = [];
  const work = async () => {
    const client = busy.length ? await connect(sam.access) : first;
    const stop = new AbortController();
    const count = held.length;
    const answer = sam.preview(client, stop.signal).catch((err: unknown) => err);
    await until("the script starts", () => held.length === count + 1);
    busy.push({ client, stop, answer });
  };
  for (let i = 0; i < 30; i++) await work();
  const full = /30 sessions have calls running\. Wait for one to finish\./;
  const ends: [string, (at: number) => unknown][] = [
    ["answered", (at) => held[at]?.go()],
    ["failed", (at) => held[at]?.fail()],
    ["the client went away", (at) => busy[at]?.client.close()],
    ["the client cancelled", (at) => busy[at]?.stop.abort()],
  ];
  for (const [at, [how, end]] of ends.entries()) {
    await expect(connect(sam.access)).rejects.toThrow(full);
    await end(at);
    await until(`room after a call ${how}`, () => work().then(() => true, (err: Error) => { if (!full.test(err.message)) throw err; return false; }));
  }
  // The four replacements filled all four vacancies.
  await expect(connect(sam.access)).rejects.toThrow(full);
  expect(held.length - ends.length).toBe(30);
  expect(await busy[0]?.answer).toMatchObject({ status: "previewed" });
  // Every session that still works kept its place.
  for (const one of held.slice(ends.length)) one.go();
  for (const { answer } of busy.slice(ends.length)) expect(await answer).toMatchObject({ status: "previewed" });
  expect(await sam.revision()).toBe(0);
  // With nothing running, ten is the most again: the next one starts.
  await connect(sam.access);
}, 240_000);

test("ending an assistant's access closes a session at once, with a call running", async () => {
  await start();
  const sam = await person();
  const client = await connect(sam.access);
  holding = true;
  const session = (client.transport as StreamableHTTPClientTransport).sessionId ?? "";
  const params = { name: "bim_run_script", arguments: { project_id: HOSTED_PROJECT_ID, model_id: sam.modelId, script: { source: addLevel } } };
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${sam.access}`, "mcp-session-id": session, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params }),
  });
  const body = response.text();
  await until("the script starts", () => held.length === 1);
  expect(await Promise.race([body, later(500)])).toBe("nothing yet");
  const grant = (await (await fetch(`${base}/connect`, { headers: { cookie: sam.cookie } })).text()).match(/\/connect\/assistants\/([0-9a-f-]{36})\/delete/)?.[1];
  expect((await post(`/connect/assistants/${grant}/delete`, {}, sam.cookie)).ok).toBe(true);
  expect(await Promise.race([body, later(5_000)])).not.toMatch(/nothing yet|previewed/);
}, 120_000);

test("a call that starts while another session is closed to make room keeps its own", async () => {
  await start();
  const sam = await person();
  // Twelve worked at once, so the next start closes the three unused for longest.
  holding = true;
  const open: { readonly client: Client; readonly answer: Promise<Body> }[] = [];
  for (let i = 0; i < 12; i++) {
    const client = await connect(sam.access);
    open.push({ client, answer: sam.preview(client) });
    await until("the script starts", () => held.length === i + 1);
  }
  for (const one of held.splice(0)) one.go();
  for (const { answer } of open) expect(await answer).toMatchObject({ status: "previewed" });

  const closing = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const close = jest.spyOn(WebStandardStreamableHTTPServerTransport.prototype, "close").mockImplementationOnce(async () => {
    closing.resolve();
    await goOn.promise;
  });
  try {
    const next = connect(sam.access);
    await closing.promise;
    const second = open[1];
    if (!second) throw new Error("no second session");
    const answer = sam.preview(second.client);
    await until("the script starts", () => held.length === 1);
    goOn.resolve();
    await next;
    held[0]?.go();
    expect(await Promise.race([answer, later(15_000)])).toMatchObject({ status: "previewed" });
  } finally {
    goOn.resolve();
    close.mockRestore();
  }
}, 240_000);

test("a call the records ended before it ran no longer keeps its session", async () => {
  await start();
  const sam = await person();
  const client = await connect(sam.access);
  const started = jest.spyOn(SessionWork.prototype, "start");
  const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
  // Turning on a tool family is stored before the call reaches the tool server.
  const saved = jest.spyOn(app.db, "saveAssistantSession").mockImplementationOnce(() => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
  try {
    expect(await call(client, "bim_enable_pack", { family: "coordination" })).toMatchObject({ message: expect.stringContaining("wasn't run") });
    const work = started.mock.contexts[0];
    const session = started.mock.calls[0]?.[0];
    if (!work || !session) throw new Error("the call was never counted");
    await until("the call stops counting", () => !work.busy(session));
  } finally {
    for (const spy of [started, quiet, saved]) spy.mockRestore();
  }
}, 60_000);

test("an assistant holds its model only during a call, so one let go while the person is asked is saved to all the same", async () => {
  await start(30_000);
  const sam = await person();
  const client = await connect(sam.access);
  const { answer, id } = await waitingApply(sam, client);
  const host = await app.models.host(sam.modelId);
  // Asking the person reads the model once more, so it can take a moment.
  await until("the model is let go while the person is asked", async () => {
    const kept = app.models["open"].get(sam.modelId);
    if (kept) await app.models["release"](sam.modelId, kept, "idle");
    return app.models["open"].size === 0;
  });
  // As if nothing held it any more: it is read from its file again.
  app.models["letGo"].clear();
  expect((await post(`/approvals/${id}`, { decision: "approve" }, sam.cookie)).ok).toBe(true);
  expect(await Promise.race([answer, later(20_000)])).toMatchObject({ status: "saved" });
  expect(await sam.revision()).toBe(1);
  expect(await app.models.host(sam.modelId)).not.toBe(host);
}, 120_000);

test("with no room to open a model, a page and an assistant hear why", async () => {
  await start();
  const sam = await person();
  const client = await connect(sam.access);
  const full = jest.spyOn(app.models, "copyAdmission").mockRejectedValue(new ModelsBusy());
  const summary = jest.spyOn(app.models, "summaryOf").mockRejectedValue(new ModelsBusy());
  const words = /as many large models open as it can hold/;
  const answer = await fetch(`${base}/api/hosted/models/${sam.modelId}/summary`, { headers: { cookie: sam.cookie } });
  expect(answer.status).toBe(503);
  expect(await answer.text()).toMatch(words);
  expect(JSON.stringify(await call(client, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: sam.modelId }))).toMatch(words);
  full.mockRestore();
  summary.mockRestore();
  expect(await sam.preview(client)).toMatchObject({ status: "previewed" });
}, 120_000);

// #387: the answer used to be an event stream with nothing in it, which an assistant reads as an empty reply.
test("a preview running when the server restarts is answered in words, and runs when it is sent again", async () => {
  await start();
  const sam = await person();
  holding = true;
  const answer = sam.preview(await connect(sam.access));
  await until("the script starts", () => held.length === 1);
  const closed = app.close();
  expect(await Promise.race([answer, later(5_000)])).toEqual({ message: expect.stringMatching(/^The server restarted before this call was answered\. A run doesn't edit the model.* Reference: [0-9a-f]{8}\.$/) });
  holding = false;
  held[0]?.go();
  await closed;
  await start();
  expect(await sam.preview(await connect(sam.access))).toMatchObject({ status: "previewed" });
  expect(await sam.revision()).toBe(0);
}, 120_000);

test("an apply waiting when the server restarts isn't called saved or lost, and the same call again saves it once", async () => {
  await start(30_000);
  const sam = await person();
  const client = await connect(sam.access);
  const previewed = await sam.preview(client);
  const { args } = previewed.apply_with as { args: Body };
  const answer = call(client, "bim_apply_output", args);
  await until("an approval request", async () => Boolean(await sam.waiting()));
  const closed = app.close();
  const { message } = await answer;
  expect(message).toContain("It may or may not have saved.");
  expect(message).toContain("call bim_apply_output again with exactly the same apply_with.args");
  expect(message).toContain("Check the model and any requested files or analyses before retrying.");
  expect(message).not.toContain("won't save it twice");
  await closed;
  await start(30_000);
  expect(await sam.revision()).toBe(0);
  const again = async () => {
    const reply = call(await connect(sam.access), "bim_apply_output", args);
    let done = false;
    void reply.finally(() => { done = true; });
    await until("an approval request or an answer", async () => {
      const id = done ? undefined : await sam.waiting();
      if (id) await post(`/approvals/${id}`, { decision: "approve" }, sam.cookie);
      return done;
    });
    return reply;
  };
  expect(await again()).toMatchObject({ status: "saved" });
  expect(await sam.revision()).toBe(1);
  // Once more, as after an answer that was lost once it had saved.
  await app.close();
  await start(30_000);
  await again();
  expect(await sam.revision()).toBe(1);
}, 180_000);

test("a preview whose session is closed under it is answered in words", async () => {
  await start();
  const sam = await person();
  holding = true;
  const client = await connect(sam.access);
  const answer = sam.preview(client);
  await until("the script starts", () => held.length === 1);
  const { transport } = client;
  if (!(transport instanceof StreamableHTTPClientTransport)) throw new Error("no transport");
  await transport.terminateSession();
  expect(await Promise.race([answer, later(5_000)])).toEqual({ message: expect.stringMatching(/^The connection to this call's session closed before it was answered\. A run doesn't edit the model/) });
}, 120_000);
