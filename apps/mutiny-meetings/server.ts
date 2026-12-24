import { createServer, type IncomingMessage } from "node:http";
import { httpsOrigin, iceProvider } from "@permitzip/bim-meetings/ice";
import { clientIp, matchesSecret, rateLimit, securityHeaders } from "./security.ts";
import { createRooms, MeetingError } from "./room.ts";

const limit = 24 * 1024;

export function options(env: NodeJS.ProcessEnv) {
  const hostCode = env.MEETINGS_HOST_CODE ?? "";
  const origin = env.MEETINGS_ORIGIN || undefined;
  if (origin) httpsOrigin(origin, "MEETINGS_ORIGIN");
  if ((origin || hostCode) && (hostCode.trim().length < 16 || hostCode.length > 256)) {
    throw new Error("Set MEETINGS_HOST_CODE to a strong private code between 16 and 256 characters.");
  }
  const trustProxy = Boolean(origin) && env.MEETINGS_TRUST_PROXY === "true";
  return { origin, hostCode, trustProxy, iceServers: iceProvider(env, { prefix: "MEETINGS", publicOrigin: origin }) };
}

async function body(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json")
    throw new MeetingError(415, "Expected JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new MeetingError(413, "Meeting request is too large.");
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value;
  } catch {
    throw new MeetingError(400, "Invalid meeting JSON.");
  }
}

export function meetingServer(config: ReturnType<typeof options>, assets: Map<string, [string, Buffer]>) {
  const handle = createRooms();
  const allow = rateLimit();
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const path = req.url ?? "";
    for (const [key, value] of Object.entries(securityHeaders)) res.setHeader(key, value);
    function json(status: number, data: unknown) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    try {
      const host = req.headersDistinct.host?.length === 1 ? req.headers.host : undefined;
      const expected = config.origin ?? "http://" + host;
      if (
        !host ||
        (config.origin
          ? config.origin !== "https://" + host
          : !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))
      ) {
        throw new MeetingError(403, "Unknown meeting host.");
      }
      if (req.headers.origin !== undefined && req.headers.origin !== expected)
        throw new MeetingError(403, "Use the original meeting tab.");
      if (path === "/healthz" && req.method === "GET") return json(200, { ok: true });
      const asset = assets.get(path);
      if (asset && (req.method === "GET" || req.method === "HEAD")) {
        res.writeHead(200, { "Content-Type": asset[0] });
        return res.end(asset[1]);
      }
      if (req.method !== "POST" || !path.startsWith("/api/")) return json(404, { error: "Not found." });
      if (
        !req.headers.origin ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
      )
        throw new MeetingError(403, "Use the original meeting tab.");
      const action = path.slice(5);
      if (!allow(action, clientIp(req, config.trustProxy)))
        throw new MeetingError(429, "Too many meeting requests. Try again later.");
      const input = await body(req);
      if (action === "config") return json(200, { requireCode: Boolean(config.hostCode) });
      if (
        action === "create" &&
        config.hostCode &&
        (!input || typeof input !== "object" || !matchesSecret(config.hostCode, Reflect.get(input, "code")))
      )
        throw new MeetingError(403, "Check the host code.");
      const result = handle(action, input);
      // Only successful create and join carry an authoritative room expiry.
      if (
        (action === "create" || action === "join") &&
        "expires" in result &&
        typeof result.expires === "number"
      )
        return json(200, { ...result, iceServers: await config.iceServers(result.expires) });
      json(200, result);
    } catch (err) {
      if (err instanceof MeetingError) return json(err.status, { error: err.message });
      json(500, { error: "Could not complete the meeting request." });
    }
  });
}
