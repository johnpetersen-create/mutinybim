// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { MESH_FILE_MAX_BYTES, meshFileNamed, type ModelState } from "@permitzip/bim-kernel";

/**
 * The mesh files a hosted model names (`part-model/mesh-file.ts` in the kernel): an imported object's exact shape.
 *
 * A digest is not a permission. A file is given out only when the copy of the model the person may open has a
 * `mesh_file` record for it, and only from what is kept for that same model. The route (app.ts) checks who is asking,
 * before and after the read, and answers every other request alike.
 */

/** Where one model's files are kept. Null: nothing is kept for this model under this digest. */
export type ModelMeshFiles = (modelId: string, digest: string) => Promise<Uint8Array | null>;

/** The file with this digest, when `head` names it and what is kept matches it; null for every other reason. */
export async function namedMeshFile(modelId: string, head: ModelState | null, digest: string, kept: ModelMeshFiles): Promise<Uint8Array | null> {
  if (!head || !meshFileNamed(head.elements, digest)) return null;
  const bytes = await kept(modelId, digest);
  if (!bytes) return null;
  const [algorithm = "", hex] = digest.split(":");
  if (bytes.byteLength > MESH_FILE_MAX_BYTES || createHash(algorithm).update(bytes).digest("hex") !== hex) {
    console.error("[mutinybim-web] a kept mesh file isn't the one its model names, so it wasn't given out", { modelId, digest, bytes: bytes.byteLength });
    return null;
  }
  return bytes;
}

/** How often, and how many at once, one person may ask. A page asks for one file at a time, so only a program meets these. */
export const MESH_FILE_READS = { perMinute: 6000, atOnce: 8 } as const;

/** The same for guests, who have no account: for each one, and for everybody on one link together. Their page asks for one at a time too. */
export const GUEST_FILE_READS = { guest: { perMinute: 1200, atOnce: 2 }, link: { perMinute: 12_000, atOnce: 8 } } as const;

/** Counts the files being sent to each person: every one is held in memory until it is sent. */
export class MeshFileReads {
  private readonly open = new Map<string, number>();
  constructor(private readonly atOnce: number = MESH_FILE_READS.atOnce) {}
  /** What ends this read, or null when the person has too many going. */
  start(personId: string): (() => void) | null {
    const now = this.open.get(personId) ?? 0;
    if (now >= this.atOnce) return null;
    this.open.set(personId, now + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.open.get(personId) ?? 1) - 1;
      if (left > 0) this.open.set(personId, left);
      else this.open.delete(personId);
    };
  }
}

/** Whether the browser already has this file (`If-None-Match`). */
export function hasMeshFile(header: string | undefined, digest: string): boolean {
  return (header ?? "").split(",").some((tag) => tag.trim().replace(/^W\//, "") === `"${digest}"`);
}
