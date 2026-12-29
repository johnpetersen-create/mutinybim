/** @jest-environment node */
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalJson, independentFork } from "@permitzip/bim-kernel";
import { openDb, type ModelCreation, type WebStore } from "../src/db";
import { ModelCreator } from "../src/model-creation";
import { ModelStore, starterModel } from "../src/models";

let dir: string;
let db: WebStore;
let creator: ModelCreator;
let row: ModelCreation;
let bytes: string;
let stage: string;
let target: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "bim-create-"));
  db = openDb(path.join(dir, "accounts.sqlite"));
  await db.createUser({ id: "bea", email: "bea@example.test", displayName: "Bea", passwordHash: null });
  creator = new ModelCreator(db, dir);
  const id = "m-00112233445566778899";
  bytes = canonicalJson(starterModel(id, "blank"));
  row = { owner_id: "bea", creation_key: randomUUID(), model_id: id, name: "Plant", starter: "blank",
    starter_hash: createHash("sha256").update(bytes).digest("hex"), state: "reserved" };
  await db.reserveCreation(row, 1);
  await mkdir(path.join(dir, ".creating"));
  stage = path.join(dir, ".creating", id + ".stage");
  target = path.join(dir, id + ".json");
});

afterEach(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

test.each(["partial stage", "published file"])("a fresh store resumes a %s exactly once", async (phase) => {
  await writeFile(stage, phase === "published file" ? bytes : bytes.slice(0, 15));
  if (phase === "published file") await link(stage, target);
  expect(await db.modelsOf("bea")).toHaveLength(0);
  await db.close();
  db = openDb(path.join(dir, "accounts.sqlite"));
  const restarted = new ModelCreator(db, dir);
  await restarted.recover("bea");
  await restarted.recover("bea");
  expect((await db.modelsOf("bea")).map((m) => m.id)).toEqual([row.model_id]);
  expect((await new ModelStore(dir).head(row.model_id)).modelId).toBe(row.model_id);
  expect(await db.pendingCreations("bea")).toEqual([]);
});

test("opening My models after reservation cannot abandon a live template copy", async () => {
  await creator.cancel("bea", row.creation_key);
  const otherDb = openDb(path.join(dir, "accounts.sqlite"));
  const reader = new ModelCreator(otherDb, dir);
  const key = randomUUID();
  const source = starterModel("template-source", "blank");
  let seen: ModelCreation | null = null;
  const writer = new ModelCreator({
    ...db,
    async reserveCreation(input, limit) {
      const reserved = await db.reserveCreation(input, limit);
      // Another request can see the committed reservation before the caller gets its reply.
      await reader.recover("bea");
      seen = await otherDb.creationByKey("bea", key);
      return reserved;
    },
  }, dir);
  try {
    const copy = () => writer.fromTemplate("bea", key, "Template copy", source, 1);
    const result = await copy();
    expect(seen).toMatchObject({ state: "reserved" });
    expect(result).toMatchObject({ state: "ready" });
    if (typeof result === "string") throw new Error(result);
    expect(await copy()).toEqual(result);
    expect((await db.modelsOf("bea")).map((m) => m.id)).toEqual([result.model_id]);
    expect(await readFile(path.join(dir, result.model_id + ".json"), "utf8")).toBe(canonicalJson(independentFork(source, result.model_id)));
  } finally {
    await otherDb.close();
  }
});

test("declined creation requests leave no private lock files", async () => {
  const folder = path.join(dir, ".creating");
  const before = await readdir(folder);
  expect(await creator.create("bea", randomUUID(), "Over quota", "blank", 1)).toBe("quota");
  expect(await readdir(folder)).toEqual(before);
});

test("receipts from before templates survive the upgrade, and template copies are then accepted", async () => {
  await db.close();
  const file = path.join(dir, "accounts.sqlite");
  const old = new DatabaseSync(file);
  const { user_version: version } = old.prepare("PRAGMA user_version").get() ?? {};
  old.exec(`CREATE TABLE before_templates (owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, creation_key TEXT NOT NULL,
      model_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, starter TEXT NOT NULL CHECK (starter IN ('blank', 'sample')), starter_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'ready', 'abandoned')), PRIMARY KEY (owner_id, creation_key));
    INSERT INTO before_templates SELECT owner_id, creation_key, model_id, name, starter, starter_hash, state FROM model_creations;
    DROP TABLE model_creations;
    ALTER TABLE before_templates RENAME TO model_creations;
    PRAGMA user_version = ${Number(version) - 1};`);
  old.close();
  db = openDb(file);
  expect(await db.creationByKey("bea", row.creation_key)).toEqual(row);
  const copy = { ...row, creation_key: randomUUID(), model_id: "m-99887766554433221100", starter: "template:m-1" } as const;
  expect(await db.reserveCreation(copy, 2)).toEqual(copy);
});

test("recovery leaves equal historical bytes with a different inode in place", async () => {
  await writeFile(stage, bytes);
  await writeFile(target, bytes);
  const original = await stat(target, { bigint: true });
  await creator.recover("bea");
  expect(await db.creationByKey("bea", row.creation_key)).toMatchObject({ state: "abandoned" });
  expect(await db.modelsOf("bea")).toHaveLength(0);
  expect((await stat(target, { bigint: true })).ino).toBe(original.ino);
  expect(await readFile(target, "utf8")).toBe(bytes);
});

test("a saved creation receipt is available while another worker finishes cleanup", async () => {
  await writeFile(stage, bytes);
  await link(stage, target);
  const receipt = await db.finishCreation("bea", row.creation_key, "ready");
  const held = new DatabaseSync(path.join(dir, ".creating", row.model_id + ".lock"));
  try {
    held.exec("BEGIN IMMEDIATE");
    expect(await creator.create("bea", row.creation_key, "Plant", "blank", 1)).toEqual(receipt);
  } finally {
    held.close();
  }
  expect(await creator.create("bea", row.creation_key, "Plant", "blank", 1)).toEqual(receipt);
  await expect(stat(stage)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(target, "utf8")).toBe(bytes);
});

test("a live reservation holds its slot, survives a second writer, and can be cancelled", async () => {
  const held = new DatabaseSync(path.join(dir, ".creating", row.model_id + ".lock"));
  try {
    held.exec("BEGIN IMMEDIATE");
    await writeFile(stage, "still writing");
    await creator.recover("bea");
    expect(await creator.cancel("bea", row.creation_key)).toBe("busy");
    expect(await readFile(stage, "utf8")).toBe("still writing");
    expect(await creator.create("bea", randomUUID(), "Plant", "blank", 1)).toBe("quota");
  } finally {
    held.close();
  }
  expect(await creator.cancel("bea", row.creation_key)).toMatchObject({ state: "abandoned" });
  expect(await creator.create("bea", row.creation_key, "Plant", "blank", 1)).toMatchObject({ state: "abandoned" });
  expect(await creator.create("bea", randomUUID(), "Plant", "blank", 1)).toMatchObject({ state: "ready" });
});

test.each(["stage", "publication"])("a failed %s flush keeps the reservation recoverable", async (phase) => {
  const fs = jest.requireActual<typeof import("node:fs/promises")>("node:fs/promises");
  const openFile = fs.open;
  const fault = Object.assign(new Error("flush failed"), { code: "EPERM" });
  const flushPath = phase === "stage" ? stage : process.platform === "win32" ? target : dir;
  const intercepted = jest.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    const handle = await openFile(file, flags, mode);
    if (file === flushPath) jest.spyOn(handle, "sync").mockRejectedValue(fault);
    return handle;
  });
  try {
    await expect(creator.create("bea", row.creation_key, row.name, "blank", 1)).rejects.toBe(fault);
  } finally {
    intercepted.mockRestore();
  }
  expect(await db.modelsOf("bea")).toHaveLength(0);
  expect(await db.pendingCreations("bea")).toEqual([row]);
  expect(await readFile(stage, "utf8")).toBe(bytes);
  if (phase === "stage") await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  else expect((await stat(target, { bigint: true })).ino).toBe((await stat(stage, { bigint: true })).ino);

  await new ModelCreator(db, dir).recover("bea");
  expect(await db.pendingCreations("bea")).toEqual([]);
  expect(await readFile(target, "utf8")).toBe(bytes);
  expect((await db.modelsOf("bea")).map((model) => model.id)).toEqual([row.model_id]);
});
