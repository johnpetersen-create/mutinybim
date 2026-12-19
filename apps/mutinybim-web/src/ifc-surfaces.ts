// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { linkedIfcKind, type LinkedSurfaceElement, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import type { LinkedPointSample } from "@permitzip/bim-script";
import type { Column, Probe } from "./ifc-elevations";
import type { ManagedFiles } from "./managed-files";

type Index = { elements: LinkedSurfaceElement[]; skipped: number; columns?: Column[] };
type Read = (id: string, bytes: number, adjustment: IfcReference["adjustment"], points?: readonly Probe[]) => Promise<Index>;
const unavailable = { sources: [], note: "Linked IFC geometry unavailable or changed. Linked clashes are unverified." } as const;

export function fragmentReader(files: Pick<ManagedFiles, "open">): Read {
  const worker = fileURLToPath(new URL("./ifc-surface-worker.ts", import.meta.url));
  let active = 0;
  return async (id, bytes, { x, y, z, rotationDeg }, points) => {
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
        const probes = join(folder, "probes.json");
        if (points) await writeFile(probes, JSON.stringify(points), { flag: "wx", mode: 0o600 });
        const { stdout } = await promisify(execFile)(process.execPath,
          ["--max-old-space-size=1024", "--import", "tsx", worker, input, ...[x, y, z, rotationDeg].map(String), ...(points ? [probes] : [])], {
            timeout: 30000, killSignal: "SIGKILL", maxBuffer: 12 * 1024 ** 2, env: { PATH: process.env.PATH, TMPDIR: folder },
          });
        // Keep the fragment worker independent of the full model runtime.
        const raw = JSON.parse(stdout) as { elements: Pick<LinkedSurfaceElement, "globalId" | "ifcClass" | "box">[]; skipped: number; columns?: Column[] };
        return {
          skipped: raw.skipped, ...(raw.columns ? { columns: raw.columns } : {}),
          elements: raw.elements.map(el => ({ ...el, name: el.ifcClass, kind: linkedIfcKind(el.ifcClass) })),
        };
      } finally { await rm(folder, { recursive: true, force: true }); }
    } finally { active--; }
  };
}

/** No ambient project key, shared selection or persistent geometry cache. */
export function hostedSurfaces(list: (model: string) => Promise<readonly IfcReference[]>, read: Read) {
  return async (model: string, allowed: () => Promise<boolean>, points?: readonly Probe[]): Promise<{
    sources: readonly LinkedSurfaceSource[]; note: string | null; samples?: readonly LinkedPointSample[];
  }> => {
    try {
      if (!/^[a-z0-9-]{1,100}$/.test(model) || !await allowed()) return unavailable;
      if (points && (!points.length || points.length > 32 || !points.every(p => Number.isFinite(p.xMm) && Number.isFinite(p.yMm)))) return unavailable;
      const samples = points?.map<LinkedPointSample>(({ xMm, yMm }) => ({ xMm, yMm, status: "no_hit", hits: [] }));
      const refs = await list(model);
      if (refs.length > 8) return unavailable;
      const sources: LinkedSurfaceSource[] = [];
      let bytes = 0, count = 0, skipped = 0;
      for (const ref of refs) {
        const version = ref.versions.find(v => v.id === ref.currentVersionId);
        if (!version || (bytes += version.fragBytes) > 128 * 1024 ** 2 || !await allowed()) return unavailable;
        const index = await read(version.id, version.fragBytes, ref.adjustment, points);
        if ((count += index.elements.length) > 50000) return unavailable;
        skipped += index.skipped;
        const discipline = ref.disciplines[0];
        const revision = createHash("sha256").update(JSON.stringify([model, ref.id, version.id, ref.adjustment])).digest("hex");
        samples?.forEach((sample, i) => {
          const column = index.columns?.[i];
          if (!column || column.partial || index.skipped) sample.status = "partial";
          for (const hit of column?.hits ?? []) {
            if (sample.hits.length >= 16) { sample.status = "partial"; break; }
            sample.hits.push({ ...hit, modelId: ref.id, revision });
            if (sample.status !== "partial") sample.status = sample.hits.length > 1 || hit.zMm.length > 2 ? "ambiguous" : "hit";
          }
        });
        sources.push({
          modelId: ref.id, linkId: ref.id, label: ref.label.slice(0, 400), elements: index.elements,
          discipline: discipline === "architecture" || discipline === "structure" || discipline === "mep" ? discipline : "other",
          revision,
        });
      }
      if (!sources.length) return { sources, note: null };
      if (JSON.stringify(await list(model)) !== JSON.stringify(refs) || !await allowed()) return unavailable;
      if (samples) return { sources, samples, note: "Only linkedPointSamples reads mesh elevations. Linked clash checks and surfacesAt use bounds. Verify partial or ambiguous samples." };
      return { sources, note: `Hosted IFC review uses viewer geometry bounds only. ${count} indexed, ${skipped} skipped. Check precise clearances separately.` };
    } catch { return unavailable; }
  };
}
