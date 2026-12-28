/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** What the operator's command does to the store of offered figures, on a disk and on the hosted app's private storage. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { figureFileName, PEOPLE } from "@permitzip/bim-library";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { listOf, offered, smallFigure } from "../../../packages/bim-script/__tests__/support/small-figure";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import { managedFiles } from "../src/managed-files";
import { figureStoreInWords, offeredLists, offerFiles, storedFigures, withOurPeople, type FigureStore } from "../src/offered-figures";

const [reed, sedge] = [smallFigure(1700), smallFigure(1500)];
const list = listOf(offered("firm.reed", reed), offered("firm.sedge", sedge));
const folder = (...files: { info: { digest: string }; bytes: Uint8Array }[]) => ({ get: async (digest: string) => files.find((f) => f.info.digest === digest)?.bytes ?? null });

let dir = "";
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-offered-")); });
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Supabase's storage API, as far as this uses it: create-only writes to one private bucket. */
function hostedStore(): { store: FigureStore; objects: Map<string, Uint8Array>; writes: () => number } {
  const objects = new Map<string, Uint8Array>();
  let writes = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const at = new URL(input instanceof Request ? input.url : input).pathname.replace("/storage/v1", "");
    const method = init?.method ?? "GET";
    if (at.startsWith("/bucket")) return Response.json({ public: false });
    if (method === "DELETE") { for (const key of objects.keys()) if (key.includes("/uploads/")) objects.delete(key); return Response.json([]); }
    const there = objects.get(at);
    if (method === "GET") return there ? new Response(Uint8Array.from(there)) : Response.json({ statusCode: "404", error: "not_found" }, { status: 400 });
    if (there) return Response.json({ statusCode: "409" }, { status: 400 });
    if (at.includes("offered-figures/")) writes++;
    objects.set(at, init?.body instanceof Uint8Array ? init.body : new Uint8Array());
    return Response.json({});
  };
  return { store: managedFiles({ url: "https://db.example.com", secretKey: "sb_secret_test", fetchImpl }).offered, objects, writes: () => writes };
}

test.each(["disk", "hosted"])("on the app's own %s: adds what isn't there, and does nothing the second time", async (kind) => {
  const hosted = hostedStore();
  const store = kind === "disk" ? storedFigures(diskObjectStore(dir)) : hosted.store;
  expect(await offerFiles([list], store, null)).toEqual([{ id: "firm.reed", done: "missing" }, { id: "firm.sedge", done: "missing" }]);
  expect(await offerFiles([list], store, folder(reed))).toEqual([{ id: "firm.reed", done: "added" }, { id: "firm.sedge", done: "missing" }]);
  expect(await offerFiles([list], store, folder(reed, sedge))).toEqual([{ id: "firm.reed", done: "there" }, { id: "firm.sedge", done: "added" }]);
  const add = jest.spyOn(store, "add");
  expect(await offerFiles([list], store, folder(reed, sedge))).toEqual([{ id: "firm.reed", done: "there" }, { id: "firm.sedge", done: "there" }]);
  expect(add).not.toHaveBeenCalled();
  if (kind === "hosted") expect(hosted.writes()).toBe(2);
  expect(Buffer.from((await store.get(sedge.info.digest))!).equals(Buffer.from(sedge.bytes))).toBe(true);
  // Which are there is known without reading any.
  const get = jest.spyOn(store, "get"), ours = { ...listOf(offered("firm.reed", reed), offered("firm.rush", smallFigure(1600))), everyday: ["firm.reed"] };
  expect((await new OfferedFigures([ours], store).forWalks()).figures.map(({ id }) => id)).toEqual(["firm.reed"]);
  expect(get).not.toHaveBeenCalled();
});

test("our own people come with the app: nobody adds them, and an operator's own still can be", async () => {
  const stored = storedFigures(diskObjectStore(dir)), store = withOurPeople(stored);
  expect(await offerFiles([PEOPLE], stored, null)).toEqual(PEOPLE.figures.map(({ id }) => ({ id, done: "missing" })));
  // Each file is read and checked against its list, as when somebody is placed.
  expect(await offerFiles([PEOPLE], store, null)).toEqual(PEOPLE.figures.map(({ id }) => ({ id, done: "there" })));
  expect(await offerFiles([list], store, folder(reed))).toEqual([{ id: "firm.reed", done: "added" }, { id: "firm.sedge", done: "missing" }]);
  expect(await offerFiles([list], store, null)).toEqual([{ id: "firm.reed", done: "there" }, { id: "firm.sedge", done: "missing" }]);
});

test("a file that isn't the listed one is never stored, and a damaged one is said to be", async () => {
  const store = storedFigures(diskObjectStore(dir));
  const other = { info: reed.info, bytes: sedge.bytes }, short = { info: sedge.info, bytes: sedge.bytes.subarray(1) };
  expect(await offerFiles([list], store, folder(other, short))).toEqual([
    { id: "firm.reed", done: "wrong", why: expect.stringMatching(/isn't the file the list names/) },
    { id: "firm.sedge", done: "wrong", why: expect.stringMatching(/bytes, and the list says/) },
  ]);
  expect(await store.get(reed.info.digest)).toBeNull();
  await store.add(reed.info.digest, sedge.bytes);
  expect((await offerFiles([list], store, folder(reed)))[0]).toEqual({ id: "firm.reed", done: "wrong", why: expect.stringMatching(/stored file is damaged/) });
});

test("an operator's own lists are files, and one that can't be read stops the start in words", async () => {
  const file = path.join(dir, "ours.json");
  await writeFile(file, JSON.stringify(list));
  expect(offeredLists(undefined)).toEqual([PEOPLE]);
  expect(offeredLists(` ${file} `)).toEqual([PEOPLE, list]);
  await writeFile(file, "{}");
  expect(() => offeredLists(file)).toThrow(/ours\.json can't be read/);
  expect(figureFileName(reed.info.digest)).toMatch(/^[0-9a-f]{96}\.mbskin$/);
});

test("the command says where the files go, so a missing setting is seen", () => {
  const supabase = { url: "https://records.example.com/", publishableKey: "p", secretKey: "keep-this-out", google: false };
  const words = [figureStoreInWords({ dataDir: dir, supabase }, undefined, "managed-v1"), figureStoreInWords({ dataDir: dir, supabase: undefined }, diskObjectStore(dir), undefined), figureStoreInWords({ dataDir: dir, supabase: undefined }, undefined, undefined)];
  expect(words[0]).toBe("the hosted storage at records.example.com");
  expect(words[1]).toMatch(/bucket/);
  expect(words[2]).toContain(`a folder on this computer, ${dir}`);
  expect(words.join()).not.toContain("keep-this-out");
});
