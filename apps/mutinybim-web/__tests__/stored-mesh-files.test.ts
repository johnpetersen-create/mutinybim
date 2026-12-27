/**
 * @jest-environment node
 *
 * A model's own mesh files in the app: served, copied with a copy and deleted with the model, on a hosted app with
 * uploads and on a self-hosted one with only its disk. What a store itself has to do is `model-content.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { adoptShowcaseTemplate } from "@permitzip/bim-first-party/seed";
import { landImport, meshFileOf, meshFileRecord } from "@permitzip/bim-kernel";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { keepMeshFile } from "../src/model-mesh-files";
import { blankModel } from "../src/models";
import { createLocalWebStorage, type WebModels, type WebStorage, type WebStorageContext } from "../src/web-storage";
import { hostedStandIn } from "./hosted-content";

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const stone = solid(900), bench = solid(700);

/** The stand-in for the hosted database, over the app's real accounts. */
let ownerOf: (model: string) => string | null = () => null;
const { state, used, open } = hostedStandIn({ ownerOf: (model) => ownerOf(model), mayEdit: (actor, model) => ownerOf(model) === actor });

beforeEach(() => { state.rows = []; state.objects.clear(); state.quota = 10_000; state.onWrite = null; });

describe("in the app", () => {
  let dataDir = "", base = "", app: App<WebModels> | null = null, hosted = true, storage: WebStorage;
  /** Runs after a request looked for an earlier copy, before it goes on. */
  let onReceipt: (() => Promise<void>) | null = null;
  let submit: (modelId: string, name: string) => Promise<unknown>;
  const accounts = <T,>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
    try { return read(db); } finally { db.close(); }
  };
  const modelIds = () => accounts((db) => db.prepare("SELECT id FROM models").all().map((row) => String(row.id)));
  const post = (at: string, form: Record<string, string>, cookie = "") =>
    fetch(base + at, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
  const get = (at: string, cookie: string) => fetch(base + at, { headers: { cookie } });
  const fileOf = (modelId: string, digest: string, cookie: string) => get(`/api/models/${modelId}/mesh-files/${encodeURIComponent(digest)}`, cookie);
  async function signUp(email: string): Promise<string> {
    return ((await post("/signup", { name: email, email, password: "correct-horse" })).headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)![0];
  }
  async function forkForm(modelId: string, cookie: string) {
    const page = await (await get(`/models/${modelId}/fork`, cookie)).text();
    return { creation_key: page.match(/name="creation_key" value="([^"]+)"/)![1]!, source_revision: page.match(/name="source_revision" value="([^"]+)"/)![1]!, name: "The copy" };
  }
  /** Hides the log line that says what failed. */
  async function quietly<T>(work: () => Promise<T>): Promise<T> {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try { return await work(); } finally { log.mockRestore(); }
  }
  const idIn = (response: Response) => response.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];

  beforeAll(() => {
    // The sample names two files this server doesn't have, as a model with imported parts does.
    const { modelId: _id, ...contents } = landImport(blankModel("sample"), [meshFileRecord(stone.info), meshFileRecord(bench.info)]).model;
    adoptShowcaseTemplate({ contents: JSON.stringify({ ...contents, revision: 0 }), meshFiles: [] });
  });
  let cookie = "", source = "", userId = "";
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
  const options = { editor: false, storage: (context: WebStorageContext) => {
    const local = createLocalWebStorage(context, undefined, hosted ? { uploads: open() } : undefined);
    const { creator, models } = local;
    storage = { ...local, creator: {
      create: creator.create.bind(creator), fork: creator.fork.bind(creator), recover: creator.recover.bind(creator),
      template: creator.template.bind(creator), fromTemplate: creator.fromTemplate.bind(creator), cancel: creator.cancel.bind(creator),
      async forkReceipt(...args) { const found = await creator.forkReceipt(...args); await onReceipt?.(); return found; },
    } };
    submit = async (modelId, name) => (await models.host(modelId)).main.sequencer.submit({ idempotencyKey: name, baseRevision: 0,
      actor: { kind: "human", id: userId, name: "Owner" }, command: { type: "create_level", levelId: name, name, elevationMm: 9000 } });
    return storage;
  } };
  /** Starts the app on this folder, at an address of its own. */
  async function start() {
    const probe = createApp(config(0), options);
    await probe.listen();
    const { port } = probe.server.address() as AddressInfo;
    await probe.close();
    app = createApp(config(port), options);
    await app.listen();
    base = `http://127.0.0.1:${port}`;
  }
  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-stored-mesh-"));
    await start();
    ownerOf = (model) => accounts((db) => (db.prepare("SELECT owner_id FROM models WHERE id = ?").get(model)?.owner_id as string | undefined) ?? null);
    cookie = await signUp("owner@example.com");
    source = idIn(await post("/models", { name: "Demo", start: "sample" }, cookie))!;
    userId = ownerOf(source)!;
    for (const file of [stone, bench]) expect(await keepMeshFile(storage.content!, userId, source, file.info.digest, file.bytes)).toBe("kept");
  });
  afterEach(async () => {
    await app?.close();
    app = null;
    await rm(dataDir, { recursive: true, force: true });
  });

  test("a stored file is served to the model's owner and not to someone else, and is gone with the model", async () => {
    const got = await fileOf(source, stone.info.digest, cookie);
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(stone.bytes))).toBe(true);
    expect((await fileOf(source, stone.info.digest, await signUp("other@example.com"))).status).toBe(404);
    expect((await get(`/api/models/${source}/uploads/${state.rows[0]!.id}`, cookie)).status).toBe(404);
    expect((await post(`/models/${source}/delete`, {}, cookie)).status).toBe(303);
    expect((await fileOf(source, stone.info.digest, cookie)).status).toBe(404);
  }, 60_000);

  test("an independent copy has its own files, counted again, and they outlive the original", async () => {
    const form = await forkForm(source, cookie);
    const copy = idIn(await post(`/models/${source}/fork`, form, cookie))!;
    expect(copy).not.toBe(source);
    expect(state.rows.map((row) => row.model_id).sort()).toEqual([source, source, copy, copy].sort());
    expect(used(userId, true)).toBe(2 * (stone.bytes.length + bench.bytes.length));
    // The same form again: the same copy, nothing stored twice.
    expect(idIn(await post(`/models/${source}/fork`, form, cookie))).toBe(copy);
    expect(state.rows).toHaveLength(4);
    await post(`/models/${source}/delete`, {}, cookie);
    for (const { info } of [stone, bench]) expect((await fileOf(copy, info.digest, cookie)).status).toBe(200);
  }, 60_000);

  test("files that don't fit: no copy is made, and the page says why", async () => {
    state.quota = 2 * (stone.bytes.length + bench.bytes.length) - 1;
    const answer = await post(`/models/${source}/fork`, await forkForm(source, cookie), cookie);
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("fit in your storage, so no copy was made");
    expect(modelIds()).toEqual([source]);
    expect(state.rows).toHaveLength(2);
  }, 60_000);

  test("a copy whose files can't all be stored stays, says so, and the same form finishes it", async () => {
    let writes = 0;
    state.onWrite = (bytes) => ++writes === 2 ? null : bytes;
    const form = await forkForm(source, cookie);
    const answer = await quietly(() => post(`/models/${source}/fork`, form, cookie));
    expect(answer.status).toBe(503);
    expect(await answer.text()).toContain("The copy is in My models");
    const copy = modelIds().find((id) => id !== source)!;
    expect((await get(`/models/${copy}/files`, cookie)).status).toBe(200);
    // Again, while it still can't: still there.
    state.onWrite = () => null;
    expect((await quietly(() => post(`/models/${source}/fork`, form, cookie))).status).toBe(503);
    state.onWrite = null;
    expect(idIn(await post(`/models/${source}/fork`, form, cookie))).toBe(copy);
    for (const { info } of [stone, bench]) expect((await fileOf(copy, info.digest, cookie)).status).toBe(200);
    expect(modelIds()).toHaveLength(2);
  }, 60_000);

  test("room that runs out while a copy's files are stored: the copy stays and the page says to free some", async () => {
    const form = await forkForm(source, cookie);
    state.onWrite = (bytes) => { state.quota = 0; return bytes; };
    const answer = await post(`/models/${source}/fork`, form, cookie);
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("Free some storage first");
    expect(modelIds()).toHaveLength(2);
  }, 60_000);

  test("two requests with one form: when the second fails, the copy the first one opened keeps its files", async () => {
    const form = await forkForm(source, cookie);
    let release = () => {}, arrived = () => {};
    const waiting = new Promise<void>((resolve) => { arrived = resolve; });
    onReceipt = () => { onReceipt = null; arrived(); return new Promise<void>((resolve) => { release = resolve; }); };
    const second = post(`/models/${source}/fork`, form, cookie);
    await waiting;
    const copy = idIn(await post(`/models/${source}/fork`, form, cookie))!;
    const read = jest.spyOn(storage.content!, "read").mockRejectedValue(new Error("the store is down"));
    let answer: Response;
    try { answer = await quietly(() => { release(); return second; }); } finally { read.mockRestore(); }
    expect(answer.status).toBe(503);
    expect(modelIds().sort()).toEqual([source, copy].sort());
    expect((await get(`/models/${copy}/files`, cookie)).status).toBe(200);
    for (const { info } of [stone, bench]) expect((await fileOf(copy, info.digest, cookie)).status).toBe(200);
  }, 60_000);

  test("an edit that lands just after the last look at a copy whose files failed is kept", async () => {
    let copy = "", edited = false;
    const edit = async () => { edited = true; await submit(copy, "upper"); };
    const { models } = storage, head = models.head.bind(models);
    state.onWrite = () => null;
    const looks = jest.spyOn(models, "head").mockImplementation(async (id) => {
      const seen = await head(id);
      // The first look at the copy is for the files it needs. Any later one could only be to decide what to do with it.
      if (id !== source && copy && !edited) await edit();
      if (id !== source) copy = id;
      return seen;
    });
    try { expect((await quietly(async () => post(`/models/${source}/fork`, await forkForm(source, cookie), cookie))).status).toBe(503); } finally { looks.mockRestore(); }
    if (!edited) await edit();
    expect(modelIds().sort()).toEqual([source, copy].sort());
    expect((await models.head(copy)).elements.upper).toMatchObject({ name: "upper" });
  }, 60_000);

  test("a template made from a model, and a model made from the template, each have their own files", async () => {
    const template = idIn(await post("/models/templates", { name: "Ours", from: source, keeps: "everything", creation_key: randomUUID() }, cookie))!;
    const made = idIn(await post("/models", { name: "Made", start: `template:${template}`, creation_key: randomUUID() }, cookie))!;
    for (const id of [source, template]) await post(`/models/${id}/delete`, {}, cookie);
    for (const { info } of [stone, bench]) expect((await fileOf(made, info.digest, cookie)).status).toBe(200);
  }, 60_000);

  test("a copy interrupted before it had all its files is finished by the same form", async () => {
    const form = await forkForm(source, cookie);
    const copy = idIn(await post(`/models/${source}/fork`, form, cookie))!;
    // As if the server had stopped before the copy had its second file.
    state.rows = state.rows.filter((row) => row.model_id !== copy || row.content_digest !== bench.info.digest);
    state.onWrite = () => null;
    expect((await quietly(() => post(`/models/${source}/fork`, form, cookie))).status).toBe(503);
    expect(modelIds().sort()).toEqual([source, copy].sort());
    state.onWrite = null;
    expect(idIn(await post(`/models/${source}/fork`, form, cookie))).toBe(copy);
    expect((await fileOf(copy, bench.info.digest, cookie)).status).toBe(200);
  }, 60_000);

  describe("on a server with only its own disk", () => {
    beforeAll(() => { hosted = false; });
    afterAll(() => { hosted = true; });
    const kept = async () => (await readdir(path.join(dataDir, "assistant-files", "model-content"), { recursive: true, withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isFile()).map((entry) => path.basename(entry.parentPath));

    test("a stored file is served to who may open the model, a copy has its own, and each goes with its model", async () => {
      const got = await fileOf(source, stone.info.digest, cookie);
      expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(stone.bytes))).toBe(true);
      const other = await signUp("other@example.com");
      expect((await fileOf(source, stone.info.digest, other)).status).toBe(404);
      const copy = idIn(await post(`/models/${source}/fork`, await forkForm(source, cookie), cookie))!;
      expect((await kept()).sort()).toEqual([source, source, copy, copy].sort());
      expect((await post(`/models/${source}/delete`, {}, cookie)).status).toBe(303);
      expect(await kept()).toEqual([copy, copy]);
      expect((await fileOf(source, stone.info.digest, cookie)).status).toBe(404);
      expect((await fileOf(copy, stone.info.digest, cookie)).status).toBe(200);
      expect(state.rows).toEqual([]);
    }, 60_000);

    test("no room on the server: no copy is made, and the page doesn't point at an account's storage", async () => {
      jest.spyOn(storage.content!, "hasRoom").mockResolvedValue(false);
      const answer = await post(`/models/${source}/fork`, await forkForm(source, cookie), cookie);
      expect(answer.status).toBe(409);
      expect(await answer.text()).toContain("This server has no room for the imported shapes");
      expect(modelIds()).toEqual([source]);
    }, 60_000);

    test("after uploads are turned on, what is on the disk is still served, and still goes with its model", async () => {
      await app!.close();
      hosted = true;
      try {
        await start();
        expect((await fileOf(source, stone.info.digest, cookie)).status).toBe(200);
        await post(`/models/${source}/delete`, {}, cookie);
        expect(await kept()).toEqual([]);
      } finally { hosted = false; }
    }, 60_000);
  });
});
