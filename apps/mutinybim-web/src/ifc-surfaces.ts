// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { linkedIfcKind, type LinkedSurfaceElement, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import type { ManagedFiles } from "./managed-files";

type Index = { elements: LinkedSurfaceElement[]; skipped: number };
type Read = (id: string, bytes: number, adjustment: IfcReference["adjustment"]) => Promise<Index>;
const unavailable = { sources: [], note: "Linked IFC geometry unavailable or changed. Linked clashes are unverified." } as const;

export function fragmentReader(files: Pick<ManagedFiles, "open">): Read {
  const worker = fileURLToPath(new URL("./ifc-surface-worker.ts", import.meta.url));
  let active = 0;
  return async (id, bytes, { x, y, z, rotationDeg }) => {
    if (active >= 2) throw new Error("Reference readers busy.");
    active++;
    try {
      const folder = await mkdtemp(join(tmpdir(), "mutiny-reference-"));
      try {
        const file = await files.open(id, bytes);
        if (!file) throw new Error("Missing reference.");
        const input = join(folder, "model.frag");
        await pipeline(Readable.fromWeb(file.body as NodeReadableStream<Uint8Array>), createWriteStream(input, { flags: "wx" }));
        if ((await stat(input)).size !== bytes) throw new Error("Incomplete reference.");
        const { stdout } = await promisify(execFile)(process.execPath,
          ["--max-old-space-size=1024", "--import", "tsx", worker, input, ...[x, y, z, rotationDeg].map(String)], {
            timeout: 30000, killSignal: "SIGKILL", maxBuffer: 12 * 1024 ** 2, env: { PATH: process.env.PATH, TMPDIR: folder },
          });
        // Keep the fragment worker independent of the full model runtime.
        const raw = JSON.parse(stdout) as { elements: Pick<LinkedSurfaceElement, "globalId" | "ifcClass" | "box">[]; skipped: number };
        return {
          skipped: raw.skipped,
          elements: raw.elements.map(el => ({ ...el, name: el.ifcClass, kind: linkedIfcKind(el.ifcClass) })),
        };
      } finally { await rm(folder, { recursive: true, force: true }); }
    } finally { active--; }
  };
}

/** No ambient project key, shared selection or persistent geometry cache. */
export function hostedSurfaces(list: (model: string) => Promise<readonly IfcReference[]>, read: Read) {
  return async (model: string, allowed: () => Promise<boolean>) => {
    try {
      if (!/^[a-z0-9-]{1,100}$/.test(model) || !await allowed()) return unavailable;
      const refs = await list(model);
      if (refs.length > 8) return unavailable;
      const sources: LinkedSurfaceSource[] = [];
      let bytes = 0, count = 0, skipped = 0;
      for (const ref of refs) {
        const version = ref.versions.find(v => v.id === ref.currentVersionId);
        if (!version || (bytes += version.fragBytes) > 128 * 1024 ** 2 || !await allowed()) return unavailable;
        const index = await read(version.id, version.fragBytes, ref.adjustment);
        if ((count += index.elements.length) > 50000) return unavailable;
        skipped += index.skipped;
        const discipline = ref.disciplines[0];
        sources.push({
          modelId: ref.id, linkId: ref.id, label: ref.label.slice(0, 400), elements: index.elements,
          discipline: discipline === "architecture" || discipline === "structure" || discipline === "mep" ? discipline : "other",
          revision: createHash("sha256").update(JSON.stringify([model, ref.id, version.id, ref.adjustment])).digest("hex"),
        });
      }
      if (!sources.length) return { sources, note: null };
      if (JSON.stringify(await list(model)) !== JSON.stringify(refs) || !await allowed()) return unavailable;
      return { sources, note: `Hosted IFC review uses viewer geometry bounds only. ${count} indexed, ${skipped} skipped. Check precise clearances separately.` };
    } catch { return unavailable; }
  };
}
