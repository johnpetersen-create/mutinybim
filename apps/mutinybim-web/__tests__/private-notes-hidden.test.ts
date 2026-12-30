/**
 * @jest-environment node
 *
 * A private note is for the model's owner. People the model is shared with never receive its words, however a whole
 * model or a save reaches them: a page that opens it, many pages coming back at one moment (they share one text), and
 * an assistant, which is handed the records themselves. The model is large, so it goes out in parts.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ModelState } from "@permitzip/bim-kernel";
import { SyncClient } from "@permitzip/bim-sync";
import { WebSocket } from "ws";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { openDb } from "../src/db";
import { blankModel } from "../src/models";

const SECRET = "SECRET-WORDS-OF-THE-OWNER", PUBLIC = "Words everybody may read";
const REDIRECT = "https://assistant.example/oauth/callback";
const roles = ["owner", "editor", "viewer"] as const;
type Role = (typeof roles)[number];
const people = {} as Record<Role, { cookie: string; id: string }>;
let dataDir = "", base = "", modelId = "", port = 0, app: App;

async function start(): Promise<void> {
  const config = (p: number): WebConfig => ({ port: p, host: "127.0.0.1", origin: `http://127.0.0.1:${p}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
  if (!port) {
    const probe = createApp(config(0), { editor: false });
    await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
    port = (probe.server.address() as { port: number }).port;
    await probe.close();
  }
  app = createApp(config(port), { editor: false });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
}
const post = (pathname: string, form: Record<string, string>, cookie = "") => fetch(`${base}${pathname}`, { method: "POST", redirect: "manual",
  headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });

function large(): ModelState {
  const model = blankModel(modelId);
  const levels = Array.from({ length: 2600 }, (_, i) => [`L${i}`, { id: `L${i}`, kind: "level", name: `Level ${i} ${"x".repeat(200)}`, elevationMm: 5000 + i, version: 1, authoredRev: {} }] as const);
  const note = (id: string, extra: object) => [id, { id, kind: "determination", version: 1, authoredRev: {}, determination: { subject: { kind: "model" }, key: id, value: "yes", title: "Made up",
    inputs: [], reasoning: "Made up.", publicNote: PUBLIC, decidedBy: "Owner", confidence: "medium", status: "recorded", ...extra } }] as const;
  return { ...model, elements: { ...model.elements, ...Object.fromEntries(levels),
    ...Object.fromEntries([note("note-1", { privateNote: `${SECRET} 1` }), note("note-2", { privateNotes: [{ partyId: "firm:a", text: `${SECRET} 2` }] })]) } } as unknown as ModelState;
}

interface Page { readonly role: Role; readonly frames: string[]; model(): ModelState | null; close(): void }
/** A page's own line to the model server: every byte it is sent is kept. */
function openPage(role: Role): Page {
  const frames: string[] = [];
  const socket = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, { headers: { cookie: people[role].cookie } });
  const client = new SyncClient({ send: (data) => socket.send(data), close: () => socket.close() }, { id: people[role].id, name: role, kind: "human" }, {}, 0, { modelId });
  socket.on("open", () => client.opened());
  socket.on("message", (data) => { frames.push(data.toString()); client.receive(data.toString()); });
  return { role, frames, model: () => client.confirmedModel(), close: () => { client.closed(); socket.close(); } };
}
async function until(done: () => boolean): Promise<void> {
  for (const end = performance.now() + 20_000; !done() && performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(done()).toBe(true);
}
function expectNotes(role: Role, sent: string): void {
  expect(sent).toContain(PUBLIC);
  expect({ role, getsPrivateWords: sent.includes(SECRET) }).toEqual({ role, getsPrivateWords: role === "owner" });
}

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-notes-"));
  await start();
  for (const role of roles) {
    const answer = await post("/signup", { name: role, email: `${role}@example.test`, password: "correct-horse" });
    people[role] = { cookie: answer.headers.get("set-cookie")!.match(/mutinybim_session=[^;]+/)![0], id: "" };
  }
  modelId = (await post("/models", { name: "Made up", start: "blank" }, people.owner.cookie)).headers.get("location")!.match(/\/m\/([a-z0-9-]+)/)![1]!;
  await app.close();
  const db = openDb(path.join(dataDir, "accounts.sqlite"));
  for (const role of roles) people[role].id = (await db.userByEmail(`${role}@example.test`))!.id;
  for (const [role, may] of [["editor", "edit"], ["viewer", "view"]] as const) await db.share({ modelId, userId: people[role].id, role: may, invitedBy: people.owner.id });
  await db.close();
  await writeFile(path.join(dataDir, "models", `${modelId}.json`), JSON.stringify(large()));
  await start();
}, 120_000);
afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

test.each([[["owner", "editor", "viewer"]], [["viewer", "editor", "owner"]]] as const)("pages that open the model at one moment, asked in the order %j", async (order) => {
  const pages = [...order, ...order].map((role) => openPage(role));
  try {
    await until(() => pages.every((page) => page.model() !== null));
    for (const { role, frames, model } of pages) {
      expect(frames.filter((frame) => frame.startsWith('{"type":"welcome_part"')).length).toBeGreaterThan(1);
      // As it came over the line, and as the page put it together: a word cut in two by a part would hide from the first.
      expectNotes(role, frames.join(""));
      expectNotes(role, JSON.stringify(model()));
      expect(Object.keys(model()!.elements)).toEqual(Object.keys((await app.models.head(modelId)).elements));
    }
  } finally { pages.forEach((page) => page.close()); }
}, 60_000);

test("pages watching while a private note is saved", async () => {
  const pages = roles.map((role) => openPage(role));
  try {
    await until(() => pages.every((page) => page.model() !== null));
    for (const { frames } of pages) frames.length = 0;
    const { sequencer } = (await app.models.host(modelId)).main;
    const command = { type: "record_determination", determinationId: "note-3", subject: { kind: "model" }, key: "third", value: "yes", title: "Made up", reasoning: "Made up.",
      publicNote: PUBLIC, privateNote: `${SECRET} 3`, decidedBy: "Owner", confidence: "high" } as const;
    expect(await sequencer.submit({ idempotencyKey: "note-3", baseRevision: (await sequencer.head()).revision, actor: { id: people.owner.id, name: "owner", kind: "human" }, command })).toMatchObject({ status: "committed" });
    await until(() => pages.every((page) => page.model()?.elements["note-3"] !== undefined));
    for (const { role, frames } of pages) expectNotes(role, frames.join(""));
  } finally { pages.forEach((page) => page.close()); }
}, 60_000);

test.each([[["owner", "editor", "viewer"]], [["viewer", "editor", "owner"]]] as const)("assistants, asked in the order %j", async (order) => {
  const records = jest.spyOn(SyncClient.prototype, "receiveWelcome"), text = jest.spyOn(SyncClient.prototype, "receive");
  for (const role of order) {
    const { cookie } = people[role];
    const { client_id } = await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) })).json() as { client_id: string };
    const verifier = randomBytes(32).toString("base64url"), resource = `${base}/mcp`;
    const request = new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "models", resource });
    const code = new URL((await post("/oauth/authorize", { request: request.toString(), decision: "allow" }, cookie)).headers.get("location")!).searchParams.get("code")!;
    const { access_token } = await (await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource }).toString() })).json() as { access_token: string };
    const client = new Client({ name: "test-assistant", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
    records.mockClear();
    text.mockClear();
    try {
      const answer = await client.callTool({ name: "bim_model_summary", arguments: { model_id: modelId } });
      expect(JSON.stringify(answer)).toContain("elementCount");
      // All the assistant's session was given, of which its answers are made.
      const given = JSON.stringify([records.mock.calls, text.mock.calls]);
      expect(records).toHaveBeenCalled();
      expectNotes(role, given);
      if (role !== "owner") expect(JSON.stringify(answer)).not.toContain(SECRET);
    } finally { await client.close(); }
  }
}, 120_000);
