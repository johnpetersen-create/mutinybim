/**
 * Puts the files of the people this app offers by name in its private store.
 * The operator runs it once, with the same settings as the app:
 *
 *   npm run web:offer-files -- <folder>     adds the files that aren't there yet
 *   npm run web:offer-files -- --check      only says what is there
 *
 * The folder holds the files, each named by its digest, as tools/characters
 * writes them. Each is checked against the list, before and after it is
 * stored, and one already there is left alone. See docs/OFFERED-FIGURES.md.
 */
import { figureFolder } from "@permitzip/bim-library/node";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { parseStorage, readConfig } from "./config";
import { figureStoreInWords, offeredLists, offerFiles, openFigureStore } from "./offered-figures";

async function main([folder, ...rest]: readonly string[]): Promise<number> {
  if (!folder || rest.length > 0 || (folder.startsWith("--") && folder !== "--check")) {
    console.error("Usage: npm run web:offer-files -- <folder with the files>\n       npm run web:offer-files -- --check");
    return 2;
  }
  const settings = valueOrThrow(parseStorage(process.env));
  const bucket = settings ? valueOrThrow(await import("./s3-object-store").then(({ openBucket }) => openBucket(settings))) : undefined;
  const config = readConfig(), uploads = process.env.MUTINYBIM_WEB_UPLOAD_BACKEND;
  console.log(`Where: ${figureStoreInWords(config, bucket, uploads)}.`);
  const store = await openFigureStore(config, bucket, uploads);
  const done = await offerFiles(offeredLists(process.env.MUTINYBIM_WEB_FIGURE_LISTS), store, folder === "--check" ? null : figureFolder(folder));
  const words = { added: "added", there: "already there", missing: folder === "--check" ? "not there yet" : "not in the folder, and not there yet" };
  for (const one of done) console.log(`${one.id}: ${one.done === "wrong" ? `NOT ADDED, ${one.why}` : words[one.done]}`);
  return done.every((one) => one.done === "added" || one.done === "there") ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  return 1;
});
