/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { encodePng } from "@permitzip/bim-mcp";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { sha256Hex } from "../src/issued-sheet-shares";
import { modelFileId, type ModelFile } from "../src/model-files";
import { eligibleRender, renderCover } from "../src/showcase-render";

const model = "m-studio";
const key = "alex/exports/m-studio/still.png";
const original = encodePng(new Uint8Array(32 * 24 * 3).fill(64), 32, 24, { Description: "PRIVATE-RENDER-NOTE" });

async function fixture(bytes = original) {
  const storage = memoryObjectStore();
  await storage.put(key, bytes);
  const file: ModelFile = {
    model_id: model, id: modelFileId(key), revision: 2, storage_key: key, name: "Studio",
    kind: "export_render", content_type: "image/png", size_bytes: bytes.length, sha256: sha256Hex(bytes),
    created_by: "alex", created_by_name: "Alex", created_at: new Date().toISOString(),
  };
  const store = {
    open: ({ storage_key }: Pick<ModelFile, "storage_key">) => storage.get(storage_key),
    describe: async () => new Map(),
  };
  return { storage, store, file };
}

test("a Main still and an equivalent image export become the same cropped cover without the private PNG notes", async () => {
  const { store, file } = await fixture();
  expect(await eligibleRender(store, file, model, 2)).toBe(true);
  const png = await renderCover(store, file, model, 2);
  if (!png) throw new Error("Expected a cover");
  const cover = Buffer.from(png);
  expect([cover.readUInt32BE(16), cover.readUInt32BE(20)]).toEqual([960, 540]);
  expect(cover.includes("PRIVATE-RENDER-NOTE")).toBe(false);
  const next = await fixture(encodePng(new Uint8Array(32 * 24 * 3).fill(64), 32, 24));
  const view = await renderCover(next.store, { ...next.file, kind: "export_png" }, model, 2);
  expect(view).toEqual(png);
});

test("the file must belong to the exact Main model and frozen revision and be a bounded PNG", async () => {
  const { store, file } = await fixture();
  const copy = "alex/exports/m-studio_copy/still.png";
  for (const change of [{ revision: null }, { revision: 1 }, { model_id: "m-other" }, { id: "f-other" },
    { storage_key: copy, id: modelFileId(copy) }, { kind: "printed_set" }, { content_type: "application/zip" },
    { size_bytes: 8 * 1024 * 1024 + 1 }]) {
    expect(await eligibleRender(store, { ...file, ...change }, model, 2)).toBe(false);
  }
});

test("refuses a replaced object, a damaged PNG and an oversized raster without returning export bytes", async () => {
  const { storage, store, file } = await fixture();
  await storage.put(key, new Uint8Array(file.size_bytes));
  expect(await renderCover(store, file, model, 2)).toBeNull();
  await storage.put(key, original.subarray(0, 56));
  expect(await renderCover(store, file, model, 2)).toBeNull();
  const damaged = original.slice();
  damaged[damaged.length - 1] = 0;
  for (const bytes of [damaged, encodePng(new Uint8Array(4097 * 3), 4097, 1)]) {
    const invalid = await fixture(bytes);
    expect(await renderCover(invalid.store, invalid.file, model, 2)).toBeNull();
  }
});

test("bounds in-flight cover reads and releases both slots after missing files", async () => {
  const { store, file } = await fixture();
  const paused = Promise.withResolvers<void>();
  const missing = { ...store, open: async () => {
    await paused.promise;
    return store.open({ storage_key: "no-file" });
  } };
  const waiting = [renderCover(missing, file, model, 2), renderCover(missing, file, model, 2)];
  try {
    expect(await renderCover(store, file, model, 2)).toBeNull();
  } finally {
    paused.resolve();
    await Promise.all(waiting);
  }
  expect(await renderCover(store, file, model, 2)).not.toBeNull();
});
