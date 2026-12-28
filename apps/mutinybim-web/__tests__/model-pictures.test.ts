/**
 * @jest-environment node
 *
 * The one small picture kept for each model: drawn after its edits pause and
 * never during a save, replaced only by a newer one, deleted with the model,
 * and served to exactly the people who can open the model.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { openDb } from "../src/db";
import { ModelPictures, type DrawModelPicture } from "../src/model-pictures";
import { createLocalWebStorage } from "../src/web-storage";

let dir = "";
let app: App | null = null;
let error: jest.SpyInstance;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "bim-pictures-"));
  error = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await app?.close();
  app = null;
  jest.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const ID = "m-picture-1";
const text = async (pictures: ModelPictures) => (await pictures.read(ID))?.png.toString() ?? null;
/** The model's saved file is replaced, as a save does it. */
const save = async () => {
  await writeFile(path.join(dir, `${ID}.tmp`), "");
  await rename(path.join(dir, `${ID}.tmp`), path.join(dir, `${ID}.json`));
  // A picture begun in the same millisecond counts as older, and is drawn once more.
  await pause(5);
};
/** What is on disk. Reading it, unlike asking for the picture, never causes a drawing. */
const kept = (modelId = ID) => readFile(path.join(dir, "model-pictures", `${modelId}.png`), "utf8").catch(() => null);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await what()) return;
    await pause(5);
  }
  throw new Error("it never happened");
}

describe("drawing and keeping a picture", () => {
  const draws: string[] = [];
  /** Main's revision in the saved file. */
  let revision = 0;
  const drawRevision: DrawModelPicture = async () => {
    const drawn = `rev ${revision}`;
    draws.push(drawn);
    return Buffer.from(drawn);
  };
  const made: ModelPictures[] = [];
  const make = (draw = drawRevision, times = { quietMs: 20, longestMs: 5_000, restMs: 60_000 }) => {
    const pictures = new ModelPictures(path.join(dir, "model-pictures"), (id) => ({ file: path.join(dir, `${id}.json`), inside: [] }), draw, times);
    made.push(pictures);
    return pictures;
  };
  beforeEach(async () => {
    draws.length = 0;
    revision = 1;
    await save();
  });
  afterEach(() => Promise.all(made.splice(0).map((pictures) => pictures.close())));

  it("draws a burst of edits once, after the last of them, with nobody asking", async () => {
    const pictures = make();
    for (revision = 1; revision < 8; revision++) pictures.changed(ID);
    expect(draws).toEqual([]);
    await until(async () => await kept() === "rev 8");
    await pause(60);
    expect(draws).toEqual(["rev 8"]);
    expect(await readdir(path.join(dir, "model-pictures"))).toEqual([`${ID}.png`]);
  });

  it("doesn't wait forever for edits that never pause", async () => {
    const pictures = make(drawRevision, { quietMs: 10_000, longestMs: 40, restMs: 0 });
    const editing = setInterval(() => pictures.changed(ID), 5);
    try { await until(() => draws.length > 0); }
    finally { clearInterval(editing); }
  });

  it("draws again after an edit that came in while it was drawing", async () => {
    let finish = () => {};
    const slow: DrawModelPicture = async (saved, signal) => {
      const drawn = await drawRevision(saved, signal);
      if (draws.length === 1) await new Promise<void>((resolve) => { finish = resolve; });
      return drawn;
    };
    const pictures = make(slow);
    pictures.changed(ID);
    await until(() => draws.length === 1);
    revision = 2;
    pictures.changed(ID);
    // Its time comes before the first drawing is done.
    await pause(60);
    finish();
    await until(async () => await kept() === "rev 2");
    expect(draws).toEqual(["rev 1", "rev 2"]);
  });

  it("waits for a pause again when a model is edited while others are drawn before it", async () => {
    let finish = () => {};
    const started = new Map<string, number>();
    const pictures = make(async ({ file }) => {
      const model = path.basename(file, ".json");
      started.set(model, Date.now());
      if (model === "m-first") await new Promise<void>((resolve) => { finish = resolve; });
      return Buffer.from(file);
    }, { quietMs: 150, longestMs: 60_000, restMs: 60_000 });
    expect(await pictures.read("m-first")).toBeNull();
    pictures.changed(ID);
    await pause(200);
    // Its pause is over and it waits its turn. Now it is edited again.
    expect([...started.keys()]).toEqual(["m-first"]);
    const edited = Date.now();
    pictures.changed(ID);
    finish();
    await until(() => started.has(ID));
    expect((started.get(ID) ?? 0) - edited).toBeGreaterThanOrEqual(149);
  });

  it("keeps a model's place in line however often it is asked for", async () => {
    const order: string[] = [];
    let finish = () => {};
    const pictures = make(async ({ file }) => {
      order.push(path.basename(file, ".json"));
      if (order.length === 1) await new Promise<void>((resolve) => { finish = resolve; });
      return Buffer.from("drawn");
    });
    for (const id of ["m-first", "m-second", "m-third"]) {
      await pictures.read(id);
      await pause(5);
      await pictures.read("m-second");
    }
    finish();
    await until(() => order.length === 3);
    expect(order).toEqual(["m-first", "m-second", "m-third"]);
  });

  it("draws a model that has none, or an old one, when somebody asks", async () => {
    const first = make();
    expect(await text(first)).toBeNull();
    await until(async () => await kept() === "rev 1");
    await first.close();
    // Saved, then the server stopped before the picture was drawn.
    revision = 2;
    await save();
    const restarted = make();
    expect(await text(restarted)).toBe("rev 1");
    await until(async () => await kept() === "rev 2");
    // One newer than the last save is left alone.
    expect(await text(restarted)).toBe("rev 2");
    await pause(40);
    expect(draws).toEqual(["rev 1", "rev 2"]);
  });

  it("refreshes a picture dated exactly at the last save after a restart", async () => {
    const first = make();
    expect(await text(first)).toBeNull();
    await until(async () => await kept() === "rev 1");
    await first.close();
    revision = 2;
    await save();
    const restarted = make();
    // Simulate a tie without relying on the filesystem's clock resolution.
    const fs = jest.requireActual<typeof import("node:fs/promises")>("node:fs/promises");
    const saved = await fs.stat(path.join(dir, `${ID}.json`));
    const png = await fs.stat(path.join(dir, "model-pictures", `${ID}.png`));
    const stamp = jest.spyOn(fs, "stat").mockResolvedValueOnce(Object.assign(png, { mtimeMs: saved.ctimeMs }));
    try {
      expect(await text(restarted)).toBe("rev 1");
      expect(stamp.mock.calls[0]?.[0]).toBe(path.join(dir, "model-pictures", `${ID}.png`));
    } finally { stamp.mockRestore(); }
    await until(async () => await kept() === "rev 2");
  });

  it("keeps the last picture when drawing fails, and leaves the model alone for a while", async () => {
    let broken = false;
    let tries = 0;
    const pictures = make(async (saved, signal) => {
      if (broken) { tries++; throw new Error("ran past 30 s"); }
      return drawRevision(saved, signal);
    });
    pictures.changed(ID);
    await until(async () => await kept() === "rev 1");
    broken = true;
    revision = 2;
    await save();
    pictures.changed(ID);
    await until(() => error.mock.calls.length > 0);
    // Neither asking for it nor another edit brings the next try forward.
    expect(await text(pictures)).toBe("rev 1");
    pictures.changed(ID);
    await pause(80);
    expect(await text(pictures)).toBe("rev 1");
    expect(tries).toBe(1);
  });

  it("tries once when a model with no picture is asked for while its edit waits", async () => {
    let tries = 0;
    let fail = () => {};
    const pictures = make(async () => {
      tries++;
      await new Promise<void>((resolve) => { fail = resolve; });
      throw new Error("ran past 30 s");
    });
    pictures.changed(ID);
    expect(await text(pictures)).toBeNull();
    pictures.changed(ID);
    await pause(60);
    fail();
    await until(() => error.mock.calls.length > 0);
    for (let i = 0; i < 5; i++) {
      await text(pictures);
      await pause(15);
    }
    expect(tries).toBe(1);
  });

  /** Draws until it is stopped, then answers all the same. */
  const untilStopped = (onStart: () => void): DrawModelPicture => async (saved, signal) => {
    onStart();
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    return drawRevision(saved, signal);
  };

  it.each(["remove", "close"] as const)("keeps nothing of a drawing that %s stopped", async (stop) => {
    let started = false;
    const pictures = make(untilStopped(() => { started = true; }));
    pictures.changed(ID);
    await until(() => started);
    await pictures[stop](ID);
    expect(await readdir(path.join(dir, "model-pictures"))).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("who gets a picture", () => {
  let base = "";
  const PNG = Buffer.from("a small picture");
  const get = (pathname: string, cookie = "", headers: Record<string, string> = {}) => fetch(`${base}${pathname}`, { redirect: "manual", headers: { cookie, ...headers } });
  const post = (pathname: string, form: Record<string, string>, cookie = "") =>
    fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });

  async function start(): Promise<void> {
    const config: WebConfig = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir: dir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false };
    const probe = createApp(config, { editor: false });
    await probe.listen();
    const { port } = probe.server.address() as AddressInfo;
    await probe.close();
    base = `http://127.0.0.1:${port}`;
    app = createApp({ ...config, port, origin: base }, {
      editor: false,
      storage: (context) => createLocalWebStorage(context, undefined, undefined, undefined, async () => PNG),
    });
    await app.listen();
  }

  async function signUp(name: string): Promise<{ readonly cookie: string; readonly id: string; readonly email: string }> {
    const email = `${name}@example.test`;
    const response = await post("/signup", { name, email, password: "correct-horse" });
    const cookie = /mutinybim_session=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0] ?? "";
    const raw = new DatabaseSync(path.join(dir, "accounts.sqlite"));
    try {
      raw.prepare("UPDATE users SET email_confirmed_at = ? WHERE email = ?").run(new Date().toISOString(), email);
      return { cookie, email, id: String(raw.prepare("SELECT id FROM users WHERE email = ?").get(email)?.id) };
    } finally { raw.close(); }
  }

  it("is served to everyone who can open the model, and to nobody else", async () => {
    await start();
    const [owner, viewer, stranger] = [await signUp("owner"), await signUp("viewer"), await signUp("stranger")];
    const made = await post("/models", { name: "Sample Warehouse", start: "blank" }, owner.cookie);
    const model = /\/m\/([a-z0-9-]+)/.exec(made.headers.get("location") ?? "")?.[1] ?? "";
    const picture = `/models/${model}/picture`;
    /** The model page and the picture always agree. */
    const opens = async (cookie: string, headers: Record<string, string> = {}) => {
      const [page, image] = await Promise.all([get(`/models/${model}/files`, cookie), get(picture, cookie, headers)]);
      expect(image.status === 200 || image.status === 304).toBe(page.status === 200);
      return image;
    };

    // None yet: the first person to ask has it drawn.
    const none = await get(picture, owner.cookie);
    expect([none.status, none.headers.get("retry-after"), none.headers.get("cache-control")]).toEqual([404, "5", "no-store"]);
    await until(async () => (await get(picture, owner.cookie)).status === 200);
    const image = await opens(owner.cookie);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("private, no-cache");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG);
    const etag = image.headers.get("etag") ?? "";
    expect((await opens(owner.cookie, { "if-none-match": etag })).status).toBe(304);

    expect((await get(picture)).status).toBe(303);
    const missing = await get("/models/m-00000000000000000000/picture", stranger.cookie);
    const refused = await opens(stranger.cookie, { "if-none-match": etag });
    expect([refused.status, await refused.text()]).toEqual([404, await missing.text()]);

    // Invited, but not accepted yet; then accepted, view only.
    const db = openDb(path.join(dir, "accounts.sqlite"));
    try {
      await post(`/models/${model}/share`, { email: viewer.email, role: "view" }, owner.cookie);
      expect((await opens(viewer.cookie)).status).toBe(404);
      const [invitation] = await db.invitations.inbox(viewer.email);
      await post(`/invitations/${invitation?.id}/accept`, {}, viewer.cookie);
      expect((await opens(viewer.cookie)).status).toBe(200);

      // Ownership moves and the sender keeps nothing.
      const offer = randomUUID();
      await db.transfers.offer(offer, model, owner.id, viewer.id, "none");
      await db.transfers.respond(offer, viewer.id, "accept", 5);
      expect((await opens(viewer.cookie)).status).toBe(200);
      expect((await opens(owner.cookie, { "if-none-match": etag })).status).toBe(404);

      // Shared back, then removed.
      await db.share({ modelId: model, userId: owner.id, invitedBy: viewer.id, role: "edit" });
      expect((await opens(owner.cookie)).status).toBe(200);
      await db.unshare(model, owner.id, viewer.id);
      expect((await opens(owner.cookie, { "if-none-match": etag })).status).toBe(404);

      // Shared with a team the first owner is in, then taken back from the team.
      const raw = new DatabaseSync(path.join(dir, "accounts.sqlite"));
      try {
        const now = new Date().toISOString();
        raw.prepare("INSERT INTO teams (id, name, owner_id, created_at) VALUES ('crew', 'Crew', ?, ?)").run(viewer.id, now);
        raw.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ('crew', ?, 'member', ?)").run(owner.id, now);
        raw.prepare("INSERT INTO team_shares (model_id, team_id, role, created_at) VALUES (?, 'crew', 'view', ?)").run(model, now);
        expect((await opens(owner.cookie)).status).toBe(200);
        raw.prepare("DELETE FROM team_shares WHERE team_id = 'crew'").run();
        expect((await opens(owner.cookie, { "if-none-match": etag })).status).toBe(404);
      } finally { raw.close(); }
    } finally { await db.close(); }

    const file = path.join(dir, "model-pictures", `${model}.png`);
    expect(await readFile(file)).toEqual(PNG);
    await post(`/models/${model}/delete`, {}, viewer.cookie);
    expect((await opens(viewer.cookie)).status).toBe(404);
    expect(existsSync(file)).toBe(false);
  });

  it("still confirms deletion when picture cleanup fails", async () => {
    await start();
    const owner = await signUp("owner");
    const made = await post("/models", { name: "Warehouse", start: "blank" }, owner.cookie);
    const model = /\/m\/([a-z0-9-]+)/.exec(made.headers.get("location") ?? "")?.[1] ?? "";
    const picture = `/models/${model}/picture`;
    await until(async () => (await get(picture, owner.cookie)).status === 200);
    const fault = Object.assign(new Error("permission denied"), { code: "EACCES" });
    jest.spyOn(ModelPictures.prototype, "remove").mockRejectedValueOnce(fault);
    const response = await post(`/models/${model}/delete`, {}, owner.cookie);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/models?deleted=Warehouse");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("model picture"), { modelId: model, code: "EACCES" });
    expect(await kept(model)).toBe(PNG.toString());
    expect((await get(picture, owner.cookie)).status).toBe(404);
    expect((await get(`/models/${model}/files`, owner.cookie)).status).toBe(404);
  });

  it("is due after a model is made, forked or saved", async () => {
    const changed = jest.spyOn(ModelPictures.prototype, "changed");
    const db = openDb(path.join(dir, "accounts.sqlite"));
    await db.createUser({ id: "bea", email: "bea@example.test", displayName: "Bea", passwordHash: null });
    const config: WebConfig = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir: dir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false };
    const storage = createLocalWebStorage({ config, db });
    try {
      const made = await storage.creator.create("bea", randomUUID(), "Plant", "blank", 5);
      if (typeof made === "string") throw new Error(made);
      expect(changed.mock.calls).toEqual([[made.model_id]]);
      const fork = await storage.creator.fork("bea", randomUUID(), "Copy", await storage.models.head(made.model_id), 5);
      if (typeof fork === "string") throw new Error(fork);
      expect(changed.mock.calls).toEqual([[made.model_id], [fork.model_id]]);
      await storage.models.saveNow(made.model_id);
      expect(changed.mock.calls).toEqual([[made.model_id], [fork.model_id], [made.model_id]]);
    } finally {
      await storage.close();
      await db.close();
    }
  });
});
