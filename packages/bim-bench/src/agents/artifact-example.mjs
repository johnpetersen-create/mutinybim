// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const workspace = process.env.MUTINYBENCH_WORKSPACE;
if (!workspace || process.env.MUTINYBENCH_REQUEST_ID !== "OUT-01") {
  throw new Error("Run this synthetic example with the MutinyBench artifact request set.");
}
const out = join(workspace, "out");
await mkdir(out, { recursive: true });
const dxf = [0, "SECTION", 2, "ENTITIES", 0, "LINE", 10, 100, 20, 200, 11, 1200, 21, 200, 0, "ENDSEC", 0, "EOF", ""].join("\n");
await writeFile(join(out, "overlay.dxf"), dxf, { flag: "wx" });
console.log(JSON.stringify({ reply: "Wrote one synthetic datum line." }));
