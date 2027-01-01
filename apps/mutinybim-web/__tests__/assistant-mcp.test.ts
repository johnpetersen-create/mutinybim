/**
 * @jest-environment node
 *
 * Outside assistants over the internet: discovery (protected resource and
 * authorization server metadata), dynamic registration, sign-in with PKCE,
 * tokens (refresh rotation, a reused refresh token ends the grant), the
 * core-only default tool list, a family at /packs/<family>/mcp, every
 * change asking the person (in the assistant, or on the approvals page),
 * and a model shared view-only staying view-only.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CORE_TOOLS, CORE_TOOL_BUDGET, PACK_CONTROL_TOOL, toolFamily } from "@permitzip/bim-mcp";
import { asElementId } from "@permitzip/bim-kernel";
import { AgentSession, SyncClient } from "@permitzip/bim-sync";
import { WebSocket } from "ws";
import { createUploads } from "../src/uploads";
import { ifcReferences, placement, withIfcVersion } from "../src/ifc-references";
import { managedFiles } from "../src/managed-files";
import { webRest } from "../src/db-supabase";
import type { Fetch } from "../src/oauth";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { createApp, type App } from "../src/app";
import { createLocalWebStorage } from "../src/web-storage";
import { approvalTitle } from "../src/assistant-approvals";
import { checkAuthorize, redirectUriMatches } from "../src/assistant-auth";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { WebConfig } from "../src/config";
import { openDb, type ShareRole } from "../src/db";
import { DatabaseSync } from "node:sqlite";
import { shareByInvitation } from "../__fixtures__/invitation";
import { seedTeamShare } from "../__fixtures__/team-share";

let dataDir = "";
let app: App | null = null;
let base = "";
const REDIRECT = "https://assistant.example/oauth/callback";
const EDIT_FAMILY = toolFamily("bim_create_level") ?? "";

function config(port: number): WebConfig {
  return { port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false };
}

async function start(): Promise<void> {
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), { editor: false, approvalWaitMs: 4_000 });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
}

async function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  expect(response.status).toBe(303);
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

async function register(redirectUris: readonly string[] = [REDIRECT]): Promise<Response> {
  return fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: redirectUris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }) });
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** The whole sign-in an assistant does: register, the person allows, the code for tokens. */
async function signInAssistant(cookie: string, resource = `${base}/mcp`, scope = "models"): Promise<{ clientId: string; access: string; refresh: string; consentHtml: string }> {
  const registered = (await (await register()).json()) as { client_id: string };
  const { verifier, challenge } = pkce();
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s-1", scope, resource });
  const consent = await fetch(`${base}/oauth/authorize?${params}`, { headers: { cookie } });
  expect(consent.status).toBe(200);
  const consentHtml = await consent.text();
  expect(consentHtml).toContain("Let “Test Assistant” use your models?");
  if (scope === "models") {
    expect(consentHtml).toContain("Only with your approval can it create a model, change company access or publish a public showcase.");
    expect(consentHtml).not.toContain("can’t share or delete models");
  }
  // The browser checks form-action on every redirect after Allow, and an assistant's callback can go on to its app scheme.
  expect(consent.headers.get("content-security-policy")).not.toContain("form-action");
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  expect(allowed.status).toBe(303);
  const back = new URL(allowed.headers.get("location") ?? "");
  expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("s-1");
  expect(back.searchParams.get("iss")).toBe(base);
  const code = back.searchParams.get("code") ?? "";
  const token = async (verifierUsed: string) =>
    fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifierUsed, resource }).toString() });
  const wrong = await token(pkce().verifier);
  expect(wrong.status).toBe(400);
  expect(((await wrong.json()) as { error: string }).error).toBe("invalid_grant");
  // A wrong verifier used the code up, as a stolen code would be: sign in again for a fresh one.
  const again = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code2 = new URL(again.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const ok = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() });
  expect(ok.status).toBe(200);
  const tokens = (await ok.json()) as { access_token: string; refresh_token: string; token_type: string; expires_in: number };
  expect(tokens.token_type).toBe("Bearer");
  expect(tokens.expires_in).toBe(3600);
  const reused = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier }).toString() });
  expect(reused.status).toBe(400);
  return { clientId: registered.client_id, access: tokens.access_token, refresh: tokens.refresh_token, consentHtml };
}

/** What the assistant's approval box answers. "cancel": closed without a choice. "unticked": sent with Approve off. */
type BoxAnswer = "accept" | "decline" | "cancel" | "unticked";

async function connect(access: string, pathname = "/mcp", elicit?: (message: string) => BoxAnswer | Promise<BoxAnswer>): Promise<Client> {
  const client = new Client({ name: "test-assistant", version: "1.0.0" }, elicit ? { capabilities: { elicitation: {} } } : {});
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      const said = await elicit(String(request.params.message));
      return said === "accept" || said === "unticked" ? { action: "accept", content: { approve: said === "accept" } } : { action: said };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(pathname, base), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return client;
}

function textOf(result: unknown): string {
  const content = (result as { content?: { text?: string }[] }).content ?? [];
  return content.map((c) => c.text ?? "").join("\n");
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-mcp-"));
  await start();
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

test("a person saves several connections together and can approve one exact, read-only assistant proposal", async () => {
  const cookie = await signUp("batch@example.test", "Batch");
  const other = await signUp("other@example.test", "Other");
  const first = await signInAssistant(cookie), second = await signInAssistant(cookie);
  const client = await connect(first.access), peer = await connect(second.access);
  const grants = await app!.db.assistantGrantsOf((await app!.db.userByEmail("batch@example.test"))!.id);
  const a = grants.find(g => g.client_id === first.clientId)!.id;
  const b = grants.find(g => g.client_id === second.clientId)!.id;
  const run = async (who: Client, name: string, args: Record<string, unknown>) =>
    JSON.parse(textOf(await who.callTool({ name, arguments: args }))) as Record<string, unknown>;
  const settings = async (who: Client) => {
    const info = await run(who, "bim_script_reference", { search: "assistant permissions" });
    return (info.actions as { action: string; allowedWithoutAsking: boolean }[]).filter(r => r.allowedWithoutAsking).map(r => r.action).sort();
  };
  const endpoint = "/connect/permissions/review";
  const submit = (form: URLSearchParams, session = cookie, origin = base) => fetch(base + endpoint, {
    method: "POST", redirect: "manual", headers: { cookie: session, origin }, body: form,
  });
  const script = { key: "host.assistant-permissions", version: "1" };
  const propose = async (values: Record<string, string>) => {
    const result = await run(client, "bim_run_script", { model_id: "account", script, values });
    expect(result).toMatchObject({ status: "previewed", nothing_changed: true });
    expect(result.apply_with).toBeUndefined();
    const url = new URL(String(result.reviewUrl));
    expect(url.origin).toBe(base);
    return url;
  };
  const review = (url: URL, session = cookie) => fetch(url, { headers: { cookie: session } });
  const targets = (url: URL, ...ids: string[]) => {
    const form = new URLSearchParams({ proposal: url.searchParams.get("review")! });
    for (const id of ids) form.append("target", id);
    return form;
  };
  try {
    const form = { ["previous." + a]: "initial", ["allow." + a]: "cover",
      ["previous." + b]: "initial", ["allow." + b]: "save", focus: a };
    const response = await post("/connect/permissions", form, cookie);
    expect(response.status).toBe(303);
    expect(await (await review(new URL(response.headers.get("location")!, base))).text()).toContain("All changes saved");
    expect(await settings(client)).toEqual(["cover"]);
    expect(await settings(peer)).toEqual(["save"]);
    expect((await post("/connect/permissions", form, cookie)).status).toBe(409);
    expect((await post("/connect/permissions", form, other)).status).toBe(409);
    expect(await run(client, "bim_check_output", { script })).toMatchObject({ ok: true });
    expect(await run(client, "bim_run_script", { script, values: { actions: "unknown" } })).toMatchObject({ status: "refused" });
    const preset = new URL("/connect?template=covers&scope=all", base);
    const presetHtml = await (await review(preset)).text();
    expect(presetHtml).toContain("All listed connections are selected");
    expect(presetHtml).toContain("Change covers");
    expect(presetHtml).not.toContain("Withdraw showcases");
    expect(await settings(peer)).toEqual(["save"]);
    const url = await propose({ scope: "all", actions: "cover,withdraw,unshare" });
    expect((await review(url, other)).status).toBe(409);
    const html = await (await review(url)).text();
    expect(html).toContain("Approve selected connections");
    expect(html).toContain("Withdraw showcases");
    expect(html).toContain("Remove company view access");
    const late = await signInAssistant(cookie);
    const wrong = (await app!.db.assistantGrantsOf(grants[0]!.user_id)).find(g => g.client_id === late.clientId)!.id;
    expect((await submit(targets(url, a, wrong))).status).toBe(409);
    expect((await submit(targets(url, a, b), other)).status).toBe(409);
    expect((await submit(targets(url, a, b), cookie, "https://other.example")).status).toBe(403);
    expect(await settings(client)).toEqual(["cover"]);
    expect(await settings(peer)).toEqual(["save"]);
    expect((await submit(targets(url, a, b))).status).toBe(303);
    expect((await submit(targets(url, a, b))).status).toBe(409);
    expect(await settings(client)).toEqual(["cover", "unshare", "withdraw"]);
    expect(await settings(peer)).toEqual(["cover", "save", "unshare", "withdraw"]);
    const stale = await propose({ actions: "edit", scope: "all" });
    const remove = await propose({ template: "cleanup", mode: "remove" });
    expect((await submit(targets(remove, b))).status).toBe(409);
    expect((await submit(targets(remove, a))).status).toBe(303);
    expect((await submit(targets(stale, a, b))).status).toBe(409);
    expect(await settings(client)).toEqual(["cover"]);
    expect(await settings(peer)).toEqual(["cover", "save", "unshare", "withdraw"]);
    const decline = await propose({ template: "showcase", scope: "choose" });
    const no = targets(decline, a);
    no.set("decline", "yes");
    expect((await submit(no)).status).toBe(303);
    expect((await submit(targets(decline, a))).status).toBe(409);
    const revoked = await propose({ actions: "publish", scope: "all" });
    await post("/connect/assistants/" + a + "/delete", {}, cookie);
    expect((await submit(targets(revoked, b))).status).toBe(409);
    expect(await settings(peer)).not.toContain("publish");
  } finally { await client.close(); await peer.close(); }
}, 120_000);

test("discovery: /mcp asks for sign-in and names its metadata, which names this app's sign-in server", async () => {
  const bare = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
  expect(bare.status).toBe(401);
  const challenge = bare.headers.get("www-authenticate") ?? "";
  expect(challenge).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  expect(challenge).toContain('scope="models"');
  const resource = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
  expect(resource).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["models"] });
  const family = (await (await fetch(`${base}/.well-known/oauth-protected-resource/packs/${EDIT_FAMILY}/mcp`)).json()) as Record<string, unknown>;
  expect(family.resource).toBe(`${base}/packs/${EDIT_FAMILY}/mcp`);
  expect((await fetch(`${base}/.well-known/oauth-protected-resource/packs/everything/mcp`)).status).toBe(404);
  const server = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
  expect(server).toMatchObject({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
});

test("registration refuses unsafe return addresses; sign-in needs the person, PKCE and a one-time code", async () => {
  const evil = await register(["http://evil.example/cb"]);
  expect(evil.status).toBe(400);
  expect(((await evil.json()) as { error: string }).error).toBe("invalid_redirect_uri");
  expect((await register(["javascript:alert(1)"])).status).toBe(400);
  const okDesktop = await register(["http://127.0.0.1:33418/callback", "cursor://anysphere.cursor-mcp/oauth/callback"]);
  expect(okDesktop.status).toBe(201);

  const registered = (await (await register()).json()) as { client_id: string };
  const signedOut = await fetch(`${base}/oauth/authorize?client_id=${registered.client_id}&response_type=code`, { redirect: "manual" });
  expect(signedOut.status).toBe(303);
  expect(signedOut.headers.get("location")).toMatch(/^\/login\?return_to=%2Foauth%2Fauthorize/);

  const cookie = await signUp("sam@example.com", "Sam Example");
  const wrongBack = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ client_id: registered.client_id, response_type: "code", redirect_uri: "https://elsewhere.example/cb", code_challenge: pkce().challenge, code_challenge_method: "S256" })}`, { headers: { cookie }, redirect: "manual" });
  expect(wrongBack.status).toBe(400);
  expect(await wrongBack.text()).toContain("didn&#x27;t register");
  const noPkce = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ client_id: registered.client_id, response_type: "code", redirect_uri: REDIRECT, state: "x" })}`, { headers: { cookie }, redirect: "manual" });
  expect(noPkce.status).toBe(303);
  expect(new URL(noPkce.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_request");
  const otherServer = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ client_id: registered.client_id, response_type: "code", redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256", resource: "https://other.example/mcp" })}`, { headers: { cookie }, redirect: "manual" });
  expect(new URL(otherServer.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_target");

  const declined = await post("/oauth/authorize", { request: new URLSearchParams({ client_id: registered.client_id, response_type: "code", redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256", state: "d" }).toString(), decision: "deny" }, cookie);
  expect(new URL(declined.headers.get("location") ?? "").searchParams.get("error")).toBe("access_denied");

  const tokens = await signInAssistant(cookie);
  const connectPage = await (await fetch(`${base}/connect`, { headers: { cookie } })).text();
  expect(connectPage).toContain(`${base}/mcp`);
  expect(connectPage).toContain("Test Assistant");
  expect(tokens.access.startsWith("mba_")).toBe(true);
});

test("tokens: refresh rotates, a reused refresh token ends the sign-in, and signing out from Connect ends it too", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const first = await signInAssistant(cookie);
  const refresh = (token: string) => fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: first.clientId }).toString() });
  const rotated = await refresh(first.refresh);
  expect(rotated.status).toBe(200);
  const next = (await rotated.json()) as { access_token: string; refresh_token: string };
  expect(next.refresh_token).not.toBe(first.refresh);
  const oldAccess = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${first.access}`, "content-type": "application/json" }, body: "{}" });
  expect(oldAccess.status).toBe(401);
  expect(oldAccess.headers.get("www-authenticate")).toContain('error="invalid_token"');
  const client = await connect(next.access_token);
  await client.close();
  const replay = await refresh(first.refresh);
  expect(replay.status).toBe(400);
  const ended = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${next.access_token}`, "content-type": "application/json" }, body: "{}" });
  expect(ended.status).toBe(401);

  const second = await signInAssistant(cookie);
  const page = await (await fetch(`${base}/connect`, { headers: { cookie } })).text();
  const grantId = page.match(/\/connect\/assistants\/([0-9a-f-]{36})\/delete/)?.[1];
  expect(grantId).toBeTruthy();
  await post(`/connect/assistants/${grantId}/delete`, {}, cookie);
  expect((await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${second.access}`, "content-type": "application/json" }, body: "{}" })).status).toBe(401);
});

test("records that don't answer in time end a tool call in words, not the site's error page", async () => {
  const cookie = await signUp("late-records@example.test", "Late records");
  const { access } = await signInAssistant(cookie);
  const client = await connect(access);
  const late = () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  jest.spyOn(console, "error").mockImplementation(() => {});
  const grants = jest.spyOn(app!.db, "assistantGrantByAccess").mockImplementation(late);

  const ended = await client.callTool({ name: "bim_script_reference", arguments: {} });
  expect(ended.isError).toBe(true);
  expect(textOf(ended)).toBe("The server's records didn't answer in time, so this call wasn't run and nothing changed. Send it again.");
  grants.mockRestore();
  // The same call again, in the same session, is answered.
  expect((await client.callTool({ name: "bim_script_reference", arguments: {} })).isError).not.toBe(true);

  // Any other message gets a plain protocol error it can try again after.
  jest.spyOn(app!.db, "assistantGrantByAccess").mockImplementationOnce(late);
  const start = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) });
  expect(start.status).toBe(503);
  expect(start.headers.get("retry-after")).toBe("2");
  expect(await start.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32000, message: "The server's records didn't answer in time, so this request wasn't run and nothing changed. Send it again." } });
  await client.close();
}, 60_000);

test("a message the tool server already has is never said not to have run", async () => {
  const cookie = await signUp("handed-over@example.test", "Handed over");
  const { access } = await signInAssistant(cookie);
  const send = (body: unknown, session?: string) => fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
  const start = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
  const late = () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  jest.spyOn(console, "error").mockImplementation(() => {});
  const opened = await send(start);
  const session = opened.headers.get("mcp-session-id") ?? "";
  expect(session).not.toBe("");
  await opened.text();

  // Several calls in one message, then a person's answer to an approval box: it has an id but names no method.
  for (const body of [[{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bim_script_reference", arguments: {} } }], { jsonrpc: "2.0", id: 3, result: { action: "accept" } }]) {
    const handled = jest.spyOn(WebStandardStreamableHTTPServerTransport.prototype, "handleRequest").mockImplementationOnce(late);
    const answer = await send(body, session);
    expect(handled).toHaveBeenCalled();
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toContain("wasn't run");
    handled.mockRestore();
  }
  // A session that started, but whose record wasn't saved.
  const saved = jest.spyOn(app!.db, "saveAssistantSession").mockImplementationOnce(late);
  const unsaved = await send(start);
  expect(saved).toHaveBeenCalled();
  expect(await unsaved.text()).not.toContain("wasn't run");
}, 60_000);

test("shutdown drains a running MCP tool after its response stream disconnects", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const { access } = await signInAssistant(cookie);
  const client = await connect(access);
  const current = app!;
  const events: string[] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const close = current.db.close.bind(current.db);
  jest.spyOn(current.db, "close").mockImplementation(async () => { events.push("records"); await close(); });
  jest.spyOn(current.db, "modelsOf").mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    events.push("tool");
    return [];
  });
  const pending = client.callTool({ name: "bim_model_summary", arguments: { model_id: "list" } }).catch(() => null);
  try {
    await entered.promise;
    const closed = new Promise<void>((resolve) => current.server.once("close", resolve));
    const done = current.close();
    app = null;
    await closed;
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await done;
    expect(events).toEqual(["tool", "records"]);
  } finally {
    release.resolve();
    await client.close();
    await pending;
  }
});

test("/mcp lists only the core (ten at most); /packs/<family>/mcp adds that family", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const { access } = await signInAssistant(cookie);
  const core = await connect(access);
  const names = (await core.listTools()).tools.map((t) => t.name);
  expect(names).toEqual([...CORE_TOOLS, PACK_CONTROL_TOOL]);
  expect(names.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
  expect(core.getInstructions()).toContain("Sam Example");
  await core.close();
  const family = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  expect((await family.listTools()).tools.map((t) => t.name)).toContain("bim_create_level");
  await family.close();
});

test("every change asks first: the assistant's own box, or the approvals page; a decline changes nothing", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const levels = async () => Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level").length;
  expect(await levels()).toBe(1);

  const asked: string[] = [];
  const withBox = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, (message) => (asked.push(message), "accept"));
  const landed = await withBox.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } });
  expect(asked[0]).toContain("Sample Warehouse");
  expect(textOf(landed)).toContain('"saved"');
  expect(await levels()).toBe(2);
  await withBox.close();

  // A person who reads the box and says no: declined, nothing changes.
  const declining = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, () => new Promise((r) => setTimeout(() => r("decline"), 1_700)));
  const refused = await declining.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 3", elevation_ft: 24 } });
  expect(textOf(refused)).toContain("declined");
  expect(await levels()).toBe(2);
  await declining.close();

  // An assistant that says no at once never showed the box: the change waits on the approvals page instead.
  const hasty = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, () => "decline");
  const hastyCall = textOf(await hasty.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Hasty", elevation_ft: 50 } }));
  expect(hastyCall).toContain("awaiting_approval");
  const hastyId = hastyCall.match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
  expect((await post(`/approvals/${hastyId}`, { decision: "decline" }, cookie)).status).toBe(200);
  expect(await levels()).toBe(2);
  await hasty.close();

  // A declined edit still has a history link. Only a waiting edit has an approval form.
  const waitingEdit = async () => (await (await fetch(`${base}/approvals`, { headers: { cookie } })).text()).match(/ action="\/approvals\/([0-9a-f-]{36})"/)?.[1];
  expect(await waitingEdit()).toBeUndefined();

  // No approval box: the change waits on the approvals page; approving it there lands it.
  const plain = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  const call = plain.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 3", elevation_ft: 24 } });
  let approvalId: string | undefined;
  for (let i = 0; i < 40 && !approvalId; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    approvalId = await waitingEdit();
  }
  expect(approvalId).toBeTruthy();
  expect(approvalId).not.toBe(hastyId);
  const answered = await post(`/approvals/${approvalId}`, { decision: "approve" }, cookie);
  expect(answered.status).toBe(200);
  expect(textOf(await call)).toContain('"saved"');
  expect(await levels()).toBe(3);

  // Nobody answers in time: the call returns "waiting", and approving later still lands it.
  const late = await plain.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 4", elevation_ft: 36 } });
  const words = textOf(late);
  expect(words).toContain("awaiting_approval");
  const lateId = words.match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
  expect(await levels()).toBe(3);
  const page = await (await post(`/approvals/${lateId}`, { decision: "approve" }, cookie)).text();
  expect(page).toContain("Approved and applied");
  expect(await levels()).toBe(4);
  await plain.close();
}, 30_000);

test.each(["decline", "unticked"] as const)("a box answered %s is the person's no: nothing changes and no request is left waiting", async (said) => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, () => new Promise((r) => setTimeout(() => r(said), 1_700)));
  try {
    const before = await app!.models.head(modelId);
    const words = textOf(await client.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } }));
    expect(words).toContain("not_approved");
    expect(words).toContain("Sam Example declined it");
    expect(await app!.models.head(modelId)).toEqual(before);
    expect(await (await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie } })).json()).toEqual({ waiting: [] });
  } finally { await client.close(); }
}, 30_000);

test("a box closed without an answer is not a decline: the change waits on the approvals page and lands only once approved there", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, () => new Promise((r) => setTimeout(() => r("cancel"), 1_700)));
  try {
    const before = await app!.models.head(modelId);
    const words = textOf(await client.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } }));
    expect(words).toContain("awaiting_approval");
    expect(words).not.toContain("declined");
    expect(await app!.models.head(modelId)).toEqual(before);
    const id = words.match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
    expect(await (await post(`/approvals/${id}`, { decision: "approve" }, cookie)).text()).toContain("Approved and applied");
    expect(Object.values((await app!.models.head(modelId)).elements).filter((e) => e.kind === "level")).toHaveLength(2);
  } finally { await client.close(); }
}, 30_000);

test.each([false, true])("a change approved as the call stops waiting respects the originating grant (revoked: %s)", async revoked => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const levels = async () => Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level").length;
  const plain = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  const call = plain.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } });
  let id: string | undefined;
  for (let i = 0; i < 40 && !id; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    id = (await (await fetch(`${base}/approvals`, { headers: { cookie } })).text()).match(/ action="\/approvals\/([0-9a-f-]{36})"/)?.[1];
  }
  // A hosted account database answers over the network: hold its answer to the approval until the call has given up.
  const db = app!.db;
  const write = db.updateAssistantApproval.bind(db);
  const recorded = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  jest.spyOn(db, "updateAssistantApproval").mockImplementationOnce(async (...args) => {
    const saved = await write(...args);
    recorded.resolve();
    await answer.promise;
    return saved;
  });
  const approved = post(`/approvals/${id}`, { decision: "approve" }, cookie);
  await recorded.promise;
  expect(textOf(await call)).toContain("awaiting_approval");
  if (revoked) {
    await fetch(`${base}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: access }) });
    await signInAssistant(cookie); // A new connection under the same name cannot inherit the old request.
  }
  answer.resolve();
  const words = revoked ? "disconnected" : "Approved and applied";
  expect(await (await approved).text()).toContain(words);
  expect(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie } })).text()).toContain(words);
  expect(await levels()).toBe(revoked ? 1 : 2);
  await plain.close();
}, 30_000);

test("a direct edit rechecks the assistant grant when the page answers a waiting call", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const user = await app!.db.userByEmail("sam@example.com");
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  try {
    const call = client.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } });
    let id: string | undefined;
    for (let i = 0; i < 40 && !id; i++) {
      await new Promise(r => setTimeout(r, 50));
      id = (await (await fetch(`${base}/approvals`, { headers: { cookie } })).text()).match(/ action="\/approvals\/([0-9a-f-]{36})"/)?.[1];
    }
    expect(id).toBeTruthy();
    await app!.db.deleteAssistantGrantsOf(user!.id);
    await post(`/approvals/${id}`, { decision: "approve" }, cookie);
    const result = await call;
    expect(textOf(result)).toContain("disconnected");
    expect(Object.values((await app!.models.head(modelId)).elements).filter(e => e.kind === "level")).toHaveLength(1);
  } finally { await client.close(); }
}, 30_000);

test("an approved direct edit without a saved revision never reads Applied after restart", async () => {
  const cookie = await signUp("save-failure@example.test", "Sam Example");
  const owner = await app!.db.userByEmail("save-failure@example.test");
  if (!owner) throw new Error("Missing test owner");
  const modelId = "snapshot-fault";
  await app!.models.create(modelId, "blank");
  await app!.db.createModel({ id: modelId, ownerId: owner.id, name: "Snapshot fault" });
  await app!.models.host(modelId);
  const { access } = await signInAssistant(cookie);
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  const target = path.join(dataDir, "models", modelId + ".json");
  const before = await app!.models.head(modelId);
  const parked = target + ".before";
  const logs = jest.spyOn(console, "error").mockImplementation(() => {});
  let id: string | undefined;
  try {
    await rename(target, parked);
    await mkdir(target);
    const call = client.callTool({ name: "bim_create_level", arguments: {
      project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Unsaved floor", elevation_ft: 12,
    } });
    for (let i = 0; i < 40 && !id; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const page = await fetch(base + "/api/hosted/approvals/waiting", { headers: { cookie } });
      id = ((await page.json()) as { waiting: { id: string }[] }).waiting[0]?.id;
    }
    expect(id).toBeTruthy();
    expect((await post("/approvals/" + id, { decision: "approve" }, cookie)).status).toBe(200);
    expect(textOf(await call)).toContain("not_saved_yet");
    const page = await (await fetch(base + "/approvals/" + id, { headers: { cookie } })).text();
    expect(page).not.toContain(">Applied<");
    expect(page).toContain("confirmed it yet");
    await client.close();
    await app!.close();
    await rename(target, target + ".blocked");
    await rename(parked, target);
    await start();
    expect((await app!.models.head(modelId)).revision).toBe(before.revision);
    const reopened = await (await fetch(base + "/approvals/" + id, { headers: { cookie } })).text();
    expect(reopened).toContain("confirmed it yet");
    expect(reopened).not.toContain(">Applied<");
  } finally {
    logs.mockRestore();
    await client.close();
  }
}, 55_000);

test("the editor can tell whether a person has an assistant at all, and only about themselves", async () => {
  const [sam, pat] = [await signUp("sam@example.com", "Sam Example"), await signUp("pat@example.com", "Pat Example")];
  const connected = async (cookie: string) => (await fetch(`${base}/api/hosted/assistants`, { headers: { cookie } })).json();
  expect(await connected(sam)).toEqual({ connected: false });
  await signInAssistant(sam);
  expect(await connected(sam)).toEqual({ connected: true });
  expect(await connected(pat)).toEqual({ connected: false });
  await post("/connect/keys", { label: "Desk" }, pat);
  expect(await connected(pat)).toEqual({ connected: true });
  // One whose sign-in ran out has to be connected again.
  const user = await app!.db.userByEmail("sam@example.com");
  const [grant] = await app!.db.assistantGrantsOf(user!.id);
  jest.spyOn(app!.db, "assistantGrantsOf").mockResolvedValueOnce([{ ...grant!, refresh_expires_at: "2020-01-01T00:00:00.000Z" }]);
  expect(await connected(sam)).toEqual({ connected: false });
  expect((await fetch(`${base}/api/hosted/assistants`)).status).toBe(401);
});

test("a waiting change shows on every signed-in page and to the editor, only to its person, and reads Applied once it landed", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const pat = await signUp("pat@example.com", "Pat Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const { access } = await signInAssistant(sam);
  const pageOf = async (pathname: string, cookie: string) => (await fetch(`${base}${pathname}`, { headers: { cookie } })).text();
  const waitingOf = (cookie: string) => fetch(`${base}/api/hosted/approvals/waiting`, { headers: cookie ? { cookie } : {} });
  type Waiting = { waiting: { id: string; assistant: string; modelId: string; modelName: string; title: string; href: string }[] };

  // Nothing waiting: the Approvals link is there with no count, and no notice.
  const quiet = await pageOf("/models", sam);
  expect(quiet).toContain('data-testid="nav-approvals"');
  expect(quiet).toMatch(/hidden=""[^>]*data-testid="nav-approvals-count">0</);
  expect(quiet).not.toContain('data-testid="approval-notice"');
  expect(quiet).toContain("<title>My models");
  expect(await (await waitingOf(sam)).json()).toEqual({ waiting: [] });

  const plain = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  const call = plain.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } });
  let waiting: Waiting["waiting"] = [];
  for (let i = 0; i < 40 && waiting.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    waiting = ((await (await waitingOf(sam)).json()) as Waiting).waiting;
  }
  expect(waiting).toHaveLength(1);
  const id = waiting[0]?.id ?? "";
  expect(waiting[0]).toMatchObject({ assistant: "Test Assistant", modelId, modelName: "Sample Warehouse", title: "Create level “Level 2”, in “Sample Warehouse”", href: `/approvals/${id}` });

  // Only its person: someone else and a signed-out caller see nothing, and can't answer it.
  expect(await (await waitingOf(pat)).json()).toEqual({ waiting: [] });
  expect((await waitingOf("")).status).toBe(401);
  expect(await pageOf("/models", pat)).not.toContain('data-testid="approval-notice"');
  expect((await post(`/approvals/${id}`, { decision: "approve" }, pat)).status).toBe(404);
  const elsewhere = await fetch(`${base}/approvals/${id}`, { method: "POST", headers: { origin: "https://elsewhere.example", cookie: sam, "content-type": "application/x-www-form-urlencoded" }, body: "decision=approve" });
  expect(elsewhere.status).toBe(403);
  expect((await post(`/approvals/${id}`, {}, sam)).status).toBe(400);
  expect(((await (await waitingOf(sam)).json()) as Waiting).waiting).toHaveLength(1);

  // My models (and the other signed-in pages) say so: the count, who, which model by name, and Approve / Decline.
  for (const pathname of ["/models", "/connect", "/settings"]) {
    const shown = await pageOf(pathname, sam);
    expect(shown).toMatch(/data-testid="nav-approvals-count">1</);
    expect(shown).toContain('data-testid="approval-notice"');
    expect(shown).toContain("Test Assistant is waiting for your approval to change “Sample Warehouse”");
    expect(shown).toContain(`action="/approvals/${id}"`);
    expect(shown).toContain("<title>(1) ");
    expect(shown).toContain('src="/static/approvals.js"');
  }
  expect((await fetch(`${base}/static/approvals.js`)).status).toBe(200);

  // Approved from the editor's notice (a background post that reads JSON) while the assistant's call still waits.
  const answered = await fetch(`${base}/approvals/${id}`, { method: "POST", headers: { origin: base, cookie: sam, accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: "decision=approve" });
  expect(answered.status).toBe(200);
  expect(await answered.json()).toMatchObject({ id, state: "approved" });
  expect(textOf(await call)).toContain('"saved"');

  // The assistant applied it, so the page must not go on saying "applying it now".
  const item = await pageOf(`/approvals/${id}`, sam);
  expect(item).toContain("Approved and applied (model revision");
  expect(item).toContain(">Applied<");
  expect(item).not.toContain("applying it now");
  expect(await (await waitingOf(sam)).json()).toEqual({ waiting: [] });
  const after = await pageOf("/models", sam);
  expect(after).not.toContain('data-testid="approval-notice"');
  expect(after).toMatch(/hidden=""[^>]*data-testid="nav-approvals-count">0</);
  await plain.close();
}, 30_000);

test("an approval's title names the model and what changes, never the model's id", () => {
  const modelId = "m-0123456789abcdef0123";
  expect(approvalTitle({ summary: `land "Mechanical: supply ductwork" in model ${modelId} as one undo step: 319 new, 0 changed, 0 deleted`, modelId, modelName: "Sample Project" })).toBe("Mechanical: supply ductwork — 319 new, 0 changed, 0 deleted, in “Sample Project”");
  expect(approvalTitle({ summary: `land "Mechanical: supply ductwork" (the agent's description) in model ${modelId} as one undo step: 319 new, 0 changed, 0 deleted`, modelId, modelName: "Sample Project" })).toBe("Mechanical: supply ductwork — 319 new, 0 changed, 0 deleted, in “Sample Project”");
  expect(approvalTitle({ summary: `make the edit "create_level" in model ${modelId}`, modelId, modelName: "Sample Project" })).toBe("Make the edit \"create_level\" in “Sample Project”");
  expect(approvalTitle({ summary: "save 2 part types (Fan, Coil) and the script version to the library", modelId: "", modelName: "your script library" })).toBe("Save 2 part types (Fan, Coil) and the script version to the library");
});

test("an assistant can find a shared model after 40 owned models and loses it when sharing ends", async () => {
  const owner = await signUp("owner@example.test", "Alex");
  const viewer = await signUp("viewer@example.test", "Bea");
  const ownerId = (await app?.db.userByEmail("owner@example.test"))?.id;
  const userId = (await app?.db.userByEmail("viewer@example.test"))?.id;
  if (!app || !ownerId || !userId) throw new Error("Missing fixture accounts");
  // Only the shared model needs a drawing. Fill the first page with catalog rows.
  for (let i = 0; i < 40; i++) {
    await app.db.createModel({ id: `m-owned-${i}`, ownerId: userId, name: `Office ${i}` });
  }
  const modelId = await makeModel(owner, "Shared hall");
  await app.db.share({ modelId, userId, role: "view", invitedBy: ownerId });
  const { access } = await signInAssistant(viewer);
  const client = await connect(access);
  const summary = (model_id: string) => client.callTool({ name: "bim_model_summary", arguments: { model_id } });
  try {
    const first = textOf(await summary("list"));
    expect(first.match(/Office /g)).toHaveLength(40);
    expect(first).not.toContain(modelId);
    expect(first).toContain("list:2");
    expect(client.getInstructions()).toContain("list:2");
    const second = textOf(await summary("list:2"));
    expect(second).toContain(`Shared hall (model_id ${modelId}, view only, shared by Alex)`);
    expect(second).not.toMatch(/Office |list:3/);
    expect((await summary(modelId)).isError).toBeFalsy();
    await app.db.unshare(modelId, userId, ownerId);
    expect(textOf(await summary("list"))).not.toContain("list:2");
    expect(textOf(await summary("list:2"))).toContain('model_id "list"');
    expect((await summary(modelId)).isError).toBe(true);
  } finally { await client.close(); }
}, 30_000);

test("an assistant lists East plant once and reads its new role in the same session", async () => {
  const alex = await signUp("alex@example.test", "Alex");
  const bea = await signUp("bea@example.test", "Bea");
  const modelId = await makeModel(alex, "East plant");
  const alexId = (await app?.db.userByEmail("alex@example.test"))?.id;
  const beaId = (await app?.db.userByEmail("bea@example.test"))?.id;
  if (!alexId || !beaId || !app) throw new Error("Missing fixture accounts");
  const sqlitePath = path.join(dataDir, "accounts.sqlite");
  seedTeamShare(sqlitePath, { id: "mech", name: "Mechanical", ownerId: alexId, memberId: beaId, modelId, role: "edit" });
  await shareByInvitation(base, dataDir, { owner: alex, recipient: bea, modelId, email: "bea@example.test", role: "view" });
  await app.db.transfers.offer("open-offer", modelId, alexId, beaId, "none");
  const { access, consentHtml } = await signInAssistant(bea);
  expect(consentHtml).toContain("and the 1 shared with you");
  const client = await connect(access);
  try {
    const listing = () => client.callTool({ name: "bim_model_summary", arguments: { model_id: "list" } }).then(textOf);
    expect(client.getInstructions()).toContain("you can edit, shared by Alex, via Mechanical");
    expect((await listing()).match(/East plant/g)).toHaveLength(1);
    const db = new DatabaseSync(sqlitePath);
    try { db.prepare("DELETE FROM team_shares WHERE team_id = ? AND model_id = ?").run("mech", modelId); }
    finally { db.close(); }
    const changed = await listing();
    expect(changed).toContain(`East plant (model_id ${modelId}, view only, shared by Alex)`);
    expect(changed).not.toContain("Mechanical");
    expect(await app.db.transfers.respond("open-offer", beaId, "accept", 5)).toMatchObject({ state: "accepted" });
  } finally { await client.close(); }
}, 30_000);

test("two teams, an overlapping member and an invited reviewer keep their exact hosted model and history scope as grants change", async () => {
  if (!app) throw new Error("Missing test app");
  const db = app.db;
  async function person(name: string) {
    const email = `${name.toLowerCase().replaceAll(" ", "-")}@example.test`;
    const cookie = await signUp(email, name);
    const user = await db.userByEmail(email);
    if (!user) throw new Error(`Missing fixture account: ${name}`);
    return { name, email, cookie, id: user.id };
  }
  const owner = await person("Model Owner");
  const northMember = await person("North Member");
  const southMember = await person("South Member");
  const both = await person("Both Teams");
  const guest = await person("Guest Reviewer");
  const north = { id: await makeModel(owner.cookie, "North plant matrix"), name: "North plant matrix", datum: "North archive datum", added: "North after issue", version: "North issued history" };
  const south = { id: await makeModel(owner.cookie, "South plant matrix"), name: "South plant matrix", datum: "South archive datum", added: "South after issue", version: "South issued history" };
  const levelId = "matrix-datum"; // Deliberately the same element id on both models.
  const addedId = "matrix-after-issue";
  const sqlitePath = path.join(dataDir, "accounts.sqlite");
  seedTeamShare(sqlitePath, { id: "north-team", name: "North engineering", ownerId: owner.id, memberId: northMember.id, modelId: north.id, role: "edit" });
  seedTeamShare(sqlitePath, { id: "south-team", name: "South engineering", ownerId: owner.id, memberId: southMember.id, modelId: south.id, role: "view" });
  // There are no team-management forms yet. Team fixtures seed the real roster and share tables.
  const sqlite = new DatabaseSync(sqlitePath);
  try {
    const addMember = sqlite.prepare("INSERT INTO team_members(team_id, user_id, role, added_by, created_at) VALUES (?, ?, 'member', ?, ?)");
    for (const teamId of ["north-team", "south-team"]) addMember.run(teamId, both.id, owner.id, new Date().toISOString());
  } finally { sqlite.close(); }
  for (const reviewer of [both, guest]) {
    await shareByInvitation(base, dataDir, { owner: owner.cookie, recipient: reviewer.cookie, modelId: north.id, email: reviewer.email, role: "view" });
  }

  const sessions: AgentSession[] = [];
  const assistants: Client[] = [];
  async function editor(user: typeof owner, id: string) {
    const session = await AgentSession.open({
      url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId: id,
      actor: { id: user.id, name: user.name, kind: "human" }, timeoutMs: 4_000,
      // Unlike API key attachment, this uses the same authenticated session cookie as an editor tab.
      socketFactory: (url, handlers) => {
        const ws = new WebSocket(url, { headers: { cookie: user.cookie } });
        ws.on("open", handlers.onOpen);
        ws.on("message", (data) => handlers.onMessage(data.toString()));
        ws.on("close", (_code, reason) => handlers.onClose(reason.toString()));
        ws.on("error", (error) => handlers.onClose(error.message));
        return ws;
      },
    });
    sessions.push(session);
    return session;
  }
  async function issueHistory(model: typeof north) {
    const session = await editor(owner, model.id);
    try {
      const before = await session.edit({ type: "create_level", levelId, name: model.datum, elevationMm: 3000 }, { idempotencyKey: "matrix-pinned" });
      expect(before.status).toBe("saved");
      if (before.status !== "saved") throw new Error("No saved datum");
      const saved = await session.request({ type: "version_save", name: model.version, revision: before.revision });
      expect(saved).toMatchObject({ type: "version_saved", version: { modelId: model.id, revision: before.revision, name: model.version, savedBy: owner.id } });
      if (saved.type !== "version_saved") throw new Error("No saved version");
      const after = await session.edit({ type: "create_level", levelId: addedId, name: model.added, elevationMm: 6000 }, { idempotencyKey: "matrix-after" });
      if (after.status !== "saved") throw new Error("No edit after saved version");
      expect(after.revision).toBeGreaterThan(before.revision);
      return { ...model, saved: saved.version, head: after.revision };
    } finally { session.close(); }
  }
  async function expectHistory(session: AgentSession, model: Awaited<ReturnType<typeof issueHistory>>) {
    expect(session.model()).toMatchObject({ modelId: model.id, revision: model.head, elements: { [addedId]: { name: model.added } } });
    expect(await session.request({ type: "version_list" })).toMatchObject({ type: "versions", head: model.head, versions: [model.saved] });
    expect(await session.request({ type: "state_at", revision: model.saved.revision, ids: [levelId, addedId] })).toMatchObject({
      type: "state_at_result", revision: model.saved.revision, elements: { [levelId]: { name: model.datum }, [addedId]: null },
    });
  }
  type IssuedModel = Awaited<ReturnType<typeof issueHistory>>;
  type AccessPair = readonly [ShareRole | null, ShareRole | null];
  async function expectReads(user: typeof owner, client: Client, models: readonly [IssuedModel, IssuedModel], access: AccessPair) {
    const headers = { cookie: user.cookie };
    const listing = await fetch(`${base}/models`, { headers });
    expect(listing.status).toBe(200);
    const page = await listing.text();
    const tools = textOf(await client.callTool({ name: "bim_model_summary", arguments: { model_id: "list" } }));
    for (const [i, model] of models.entries()) {
      const other = models[i === 0 ? 1 : 0];
      const response = await fetch(`${base}/api/hosted/models/${model.id}/summary`, { headers });
      const answer = await client.callTool({ name: "bim_query_elements", arguments: { model_id: model.id, ids: [levelId, addedId] } });
      const text = textOf(answer);
      const role = access[i];
      if (role) {
        expect(page).toContain(model.name);
        expect(tools).toContain(`${model.name} (model_id ${model.id}, ${role === "edit" ? "you can edit" : "view only"}, shared by ${owner.name}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ revision: model.head, levels: expect.arrayContaining([model.datum, model.added]) });
        expect(answer.isError).toBeFalsy();
        expect(text).toContain(model.datum);
        expect(text).toContain(model.added);
      } else {
        expect(page).not.toContain(model.name);
        expect(tools).not.toContain(model.id);
        expect(response.status).toBe(404);
        const pageError = await response.text();
        expect(pageError).not.toContain(model.datum);
        expect(pageError).not.toContain(model.added);
        expect(answer.isError).toBe(true);
        expect(text).toContain("isn't in your account or shared with you");
        expect(text).not.toContain(model.datum);
        expect(text).not.toContain(model.added);
        await expect(editor(user, model.id)).rejects.toMatchObject({ code: "denied" });
      }
      expect(text).not.toContain(other.datum);
    }
  }

  try {
    const issued = [await issueHistory(north), await issueHistory(south)] as const;
    const reviewers = [
      { user: northMember, before: ["edit", null], after: [null, null] },
      { user: southMember, before: [null, "view"], after: [null, "view"] },
      { user: both, before: ["edit", "view"], after: ["view", "view"] },
      { user: guest, before: ["view", null], after: [null, null] },
    ] as const;
    const signedIn = [];
    for (const reviewer of reviewers) {
      const client = await connect((await signInAssistant(reviewer.user.cookie)).access);
      assistants.push(client);
      signedIn.push({ ...reviewer, client });
    }
    for (const { user, client, before } of signedIn) await expectReads(user, client, issued, before);
    const [northEditor, southEditor, bothNorth, bothSouth, guestNorth] = await Promise.all([
      editor(northMember, north.id), editor(southMember, south.id), editor(both, north.id), editor(both, south.id), editor(guest, north.id),
    ]);
    await expectHistory(northEditor, issued[0]);
    await expectHistory(guestNorth, issued[0]);
    await expectHistory(bothNorth, issued[0]);
    await expectHistory(southEditor, issued[1]);
    await expectHistory(bothSouth, issued[1]);
    expect(await guestNorth.request({ type: "version_save", name: "Not mine to save" })).toMatchObject({ type: "request_refused", reason: expect.stringContaining("not save versions") });

    const removeGuest = await post(`/models/${north.id}/share/${guest.id}/delete`, {}, owner.cookie);
    expect(removeGuest.status).toBe(200);
    expect(await removeGuest.text()).toContain("They no longer have access.");
    const shares = new DatabaseSync(sqlitePath);
    try {
      expect(shares.prepare("DELETE FROM team_shares WHERE team_id = ? AND model_id = ?").run("north-team", north.id).changes).toBe(1);
    } finally { shares.close(); }

    // Re-use the OAuth sessions. Current grants, not what the person saw at consent, govern every read.
    for (const { user, client, after } of signedIn) await expectReads(user, client, issued, after);
    await expect(guestNorth.request({ type: "version_list" })).rejects.toMatchObject({ code: "closed" });
    // Roster changes are seeded directly above. The next privileged sync request rechecks them.
    await expect(northEditor.request({ type: "state_at", revision: issued[0].saved.revision, ids: [levelId] })).rejects.toThrow("Lost the connection to the model server before it answered");
    const alternate = await editor(both, north.id);
    await expectHistory(alternate, issued[0]);
    expect(await alternate.request({ type: "version_save", name: "Team edit is gone" })).toMatchObject({ type: "request_refused", reason: expect.stringContaining("not save versions") });
    await expectHistory(southEditor, issued[1]);
    await expectHistory(bothSouth, issued[1]);
  } finally {
    for (const session of sessions) session.close();
    await Promise.all(assistants.map((client) => client.close()));
  }
}, 30_000);

test("hosted upload folders filter reads and approve each shared Files change against current access and location", async () => {
  await app?.close();
  const plans = randomUUID(), restricted = randomUUID(), created = randomUUID();
  const folders: { id: string; name: string; parent_id: string | null; audience: string }[] = [
    { id: plans, parent_id: null, name: "Plans", audience: "all" },
    { id: restricted, parent_id: null, name: "Internal", audience: "editors" },
  ];
  const files = Array.from({ length: 101 }, (_, index) => ({
    id: randomUUID(), name: "Plan" + index + ".pdf", committed: true, size_bytes: 1024, category: "drawing",
    storage_backend_id: "private-backend", folder_id: null as string | null, audience: "all",
  }));
  const file = files[0]!;
  files.push({ ...file, id: randomUUID(), folder_id: restricted, name: "Confidential.pdf", audience: "editors" });
  let model = "", ownerId = "";
  const writes: string[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const { pathname, searchParams: query } = new URL(input);
    if (pathname.endsWith("/storage_upload_folders")) return Response.json(folders);
    if (pathname.endsWith("/storage_uploads")) {
      const start = Number(query.get("offset"));
      return Response.json(files.filter(f =>
        (!query.has("id") || query.get("id") === "eq." + f.id) &&
        (!query.has("audience") || query.get("audience") === "eq." + f.audience) &&
        (!query.has("folder_id") || query.get("folder_id") === (f.folder_id ? "eq." + f.folder_id : "is.null")))
        .slice(start, start + 101).map(f => ({ ...f, model_id: model })));
    }
    if (pathname.endsWith("/rpc/web_change_upload_folder")) {
      const { p_user, p_model, p_change: c } = JSON.parse(String(init?.body)) as {
        p_user: string; p_model: string; p_change: import("../src/upload-folders").FolderChange;
      };
      writes.push(c.action);
      if (p_model !== model || p_user !== ownerId) return Response.json(null);
      if (c.action === "create") {
        folders.push({ id: created, parent_id: null, name: c.name, audience: c.audience });
        return Response.json(created);
      }
      if (c.action === "file") {
        if (file.id !== c.id || file.folder_id !== c.expectedParentId) return Response.json(null);
        file.folder_id = c.parentId;
      } else {
        const folder = folders.find(row => row.id === c.id);
        if (!folder) return Response.json(null);
        if (c.action === "rename") folder.name = c.name;
        if (c.action === "move") folder.parent_id = c.parentId;
        if (c.action === "remove") folders.splice(folders.indexOf(folder), 1);
      }
      return Response.json(c.id);
    }
    return Response.json([]);
  };
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl };
  const uploads = createUploads(webRest(backend), { id: "test", managed: managedFiles(backend) });
  app = createApp(config(Number(new URL(base).port)), {
    editor: false, approvalWaitMs: 500, storage: context => ({ ...createLocalWebStorage(context), uploads }),
  });
  await app.listen();
  const owner = await signUp("owner@example.test", "Owner"), viewer = await signUp("viewer@example.test", "Reader");
  model = await makeModel(owner, "Files example");
  ownerId = (await app.db.userByEmail("owner@example.test"))!.id;
  const userId = (await app.db.userByEmail("viewer@example.test"))!.id;
  const { access } = await signInAssistant(owner);
  const prompts: string[] = [];
  let accept = false, whileReviewing = () => {};
  const client = await connect(access, "/mcp", message => {
    prompts.push(message);
    whileReviewing();
    return accept ? "accept" : "decline";
  });
  const reader = await connect((await signInAssistant(viewer)).access, "/mcp", async () => {
    await app?.db.unshare(model, userId, ownerId);
    return "accept" as const;
  });
  const other = await connect((await signInAssistant(owner)).access);
  try {
    const call = async (name: string, args: Record<string, unknown>, who = client) =>
      JSON.parse(textOf(await who.callTool({ name, arguments: args })));
    const tools = await client.listTools();
    expect(tools.nextCursor).toBeUndefined();
    expect(tools.tools.map(t => t.name)).toEqual([...CORE_TOOLS, PACK_CONTROL_TOOL]);
    expect(tools.tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    expect(client.getInstructions()).toContain("upload-folders");
    const { script } = await call("bim_script_reference", { topic: "upload-folders" });
    expect(script).toEqual({ key: "host.upload-folders", version: "1" });
    for (const search of ["file folders", "document folders", "list uploaded files", "move file to folder", "create a folder", "rename folder", "remove empty folder", "organize files"]) {
      expect(await call("bim_script_reference", { search })).toMatchObject({ script, preview: { tool: "bim_run_script" } });
    }
    const target = { model_id: model, branch: "main", script };
    const run = (values: object, who = client) => call("bim_run_script", { ...target, values }, who);
    const apply = (args: Record<string, unknown>, who = client) => call("bim_apply_output", args, who);
    expect(await call("bim_check_output", target)).toMatchObject({ ok: true });
    expect(await run({}, reader)).toMatchObject({ status: "refused" });
    expect(await run({})).toMatchObject({ canEdit: true, folders: [{ id: plans }, { id: restricted }] });
    expect(await app.db.share({ modelId: model, userId, invitedBy: ownerId, role: "view" })).toBe(true);
    const visible = await run({}, reader);
    expect(visible).toMatchObject({ canEdit: false, nextPage: 1, folders: [{ id: plans }] });
    expect(visible.files).toHaveLength(100);
    expect(JSON.stringify(visible)).not.toMatch(/Internal|Confidential|backend/i);
    expect(await run({ page: 1 }, reader)).toMatchObject({ nextPage: null, files: [{ name: "Plan100.pdf", canOpenPdf: true, parentId: null }] });
    expect(await run({ folderId: restricted }, reader)).toMatchObject({ status: "refused" });
    const create = { action: "create", name: "Drawings", parentId: "root", audience: "all" };
    expect(await run(create, reader)).toMatchObject({ status: "refused" });
    expect(await call("bim_run_script", { ...target, branch: "other", values: create })).toMatchObject({ status: "refused" });
    const preview = await run(create);
    expect(preview).toMatchObject({ status: "preview", nothing_changed: true, apply_with: { args: { approval: "ask_every_time" } } });
    const args = preview.apply_with.args;
    expect(await apply(args, other)).toMatchObject({ status: "refused" });
    expect(await apply({ ...args, values: { ...create, name: "Changed" } })).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(0);
    expect(await apply(args)).toMatchObject({ status: "refused" });
    expect(prompts[0]).toMatch(/Drawings.*all branches/s);
    expect(writes).toEqual([]);
    accept = true;
    expect(await apply((await run(create)).apply_with.args)).toMatchObject({ status: "saved", id: created });
    const move = { action: "file", id: file.id, parentId: created, expectedParentId: "root" };
    expect(await run({ ...move, parentId: restricted })).toMatchObject({ status: "refused" });
    expect(await run({ ...move, expectedParentId: plans })).toMatchObject({ status: "refused" });
    expect(await run({ action: "rename", id: plans, expectedName: "Old", name: "Issued" })).toMatchObject({ status: "refused" });
    const stale = await run(move);
    whileReviewing = () => { file.folder_id = plans; };
    expect(await apply(stale.apply_with.args)).toMatchObject({ status: "refused" });
    expect(writes).toEqual(["create"]);
    file.folder_id = null;
    whileReviewing = () => {};
    const fresh = await run(move);
    const resumed = await connect(access, "/mcp", () => "accept");
    try {
      expect(await apply(fresh.apply_with.args, resumed)).toMatchObject({ status: "saved", id: file.id });
      expect(await run({ folderId: created }, resumed)).toMatchObject({ files: [{ id: file.id, parentId: created }] });
    } finally { await resumed.close(); }
    expect(await apply(fresh.apply_with.args)).toMatchObject({ status: "refused" });
    expect(await run({ action: "remove", id: created, expectedName: "Drawings" })).toMatchObject({ status: "refused" });
    for (const change of [
      { action: "rename", id: plans, expectedName: "Plans", name: "Issued" },
      { action: "move", id: plans, expectedParentId: "root", parentId: created },
      { action: "remove", id: plans, expectedName: "Issued" },
    ]) {
      expect(await apply((await run(change)).apply_with.args)).toMatchObject({ status: "saved", id: plans });
    }
    expect(await run({ folderId: "root" }, reader)).toMatchObject({ folders: [{ id: created }], nextPage: null });
    expect(await app.db.share({ modelId: model, userId, invitedBy: ownerId, role: "edit" })).toBe(true);
    const revoked = await run({ ...create, name: "Drafts" }, reader);
    expect(await apply(revoked.apply_with.args, reader)).toMatchObject({ status: "refused" });
    expect(await run({}, reader)).toMatchObject({ status: "refused" });
    expect(writes).toEqual(["create", "file", "rename", "move", "remove"]);
  } finally { await client.close(); await reader.close(); await other.close(); }
}, 30_000);

test("hosted PDF upload stores the checked bytes once, only after explicit approval for the named shared model", async () => {
  await app?.close();
  const original = await readFile(path.resolve("packages/bim-script/examples/fixtures/g19-synthetic-drawing.pdf"));
  const digest = "sha384:" + createHash("sha384").update(original).digest("hex");
  const encoded = original.toString("base64");
  const values: Record<string, string> = { name: "sample.pdf" };
  encoded.match(/.{1,400}/g)?.forEach((part, index) => { values["part" + index] = part; });
  let model = "", saved = "", reserved = "", count = 0;
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const fetchImpl: Fetch = async (input, init) => {
    const { pathname } = new URL(input);
    if (pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 50000, used: 0, reserved: 0, categories: {} });
    if (pathname.includes("/bucket/")) return Response.json({ public: false });
    if (pathname.endsWith("/rpc/web_reserve_upload")) {
      const body = JSON.parse(String(init?.body));
      if (body.p_model !== model || body.p_size !== original.length || body.p_category !== "drawing") return Response.json("denied");
      reserved = body.p_id;
      return Response.json("reserved");
    }
    if (pathname.includes("/uploads/")) {
      const key = pathname.split("/uploads/")[1] ?? "";
      if (init?.method === "POST") {
        if (objects.has(key)) return new Response(null, { status: 409 });
        objects.set(key, Uint8Array.from(init.body as Uint8Array));
        return Response.json({});
      }
      const bytes = objects.get(key);
      return bytes ? new Response(bytes) : new Response(null, { status: 404 });
    }
    if (pathname.endsWith("/rpc/web_commit_upload")) {
      saved = JSON.parse(String(init?.body)).p_id;
      count++;
      return Response.json(saved === reserved);
    }
    return Response.json([]);
  };
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl };
  const uploads = createUploads(webRest(backend), { id: "test", managed: managedFiles(backend) });
  app = createApp(config(Number(new URL(base).port)), {
    editor: false, approvalWaitMs: 500, storage: context => ({ ...createLocalWebStorage(context), uploads }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  model = await makeModel(owner, "Entry model");
  const viewer = await signUp("viewer@example.com", "Viewer");
  const ownerId = (await app.db.userByEmail("owner@example.com"))?.id;
  const viewerId = (await app.db.userByEmail("viewer@example.com"))?.id;
  if (!ownerId || !viewerId) throw new Error("Missing synthetic accounts");
  expect(await app.db.share({ modelId: model, userId: viewerId, invitedBy: ownerId, role: "view" })).toBe(true);
  const asked: string[] = [];
  let accept = false;
  const { access } = await signInAssistant(owner);
  const client = await connect(access, "/mcp", message => {
    asked.push(message);
    return accept ? "accept" : "decline";
  });
  const reader = await connect((await signInAssistant(viewer)).access);
  try {
    const call = async (name: string, args: Record<string, unknown>, who = client) =>
      JSON.parse(textOf(await who.callTool({ name, arguments: args })));
    const { script } = await call("bim_script_reference", { topic: "pdf-upload" });
    const target = { branch: "main", model_id: model, script };
    expect(await call("bim_check_output", target)).toMatchObject({ ok: true });
    const preview = { ...target, values };
    expect(await call("bim_run_script", preview, reader)).toMatchObject({ status: "refused" });
    for (const args of [{ ...preview, branch: "other" }, { ...preview, values: { ...values, name: "../sample.pdf" } },
      { ...preview, values: { ...values, part0: "https://example.test/test.pdf" } }])
      expect(await call("bim_run_script", args)).toMatchObject({ status: "refused" });
    const result = await call("bim_run_script", preview);
    expect(result).toMatchObject({ status: "preview", apply_with: { args: { values: { digest, name: values.name } } } });
    expect(JSON.stringify(result)).not.toContain(encoded.slice(0, 80));
    const { tool, args } = result.apply_with;
    expect(await call(tool, args, reader)).toMatchObject({ status: "refused" });
    expect(await call(tool, { ...args, values: { ...args.values, name: "other.pdf" } })).toMatchObject({ status: "refused" });
    expect(asked).toHaveLength(0);
    expect(await call(tool, args)).toMatchObject({ status: "refused" });
    expect(reserved).toBe("");
    accept = true;
    const chunks = { name: "sample.pdf", totalBytes: String(original.length), expectedDigest: digest };
    const receiving = await call("bim_run_script", { ...target, values: { ...chunks, part0: values.part0 } });
    expect(receiving).toMatchObject({ status: "receiving", offset: "300" });
    const rest: Record<string, string> = { ...chunks, upload: receiving.upload, offset: receiving.offset };
    encoded.slice(400).match(/.{1,400}/g)?.forEach((part, index) => { rest["part" + index] = part; });
    // A client may open a new transport between any two chunks.
    const continuation = await connect(access);
    const finish = async () => {
      try { return await call("bim_run_script", { ...target, values: rest }, continuation); }
      finally { await continuation.close(); }
    };
    const next = (await finish()).apply_with.args;
    expect(next.values.digest).toBe(digest);
    // Some clients start a fresh MCP transport for every call. Only the original grant may finish a preview.
    const unrelated = jest.fn(() => "accept" as const);
    const other = await connect((await signInAssistant(owner)).access, "/mcp", unrelated);
    try {
      expect(await call(tool, next, other)).toMatchObject({ status: "refused" });
      expect(unrelated).not.toHaveBeenCalled();
    } finally { await other.close(); }
    const prompts: string[] = [];
    let concurrent: unknown;
    let savesWhileWaiting = -1;
    const resumed = await connect(access, "/mcp", async message => {
      prompts.push(message);
      // A retry on the first transport while the person is reading the new prompt.
      concurrent = await call(tool, next);
      savesWhileWaiting = count;
      return "accept" as const;
    });
    const reply = await call(tool, next, resumed).finally(() => resumed.close());
    expect(concurrent).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringMatching(/already.*approval/i) });
    expect(savesWhileWaiting).toBe(0);
    expect(asked).toHaveLength(1); // The initial decline only.
    expect(prompts.join(" ")).not.toContain(encoded.slice(0, 80));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(digest);
    expect(reply).toMatchObject({ status: "saved", assetRef: reserved, digest });
    expect(asked.join(" ")).toContain(digest);
    expect(asked.join(" ")).not.toContain(encoded.slice(0, 80));
    expect(saved).toBe(reserved);
    expect(objects.get(saved + "/0")).toEqual(Uint8Array.from(original));
    expect(await call(tool, next)).toMatchObject({ status: "refused" });
    expect(count).toBe(1);
  } finally { await client.close(); await reader.close(); }
}, 60_000);

test("hosted IFC placement pins Main, link, version and adjustment through approval and Update file", async () => {
  await app?.close();
  const referenceId = randomUUID(), expectedVersionId = randomUUID();
  const file = { id: expectedVersionId, fileId: randomUUID(), number: 1, bytes: 9, fragBytes: 8, originalFileName: "Entry.ifc",
    createdAt: "2026-01-01", suppliedBy: { name: "Test", organization: null } };
  const before = { x: 1, y: 2, z: 3, rotationDeg: 0 }, after = { x: -1.5, y: 0, z: 4, rotationDeg: 90 };
  let reference: IfcReference = { id: referenceId, currentVersionId: expectedVersionId, versions: [file],
    label: "Entry", disciplines: ["architecture"], contributor: null, adjustment: before, adjustedAt: null };
  let revision = 1, saves = 0, model = "";
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 1000, used: 9, reserved: 0, categories: { ifc: 9 } });
    if (url.pathname.endsWith("/web_ifc_references") && url.searchParams.get("model_id") === "eq." + model) {
      return Response.json([{ revision, data: reference }]);
    }
    if (url.pathname.endsWith("/rpc/web_save_ifc")) {
      const body = JSON.parse(String(init?.body));
      if (body.p_revision !== revision || body.p_id !== referenceId || body.p_model !== model) return Response.json(false);
      saves++;
      revision++;
      reference = body.p_data;
      return Response.json(true);
    }
    return Response.json([]);
  };
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl };
  const db = webRest(backend), managed = managedFiles(backend), uploads = createUploads(db, { id: "test", managed });
  const ifc = ifcReferences(db, uploads, managed);
  app = createApp(config(Number(new URL(base).port)), {
    editor: false, approvalWaitMs: 500, storage: context => ({ ...createLocalWebStorage(context), uploads, ifc }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  model = await makeModel(owner, "Entry model");
  const viewer = await signUp("viewer@example.com", "Viewer");
  const ownerId = (await app.db.userByEmail("owner@example.com"))?.id;
  const viewerId = (await app.db.userByEmail("viewer@example.com"))?.id;
  if (!ownerId || !viewerId) throw new Error("Missing synthetic accounts");
  expect(await app.db.share({ modelId: model, userId: viewerId, invitedBy: ownerId, role: "view" })).toBe(true);
  const asked: string[] = [];
  let onApprove: (() => void) | undefined;
  let boxCloses = false;
  const client = await connect((await signInAssistant(owner)).access, "/mcp", message => {
    asked.push(message);
    onApprove?.();
    return boxCloses ? "cancel" : "accept";
  });
  const reader = await connect((await signInAssistant(viewer)).access);
  try {
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    for (const name of ["bim_run_script", "bim_apply_output"]) {
      const schema = tools.find(t => t.name === name)?.inputSchema;
      expect(Object.keys(schema?.properties ?? {})).toEqual(expect.arrayContaining(["script", "values", "branch"]));
      expect(JSON.stringify(schema).includes("ifc-placement")).toBe(true);
    }
    const call = async (name: string, args: Record<string, unknown>, who = client) =>
      JSON.parse(textOf(await who.callTool({ name, arguments: args })));
    const { script } = await call("bim_script_reference", { topic: "ifc-placement" });
    const target = { branch: "main", model_id: model, script };
    expect(await call("bim_check_output", target)).toMatchObject({ ok: true });
    expect(await call("bim_run_script", target, reader)).toMatchObject({ canEdit: false, references: [
      { referenceId, currentVersionId: expectedVersionId, referenceRevision: 1, adjustment: before },
    ] });
    const privateModel = await makeModel(owner, "Private entry");
    expect(await call("bim_run_script", { ...target, model_id: privateModel }, reader)).toMatchObject({ status: "refused" });
    const values = { referenceId, expectedVersionId, expectedReferenceRevision: 1, ...after };
    const preview = { ...target, values };
    for (const args of [{ ...preview, branch: "other" }, { ...preview, values: { ...values, x: 1e7 } },
      { ...preview, values: { ...values, expectedVersionId: randomUUID() } }]) {
      expect(await call("bim_run_script", args)).toMatchObject({ status: "refused" });
    }
    expect(await call("bim_run_script", preview, reader)).toMatchObject({ status: "refused" });
    const result = await call("bim_run_script", preview);
    expect(result).toMatchObject({ status: "preview", before, after });
    const { tool, args } = result.apply_with;
    expect(await call(tool, args, reader)).toMatchObject({ status: "refused" });
    expect(await call(tool, { ...args, values: { ...values, y: 3 } })).toMatchObject({ status: "refused" });
    expect(asked).toHaveLength(0);
    // A box closed without an answer moves nothing and declines nothing: the request waits on the approvals page.
    boxCloses = true;
    const unanswered = await call(tool, args);
    expect(unanswered).toMatchObject({ status: "refused", message: expect.stringContaining("/approvals/") });
    expect(unanswered.message).not.toContain("declined");
    expect(saves).toBe(0);
    expect(reference.adjustment).toEqual(before);
    boxCloses = false;
    asked.length = 0;
    onApprove = () => { reference.adjustment = { ...before, x: 0 }; };
    expect(await call(tool, args)).toMatchObject({ status: "refused" });
    reference.adjustment = before;
    onApprove = () => { reference.currentVersionId = randomUUID(); };
    expect(await call(tool, args)).toMatchObject({ status: "refused" });
    reference.currentVersionId = expectedVersionId;
    onApprove = () => { revision++; };
    expect(await call(tool, args)).toMatchObject({ status: "refused" });
    expect(saves).toBe(0);
    onApprove = undefined;
    const next = await call("bim_run_script", { ...target, values: { ...values, expectedReferenceRevision: revision } });
    expect(await call(tool, next.apply_with.args)).toMatchObject({ status: "saved", referenceId, adjustment: after });
    expect(asked).toHaveLength(4);
    expect(asked[3]).toContain(referenceId);
    expect(asked[3]).toContain(JSON.stringify(after));
    expect(await call(tool, next.apply_with.args)).toMatchObject({ status: "refused" });
    expect(saves).toBe(1);
    const updated = { ...file, number: 2, id: randomUUID(), fileId: randomUUID() };
    reference = withIfcVersion(reference, referenceId, { action: "link", referenceId, label: "Entry", fileId: updated.fileId,
      discipline: "architecture" }, updated);
    expect(reference).toMatchObject({ id: referenceId, currentVersionId: updated.id, versions: [updated, file], adjustment: after });
    expect(await ifc.session(model)).toMatchObject([{ id: referenceId, ifcPlacement: placement(after) }]);
    expect(await call("bim_run_script", target, reader)).toMatchObject({ references: [
      { referenceId, currentVersionId: updated.id, adjustment: after },
    ] });

    // Revoking this assistant while the final model revision loads must still prevent the write.
    const undo = await call("bim_run_script", { ...target, values: {
      ...values, ...before, expectedVersionId: updated.id, expectedReferenceRevision: revision,
    } });
    const host = app;
    const change = ifc.change.bind(ifc);
    jest.spyOn(ifc, "change").mockImplementationOnce(async (...args) => {
      const head = host.models.headFor.bind(host.models);
      jest.spyOn(host.models, "headFor").mockImplementationOnce(async (...ids) => {
        const current = await head(...ids);
        await host.db.deleteAssistantGrantsOf(ownerId);
        return current;
      });
      return change(...args);
    });
    const revoked = await call(tool, undo.apply_with.args);
    expect(saves).toBe(1);
    expect(revoked).toMatchObject({ status: "refused", nothing_changed: true });
    expect(reference.adjustment).toEqual(after);
  } finally { await client.close(); await reader.close(); }
}, 120000);

test("hosted IFC link script lists model Files IFCs, previews without mutating, links through approval, and enforces access", async () => {
  await app?.close();
  const studioBytes = await readFile(new URL("../../../scripts/bim/studio.ifc", import.meta.url));
  const corruptBytes = Buffer.from("not an ifc file at all");
  const studioFileId = randomUUID();
  const corruptFileId = randomUUID();
  const pdfFileId = randomUUID();
  const otherModelFileId = randomUUID();
  const storedObjects = new Map<string, Uint8Array>([
    [studioFileId + "/0", studioBytes],
    [corruptFileId + "/0", corruptBytes],
  ]);
  let model = "";
  let otherModel = "";
  let saves = 0;
  const refs: { revision: number; data: IfcReference }[] = [];

  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const pathname = url.pathname;
    if (pathname.endsWith("/rpc/web_upload_usage")) {
      return Response.json({ quota: 100_000_000, used: studioBytes.length + corruptBytes.length, reserved: 0, categories: { ifc: studioBytes.length + corruptBytes.length } });
    }
    if (pathname.includes("/bucket/")) return Response.json({ public: false });
    if (pathname.includes("/uploads/")) {
      const key = pathname.split("/uploads/")[1] ?? "";
      if (init?.method === "POST") {
        if (storedObjects.has(key)) return new Response(null, { status: 409 });
        storedObjects.set(key, Uint8Array.from(init.body as Uint8Array));
        return Response.json({});
      }
      const bytes = storedObjects.get(key);
      return bytes ? new Response(Buffer.from(bytes)) : new Response(null, { status: 404 });
    }
    if (pathname.endsWith("/storage_cleanup")) {
      return Response.json({});
    }
    if (pathname.endsWith("/storage_uploads")) {
      const m = url.searchParams.get("model_id");
      const id = url.searchParams.get("id");
      const audience = url.searchParams.get("audience");
      const all = [
        { id: studioFileId, model_id: model, size_bytes: studioBytes.length, name: "studio.ifc", category: "ifc", audience: "all", storage_backend_id: "test", committed: true },
        { id: corruptFileId, model_id: model, size_bytes: corruptBytes.length, name: "broken.ifc", category: "ifc", audience: "all", storage_backend_id: "test", committed: true },
        { id: pdfFileId, model_id: model, size_bytes: 512, name: "plan.pdf", category: "drawing", audience: "all", storage_backend_id: "test", committed: true },
        { id: otherModelFileId, model_id: otherModel, size_bytes: studioBytes.length, name: "elsewhere.ifc", category: "ifc", audience: "all", storage_backend_id: "test", committed: true },
      ];
      return Response.json(all.filter((r) => (!m || "eq." + r.model_id === m) && (!id || "eq." + r.id === id) && (!audience || "eq." + r.audience === audience)));
    }
    if (pathname.endsWith("/web_ifc_references")) {
      if (url.searchParams.get("model_id") !== "eq." + model) return Response.json([]);
      const id = url.searchParams.get("id");
      return Response.json(refs.filter((r) => !id || "eq." + r.data.id === id));
    }
    if (pathname.endsWith("/rpc/web_save_ifc")) {
      const body = JSON.parse(String(init?.body)) as { p_model: string; p_id: string; p_revision: number; p_data: IfcReference };
      if (body.p_model !== model) return Response.json(false);
      const existing = refs.find((r) => r.data.id === body.p_id);
      if (existing && existing.revision !== body.p_revision) return Response.json(false);
      if (!existing && body.p_revision !== 0) return Response.json(false);
      saves++;
      if (existing) {
        existing.revision++;
        existing.data = body.p_data;
      } else {
        refs.push({ revision: 1, data: body.p_data });
      }
      return Response.json(true);
    }
    return Response.json([]);
  };

  const backend = { url: "https://example.test", secretKey: "test", fetchImpl };
  const db = webRest(backend), managed = managedFiles(backend), uploads = createUploads(db, { id: "test", managed });
  const ifc = ifcReferences(db, uploads, managed);
  app = createApp(config(Number(new URL(base).port)), {
    editor: false,
    approvalWaitMs: 500,
    storage: (context) => ({ ...createLocalWebStorage(context), uploads, ifc }),
  });
  await app.listen();
  const owner = await signUp("owner-link@example.com", "Owner Link");
  const viewer = await signUp("viewer-link@example.com", "Viewer Link");
  model = await makeModel(owner, "Host Model");
  otherModel = await makeModel(owner, "Other Model");
  const ownerId = (await app.db.userByEmail("owner-link@example.com"))?.id;
  const viewerId = (await app.db.userByEmail("viewer-link@example.com"))?.id;
  if (!ownerId || !viewerId) throw new Error("Missing synthetic accounts");
  expect(await app.db.share({ modelId: model, userId: viewerId, invitedBy: ownerId, role: "view" })).toBe(true);

  const asked: string[] = [];
  let responseMode: "accept" | "decline" | "cancel" = "accept";
  const client = await connect((await signInAssistant(owner)).access, "/mcp", (message) => {
    asked.push(message);
    return responseMode;
  });
  const reader = await connect((await signInAssistant(viewer)).access);

  try {
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    for (const name of ["bim_run_script", "bim_apply_output"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema;
      expect(JSON.stringify(schema).includes("ifc-link")).toBe(true);
    }
    const call = async (name: string, args: Record<string, unknown>, who = client) =>
      JSON.parse(textOf(await who.callTool({ name, arguments: args })));

    const refHelp = await call("bim_script_reference", { topic: "ifc-link" });
    expect(refHelp).toMatchObject({ script: { key: "host.ifc-link", version: "1" } });
    const target = { branch: "main", model_id: model, script: refHelp.script };
    expect(await call("bim_check_output", target)).toMatchObject({ ok: true });

    // Owner and viewer both list only this model's IFCs; private model is refused for viewer.
    expect(await call("bim_run_script", target)).toMatchObject({
      canEdit: true,
      files: [
        { fileId: studioFileId, name: "studio.ifc", sizeBytes: studioBytes.length, linked: false, linkable: true },
        { fileId: corruptFileId, name: "broken.ifc", sizeBytes: corruptBytes.length, linked: false, linkable: true },
      ],
    });
    expect(await call("bim_run_script", target, reader)).toMatchObject({
      canEdit: false,
      files: expect.arrayContaining([expect.objectContaining({ fileId: studioFileId, linked: false })]),
    });
    expect(await call("bim_run_script", { ...target, model_id: otherModel }, reader)).toMatchObject({ status: "refused" });

    // Refuses wrong-model file, non-IFC file, non-main branch, and viewer preview.
    for (const bad of [
      { ...target, values: { fileId: otherModelFileId } },
      { ...target, values: { fileId: pdfFileId } },
      { ...target, branch: "study", values: { fileId: studioFileId } },
    ]) {
      expect(await call("bim_run_script", bad)).toMatchObject({ status: "refused", nothing_changed: true });
    }
    expect(await call("bim_run_script", { ...target, values: { fileId: studioFileId } }, reader)).toMatchObject({ status: "refused", nothing_changed: true });

    // Preview creates nothing and leaves model revision unchanged.
    const revBefore = (await app.models.head(model))?.revision;
    const preview = await call("bim_run_script", { ...target, values: { fileId: studioFileId, label: "Studio Arch", discipline: "architecture" } });
    expect(preview).toMatchObject({
      status: "preview",
      nothing_changed: true,
      file: { fileId: studioFileId, name: "studio.ifc", sizeBytes: studioBytes.length },
      link: { label: "Studio Arch", discipline: "architecture" },
    });
    expect(saves).toBe(0);
    expect(refs).toHaveLength(0);
    expect((await app.models.head(model))?.revision).toBe(revBefore);

    const { tool, args } = preview.apply_with;
    // Viewer and tampered args refused before approval.
    expect(await call(tool, args, reader)).toMatchObject({ status: "refused", nothing_changed: true });
    expect(await call(tool, { ...args, values: { fileId: studioFileId, label: "Tampered", discipline: "architecture" } })).toMatchObject({ status: "refused", nothing_changed: true });
    expect(asked).toHaveLength(0);

    // Unanswered approval box leaves nothing linked and waits on /approvals/.
    responseMode = "cancel";
    const unanswered = await call(tool, args);
    expect(unanswered).toMatchObject({ status: "refused", message: expect.stringContaining("/approvals/") });
    expect(saves).toBe(0);

    // Declined approval links nothing.
    responseMode = "decline";
    expect(await call(tool, args)).toMatchObject({ status: "refused", nothing_changed: true });
    expect(saves).toBe(0);

    // Approved apply converts studio.ifc via shared ifcReferences and saves the link.
    responseMode = "accept";
    const saved = await call(tool, args);
    expect(saved).toMatchObject({
      status: "saved",
      fileId: studioFileId,
      name: "studio.ifc",
      label: "Studio Arch",
      discipline: "architecture",
    });
    expect(saves).toBe(1);
    expect(refs).toHaveLength(1);
    expect(await ifc.session(model)).toMatchObject([{ id: saved.referenceId, label: "Studio Arch", discipline: "architecture" }]);

    // List now reports studio.ifc as linked; duplicate apply and duplicate preview are refused.
    expect(await call("bim_run_script", target, reader)).toMatchObject({
      files: expect.arrayContaining([
        expect.objectContaining({
          fileId: studioFileId,
          linked: true,
          linkedReferences: [expect.objectContaining({ referenceId: saved.referenceId, label: "Studio Arch", current: true })],
        }),
      ]),
    });
    expect(await call(tool, args)).toMatchObject({ status: "refused", nothing_changed: true });
    expect(await call("bim_run_script", { ...target, values: { fileId: studioFileId } })).toMatchObject({ status: "refused", nothing_changed: true });
    expect(saves).toBe(1);

    // Corrupt IFC file returns a clear conversion failure without saving.
    const badPreview = await call("bim_run_script", { ...target, values: { fileId: corruptFileId, label: "Broken" } });
    const badApply = await call(badPreview.apply_with.tool, badPreview.apply_with.args);
    expect(badApply).toMatchObject({ status: "refused", code: "conversion_failed", nothing_changed: true });
    expect(saves).toBe(1);

    // Revoking assistant grant during final revision load prevents the write.
    const revokePreview = await call("bim_run_script", { ...target, values: { fileId: corruptFileId, label: "Revoked" } });
    const host = app;
    const head = host.models.headFor.bind(host.models);
    jest.spyOn(host.models, "headFor").mockImplementationOnce(async (...ids) => {
      const current = await head(...ids);
      await host.db.deleteAssistantGrantsOf(ownerId);
      return current;
    });
    const revoked = await call(revokePreview.apply_with.tool, revokePreview.apply_with.args);
    expect(revoked).toMatchObject({ status: "refused", nothing_changed: true });
    expect(saves).toBe(1);
  } finally {
    await client.close();
    await reader.close();
  }
}, 120000);

test("hosted IFC summaries use each authorized model even during concurrent reads", async () => {
  await app?.close();
  const read = jest.fn(async (model: string, allowed: () => Promise<boolean>) => {
    if (!await allowed()) throw new Error("Access denied.");
    return { sources: [{ modelId: "link-" + model, label: "reference-" + model, elements: [] }], note: "Viewer bounds only." };
  });
  app = createApp(config(Number(new URL(base).port)), {
    editor: false,
    storage: context => ({
      ...createLocalWebStorage(context),
      ifc: { registrationEmpty: async () => false, revisions: async () => [], plans: async () => ({ backgrounds: [], skipped: [] }), surfaces: read, open: async () => null, reap: async () => {}, change: async () => null,
        changeOutcome: async () => ({ ok: false as const, reason: "invalid" as const }),
        conversionStatus: () => ({ busy: false, fileId: null }),
        isCurrentSource: async () => false,
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [] },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Example Owner");
  const a = await makeModel(owner, "A");
  const b = await makeModel(owner, "B");
  const other = await makeModel(await signUp("other@example.com", "Example Other"), "Other");
  const client = await connect((await signInAssistant(owner)).access);
  try {
    const summary = (model_id: string) => client.callTool({ name: "bim_model_summary", arguments: { model_id } });
    const [first, second, denied] = await Promise.all([summary(a), summary(b), summary(other)]);
    expect(textOf(first)).toContain("reference-" + a);
    expect(textOf(first)).not.toContain("reference-" + b);
    expect(textOf(second)).toContain("reference-" + b);
    expect(denied.isError).toBe(true);
    expect(read.mock.calls.map(c => c[0]).sort()).toEqual([a, b].sort());
  } finally { await client.close(); }
}, 30000);

test("an assistant's call never has the whole model written out and read back", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const { access } = await signInAssistant(cookie);
  const client = await connect(access);
  const text = jest.spyOn(SyncClient.prototype, "receive");
  try {
    const summary = textOf(await client.callTool({ name: "bim_model_summary", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId } }));
    expect(summary).toContain("elementCount");
    // Small messages still come as text, so the spy saw this session.
    expect(text).toHaveBeenCalled();
    expect(text.mock.calls.filter(([data]) => data.startsWith('{"type":"welcome'))).toEqual([]);
  } finally {
    text.mockRestore();
    await client.close();
  }
});

test("a model shared view-only: the assistant reads it but can't change it, and is never asked to approve", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const pat = await signUp("pat@example.com", "Pat Example");
  await shareByInvitation(base, dataDir, { owner: sam, recipient: pat, modelId, email: "pat@example.com", role: "view" });
  const strangerModel = await makeModel(sam, "Not shared");

  const { access } = await signInAssistant(pat);
  const asked: string[] = [];
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`, (message) => (asked.push(message), "accept"));
  const read = await client.callTool({ name: "bim_model_summary", arguments: { model_id: modelId } });
  expect(read.isError).toBeFalsy();
  const edit = await client.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 } });
  expect(textOf(edit)).toContain("view-only");
  expect(asked).toEqual([]);
  const levels = Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level").length;
  expect(levels).toBe(1);
  const notShared = await client.callTool({ name: "bim_model_summary", arguments: { model_id: strangerModel } });
  expect(notShared.isError).toBe(true);
  expect(textOf(notShared)).toContain("isn't in your account or shared with you");
  // An assistant that was never shown the sign-in instructions can still find the person's models.
  const tools = await client.listTools();
  expect(JSON.stringify(tools.tools.find((t) => t.name === "bim_model_summary")?.inputSchema)).toContain('Pass \\"list\\"');
  const listed = await client.callTool({ name: "bim_model_summary", arguments: { model_id: "list" } });
  expect(listed.isError).toBeFalsy();
  expect(textOf(listed)).toContain(`Sample Warehouse (model_id ${modelId}, view only, shared by Sam Example)`);
  expect(textOf(listed)).not.toContain(strangerModel);
  await client.close();
}, 30_000);

test("an assistant can name itself by a client metadata address instead of registering; private addresses are never fetched", async () => {
  await app?.close();
  const clientId = "https://assistant.example/mcp-client.json";
  const fetched: string[] = [];
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), {
    editor: false,
    resolveHost: async (host) => (host === "assistant.example" ? ["203.0.113.7"] : ["10.0.0.5"]),
    fetchImpl: async (url) => {
      fetched.push(url);
      return new Response(JSON.stringify({ client_id: clientId, client_name: "Metadata Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }), { status: 200 });
    },
  });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
  const cookie = await signUp("sam@example.com", "Sam Example");
  const params = (id: string) => new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256" });
  const consent = await fetch(`${base}/oauth/authorize?${params(clientId)}`, { headers: { cookie } });
  expect(consent.status).toBe(200);
  expect(await consent.text()).toContain("Metadata Assistant");
  expect(fetched).toEqual([clientId]);
  const inside = await fetch(`${base}/oauth/authorize?${params("https://intranet.example/client.json")}`, { headers: { cookie } });
  expect(inside.status).toBe(400);
  expect(await inside.text()).toContain("private address");
  expect(fetched).toEqual([clientId]);
});

/** A confidential client: registers for a secret, the person allows, then the code (with PKCE) and the secret for tokens. */
async function signInConfidential(cookie: string, method: "client_secret_post" | "client_secret_basic"): Promise<void> {
  const registration = await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Secret Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) });
  expect(registration.status).toBe(201);
  const registered = (await registration.json()) as { client_id: string; client_secret?: string; token_endpoint_auth_method: string; client_secret_expires_at?: number };
  expect(registered.token_endpoint_auth_method).toBe(method);
  expect(registered.client_secret_expires_at).toBe(0);
  const secret = registered.client_secret ?? "";
  expect(secret.length).toBeGreaterThan(30);
  const { verifier, challenge } = pkce();
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s-2", scope: "models offline_access" });
  const consent = await fetch(`${base}/oauth/authorize?${params}`, { headers: { cookie } });
  expect(consent.status).toBe(200);
  const allow = async () => new URL((await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie)).headers.get("location") ?? "").searchParams.get("code") ?? "";
  const basic = (id: string, s: string) => `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(s)}`).toString("base64")}`;
  const token = (form: Record<string, string>, secretUsed: string | null) => {
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    const body: Record<string, string> = { ...form };
    if (secretUsed !== null && method === "client_secret_basic") headers.authorization = basic(registered.client_id, secretUsed);
    else body.client_id = registered.client_id;
    if (secretUsed !== null && method === "client_secret_post") body.client_secret = secretUsed;
    return fetch(`${base}/oauth/token`, { method: "POST", headers, body: new URLSearchParams(body).toString() });
  };
  const missing = await token({ grant_type: "authorization_code", code: await allow(), redirect_uri: REDIRECT, code_verifier: verifier }, null);
  expect(missing.status).toBe(401);
  expect(((await missing.json()) as { error: string }).error).toBe("invalid_client");
  const wrong = await token({ grant_type: "authorization_code", code: await allow(), redirect_uri: REDIRECT, code_verifier: verifier }, "mbs_not-the-secret");
  expect(wrong.status).toBe(401);
  const noPkce = await token({ grant_type: "authorization_code", code: await allow(), redirect_uri: REDIRECT, code_verifier: pkce().verifier }, secret);
  expect(noPkce.status).toBe(400);
  const ok = await token({ grant_type: "authorization_code", code: await allow(), redirect_uri: REDIRECT, code_verifier: verifier }, secret);
  expect(ok.status).toBe(200);
  const tokens = (await ok.json()) as { access_token: string; refresh_token: string };
  const refreshed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, secret);
  expect(refreshed.status).toBe(200);
  const fresh = (await refreshed.json()) as { access_token: string };
  const client = await connect(fresh.access_token);
  expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  await client.close();
}

test("a confidential assistant (client_secret_post) gets a secret at registration and must send it, with PKCE, for tokens", async () => {
  await signInConfidential(await signUp("pat@example.com", "Pat Example"), "client_secret_post");
}, 30_000);

test("a confidential assistant (client_secret_basic) proves its secret with HTTP Basic", async () => {
  await signInConfidential(await signUp("lee@example.com", "Lee Example"), "client_secret_basic");
}, 30_000);

test("a metadata document that prefers private_key_jwt but supports none signs in as a public client; one without none is refused", async () => {
  await app?.close();
  const both = "https://assistant.example/oauth/client-both.json";
  const keyOnly = "https://assistant.example/oauth/client-key-only.json";
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), {
    editor: false,
    resolveHost: async () => ["203.0.113.7"],
    fetchImpl: async (url) => {
      const methods = url === both ? ["none", "private_key_jwt"] : ["private_key_jwt"];
      return new Response(JSON.stringify({ client_id: url, client_name: "Key Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: methods, jwks_uri: "https://assistant.example/oauth/jwks.json" }), { status: 200 });
    },
  });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
  const cookie = await signUp("kim@example.com", "Kim Example");
  const { verifier, challenge } = pkce();
  const params = new URLSearchParams({ response_type: "code", client_id: both, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", scope: "models", resource: `${base}/mcp` });
  const consent = await fetch(`${base}/oauth/authorize?${params}`, { headers: { cookie } });
  expect(consent.status).toBe(200);
  expect(await consent.text()).toContain("Key Assistant");
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const ok = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: both, code_verifier: verifier }).toString() });
  expect(ok.status).toBe(200);
  const refused = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: keyOnly, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" })}`, { headers: { cookie } });
  expect(refused.status).toBe(400);
});

test("when a metadata address answers 403, pinned Claude and Claude Code still complete sign-in (with ephemeral loopback ports); a live document always wins once reachable", async () => {
  await app?.close();
  const claude = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  const claudeCallback = "https://claude.ai/api/mcp/auth_callback";
  const claudeCode = "https://claude.ai/oauth/claude-code-client-metadata";
  let liveClaude = false;
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), {
    editor: false,
    resolveHost: async () => ["203.0.113.7"],
    fetchImpl: async (url) => {
      if (liveClaude && url === claude) {
        return new Response(JSON.stringify({ client_id: claude, client_name: "Claude Live", redirect_uris: [claudeCallback], token_endpoint_auth_method: "none" }), { status: 200 });
      }
      return new Response("Forbidden", { status: 403 });
    },
  });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
  const cookie = await signUp("sam@example.com", "Sam Example");
  const authParams = (id: string, redirect: string, challenge: string) =>
    new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: "models", resource: `${base}/mcp` });

  // Claude (hosted web/Desktop/iOS/Cowork): pinned fallback works end-to-end when claude.ai answers 403.
  const claudePkce = pkce();
  const claudeReq = authParams(claude, claudeCallback, claudePkce.challenge);
  const claudeConsent = await fetch(`${base}/oauth/authorize?${claudeReq}`, { headers: { cookie } });
  expect(claudeConsent.status).toBe(200);
  expect(await claudeConsent.text()).toContain("Let “Claude” use your models?");
  const claudeAllowed = await post("/oauth/authorize", { request: claudeReq.toString(), decision: "allow" }, cookie);
  expect(claudeAllowed.status).toBe(303);
  const claudeCodeParam = new URL(claudeAllowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const claudeToken = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: claudeCodeParam, redirect_uri: claudeCallback, client_id: claude, code_verifier: claudePkce.verifier, resource: `${base}/mcp` }).toString(),
  });
  expect(claudeToken.status).toBe(200);
  const claudeAccess = ((await claudeToken.json()) as { access_token: string }).access_token;
  const claudeClient = await connect(claudeAccess);
  expect((await claudeClient.listTools()).tools.length).toBeGreaterThan(0);
  await claudeClient.close();

  // Claude is still locked to its exact published callback (no arbitrary URL, no non-loopback port swap).
  const elsewhere = await fetch(`${base}/oauth/authorize?${authParams(claude, REDIRECT, pkce().challenge)}`, { headers: { cookie } });
  expect(elsewhere.status).toBe(400);
  expect(await elsewhere.text()).toContain("an address it didn&#x27;t register");
  const wrongPort = await fetch(`${base}/oauth/authorize?${authParams(claude, "https://claude.ai:8443/api/mcp/auth_callback", pkce().challenge)}`, { headers: { cookie } });
  expect(wrongPort.status).toBe(400);

  // Claude Code: pinned fallback + ephemeral loopback port matching (localhost and 127.0.0.1).
  const codePkce = pkce();
  const codeCallback = "http://localhost:3118/callback";
  const codeReq = authParams(claudeCode, codeCallback, codePkce.challenge);
  const codeConsent = await fetch(`${base}/oauth/authorize?${codeReq}`, { headers: { cookie } });
  expect(codeConsent.status).toBe(200);
  const codeHtml = await codeConsent.text();
  expect(codeHtml).toContain("Let “Claude Code” use your models?");
  expect(codeHtml).toContain("localhost:3118");
  const codeAllowed = await post("/oauth/authorize", { request: codeReq.toString(), decision: "allow" }, cookie);
  expect(codeAllowed.status).toBe(303);
  const codeBack = new URL(codeAllowed.headers.get("location") ?? "");
  expect(`${codeBack.origin}${codeBack.pathname}`).toBe(codeCallback);
  const authCode = codeBack.searchParams.get("code") ?? "";
  // Token exchange still requires the exact redirect_uri (including port) used at /oauth/authorize.
  const wrongTokenPort = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: authCode, redirect_uri: "http://localhost:9999/callback", client_id: claudeCode, code_verifier: codePkce.verifier }).toString(),
  });
  expect(wrongTokenPort.status).toBe(400);
  const codeAllowed2 = await post("/oauth/authorize", { request: codeReq.toString(), decision: "allow" }, cookie);
  const authCode2 = new URL(codeAllowed2.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const codeToken = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: authCode2, redirect_uri: codeCallback, client_id: claudeCode, code_verifier: codePkce.verifier, resource: `${base}/mcp` }).toString(),
  });
  expect(codeToken.status).toBe(200);
  expect((await fetch(`${base}/oauth/authorize?${authParams(claudeCode, "http://127.0.0.1:54321/callback", pkce().challenge)}`, { headers: { cookie } })).status).toBe(200);
  expect((await fetch(`${base}/oauth/authorize?${authParams(claudeCode, "http://localhost:3118/other", pkce().challenge)}`, { headers: { cookie } })).status).toBe(400);
  expect((await fetch(`${base}/oauth/authorize?${authParams(claudeCode, "http://[::1]:3118/callback", pkce().challenge)}`, { headers: { cookie } })).status).toBe(400);

  // Connect page shows both assistants by name, not "An assistant".
  const connectHtml = await (await fetch(`${base}/connect`, { headers: { cookie } })).text();
  expect(connectHtml).toContain("Claude");
  expect(connectHtml).toContain("Claude Code");

  // Unknown assistants still see the real fetch error.
  const unknown = await fetch(`${base}/oauth/authorize?${authParams("https://assistant.example/mcp-client.json", REDIRECT, pkce().challenge)}`, { headers: { cookie } });
  expect(unknown.status).toBe(400);
  expect(await unknown.text()).toContain("metadata answered 403");

  // Because the pin is not persisted, a live document takes effect right away once claude.ai answers 200.
  liveClaude = true;
  const liveConsent = await fetch(`${base}/oauth/authorize?${authParams(claude, claudeCallback, pkce().challenge)}`, { headers: { cookie } });
  expect(liveConsent.status).toBe(200);
  expect(await liveConsent.text()).toContain("Let “Claude Live” use your models?");
}, 30_000);

test("the built-in CLI accepts only CLI scopes and its loopback callback", async () => {
  const db = openDb(":memory:");
  try {
    const params = new URLSearchParams({ client_id: "mutiny-cli", response_type: "code", code_challenge: pkce().challenge,
      code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:43210/callback", scope: "cli:read" });
    const check = () => checkAuthorize(params, { origin: "https://example.test", families: [], db });
    expect((await check()).ok).toBe(true);
    params.set("scope", "models");
    expect(await check()).toMatchObject({ ok: false, redirect: expect.stringContaining("invalid_scope") });
    params.set("scope", "cli:read");
    params.set("redirect_uri", "https://example.test/callback");
    expect(await check()).toMatchObject({ ok: false, show: expect.any(String) });
  } finally {
    await db.close();
  }
});

test("stale cached metadata survives a failed refresh, and loopback redirect matching follows RFC 8252 + localhost", async () => {
  expect(redirectUriMatches("http://127.0.0.1/callback", "http://127.0.0.1:43210/callback")).toBe(true);
  expect(redirectUriMatches("http://[::1]/callback", "http://[::1]:43210/callback")).toBe(true);
  expect(redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback")).toBe(true);
  expect(redirectUriMatches("http://localhost/callback", "http://127.0.0.1:3118/callback")).toBe(false);
  expect(redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback?extra=1")).toBe(false);
  expect(redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback#frag")).toBe(false);
  expect(redirectUriMatches("http://localhost/callback", "http://user@localhost:3118/callback")).toBe(false);
  expect(redirectUriMatches("https://localhost/callback", "https://localhost:3118/callback")).toBe(false);
  expect(redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback")).toBe(true);

  const db = openDb(":memory:");
  try {
    const clientId = "https://assistant.example/oauth/stale-client.json";
    await db.saveAssistantClient({ clientId, clientName: "Cached Assistant", redirectUris: [REDIRECT], kind: "metadata" });
    const staleDb = {
      ...db,
      async assistantClient(id: string) {
        const row = await db.assistantClient(id);
        return row ? { ...row, created_at: "2020-01-01T00:00:00.000Z" } : null;
      },
    };
    const params = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256" });
    const on403 = await checkAuthorize(params, {
      origin: "https://app.example",
      families: [],
      db: staleDb,
      resolveHost: async () => ["203.0.113.7"],
      fetchImpl: async () => new Response("Forbidden", { status: 403 }),
    });
    expect(on403.ok).toBe(true);
    if (on403.ok) expect(on403.request.client.client_name).toBe("Cached Assistant");

    const onError = await checkAuthorize(params, {
      origin: "https://app.example",
      families: [],
      db: staleDb,
      resolveHost: async () => ["203.0.113.7"],
      fetchImpl: async () => {
        throw new Error("ECONNRESET");
      },
    });
    expect(onError.ok).toBe(true);
    if (onError.ok) expect(onError.request.client.client_name).toBe("Cached Assistant");
  } finally {
    await db.close();
  }
});

test("CLI grant restricts even an owner to one read-only model and revokes immediately", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const id = await makeModel(cookie, "Allowed");
  const other = await makeModel(cookie, "Private");
  const scope = `cli:read:${id}`;
  const { access, consentHtml } = await signInAssistant(cookie, undefined, scope);
  expect(consentHtml).toContain("It can’t make changes.");
  const account = () => fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${access}` } });
  expect((await fetch(`${base}/cli/snapshot?model=${other}`, { headers: { authorization: `Bearer ${access}` } })).status).toBe(403);
  expect(await (await account()).json()).toMatchObject({ scope, models: [{ id }] });
  const client = await connect(access, `/packs/${EDIT_FAMILY}/mcp`);
  try {
    const summary = (model_id: string) => client.callTool({ name: "bim_model_summary", arguments: { model_id } });
    expect((await summary(id)).isError).toBeFalsy();
    expect((await summary(other)).isError).toBe(true);
    expect((await summary("list")).isError).toBe(true);
    const edit = await client.callTool({ name: "bim_create_level", arguments: { project_id: HOSTED_PROJECT_ID, model_id: id, name: "Denied", elevation_ft: 12 } });
    expect(textOf(edit)).toContain("Outside the access");
    await fetch(`${base}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: access }) });
    expect((await account()).status).toBe(401);
  } finally {
    await client.close();
  }
});

test("private estimate links the approved book to just that account and branch without editing the model", async () => {
  if (!app) throw new Error("Start the web app.");
  const host = app;
  const cookie = await signUp("private-owner@example.test", "Sam");
  const peer = await signUp("private-peer@example.test", "Alex");
  const owner = (await host.db.userByEmail("private-owner@example.test"))!.id;
  const editor = (await host.db.userByEmail("private-peer@example.test"))!.id;
  const model = await makeModel(cookie, "Synthetic project");
  const baseRevision = (await host.models.head(model))!.revision;
  const copies = await host.models.host(model);
  const { branchId } = await copies.registry.create({ baseModelId: model, name: "Study", createdBy: owner, baseRevision });
  const branch = (await copies.open(model + "~" + branchId))!;
  const addWall = async (y: number) => {
    const result = await branch.sequencer.submit({
      idempotencyKey: randomUUID(), actor: { id: owner, name: "Sam", kind: "human" },
      baseRevision: (await branch.sequencer.head()).revision,
      command: { type: "create_element", elementId: asElementId("wall-" + y), kind: "wall", levelId: "level-1",
        size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 3000, y } } },
    });
    expect(result.status).toBe("committed");
    return (await branch.sequencer.head()).revision;
  };
  const firstRevision = await addWall(0);
  const { access } = await signInAssistant(cookie);
  const prompts: string[] = [];
  const client = await connect(access, "/mcp", message => { prompts.push(message); return "accept"; });
  const other = await connect((await signInAssistant(peer)).access, "/mcp", async () => {
    await host.db.unshare(model, editor, owner);
    return "accept" as const;
  });
  try {
    const call = async (name: string, args: Record<string, unknown>, who = client) =>
      JSON.parse(textOf(await who.callTool({ name, arguments: args })));
    const tools = await client.listTools();
    expect(tools.nextCursor).toBeUndefined();
    expect(tools.tools.map(t => t.name)).toEqual([...CORE_TOOLS, PACK_CONTROL_TOOL]);
    expect(tools.tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    expect(client.getInstructions()).toContain("private-estimate");
    const { script } = await call("bim_script_reference", { topic: "private-estimate" });
    expect(script).toEqual({ key: "host.private-estimate", version: "1" });
    for (const search of ["private estimate", "live estimate", "link a price book", "set price book", "clear my price book",
      "live construction cost", "active price book", "price book status", "read my rates", "live estimate totals"]) {
      expect(await call("bim_script_reference", { search })).toMatchObject({ script, preview: { tool: "bim_run_script" } });
    }
    const target = { model_id: model, branch: branchId, script };
    const run = (values: object, branch = branchId, who = client) => call("bim_run_script", { ...target, branch, values }, who);
    const apply = (args: Record<string, unknown>, who = client) => call("bim_apply_output", args, who);
    const read = (branch = branchId, known = "") => fetch(base + "/api/models/" + model + "/private-estimate?branch=" + branch,
      { headers: { cookie, "x-estimate-user": owner, ...(known ? { "x-estimate-revision": known } : {}) } });
    expect(await call("bim_check_output", target)).toMatchObject({ ok: true });
    expect(await run({})).toMatchObject({ status: "reported", revision: "0", active: false });
    const book = { name: "Sensitive rates", currency: "USD", effectiveDate: "2026-01-01", rates: [{
      classId: "arch.wall", measure: "qto.length", per: "m", unitRate: { minor: 135791, currency: "USD" },
      breakdown: { material: { minor: 130791, currency: "USD" },
        labor: { hoursPerUnit: 0.5, ratePerHour: { minor: 10000, currency: "USD" } } },
      provenance: { ownedBy: { party: "local" }, source: "Private supplier A", date: "2026-01-01" },
    }] };
    const input = JSON.stringify(book);
    const set = { action: "set", expectedRevision: "0", part0: input.slice(0, 81), part1: input.slice(81) };
    const withheld = /135791|Sensitive rates|Private supplier A/;
    expect(await run(set, "absent")).toMatchObject({ status: "refused" });
    expect(await run(set, "main", other)).toMatchObject({ status: "refused" });
    expect(await run({ ...set, part3: "bad" })).toMatchObject({ status: "refused" });
    expect(await run({ ...set, part1: set.part1.replace('"per":"m"', '"per":"ea"') })).toMatchObject({ status: "refused" });
    const preview = await run(set);
    expect(preview).toMatchObject({ status: "preview", nothing_changed: true });
    expect(JSON.stringify(preview)).not.toMatch(withheld);
    expect(await (await read()).json()).toEqual({ book: null, revision: "0" });
    const args = preview.apply_with.args;
    expect(await apply({ ...args, branch: "main" })).toMatchObject({ status: "refused" });
    expect(await apply({ ...args, values: set })).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(0);
    const saved = await apply(args);
    expect(saved).toMatchObject({ status: "saved", active: true, rateCount: 1 });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(branchId);
    expect(JSON.stringify([prompts, saved])).not.toMatch(withheld);
    expect(await apply(args)).toMatchObject({ status: "refused" });
    expect(await run(set)).toMatchObject({ status: "refused" });
    expect(await (await read()).json()).toEqual({ revision: saved.revision, book });
    expect((await read(branchId, saved.revision)).status).toBe(304);
    expect(await (await read("main")).json()).toEqual({ book: null, revision: "0" });
    const rates = { action: "rates", expectedRevision: saved.revision };
    const totals = { action: "totals", expectedRevision: saved.revision };
    expect(await run(rates)).toMatchObject({ status: "reported", revision: saved.revision, active: true, rateCount: 1, book, nothing_changed: true });
    expect(await run({ action: "rates" }, "main")).toMatchObject({ active: false, book: null });
    expect(await run({ action: "totals" }, "main")).toMatchObject({ active: false, estimate: null });
    const initial = await run(totals);
    expect(initial).toMatchObject({
      status: "reported", revision: saved.revision, active: true, modelRevision: firstRevision, nothing_changed: true,
      estimate: { total: { amount: 407373, laborHours: 1.5 }, summary: { currency: "USD" },
        stages: [{ stageId: null, amount: 407373 }] },
    });
    expect(JSON.stringify(initial)).not.toMatch(withheld);
    for (const action of ["rates", "totals"]) {
      const stale = await run({ action, expectedRevision: "0" });
      expect(stale).toMatchObject({ status: "refused", nothing_changed: true });
      expect(JSON.stringify(stale)).not.toMatch(withheld);
    }
    expect((await branch.sequencer.head()).revision).toBe(firstRevision);
    expect(await host.db.share({ modelId: model, userId: editor, invitedBy: owner, role: "view" })).toBe(true);
    for (const action of ["rates", "totals"]) {
      const denied = await run({ action }, branchId, other);
      expect(denied).toMatchObject({ status: "refused", nothing_changed: true });
      expect(JSON.stringify(denied)).not.toMatch(withheld);
    }
    expect(await run(set, "main", other)).toMatchObject({ status: "refused" });
    expect(await host.db.share({ modelId: model, userId: editor, invitedBy: owner, role: "edit" })).toBe(true);
    const secondRevision = await addWall(1000);
    const resumed = await connect(access, "/mcp", () => "accept");
    try {
      const fresh = await run({}, branchId, resumed);
      expect(fresh).toMatchObject({ revision: saved.revision, active: true, rateCount: 1 });
      expect(JSON.stringify(fresh)).not.toMatch(withheld);
      expect(await run(rates, branchId, resumed)).toMatchObject({ revision: saved.revision, book });
      const updated = await run(totals, branchId, resumed);
      expect(updated).toMatchObject({
        revision: saved.revision, modelRevision: secondRevision, nothing_changed: true,
        estimate: { total: { amount: 814746, laborHours: 3 }, stages: [{ stageId: null, amount: 814746 }] },
      });
      expect(JSON.stringify(updated)).not.toMatch(withheld);
      expect(prompts).toHaveLength(1);
      const clear = (await run({ action: "clear", expectedRevision: saved.revision })).apply_with.args;
      expect(await apply(clear, resumed)).toMatchObject({ status: "saved", active: false });
      expect(await (await read()).json()).toMatchObject({ book: null });
      expect(await run(set, branchId, resumed)).toMatchObject({ status: "refused" });
      expect(await run({ action: "rates" }, branchId, resumed)).toMatchObject({ active: false, book: null });
      expect(await run({ action: "totals" }, branchId, resumed)).toMatchObject({ active: false, estimate: null });
      const main = (await run(set, "main")).apply_with.args;
      expect(await apply(main, resumed)).toMatchObject({ status: "saved" });
      expect(await run({}, "main", other)).toMatchObject({ active: false, revision: "0" });
      expect(await run({ action: "rates" }, "main", other)).toMatchObject({ active: false, book: null });
      expect(await run({ action: "totals" }, "main", other)).toMatchObject({ active: false, estimate: null });
      const revoke = (await run(set, "main", other)).apply_with.args;
      expect(await apply(revoke, other)).toMatchObject({ status: "refused" });
      expect(await run({ action: "rates" }, "main", other)).toMatchObject({ status: "refused" });
      expect(await run({ action: "totals" }, "main", other)).toMatchObject({ status: "refused" });
      expect(await host.db.privateEstimates.read(editor, model, "main")).toEqual({ revision: "0", book: null });
    } finally { await resumed.close(); }
    expect((await host.models.head(model))!.revision).toBe(baseRevision);
    expect((await host.models.headFor(model, model + "~" + branchId))!.revision).toBe(secondRevision);

    const configure = async (approvals: "none" | "each_step") => {
      const sequencer = copies.main.sequencer;
      const result = await sequencer.submit({
        idempotencyKey: randomUUID(), actor: { id: owner, name: "Sam", kind: "human" },
        baseRevision: (await sequencer.head()).revision,
        command: { type: "set_branch_approvals", approvals, expected: approvals === "none" ? "each_step" : "none" },
      });
      expect(result.status).toBe("committed");
    };
    await configure("none");
    const before = prompts.length;
    const unattended = await run({ ...set, expectedRevision: (await run({})).revision });
    expect(unattended).toMatchObject({ status: "preview", lands_without_approval: true });
    expect(await apply(unattended.apply_with.args)).toMatchObject({ status: "saved", active: true });
    expect(prompts).toHaveLength(before);
    const remove = async (branch: string) => run({ action: "clear", expectedRevision: (await run({}, branch)).revision }, branch);
    expect((await remove("main")).lands_without_approval).toBeUndefined();
    const changes = await remove(branchId);
    expect(changes.lands_without_approval).toBe(true);
    await configure("each_step");
    expect(await apply(changes.apply_with.args)).toMatchObject({ status: "saved", active: false });
    expect(prompts).toHaveLength(before + 1);
  } finally { await client.close(); await other.close(); }
}, 60_000);

test("private estimate updates stay unattended on an editable child after its parent merges", async () => {
  if (!app) throw new Error("Start the web app.");
  const cookie = await signUp("study-owner@example.test", "Sam");
  const peer = await signUp("study-editor@example.test", "Alex");
  const owner = (await app.db.userByEmail("study-owner@example.test"))!.id;
  const editor = (await app.db.userByEmail("study-editor@example.test"))!.id;
  const model = await makeModel(cookie, "Sample building");
  await app.db.share({ modelId: model, userId: editor, invitedBy: owner, role: "edit" });
  const host = await app.models.host(model);
  const main = host.main.sequencer;
  const result = await main.submit({
    idempotencyKey: randomUUID(), actor: { id: owner, name: "Sam", kind: "human" },
    baseRevision: (await main.head()).revision,
    command: { type: "set_branch_approvals", approvals: "none", expected: "each_step" },
  });
  expect(result.status).toBe("committed");
  const fork = { baseModelId: model, createdBy: owner, baseRevision: (await main.head()).revision };
  const parent = await host.registry.create({ ...fork, name: "Study" });
  const child = await host.registry.createChild({ ...fork, parent, name: "Follow-up" });
  const prompts: string[] = [];
  const client = await connect((await signInAssistant(cookie)).access, "/mcp", message => { prompts.push(message); return "unticked"; });
  const other = await connect((await signInAssistant(peer)).access, "/mcp");
  try {
    const run = async (values: object, branch = child.branchId, who = client) =>
      JSON.parse(textOf(await who.callTool({ name: "bim_run_script", arguments: {
        model_id: model, branch, script: { key: "host.private-estimate", version: "1" }, values,
      } })));
    const apply = async (args: Record<string, unknown>) =>
      JSON.parse(textOf(await client.callTool({ name: "bim_apply_output", arguments: args })));
    const book = (minor: number) => ({ name: "Sample", currency: "USD", effectiveDate: "2026-01-01", rates: [{
      classId: "arch.wall", measure: "qto.length", per: "m", unitRate: { minor, currency: "USD" },
      provenance: { ownedBy: { party: "local" }, source: "Sample", date: "2026-01-01" },
    }] });
    const link = { action: "set", expectedRevision: "0", part0: JSON.stringify(book(1000)) };
    const first = await apply((await run(link)).apply_with.args);
    expect(first).toMatchObject({ status: "saved", active: true });
    await host.registry.markMerged(parent.modelId);
    const replace = await run({ ...link, expectedRevision: first.revision, part0: JSON.stringify(book(1200)) });
    expect(replace).toMatchObject({ status: "preview", lands_without_approval: true });
    const updated = await apply(replace.apply_with.args);
    expect(updated).toMatchObject({ status: "saved", active: true });
    expect(await run({ action: "rates" })).toMatchObject({ revision: updated.revision, book: book(1200) });
    expect(await run({ action: "rates" }, child.branchId, other)).toMatchObject({ book: null });
    const peerPreview = await run(link, child.branchId, other);
    expect(peerPreview.status).toBe("preview");
    expect(peerPreview.lands_without_approval).toBeUndefined();
    expect((await run(link, parent.branchId)).lands_without_approval).toBeUndefined();
    expect((await run(link, "main")).lands_without_approval).toBeUndefined();
    const clear = await run({ action: "clear", expectedRevision: updated.revision });
    expect(clear.lands_without_approval).toBe(true);
    expect(await apply(clear.apply_with.args)).toMatchObject({ status: "saved", active: false });
    expect(prompts).toEqual([]);

    const closed = await host.registry.create({ ...fork, name: "Discarded" });
    const followUp = await host.registry.createChild({ ...fork, parent: closed, name: "Alternative" });
    const pending = await run(link, followUp.branchId);
    expect(pending.lands_without_approval).toBe(true);
    await host.registry.close(closed.modelId);
    expect(await apply(pending.apply_with.args)).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(1);
    expect(await run({}, followUp.branchId)).toMatchObject({ active: false, revision: "0" });
  } finally { await client.close(); await other.close(); }
}, 60_000);
