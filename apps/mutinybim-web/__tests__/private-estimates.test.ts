/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";

const empty = { revision: "0", book: null };
const book = { rates: [{ typeId: "example-beam", amount: 123 }] };

test("only the right person, model and branch can see a saved estimate, including after restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "private-estimate-"));
  const file = join(dir, "test.sqlite");
  const db = openDb(file);
  try {
    for (const id of ["a", "b"]) await db.createUser({ id, email: id + "@example.test", displayName: id, passwordHash: null });
    for (const id of ["x", "y"]) await db.createModel({ id, ownerId: "a", name: id });
    await db.share({ modelId: "x", userId: "b", invitedBy: "a", role: "edit" });
    const first = await db.privateEstimates.replace("b", "x", "main", "0", book);
    if (!first) throw new Error("A first save should succeed.");
    const second = openDb(file);
    try {
      const store = second.privateEstimates;
      expect(await store.read("b", "x", "main")).toEqual({ ...first, book });
      expect(await store.read("a", "x", "main")).toEqual(empty);
      expect(await store.read("b", "y", "main")).toEqual(empty);
      expect(await store.read("b", "x", "alternate")).toEqual(empty);
      await expect(store.read("b", "x", "~bad")).rejects.toThrow("branch");
      await expect(store.replace("b", "x", "", "0", null)).rejects.toThrow("branch");
      expect(await store.read("b", "x", "main", first.revision)).toEqual({ ...first, book: null });
      expect(await store.replace("b", "x", "main", "0", null)).toBeNull();
      expect(await store.replace("b", "x", "alternate", first.revision, book)).toBeNull();
      const clear = await store.replace("b", "x", "main", first.revision, null);
      if (!clear) throw new Error("Clearing should advance the revision.");
      expect(clear).not.toEqual(first);
      expect(await db.privateEstimates.replace("b", "x", "main", first.revision, book)).toBeNull();
      expect(await db.privateEstimates.replace("b", "x", "main", "0", book)).toBeNull();
      expect(await db.privateEstimates.read("b", "x", "main")).toEqual({ ...clear, book: null });
      expect(await store.replace("b", "x", "main", clear.revision, book)).not.toBeNull();
      await store.replace("a", "x", "alternate", "0", book);
      const raw = new DatabaseSync(file);
      try {
        raw.exec("PRAGMA foreign_keys = ON; DELETE FROM users WHERE id = 'b'");
      } finally {
        raw.close();
      }
      expect(await store.read("b", "x", "main")).toEqual(empty);
      expect((await store.read("a", "x", "alternate")).book).toEqual(book);
      expect(await db.deleteModel("x", "a")).toBe(true);
      expect(await store.read("a", "x", "alternate")).toEqual(empty);
    } finally {
      await second.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the hosted store uses scoped atomic RPCs and never returns database error details", async () => {
  const revision = "fbaa491d-1de9-4e72-b130-b1ead02b0d73";
  const responses = [
    Response.json({ revision }), Response.json({ revision, book }), Response.json(null),
    Response.json({ error: "private rate" }), Response.json({ message: "private rate" }, { status: 500 }),
  ];
  const calls: unknown[] = [];
  const store = openSupabaseStore({
    url: "https://db.example.test", secretKey: "synthetic",
    fetchImpl: async (url, init) => {
      calls.push([url.split("/").pop(), JSON.parse(String(init?.body))]);
      const response = responses.shift();
      if (!response) throw new Error("Unexpected request");
      return response;
    },
  }).privateEstimates;
  expect(await store.replace("a", "m", "plan", "0", book)).toEqual({ revision });
  expect(await store.read("a", "m", "plan", "0")).toEqual({ revision, book });
  expect(await store.replace("a", "m", "plan", "0", null)).toBeNull();
  const scope = { p_person: "a", p_model: "m", p_branch: "plan" };
  expect(calls).toEqual([
    ["web_replace_private_estimate", { ...scope, p_expected: "0", p_book: book }],
    ["web_read_private_estimate", { ...scope, p_known: "0" }],
    ["web_replace_private_estimate", { ...scope, p_expected: "0", p_book: null }],
  ]);
  await expect(store.read("a", "m", "plan")).rejects.toThrow(new Error("The private estimate store returned an invalid estimate."));
  await expect(store.replace("a", "m", "plan", revision, book)).rejects.toThrow(new Error("The private estimate store is unavailable."));
});
