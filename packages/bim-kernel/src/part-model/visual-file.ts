// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { PartTypeDefinition } from "../parts";

/**
 * The detailed look of a part (`visualAsset`, a binary glTF) as a file kept beside the model, like a mesh file
 * (`mesh-file.ts`): a `mesh_file` record names it by digest, and whoever may open the model gets it by that record.
 *
 * It is only a look. The part's plain body, its size and its checks never wait for it, so it isn't among the files that
 * load when a model opens: a page asks for one when somebody comes near.
 *
 * The record keeps what it says of the file under `file`, where a solid or a bending surface has `mesh`. A page or a
 * server from before this format looks for `mesh`, finds none, and leaves the record alone.
 */

export const VISUAL_FILE_FORMAT = "glb";

export const VISUAL_FILE_LIMITS = {
  /** As much as any file kept beside a model (`MESH_FILE_MAX_BYTES`). */
  bytes: 15_600_016,
  /** Of the file's own description of itself, which is read whole. */
  jsonBytes: 4_000_000,
  /** A small file can name one mesh many times, or more points than it holds. */
  triangles: 2_000_000,
  points: 10_000_000,
} as const;

const SHA384 = /^sha384:[0-9a-f]{96}$/;
const count = z.number().int().min(0);
export const visualFileInfoSchema = z.looseObject({ digest: z.string().regex(SHA384), format: z.literal(VISUAL_FILE_FORMAT), bytes: count, triangles: count });

/** What the model keeps about one. */
export interface VisualFileInfo {
  readonly digest: string;
  readonly format: typeof VISUAL_FILE_FORMAT;
  /** Size of the file, bytes. */
  readonly bytes: number;
  /** How many triangles its scene draws. */
  readonly triangles: number;
}

/**
 * The digest of the file a part type's detailed look is kept in, or null when it has none. A look written into the type
 * itself (`data:`) needs no file. A legacy `sha256:` digest names none either: files beside a model are named by SHA-384.
 * A merge asks this of stored types, so a damaged look names none.
 */
export function visualFileIn({ visualAsset }: Pick<PartTypeDefinition, "visualAsset">): string | null {
  const digest: unknown = visualAsset?.digest;
  if (typeof digest !== "string" || !SHA384.test(digest) || String(visualAsset?.uri).startsWith("data:")) return null;
  return digest;
}

const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;

/** Whether these bytes say they are a binary glTF. */
export const isVisualFile = (bytes: Uint8Array): boolean => bytes.length >= 12 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === MAGIC;

const place = count.optional();
const listed = <T extends z.ZodType>(of: T) => z.array(of).max(50_000).optional();
const docSchema = z.object({
  asset: z.object({ version: z.string() }),
  buffers: listed(z.object({ byteLength: count, uri: z.string().optional() })),
  images: listed(z.object({ uri: z.string().optional(), bufferView: place })),
  accessors: listed(z.object({ count })),
  meshes: listed(z.object({ primitives: z.array(z.object({ indices: place, mode: place, attributes: z.record(z.string(), count) })) })),
  nodes: listed(z.object({ mesh: place, children: z.array(count).optional() })),
  scenes: listed(z.object({ nodes: z.array(count).optional() })),
  scene: place,
});

/** Names a glTF, or an extension of it, gives a file by. */
const ADDRESS = /^(?:uri|url|href|src)$/i;

/** An address in a glTF's own description that isn't data in it, wherever it is written: a buffer, a picture, an extension. `extras` is never drawn from. */
export function outsideAddress(doc: unknown): string | null {
  const left: unknown[] = [doc];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value !== "object" || value === null) continue;
    for (const [key, own] of Object.entries(value)) {
      if (key === "extras") continue;
      if (typeof own !== "string") left.push(own);
      else if (!Array.isArray(value) && ADDRESS.test(key) && !own.startsWith("data:")) return own;
    }
  }
  return null;
}

const TRIANGLES = 4;

/** How many triangles its scene draws; strips and fans count as long as they are. Null when its nodes aren't a tree. */
function trianglesOf(doc: z.infer<typeof docSchema>): number | null {
  const own = (doc.meshes ?? []).map(({ primitives }) => primitives.reduce((sum, { indices, mode = TRIANGLES, attributes }) => {
    const corners = doc.accessors?.[indices ?? attributes.POSITION ?? -1]?.count ?? 0;
    return sum + (mode === TRIANGLES ? Math.floor(corners / 3) : mode > TRIANGLES ? Math.max(0, corners - 2) : 0);
  }, 0));
  const seen = new Set<number>();
  const left = [...doc.scenes?.[doc.scene ?? 0]?.nodes ?? []];
  let sum = 0;
  for (let at = left.pop(); at !== undefined; at = left.pop()) {
    const node = doc.nodes?.[at];
    if (!node || seen.has(at)) return null;
    seen.add(at);
    if (node.mesh !== undefined) sum += own[node.mesh] ?? 0;
    left.push(...node.children ?? []);
  }
  return sum;
}

/**
 * What the model keeps about a binary glTF, from its bytes, which are already known to match `digest`, or why it can't
 * be kept. It must hold everything it is drawn from: whoever opens the model would otherwise be sent to an address
 * somebody else wrote. Only its description is read, not its shapes, which the page that draws them checks.
 */
export function readVisualFile(digest: string, bytes: Uint8Array): VisualFileInfo | string {
  if (!isVisualFile(bytes)) return "it isn't a binary glTF file (.glb)";
  if (bytes.length > VISUAL_FILE_LIMITS.bytes) return `it is ${(bytes.length / 1e6).toFixed(1)} MB; at most ${(VISUAL_FILE_LIMITS.bytes / 1e6).toFixed(1)}. Make its pictures smaller, or save them as JPEG`;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== 2) return "it isn't glTF version 2";
  if (view.getUint32(8, true) !== bytes.length) return "it is cut short, or longer than it says";
  let json: Uint8Array | null = null, own = 0;
  for (let from = 12; from < bytes.length; ) {
    if (from + 8 > bytes.length) return "it is cut short";
    const [length, type] = [view.getUint32(from, true), view.getUint32(from + 4, true)];
    from += 8;
    if (from + length > bytes.length) return "it is cut short";
    if (json === null) {
      if (type !== JSON_CHUNK) return "it doesn't start with its description";
      if (length > VISUAL_FILE_LIMITS.jsonBytes) return `its description of itself is ${(length / 1e6).toFixed(1)} MB; at most ${VISUAL_FILE_LIMITS.jsonBytes / 1e6}`;
      json = bytes.subarray(from, from + length);
    } else if (type === JSON_CHUNK) return "it has two descriptions";
    else if (type === BIN_CHUNK && own === 0) own = length;
    from += length;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json ?? new Uint8Array()));
  } catch {
    return "its description of itself can't be read";
  }
  const outside = outsideAddress(parsed);
  if (outside !== null) return `it is drawn from another file (${outside.slice(0, 80)}). Export it with everything inside: as .glb, with its pictures embedded`;
  const read = docSchema.safeParse(parsed);
  if (!read.success) {
    const [issue] = read.error.issues;
    return `its description of itself isn't right (${issue?.path.join(".") || "all of it"}: ${issue?.message ?? "not as glTF 2.0 describes"})`;
  }
  const doc = read.data;
  if (!doc.asset.version.startsWith("2")) return "it isn't glTF version 2";
  if (doc.buffers?.some(({ uri, byteLength }, i) => uri === undefined && (i > 0 || byteLength > own))) return "it names data it doesn't have";
  if (doc.images?.some(({ uri, bufferView }) => uri === undefined && bufferView === undefined)) return "one of its pictures isn't in it";
  const triangles = trianglesOf(doc);
  if (triangles === null) return "its parts don't hang together as glTF 2.0 describes";
  if (triangles === 0) return "it has nothing to draw";
  if (triangles > VISUAL_FILE_LIMITS.triangles) return `it draws ${(triangles / 1e6).toFixed(1)} million triangles; at most ${VISUAL_FILE_LIMITS.triangles / 1e6} million`;
  if ((doc.accessors ?? []).reduce((sum, { count: points }) => sum + points, 0) > VISUAL_FILE_LIMITS.points) return "it lists more points than can be drawn";
  return { digest, format: VISUAL_FILE_FORMAT, bytes: bytes.length, triangles };
}
