/**
 * @jest-environment node
 *
 * Security regression tests for GHSA-g8jw-8r3m-gc39 covering all 7 findings +
 * async WebSocket upgrade TCP-RST crash + active session tracking & revocation
 * (SQLite + Supabase store RPCs).
 */
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { AgentSession, agentActor, builtinWebSocketFactory } from "@permitzip/bim-sync";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { openSupabaseStore } from "../src/db-supabase";
import { previewOfStarter } from "../src/models";
import type { Fetch } from "../src/oauth";

let dataDir: string;
let app: App | null = null;
let appPort = 0;
let base: string;

function baseConfig(port: number, overrides: Partial<WebConfig> = {}): WebConfig {
  return {
    port,
    host: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    secure: false,
    dataDir,
    modelLimit: 5,
    signupOpen: true,
    providers: [],
    quote: null,
    ...overrides,
  };
}

async function start(overrides: Partial<WebConfig> = {}, fetchImpl?: Fetch): Promise<void> {
  if (app) await app.close();
  const probe = createApp(baseConfig(0, overrides), { editor: false, ...(fetchImpl ? { fetchImpl } : {}) });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  appPort = address.port;
  app = createApp(baseConfig(appPort, overrides), { editor: false, ...(fetchImpl ? { fetchImpl } : {}) });
  await app.listen();
  base = `http://127.0.0.1:${appPort}`;
}

function extractCookie(res: Response, name: string): string {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  for (const header of list) {
    const match = header.match(new RegExp(`${name}=[^;]+`));
    if (match) return match[0];
  }
  return "";
}

async function post(pathname: string, fields: Record<string, string>, cookie = "", extraHeaders: Record<string, string> = {}): Promise<Response> {
  return fetch(base + pathname, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: base,
      ...(cookie ? { cookie } : {}),
      ...extraHeaders,
    },
    body: new URLSearchParams(fields).toString(),
  });
}

async function signUp(email: string, name = "Test Person", password = "correct-horse-battery", ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/130.0"): Promise<string> {
  const res = await post("/signup", { name, email, password }, "", { "user-agent": ua });
  expect(res.status).toBe(303);
  const cookie = extractCookie(res, "mutinybim_session");
  expect(cookie).toMatch(/^mutinybim_session=/);
  return cookie;
}

async function signIn(email: string, password = "correct-horse-battery", ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/131.0"): Promise<string> {
  const res = await post("/login", { email, password }, "", { "user-agent": ua });
  expect(res.status).toBe(303);
  const cookie = extractCookie(res, "mutinybim_session");
  expect(cookie).toMatch(/^mutinybim_session=/);
  return cookie;
}

async function makeModel(cookie: string, name = "Security Model"): Promise<string> {
  const res = await post("/models", { name }, cookie);
  expect(res.status).toBe(303);
  const loc = res.headers.get("location") ?? "";
  const id = loc.match(/\/m\/([^/?#]+)/)?.[1] ?? "";
  expect(id).not.toBe("");
  return id;
}

async function makeAgentKey(cookie: string, name = "Agent Key"): Promise<{ readonly token: string; readonly id: string }> {
  const res = await post("/connect/keys", { name }, cookie);
  expect(res.status).toBe(200);
  const body = await res.text();
  const token = body.match(/mbk_[A-Za-z0-9_-]+/)?.[0] ?? "";
  const id = body.match(/action="\/connect\/keys\/([^/]+)\/delete"/)?.[1] ?? "";
  expect(token).not.toBe("");
  expect(id).not.toBe("");
  return { token, id };
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-sec-"));
});

afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
  await rm(dataDir, { recursive: true, force: true });
});

describe("Finding 1: OAuth Login-CSRF and Account-Link-CSRF", () => {
  it("refuses OAuth sign-in and account-link callbacks without the initiating browser's HttpOnly bind cookie", async () => {
    const issuer = "https://idp.example.test";
    let tokenCalls = 0;
    const fakeIdp: Fetch = async (input) => {
      if (input === `${issuer}/.well-known/oauth-authorization-server`) {
        return Response.json({
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
        });
      }
      if (input === `${issuer}/token`) {
        tokenCalls += 1;
        return Response.json({ access_token: "tok-attacker" });
      }
      if (input === `${issuer}/userinfo`) {
        return Response.json({ sub: "attacker-sub", email: "attacker@example.test", email_verified: true, name: "Attacker" });
      }
      throw new Error(`Unexpected fetch: ${input}`);
    };
    await start({ providers: [{ id: "idp", label: "IdP", issuer, clientId: "cid" }] }, fakeIdp);

    // 1. Login-CSRF: attacker starts login in Browser A, tricks victim (Browser B) into visiting callback URL.
    const begin = await fetch(`${base}/auth/idp/start?return_to=%2Fmodels`, { redirect: "manual" });
    expect(begin.status).toBe(303);
    const state = new URL(begin.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const bindCookie = extractCookie(begin, "mutinybim_oauth_bind");
    expect(bindCookie).not.toBe("");
    const rawSetCookie = (begin.headers.getSetCookie?.() ?? [begin.headers.get("set-cookie") ?? ""]).join("\n");
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Lax");
    expect(rawSetCookie).toContain("Path=/auth/idp/callback");

    // Victim visits callback with no bind cookie -> refused 400, zero token exchanges!
    const noCookie = await fetch(`${base}/auth/idp/callback?code=c1&state=${state}`, { redirect: "manual" });
    expect(noCookie.status).toBe(400);
    expect(extractCookie(noCookie, "mutinybim_session")).toBe("");
    expect(tokenCalls).toBe(0);

    // Victim visits callback with a different browser's bind cookie -> refused 400, zero token exchanges!
    const wrongCookie = await fetch(`${base}/auth/idp/callback?code=c1&state=${state}`, {
      redirect: "manual",
      headers: { cookie: "mutinybim_oauth_bind=wrong-nonce" },
    });
    expect(wrongCookie.status).toBe(400);
    expect(tokenCalls).toBe(0);

    // 2. Account-Link-CSRF: victim is signed in; attacker starts ?link=1 in Browser A and forces victim's Browser B to hit callback.
    const victimCookie = await signUp("victim@example.test", "Victim");
    const attackerCookie = await signUp("attacker-local@example.test", "Attacker");
    const linkStart = await fetch(`${base}/auth/idp/start?link=1`, {
      redirect: "manual",
      headers: { cookie: attackerCookie },
    });
    expect(linkStart.status).toBe(303);
    const linkState = new URL(linkStart.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const linkAttack = await fetch(`${base}/auth/idp/callback?code=c2&state=${linkState}`, {
      redirect: "manual",
      headers: { cookie: victimCookie },
    });
    expect(linkAttack.status).toBe(400);
    expect(tokenCalls).toBe(0);
    expect(await app!.db.userByIdentity("idp", "attacker-sub")).toBeNull();

    // Legitimate same-browser callback succeeds and clears the bind cookie.
    const leg = await fetch(`${base}/auth/idp/callback?code=c1&state=${state}`, {
      redirect: "manual",
      headers: { cookie: bindCookie },
    });
    expect(leg.status).toBe(303);
    expect(extractCookie(leg, "mutinybim_session")).not.toBe("");
    const clearHeaders = (leg.headers.getSetCookie?.() ?? [leg.headers.get("set-cookie") ?? ""]).join("\n");
    expect(clearHeaders).toMatch(/mutinybim_oauth_bind=;\s*Path=\/auth\/idp\/callback;\s*HttpOnly;\s*SameSite=Lax;\s*Max-Age=0/);
  });
});

describe("Finding 2: Agent-key actor spoofing and canonicalization", () => {
  it("refuses human or cross-user actor claims on /sync?key= and canonicalizes local-user to owner's real id", async () => {
    await start();
    const aliceCookie = await signUp("alice@example.test", "Alice");
    const bobCookie = await signUp("bob@example.test", "Bob");
    const alice = (await app!.db.userByEmail("alice@example.test"))!;
    const bob = (await app!.db.userByEmail("bob@example.test"))!;
    const modelId = await makeModel(aliceCookie, "Shared");
    const { token: aliceKey } = await makeAgentKey(aliceCookie, "Alice Key");

    // 1. Agent key claiming kind: "human" (even as Bob or Alice!) -> DENIED.
    await expect(
      AgentSession.open({
        url: `${base.replace(/^http/, "ws")}/sync?key=${aliceKey}`,
        token: "local",
        modelId,
        actor: { id: bob.id, name: "Bob", kind: "human" },
        socketFactory: builtinWebSocketFactory(),
        timeoutMs: 3000,
      }),
    ).rejects.toMatchObject({ code: "denied" });

    // 2. Agent key claiming another user's agent id -> DENIED.
    await expect(
      AgentSession.open({
        url: `${base.replace(/^http/, "ws")}/sync?key=${aliceKey}`,
        token: "local",
        modelId,
        actor: agentActor(bob.id, "run-spoof", "Bob Agent"),
        socketFactory: builtinWebSocketFactory(),
        timeoutMs: 3000,
      }),
    ).rejects.toMatchObject({ code: "denied" });

    // Open a second observer socket first so we capture both welcome.actor and the live committed changeset!
    const wsCheck = new WebSocket(`${base.replace(/^http/, "ws")}/sync?key=${aliceKey}`);
    await new Promise<void>((resolve, reject) => {
      wsCheck.once("open", () => resolve());
      wsCheck.once("error", reject);
    });
    const received: Array<Record<string, unknown>> = [];
    wsCheck.on("message", (data) => received.push(JSON.parse(data.toString())));
    wsCheck.send(JSON.stringify({
      type: "hello",
      modelId,
      token: "local",
      actor: agentActor("local-user", "run-verify", "Verify CLI"),
      lastRevision: 0,
    }));
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("timed out waiting for welcome")), 2000);
      const poll = setInterval(() => {
        if (received.some((m) => m.type === "welcome")) {
          clearInterval(poll);
          clearTimeout(deadline);
          resolve();
        }
      }, 10);
    });
    const welcome = received.find((m) => m.type === "welcome")!;
    expect(welcome.actor).toEqual({ id: `agent:${alice.id}:run-verify`, name: "Verify CLI", kind: "agent" });

    // 3. Agent key sending local-user placeholder -> canonicalized to agent:<alice.id>:run-1.
    const session = await AgentSession.open({
      url: `${base.replace(/^http/, "ws")}/sync?key=${aliceKey}`,
      token: "local",
      modelId,
      actor: agentActor("local-user", "run-1", "Alice CLI"),
      socketFactory: builtinWebSocketFactory(),
      timeoutMs: 3000,
    });
    try {
      const result = await session.edit(
        { type: "create_level", levelId: "lvl-canon", name: "Canon", elevationMm: 0 },
        { idempotencyKey: "canon-key-1" },
      );
      expect(result).toMatchObject({ status: "saved" });
      const lvl = session.model().elements["lvl-canon"];
      expect(lvl?.kind === "level" ? lvl.name : undefined).toBe("Canon");
    } finally {
      session.close();
    }

    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("timed out waiting for changeset broadcast")), 2000);
      const poll = setInterval(() => {
        if (received.some((m) => m.type === "changeset")) {
          clearInterval(poll);
          clearTimeout(deadline);
          resolve();
        }
      }, 10);
    });
    wsCheck.close();
    const csMsg = received.find((m) => m.type === "changeset") as { changeset?: { actor?: { id?: string; kind?: string } } };
    expect(csMsg.changeset?.actor?.id).toBe(`agent:${alice.id}:run-1`);
    expect(csMsg.changeset?.actor?.kind).toBe("agent");
    expect(bobCookie).not.toBe("");
  });
});

describe("Finding 3: Active session tracker, live WS teardown, credential revocation, and identity unlink", () => {
  // The signed-in /models page lists every starter. Build the real sample preview
  // before timing the session and WebSocket checks, as in the sign-in suite.
  beforeAll(() => {
    expect(previewOfStarter("sample")?.sheets.length).toBeGreaterThan(0);
  });

  it("lists active sessions, revokes individual/other sessions with immediate WS close, and revokes all credentials on password change/reset", async () => {
    await start();
    const browserA = await signUp("carol@example.test", "Carol", "initial-password-1", "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/130.0");
    const browserB = await signIn("carol@example.test", "initial-password-1", "Mozilla/5.0 (Windows NT 10.0) Firefox/131.0");
    const carol = (await app!.db.userByEmail("carol@example.test"))!;
    const modelId = await makeModel(browserA, "Carol Model");
    const { token: agentKeyToken, id: agentKeyId } = await makeAgentKey(browserA, "Key 1");

    // Open live WS for Browser B and live WS for agent key.
    const wsB = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, { headers: { cookie: browserB, origin: base } });
    await new Promise<void>((resolve, reject) => {
      wsB.once("open", () => resolve());
      wsB.once("error", reject);
    });
    wsB.send(JSON.stringify({ type: "hello", modelId, token: "local", lastRevision: 0, actor: { id: carol.id, name: "Carol", kind: "human" } }));
    await new Promise<void>((resolve) => wsB.once("message", () => resolve()));

    // /settings shows both active sessions with browser labels and open tab counts.
    const settingsHtml = await (await fetch(`${base}/settings`, { headers: { cookie: browserA } })).text();
    expect(settingsHtml).toContain("Active sessions");
    expect(settingsHtml).toContain("Chrome on macOS");
    expect(settingsHtml).toContain("Firefox on Windows");
    expect(settingsHtml).toContain("1 open model");

    // Revoke Browser B's session -> Browser B's WS closes immediately with 4401 and its cookie stops working.
    const sessions = await app!.db.sessionsOf(carol.id);
    expect(sessions).toHaveLength(2);
    const otherSession = sessions.find((s) => s.label === "Firefox on Windows")!;
    const wsBClosed = new Promise<number>((resolve) => wsB.once("close", (code) => resolve(code)));
    const revokeRes = await post(`/settings/sessions/${otherSession.id}/revoke`, {}, browserA);
    expect(revokeRes.status).toBe(200);
    expect(await wsBClosed).toBe(4401);
    const bAfter = await fetch(`${base}/models`, { redirect: "manual", headers: { cookie: browserB } });
    expect(bAfter.status).toBe(303);
    expect(bAfter.headers.get("location")).toContain("/login");
    // Browser A stays signed in!
    expect((await fetch(`${base}/models`, { redirect: "manual", headers: { cookie: browserA } })).status).toBe(200);

    // Deleting an agent key immediately closes its live WS with 4401.
    const wsAgent = new WebSocket(`${base.replace(/^http/, "ws")}/sync?key=${agentKeyToken}`);
    await new Promise<void>((resolve, reject) => {
      wsAgent.once("open", () => resolve());
      wsAgent.once("error", reject);
    });
    const wsAgentClosed = new Promise<number>((resolve) => wsAgent.once("close", (code) => resolve(code)));
    const delKey = await post(`/connect/keys/${agentKeyId}/delete`, {}, browserA);
    expect(delKey.status).toBe(200);
    expect(await wsAgentClosed).toBe(4401);

    // Create another browser session + a fresh agent key, then change password -> revokes BOTH + closes live WSs!
    const browserC = await signIn("carol@example.test", "initial-password-1", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/605.1");
    const { token: agentKey2 } = await makeAgentKey(browserA, "Key 2");
    const wsC = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, { headers: { cookie: browserC, origin: base } });
    const wsAgent2 = new WebSocket(`${base.replace(/^http/, "ws")}/sync?key=${agentKey2}`);
    await Promise.all([
      new Promise<void>((resolve, reject) => { wsC.once("open", () => resolve()); wsC.once("error", reject); }),
      new Promise<void>((resolve, reject) => { wsAgent2.once("open", () => resolve()); wsAgent2.once("error", reject); }),
    ]);
    const wsCClosed = new Promise<number>((resolve) => wsC.once("close", (code) => resolve(code)));
    const wsAgent2Closed = new Promise<number>((resolve) => wsAgent2.once("close", (code) => resolve(code)));

    const pwChange = await post("/settings/password", {
      current: "initial-password-1",
      password: "brand-new-password-2",
    }, browserA);
    expect(pwChange.status).toBe(200);
    expect(await Promise.all([wsCClosed, wsAgent2Closed])).toEqual([4401, 4401]);
    expect(await app!.db.agentKeysOf(carol.id)).toHaveLength(0);
    expect((await fetch(`${base}/models`, { redirect: "manual", headers: { cookie: browserC } })).status).toBe(303);
    // Browser A rotated its session on password change, so its new cookie works.
    const browserARotated = extractCookie(pwChange, "mutinybim_session") || browserA;
    expect((await fetch(`${base}/models`, { redirect: "manual", headers: { cookie: browserARotated } })).status).toBe(200);
  });

  it("atomically refuses unlinking the user's last auth method and allows unlinking once another method exists", async () => {
    const issuer = "https://idp2.example.test";
    const fakeIdp: Fetch = async (input) => {
      if (input === `${issuer}/.well-known/oauth-authorization-server`) {
        return Response.json({
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
        });
      }
      if (input === `${issuer}/token`) return Response.json({ access_token: "tok-u" });
      if (input === `${issuer}/userinfo`) return Response.json({ sub: "sub-u", email: "dana@example.test", email_verified: true, name: "Dana" });
      throw new Error(`Unexpected fetch: ${input}`);
    };
    await start({ providers: [{ id: "idp", label: "IdP", issuer, clientId: "cid" }] }, fakeIdp);

    // Sign in solely via OAuth (no password!).
    const begin = await fetch(`${base}/auth/idp/start`, { redirect: "manual" });
    const state = new URL(begin.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const cb = await fetch(`${base}/auth/idp/callback?code=ok&state=${state}`, {
      redirect: "manual",
      headers: { cookie: extractCookie(begin, "mutinybim_oauth_bind") },
    });
    expect(cb.status).toBe(303);
    const danaCookie = extractCookie(cb, "mutinybim_session");

    // Trying to unlink sole OAuth provider -> 409 Conflict!
    const refused = await post("/settings/identities/idp/unlink", {}, danaCookie);
    expect(refused.status).toBe(409);
    const dana = (await app!.db.userByEmail("dana@example.test"))!;
    expect(await app!.db.identitiesOf(dana.id)).toHaveLength(1);

    // Set a password, then unlink succeeds -> 303!
    const setPw = await post("/settings/password", { password: "dana-backup-password" }, danaCookie);
    expect(setPw.status).toBe(200);
    const rotated = extractCookie(setPw, "mutinybim_session") || danaCookie;
    const unlinked = await post("/settings/identities/idp/unlink", {}, rotated);
    expect(unlinked.status).toBe(200);
    expect(await app!.db.identitiesOf(dana.id)).toHaveLength(0);
  });

  it("openSupabaseStore calls the new session-tracking and security RPC endpoints cleanly", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.includes("/rpc/web_unlink_identity")) return Response.json("last_auth_method");
      if (url.includes("/rpc/web_revoke_account_credentials")) return new Response(null, { status: 204 });
      if (url.includes("/rest/v1/sessions") && method === "DELETE") return Response.json([{ id: "sess-1" }]);
      if (url.includes("/rest/v1/sessions") && method === "GET") {
        return Response.json([{ id: "sess-1", token_hash: "h-1", created_at: "2026-12-06T00:00:00Z", last_seen_at: "2026-12-06T00:05:00Z", expires_at: "2027-01-05T00:00:00Z", via: "password", label: "Chrome on macOS" }]);
      }
      return new Response(null, { status: 204 });
    };
    const store = openSupabaseStore({ url: "https://proj.supabase.co", secretKey: "test-key", fetchImpl: mockFetch });
    expect(await store.unlinkIdentity("u-1", "google")).toBe("last_auth_method");
    await store.revokeAccountCredentials("u-1", "keep-hash");
    expect(await store.deleteSessionById("sess-1", "u-1")).toBe(true);
    const list = await store.sessionsOf("u-1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "sess-1", label: "Chrome on macOS" });

    expect(calls.some((c) => c.url.endsWith("/rest/v1/rpc/web_unlink_identity") && (c.body as Record<string, unknown>)?.p_user_id === "u-1")).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/rest/v1/rpc/web_revoke_account_credentials") && (c.body as Record<string, unknown>)?.p_keep_session_hash === "keep-hash")).toBe(true);
  });
});

describe("Findings 5, 6, 7 and async WebSocket upgrade TCP-RST", () => {
  it("disables permessage-deflate and closes oversized pre-auth frames cleanly (Finding 5)", async () => {
    await start();
    const cookie = await signUp("dos@example.test", "DoS Test");
    let negotiatedExtensions: string | undefined;
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, {
      perMessageDeflate: true,
      headers: { cookie, origin: base },
    });
    ws.on("upgrade", (res) => {
      negotiatedExtensions = res.headers["sec-websocket-extensions"];
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    expect(negotiatedExtensions).toBeUndefined();

    // Send a 128 KiB pre-auth frame (> 64 KiB PRE_AUTH_WS_BYTES) -> closed with 1009.
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    ws.send("x".repeat(128 * 1024));
    expect(await closed).toBe(1009);

    // Server remains healthy.
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it("handles malformed percent-encoding in cookies and URLs without 500 (Finding 6)", async () => {
    await start();
    const cookie = await signUp("uri@example.test", "URI Test");
    const badCookieRes = await fetch(`${base}/login`, { headers: { cookie: "mutinybim_session=%E0%A4%A; other=%ZZ" } });
    expect(badCookieRes.status).toBe(200);

    const badAsset = await fetch(`${base}/assets/bim-ui/%E0%A4%A`);
    expect([400, 404]).toContain(badAsset.status);

    const badProject = await fetch(`${base}/api/projects/%E0%A4%A/building-model`, { headers: { cookie } });
    expect(badProject.status).toBe(400);
  });

  it("rejects cross-origin and cross-site cookie-authenticated WebSocket upgrades with 403 (Finding 7)", async () => {
    await start();
    const cookie = await signUp("cswsh@example.test", "CSWSH");

    const foreignStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, {
        headers: { cookie, origin: "https://evil.example" },
      });
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("open", () => { ws.close(); resolve(101); });
      ws.once("error", (err) => {
        const m = err.message.match(/(\d{3})/);
        if (m) resolve(Number(m[1]));
        else reject(err);
      });
    });
    expect(foreignStatus).toBe(403);

    const crossSiteStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, {
        headers: { cookie, "sec-fetch-site": "cross-site" },
      });
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("open", () => { ws.close(); resolve(101); });
      ws.once("error", (err) => {
        const m = err.message.match(/(\d{3})/);
        if (m) resolve(Number(m[1]));
        else reject(err);
      });
    });
    expect(crossSiteStatus).toBe(403);

    // Same-origin upgrade still succeeds!
    const okWs = new WebSocket(`${base.replace(/^http/, "ws")}/sync`, {
      headers: { cookie, origin: base, "sec-fetch-site": "same-origin" },
    });
    await new Promise<void>((resolve, reject) => {
      okWs.once("open", () => resolve());
      okWs.once("error", reject);
    });
    okWs.close();
  });

  it("survives an abrupt TCP RST during async WebSocket upgrade without crashing", async () => {
    await start();
    const wsKey = Buffer.alloc(16, 0x41).toString("base64");
    await new Promise<void>((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: appPort }, () => {
        sock.write(
          `GET /sync?key=mbk_nonexistent HTTP/1.1\r\nHost: 127.0.0.1:${appPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
        // Immediately reset the TCP socket while the async DB key check is in flight.
        sock.resetAndDestroy();
        resolve();
      });
      sock.on("error", () => resolve());
    });
    await new Promise((r) => setTimeout(r, 50));
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});
