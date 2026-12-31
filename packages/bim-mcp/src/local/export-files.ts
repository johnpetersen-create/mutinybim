// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseContentDigest, type ModelState } from "@permitzip/bim-kernel";
import type { LocalMeshFiles } from "./mesh-files";
import type { ScriptFileExporter } from "../host";
import type { PresentationRenderer } from "../render/job";
import { printPdfsApart, renderViewsApart } from "../render/views";
import { exportScriptRequests } from "../scripts/export-files";

/** The folder-safe model name the local exporter files under. */
const safeModelOf = (args: { readonly model_id?: string }, model: ModelState) => (args.model_id || model.modelId || "model").replace(/[^A-Za-z0-9._-]/g, "_");

/**
 * The project ID the local exporter gives writers: the caller's project, else the model's folder name. The check
 * before approval uses it too, so it works out the GlobalIds the file will have (#2786).
 */
export function localExportProjectId(args: { readonly project_id: string; readonly model_id?: string }, model: ModelState): string {
  return args.project_id || safeModelOf(args, model);
}

/**
 * Local MCP host exporter: writes exported 3D/BIM files under `outDir/<modelId>/`
 * and returns the absolute path in the run or approved apply's `exported_files`.
 * PDFs are drawn in a process apart, so a long sheet set never holds up the server.
 *
 * @param outDir - Folder the files are written under. Defaults to `<tmpdir>/mutinybim-exports`.
 * @param now - The clock that stamps each file name. Defaults to the system clock.
 * @param renderer - Who makes presentation renders (a render machine's client). Defaults to a render job on this computer.
 * @param loadMeshes - Load file-backed shapes for a local dev server before a mesh export.
 * @returns The host's `exportFiles` hook.
 */
export function localScriptFileExporter(outDir: string = path.join(/*turbopackIgnore: true*/ tmpdir(), "mutinybim-exports"), now: () => Date = () => new Date(), renderer?: PresentationRenderer, loadMeshes?: LocalMeshFiles["load"]): ScriptFileExporter {
  const root = path.resolve(/*turbopackIgnore: true*/ outDir);
  return async (_extra, args, model, requests, context) => {
    if (loadMeshes) await loadMeshes(model, requests, context?.signal);
    const safeModel = safeModelOf(args, model);
    const dir = path.join(/*turbopackIgnore: true*/ root, safeModel);
    await mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
    return exportScriptRequests(model, requests, {
      previewStill: context?.approvedWrite === false,
      project: { id: localExportProjectId(args, model) },
      pdfPrinter: printPdfsApart,
      imageRenderer: renderViewsApart,
      ...(context?.linkedSources?.length ? { linked3d: context.linkedSources } : {}),
      ...(context?.signal ? { signal: context.signal } : {}),
      ...(renderer ? { renderer } : {}),
      async persist(artifact) {
        const stamp = now().toISOString().replace(/[:.]/g, "-");
        // A batch saves back to back within one millisecond: the content hash keeps two files apart.
        const digestPrefix = parseContentDigest(artifact.digest)?.hex.slice(0, 8) ?? artifact.sha256.slice(0, 8);
        const filePath = path.join(/*turbopackIgnore: true*/ dir, `${stamp}-${digestPrefix}-${artifact.fileName}`);
        await writeFile(/*turbopackIgnore: true*/ filePath, artifact.bytes);
        return { filePath };
      },
    });
  };
}
