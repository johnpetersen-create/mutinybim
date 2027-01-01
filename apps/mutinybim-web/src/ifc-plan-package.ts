// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BuildOptions } from "esbuild";

async function bundle(entry: string, options: BuildOptions) {
  const { build } = await import("esbuild");
  const result = await build({
    ...options, entryPoints: [entry],
    platform: "node", target: "node22", format: "esm", bundle: true, write: false,
  });
  const [worker] = result.outputFiles;
  if (!worker) throw new Error(`The IFC worker build made no file for ${entry}.`);
  return worker.contents;
}

// Only trusted source is compiled. Keep web-ifc next to its Node WASM file,
// even when the worker runs from an otherwise empty private scratch folder.
async function bundlePlan() {
  const webIfc = pathToFileURL(createRequire(import.meta.url).resolve("web-ifc")).href;
  return bundle(fileURLToPath(new URL("./ifc-plan-worker.ts", import.meta.url)), {
    plugins: [{ name: "local-web-ifc", setup(builder) {
      builder.onResolve({ filter: /^web-ifc$/ }, () => ({ path: webIfc, external: true }));
    } }],
  });
}

// The image builds this once as root. A source checkout uses the same build,
// sharing only the code bytes across requests, never the IFC or the process.
let code: Promise<Uint8Array> | undefined;
export async function packagePlanWorker(folder: string): Promise<string> {
  code ??= bundlePlan().catch(error => { code = undefined; throw error; });
  const file = join(folder, "ifc-plan-worker.mjs");
  await writeFile(file, await code, { flag: "wx", mode: 0o444 });
  return file;
}

const readerSource = () => createRequire(import.meta.url).resolve("@permitzip/bim-devserver/src/linked-read.ts");
const readerFile = (folder: string) => join(folder, "linked-read.mjs");

// Image only. Writing fails if an older copy is there, so the image can't ship a stale reader.
export async function packageLinkedReader(folder: string): Promise<string> {
  const file = readerFile(folder);
  const bytes = await bundle(readerSource(), { keepNames: true });
  await writeFile(file, bytes, { flag: "wx", mode: 0o444 });
  return file;
}

export function linkedReaderLaunch(folder = fileURLToPath(new URL(".", import.meta.url))) {
  const file = readerFile(folder);
  return existsSync(file) ? { worker: file, loader: [] } : { worker: readerSource(), loader: ["--import", "tsx"] };
}
