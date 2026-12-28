// SPDX-License-Identifier: Apache-2.0
import { parseBranchModelId, readVisualFile, type VisualFileInfo } from "@permitzip/bim-kernel";
import type { FileBringer } from "@permitzip/bim-sync";
import type { Db } from "./db";
import type { LibraryAssetStore } from "./library-asset-store";
import { contentDigest, type ContentFile, type ContentKept, type ModelContent } from "./model-content";

/**
 * The 3D file somebody gives a part from their own library, kept with the model from then on, so that colleagues and
 * guests see it too. Until then only the person who uploaded it can open it.
 *
 * The edit names the file twice: by its SHA-384 digest, and by the name the library gave it. The second is only looked
 * up among what this person uploaded. Nothing is ever fetched from an address somebody wrote into an edit.
 *
 * | The edit                                                      | What happens                                   |
 * | ------------------------------------------------------------- | ---------------------------------------------- |
 * | Names a file of theirs, and they may edit the project         | It is kept, and the edit brings its record     |
 * | Names somebody else's, an address, or a digest that isn't its | Saved without the file, as before it was kept  |
 * | Names one that can't be kept (too big, drawn from elsewhere)  | Refused, and it says why                       |
 * | They lose access to the project or the branch meanwhile       | Refused                                        |
 */
const NOT_KEPT: Record<Exclude<ContentKept, "kept" | "off">, string> = {
  busy: "This part's 3D file is being stored for this project right now. Try again in a moment. Nothing was changed.",
  full: "There isn't enough storage left for this part's 3D file. The project's owner can free some, then try again. Nothing was changed.",
  denied: "This project is no longer available to you, so nothing was changed.",
};

export function lookBringer({ library, content, db, mayWrite }: {
  readonly library: Pick<LibraryAssetStore, "ownFile">;
  readonly content: ModelContent;
  readonly db: Pick<Db, "accessTo">;
  /** Whether this person may still change this model or branch. */
  readonly mayWrite: (modelId: string, person: string) => Promise<boolean>;
}): FileBringer {
  return async (modelId, digests, person, addresses) => {
    const none: ReadonlyMap<string, VisualFileInfo> = new Map();
    const named = digests.flatMap((digest) => (addresses?.get(digest) ?? []).map((address) => ({ digest, address })));
    if (person === undefined || named.length === 0) return none;
    const baseId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    // Somebody who may change only a copy of the project can't add to what is kept for all of it.
    const access = (await db.accessTo(person, baseId))?.access;
    if (access !== "owner" && access !== "edit") return none;
    const kept = new Map<string, VisualFileInfo>(), files: ContentFile[] = [];
    // Only the last one read is held in memory: with one file, the usual case, it isn't read twice.
    let held: { readonly digest: string; readonly bytes: Uint8Array } | null = null;
    for (const { digest, address } of named) {
      if (kept.has(digest)) continue;
      const bytes = await library.ownFile(person, address);
      if (!bytes || contentDigest(bytes) !== digest) continue;
      const info = readVisualFile(digest, bytes);
      if (typeof info === "string") return { refused: `This 3D file can't be kept with the project: ${info}. Nothing was changed.` };
      kept.set(digest, info);
      held = { digest, bytes };
      files.push({ digest, size: bytes.byteLength, read: async () => {
        const again = held?.digest === digest ? held.bytes : await library.ownFile(person, address);
        if (!again) throw new Error(`the library file for ${digest} is gone`);
        return again;
      } });
    }
    if (files.length === 0) return none;
    const answer = await content.keep(person, baseId, files);
    // Where no files can be kept, a part's look stays what it was: in its owner's library.
    if (answer === "off") return none;
    if (answer !== "kept") return { refused: NOT_KEPT[answer] };
    return await mayWrite(modelId, person) ? kept : { refused: NOT_KEPT.denied };
  };
}
