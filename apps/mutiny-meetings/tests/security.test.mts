import assert from "node:assert/strict";
import crypto, { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import { matchesSecret, rateLimit } from "../security.ts";
import { meetingServer, options } from "../server.ts";

const host = "192.0.2.1:8443";
const origin = "https://" + host;
const code = randomUUID();
const publicSettings = { MEETINGS_ORIGIN: origin, MEETINGS_HOST_CODE: code, MEETINGS_TRUST_PROXY: "true" };

async function fixture(t: TestContext, env: NodeJS.ProcessEnv = publicSettings) {
  const mint = t.mock.fn(async (_expires: number) => [{ urls: "stun:192.0.2.2" }]);
  const server = meetingServer(
    { ...options(env), iceServers: mint },
    new Map([["/", ["text/html", Buffer.from("lobby")]]]),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== "string");
  const { port } = address;
  const authority = env.MEETINGS_ORIGIN ? host : "127.0.0.1:" + port;
  function call(path: string, body?: object, headers: Record<string, string | undefined> = {}) {
    return new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: body ? "POST" : "GET",
          headers: {
            host: authority,
            ...(body && {
              origin: env.MEETINGS_ORIGIN ?? "http://" + authority,
              "content-type": "application/json",
            }),
          },
        },
        (res) => {
          try {
            const h = res.headers;
            assert.equal(h["cache-control"], "no-store");
            assert.equal(h["referrer-policy"], "no-referrer");
            assert.equal(h["x-content-type-options"], "nosniff");
            assert.equal(h["x-robots-tag"], "noindex");
            assert.equal(
              h["permissions-policy"],
              "camera=(), geolocation=(), payment=(), microphone=(self), display-capture=(self)",
            );
            assert.equal(
              h["content-security-policy"],
              "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: wss:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
            );
            assert.equal(h["access-control-allow-origin"], undefined);
            assert.equal(h["set-cookie"], undefined);
          } catch (err) {
            reject(err);
          }
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        },
      );
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined) req.removeHeader(key);
        else req.setHeader(key, value);
      }
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  }
  return { mint, call };
}

test("all responses carry security headers and only authorized creation and admission mint ICE", async (t) => {
  const { call, mint } = await fixture(t);
  assert.equal((await call("/")).text, "lobby");
  assert.equal((await call("/healthz")).status, 200);
  assert.equal((await call("/healthz", undefined, { host: "192.0.2.1" })).status, 403);
  assert.equal((await call("/missing")).status, 404);
  assert.equal((await call("/api/config", {})).text, '{"requireCode":true}');
  for (const headers of [
    { origin: undefined },
    { host: "192.0.2.1" },
    { origin: origin + "/" },
    { origin: "" },
    { "sec-fetch-site": "same-site" },
  ])
    assert.equal((await call("/api/create", { code }, headers)).status, 403);
  assert.equal((await call("/api/create", { code: code.slice(1) })).status, 403);
  assert.equal((await call("/api/create", { code, banner: {} })).status, 400);
  assert.equal((await call("/api/join", { room: randomUUID(), name: "Guest" })).status, 410);
  assert.equal(mint.mock.callCount(), 0);
  const created = await call("/api/create", { code });
  assert.equal(created.status, 200);
  assert.ok(!created.text.includes(code));
  const { room, host, expires, iceServers } = JSON.parse(created.text);
  assert.equal(iceServers.length, 1);
  assert.equal((await call("/api/info", { room })).status, 200);
  assert.equal(mint.mock.callCount(), 1);
  const joined = await call("/api/join", { room, name: "Guest" });
  assert.ok(!joined.text.includes(host));
  assert.deepEqual(JSON.parse(joined.text).iceServers, iceServers);
  assert.deepEqual(
    mint.mock.calls.map((c) => c.arguments),
    [[expires], [expires]],
  );
});

test("host code, host key and ticket use constant-time comparisons on fixed-length digests", async (t) => {
  const { call } = await fixture(t);
  const compare = t.mock.method(crypto, "timingSafeEqual");
  syncBuiltinESMExports();
  t.after(() => {
    compare.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal(matchesSecret(code, "x"), false);
  assert.equal((await call("/api/create", { code: code + "x" })).status, 403);
  const { room, host } = JSON.parse((await call("/api/create", { code })).text);
  const { id, ticket, isHost } = JSON.parse((await call("/api/join", { room, host, name: "Owner" })).text);
  assert.equal(isHost, true);
  const stage = { room, host, id, ticket, stage: "end" };
  assert.equal((await call("/api/stage", { ...stage, ticket: randomUUID() })).status, 410);
  assert.equal((await call("/api/stage", { ...stage, host: randomUUID() })).status, 403);
  assert.equal((await call("/api/stage", stage)).status, 200);
  assert.equal(compare.mock.callCount(), 9);
  for (const {
    arguments: [a, b],
  } of compare.mock.calls) {
    assert.equal(a.byteLength, 48);
    assert.equal(b.byteLength, 48);
  }
});

test("creation and join budgets precede minting and honor the trusted client IP", async (t) => {
  const { call, mint } = await fixture(t);
  const ip = { "fly-client-ip": "192.0.2.5" };
  const other = { "fly-client-ip": "192.0.2.6" };
  for (let i = 0; i < 6; ++i) assert.equal((await call("/api/create", { code }, ip)).status, 200);
  assert.equal((await call("/api/create", { code }, ip)).status, 429);
  assert.equal(mint.mock.callCount(), 6);
  const { room, host } = JSON.parse((await call("/api/create", { code }, other)).text);
  const join = { room, host, name: "Owner" };
  for (let i = 0; i < 24; ++i) assert.equal((await call("/api/join", join, ip)).status, 200);
  assert.equal((await call("/api/join", join, ip)).status, 429);
  assert.equal(mint.mock.callCount(), 31);
  assert.equal((await call("/api/join", join, other)).status, 200);
});

test("proxy headers alone cannot partition the socket IP budget", async (t) => {
  for (const env of [
    { MEETINGS_TRUST_PROXY: "true" },
    { ...publicSettings, MEETINGS_TRUST_PROXY: "false" },
  ]) {
    const { call } = await fixture(t, env);
    for (let i = 1; i <= 7; ++i) {
      const reply = await call("/api/create", { code }, { "fly-client-ip": "192.0.2." + i });
      assert.equal(reply.status, i === 7 ? 429 : 200);
    }
  }
});

test("signaling tolerates eight polling guests and the IP tables are bounded and reset", () => {
  const allow = rateLimit();
  for (let i = 0; i < 480; i++) assert.equal(allow("sync", "a", 0), true);
  assert.equal(allow("sync", "a", 1), false);
  assert.equal(allow("sync", "b", 1), true);
  assert.equal(allow("sync", "a", 10_000), true);
  for (let i = 0; i < 4096; i++) assert.equal(allow("join", String(i), 0), true);
  assert.equal(allow("join", "overflow", 1), false);
  assert.equal(allow("join", "overflow", 60_000), true);
});
