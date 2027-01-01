/** Shared setup for the hosted model file tests. Each test has a new account database and data folder. */
import type { Command } from "@permitzip/bim-kernel";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { toolFamily } from "@permitzip/bim-mcp";
import { createApp, type App } from "../src/app";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { createLocalWebStorage, type WebStorageContext } from "../src/web-storage";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { type WebConfig } from "../src/config";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { diskFileUrl, diskObjectStore } from "@permitzip/bim-object-store/disk";
import type { HostedScripts } from "../src/script-sandbox";
import { ModelStore, type StarterKind } from "../src/models";

export let dataDir = "";
let app: App | null = null;
export let base = "";
const REDIRECT = "https://assistant.example/oauth/callback";
export const SETS_FAMILY = toolFamily("bim_print_set_pdf") ?? "";
export const BUILDING = `projects/${HOSTED_PROJECT_ID}/building-model`;
/** A model file store's disk folder, linked as the app links it. */
export const onDisk = (root: string) => ({ store: diskObjectStore(root), localFileUrl: (key: string) => valueOrThrow(diskFileUrl(root, key)) });

export async function start(bucket?: ObjectStore, hosted?: Parameters<typeof createLocalWebStorage>[2], scripts: HostedScripts | boolean = false): Promise<App> {
  const config = (port: number): WebConfig => ({ ...(scripts ? { scripts: { mode: "local" as const } } : {}), port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
  const storage = (context: WebStorageContext) => createLocalWebStorage(context, bucket, hosted);
  const probe = createApp(config(0), { editor: false, storage });
  await probe.listen();
  const port = (probe.server.address() as AddressInfo).port;
  await probe.close();
  app = createApp(config(port), { editor: false, approvalWaitMs: 4_000, storage, ...(typeof scripts === "object" ? { scripts } : {}) });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
  return app;
}

export async function stop(): Promise<void> {
  await app?.close();
  app = null;
}

export function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

export function get(pathname: string, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { redirect: "manual", headers: { cookie } });
}

export async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  expect(response.status).toBe(303);
  const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}

export async function makeModel(cookie: string, name: string, start: "blank" | "sample" = "blank"): Promise<string> {
  const response = await post("/models", { name, start }, cookie);
  const id = response.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model id");
  return id;
}

/** Seed an existing model. These cases test issue files, not the model-creation durability protocol. */
export async function seedExistingModel(host: App, ownerId: string, name: string, start: StarterKind = "blank"): Promise<string> {
  const id = `m-${randomBytes(12).toString("hex")}`;
  await host.db.createModel({ id, ownerId, name });
  await new ModelStore(path.join(dataDir, "models")).create(id, start);
  return id;
}

export function rows(sql: string, ...params: string[]): Record<string, unknown>[] {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try {
    return db.prepare(sql).all(...params) as Record<string, unknown>[];
  } finally { db.close(); }
}

export function write(sql: string, ...params: string[]): void {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    db.prepare(sql).run(...params);
  } finally { db.close(); }
}

export function userId(email: string): string {
  const id = rows("SELECT id FROM users WHERE email = ?", email)[0]?.id;
  if (typeof id !== "string") throw new Error(`no account for ${email}`);
  return id;
}

/** The sign-in an assistant does (register, the person allows, the code for tokens), then its connection to one family. */
export async function connectAssistant(cookie: string, family: string): Promise<Client> {
  const registered = (await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }) })).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s-1", scope: "models", resource });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const tokens = (await (await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() })).json()) as { access_token: string };
  const client = new Client({ name: "test-assistant", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(family ? `/packs/${family}/mcp` : "/mcp", base), { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
  return client;
}

export function answerOf(result: unknown): Record<string, unknown> {
  const content = (result as { content?: { text?: string }[] }).content ?? [];
  return JSON.parse(content.map((c) => c.text ?? "").join("\n")) as Record<string, unknown>;
}

export const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const pdf = (words: string) => Buffer.from(`%PDF-1.7\n% ${words}\n%%EOF\n`);
export const setsDir = (personId: string) => path.join(dataDir, "assistant-files", personId, "sets");

/** A printed set as the tool families store it: the PDF, then the record that names it. */
export async function storePrint(personId: string, modelId: string, print: { stamp: string; revision: number; bytes: Buffer; folder?: string }): Promise<string> {
  const stem = `${BUILDING}/sets/${print.folder ?? modelId}/prints/${print.stamp.replace(/[:.]/g, "-")}-rev${print.revision}-${sha(print.bytes).slice(0, 12)}`;
  await mkdir(path.dirname(path.join(setsDir(personId), stem)), { recursive: true });
  await writeFile(path.join(setsDir(personId), `${stem}.pdf`), print.bytes);
  await writeFile(path.join(setsDir(personId), `${stem}.json`), JSON.stringify({ kind: "set_print", modelId, modelRevision: print.revision, pdfFile: `${stem}.pdf`,
    pdfSha256: sha(print.bytes), sheets: [], printedBy: personId, printedByName: "Test Assistant", printedAt: print.stamp }));
  return `${personId}/sets/${stem}.pdf`;
}

/** An issued set as the tool families store it: its own folder, then the summary under the model's sets folder. */
export async function storeIssue(personId: string, modelId: string, issue: { issueId: string; name: string; stamp: string; revision: number; bytes: Buffer }): Promise<string> {
  const pdfFile = `${BUILDING}/issues/${issue.issueId}/set.pdf`;
  await mkdir(path.join(setsDir(personId), BUILDING, "issues", issue.issueId), { recursive: true });
  await writeFile(path.join(setsDir(personId), pdfFile), issue.bytes);
  await writeFile(path.join(setsDir(personId), BUILDING, "issues", issue.issueId, "manifest.json"), "{}");
  await mkdir(path.join(setsDir(personId), BUILDING, "sets", modelId, "issues"), { recursive: true });
  await writeFile(path.join(setsDir(personId), BUILDING, "sets", modelId, "issues", `${issue.issueId}.json`), JSON.stringify({ issueId: issue.issueId, name: issue.name,
    modelRevision: issue.revision, issuedAt: issue.stamp, issuedBy: personId, issuedByName: "Test Assistant", pdfFile, sheets: [] }));
  return `${personId}/sets/${pdfFile}`;
}

export const exists = (file: string) => stat(file).then(() => true, () => false);

export function useModelFilesHost(): void {
  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-files-"));
  });

  afterEach(async () => {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  });
}

export function openOwner(modelId: string, cookie: string, email: string) {
  return AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`,
    token: "local",
    modelId,
    actor: { id: userId(email), kind: "human", name: "Owner" },
    timeoutMs: 5_000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
}

// Exercise real sheet and view exports without tying the Files lifecycle to
// the size or order of the campus sample. Use the same model on both stores.
export async function createDrawing(modelId: string, cookie: string): Promise<void> {
  const session = await openOwner(modelId, cookie, "owner@example.com");
  const commands: Command[] = [
    { type: "create_element", elementId: "wall-1", kind: "wall", levelId: "level-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4200, y: 0 } },
      size: { heightMm: 2700, thicknessMm: 150 } },
    { type: "create_view", viewId: "v-plan", name: "Level 1 plan", viewType: "floor_plan", props: { level: "Level 1" } },
    { type: "set_view_crop", viewId: "v-plan", crop: { min: { x: -1000, y: -1500 }, max: { x: 5500, y: 1500 } } },
    { type: "create_sheet", sheetId: "s-plan", number: "A-101", name: "Level 1 plan" },
    { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-plan", viewId: "v-plan", center: { x: 400, y: 300 }, scale: 48 },
  ];
  try {
    for (const command of commands) {
      expect(await session.edit(command, { idempotencyKey: command.type })).toMatchObject({ status: "saved" });
    }
  } finally {
    session.close();
  }
}
