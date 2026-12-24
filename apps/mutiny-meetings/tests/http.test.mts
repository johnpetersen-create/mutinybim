import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { meetingServer, options } from "../server.ts";

test("network hosting requires an HTTPS origin and a separate creation code", () => {
  assert.throws(() => options({ MEETINGS_ORIGIN: "http://example.test" }));
  assert.throws(() => options({ MEETINGS_ORIGIN: "https://example.test" }));
  assert.throws(() => options({ MEETINGS_ICE_SERVERS: '[{"urls":"https://example.test"}]' }));
  assert.equal(options({}).origin, undefined);
});

test("the HTTP boundary checks origin, separates hosting from joining, and limits request bytes", async (t) => {
  const code = "fixture-only-host-code";
  const server = meetingServer(options({ MEETINGS_HOST_CODE: code }), new Map());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const post = (action: string, body: object, origin = base) =>
    fetch(base + "/api/" + action, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await post("create", { code }, "https://other.test")).status, 403);
  assert.equal((await post("create", {})).status, 403);
  assert.equal((await post("create", { code, data: "a".repeat(25000) })).status, 413);
  const config = await post("config", {});
  assert.deepEqual(await config.json(), { requireCode: true });
  assert.equal(config.headers.get("cache-control"), "no-store");
  const { room, host } = await (await post("create", { code })).json();
  assert.ok(room && host);
  const joined = await post("join", { room, name: "Guest" });
  assert.equal(joined.status, 200);
  const person = await joined.json();
  assert.equal(person.isHost, false);
  assert.equal(person.host, undefined);
  assert.equal((await post("stage", { ...person, room, host, stage: "end" })).status, 403);
  assert.equal((await fetch(base + "/server.cjs")).status, 404);
});
