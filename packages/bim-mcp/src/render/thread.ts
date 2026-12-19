// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { Worker, type ResourceLimits, type TransferListItem } from "node:worker_threads";

/**
 * Start one render thread (`worker.ts`). The worker is TypeScript, so on a
 * host that runs this package from source (every host today) the thread
 * registers tsx before it loads the worker; a thread starts with none of its
 * parent's loaders. It starts with no command-line flags of its parent's.
 */

const WORKER_URL = new URL("./worker.ts", import.meta.url);

let loader: string | null | undefined;
function tsxLoader(): string | null {
  if (loader === undefined) {
    try {
      loader = createRequire(import.meta.url).resolve("tsx/esm/api");
    } catch {
      loader = null;
    }
  }
  return loader;
}

export function startRenderThread(workerData: unknown, options: { readonly transferList?: readonly TransferListItem[]; readonly resourceLimits?: ResourceLimits } = {}): Worker {
  const needsTsx = WORKER_URL.pathname.endsWith(".ts");
  const tsx = needsTsx ? tsxLoader() : null;
  if (needsTsx && !tsx) throw new Error("This host can't start the render job: it runs from TypeScript source without tsx installed.");
  const boot = [
    tsx ? `require(${JSON.stringify(tsx)}).register();` : "",
    `import(${JSON.stringify(WORKER_URL.href)}).catch((err) => {`,
    `  require("node:worker_threads").parentPort.postMessage({ ok: false, message: "The render job couldn't start: " + (err && err.message ? err.message : String(err)) });`,
    `});`,
  ].join("\n");
  return new Worker(boot, {
    eval: true,
    workerData,
    execArgv: [],
    ...(options.transferList ? { transferList: [...options.transferList] } : {}),
    ...(options.resourceLimits ? { resourceLimits: options.resourceLimits } : {}),
  });
}
