// SPDX-License-Identifier: Apache-2.0
import { crc32 } from "node:zlib";
import { renderAsync } from "@resvg/resvg-js";
import { sha256Hex } from "./issued-sheet-shares";
import { isMainExport, type ModelFileStore } from "./model-file-store";
import { modelFileId, type ModelFile } from "./model-files";

const maxBytes = 8 * 1024 * 1024;
const signature = Buffer.from("89504e470d0a1a0a", "hex");
type Store = Pick<ModelFileStore, "describe" | "open">;

/** A Main file listing may include other copies. Require the exact Main
 * exports folder as well as the model, revision and a PNG export kind. */
export async function eligibleRender(_store: Pick<Store, "describe">, file: ModelFile, model: string, revision: number) {
  return file.model_id === model && file.revision === revision && file.content_type === "image/png" &&
    (file.kind === "export_render" || file.kind === "export_png") &&
    Number.isSafeInteger(file.size_bytes) && file.size_bytes >= 57 && file.size_bytes <= maxBytes &&
    isMainExport(file) && modelFileId(file.storage_key) === file.id;
}

/** Mutiny produces non-interlaced 8-bit RGB stills and RGBA view exports.
 * Limit the decoded size before rasterization. Drop ancillary chunks, even
 * compressed text and profiles, before handing the picture to the decoder. */
function imageOnly(bytes: Buffer): Buffer | null {
  if (bytes.length < 57 || bytes.length > maxBytes || !signature.equals(bytes.subarray(0, 8)) || bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  if (!w || !h || w > 4096 || h > 4096 || w * h > 8388608 ||
    bytes[24] !== 8 || (bytes[25] !== 2 && bytes[25] !== 6) || bytes[26] || bytes[27] || bytes[28]) return null;
  const parts: Uint8Array[] = [signature];
  for (let pos = 8, count = 0; pos + 12 <= bytes.length && count < 4096; count++) {
    const length = bytes.readUInt32BE(pos);
    const end = pos + 12 + length;
    if (end > bytes.length || crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return null;
    const type = bytes.toString("latin1", pos + 4, pos + 8);
    if (type === "IEND") {
      if (end !== bytes.length || length || parts.length < 3) return null;
      return Buffer.concat([...parts, bytes.subarray(pos, end)]);
    }
    if (pos === 8 || type === "IDAT") parts.push(bytes.subarray(pos, end));
    else if (!/^[a-z]/.test(type) || type === "tRNS" || type === "acTL") return null;
    pos = end;
  }
  return null;
}

// Keep previews from queuing unbounded source buffers behind the rasterizer.
let active = 0;

/** Use only pixels from the recorded export. Never return its original bytes. */
export async function renderCover(store: Store, file: ModelFile, model: string, revision: number): Promise<Uint8Array | null> {
  if (!await eligibleRender(store, file, model, revision)) return null;
  return prepareCover(async () => {
    const stored = await store.open(file);
    if (!stored.ok || !stored.value) return null;
    const { body, info } = stored.value;
    if (info.key !== file.storage_key || info.sizeBytes !== file.size_bytes) {
      await body.cancel();
      return null;
    }
    const reader = body.getReader();
    const bytes = Buffer.alloc(info.sizeBytes);
    let offset = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (offset + chunk.value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== bytes.length || sha256Hex(bytes) !== file.sha256) return null;
    return bytes;
  });
}

/** Both stored exports and connected uploads use the same two rasterizer slots,
 * PNG validation, metadata removal and cover crop. */
export async function prepareCover(read: () => Promise<Buffer | null | undefined>): Promise<Uint8Array | null> {
  if (active >= 2) return null;
  active++;
  try {
    const bytes = await read();
    if (!bytes) return null;
    const png = imageOnly(bytes);
    if (!png) return null;
    const image = await renderAsync(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="960" height="540">
        <image width="960" height="540" preserveAspectRatio="xMidYMid slice" xlink:href="data:image/png;base64,${png.toString("base64")}"/>
      </svg>`,
      { font: { loadSystemFonts: false } },
    );
    // An unreadable image renders as transparent. Keep the old cover in that case.
    return image.pixels.some(value => value !== 0) ? image.asPng() : null;
  } catch {
    return null;
  } finally {
    active--;
  }
}
