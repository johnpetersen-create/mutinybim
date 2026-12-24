import { createServer, type IncomingMessage } from "node:http";
import { z } from "zod";
import { createRooms, MeetingError } from "./room.ts";

const limit = 24 * 1024;
const iceUrl = z
  .string()
  .max(512)
  .regex(/^(stun|stuns|turn|turns):[^\s@]+$/);
const servers = z
  .array(
    z.object({
      urls: z.union([iceUrl, z.array(iceUrl).min(1).max(8)]),
      username: z.string().max(256).optional(),
      credential: z.string().max(1024).optional(),
    }),
  )
  .max(8);

export function options(env: NodeJS.ProcessEnv) {
  const hostCode = env.MEETINGS_HOST_CODE ?? "";
  const origin = env.MEETINGS_ORIGIN;
  if (origin && (new URL(origin).origin !== origin || !origin.startsWith("https://"))) {
    throw new Error("MEETINGS_ORIGIN must be the exact public HTTPS origin, without a trailing slash.");
  }
  if ((origin || hostCode) && (hostCode.trim().length < 16 || hostCode.length > 256)) {
    throw new Error("Set MEETINGS_HOST_CODE to a strong private code between 16 and 256 characters.");
  }
  let iceServers;
  try {
    iceServers = servers.parse(JSON.parse(env.MEETINGS_ICE_SERVERS ?? "[]"));
  } catch {
    throw new Error("MEETINGS_ICE_SERVERS must be a JSON list of STUN or TURN server settings.");
  }
  return { origin, hostCode, iceServers };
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
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const path = req.url ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(self), display-capture=(self), geolocation=()",
    );
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:",
    );
    function json(status: number, data: unknown) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    try {
      if (path === "/healthz" && req.method === "GET") return json(200, { ok: true });
      const host = req.headers.host ?? "";
      const expected = config.origin ?? "http://" + host;
      if (
        config.origin ? config.origin !== "https://" + host : !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
      ) {
        throw new MeetingError(403, "Unknown meeting host.");
      }
      const asset = assets.get(path);
      if (asset && (req.method === "GET" || req.method === "HEAD")) {
        res.writeHead(200, { "Content-Type": asset[0] });
        return res.end(asset[1]);
      }
      if (req.method !== "POST" || !path.startsWith("/api/")) return json(404, { error: "Not found." });
      if (
        req.headers.origin !== expected ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
      )
        throw new MeetingError(403, "Use the original meeting tab.");
      const action = path.slice(5);
      const input = await body(req);
      if (action === "config") return json(200, { requireCode: Boolean(config.hostCode) });
      if (
        action === "create" &&
        config.hostCode &&
        (!input || typeof input !== "object" || Reflect.get(input, "code") !== config.hostCode)
      )
        throw new MeetingError(403, "Check the host code.");
      const result = handle(action, input);
      json(200, action === "join" ? { ...result, iceServers: config.iceServers } : result);
    } catch (err) {
      if (err instanceof MeetingError) return json(err.status, { error: err.message });
      json(500, { error: "Could not complete the meeting request." });
    }
  });
}
