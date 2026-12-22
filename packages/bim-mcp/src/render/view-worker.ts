// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { setPriority } from "node:os";
import { ensureBimChartKinds } from "@permitzip/bim-editor/contracts/bim/chart-kinds";
import { ensureFirstPartyAddOns } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import { buildCategoryRegistry, builtinCategoryRegistry, builtinRegistry, elementsFromRows, meshFileBodies, type BimElement, type CategoryRegistry, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState, type ObjectClass, type ViewBackgrounds } from "@permitzip/bim-kernel";
import type { ExportedArtifact } from "@permitzip/bim-kernel/formats";
import { modelStatePackSet } from "@permitzip/bim-kernel/packs";
import type { ScriptRenderRequest } from "@permitzip/bim-script";
import type { ScriptRenderedImage } from "../host";
import { installLocalOptInAddOns } from "../local/opt-in";
import { printPdf, type PdfPrintJob } from "../scripts/print-pdf";
import { renderScriptRequests } from "../scripts/render-images";
import { savedDrawingsHere, type DrawnImage, type DrawnPdf, type ImageDrawing, type ViewPdfDrawing } from "./saved-drawings";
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
  | { readonly viewPdf: ViewPdfDrawing; readonly classes?: readonly ObjectClass[] };

/** Server to renderer. A model comes as `job`, any number of pieces, then `draw`. */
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
      };
    }
  | { readonly elements: readonly BimElement[] }
  | { readonly linkedElements: readonly LinkedSurfaceElement[]; readonly source: number }
  /** A mesh file the model names and the server has loaded: it lives beside the model, not in it. */
  | { readonly meshFile: Uint8Array; readonly digest: string }
  | { readonly draw: true };

/** Renderer to server. */
export type ViewRenderAnswer =
  | { readonly image: ScriptRenderedImage; readonly index: number }
  | { readonly pdf: ExportedArtifact; readonly index: number }
  | { readonly drawn: DrawnImage; readonly index: number }
  | { readonly drawnPdf: DrawnPdf; readonly index: number }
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
ensureBimChartKinds();
await installLocalOptInAddOns();

let job: Extract<ViewRenderInput, { job: unknown }>["job"] | undefined;
let rows: BimElement[] = [];
let linked: LinkedSurfaceElement[][] = [];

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

async function draw(): Promise<void> {
  if (!job) return;
  const { task, addOns, keys } = job;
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
  await solidEngineFor(model);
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
      const categories = categoriesOf(task.classes);
      await answer("drawing" in task
        ? { drawn: await savedDrawingsHere.image(model, task.drawing, { categories }), index: 0 }
        : { drawnPdf: await savedDrawingsHere.viewPdf(model, task.viewPdf, { categories }), index: 0 });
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
  } else if ("elements" in message) {
    for (const el of message.elements) rows.push(el);
  } else if ("linkedElements" in message) {
    for (const el of message.linkedElements) linked[message.source]?.push(el);
  } else if ("meshFile" in message) {
    // One it can't read is drawn as any other that isn't loaded: the part says so.
    const why = meshFileBodies.add(message.digest, message.meshFile);
    if (why) console.error(`[bim-mcp] the view renderer can't read mesh file ${message.digest}: ${why}`);
  } else {
    draw().catch((err: unknown) => answer({ failed: words(err) }));
  }
});
// The server is gone: so is anyone to draw for.
process.on("disconnect", () => process.exit(0));
