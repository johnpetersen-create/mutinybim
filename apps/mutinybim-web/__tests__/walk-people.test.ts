/**
 * @jest-environment node
 *
 * The people this app offers to whoever walks: `GET /api/walk-people` for someone signed in, `POST /api/walk/people` for a guest.
 *
 * | Who asks                        | Gets                                                                     |
 * | ------------------------------- | ------------------------------------------------------------------------ |
 * | A guest who is in               | Those offered to everyone who walks, and those a walk of theirs names    |
 * | A guest who isn't, or not yet   | Nothing                                                                  |
 * | Someone signed in               | Anyone offered, as a script can place anyone                             |
 * | Nobody                          | Nothing                                                                  |
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { clientProtocol } from "@permitzip/bim-sync";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import type { Command } from "@permitzip/bim-kernel";
import WebSocket from "ws";
import { z } from "zod";
import { listOf, offered, smallFigure } from "../../../packages/bim-script/__tests__/support/small-figure";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { GUEST_LINE } from "../src/walk-contract";
import { createLocalWebStorage } from "../src/web-storage";

const [reed, sedge] = [smallFigure(1700), smallFigure(1500)];
/** The files the operator has. */
const kept = new Map([reed, sedge].map((file) => [file.info.digest, file.bytes]));
// The crew everyone may walk as, and somebody only a script or a walk may name.
const figures = () => new OfferedFigures([{ ...listOf(offered("firm.reed", reed)), everyday: ["firm.reed"] }, listOf(offered("firm.sedge", sedge))], { get: async (digest) => kept.get(digest) ?? null });

let dataDir = "", base = "";
let app: App;
const sockets: WebSocket[] = [];
const start = async () => {
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 20, signupOpen: true, providers: [], quote: null, secure: false });
  const made = figures();
  const storage = (context: Parameters<typeof createLocalWebStorage>[0]) => createLocalWebStorage(context, undefined, undefined, undefined, undefined, made);
  const probe = createApp(config(0), { editor: false, storage });
  await probe.listen();
  const { port } = probe.server.address() as AddressInfo;
  await probe.close();
  app = createApp(config(port), { editor: false, storage });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
};
beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-walk-people-"));
  await start();
}, 60_000);
afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

const send = (at: string, body: unknown, cookie = "", origin = base) =>
  fetch(base + at, { method: "POST", redirect: "manual", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
const form = (at: string, fields: Record<string, string>, cookie = "") =>
  fetch(base + at, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
const ask = (session: string, more: object = {}) => send("/api/walk/people", { session, ...more });
const bytesOf = async (answer: Response) => new Uint8Array(await answer.arrayBuffer());

let owners = 0;
/** A building with one walk in it, the link to that walk, and a guest who is in. */
async function room(wear?: readonly string[]) {
  const email = `walk-owner-${++owners}@example.test`;
  const cookie = (await form("/signup", { name: "Owner", email, password: "correct-horse" })).headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0] ?? "";
  const account = await app.db.userByEmail(email);
  const modelId = (await form("/models", { name: "Demo", start: "blank" }, cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  const { main } = await app.models.host(modelId);
  const command: Command = { type: "create_3d_view", viewId: "walk", name: "Walk", walkProfile: { ...(wear ? { wear } : { startBehind: true }) } };
  expect(await main.sequencer.submit({ actor: { id: account?.id ?? "", name: "Owner", kind: "human" }, idempotencyKey: "walk", baseRevision: (await main.sequencer.head()).revision, command })).toMatchObject({ status: "committed" });
  const link = z.looseObject({ active: z.looseObject({ key: z.string() }) }).parse(await (await send(`/api/models/${modelId}/walk/copy`, { startViewId: "walk" }, cookie)).json());
  const { session } = z.looseObject({ session: z.string() }).parse(await (await send("/api/walk/join", { key: link.active.key, name: "Sam" })).json());
  const come = async () => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/sync`, [GUEST_LINE, session], { headers: { origin: base } });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.on("message", (raw) => { if (JSON.parse(raw.toString()).type === "play_copy") resolve(); });
      ws.on("error", reject);
      ws.on("open", () => ws.send(JSON.stringify({ type: "hello", lastRevision: 0, protocol: clientProtocol(), actor: { id: "x", name: "x", kind: "human" } })));
    });
  };
  return { cookie, session, come, end: () => send(`/api/models/${modelId}/walk/end`, {}, cookie) };
}

it("tells a guest who is in who they may walk as, and sends that figure and no other", async () => {
  const { session, come, end } = await room();
  expect((await ask(session)).status).toBe(404);
  await come();
  expect(await (await ask(session)).json()).toEqual({ everyday: ["firm.reed"], figures: [{ id: "firm.reed", name: "Someone called firm.reed" }] });
  expect(await (await ask(session, { id: "firm.reed" })).json()).toMatchObject({ definition: { familyName: "Someone called firm.reed" } });
  const file = await ask(session, { id: "firm.reed", file: true });
  expect([file.status, file.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await bytesOf(file)).toEqual(reed.bytes);
  // Offered to scripts alone, and somebody there never was: the same answer.
  for (const id of ["firm.sedge", "firm.nobody"]) {
    expect(await (await ask(session, { id })).json()).toEqual({ definition: null });
    expect((await ask(session, { id, file: true })).status).toBe(404);
  }
  expect((await send("/api/walk/people", { session, more: 1 })).status).toBe(400);
  await end();
  expect((await ask(session)).status).toBe(404);
});

it("sends a guest somebody the walk they were given names, and not in another building", async () => {
  const [named, other] = [await room(["firm.sedge"]), await room()];
  await named.come();
  await other.come();
  expect(await (await ask(named.session, { id: "firm.sedge" })).json()).toMatchObject({ definition: { familyName: "Someone called firm.sedge" } });
  expect(await bytesOf(await ask(named.session, { id: "firm.sedge", file: true }))).toEqual(sedge.bytes);
  expect((await ask(other.session, { id: "firm.sedge", file: true })).status).toBe(404);
});

it("sends someone signed in anyone offered, once, and nobody else anything", async () => {
  const { cookie } = await room();
  const get = (query = "", headers: Record<string, string> = { cookie }) => fetch(`${base}/api/walk-people${query}`, { headers });
  expect((await get("", {})).status).toBe(401);
  expect(await (await get()).json()).toMatchObject({ everyday: ["firm.reed"] });
  const file = await get("?id=firm.sedge&file=1");
  expect(await bytesOf(file)).toEqual(sedge.bytes);
  expect((await get("?id=firm.sedge&file=1", { cookie, "if-none-match": file.headers.get("etag") ?? "" })).status).toBe(304);
});

it("offers nobody where the operator took the files away, and walks go on", async () => {
  const files = [...kept];
  kept.clear();
  try {
    await app.close();
    await start();
    const { cookie, session, come } = await room();
    await come();
    expect(await (await ask(session)).json()).toEqual({ everyday: [], figures: [] });
    expect((await ask(session, { id: "firm.reed", file: true })).status).toBe(404);
    expect(await (await fetch(`${base}/api/walk-people?id=firm.reed`, { headers: { cookie } })).json()).toEqual({ definition: null });
  } finally {
    for (const [digest, bytes] of files) kept.set(digest, bytes);
  }
});
