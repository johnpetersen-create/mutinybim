// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseBranchModelId } from "@permitzip/bim-kernel";
import { figureFileName, PEOPLE, readFigureList, type FigureList } from "@permitzip/bim-library";
import { withPeople } from "@permitzip/bim-library/node";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { parseObjectKey } from "@permitzip/bim-object-store/object-key";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { scopedObjectStore } from "@permitzip/bim-object-store/scoped";
import { OfferedFigures, readOfferedFile, type FigureFiles } from "@permitzip/bim-script/offered-figures";
import type { FileBringer } from "@permitzip/bim-sync";
import type { WebConfig } from "./config";
import type { Db } from "./db";
import type { ContentKept, ModelContent } from "./model-content";

/**
 * People and other figures this app offers by name (docs/OFFERED-FIGURES.md).
 * The files of MutinyBIM's own people come with the app. An operator who offers
 * others puts their files in the app's private store once (offer-files.ts).
 * Placing one copies its file into the model's own storage, where the rules for
 * imported shapes hold: it counts, is copied, given to guests and freed with them.
 */

/** Where the offered files are, beside everything else the app stores. */
export interface FigureStore extends FigureFiles {
  /** Adds a file. Never replaces one: a file is named by what is in it. */
  add(digest: string, bytes: Uint8Array): Promise<void>;
}

export const OFFERED_FOLDER = "offered-figures";

/** The store of a self-hosted app: its own disk, or its operator's bucket. */
export function storedFigures(files: ObjectStore): FigureStore {
  const store = scopedObjectStore(files, valueOrThrow(parseObjectKey(OFFERED_FOLDER)));
  return {
    get: async (digest) => valueOrThrow(await store.getBytes(figureFileName(digest))),
    has: async (digest) => valueOrThrow(await store.head(figureFileName(digest))) !== null,
    add: async (digest, bytes) => { valueOrThrow(await store.put(figureFileName(digest), bytes, { contentType: "application/octet-stream" })); },
  };
}

/** The store these settings mean, the same for the app and for the operator's command. */
export async function openFigureStore(config: Pick<WebConfig, "dataDir" | "supabase">, bucket: ObjectStore | undefined, uploads: string | undefined): Promise<FigureStore> {
  return withOurPeople(await privateStore(config, bucket, uploads));
}

/** This store, and before it the people who come with the app. */
export function withOurPeople(store: FigureStore): FigureStore {
  return { ...withPeople(store), add: (digest, bytes) => store.add(digest, bytes) };
}

async function privateStore(config: Pick<WebConfig, "dataDir" | "supabase">, bucket: ObjectStore | undefined, uploads: string | undefined): Promise<FigureStore> {
  if (uploads === "managed-v1") {
    if (!config.supabase?.secretKey) throw new Error("Hosted uploads need Supabase records.");
    const { managedFiles } = await import("./managed-files");
    return managedFiles({ url: config.supabase.url, secretKey: config.supabase.secretKey }).offered;
  }
  return storedFigures(bucket ?? diskObjectStore(path.join(config.dataDir, "assistant-files")));
}

/** The same store in words, for whoever runs the command: with a setting missing, it would fill a folder nobody's app reads. */
export function figureStoreInWords(config: Pick<WebConfig, "dataDir" | "supabase">, bucket: ObjectStore | undefined, uploads: string | undefined): string {
  if (uploads === "managed-v1") return `the hosted storage at ${config.supabase ? new URL(config.supabase.url).host : "an address that isn't set"}`;
  return bucket ? "the bucket in this app's storage settings" : `a folder on this computer, ${path.resolve(config.dataDir)}. For an app that runs somewhere else, use its storage settings`;
}

/** The people everyone has, and the lists the operator's setting names: JSON files, by commas. A list that can't be read stops the start, in words. */
export function offeredLists(setting: string | undefined): readonly FigureList[] {
  const own = (setting ?? "").split(",").map((file) => file.trim()).filter(Boolean);
  return [PEOPLE, ...own.map((file) => readFigureList(readFileSync(file, "utf8"), file))];
}

const NOT_KEPT: Record<Exclude<ContentKept, "kept">, string> = {
  busy: "A person's file is being stored for this project right now. Try again in a moment. Nothing was changed.",
  full: "There isn't enough storage left for the files of the people placed. The project's owner can free some, then try again. Nothing was changed.",
  denied: "This project is no longer available.",
  off: "This server can't store files for projects yet, so nobody can be placed by name. Nothing was changed.",
};

/** Puts the files of those just placed in the model's own storage, on its owner's account: all of them or none. */
export function figureBringer(figures: OfferedFigures, content: ModelContent, db: Pick<Db, "modelById">): FileBringer {
  return (modelId, digests, accountId) => figures.bring(digests, async (files) => {
    const baseId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    const model = await db.modelById(baseId);
    // The owner pays, but an editor must still have access after the writes.
    // Only internal submissions without a connected account use the model owner.
    const kept = model ? await content.keep(accountId ?? model.owner_id, baseId, files) : "denied";
    return kept === "kept" ? null : NOT_KEPT[kept];
  });
}

export type Offered = { readonly id: string; readonly done: "added" | "there" | "missing" } | { readonly id: string; readonly done: "wrong"; readonly why: string };

/**
 * Puts each listed file that isn't in the store yet there, from `from`, and
 * reads it back. Every file is checked against its list, those already there
 * too, so doing it twice changes nothing. No `from`: only says what is there.
 */
export async function offerFiles(lists: readonly FigureList[], store: FigureStore, from: FigureFiles | null): Promise<readonly Offered[]> {
  const out: Offered[] = [];
  for (const figure of new OfferedFigures(lists, store).list) {
    const { id, digest } = figure;
    const wrongWith = async (bytes: Uint8Array) => { const read = await readOfferedFile(figure, bytes); return typeof read === "string" ? read : null; };
    const there = await store.get(digest);
    if (there) {
      const why = await wrongWith(there);
      out.push(why ? { id, done: "wrong", why: `the stored file is damaged: ${why}` } : { id, done: "there" });
      continue;
    }
    const bytes = await from?.get(digest);
    if (!bytes) { out.push({ id, done: "missing" }); continue; }
    const why = await wrongWith(bytes);
    if (why) { out.push({ id, done: "wrong", why }); continue; }
    await store.add(digest, bytes);
    const back = await store.get(digest);
    out.push(back && !(await wrongWith(back)) ? { id, done: "added" } : { id, done: "wrong", why: "it wasn't stored whole" });
  }
  return out;
}
