/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { starterModel } from "@permitzip/bim-mcp/local";
import { summarizeModel, queryElements, validationIssues } from "@permitzip/bim-sync";
import { runMutiny, type MutinyIo } from "../src/cli";
import { credentialsFilePath, fileCredentialStore } from "../src/credential-store";
import { credential } from "../src/login";
import { modelFileText } from "../src/model-file";

const REPO_ROOT = resolve(__dirname, "../../..");

const sha512 = (token: string) => `s512:${createHash("sha512").update(token).digest("hex")}`;

interface GrantRecord {
  readonly id: string;
  readonly user: string;
  readonly role: "owner" | "editor" | "viewer";
  readonly scope: string;
  readonly allowedModel: string | null;
  readonly allowWrite: boolean;
  expiresAt: number;
  revoked: boolean;
  readonly refreshHash: string;
}

/**
 * Local loopback OAuth + MCP + CLI account/snapshot test server enforcing
 * SHA-512 opaque grant digests, scope, model binding, expiry, and revocation.
 */
async function startScopedAuthServer() {
  installFirstPartyAddOns();
  const models = new Map([
    ["auth-model", starterModel("auth-model")],
    ["secret-model", starterModel("secret-model")],
  ]);
  const codes = new Map<string, { scope: string; redirectUri: string; challenge: string; user: string; role: "owner" }>();
  const grantsByAccessHash = new Map<string, GrantRecord>();
  const grantsByRefreshHash = new Map<string, { accessHash: string; grant: GrantRecord }>();
  const rawTokensEverIssued: string[] = [];

  const mintGrant = (scope: string, role: "owner" | "editor" | "viewer" = "owner", ttlMs = 3_600_000) => {
    const access = `mba_${randomBytes(24).toString("base64url")}`;
    const refresh = `mbr_${randomBytes(24).toString("base64url")}`;
    rawTokensEverIssued.push(access, refresh);
    const match = /^cli:(read|branch|member):([a-z0-9-]+)$/.exec(scope);
    const allowedModel = match?.[2] ?? null;
    const allowWrite = match?.[1] === "member" || match?.[1] === "branch";
    const accessHash = sha512(access);
    const refreshHash = sha512(refresh);
    const grant: GrantRecord = {
      id: randomUUID(),
      user: "Owner User",
      role,
      scope,
      allowedModel,
      allowWrite,
      expiresAt: Date.now() + ttlMs,
      revoked: false,
      refreshHash,
    };
    grantsByAccessHash.set(accessHash, grant);
    grantsByRefreshHash.set(refreshHash, { accessHash, grant });
    return { access, refresh, accessHash, refreshHash, grant };
  };

  const verifyBearer = (req: IncomingMessage): GrantRecord | null => {
    const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return null;
    const grant = grantsByAccessHash.get(sha512(token));
    if (!grant || grant.revoked || grant.expiresAt <= Date.now()) return null;
    return grant;
  };

  const readBody = (req: IncomingMessage) => new Promise<string>((resolveBody) => {
    let data = "";
    req.on("data", (chunk: Buffer) => { data += chunk.toString("utf8"); });
    req.on("end", () => resolveBody(data));
  });

  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    void (async () => {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const url = new URL(req.url ?? "/", origin);

      if (url.pathname === "/oauth/authorize" && req.method === "GET") {
        const scope = url.searchParams.get("scope") ?? "cli:read";
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        const challenge = url.searchParams.get("code_challenge") ?? "";
        const code = `mbcode_${randomBytes(18).toString("base64url")}`;
        codes.set(sha512(code), { scope, redirectUri, challenge, user: "Owner User", role: "owner" });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        back.searchParams.set("state", state);
        back.searchParams.set("iss", origin);
        res.writeHead(302, { location: back.href }).end();
        return;
      }

      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        if (form.get("grant_type") !== "authorization_code") return sendJson(res, 400, { error: "unsupported_grant_type" });
        const code = form.get("code") ?? "";
        const codeHash = sha512(code);
        const found = codes.get(codeHash);
        codes.delete(codeHash);
        const verifier = form.get("code_verifier") ?? "";
        const computed = createHash("sha256").update(verifier).digest("base64url");
        if (!found || found.redirectUri !== form.get("redirect_uri") || computed !== found.challenge) {
          return sendJson(res, 400, { error: "invalid_grant" });
        }
        const issued = mintGrant(found.scope, found.role);
        return sendJson(res, 200, {
          access_token: issued.access,
          refresh_token: issued.refresh,
          token_type: "Bearer",
          expires_in: 3600,
          scope: found.scope,
        });
      }

      if (url.pathname === "/oauth/revoke" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        const token = form.get("token") ?? "";
        const hash = sha512(token);
        const byAccess = grantsByAccessHash.get(hash);
        if (byAccess) byAccess.revoked = true;
        const byRefresh = grantsByRefreshHash.get(hash);
        if (byRefresh) byRefresh.grant.revoked = true;
        return sendJson(res, 200, {});
      }

      if (url.pathname === "/cli/account" && req.method === "GET") {
        const grant = verifyBearer(req);
        if (!grant) return sendJson(res, 401, { error: "Sign in again." });
        const visible = [...models.keys()]
          .filter((id) => !grant.allowedModel || grant.allowedModel === id)
          .map((id) => ({ id, name: id, access: grant.role }));
        return sendJson(res, 200, { name: grant.user, scope: grant.scope, project_id: "hosted", models: visible });
      }

      if (url.pathname === "/cli/snapshot" && req.method === "GET") {
        const grant = verifyBearer(req);
        if (!grant) return sendJson(res, 401, { error: "Sign in again." });
        const id = url.searchParams.get("model") ?? "";
        const model = models.get(id);
        if (!model || (grant.allowedModel && grant.allowedModel !== id)) {
          return sendJson(res, 403, { error: "Model unavailable." });
        }
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(modelFileText(model));
        return;
      }

      if (url.pathname === "/mcp") {
        const grant = verifyBearer(req);
        if (!grant) return sendJson(res, 401, { error: "Unauthorized" });
        if (req.method === "DELETE") return res.writeHead(204).end();
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });
        const parsed = JSON.parse(await readBody(req)) as {
          id?: number | string;
          method: string;
          params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
        };
        if (parsed.id === undefined) return res.writeHead(202).end();
        if (parsed.method === "initialize") {
          return sendJson(res, 200, {
            jsonrpc: "2.0",
            id: parsed.id,
            result: {
              protocolVersion: parsed.params?.protocolVersion ?? "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "scoped-auth-fixture", version: "1" },
            },
          });
        }
        if (parsed.method === "tools/call") {
          const toolName = parsed.params?.name ?? "";
          const args = parsed.params?.arguments ?? {};
          const modelId = typeof args.model_id === "string" ? args.model_id : "";
          const model = models.get(modelId);
          const isReadTool = ["bim_model_summary", "bim_query_elements", "bim_validation_issues"].includes(toolName);
          if (!model || (grant.allowedModel && grant.allowedModel !== modelId) || (!isReadTool && !grant.allowWrite)) {
            return sendJson(res, 200, {
              jsonrpc: "2.0",
              id: parsed.id,
              result: { isError: true, content: [{ type: "text", text: "Outside the access granted to this CLI." }] },
            });
          }
          const payload = toolName === "bim_model_summary"
            ? summarizeModel(model)
            : toolName === "bim_validation_issues"
              ? validationIssues(model, 50)
              : queryElements(model, { limit: 50 });
          return sendJson(res, 200, {
            jsonrpc: "2.0",
            id: parsed.id,
            result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
          });
        }
        return sendJson(res, 200, { jsonrpc: "2.0", id: parsed.id, result: {} });
      }

      sendJson(res, 404, { error: "Not found" });
    })();
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    mintGrant,
    grantsByAccessHash,
    rawTokensEverIssued,
    async close() {
      server.closeAllConnections();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

function makeIo(baseDir: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: MutinyIo = {
    repoRoot: REPO_ROOT,
    readFile: async (p) => new Uint8Array(readFileSync(p)),
    readFileIfExists: async (p) => (existsSync(p) ? new Uint8Array(readFileSync(p)) : null),
    writeFile: async (p, bytes) => writeFileSync(p, bytes),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
  return {
    io,
    out: () => out.join("\n"),
    err: () => err.join("\n"),
    at: (name: string) => join(baseDir, name),
  };
}

describe("issue #400: CLI remote auth, restricted 0600 credential store, and server-enforced scoped tokens", () => {
  let workDir: string;
  let configDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "mutiny-400-work-"));
    configDir = mkdtempSync(join(tmpdir(), "mutiny-400-cfg-"));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it("preserves the whole store if one account cannot be removed safely", async () => {
    const path = join(configDir, "credentials.json");
    const store = fileCredentialStore(path);
    const newer = JSON.stringify({ version: 2, accounts: { first: "one", second: "two" } });
    writeFileSync(path, newer, { mode: 0o600 });
    expect(await store("first", "delete")).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(newer);
  });

  it("stores credentials strictly in user config dir with 0700/0600 permissions and refuses symlinks or loose modes", async () => {
    const filePath = credentialsFilePath({ XDG_CONFIG_HOME: configDir }, "linux");
    expect(filePath).toBe(join(configDir, "mutinybim", "credentials.json"));
    expect(filePath.startsWith(workDir)).toBe(false);

    const store = fileCredentialStore(filePath, "linux");
    expect(await store("https://app.mutinybim.com", "get")).toBeNull();
    expect(await store("https://app.mutinybim.com", "set", '{"access":"secret-1"}')).toBeNull();

    if (process.platform !== "win32") {
      expect(statSync(join(configDir, "mutinybim")).mode & 0o777).toBe(0o700);
      expect(statSync(filePath).mode & 0o777).toBe(0o600);
    }

    expect(await store("https://app.mutinybim.com", "get")).toBe('{"access":"secret-1"}');
    expect(await store("https://other.example", "set", '{"access":"secret-2"}')).toBeNull();
    expect(await store("https://app.mutinybim.com", "delete")).toBeNull();
    expect(await store("https://app.mutinybim.com", "get")).toBeNull();
    expect(await store("https://other.example", "get")).toBe('{"access":"secret-2"}');

    if (process.platform !== "win32") {
      // Group/world-readable credential file must be refused on get and set.
      chmodSync(filePath, 0o644);
      expect(await store("https://other.example", "get")).toBeUndefined();
      expect(await store("https://other.example", "set", '{"access":"new"}')).toBeUndefined();
      chmodSync(filePath, 0o600);
    }

    // Deleting the last account removes the file completely.
    expect(await store("https://other.example", "delete")).toBeNull();
    expect(existsSync(filePath)).toBe(false);

    // Symlink at credential file path must be refused for get, set, and delete.
    const target = join(workDir, "victim.txt");
    writeFileSync(target, "keep");
    symlinkSync(target, filePath);
    expect(await store("https://app.mutinybim.com", "get")).toBeUndefined();
    expect(await store("https://app.mutinybim.com", "set", '{"access":"x"}')).toBeUndefined();
    expect(await store("https://app.mutinybim.com", "delete")).toBeUndefined();
    expect(readFileSync(target, "utf8")).toBe("keep");
  });

  it("completes mutiny auth login, status, info, and logout via 0600 file store without leaking tokens or writing into repo/model files", async () => {
    const srv = await startScopedAuthServer();
    const envBefore = process.env;
    try {
      process.env = {
        ...envBefore,
        XDG_CONFIG_HOME: configDir,
        MUTINYBIM_CREDENTIALS_STORE: "file",
        MUTINYBIM_SERVER: undefined,
        MUTINYBIM_TOKEN: undefined,
      };
      delete process.env.MUTINYBIM_SERVER;
      delete process.env.MUTINYBIM_TOKEN;

      // Perform PKCE login using the default file fallback store.
      const loginToken = await credential(srv.origin, "login", "cli:read:auth-model", (authUrl) => {
        void fetch(authUrl, { redirect: "follow" });
      });
      expect(typeof loginToken).toBe("string");
      if (typeof loginToken !== "string") throw new Error(loginToken.message);

      // Server stores only SHA-512 digests, never raw tokens.
      for (const raw of srv.rawTokensEverIssued) {
        expect(srv.grantsByAccessHash.has(raw)).toBe(false);
      }
      expect(srv.grantsByAccessHash.has(sha512(loginToken))).toBe(true);

      // Credential file lives strictly under configDir with 0600 permissions, never in workDir.
      const credFile = join(configDir, "mutinybim", "credentials.json");
      expect(existsSync(credFile)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(credFile).mode & 0o777).toBe(0o600);
      }

      // `mutiny auth status --server <origin>` succeeds and never prints raw tokens.
      const statusRun = makeIo(workDir);
      expect(await runMutiny(["auth", "status", "--server", srv.origin, "--json"], statusRun.io)).toBe(0);
      const statusJson = JSON.parse(statusRun.out()) as { server: string; name: string; scope: string };
      expect(statusJson).toEqual({ server: srv.origin, name: "Owner User", scope: "cli:read:auth-model" });
      for (const raw of srv.rawTokensEverIssued) {
        expect(statusRun.out()).not.toContain(raw);
        expect(statusRun.err()).not.toContain(raw);
      }

      // `mutiny info --server <origin> --model auth-model` reads from the saved login.
      const infoRun = makeIo(workDir);
      expect(await runMutiny(["info", "--server", srv.origin, "--model", "auth-model", "--json"], infoRun.io)).toBe(0);
      expect(JSON.parse(infoRun.out())).toMatchObject({ modelId: "auth-model", revision: 0 });
      for (const raw of srv.rawTokensEverIssued) {
        expect(infoRun.out()).not.toContain(raw);
        expect(infoRun.err()).not.toContain(raw);
      }

      // `mutiny auth logout --server <origin>` revokes remotely and deletes local credential file.
      const logoutRun = makeIo(workDir);
      expect(await runMutiny(["auth", "logout", "--server", srv.origin, "--json"], logoutRun.io)).toBe(0);
      expect(JSON.parse(logoutRun.out())).toEqual({ server: srv.origin, signed_in: false });
      expect(existsSync(credFile)).toBe(false);

      // Revoked token is immediately rejected by server; status asks to sign in again.
      expect((await fetch(`${srv.origin}/cli/account`, { headers: { authorization: `Bearer ${loginToken}` } })).status).toBe(401);
      const afterLogout = makeIo(workDir);
      expect(await runMutiny(["auth", "status", "--server", srv.origin], afterLogout.io)).toBe(1);
      expect(afterLogout.err()).toContain("mutiny auth login");
    } finally {
      process.env = envBefore;
      await srv.close();
    }
  }, 60_000);

  it("enforces owner-minted read token scope, model binding, expiry, revocation, and keeps local *.mutiny.json files working", async () => {
    const srv = await startScopedAuthServer();
    const envBefore = process.env;
    try {
      const issued = srv.mintGrant("cli:read:auth-model", "owner");
      process.env = {
        ...envBefore,
        MUTINYBIM_SERVER: srv.origin,
        MUTINYBIM_TOKEN: issued.access,
      };

      // Allowed reads via MUTINYBIM_TOKEN: info, query, check, export ifc.
      const infoRun = makeIo(workDir);
      expect(await runMutiny(["info", "--server", srv.origin, "--model", "auth-model", "--json"], infoRun.io)).toBe(0);
      expect(JSON.parse(infoRun.out())).toMatchObject({ modelId: "auth-model" });
      expect(infoRun.out()).not.toContain(issued.access);

      const queryRun = makeIo(workDir);
      expect(await runMutiny(["query", "--server", srv.origin, "--model", "auth-model", "--json"], queryRun.io)).toBe(0);
      expect(JSON.parse(queryRun.out())).toMatchObject({ total: expect.any(Number) });

      const checkRun = makeIo(workDir);
      expect(await runMutiny(["check", "--server", srv.origin, "--model", "auth-model", "--json"], checkRun.io)).toBe(0);
      expect(JSON.parse(checkRun.out())).toMatchObject({ total: 0 });

      const outIfc = join(workDir, "remote.ifc");
      const exportRun = makeIo(workDir);
      expect(await runMutiny(["export", "ifc", "--server", srv.origin, "--model", "auth-model", "--out", outIfc], exportRun.io)).toBe(0);
      expect(readFileSync(outIfc, "utf8")).toContain("ISO-10303-21;");

      // Refuses second unauthorized model via CLI, HTTP snapshot, and direct MCP.
      const otherCli = makeIo(workDir);
      expect(await runMutiny(["info", "--server", srv.origin, "--model", "secret-model"], otherCli.io)).toBe(1);
      expect(otherCli.err()).toContain("only covers auth-model");
      expect(otherCli.err()).not.toContain(issued.access);

      expect((await fetch(`${srv.origin}/cli/snapshot?model=secret-model`, {
        headers: { authorization: `Bearer ${issued.access}` },
      })).status).toBe(403);

      // Direct MCP client bypassing CLI flags: server refuses writes AND second model even for owner-minted token.
      const mcpClient = new Client({ name: "bypass-test", version: "1" });
      const transport = new StreamableHTTPClientTransport(new URL("/mcp", srv.origin), {
        requestInit: { headers: { authorization: `Bearer ${issued.access}` } },
      });
      await mcpClient.connect(transport);
      try {
        const readOther = await mcpClient.callTool({ name: "bim_model_summary", arguments: { model_id: "secret-model" } });
        expect(readOther.isError).toBe(true);
        const writeAttempt = await mcpClient.callTool({
          name: "bim_apply_output",
          arguments: { model_id: "auth-model", script: { source: "export default {}" } },
        });
        expect(writeAttempt.isError).toBe(true);
      } finally {
        await mcpClient.close();
      }

      // CLI write attempt is also refused.
      const scriptFile = join(workDir, "edit.ts");
      writeFileSync(scriptFile, "export default {};\n");
      const writeCli = makeIo(workDir);
      expect(await runMutiny(["run", scriptFile, "--server", srv.origin, "--model", "auth-model", "--main", "--apply"], writeCli.io)).toBe(1);
      expect(writeCli.err()).toContain("edit scope");

      // Expired token is immediately rejected (401).
      issued.grant.expiresAt = Date.now() - 1_000;
      const expiredRun = makeIo(workDir);
      expect(await runMutiny(["info", "--server", srv.origin, "--model", "auth-model"], expiredRun.io)).toBe(1);
      expect(expiredRun.err()).toContain("401");
      expect(expiredRun.err()).not.toContain(issued.access);
      expect((await fetch(`${srv.origin}/cli/snapshot?model=auth-model`, {
        headers: { authorization: `Bearer ${issued.access}` },
      })).status).toBe(401);

      // Revoked token is immediately rejected (401).
      const second = srv.mintGrant("cli:read:auth-model", "owner");
      process.env = { ...envBefore, MUTINYBIM_SERVER: srv.origin, MUTINYBIM_TOKEN: second.access };
      const beforeRevoke = makeIo(workDir);
      expect(await runMutiny(["auth", "status", "--server", srv.origin], beforeRevoke.io)).toBe(0);
      await fetch(`${srv.origin}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ token: second.access }) });
      const afterRevoke = makeIo(workDir);
      expect(await runMutiny(["info", "--server", srv.origin, "--model", "auth-model"], afterRevoke.io)).toBe(1);
      expect(afterRevoke.err()).toContain("401");
      expect(afterRevoke.err()).not.toContain(second.access);

      // Local *.mutiny.json files remain 100% backwards-compatible and contain no secrets.
      delete process.env.MUTINYBIM_TOKEN;
      delete process.env.MUTINYBIM_SERVER;
      const localFile = join(workDir, "building.mutiny.json");
      const newLocal = makeIo(workDir);
      expect(await runMutiny(["new", localFile], newLocal.io)).toBe(0);
      const infoLocal = makeIo(workDir);
      expect(await runMutiny(["info", localFile, "--json"], infoLocal.io)).toBe(0);
      expect(JSON.parse(infoLocal.out())).toMatchObject({ file: localFile, revision: 0 });
      const localBytes = readFileSync(localFile, "utf8");
      for (const raw of srv.rawTokensEverIssued) {
        expect(localBytes).not.toContain(raw);
      }
    } finally {
      process.env = envBefore;
      await srv.close();
    }
  }, 60_000);
});

describe("logout store results", () => {
  it.each([
    { name: "failed OS delete despite file success", os: "saved", file: "saved", fail: "os", expected: "failure" },
    { name: "failed file delete despite OS success", os: "saved", file: "saved", fail: "file", expected: "failure" },
    { name: "both deletions succeed", os: "saved", file: "saved", fail: "", expected: "success" },
    { name: "headless file login", os: "offline", file: "saved", fail: "", expected: "success" },
    { name: "failed headless file delete", os: "offline", file: "saved", fail: "file", expected: "failure" },
    { name: "explicit file override", os: "bypass", file: "saved", fail: "", expected: "success" },
    { name: "unreadable file and empty OS", os: "empty", file: "unreadable", fail: "", expected: "failure" },
    { name: "no saved login", os: "empty", file: "empty", fail: "", expected: "success" },
    { name: "broken keychain module", os: "broken", file: "saved", fail: "", expected: "broken" },
  ])("$name", async ({ os, file, fail, expected }) => {
    const original = process.env;
    const calls: string[] = [];
    const login = JSON.stringify({ access: "synthetic", scope: "cli:read", expires: 1 });
    const revoke = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    try {
      process.env = { ...original };
      delete process.env.MUTINYBIM_TOKEN;
      if (os === "bypass") process.env.MUTINYBIM_CREDENTIALS_STORE = "file";
      else delete process.env.MUTINYBIM_CREDENTIALS_STORE;
      await jest.isolateModulesAsync(async () => {
        // Simulate the existing child IPC and file contracts, without launching the native helper.
        jest.doMock("node:child_process", () => ({
          fork: () => {
            const child = new EventEmitter();
            return Object.assign(child, {
              send({ operation }: { operation: string }) {
                calls.push("os:" + operation);
                const status = os === "broken" ? 2 : os === "offline" || (operation === "delete" && fail === "os") ? 1 : 0;
                queueMicrotask(() => {
                  if (status === 0) child.emit("message", operation === "get" && os === "saved" ? login : null);
                  child.emit("close", status);
                });
              },
            });
          },
        }));
        jest.doMock("../src/credential-store", () => ({
          fileCredentialStore: () => async (_account: string, operation: string) => {
            calls.push("file:" + operation);
            if (file === "unreadable" || (operation === "delete" && fail === "file")) return undefined;
            return operation === "get" && file === "saved" ? login : null;
          },
        }));
        const { credential: signOut } = await import("../src/login");
        const result = signOut("https://example.invalid", "logout", "cli:read", () => undefined);
        if (expected === "broken") await expect(result).rejects.toMatchObject({ code: "KEYCHAIN_LOAD_FAILED" });
        else {
          const status = await result;
          expect(typeof status === "string" ? (status === "" ? "success" : "unexpected") : status.kind)
            .toBe(expected === "failure" ? "keychain" : "success");
        }
      });
      const active = os === "saved" || (os !== "broken" && file === "saved");
      expect(revoke).toHaveBeenCalledTimes(active ? 1 : 0);
      if (os === "bypass") expect(calls).toEqual(["file:get", "file:delete"]);
      if (os === "broken") expect(calls).toEqual(["os:get"]);
      if (active) expect(calls).toContain("file:delete");
      if (os === "saved") expect(calls).toEqual(["os:get", "os:delete", "file:delete"]);
      if (!active) expect(calls.some(call => call.endsWith(":delete"))).toBe(false);
    } finally {
      revoke.mockRestore();
      process.env = original;
      jest.dontMock("node:child_process");
      jest.dontMock("../src/credential-store");
    }
  });
});
