// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { setPriority } from "node:os";
import { ensureFirstPartyAddOns } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import { buildCategoryRegistry, builtinCategoryRegistry, builtinRegistry, elementsFromRows, meshFileBodies, meshFileDigestsOf, type BimElement, type CategoryRegistry, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState, type ObjectClass, type ViewBackgrounds } from "@permitzip/bim-kernel";
import type { ExportedArtifact } from "@permitzip/bim-kernel/formats";
import { modelStatePackSet } from "@permitzip/bim-kernel/packs";
import { mergeProposalChecksAsync, type MergeProposalChecks, type ProposalCheckInput } from "@permitzip/bim-lint";
import type { ScriptRenderRequest } from "@permitzip/bim-script";
import type { RenderedSheetPdf, SheetDigest, SheetImageSource } from "@permitzip/bim-sheets";
import type { ScriptRenderedImage } from "../host";
import { installLocalOptInAddOns } from "../local/opt-in";
import { printPdf, type PdfPrintJob } from "../scripts/print-pdf";
import { renderScriptRequests } from "../scripts/render-images";
import { savedDrawingsHere, type DrawnImage, type DrawnPdf, type DrawnSet, type DrawnSheetPdf, type ImageDrawing, type SetDrawing, type SheetDigestsDrawing, type SheetPdfDrawing, type ViewPdfDrawing } from "./saved-drawings";
import { solidEngineFor } from "./solid-engine";

/**
 * The process that draws sheets and views for `views.ts`: it is sent a saved
 * model in pieces, draws each picture or PDF with the code every host uses
 * (`renderScriptRequests`, `printPdf`, `savedDrawingsHere`), and answers with
 * each as it is made, so the pictures finished before a limit still reach the
 * script. It serves one job at a time and forgets each when the next begins.
 */

/** What one job draws. */
export type RenderTask =
  | {
      readonly pictures: readonly ScriptRenderRequest[];
      readonly backgrounds: ViewBackgrounds;
      readonly fonts: { readonly fontFiles?: readonly string[]; readonly fontDirs?: readonly string[] };
    }
  /** Each PDF with the linked plans its own sheets show. The first refusal ends the job. */
  | { readonly pdfs: readonly PdfPrintJob[]; readonly backgrounds: readonly (ViewBackgrounds | undefined)[] }
  /** `classes`: every class of a firm's library. Absent: the built-in categories. */
  | { readonly drawing: ImageDrawing; readonly classes?: readonly ObjectClass[] }
  | { readonly viewPdf: ViewPdfDrawing; readonly classes?: readonly ObjectClass[] }
  | { readonly sheetPdf: SheetPdfDrawing; readonly classes?: readonly ObjectClass[] }
  | { readonly drawingSet: SetDrawing }
  | { readonly digests: SheetDigestsDrawing }
  /** The automated checks of a merge proposal: nothing is drawn for a reader, but every changed sheet is laid out. */
  | { readonly checks: ProposalCheckInput };

/** A model as a server keeps it on disk. */
export interface SavedModelFile {
  /** A JSON file, replaced whole and never written in place. */
  readonly file: string;
  /** The keys that lead to the model in it. A file without the first of them is the model itself. */
  readonly inside: readonly string[];
}

/** Server to renderer. A model comes as `job`, any number of pieces, then `draw`; or as `saved`, then `draw` once `meshFiles` is answered. */
export type ViewRenderInput =
  | {
      readonly job: {
        readonly model: Omit<ModelState, "elements">;
        /** The model's own keys in order, `elements` among them: a PDF names the model by a digest of its JSON. */
        readonly keys: readonly string[];
        readonly task: RenderTask;
        readonly linked: readonly Omit<LinkedSurfaceSource, "elements">[];
        /** Add-ons the server draws this model with, `id@version`. */
        readonly addOns: readonly string[];
        /** Whether the server loads pictures placed on sheets (`picture` below). */
        readonly loadsPictures: boolean;
      };
    }
  | { readonly saved: SavedModelFile; readonly task: RenderTask }
  | { readonly elements: readonly BimElement[] }
  | { readonly linkedElements: readonly LinkedSurfaceElement[]; readonly source: number }
  /** A mesh file the model names and the server has loaded: it lives beside the model, not in it. */
  | { readonly meshFile: Uint8Array; readonly digest: string }
  | { readonly draw: true }
  /** The placed picture asked for (`picture` below), or why the server couldn't load it. */
  | { readonly picture: number; readonly bytes: Uint8Array }
  | { readonly picture: number; readonly missing: string };

/** Renderer to server. */
export type ViewRenderAnswer =
  | { readonly image: ScriptRenderedImage; readonly index: number }
  | { readonly pdf: ExportedArtifact; readonly index: number }
  | { readonly drawn: DrawnImage; readonly index: number }
  | { readonly drawnPdf: DrawnPdf; readonly index: number }
  | { readonly drawnSheet: DrawnSheetPdf; readonly index: number }
  /** An issue's `sheetPdfs` go ahead one by one (`sheetFile`), so no one message is the whole set twice. */
  | { readonly drawnSet: DrawnSet; readonly index: number }
  | { readonly sheetFile: RenderedSheetPdf; readonly index: number }
  | { readonly digests: readonly SheetDigest[]; readonly index: number }
  | { readonly checks: MergeProposalChecks; readonly index: number }
  /** A picture placed on a sheet, by its file id: only the server may read it, as its caller. */
  | { readonly picture: number; readonly fileId: string }
  /** The mesh files a `saved` model names: the server sends those it has loaded, then `draw`. */
  | { readonly modelId: string; readonly meshFiles: readonly string[] }
  /** This part was refused, or there is nothing of that id to draw (no words). */
  | { readonly index: number; readonly refused?: string }
  | { readonly done: true }
  /** Nothing of the job can be drawn. */
  | { readonly failed: string };

const answer = (message: ViewRenderAnswer) => new Promise<void>((resolve) => process.send?.(message, () => resolve()));
const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The server and people's own work come first: behind them for the processor, first to go if the machine runs out of memory.
// Not the lowest priority a presentation render takes: that one has minutes, this one seconds, and on a busy machine the lowest gets almost nothing.
try {
  setPriority(5);
  if (process.platform === "linux") writeFileSync("/proc/self/oom_score_adj", "1000");
} catch (err) {
  console.error("[bim-mcp] the view renderer keeps the server's own priority", err);
}

ensureFirstPartyAddOns();
await installLocalOptInAddOns();

let job: Extract<ViewRenderInput, { job: unknown }>["job"] | undefined;
let rows: BimElement[] = [];
let linked: LinkedSurfaceElement[][] = [];

const pictures = new Map<number, { readonly resolve: (bytes: Uint8Array) => void; readonly reject: (err: Error) => void }>();
let asked = 0;
/** Pictures placed on sheets, asked of the server as the drawing meets them. */
const serverPictures: SheetImageSource = {
  load: (fileId) => new Promise((resolve, reject) => {
    pictures.set(++asked, { resolve, reject });
    void answer({ picture: asked, fileId });
  }),
};

/** The categories a firm's library draws with, rebuilt from its classes over the built-in ones. */
function categoriesOf(classes: readonly ObjectClass[] | undefined): CategoryRegistry {
  if (!classes) return builtinCategoryRegistry();
  const base = builtinRegistry();
  const layered = base.extend();
  for (const cls of classes) {
    if (base.getClass(cls.id)) layered.replaceClass(cls);
    else layered.addClass(cls);
  }
  return buildCategoryRegistry({ classes: layered.build() });
}

/** Reads a saved model as `job` and its pieces would have brought it. */
async function open({ file, inside }: SavedModelFile, task: RenderTask): Promise<void> {
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  const [first] = inside;
  let found = parsed;
  if (first !== undefined && isRecord(parsed) && first in parsed) for (const key of inside) found = isRecord(found) ? found[key] : undefined;
  if (!isModel(found)) throw new Error("The saved file is not a model.");
  const { elements, ...model } = found;
  job = { model, keys: Object.keys(found), task, linked: [], addOns: [], loadsPictures: false };
  rows = Object.values(elements);
  await answer({ modelId: model.modelId, meshFiles: meshFileDigestsOf(elements) });
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;
const isModel = (value: unknown): value is ModelState => isRecord(value) && typeof value.modelId === "string" && typeof value.revision === "number" && isRecord(value.elements);

async function draw(): Promise<void> {
  if (!job) return;
  const { task, addOns, keys } = job;
  const images = job.loadsPictures ? { images: serverPictures } : {};
  // Named first in the model's own order: the spreads after fill the values in without moving a key.
  const inOrder = Object.fromEntries(keys.map((key) => [key, undefined]));
  const model: ModelState = { ...inOrder, ...job.model, elements: elementsFromRows(rows) };
  const linked3d = job.linked.map((source, i): LinkedSurfaceSource => ({ ...source, elements: linked[i] ?? [] }));
  job = undefined;
  rows = [];
  linked = [];
  const here = new Set(modelStatePackSet(model)?.packs.map((p) => `${p.manifest.id}@${p.manifest.version}`));
  const missing = addOns.filter((id) => !here.has(id));
  if (missing.length > 0) return answer({ failed: `This model draws with add-ons the view renderer doesn't have (${missing.join(", ")}). List them in MUTINYBIM_OPT_IN_ADDONS and restart the server.` });
  const noSolids = await solidEngineFor(model);
  if ("checks" in task) {
    // A picture without an add-on or the solids is still worth seeing. A check without them would miss findings.
    const extra = [...here].filter((id) => !addOns.includes(id));
    if (extra.length > 0) return answer({ failed: `This model is checked with add-ons the server doesn't use for it (${extra.join(", ")}).` });
    if (noSolids) return answer({ failed: "The solid geometry engine didn't load, so modeled parts couldn't be checked." });
    const { changedIds, ...options } = task.checks;
    // In steps, so this process hears at the next one that the server has gone. An error's own words can name parts of the model, and the server logs why checks stopped.
    const checks = await mergeProposalChecksAsync(model, changedIds, options).catch(() => null);
    if (!checks) return answer({ failed: "The checks stopped on an error." });
    await answer({ checks, index: 0 });
    return answer({ done: true });
  }
  if ("pictures" in task) {
    for (const [index, request] of task.pictures.entries()) {
      try {
        const [image] = await renderScriptRequests(model, [request], { ...task.fonts, backgrounds: task.backgrounds, linked3d });
        await answer(image ? { image, index } : { index });
      } catch (err) {
        await answer({ index, refused: words(err) });
      }
    }
  } else if ("pdfs" in task) {
    for (const [index, pdf] of task.pdfs.entries()) {
      try {
        await answer({ pdf: await printPdf(model, pdf, task.backgrounds[index]), index });
      } catch (err) {
        await answer({ index, refused: words(err) });
        break;
      }
    }
  } else {
    try {
      if ("drawingSet" in task) {
        const { set, digests } = await savedDrawingsHere.drawingSet(model, task.drawingSet, images);
        for (const sheetFile of set.sheetPdfs) await answer({ sheetFile, index: 0 });
        await answer({ drawnSet: { set: { ...set, sheetPdfs: [] }, digests }, index: 0 });
      } else if ("digests" in task) {
        await answer({ digests: await savedDrawingsHere.sheetDigests(model, task.digests, {}), index: 0 });
      } else {
        const categories = categoriesOf(task.classes);
        if ("drawing" in task) await answer({ drawn: await savedDrawingsHere.image(model, task.drawing, { categories }), index: 0 });
        else if ("viewPdf" in task) await answer({ drawnPdf: await savedDrawingsHere.viewPdf(model, task.viewPdf, { categories }), index: 0 });
        else await answer({ drawnSheet: await savedDrawingsHere.sheetPdf(model, task.sheetPdf, { categories, ...images }), index: 0 });
      }
    } catch (err) {
      await answer({ index: 0, refused: words(err) });
    }
  }
  await answer({ done: true });
}

process.on("message", (message: ViewRenderInput) => {
  if ("job" in message) {
    job = message.job;
    rows = [];
    linked = message.job.linked.map(() => []);
    meshFileBodies.clear();
  } else if ("saved" in message) {
    meshFileBodies.clear();
    open(message.saved, message.task).catch((err: unknown) => answer({ failed: words(err) }));
  } else if ("elements" in message) {
    for (const el of message.elements) rows.push(el);
  } else if ("linkedElements" in message) {
    for (const el of message.linkedElements) linked[message.source]?.push(el);
  } else if ("meshFile" in message) {
    // One it can't read is drawn as any other that isn't loaded: the part says so.
    const why = job ? meshFileBodies.add(job.model.modelId, message.digest, message.meshFile) : "no drawing was asked for";
    if (why) console.error(`[bim-mcp] the view renderer can't read mesh file ${message.digest}: ${why}`);
  } else if ("picture" in message) {
    const waiting = pictures.get(message.picture);
    pictures.delete(message.picture);
    if ("missing" in message) waiting?.reject(new Error(message.missing));
    else waiting?.resolve(message.bytes);
  } else {
    draw().catch((err: unknown) => answer({ failed: words(err) }));
  }
});
// The server is gone: so is anyone to draw for.
process.on("disconnect", () => process.exit(0));
