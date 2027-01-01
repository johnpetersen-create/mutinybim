// SPDX-License-Identifier: Apache-2.0
// Offline operator entry point. Case files come from the trusted publisher.
import { pathToFileURL } from "node:url";
import { confirmSummary, currentCase, load, roomSummary } from "./room-review.mjs";
import { reviewedInterzone } from "./reviewed-interzone.mjs";

export async function localInterzone(planFile,files,signal) {
  if (files.length<2 || files.length>4) throw Error("Supply two to four case files in plan order.");
  const plan = load(planFile,65536);
  const job = reviewedInterzone(plan,{
    current:()=>files.map(file=>currentCase(file)),
    review:(receipt,active)=>confirmSummary(receipt,active,({rooms,...summary})=>
      ({...summary,rooms:rooms.map(roomSummary)})),
  },signal);
  const timer = setInterval(job.read,5000);
  try {
    await job.done;
    return job.read();
  } finally {
    clearInterval(timer);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  try {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw Error("Use a local operator terminal.");
    const result = await localInterzone(process.argv[2],process.argv.slice(3),cancel.signal);
    process.stdout.write(JSON.stringify(result)+"\n");
    if (result.status!=="complete" || !result.result.qualified) process.exitCode = 1;
  } catch {
    process.stderr.write("No study released. Check the human terminal, plan and ordered authorized case files.\n");
    process.exitCode = 2;
  } finally {
    process.off("SIGINT",stop);
    process.off("SIGTERM",stop);
  }
}
