// SPDX-License-Identifier: Apache-2.0
import { constants } from "node:os";

const DROPPED = "the connection closed before the server answered";
const SLOW = "the server took too long to answer";
const NOT_FOUND = "the server's name could not be looked up";
const CHECK_SAVE = "If you were saving a change, check the model before you run this again.";
const CHECK_ADDRESS = "Check the server address and your network.";

/** What a connection error code means, and what to do next. */
const CONNECTION: Readonly<Record<string, readonly [string, string]>> = {
  ECONNRESET: [DROPPED, CHECK_SAVE],
  EPIPE: [DROPPED, CHECK_SAVE],
  UND_ERR_SOCKET: [DROPPED, CHECK_SAVE],
  UND_ERR_HEADERS_TIMEOUT: [SLOW, CHECK_SAVE],
  UND_ERR_BODY_TIMEOUT: [SLOW, CHECK_SAVE],
  ECONNREFUSED: ["nothing answers at the server address", "Check the address and that the server is running."],
  ENOTFOUND: [NOT_FOUND, CHECK_ADDRESS],
  EAI_AGAIN: [NOT_FOUND, CHECK_ADDRESS],
  ETIMEDOUT: ["the server could not be reached in time", CHECK_ADDRESS],
  UND_ERR_CONNECT_TIMEOUT: ["the server could not be reached in time", CHECK_ADDRESS],
};
/** The same for a standalone (`--native`) model connection. */
const SESSION: typeof CONNECTION = {
  denied: ["the server refused access", "Check your access to the model."],
  timeout: [SLOW, CHECK_SAVE],
  closed: [DROPPED, CHECK_SAVE],
};
const CERTIFICATE = new Set(["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"]);
/** The command could not load its own code: an incomplete install, or files from two versions. */
const NOT_LOADED = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "KEYCHAIN_LOAD_FAILED"]);
/** Match before loading optional diagnostics. Never include paths or export names. */
export function moduleLoadFailure(error: unknown): string | undefined {
  const { name, code, message } = (error ?? {}) as { name?: unknown; code?: unknown; message?: unknown };
  // Node gives a missing export the same class as invalid JSON and no code.
  const fact = typeof code === "string" && NOT_LOADED.has(code) ? code
    : name === "SyntaxError" && typeof message === "string" && message.includes("does not provide an export named") ? "missing export"
    : undefined;
  return fact ? `the command could not load its own code (${fact}). Reinstall it (npm ci in a checkout), then try again.` : undefined;
}

const CLASSES = new Set(["AbortError", "AggregateError", "RangeError", "ReferenceError", "TypeError"]);

function httpWords(status: number): readonly [string, string] {
  if (status === 401) return ["the server did not accept your login", "Sign in again."];
  if (status === 403) return ["the server refused access", "Check your access to the model."];
  if (status === 429 || status === 503) return ["the server is busy or restarting", "Wait a moment, then try again."];
  if (status >= 500) return ["the server had an error", CHECK_SAVE];
  return ["the server refused the request", "Check the server, your login and the model."];
}

/**
 * Says what kind of failure stopped a remote command. It prints only facts it
 * knows to be safe: a code listed here or by the system, an HTTP status, a
 * tool protocol number or a built-in error's class. An error's message, name
 * or unknown code can hold a login or an address, so none of those is printed.
 */
export function remoteFailure(error: unknown): string {
  const say = (what: string, fact: string, next: string) => `Remote command failed: ${what} (${fact}). ${next}`;
  let kind: string | undefined;
  // `fetch` puts the reason in `cause`. A chain can loop, so look only a few deep.
  let at: unknown = error;
  for (let depth = 0; depth < 5 && typeof at === "object" && at !== null; depth++) {
    const { name, code, status, cause } = at as { name?: unknown; code?: unknown; status?: unknown; cause?: unknown };
    const loadFailure = moduleLoadFailure(at);
    if (loadFailure) return `Remote command failed: ${loadFailure}`;
    if (depth === 0 && name === "SyntaxError") return "Could not parse the input or server response.";
    if (typeof code === "string") {
      const known = Object.hasOwn(CONNECTION, code) ? CONNECTION[code] : undefined;
      if (known) return say(known[0], code, known[1]);
      const session = name === "AgentSessionError" && Object.hasOwn(SESSION, code) ? SESSION[code] : undefined;
      if (session) return say(session[0], `model connection ${code}`, session[1]);
      if (CERTIFICATE.has(code)) return say("the server's certificate was not accepted", code, "Check the address, this computer's clock and its trusted certificates.");
      if (Object.hasOwn(constants.errno, code)) return say("this computer reported an error", code, "Check your network and the output path.");
    }
    if (name === "McpError" && typeof code === "number" && Number.isInteger(code)) {
      if (code === -32000) return say(DROPPED, `tool error ${code}`, CHECK_SAVE);
      if (code === -32001) return say(SLOW, `tool error ${code}`, CHECK_SAVE);
      return say("the server refused the request", `tool error ${code}`, "Check that the server and CLI versions are compatible.");
    }
    // The tool client keeps the HTTP status in `code`. The sign-in and file requests keep it in `status`.
    const http = [status, code].find((value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599);
    if (http !== undefined) {
      const [what, next] = httpWords(http);
      return say(what, `HTTP ${http}`, next);
    }
    if (typeof name === "string" && CLASSES.has(name)) kind ??= name;
    at = cause;
  }
  return `Remote command failed${kind ? ` (${kind})` : ""}. Check the server, your login and the output path.`;
}
