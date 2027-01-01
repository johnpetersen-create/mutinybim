// SPDX-License-Identifier: Apache-2.0
// Stand in for a native solver that leaves case files behind on termination.
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

process.once("message",async ({hold,crash})=>{
  const root = tmpdir();
  if (!basename(root).startsWith("mutiny-room-worker-")) process.exit(1);
  await writeFile(join(root,"case.dat"),"temporary solver input",{flag:"wx"});
  if (crash) process.exit(1);
  if (hold) setInterval(()=>{},60000);
  else process.send({root},()=>process.exit(0));
});
