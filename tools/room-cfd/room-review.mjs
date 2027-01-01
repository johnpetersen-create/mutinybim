// SPDX-License-Identifier: Apache-2.0
// Trusted local operator entry point. Never expose this process to BIMScript.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { roomModel } from "./room-request.mjs";
import { liveHVACSchema } from "./live-hvac.mjs";
import { jetSpec, liveJetSpec } from "./jet-profile.mjs";
import { openingSpec } from "./dynamic-openings.mjs";
import { modelTerminalSpec } from "./model-terminals.mjs";
import { terminalSpec } from "./terminal-ports.mjs";
import { radiationSpec } from "./occupied-radiation.mjs";
import { occupiedSelection } from "./occupied-sampling.mjs";
import { roomFieldBinding } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { projectRoomField, ROOM_FIELD_FILE_LIMIT } from "../../packages/bim-pack-thermal/src/room-field.ts";
import { reviewedExchange, roomSnapshot } from "./reviewed-exchange.mjs";

const id = z.string().min(1).max(256);
const revision = z.int().nonnegative();
const dictionary = z.record(z.string(),z.unknown());
const binding = z.strictObject({
  model:roomModel,
  source:z.strictObject({modelId:id,revision,spaceId:id,caseId:id,zone:id}),
  epJSON:z.looseObject({Zone:dictionary}),
  terminals:terminalSpec.optional(),
  modelTerminals:modelTerminalSpec.optional(),
  openings:openingSpec.optional(),
  liveHVAC:liveHVACSchema.optional(),
  jets:z.union([jetSpec,liveJetSpec]).optional(),
  occupied:occupiedSelection.optional(),
  playbackFrames:z.int().min(1).max(32).optional(),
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

export function currentCase(file,fromModel=false) {
  const data = load(file,64_000_000);
  // A native snapshot alone is sufficient. The host validates any wrapper
  // supplements separately, without accepting an HVAC or epJSON override.
  if (fromModel) return data?.modelId && !data.model ? {model:data} : data;
  const parsed = binding.safeParse(data);
  if (!parsed.success) throw Error("Check the local room binding.");
  const {model,source,epJSON,epw,terminals,liveHVAC,jets} = parsed.data;
  if (model.modelId !== source.modelId || model.revision !== source.revision ||
      model.elements[source.spaceId]?.kind !== "space" || model.elements[source.spaceId].id !== source.spaceId ||
      Object.keys(epJSON.Zone).length !== 1 || Object.keys(epJSON.Zone)[0] !== source.zone) {
    throw Error("The thermal export and current space do not match.");
  }
  return {model,caseId:source.caseId,spaceId:source.spaceId,epJSON,epw,occupied:parsed.data.occupied,
    ...(parsed.data.modelTerminals && {modelTerminals:parsed.data.modelTerminals}),
    ...(parsed.data.openings && {openings:parsed.data.openings}),
    playbackFrames:parsed.data.playbackFrames,radiation:parsed.data.radiation,...(terminals && {terminals}),...(jets && {jets}),...(liveHVAC && {liveHVAC})};
}

// Encode all case text as data. Escape bidi controls as well as terminal controls.
function printable(value) {
  return JSON.stringify(value,null,2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    c => "\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
}

export function roomSummary(receipt) {
  const {epJSON,epw,...summary} = receipt;
  return {...summary,...(receipt.hvacReview && {derivedInputs:epJSON}),zone:Object.keys(epJSON.Zone),surfaces:Object.keys(epJSON["BuildingSurface:Detailed"] ?? {}),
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

// Keep model elements, solver settings and authorization out of the viewer.
export function viewerFile(record,model) {
  if (record.status!=="complete" || record.result?.mode!=="two-way" || record.result.qualified!==true) {
    throw Error("Only a qualified two-way study can release a 3D field.");
  }
  const playback = projectRoomField(record.result.playback);
  const binding = roomFieldBinding(model,playback);
  const text = JSON.stringify({format:"mutiny-room-field-v1",binding,playback});
  if (Buffer.byteLength(text)>ROOM_FIELD_FILE_LIMIT) throw Error("Reduce the field size before export.");
  return text;
}

export async function localStudy(planFile,caseFile,signal,html=false,viewer=false) {
  // The only untrusted input is a bounded copy of the agent's report value.
  // reviewedExchange owns its strict schema and re-derives the grid and limits.
  const plan = load(planFile,16_384);
  if ((html || viewer) && !plan.spec?.playbackFrames) throw Error("Request playback before exporting a section.");
  if (plan.spec?.withModelHVAC || (plan.spec?.withOpenings && plan.spec.playbackFrames)) {
    const {installFirstPartyAddOns} = await import("@permitzip/bim-first-party");
    installFirstPartyAddOns();
  }
  const readCase = () => currentCase(caseFile,plan.spec?.withModelHVAC);
  const job = reviewedExchange(plan,{current:readCase,review:terminalReview},signal);
  const timer = setInterval(job.read,5000);
  try {
    const record = await job.done;
    if (viewer && record.status==="complete" && record.result.qualified) {
      const current = readCase();
      if (roomSnapshot(plan,()=>current).fingerprint!==record.fingerprint) return {status:"stale"};
      const text = viewerFile(record,current.model);
      const latest = job.read();
      return latest.status==="complete" ? {status:"complete",viewer:text} : latest;
    }
    if (html && record.status==="complete" && record.result.qualified && record.result.playback) {
      const {renderFieldReport} = await import("./field-report.mjs");
      const page = renderFieldReport(record.result.playback);
      const latest = job.read();
      if (latest.status==="complete") return {status:"complete",html:page};
      return latest;
    }
    return job.read();
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  const html = process.argv.length===5 && process.argv[4]==="--html";
  const publish = process.argv.length===5 && process.argv[4]==="--publish";
  const viewer = publish || (process.argv.length===5 && process.argv[4]==="--viewer");
  if ((!html && !viewer && process.argv.length !== 4) || !process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write("Use a human terminal: node --import tsx tools/room-cfd/room-review.mjs plan.json current.json [--html|--viewer|--publish]\n");
    process.exitCode = 2;
    return;
  }
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  try {
    if (publish && !process.env.MUTINYBIM_ROOM_RELEASES) throw Error("Set a private release directory.");
    if (publish) process.stderr.write("This will share the field with readers of this model copy.\n");
    const result = await localStudy(process.argv[2],process.argv[3],cancel.signal,html,viewer);
    if (html || viewer) {
      const output = html ? result.html : result.viewer;
      if (result.status!=="complete" || !output) {
        process.stderr.write("No qualified playback. Check field approval and numerical diagnostics.\n");
        process.exitCode = 1;
        return;
      }
      if (publish) {
        const { publishRoomField } = await import("../../packages/bim-editor/demo/room-field-store.ts");
        await publishRoomField(process.env.MUTINYBIM_ROOM_RELEASES,output);
        process.stdout.write("Released. Open Room CFD in 3D in Thermal and Loads.\n");
      } else process.stdout.write(output);
      return;
    }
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
