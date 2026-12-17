/**
 * Read one linked IFC file into what Propose changes lands on a branch (the
 * same `readIfcSource` the model server runs), in its own process so a large
 * file never blocks the dev server or shares its memory. The dev server sends
 * the file's path (inside its linked models folder) and the read options over
 * the IPC channel; nothing here takes a path from a person.
 *
 *   fork("linked-read.ts") ← { ifcPath, read }  → { ok: true, source } | { ok: false, message }
 */
import { readFile } from "node:fs/promises";
import { readIfcSource, type IfcReadOptions } from "@permitzip/bim-ifc";

interface ReadRequest {
  readonly ifcPath: string;
  readonly read: Omit<IfcReadOptions, "isCancelled" | "onUnreadable">;
}

const UNREADABLE = "This file couldn't be read as an IFC model. Export it again as IFC, then link it again.";

async function read(request: ReadRequest): Promise<void> {
  const bytes = await readFile(request.ifcPath);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (!/^\s*ISO-10303-21;/.test(text.replace(/^\uFEFF/, ""))) throw new Error("not an IFC file");
  const source = readIfcSource(text, request.read);
  await new Promise<void>((resolve, reject) => process.send?.({ ok: true, source }, undefined, {}, (err) => (err ? reject(err) : resolve())) ?? resolve());
}

process.once("message", (request: ReadRequest) => {
  read(request)
    .catch((err: unknown) => {
      // The file's own text never goes back to the page: only that it failed.
      console.error("[linked-read] reading the file failed", err);
      return new Promise<void>((resolve) => process.send?.({ ok: false, message: UNREADABLE }, undefined, {}, () => resolve()) ?? resolve());
    })
    .finally(() => process.disconnect?.());
});
