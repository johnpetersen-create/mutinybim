import { z } from "zod";
import { fork, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileCredentialStore, type CredentialStore } from "./credential-store";

export const hosted = "https://app.mutinybim.com";

export function failure(kind: "usage" | "login" | "keychain" | "denied" | "response", message: string) {
  return { kind, message };
}

/**
 * For a request with slow local work after it, such as loading the model code
 * or reading a drawing. That work stops Node from noticing how long the
 * connection has been idle, so the next request could go out just as the
 * server closes it, and fail. Closing it now makes the next request open its own.
 */
export const lastOnConnection = { connection: "close" } as const;

class SignInRequestError extends Error {
  constructor(readonly status: number) {
    super(`Sign-in request failed (${status}). Check the server and sign in again.`);
  }
}

export function serverOrigin(value: string) {
  const url = URL.parse(value);
  if (!url) return failure("usage", "Give a valid server origin.");
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:"))
  ) {
    return failure("usage", "Give an HTTPS server origin. HTTP is allowed only on loopback.");
  }
  return url.origin;
}

async function post(origin: string, path: string, body: URLSearchParams | string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(origin + path, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { ...lastOnConnection, ...(typeof body === "string" ? { "content-type": "application/json", ...headers } : {}) },
  });
  if (!response.ok) throw new SignInRequestError(response.status);
  return response.status === 204 ? null : response.json();
}

export function openBrowser(url: string) {
  const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const child = spawn(command, args, { stdio: "ignore" });
  child.on("error", () => {
    /* The terminal also shows the address. */
  });
  child.unref();
}

const savedLogin = z.object({
  access: z.string(), expires: z.number(), scope: z.string(),
  refresh: z.string().optional(), client: z.string().optional(),
});
type Credentials = z.infer<typeof savedLogin>;

function hostedRequest(origin: string, scope: string, redirect_uri: string) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const client_id = "mutiny-cli";
  const resource = origin + "/mcp";
  const params = new URLSearchParams({
    client_id, redirect_uri, resource, scope, state, response_type: "code", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return { url: origin + "/oauth/authorize?" + params, state, issuer: origin,
    finish: (code: string) => exchange(origin, scope, { client_id, grant_type: "authorization_code", code, redirect_uri, resource, code_verifier: verifier }) };
}

async function exchange(origin: string, scope: string, form: Record<string, string>): Promise<Credentials> {
  const grant = z.object({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number(), scope: z.literal(scope) })
    .parse(await post(origin, "/oauth/token", new URLSearchParams(form)));
  return { access: grant.access_token, refresh: grant.refresh_token, expires: Date.now() + grant.expires_in * 1000, scope, client: form.client_id };
}

const nativePath = "/auth/native/cli/";
async function nativeRequest(origin: string, redirect: string) {
  const { transactionId, binding, authorizationUrl } = z.object({
    transactionId: z.uuid(), binding: z.string(), authorizationUrl: z.url(),
  }).parse(await post(origin, nativePath + "start", "{}"));
  const url = new URL(authorizationUrl);
  if (typeof serverOrigin(url.origin) !== "string" || url.username || url.password) throw new Error("Invalid provider address.");
  const state = url.searchParams.get("state");
  if (!state || url.searchParams.get("redirect_uri") !== redirect) throw new Error("Invalid standalone sign-in request.");
  return { url: url.href, state, issuer: null, async finish(code: string): Promise<Credentials> {
    const session = z.object({ token: z.string(), expiresAt: z.iso.datetime(), transactionId: z.literal(transactionId) })
      .parse(await post(origin, nativePath + "finish", JSON.stringify({ transactionId, code, state }), { "x-mutiny-binding": binding }));
    return { access: session.token, expires: Date.parse(session.expiresAt), scope: "native:member" };
  } };
}

async function authorize(origin: string, scope: string, show: (url: string) => void) {
  const native = scope === "native:member";
  const callback = createServer();
  try {
    callback.listen(native ? 43189 : 0, "127.0.0.1");
    await once(callback, "listening");
  } catch {
    return failure("login", "Cannot open the local sign-in port. Close any other sign-in and try again.");
  }
  try {
    const address = callback.address();
    if (!address || typeof address === "string") return failure("login", "Cannot listen for sign-in.");
    const redirect_uri = `http://127.0.0.1:${address.port}/callback`;
    const request = native ? await nativeRequest(origin, redirect_uri) : hostedRequest(origin, scope, redirect_uri);
    const code = await new Promise<string | ReturnType<typeof failure>>((resolve) => {
      const timer = setTimeout(() => resolve(failure("login", "Sign-in timed out.")), 180000);
      timer.unref();
      callback.on("request", (req, res) => {
        if (req.method !== "GET" || !req.url?.startsWith("/callback?")) {
          res.writeHead(404).end();
          return;
        }
        const url = new URL(req.url, redirect_uri);
        if (
          url.searchParams.get("state") !== request.state ||
          (request.issuer && url.searchParams.get("iss") !== request.issuer)
        ) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        clearTimeout(timer);
        res.end("Return to the Mutiny CLI to see the result.");
        const value = url.searchParams.get("code");
        if (value) resolve(value);
        else resolve(failure("login", "Sign-in declined."));
      });
      show(request.url);
    });
    return typeof code === "string" ? await request.finish(code) : code;
  } finally {
    callback.close();
    callback.closeAllConnections();
  }
}

// The native keyring constructor can segfault on Ubuntu after the model packages load.
// Keep it in a clean process and send credentials only over the private IPC channel.
async function osKeychain(account: string, operation: "get" | "delete" | "set", value?: string) {
  const child = fork(new URL("./keychain.mjs", import.meta.url), { execArgv: [], timeout: 60000 });
  let result: string | null | undefined;
  child.once("message", reply => { result = z.string().nullable().safeParse(reply).data; });
  child.send({ account, operation, value });
  const closed: unknown[] = await once(child, "close");
  if (closed[0] === 2) throw Object.assign(new Error("Could not load the keychain module"), { code: "KEYCHAIN_LOAD_FAILED" });
  return closed[0] === 0 ? result : undefined;
}

function defaultKeychain(action: string): CredentialStore {
  const fallback = fileCredentialStore();
  if (process.env.MUTINYBIM_CREDENTIALS_STORE === "file") return fallback;
  // This request may use only the file if the first OS lookup was unavailable.
  // After a successful lookup we must confirm both stores were cleared.
  let osUnavailable = false;
  return async (account, operation, value) => {
    if (operation === "get") {
      const fromOs = await osKeychain(account, "get");
      osUnavailable = fromOs === undefined;
      if (typeof fromOs === "string") return fromOs;
      const fromFile = await fallback(account, "get");
      if (typeof fromFile === "string") return fromFile;
      if (fromOs === null && action !== "logout") return null;
      // Logout must distinguish a missing file (null) from an unreadable one (undefined).
      return fromFile;
    }
    if (operation === "set") {
      const savedOs = await osKeychain(account, "set", value);
      if (savedOs !== undefined) {
        await fallback(account, "delete").catch(() => undefined);
        return savedOs;
      }
      return fallback(account, "set", value);
    }
    const removedOs = osUnavailable ? null : await osKeychain(account, "delete");
    const removedFile = await fallback(account, "delete");
    return removedOs !== undefined && removedFile !== undefined ? null : undefined;
  };
}

export async function credential(origin: string, action: string, scope: string, show: (url: string) => void, keychain: CredentialStore = defaultKeychain(action)) {
  const token = process.env.MUTINYBIM_TOKEN;
  if (token !== undefined) {
    if (scope === "native:member") return failure("login", "Standalone sessions require a personal login. Unset MUTINYBIM_TOKEN.");
    if (origin !== serverOrigin(process.env.MUTINYBIM_SERVER ?? hosted))
      return failure("login", "MUTINYBIM_TOKEN belongs to a different server. Set MUTINYBIM_SERVER explicitly.");
    if (action === "login" || action === "logout" || action === "token")
      return failure("login", "Unset MUTINYBIM_TOKEN before managing a saved login.");
    if (!token) return failure("login", "MUTINYBIM_TOKEN is empty.");
    return token;
  }
  if (action === "token") {
    if (scope === "cli:read" || process.stdout.isTTY)
      return failure("login", "Give --model and pipe the access token directly to a trusted consumer.");
    const login = await authorize(origin, scope, show);
    return "access" in login ? login.access : login;
  }
  const native = scope === "native:member";
  const account = native ? origin + "/native" : origin;
  const logout = native ? "mutiny auth logout --native" : "mutiny auth logout";
  // Only a script run needs an edit grant. A read on the same branch can use the default login.
  const runScope = action === "run" ? /^cli:(?:member|branch):([a-z0-9-]{1,100})(?:~([A-Za-z0-9_-]{1,64}))?$/.exec(scope) : null;
  const loginCommand = native ? "mutiny auth login --native --member"
    : runScope ? `mutiny auth login --model ${runScope[1]} ${runScope[2] ? "--branch " + runScope[2] : "--member"}`
    : "mutiny auth login";
  const serverHint = origin === serverOrigin(process.env.MUTINYBIM_SERVER ?? hosted) ? "" : " Keep the same --server value.";
  const value = await keychain(account, "get");
  if (value === undefined) return failure("keychain", action === "logout"
    ? "Could not read the saved login. Check the credential store and try again."
    : "Unlock your OS keychain and try again.");
  let saved: Credentials | null = null;
  if (value !== null) {
    try { saved = savedLogin.parse(JSON.parse(value)); }
    catch {
      if (action !== "logout") return failure("login", `Cannot read the saved login. Run ${logout}, then ${loginCommand}.${serverHint}`);
    }
  }
  const revoke = (login: Credentials) => native
    ? post(origin, nativePath + "sign-out", "{}", { authorization: "Bearer " + login.access })
    : post(origin, "/oauth/revoke", new URLSearchParams({ token: login.refresh ?? login.access }));
  if (action === "logout") {
    if (value !== null) {
      const revoked = saved && await revoke(saved).then(() => true, () => false);
      if (await keychain(account, "delete") === undefined) return failure("keychain", "Could not remove the saved login.");
      if (!revoked) return failure("login", "Remote sign-out could not be confirmed. The local login was removed.");
    }
    return "";
  }
  if (action === "login" && saved) return failure("login", `Sign out first with ${logout} to replace your login.${serverHint}`);
  if (!saved && action !== "login") return failure("login", `Run ${loginCommand} first.${serverHint}`);
  if (saved && saved.expires > Date.now() + 60000) return saved.access;
  if (saved && (!saved.client || !saved.refresh)) return failure("login", `Session expired. Run ${logout}, then ${loginCommand}.${serverHint}`);
  const next = saved?.client && saved.refresh
    ? await exchange(origin, saved.scope, { grant_type: "refresh_token", client_id: saved.client, refresh_token: saved.refresh })
    : await authorize(origin, scope, show);
  if ("kind" in next) return next;
  if (await keychain(account, "set", JSON.stringify(next)) === undefined) {
    await revoke(next).catch(() => undefined);
    return failure("keychain", "Could not save your login in the OS keychain.");
  }
  return next.access;
}
