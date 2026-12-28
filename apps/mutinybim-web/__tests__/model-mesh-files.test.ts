/**
 * @jest-environment node
 *
 * An imported object's exact shape, from the hosted app: `GET /api/models/<model>/mesh-files/<digest>`.
 *
 * - Given to: whoever may open the copy of the model whose record names the file.
 * - Never given to a guest by link, or to anyone not signed in.
 * - Refused, each with the same answer: someone the model isn't shared with, a share or a sign-in that ends while the
 *   file is read, a branch they can't see, a file only that branch names, a file this model doesn't name, a file a
 *   script only wrote into a part type, and anything that isn't a digest. A wrong or oversized file is never sent.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { adoptShowcaseTemplate } from "@permitzip/bim-first-party/seed";
import { MESH_FILE_MAX_BYTES, landImport, meshFileId, meshFileOf, meshFilePartModel, meshFileRecord, type Command } from "@permitzip/bim-kernel";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { shareByInvitation } from "../__fixtures__/invitation";
import { modelMeshFiles } from "../client/mesh-files";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { hasMeshFile, MESH_FILE_READS, namedMeshFile } from "../src/model-mesh-files";
import { blankModel } from "../src/models";
import { createLocalWebStorage, type WebStorageContext } from "../src/web-storage";

/** A closed four-sided solid, `size` mm on its edges. */
const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const boulder = solid(900), planter = solid(700);

let dataDir = "", base = "";
let app: App | null = null;
/** Runs once, while the next file is being read. */
let whileReading: (() => Promise<unknown>) | null = null;
/** While set, every file being read waits for it. */
let held: Promise<void> | null = null;

beforeAll(() => {
  // A small stand-in for the Showcase: a level and the records of two files.
  const { modelId: _id, ...contents } = landImport(blankModel("sample"), [meshFileRecord(boulder.info), meshFileRecord(planter.info)]).model;
  adoptShowcaseTemplate({ contents: JSON.stringify({ ...contents, revision: 0 }), meshFiles: [[boulder.info.digest, boulder.bytes], [planter.info.digest, planter.bytes]] });
});

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-mesh-files-"));
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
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
});
afterEach(async () => {
  whileReading = null;
  held = null;
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

const post = (pathname: string, form: Record<string, string>, cookie = "") =>
  fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });

async function signUp(email: string): Promise<string> {
  const response = await post("/signup", { name: email, email, password: "correct-horse" });
  const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}
async function makeModel(cookie: string, start: "blank" | "sample"): Promise<string> {
  const id = (await post("/models", { name: "Demo", start }, cookie)).headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model id");
  return id;
}
function userId(email: string): string {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try { return String(db.prepare("SELECT id FROM users WHERE email = ?").get(email)?.id); } finally { db.close(); }
}
async function session<T>(cookie: string, email: string, modelId: string, use: (on: AgentSession) => Promise<T>): Promise<T> {
  const on = await AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId, actor: { id: userId(email), kind: "human", name: "Someone" }, timeoutMs: 8000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
  return use(on).finally(() => on.close());
}
const ask = (cookie: string, modelId: string, digest: string, { branch, etag }: { branch?: string; etag?: string } = {}) =>
  fetch(`${base}/api/models/${modelId}/mesh-files/${encodeURIComponent(digest)}${branch === undefined ? "" : `?${new URLSearchParams({ branch })}`}`, { headers: { cookie, ...(etag ? { "if-none-match": etag } : {}) } });

/** What someone with no right to the file is told, whatever the reason. */
async function expectRefused(answer: Response | Promise<Response>): Promise<void> {
  const got = await answer;
  expect({ status: got.status, etag: got.headers.get("etag"), body: await got.json() }).toEqual({ status: 404, etag: null, body: { error: expect.stringMatching(/^That file isn't here\. It may have been deleted/) } });
}

test("people the model is shared with get the exact file, and a kept one only while they still have access", async () => {
  const owner = await signUp("owner@example.com"), viewer = await signUp("viewer@example.com"), stranger = await signUp("other@example.com");
  const modelId = await makeModel(owner, "sample");
  const { digest } = boulder.info;
  await expectRefused(ask(viewer, modelId, digest));
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

  for (const cookie of [owner, viewer]) {
    const got = await ask(cookie, modelId, digest);
    expect(got.status).toBe(200);
    expect(Object.fromEntries(["cache-control", "etag", "content-type", "x-content-type-options", "content-disposition"].map((name) => [name, got.headers.get(name)]))).toEqual({
      "cache-control": "private, no-cache", etag: `"${digest}"`, "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "content-disposition": "attachment",
    });
    expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(boulder.bytes))).toBe(true);
  }
  // The browser has it already: access is checked, and the file isn't sent again.
  const again = await ask(viewer, modelId, digest, { etag: `"${digest}"` });
  expect([again.status, (await again.arrayBuffer()).byteLength]).toEqual([304, 0]);

  // Another person's model; and no sign-in at all.
  await expectRefused(ask(stranger, modelId, digest));
  await expectRefused(ask(stranger, modelId, digest, { etag: `"${digest}"` }));
  expect((await ask("", modelId, digest)).status).toBe(401);
  // A model that isn't there reads the same as one that isn't theirs.
  await expectRefused(ask(owner, "m-00000000000000000000", digest));

  // The share ends while the file is being read: held back, even from someone whose browser has it.
  whileReading = async () => expect((await post(`/models/${modelId}/share/${userId("viewer@example.com")}/delete`, {}, owner)).status).toBe(200);
  await expectRefused(ask(viewer, modelId, digest, { etag: `"${digest}"` }));
  await expectRefused(ask(viewer, modelId, digest));

  // Signing out while it is being read holds it back too.
  whileReading = async () => { const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite")); try { db.exec("DELETE FROM sessions"); } finally { db.close(); } };
  await expectRefused(ask(owner, modelId, digest));
}, 120_000);

describe("who may fetch a file", () => {
  const { digest } = boulder.info;
  /** The owner's project from the sample, a private branch of theirs, and someone it is shared with (`role`). */
  async function project(role?: "view" | "edit") {
    const owner = await signUp("owner@example.com"), other = await signUp("other@example.com");
    const modelId = await makeModel(owner, "sample");
    if (role) await shareByInvitation(base, dataDir, { owner, recipient: other, modelId, email: "other@example.com", role });
    const branch = await session(owner, "owner@example.com", modelId, async (on) => {
      const made = await on.lineageRequest({ type: "lineage_create", name: "Study", role: "private_option" });
      if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
      return made.lineage.id;
    });
    return { owner, other, modelId, branch };
  }
  const send = (pathname: string, body: unknown, cookie = "") =>
    fetch(base + pathname, { method: "POST", headers: { origin: base, cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  /** A guest let in by the owner's link: the link's key and what the guest's page holds to stay in. */
  async function guestIn(owner: string, modelId: string) {
    const link = await send(`/api/models/${modelId}/walk/copy`, {}, owner);
    expect(link.status).toBe(200);
    const { active: { key } } = await link.json() as { active: { key: string } };
    const joined = await send("/api/walk/join", { key, name: "Sam" });
    expect(joined.status).toBe(200);
    return { key, held: (await joined.json() as { session: string }).session };
  }
  /** Everything a guest holds, sent every way a request can carry it. */
  async function expectNothingFor(modelId: string, { key, held }: { key: string; held: string }) {
    const at = `${base}/api/models/${modelId}/mesh-files/${encodeURIComponent(digest)}`;
    for (const secret of [key, held]) {
      for (const [url, headers] of [
        [at, { authorization: `Bearer ${secret}` }], [at, { cookie: `mutinybim_session=${secret}` }], [at, { "sec-websocket-protocol": secret }],
        [`${at}?key=${secret}`, {}], [`${at}?session=${secret}`, {}], [`${at}?guest=${secret}`, {}],
      ] as [string, Record<string, string>][]) {
        const got = await fetch(url, { headers: { ...headers, "if-none-match": `"${digest}"` } });
        expect([got.status, got.headers.get("etag"), await got.json()]).toEqual([401, null, { error: "Sign in first." }]);
      }
    }
  }

  test("the owner: Main's files, and their own private branch's", async () => {
    const { owner, modelId, branch } = await project();
    expect((await ask(owner, modelId, digest)).status).toBe(200);
    expect((await ask(owner, modelId, digest, { branch })).status).toBe(200);
  }, 60_000);

  test("a member who can edit: Main's files, not a private branch's", async () => {
    const { other, modelId, branch } = await project("edit");
    expect((await ask(other, modelId, digest)).status).toBe(200);
    await expectRefused(ask(other, modelId, digest, { branch }));
  }, 60_000);

  test("a viewer: Main's files, not a private branch's", async () => {
    const { other, modelId, branch } = await project("view");
    expect((await ask(other, modelId, digest)).status).toBe(200);
    await expectRefused(ask(other, modelId, digest, { branch }));
  }, 60_000);

  test("a member whose access was removed: nothing, also when their browser has the file", async () => {
    const { owner, other, modelId } = await project("edit");
    expect((await ask(other, modelId, digest)).status).toBe(200);
    expect((await post(`/models/${modelId}/share/${userId("other@example.com")}/delete`, {}, owner)).status).toBe(200);
    await expectRefused(ask(other, modelId, digest));
    await expectRefused(ask(other, modelId, digest, { etag: `"${digest}"` }));
  }, 60_000);

  test("a guest by link: nothing from this address, with anything the guest holds", async () => {
    const { owner, modelId } = await project();
    await expectNothingFor(modelId, await guestIn(owner, modelId));
  }, 60_000);

  test("a guest whose link was ended: nothing", async () => {
    const { owner, modelId } = await project();
    const guest = await guestIn(owner, modelId);
    expect((await send(`/api/models/${modelId}/walk/end`, {}, owner)).status).toBe(200);
    await expectNothingFor(modelId, guest);
  }, 60_000);

  test("signed out: nothing, also with the cookie from before", async () => {
    const { owner, modelId } = await project();
    expect((await ask("", modelId, digest)).status).toBe(401);
    expect((await post("/logout", {}, owner)).status).toBeLessThan(400);
    expect((await ask(owner, modelId, digest)).status).toBe(401);
  }, 60_000);

  test("a member of another model: nothing, though their own model has the same file", async () => {
    const { other, modelId } = await project();
    const own = await makeModel(other, "sample");
    expect((await ask(other, own, digest)).status).toBe(200);
    await expectRefused(ask(other, modelId, digest));
    await expectRefused(ask(other, modelId, digest, { etag: `"${digest}"` }));
  }, 60_000);
});

test("one person can have only so many files on their way at once, and nobody else waits for them", async () => {
  const owner = await signUp("owner@example.com"), other = await signUp("other@example.com");
  const [mine, theirs] = [await makeModel(owner, "sample"), await makeModel(other, "sample")];
  const { digest } = boulder.info;
  let release = () => undefined as void;
  held = new Promise((resolve) => { release = resolve; });
  const going = Array.from({ length: MESH_FILE_READS.atOnce + 1 }, () => ask(owner, mine, digest));
  // Only the one too many is answered while the rest wait.
  const refused = await Promise.race(going);
  expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, "1"]);
  const others = ask(other, theirs, digest);
  release();
  held = null;
  expect((await others).status).toBe(200);
  expect((await Promise.all(going)).map((got) => got.status).sort()).toEqual([...Array.from({ length: MESH_FILE_READS.atOnce }, () => 200), 429]);
  await Promise.all(going.map((got) => got.then((r) => r.arrayBuffer().catch(() => null))));
  expect((await ask(owner, mine, digest)).status).toBe(200);
}, 60_000);

test("a sample's file whose bytes don't match its digest isn't taken in, even when the real one is loaded", () => {
  expect(() => adoptShowcaseTemplate({ contents: "{}", meshFiles: [[boulder.info.digest, planter.bytes]] })).toThrow(/wasn't loaded: the file doesn't match its digest/);
});

test("a digest is not enough: the open model's own record has to name the file", async () => {
  const owner = await signUp("owner@example.com");
  const sample = await makeModel(owner, "sample"), blank = await makeModel(owner, "blank");
  const { digest } = boulder.info;
  // The server has it, and this person may open the model that names it. This model doesn't.
  await expectRefused(ask(owner, blank, digest));
  await session(owner, "owner@example.com", blank, async (on) => {
    const placed = await on.edit({
      type: "place_part", partId: "p1", typeId: "t1", levelId: "level-1", position: { x: 0, y: 0 },
      partType: { familyName: "Borrowed", typeName: "Borrowed", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, model: meshFilePartModel(boulder.info) },
    } as unknown as Command, { idempotencyKey: "place-borrowed" });
    expect(placed).toMatchObject({ status: "saved" });
  });
  await expectRefused(ask(owner, blank, digest));

  // Nothing but a digest is looked up.
  expect((await ask(owner, sample, "..")).status).toBe(404);
  for (const name of ["../../../etc/passwd", "", meshFileId(digest), digest.slice(7), digest.toUpperCase(), `${digest}/`, `${digest}\0`, `sha384:${"0".repeat(96)}`]) await expectRefused(ask(owner, sample, name));
  await expectRefused(fetch(`${base}/api/models/${sample}/mesh-files/%E0%A4%A`, { headers: { cookie: owner } }));
  for (const branch of ["", "main", "../x", `${blank}`]) await expectRefused(ask(owner, sample, digest, { branch }));
  expect((await fetch(`${base}/api/models/${sample}/mesh-files/${encodeURIComponent(digest)}`, { method: "DELETE", headers: { cookie: owner, origin: base } })).status).toBe(405);
}, 120_000);

test("a branch's files are for people who can open that branch, and a deleted part's file comes back with undo", async () => {
  const email = "owner@example.com";
  const owner = await signUp(email), editor = await signUp("editor@example.com");
  const modelId = await makeModel(owner, "sample");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: "editor@example.com", role: "edit" });
  const { digest } = boulder.info;
  const branch = await session(owner, email, modelId, async (on) => {
    const made = await on.lineageRequest({ type: "lineage_create", name: "Study", role: "private_option" });
    if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
    return made.lineage.id;
  });
  let deleted = 0;
  await session(owner, email, modelId, async (on) => {
    const gone = await on.edit({ type: "delete_elements", ids: [meshFileId(digest)], policy: "refuse" }, { idempotencyKey: "delete-boulder" });
    if (gone.status !== "saved") throw new Error(JSON.stringify(gone));
    deleted = gone.revision;
  });
  // Main no longer names it. The branch does.
  for (const cookie of [owner, editor]) await expectRefused(ask(cookie, modelId, digest));
  expect((await ask(owner, modelId, digest, { branch })).status).toBe(200);
  await expectRefused(ask(editor, modelId, digest, { branch }));
  // The branch's own name is no address for a model.
  expect((await ask(owner, encodeURIComponent(`${modelId}~${branch}`), digest)).status).toBe(404);

  await session(owner, email, modelId, async (on) => {
    expect(await on.edit({ type: "undo", revision: deleted }, { idempotencyKey: "undo-delete" })).toMatchObject({ status: "saved" });
  });
  for (const cookie of [owner, editor]) expect((await ask(cookie, modelId, digest)).status).toBe(200);
}, 120_000);

test("a kept file that is wrong or too big is never sent", async () => {
  const head = landImport(blankModel("m"), [meshFileRecord(boulder.info)]).model;
  const { digest } = boulder.info;
  const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await expect(namedMeshFile("m", head, digest, async () => boulder.bytes)).resolves.toBe(boulder.bytes);
    await expect(namedMeshFile("m", head, digest, async () => planter.bytes)).resolves.toBeNull();
    await expect(namedMeshFile("m", head, digest, async () => new Uint8Array(MESH_FILE_MAX_BYTES + 1))).resolves.toBeNull();
    expect(log).toHaveBeenCalledTimes(2);
  } finally { log.mockRestore(); }
  // What isn't named isn't even looked for.
  const kept = jest.fn(async () => planter.bytes);
  await expect(namedMeshFile("m", head, planter.info.digest, kept)).resolves.toBeNull();
  await expect(namedMeshFile("m", null, digest, kept)).resolves.toBeNull();
  expect(kept).not.toHaveBeenCalled();
  expect([`"${digest}"`, `W/"${digest}"`, `"x", "${digest}"`, `"${planter.info.digest}"`, "*", undefined].map((header) => hasMeshFile(header, digest))).toEqual([true, true, true, false, false, false]);
});

test("those who ask for a file at the same moment share one read of it, for this model only", async () => {
  const head = landImport(blankModel("m"), [meshFileRecord(boulder.info)]).model;
  const { digest } = boulder.info;
  const kept = jest.fn(async (_model: string, _digest: string) => boulder.bytes);
  const got = await Promise.all([...Array.from({ length: 8 }, () => namedMeshFile("m", head, digest, kept)), namedMeshFile("other", head, digest, kept)]);
  expect(got.every((bytes) => bytes === boulder.bytes)).toBe(true);
  expect(kept.mock.calls.map(([model]) => model)).toEqual(["m", "other"]);
  // Nothing is held on to, and one that failed is read again.
  kept.mockRejectedValueOnce(new Error("offline"));
  await expect(namedMeshFile("m", head, digest, kept)).rejects.toThrow("offline");
  await expect(namedMeshFile("m", head, digest, kept)).resolves.toBe(boulder.bytes);
  expect(kept).toHaveBeenCalledTimes(4);
});

test("the editor asks for the copy that is open, and only at this model's address", async () => {
  const asked: [string, RequestInit | undefined][] = [];
  const before = { fetch: globalThis.fetch, location: Reflect.get(globalThis, "location") as unknown };
  const at = (search: string) => Object.defineProperty(globalThis, "location", { value: { search }, configurable: true });
  globalThis.fetch = (async (url: string, init?: RequestInit) => { asked.push([url, init]); return new Response(null, { status: 404 }); }) as typeof fetch;
  try {
    const signal = new AbortController().signal;
    at("?view=3d");
    await modelMeshFiles("m-1")({ digest: "sha384:ab" }, { signal });
    at("?view=3d&branch=b%261");
    await modelMeshFiles("m-1")({ digest: "../../x" });
    expect(asked).toEqual([
      ["/api/models/m-1/mesh-files/sha384%3Aab", { signal, cache: "no-cache" }],
      ["/api/models/m-1/mesh-files/..%2F..%2Fx?branch=b%261", { signal: undefined, cache: "no-cache" }],
    ]);
  } finally {
    globalThis.fetch = before.fetch;
    Object.defineProperty(globalThis, "location", { value: before.location, configurable: true });
  }
});
