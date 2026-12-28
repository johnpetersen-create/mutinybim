/**
 * @jest-environment node
 *
 * An imported object's exact shape, for a guest: `POST /api/walk/shape` with their session and a digest in the body.
 *
 * | Who asks                                     | Gets                                                |
 * | -------------------------------------------- | --------------------------------------------------- |
 * | A guest who is in, with their line open      | The files the guests' copy of the building is drawn from |
 * | A guest whose line isn't open yet, or dropped | Nothing                                             |
 * | A guest who was removed, also mid-read       | Nothing                                             |
 * | A guest on a link that ended, also mid-read  | Nothing                                             |
 * | A guest of another building                  | Nothing of this one                                 |
 * | A member, by their cookie                    | Nothing from this address                           |
 * | Nobody                                       | Nothing                                             |
 *
 * Every "nothing" is the same answer. A digest only the model names, or only a part type names, is nothing too.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { adoptShowcaseTemplate } from "@permitzip/bim-first-party/seed";
import { asElementId, landImport, meshFileId, meshFileOf, meshFilePartModel, meshFileRecord, type Command, type MeshFileInfo } from "@permitzip/bim-kernel";
import { clientProtocol } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { lookPart, smallLook } from "../__fixtures__/small-look";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { GUEST_FILE_READS } from "../src/model-mesh-files";
import { blankModel } from "../src/models";
import { GUEST_LINE } from "../src/walk-contract";
import { createLocalWebStorage, type WebStorageContext } from "../src/web-storage";

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const boulder = solid(900), planter = solid(700);

let dataDir = "", base = "";
let app: App;
/** Runs once, while the next file is being read. */
let whileReading: (() => Promise<unknown>) | null = null;
/** While set, every file being read waits for it. */
let held: Promise<void> | null = null;
const sockets: WebSocket[] = [];

beforeAll(async () => {
  const { modelId: _id, ...contents } = landImport(blankModel("sample"), [meshFileRecord(boulder.info), meshFileRecord(planter.info)]).model;
  adoptShowcaseTemplate({ contents: JSON.stringify({ ...contents, revision: 0 }), meshFiles: [[boulder.info.digest, boulder.bytes], [planter.info.digest, planter.bytes]] });
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-guest-mesh-"));
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 20, signupOpen: true, providers: [], quote: null, secure: false });
  const storage = (context: WebStorageContext) => {
    const local = createLocalWebStorage(context);
    const headFor = local.models.headFor.bind(local.models);
    local.models.headFor = async (...args) => {
      const head = await headFor(...args);
      const hook = whileReading;
      whileReading = null;
      await hook?.();
      await held;
      return head;
    };
    return local;
  };
  const probe = createApp(config(0), { editor: false, storage });
  await probe.listen();
  const { port } = probe.server.address() as AddressInfo;
  await probe.close();
  app = createApp(config(port), { editor: false, storage });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
}, 60_000);
afterEach(() => {
  whileReading = null;
  held = null;
  for (const ws of sockets.splice(0)) ws.terminate();
});
afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

const send = (at: string, body: unknown, cookie = "", origin = base) =>
  fetch(base + at, { method: "POST", redirect: "manual", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
const form = (at: string, fields: Record<string, string>, cookie = "") =>
  fetch(base + at, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

let people = 0;
async function owner(): Promise<{ cookie: string; id: string }> {
  const email = `owner-${++people}@example.test`;
  const cookie = (await form("/signup", { name: "Owner", email, password: "correct-horse" })).headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
  const account = await app.db.userByEmail(email);
  if (!cookie || !account) throw new Error("no session");
  return { cookie, id: account.id };
}
async function submit(modelId: string, who: { id: string }, key: string, command: Command): Promise<void> {
  const { main } = await app.models.host(modelId);
  const { revision } = await main.sequencer.head();
  expect(await main.sequencer.submit({ actor: { id: who.id, name: "Owner", kind: "human" }, idempotencyKey: key, baseRevision: revision, command })).toMatchObject({ status: "committed" });
}
const place = (info: MeshFileInfo, name: string) => ({
  type: "place_part", partId: `${name}-1`, typeId: name, levelId: "level-1", position: { x: 0, y: 0 },
  partType: { familyName: name, typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, model: meshFilePartModel(info) },
}) as unknown as Command;

/** A building with a boulder in it, whose project also names a planter that stands nowhere, and an open link. */
async function room({ start = "sample" }: { start?: "sample" | "blank" } = {}) {
  const host = await owner();
  const modelId = (await form("/models", { name: "Demo", start }, host.cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  await submit(modelId, host, "boulder", place(boulder.info, "boulder"));
  const { active } = await (await send(`/api/models/${modelId}/walk/copy`, {}, host.cookie)).json() as { active: { key: string; leftOut: { fileParts: number } } };
  const join = async () => ((await (await send("/api/walk/join", { key: active.key, name: "Sam" })).json()) as { session: string }).session;
  return { host, modelId, join, leftOut: active.leftOut, end: () => send(`/api/models/${modelId}/walk/end`, {}, host.cookie) };
}
/** Their page's line, once they have the building. */
async function line(session: string): Promise<WebSocket> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/sync`, [GUEST_LINE, session], { headers: { origin: base } });
  sockets.push(ws);
  await new Promise<void>((resolve, reject) => {
    ws.on("message", (raw) => { if ((JSON.parse(raw.toString()) as { type: string }).type === "play_copy") resolve(); });
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", lastRevision: 0, protocol: clientProtocol(), actor: { id: "x", name: "x", kind: "human" } })));
  });
  return ws;
}
const ask = (session: unknown, digest: string = boulder.info.digest, cookie = "") => send("/api/walk/shape", { session, digest }, cookie);
async function expectNothing(answer: Response | Promise<Response>): Promise<void> {
  const got = await answer;
  expect({ status: got.status, body: await got.json() }).toEqual({ status: 404, body: { error: expect.stringMatching(/^That file isn't here\. It may have been deleted/) } });
}
const nobody = "A".repeat(43);

describe("who gets a shape", () => {
  test("a guest who is in, with their line open: the exact file, kept nowhere", async () => {
    const { join, leftOut } = await room();
    expect(leftOut.fileParts).toBe(0);
    const session = await join();
    await line(session);
    const got = await ask(session);
    expect(got.status).toBe(200);
    expect(Object.fromEntries(["cache-control", "etag", "set-cookie", "content-type", "x-content-type-options", "content-disposition"].map((name) => [name, got.headers.get(name)]))).toEqual({
      "cache-control": "no-store", etag: null, "set-cookie": null, "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "content-disposition": "attachment",
    });
    expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(boulder.bytes))).toBe(true);
  }, 60_000);

  test("a guest whose line isn't open yet, or has dropped: nothing", async () => {
    const { join } = await room();
    const session = await join();
    await expectNothing(ask(session));
    const ws = await line(session);
    expect((await ask(session)).status).toBe(200);
    ws.close();
    for (let i = 0; i < 100 && (await ask(session)).status === 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await expectNothing(ask(session));
  }, 60_000);

  test("a guest who was removed: nothing, also when it happens while the file is read", async () => {
    const { modelId, join } = await room();
    const [first, second] = [await join(), await join()];
    await line(first);
    await line(second);
    const { hub } = (await app.models.host(modelId)).main;
    const remove = (n: number) => { const id = [...(hub as unknown as { guests: { ids(): Iterable<string> } }).guests.ids()][n]!; (hub as unknown as { link: { removed(id: string): void } }).link.removed(id); };
    whileReading = async () => remove(0);
    await expectNothing(ask(first));
    await expectNothing(ask(first));
    expect((await ask(second)).status).toBe(200);
  }, 60_000);

  test("a guest on a link that ended: nothing, also when it ends while the file is read", async () => {
    const { join, end } = await room();
    const session = await join();
    await line(session);
    whileReading = end;
    await expectNothing(ask(session));
    await expectNothing(ask(session));
  }, 60_000);

  test("a guest of another building: nothing of this one, though both are open", async () => {
    await room();
    const other = await room({ start: "blank" });
    const session = await other.join();
    await line(session);
    // Their own building has a part type that names the file, and no record of it: a script can write the first, only a server the second.
    expect(other.leftOut.fileParts).toBe(1);
    await expectNothing(ask(session));
  }, 60_000);

  test("a member, by their cookie: nothing from this address, with or without a made-up session", async () => {
    const { host } = await room();
    await expectNothing(ask(nobody, boulder.info.digest, host.cookie));
    expect((await send("/api/walk/shape", { digest: boulder.info.digest }, host.cookie)).status).toBe(400);
  }, 60_000);

  test("nobody: nothing", async () => {
    await room();
    await expectNothing(ask(nobody));
    for (const session of ["", "x", "../x"]) expect((await ask(session)).status).toBe(400);
  }, 60_000);
});

test("only what the guests' own copy is drawn from: not a file the project just names, nor one whose last part is gone", async () => {
  const { host, modelId, join } = await room();
  const session = await join();
  await line(session);
  await expectNothing(ask(session, planter.info.digest));
  for (const name of [meshFileId(boulder.info.digest), "../../etc/passwd", "", boulder.info.digest.toUpperCase(), `sha384:${"0".repeat(96)}`]) await expectNothing(ask(session, name));
  await submit(modelId, host, "planter", place(planter.info, "planter"));
  await submit(modelId, host, "no-boulder", { type: "delete_elements", ids: [asElementId("boulder-1")], policy: "cascade" });
  // The guests' copy follows an edit a moment later.
  for (let i = 0; i < 200 && (await ask(session, planter.info.digest)).status !== 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  expect((await ask(session, planter.info.digest)).status).toBe(200);
  await expectNothing(ask(session));
}, 60_000);

test("a request with anything else in it, too long, or from another site is refused before anything is looked up", async () => {
  const { join, modelId } = await room();
  const session = await join();
  await line(session);
  const { digest } = boulder.info;
  for (const body of [{ session, digest, model: modelId }, { session }, { session, digest: "x".repeat(201) }, [], null]) expect((await send("/api/walk/shape", body)).status).toBe(400);
  expect((await send("/api/walk/shape", { session, digest }, "", "https://elsewhere.example")).status).toBe(403);
  expect((await fetch(`${base}/api/walk/shape?session=${session}&digest=${digest}`)).status).not.toBe(200);
}, 60_000);

test("one guest has only so many files on their way, a link only so many for everyone, and another link isn't held up", async () => {
  const [full, other] = [await room(), await room()];
  const sessions: string[] = [];
  for (let i = 0; i <= GUEST_FILE_READS.link.atOnce / GUEST_FILE_READS.guest.atOnce; i += 1) {
    sessions.push(await full.join());
    await line(sessions[i]!);
  }
  const elsewhere = await other.join();
  await line(elsewhere);
  const go = Promise.withResolvers<void>();
  held = go.promise;
  const going: Promise<Response>[] = [];
  for (const session of sessions.slice(0, -1)) {
    for (let i = 0; i < GUEST_FILE_READS.guest.atOnce; i += 1) going.push(ask(session));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const third = await ask(session);
    expect([third.status, third.headers.get("retry-after")]).toEqual([429, "1"]);
  }
  expect((await ask(sessions.at(-1)!)).status).toBe(429);
  const others = ask(elsewhere);
  await new Promise((resolve) => setTimeout(resolve, 100));
  go.resolve();
  expect((await others).status).toBe(200);
  for (const answer of await Promise.all(going)) {
    expect(answer.status).toBe(200);
    await answer.arrayBuffer();
  }
  // Room again, for the ones who were told to wait.
  expect((await ask(sessions.at(-1)!)).status).toBe(200);
}, 60_000);

describe("a part's 3D file from somebody's library", () => {
  /** Uploaded by the owner, and given to a part. */
  async function lamp({ digest = true, size = 1 } = {}) {
    const look = smallLook(size), here = await room();
    const upload = await fetch(`${base}/api/library/blobs`, { method: "POST", headers: { origin: base, cookie: here.host.cookie, "content-type": "model/gltf-binary" }, body: Uint8Array.from(look.bytes) });
    expect(await upload.json()).toMatchObject({ url: look.address });
    const { main } = await app.models.host(here.modelId);
    const attach = async (more: Parameters<typeof lookPart>[1] = digest ? look : { address: look.address }) => main.sequencer.submit(
      { actor: { id: here.host.id, name: "Owner", kind: "human" }, idempotencyKey: `lamp-${Math.random()}`, baseRevision: (await main.sequencer.head()).revision, command: lookPart("lamp", more) as unknown as Command }, { fileAccountId: here.host.id });
    return { ...here, look, attach, main };
  }
  const eventually = async (session: string, digest: string) => {
    for (let i = 0; i < 200 && (await ask(session, digest)).status !== 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    return ask(session, digest);
  };

  test("a guest gets it by its digest, kept nowhere, and it is gone for them once their link ended", async () => {
    const { join, end, look, attach } = await lamp();
    expect(await attach()).toMatchObject({ status: "committed" });
    const session = await join();
    await line(session);
    const got = await eventually(session, look.digest);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(look.bytes);
    // Neither the library, by any address of it, nor a stranger's session.
    expect((await fetch(base + look.address)).status).toBe(401);
    await expectNothing(ask(nobody, look.digest));
    const other = await room({ start: "blank" }), elsewhere = await other.join();
    await line(elsewhere);
    await expectNothing(ask(elsewhere, look.digest));
    await end();
    await expectNothing(ask(session, look.digest));
  }, 60_000);

  test("a colleague gets it who never uploaded it, and nobody else does", async () => {
    const { host, modelId, look, attach } = await lamp({ size: 2 });
    expect(await attach()).toMatchObject({ status: "committed" });
    const colleague = await owner(), stranger = await owner();
    const account = await app.db.userById(colleague.id);
    await shareByInvitation(base, dataDir, { owner: host.cookie, recipient: colleague.cookie, modelId, email: account!.email, role: "view" });
    const get = (cookie: string, headers: Record<string, string> = {}) => fetch(`${base}/api/models/${modelId}/mesh-files/${encodeURIComponent(look.digest)}`, { headers: { cookie, ...headers } });
    const got = await get(colleague.cookie);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(look.bytes);
    // Asked again, the page keeps what it has, and access is still checked.
    expect((await get(colleague.cookie, { "if-none-match": `"${look.digest}"` })).status).toBe(304);
    expect((await get(stranger.cookie, { "if-none-match": `"${look.digest}"` })).status).toBe(404);
  }, 60_000);

  test("without a record of the model it is nothing to a guest, whatever a part type says", async () => {
    const { join, look, attach } = await lamp({ size: 3 });
    const wrong = smallLook(4);
    // Written by a script: the digest of a file nobody gave the model.
    expect(await attach({ digest: wrong.digest, address: look.address })).toMatchObject({ status: "committed" });
    const session = await join();
    await line(session);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expectNothing(ask(session, wrong.digest));
    await expectNothing(ask(session, look.digest));
  }, 60_000);
});
