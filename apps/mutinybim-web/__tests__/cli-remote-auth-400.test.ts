/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { credential } from "../../../packages/bim-cli/src/login";
import { createApp, type App } from "../src/app";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { WebConfig } from "../src/config";
import { localScripts } from "../src/script-sandbox";
import { assistantTokenDigest, digest } from "../src/secrets";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const CLI_BIN = path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs");
const execFileAsync = promisify(execFile);

let app: App | undefined;
let base = "";
let dataDir = "";
let cfgDir = "";
let scripts: ReturnType<typeof localScripts> | undefined;

async function postForm(urlPath: string, fields: Record<string, string>, cookie?: string): Promise<Response> {
  return fetch(`${base}${urlPath}`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: base, "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(fields).toString(),
  });
}

async function signUp(email: string, name: string): Promise<string> {
  const res = await postForm("/signup", { email, name, password: "correct-horse-battery-staple" });
  expect(res.status).toBe(303);
  const cookie = (res.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("No session cookie");
  return cookie;
}

async function makeModel(cookie: string, name: string): Promise<string> {
  const res = await postForm("/models", { name, start: "blank" }, cookie);
  expect(res.status).toBe(303);
  const id = res.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("No model id");
  return id;
}

async function mintCliToken(cookie: string, scope: string): Promise<{ access: string; refresh: string }> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = "http://127.0.0.1:43219/callback";
  const params = new URLSearchParams({
    response_type: "code",
    client_id: "mutiny-cli",
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-400",
    scope,
    resource: `${base}/mcp`,
  });
  const approved = await postForm("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  expect(approved.status).toBe(303);
  const code = new URL(approved.headers.get("location") ?? "").searchParams.get("code") ?? "";
  expect(code).toBeTruthy();
  const exchanged = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: "mutiny-cli",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: `${base}/mcp`,
    }).toString(),
  });
  expect(exchanged.status).toBe(200);
  const body = (await exchanged.json()) as { access_token: string; refresh_token: string };
  return { access: body.access_token, refresh: body.refresh_token };
}

async function runCli(env: Record<string, string | undefined>, ...argv: string[]) {
  try {
    const res = await execFileAsync(process.execPath, [CLI_BIN, ...argv], {
      env: { ...process.env, ...env },
      timeout: 60_000,
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === "number" ? e.code : 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-web-400-"));
  cfgDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-web-400-cfg-"));
  scripts = localScripts(new LocalScriptRunner({ repoRoot: REPO_ROOT }));
  const cfg = (port: number): WebConfig => ({
    port,
    host: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    dataDir,
    modelLimit: 25,
    signupOpen: true,
    providers: [],
    quote: null,
    secure: false,
  });
  const probe = createApp(cfg(0), { editor: false, scripts });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no ephemeral port");
  await probe.close();
  app = createApp(cfg(address.port), { editor: false, scripts });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await rm(dataDir, { recursive: true, force: true });
  await rm(cfgDir, { recursive: true, force: true });
});

describe("issue #400 server-enforced scoped CLI tokens against real mutinybim-web", () => {
  test("stores SHA-512 opaque digests, enforces owner read-only scope & model binding, and rejects expired/revoked tokens immediately", async () => {
    const owner = await signUp("owner400@example.test", "Owner 400");
    const authorized = await makeModel(owner, "Authorized Tower");
    const forbidden = await makeModel(owner, "Private Annex");

    const { access, refresh } = await mintCliToken(owner, `cli:read:${authorized}`);

    // Verify SQLite stores CNSA 2.0 SHA-512 digests and never stores raw tokens.
    const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
    try {
      const rows = db.prepare("SELECT access_hash, refresh_hash, scope FROM assistant_grants WHERE access_hash = ?")
        .all(assistantTokenDigest(access)) as Array<{ access_hash: string; refresh_hash: string; scope: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.access_hash).toMatch(/^s512:[0-9a-f]{128}$/);
      expect(rows[0]?.refresh_hash).toBe(assistantTokenDigest(refresh));
      expect(rows[0]?.scope).toBe(`cli:read:${authorized}`);
      const allRows = JSON.stringify(db.prepare("SELECT * FROM assistant_grants").all());
      expect(allRows).not.toContain(access);
      expect(allRows).not.toContain(refresh);
    } finally {
      db.close();
    }

    const tokenEnv = { MUTINYBIM_SERVER: base, MUTINYBIM_TOKEN: access };

    // Real CLI reads succeed on the authorized model and never echo raw token.
    const status = await runCli(tokenEnv, "auth", "status", "--server", base, "--json");
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout)).toEqual({ server: base, name: "Owner 400", scope: `cli:read:${authorized}` });
    expect(status.stdout + status.stderr).not.toContain(access);

    const info = await runCli(tokenEnv, "info", "--server", base, "--model", authorized, "--json");
    expect(info.code).toBe(0);
    expect(JSON.parse(info.stdout)).toMatchObject({ modelId: authorized, revision: 0 });

    const check = await runCli(tokenEnv, "check", "--server", base, "--model", authorized, "--json");
    expect(check.code).toBe(0);
    expect(JSON.parse(check.stdout)).toMatchObject({ total: 0 });

    const query = await runCli(tokenEnv, "query", "--server", base, "--model", authorized, "--json");
    expect(query.code).toBe(0);
    expect(JSON.parse(query.stdout)).toMatchObject({ total: expect.any(Number) });

    const ifcPath = path.join(dataDir, "authorized.ifc");
    const exported = await runCli(tokenEnv, "export", "ifc", "--server", base, "--model", authorized, "--out", ifcPath);
    expect(exported.code).toBe(0);
    expect(readFileSync(ifcPath, "utf8")).toContain("ISO-10303-21;");

    // Second unauthorized model is refused by CLI, HTTP snapshot, and MCP even though owner owns both.
    const otherCli = await runCli(tokenEnv, "info", "--server", base, "--model", forbidden);
    expect(otherCli.code).toBe(1);
    expect(otherCli.stderr).toContain(`only covers ${authorized}`);
    expect(otherCli.stderr).not.toContain(access);

    expect((await fetch(`${base}/cli/snapshot?model=${forbidden}`, {
      headers: { authorization: `Bearer ${access}` },
    })).status).toBe(403);

    // Owner-minted read token cannot write via CLI or direct MCP tool calls.
    const editScript = path.join(dataDir, "try-edit.ts");
    await writeFile(editScript, `import { defineScript, levels, units } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  levels.create(ctx, { id: "denied-lvl", name: "Denied", elevation: units.mm(4000) });
} });`);
    const cliWrite = await runCli(tokenEnv, "run", editScript, "--server", base, "--model", authorized, "--main", "--apply");
    expect(cliWrite.code).toBe(1);
    expect((await app!.models.head(authorized))?.revision).toBe(0);

    const mcpClient = new Client({ name: "owner-read-bypass", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", base), {
      requestInit: { headers: { authorization: `Bearer ${access}` } },
    });
    await mcpClient.connect(transport);
    try {
      const readOther = await mcpClient.callTool({ name: "bim_model_summary", arguments: { project_id: HOSTED_PROJECT_ID, model_id: forbidden } });
      expect(readOther.isError).toBe(true);
      const runScript = await mcpClient.callTool({
        name: "bim_run_script",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: authorized, script: { source: readFileSync(editScript, "utf8") } },
      });
      expect(runScript.isError).toBe(true);
      const applyOutput = await mcpClient.callTool({
        name: "bim_apply_output",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: authorized, script: { source: readFileSync(editScript, "utf8") } },
      });
      expect(applyOutput.isError).toBe(true);
    } finally {
      await mcpClient.close();
    }
    expect((await app!.models.head(authorized))?.revision).toBe(0);

    // Expiry immediately rejects the token on HTTP, MCP, and CLI.
    const dbExpire = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
    try {
      const res = dbExpire.prepare("UPDATE assistant_grants SET access_expires_at = ? WHERE access_hash = ?")
        .run(new Date(Date.now() - 1_000).toISOString(), assistantTokenDigest(access));
      expect(res.changes).toBe(1);
    } finally {
      dbExpire.close();
    }
    expect((await fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${access}` } })).status).toBe(401);
    expect((await fetch(`${base}/cli/snapshot?model=${authorized}`, { headers: { authorization: `Bearer ${access}` } })).status).toBe(401);
    const expiredCli = await runCli(tokenEnv, "info", "--server", base, "--model", authorized);
    expect(expiredCli.code).toBe(1);
    expect(expiredCli.stderr).toContain("401");

    // Revocation immediately rejects a fresh token on HTTP and CLI.
    const fresh = await mintCliToken(owner, `cli:read:${authorized}`);
    expect((await runCli({ MUTINYBIM_SERVER: base, MUTINYBIM_TOKEN: fresh.access }, "auth", "status", "--server", base)).code).toBe(0);
    await fetch(`${base}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: fresh.access }) });
    expect((await fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${fresh.access}` } })).status).toBe(401);
    const revokedCli = await runCli({ MUTINYBIM_SERVER: base, MUTINYBIM_TOKEN: fresh.access }, "info", "--server", base, "--model", authorized);
    expect(revokedCli.code).toBe(1);
    expect(revokedCli.stderr).toContain("401");
  }, 120_000);

  test("authenticates via mutiny auth login/status/logout with 0600 file credential store and upgrades legacy SHA-256 grants on refresh", async () => {
    const owner = await signUp("filelogin400@example.test", "File Login");
    const modelId = await makeModel(owner, "File Store Model");
    const envBefore = process.env;
    try {
      process.env = { ...envBefore, XDG_CONFIG_HOME: cfgDir, MUTINYBIM_CREDENTIALS_STORE: "file" };
      delete process.env.MUTINYBIM_TOKEN;
      delete process.env.MUTINYBIM_SERVER;

      const approve = (authUrl: string) => {
        void (async () => {
          const allowed = await postForm("/oauth/authorize", { request: new URL(authUrl).search.slice(1), decision: "allow" }, owner);
          await fetch(allowed.headers.get("location") ?? "");
        })();
      };

      const savedToken = await credential(base, "login", `cli:read:${modelId}`, approve);
      if (typeof savedToken !== "string") throw new Error(savedToken.message);

      const credFile = path.join(cfgDir, "mutinybim", "credentials.json");
      expect(existsSync(credFile)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(path.join(cfgDir, "mutinybim")).mode & 0o777).toBe(0o700);
        expect(statSync(credFile).mode & 0o777).toBe(0o600);
      }

      const fileEnv = { XDG_CONFIG_HOME: cfgDir, MUTINYBIM_CREDENTIALS_STORE: "file", MUTINYBIM_TOKEN: undefined, MUTINYBIM_SERVER: undefined };
      const status = await runCli(fileEnv, "auth", "status", "--server", base, "--json");
      expect(status.code).toBe(0);
      expect(JSON.parse(status.stdout)).toEqual({ server: base, name: "File Login", scope: `cli:read:${modelId}` });
      expect(status.stdout + status.stderr).not.toContain(savedToken);

      const info = await runCli(fileEnv, "info", "--server", base, "--model", modelId, "--json");
      expect(info.code).toBe(0);
      expect(JSON.parse(info.stdout)).toMatchObject({ modelId });

      const logout = await runCli(fileEnv, "auth", "logout", "--server", base, "--json");
      expect(logout.code).toBe(0);
      expect(JSON.parse(logout.stdout)).toEqual({ server: base, signed_in: false });
      expect(existsSync(credFile)).toBe(false);
      expect((await fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${savedToken}` } })).status).toBe(401);

      // Legacy SHA-256 grant compatibility: still verifies and upgrades to s512 on refresh rotation.
      const user = await app!.db.userByEmail("filelogin400@example.test");
      expect(user).not.toBeNull();
      const legacyAccess = `mba_${randomBytes(24).toString("base64url")}`;
      const legacyRefresh = `mbr_${randomBytes(24).toString("base64url")}`;
      await app!.db.createAssistantGrant({
        id: randomUUID(),
        userId: user!.id,
        clientId: "mutiny-cli",
        clientName: "Mutiny CLI",
        resource: `${base}/mcp`,
        scope: `cli:read:${modelId}`,
        accessHash: digest(legacyAccess),
        accessExpiresAt: new Date(Date.now() + 60_000),
        refreshHash: digest(legacyRefresh),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
      });
      expect((await fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${legacyAccess}` } })).status).toBe(200);
      const rotated = await fetch(`${base}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: "mutiny-cli", refresh_token: legacyRefresh }).toString(),
      });
      expect(rotated.status).toBe(200);
      const rotatedBody = (await rotated.json()) as { access_token: string; refresh_token: string };
      expect((await fetch(`${base}/cli/account`, { headers: { authorization: `Bearer ${rotatedBody.access_token}` } })).status).toBe(200);

      const dbCheck = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
      try {
        const row = dbCheck.prepare("SELECT access_hash, refresh_hash FROM assistant_grants WHERE access_hash = ?")
          .get(assistantTokenDigest(rotatedBody.access_token)) as { access_hash: string; refresh_hash: string } | undefined;
        expect(row?.access_hash).toMatch(/^s512:[0-9a-f]{128}$/);
        expect(row?.refresh_hash).toBe(assistantTokenDigest(rotatedBody.refresh_token));
      } finally {
        dbCheck.close();
      }
    } finally {
      process.env = envBefore;
    }
  }, 120_000);
});
