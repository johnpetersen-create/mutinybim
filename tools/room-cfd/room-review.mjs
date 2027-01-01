// SPDX-License-Identifier: Apache-2.0
// Trusted local operator entry point. Never expose this process to BIMScript.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { liveHVACSchema } from "./live-hvac.mjs";
import { jetSpec, liveJetSpec } from "./jet-profile.mjs";
import { terminalSpec } from "./terminal-ports.mjs";
import { radiationSpec } from "./occupied-radiation.mjs";
import { occupiedSelection } from "./occupied-sampling.mjs";
import { reviewedExchange } from "./reviewed-exchange.mjs";

const id = z.string().min(1).max(256);
const revision = z.int().nonnegative();
const dictionary = z.record(z.string(),z.unknown());
const binding = z.strictObject({
  model:z.looseObject({modelId:id,revision,elements:dictionary,connections:z.array(z.unknown()),settings:dictionary}),
  source:z.strictObject({modelId:id,revision,spaceId:id,caseId:id,zone:id}),
  epJSON:z.looseObject({Zone:dictionary}),
  terminals:terminalSpec.optional(),
  liveHVAC:liveHVACSchema.optional(),
  jets:z.union([jetSpec,liveJetSpec]).optional(),
  occupied:occupiedSelection.optional(),
  radiation:radiationSpec.optional(),
  epw:z.string().min(1).optional(),
});

export function load(file,limit) {
  const fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const {size} = stat;
    if (!stat.isFile() || !size || size>limit) throw Error("Check input file type and size.");
    const buf = Buffer.alloc(size);
    let n = 0;
    while (n<size) {
      const count = readSync(fd,buf,n,size-n,null);
      if (!count) throw Error("Incomplete file.");
      n += count;
    }
    if (fstatSync(fd).size !== size) throw Error("File changed while reading.");
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf));
  } finally {
    closeSync(fd);
  }
}

export function currentCase(file) {
  const parsed = binding.safeParse(load(file,64_000_000));
  if (!parsed.success) throw Error("Check the local room binding.");
  const {model,source,epJSON,epw,terminals,liveHVAC,jets} = parsed.data;
  if (model.modelId !== source.modelId || model.revision !== source.revision ||
      model.elements[source.spaceId]?.kind !== "space" || model.elements[source.spaceId].id !== source.spaceId ||
      Object.keys(epJSON.Zone).length !== 1 || Object.keys(epJSON.Zone)[0] !== source.zone) {
    throw Error("The thermal export and current space do not match.");
  }
  return {model,caseId:source.caseId,spaceId:source.spaceId,epJSON,epw,occupied:parsed.data.occupied,
    radiation:parsed.data.radiation,...(terminals && {terminals}),...(jets && {jets}),...(liveHVAC && {liveHVAC})};
}

// Encode all case text as data. Escape bidi controls as well as terminal controls.
function printable(value) {
  return JSON.stringify(value,null,2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    c => "\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
}

export function roomSummary(receipt) {
  const {epJSON,epw,...summary} = receipt;
  return {...summary,zone:Object.keys(epJSON.Zone),surfaces:Object.keys(epJSON["BuildingSurface:Detailed"] ?? {}),
    weather:epw ? epw.split("\n",1)[0].slice(0,256) : "Design day",clock:epJSON.Timestep};
}

export async function terminalReview(receipt,signal) {
  return confirmSummary(receipt,signal,roomSummary);
}

export async function confirmSummary(receipt,signal,summary) {
  const {stdin,stderr} = process;
  if (!stdin.isTTY || !stderr.isTTY) throw Error("Approval requires a local operator terminal.");
  stderr.write(printable(summary(receipt))+"\n");
  stderr.write("Verify the case file, boundary mapping, weather, loads and resource limits.\n");
  const prompt = createInterface({input:stdin,output:stderr,terminal:true});
  const stop = new AbortController();
  prompt.once("SIGINT",() => stop.abort());
  prompt.once("close",() => stop.abort());
  try {
    const answer = await prompt.question("To run, enter the fingerprint above. Anything else declines. ",
      {signal:AbortSignal.any([signal,stop.signal])});
    return answer === receipt.fingerprint ? answer : null;
  } finally {
    prompt.close();
  }
}

export async function localStudy(planFile,caseFile,signal) {
  // The only untrusted input is a bounded copy of the agent's report value.
  // reviewedExchange owns its strict schema and re-derives the grid and limits.
  const plan = load(planFile,16_384);
  const job = reviewedExchange(plan,{current:() => currentCase(caseFile),review:terminalReview},signal);
  const timer = setInterval(job.read,5000);
  try {
    await job.done;
    return job.read();
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  if (process.argv.length !== 4 || !process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write("Use a human terminal: node --import tsx tools/room-cfd/room-review.mjs plan.json current.json\n");
    process.exitCode = 2;
    return;
  }
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  try {
    const result = await localStudy(process.argv[2],process.argv[3],cancel.signal);
    process.stdout.write(JSON.stringify(result)+"\n");
    if (result.status !== "complete" || !result.result.qualified) process.exitCode = 1;
  } catch {
    process.stderr.write("No study released. Check the plan, case file, permissions and active room.\n");
    process.exitCode = 1;
  } finally {
    process.off("SIGINT",stop);
    process.off("SIGTERM",stop);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
