import { open } from "node:fs/promises";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { checkPinnedIfcIds, MAX_PINNED_IFC_BYTES, MAX_PINNED_IDS_BYTES, SHA256, type IdsCheckResult } from "./ifc-ids-check";

const USAGE = "node --import tsx scripts/bim/check-ifc-ids.mts <issued.ifc> <requirement.ids> --ifc-sha256 <recorded hash> --ids-sha256 <recorded hash>";
const TIMEOUT_MS = 15_000;

interface Work {
  readonly ifc: string;
  readonly ids: string;
  readonly pins: { readonly ifcSha256: string; readonly idsSha256: string };
}
type Reply = IdsCheckResult | { readonly status: "not-checked"; readonly code: "input-or-worker"; readonly reason: string };

async function boundedFile(path: string, label: string, limit: number): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error(`${label} must be a regular file no larger than ${limit / 1024} KiB.`);
    const bytes = new Uint8Array(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size !== stat.size) throw new Error(`${label} changed while it was read.`);
    return bytes.subarray(0, size);
  } finally { await file.close(); }
}

async function check(work: Work): Promise<IdsCheckResult> {
  const [ifc, ids] = await Promise.all([
    boundedFile(work.ifc, "The issued IFC", MAX_PINNED_IFC_BYTES),
    boundedFile(work.ids, "The supplied IDS", MAX_PINNED_IDS_BYTES),
  ]);
  return checkPinnedIfcIds(ifc, ids, work.pins);
}

function inWorker(work: Work): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: work, resourceLimits: { maxOldGenerationSizeMb: 384 } });
    const timer = setTimeout(() => {
      reject(new Error("The verification exceeded 15 seconds."));
      void worker.terminate();
    }, TIMEOUT_MS);
    worker.once("message", (reply: Reply) => { clearTimeout(timer); resolve(reply); });
    worker.once("error", (error) => { clearTimeout(timer); reject(error); });
    worker.once("exit", () => { clearTimeout(timer); reject(new Error("The verification worker did not return a result.")); });
  });
}

function notChecked(error: unknown): Reply {
  return { status: "not-checked", code: "input-or-worker", reason: error instanceof Error ? error.message : String(error) };
}

if (isMainThread) {
  let reply: Reply;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { "ifc-sha256": { type: "string" }, "ids-sha256": { type: "string" } },
    });
    const [ifc, ids] = positionals;
    const ifcSha256 = values["ifc-sha256"];
    const idsSha256 = values["ids-sha256"];
    if (!ifc || !ids || positionals.length !== 2 || !ifcSha256 || !idsSha256 || !SHA256.test(ifcSha256) || !SHA256.test(idsSha256)) throw new Error(USAGE);
    reply = await inWorker({ ifc, ids, pins: { ifcSha256, idsSha256 } });
  } catch (error) { reply = notChecked(error); }
  console.log(JSON.stringify(reply, null, 2));
  process.exitCode = reply.status === "pass" ? 0 : reply.status === "fail" ? 1 : 2;
} else {
  try { parentPort?.postMessage(await check(workerData as Work)); }
  catch (error) { parentPort?.postMessage(notChecked(error)); }
}
