/** @jest-environment node */
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { iceProvider as provider } from "../src/ice";

const iceProvider = (env: Record<string, string | undefined>, send?: typeof fetch) => provider(env, { prefix: "MEETINGS", publicOrigin: env.MEETINGS_ORIGIN }, send);

const api = "https://192.0.2.10";
const token = randomUUID();
const cloud = {
  MEETINGS_CF_TURN_API_ORIGIN: api,
  MEETINGS_CF_TURN_KEY_ID: randomUUID(),
  MEETINGS_CF_TURN_API_TOKEN: token,
};
const stun = "stun:192.0.2.1:3478";
const turn = "turn:192.0.2.2:3478?transport=udp";
const tls = "turns:192.0.2.3:5349";
const temporary = { urls: [turn, tls], username: randomUUID(), credential: randomUUID() };

test("Cloudflare POST uses a bounded TTL, strips unknown fields and refuses redirects", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const send: typeof fetch = async (url, init) => {
    calls.push([String(url), init]);
    return Response.json({ iceServers: [{ ...temporary, extra: token }], debug: token });
  };
  const now = Date.now();
  const mint = iceProvider(cloud, send);
  expect(calls.length).toBe(0);
  expect(await mint(now + 10_000_000)).toEqual([temporary]);
  expect(await mint(now + 40_000)).toEqual([temporary]);
  await iceProvider({ ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "55" }, send)(now + 90_000);
  await iceProvider({ ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "9999" }, send)(now + 10_000_000);
  expect(await mint(now + 500)).toEqual([]);
  expect(calls.length).toBe(4);
  const [url, init] = calls[0] ?? [];
  expect(url).toBe(api + "/v1/turn/keys/" + cloud.MEETINGS_CF_TURN_KEY_ID + "/credentials/generate-ice-servers");
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(init?.signal).toBeTruthy();
  expect(new Headers(init?.headers).get("authorization") === "Bearer " + token).toBeTruthy();
  const ttls = calls.map(([, request]) => JSON.parse(String(request?.body)).ttl);
  expect(ttls[0]).toBe(7200);
  expect(ttls[1] > 0 && ttls[1] <= 38).toBeTruthy();
  expect(ttls.slice(2)).toEqual([55, 7200]);
});

test("Cloudflare failures and reflected tokens disclose only credential-free STUN", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const settings = {
    ...cloud,
    MEETINGS_ICE_SERVERS: JSON.stringify([{ urls: [stun, turn], credential: token }]),
  };
  const failures: Array<typeof fetch> = [
    async () => {
      throw new Error(token);
    },
    async () => new Response(token, { status: 401 }),
    async () => new Response(token),
    async () => Response.json({ iceServers: [{ urls: api }] }),
    async () => Response.json({ iceServers: [{ urls: turn }] }),
    async () => Response.json({ iceServers: [{ ...temporary, username: "echo-" + token }] }),
    async () => Response.json({ iceServers: [temporary], padding: "x".repeat(65536) }),
  ];
  for (const send of failures) {
    const answer = await iceProvider(settings, send)(Date.now() + 60_000);
    expect(answer).toEqual([{ urls: [stun] }]);
  }
  for (const spy of [warn, log, error]) expect(spy.mock.calls.length).toBe(0);
});

test("a stalled Cloudflare request is aborted and the meeting can still start", async () => {
  let aborted = false;
  const mint = iceProvider(cloud, async (_, init) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => {
      aborted = true;
    });
    await sleep(5000, undefined, { signal: signal ?? undefined });
    return Response.json({ iceServers: [temporary] });
  });
  expect(await mint(Date.now() + 60_000)).toEqual([]);
  expect(aborted).toBe(true);
});

test("coturn signs a unique expiry per join without a network request or shared secret", async () => {
  const secret = randomUUID();
  const mint = iceProvider(
    {
      MEETINGS_TURN_SHARED_SECRET: secret,
      MEETINGS_TURN_URLS: [stun, turn, tls].join(", "),
    },
    async () => { throw new Error("unexpected fetch"); },
  );
  const expires = Date.now() + 37_000;
  const answer = await mint(expires);
  expect(answer[0]).toEqual({ urls: [stun] });
  expect(answer[1]?.urls).toEqual([turn, tls]);
  const { username = "", credential } = answer[1] ?? {};
  expect(username).toMatch(/^\d+:[\da-f-]{36}$/);
  expect(Number(username.split(":")[0])).toBe(Math.floor(expires / 1000));
  expect(credential).toBe(createHmac("sha1", secret).update(username).digest("base64"));
  expect(!JSON.stringify(answer).includes(secret)).toBeTruthy();
  expect((await mint(expires))[1]?.username).not.toBe(username);
  const long = await mint(Date.now() + 10_000_000);
  expect(Number(long[1]?.username?.split(":")[0]) <= Date.now() / 1000 + 7200).toBeTruthy();
  expect(await mint(Date.now())).toEqual([answer[0]]);
});

test("configuration fails closed without reflecting secrets and public static credentials are dropped", async () => {
  for (const invalid of [
    { ...cloud, MEETINGS_CF_TURN_KEY_ID: "../" },
    { ...cloud, MEETINGS_CF_TURN_API_ORIGIN: api + "/" + token },
    { ...cloud, MEETINGS_CF_TURN_API_ORIGIN: "http://127.0.0.1" },
    { ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "0" },
    { ...cloud, MEETINGS_TURN_SHARED_SECRET: token },
    { MEETINGS_TURN_SHARED_SECRET: token },
    { MEETINGS_CF_TURN_API_TOKEN: token },
    { MEETINGS_ICE_SERVERS: token },
  ])
    {
      let said = "";
      try {
        iceProvider(invalid);
      } catch (error) {
        said = error instanceof Error ? error.message : "";
      }
      expect(said).not.toBe("");
      expect(said).not.toContain(token);
    }
  const settings = { MEETINGS_ICE_SERVERS: JSON.stringify([{ urls: stun }, temporary]) };
  expect(await iceProvider(settings)(Date.now() + 60_000)).toEqual([{ urls: stun }, temporary]);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const mint = iceProvider({ ...settings, MEETINGS_ORIGIN: api });
  expect(await mint(Date.now() + 60_000)).toEqual([{ urls: [stun] }]);
  expect(warn.mock.calls.length).toBe(1);
  expect(!JSON.stringify(warn.mock.calls).includes(temporary.credential)).toBeTruthy();
});

test("each app reads its own settings and names them when they don't add up", async () => {
  const web = { prefix: "MUTINYBIM_WEB", publicOrigin: "https://bim.example.com" };
  expect(await provider({ MEETINGS_ICE_SERVERS: JSON.stringify([{ urls: stun }]) }, web)(Date.now() + 60_000)).toEqual([]);
  expect(await provider({ MUTINYBIM_WEB_ICE_SERVERS: JSON.stringify([{ urls: stun }]) }, web)(Date.now() + 60_000)).toEqual([{ urls: stun }]);
  expect(() => provider({ MUTINYBIM_WEB_TURN_URLS: turn }, web)).toThrow("MUTINYBIM_WEB_TURN_SHARED_SECRET");
});
