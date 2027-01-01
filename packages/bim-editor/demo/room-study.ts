// SPDX-License-Identifier: Apache-2.0
// Server-only. The browser proposes a room. Only the host chooses the head,
// supplemental conditions, worker, publication directory and approval key.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { ModelState } from "@permitzip/bim-kernel";
import { roomFieldBinding } from "@permitzip/bim-pack-mechanical";
import { readRoomField, ROOM_FIELD_FILE_LIMIT } from "@permitzip/bim-pack-thermal";
import { matchesStudy, roomStudyIdentity, studyMinutes } from "../src/contracts/room-study-intent";
import { publishRoomField } from "./room-field-store";
import { studyWorker, type Intent, type RunWorker } from "./room-study-worker";

interface Access {
  owner: string;
  copyId: string;
  current(): Promise<ModelState | null | undefined>;
}
type Status = "preparing" | "review" | "running" | "qualified" | "published" | "stale" | "cancelled" | "failed";
type Result = { code: number; body: Record<string, unknown> };
interface Job {
  owner: string;
  id: string;
  intent: Intent;
  status: Status;
  fingerprint: string;
  hash: string;
  controller: AbortController;
  summary?: Record<string,unknown>;
  field?: string;
  publishing?: boolean;
  message?: string;
}

function record(value: unknown): value is Record<string,unknown> {
  return typeof value==="object" && value!==null && !Array.isArray(value);
}
function matches(body: Record<string,unknown>, ...keys: string[]) {
  return Object.keys(body).length===keys.length && keys.every(key=>Object.hasOwn(body,key));
}
function error(code: number, message: string): Result { return {code,body:{error:message}}; }
const invalid = () => error(400,"Select a room and prepare a new study.");
const stale = () => error(409,"The model or access changed. Prepare a new study.");
const busy = () => error(409,"A study is already in progress. Finish or cancel it first.");
// All user-visible guidance is local. Never echo worker text or solver paths.
function failureMessage(code: unknown) {
  switch (code) {
    case "study-timeout": return "The study reached its time limit. Check solver capacity and the number of fluid cells before preparing another run.";
    case "interval-timeout": return "An exchange interval reached its time limit. Review the smallest cells and solver load before preparing another run.";
    case "trial-limit": return "The solvers exhausted the trial limit before convergence. Check terminal flow balance, opening pressures and heat loads.";
    case "air-loop-balance": return "EnergyPlus air flows disagree. Check each handler against the sum of its branches, supply against return, and outdoor intake against relief throughout the study.";
    case "hvac-heat": return "Heat measured at the CFD terminals disagrees with EnergyPlus. Check the supply and return paths, zone mixing, loads and startup conditions.";
    case "refinement": return "The mesh, time step or mean air temperature comparison failed. Review the flow, heat balance and any turbulence, moisture or glazing assumptions.";
    default: return "No qualified two-way result. Check the solver environment, time steps, mesh and heat balance.";
  }
}

// Read the limits from the approved snapshot. The worker may report only
// measured values and cannot replace those limits or supply display text.
const measured = z.number().finite().nonnegative();
const comparison = {
  heatFraction:"surface heat", openingFraction:"opening flow", terminalFraction:"terminal mass or heat transfer",
  hvacFraction:"HVAC operation", turbulenceFraction:"air speed or turbulent kinetic energy",
  humidityFraction:"moisture balance", solarFraction:"solar exchange", temperatureK:"temperature",
};
const issueReport = z.union([
  z.strictObject({metric:z.literal("airDifferenceK"),value:measured}),
  z.strictObject({axis:z.enum(["mesh","time"]),interval:z.int().min(1).max(48),
    metric:z.enum(["heatFraction","openingFraction","terminalFraction","hvacFraction",
      "turbulenceFraction","humidityFraction","solarFraction","temperatureK"]),value:measured}),
]);

// Only display a measured exceedance of the approved limit. A malformed
// report gets the same generic refusal as an older worker.
function comparisonMessage(data: unknown, summary: Record<string,unknown> | undefined) {
  const parsed = issueReport.safeParse(data);
  const {protocol,spec} = summary ?? {};
  if (!parsed.success || !record(protocol) || !record(spec)) return;
  const issue = parsed.data;
  if (issue.metric==="airDifferenceK") {
    const limit = protocol.airDifferenceK;
    if (typeof limit==="number" && limit>0 && issue.value>limit) {
      return "Mean air temperature differed between solvers by "+issue.value.toFixed(4)+" K (limit "+limit+" K). Review heat sources and zone mixing.";
    }
    return;
  }
  if (typeof spec.intervals!=="number" || issue.interval>spec.intervals) return;
  const temperature = issue.metric==="temperatureK";
  const limit = temperature ? protocol.refinementK : issue.axis==="mesh" ? protocol.meshFraction : protocol.timeFraction;
  if (typeof limit!=="number" || !(limit>0 && issue.value>limit)) return;
  const format = (value: number)=>temperature ? value.toFixed(4)+" K" : (100*value).toFixed(2)+"%";
  return "In minute "+issue.interval+", "+comparison[issue.metric]+" changed by "+format(issue.value)+
    (issue.axis==="mesh" ? " across meshes" : " across time steps")+" (limit "+format(limit)+"). "+
    "Check the mesh, terminal paths and boundary conditions before another run.";
}

const verification = z.strictObject({
  peakCo:measured, airDifferenceK:measured, meshFraction:measured, timeFraction:measured,
  wallYPlus:z.strictObject({min:measured,max:measured}).optional(),
  humidity:z.strictObject({minRelativeHumidityPct:measured.gt(0).lt(100),
    maxRelativeHumidityPct:measured.gt(0).lt(100),maxDewPointK:measured.gt(0).lt(340)}).optional(),
  solar:z.strictObject({peakIncidentW:measured,peakTransmittedW:measured,transmittedJ:measured}).optional(),
});
function verificationMessage(values: unknown, summary: Record<string,unknown> | undefined) {
  const {timeControl,protocol} = summary ?? {};
  if (!record(timeControl) || !record(protocol)) throw Error("Missing solver limits.");
  const checks = verification.parse(values);
  const limits = verification.parse({peakCo:timeControl.maxCo,airDifferenceK:protocol.airDifferenceK,
    meshFraction:protocol.meshFraction,timeFraction:protocol.timeFraction});
  for (const key of ["peakCo","airDifferenceK","meshFraction","timeFraction"] as const) {
    if (limits[key]<=0 || checks[key]>limits[key]) throw Error("Outside the approved solver limits.");
  }
  const spec = summary?.spec;
  const {wallYPlus,humidity,solar} = checks;
  if (!record(spec) || !!wallYPlus!==!!spec.withTurbulence || !!humidity!==!!spec.withHumidity ||
      !!solar!==!!spec.withSolar || (wallYPlus && wallYPlus.min>wallYPlus.max) ||
      (humidity && humidity.minRelativeHumidityPct>humidity.maxRelativeHumidityPct) ||
      (solar && (solar.peakTransmittedW>solar.peakIncidentW+1e-6 || typeof spec.intervals!=="number" ||
        solar.transmittedJ>solar.peakTransmittedW*60*spec.intervals+1e-6 ||
        solar.transmittedJ+1e-6<solar.peakTransmittedW*60))) {
    throw Error("Missing or inconsistent physics measurements.");
  }
  return "Peak Courant "+checks.peakCo.toFixed(3)+" (limit "+limits.peakCo+"). "+
    "Peak mean air difference "+checks.airDifferenceK.toFixed(3)+" K (limit "+limits.airDifferenceK+" K). "+
    "Largest changes by mesh "+(100*checks.meshFraction).toFixed(1)+"% (limit "+(100*limits.meshFraction)+"%) "+
    "and time step "+(100*checks.timeFraction).toFixed(1)+"% (limit "+(100*limits.timeFraction)+"%). "+
    (wallYPlus ? "Wall y+ range "+wallYPlus.min.toFixed(1)+"–"+wallYPlus.max.toFixed(1)+". Check wall-function applicability. " : "")+
    (humidity ? "Zone RH "+humidity.minRelativeHumidityPct.toFixed(1)+"–"+humidity.maxRelativeHumidityPct.toFixed(1)+
      "%. Peak dew point "+(humidity.maxDewPointK-273.15).toFixed(1)+" °C. " : "")+
    (solar ? "Peak incident solar "+solar.peakIncidentW.toFixed(1)+" W. Peak transmitted "+solar.peakTransmittedW.toFixed(1)+
      " W. Total transmitted "+(solar.transmittedJ/3600).toFixed(2)+" Wh. " : "")+
    "Numerical checks only. Confirm that the assumptions and operating conditions match the project.";
}
const response = (job: Job): Result => ({code:200,body:{
  jobId:job.id,revision:job.intent.revision,status:job.status,fingerprint:job.fingerprint,
  ...((job.status==="review" || job.status==="qualified") && {summary:job.summary}),
  ...(job.message && {message:job.message}),
}});

function operator(key: unknown, expected: string) {
  if (typeof key!=="string" || Buffer.byteLength(key)!==Buffer.byteLength(expected)) return false;
  return timingSafeEqual(Buffer.from(key),Buffer.from(expected));
}

export function roomStudyRequest(req: IncomingMessage, origin: string, local=false) {
  if (req.method!=="POST" || req.headers.origin!==origin || req.headers.authorization ||
      req.headers["content-type"]?.split(";")[0]?.trim()!=="application/json" ||
      (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"]!=="same-origin")) return false;
  if (!local) return origin.startsWith("https://");
  const url = new URL(origin);
  return req.headers.host===url.host && ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    ["127.0.0.1","localhost","[::1]"].includes(url.hostname);
}

// The protected operator directory is independent of uploaded files or
// releases. An existing but stale supplement must never silently disappear.
async function schedule(root: string | undefined, intent: Intent): Promise<unknown> {
  if (!root) return;
  const path = join(root,Buffer.from(intent.modelId).toString("base64url")+".json");
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e: unknown)=>{
    if (record(e) && e.code==="ENOENT") return null;
    throw e;
  });
  if (!file) return;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size>1_000_000) throw Error("Invalid schedule.");
    const buffer = Buffer.alloc(stat.size);
    const {bytesRead} = await file.read(buffer,0,stat.size,0);
    if (bytesRead!==stat.size || (await file.stat()).size!==stat.size) throw Error("Incomplete schedule.");
    const data: unknown = JSON.parse(buffer.toString("utf8"));
    const start = intent.study?.start ?? 0;
    if (!record(data) || !(matches(data,"modelId","revision","spaceId","openings","start")
          ? data.start===start : start===0 && matches(data,"modelId","revision","spaceId","openings")) ||
        data.modelId!==intent.modelId || data.spaceId!==intent.spaceId || data.revision!==intent.revision ||
        !Array.isArray(data.openings)) throw Error("Incorrect schedule.");
    return data.openings;
  } finally { await file.close(); }
}

async function snapshot(access: Access, intent: Intent, root?: string) {
  const model = await access.current();
  if (!model || model.modelId!==access.copyId || model.modelId!==intent.modelId ||
      model.revision!==intent.revision || model.elements[intent.spaceId]?.kind!=="space") throw Error("Stale study.");
  const openings = await schedule(root,intent);
  const task = {model,intent,...(openings!==undefined && {openings})};
  const data = JSON.stringify(task);
  if (Buffer.byteLength(data)>64_000_000) throw Error("Study too large.");
  return {task,hash:createHash("sha256").update(data).digest("hex")};
}

export function configuredRoomStudy() {
  const entry = process.env.MUTINYBIM_ROOM_WORKER;
  const key = process.env.MUTINYBIM_ROOM_OPERATOR;
  const root = process.env.MUTINYBIM_ROOM_RELEASES;
  const inputs = process.env.MUTINYBIM_ROOM_INPUTS;
  if (process.platform!=="linux" || !entry || !isAbsolute(entry) || !root || !isAbsolute(root) ||
      !key || !/^[!-~]{32,256}$/.test(key) || (inputs && (!isAbsolute(inputs) || inputs===root))) return null;
  const extended = process.env.MUTINYBIM_ROOM_LONG_RUN==="1";
  return new RoomStudy(studyWorker(entry,extended),root,key,inputs,extended);
}

/** One active job on a dedicated solver host. There is no public job list.
 * No unapproved solver input, field or partial result leaves the worker. */
export class RoomStudy {
  private job?: Job;
  constructor(private run: RunWorker, private root: string, private key: string, private inputs?: string, private extended = false) {}

  close() {
    if (this.job) this.stop(this.job,"cancelled");
  }

  private stop(job: Job, status: "stale" | "failed" | "cancelled" | "published") {
    job.status = status;
    job.controller.abort();
    delete job.field;
    delete job.summary;
    if (status!=="failed") delete job.message;
  }

  private expire(job: Job, state: Status, ms: number) {
    const timer = setTimeout(()=>{
      if (job.status!==state) return;
      if (state==="running") {
        job.message = failureMessage("study-timeout");
        this.stop(job,"failed");
      } else this.stop(job,"stale");
    },ms);
    timer.unref();
    job.controller.signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  }

  private async fresh(job: Job, access: Access) {
    const state = await snapshot(access,job.intent,this.inputs).catch(()=>null);
    if (this.job!==job || job.controller.signal.aborted) return null;
    if (state?.hash!==job.hash) {
      this.stop(job,"stale");
      return null;
    }
    return state.task;
  }

  private async prepare(access: Access, intent: Intent): Promise<Result> {
    const active = this.job;
    if (active && !active.controller.signal.aborted) {
      if (active.owner!==access.owner || active.intent.modelId!==intent.modelId ||
          active.status==="preparing" || active.publishing) return busy();
      const latest = await this.fresh(active,access);
      if (latest && active.intent.spaceId===intent.spaceId && active.intent.revision===intent.revision &&
          JSON.stringify(active.intent.study)===JSON.stringify(intent.study)) {
        return response(active);
      }
      if (this.job!==active || !active.controller.signal.aborted) return busy();
    }
    const job: Job = {owner:access.owner,id:randomUUID(),intent,status:"preparing",hash:"",
      fingerprint:"",controller:new AbortController()};
    this.job = job;
    this.expire(job,"preparing",90_000);
    try {
      const state = await snapshot(access,intent,this.inputs);
      job.hash = state.hash;
      const result = await this.run(state.task,job.controller.signal);
      if (!await this.fresh(job,access)) return stale();
      if (record(result) && result.needsOpenings) {
        this.stop(job,"failed");
        return error(422,"Ask the operator for opening schedules and pressure conditions for this saved room.");
      }
      if (!record(result) || !record(result.summary) || typeof result.summary.fingerprint!=="string" ||
          result.summary.modelId!==intent.modelId || result.summary.revision!==intent.revision ||
          !record(result.summary.spec) || result.summary.spec.spaceId!==intent.spaceId ||
          !matchesStudy(intent,result.summary.spec)) {
        this.stop(job,"failed");
        return error(422,"Review the room shell, site, clear areas, temperatures and balanced flows with room-terminals.");
      }
      job.summary = result.summary;
      job.fingerprint = result.summary.fingerprint;
      job.status = "review";
      this.expire(job,"review",600_000);
      return response(job);
    } catch {
      if (job.controller.signal.aborted && job.status==="stale") {
        return error(504,"Preparation timed out. Check the room worker load and prepare the study again.");
      }
      this.stop(job,"failed");
      return error(409,"Check the active model, opening inputs and room worker. Prepare a new study.");
    }
  }

  private async solve(job: Job, access: Access, task: Awaited<ReturnType<typeof snapshot>>["task"]) {
    job.status = "running";
    this.expire(job,"running",(1+studyMinutes(job.intent.study?.intervals ?? 2,this.extended))*60_000);
    let checking = false;
    const monitor = setInterval(()=>{
      if (checking || job.status!=="running") return;
      checking = true;
      void this.fresh(job,access).finally(()=>{ checking = false; });
    },5000);
    monitor.unref();
    try {
      const outcome = await this.run({...task,approval:job.fingerprint},job.controller.signal);
      const latest = await this.fresh(job,access);
      if (!latest) return;
      if (record(outcome) && outcome.stale) return this.stop(job,"stale");
      if (record(outcome) && outcome.failed === true) {
        if (record(outcome.stepLimit)) {
          const {minimum,ceiling} = outcome.stepLimit;
          if (typeof minimum === "number" && typeof ceiling === "number" &&
              Number.isSafeInteger(minimum) && Number.isSafeInteger(ceiling) && minimum>ceiling && ceiling>0) {
            job.message = "The Courant check estimates at least "+minimum+" air steps per interval. "+
              "The approved limit is "+ceiling+". Check the smallest cells, terminal flows and opening areas before preparing a new study.";
            return this.stop(job,"failed");
          }
        }
        const detail = outcome.failureCode==="refinement" && comparisonMessage(outcome.issue,job.summary);
        job.message = detail || failureMessage(outcome.failureCode);
        return this.stop(job,"failed");
      }
      if (!record(outcome) || !matches(outcome,"field","checks") || typeof outcome.field!=="string" ||
          Buffer.byteLength(outcome.field)>ROOM_FIELD_FILE_LIMIT) {
        throw Error("No qualified result.");
      }
      const field = readRoomField(JSON.parse(outcome.field),f=>roomFieldBinding(latest.model,f));
      // The field binding checks the model and room geometry. Compare the
      // solver case separately because the same room can have several cases.
      const reviewed = job.summary?.spec;
      if (!record(reviewed) || field.spaceId!==job.intent.spaceId || field.caseId!==reviewed.caseId) {
        throw Error("Wrong room or study case.");
      }
      // Playback times are relative to the approved start. Reject a short
      // prefix, even if the model geometry and physics summary still match.
      const cadence = z.int().min(1).max(32).parse(reviewed.playbackFrames);
      if (field.frames.length!==(job.intent.study?.intervals ?? 2)*cadence ||
          field.frames.some((frame,i)=>Math.abs(frame.endS-60*(i+1)/cadence)>1e-7)) {
        throw Error("Incomplete playback clock.");
      }
      job.message = verificationMessage(outcome.checks,job.summary);
      job.field = outcome.field;
      job.status = "qualified";
      this.expire(job,"qualified",600_000);
    } catch {
      if (!job.controller.signal.aborted) {
        job.message = failureMessage(undefined);
        this.stop(job,"failed");
      }
    } finally { clearInterval(monitor); }
  }

  async dispatch(access: Access, data: unknown, key?: unknown): Promise<Result> {
    if (!record(data) || !access.copyId || Buffer.byteLength(access.copyId)>160) return invalid();
    const {action,plan} = data;
    if (action==="prepare") {
      const proposed = roomStudyIdentity.safeParse(plan);
      if (!matches(data,"action","plan") || !proposed.success || proposed.data.modelId!==access.copyId) return invalid();
      return this.prepare(access,proposed.data);
    }
    const job = this.job;
    if (!job || job.intent.modelId!==access.copyId || job.id!==data.jobId || access.owner!==job.owner) {
      return error(404,"No such room study.");
    }
    if (action==="status" || action==="cancel") {
      if (!matches(data,"action","jobId")) return invalid();
      if (!job.controller.signal.aborted) {
        await this.fresh(job,access);
        if (action==="cancel" && !job.controller.signal.aborted && !job.publishing) this.stop(job,"cancelled");
      }
      return response(job);
    }
    if (!matches(data,"action","jobId","fingerprint") || (action!=="approve" && action!=="publish")) return invalid();
    if (!operator(key,this.key)) return error(403,"The operator key is required.");
    if (data.fingerprint!==job.fingerprint) return stale();
    const task = await this.fresh(job,access);
    if (!task) return stale();
    if (action==="approve" && job.status==="review") {
      void this.solve(job,access,task);
      return response(job);
    }
    if (action==="publish" && job.status==="qualified" && job.field && !job.publishing) {
      job.publishing = true;
      try {
        await publishRoomField(this.root,job.field,async()=>Boolean(await this.fresh(job,access)));
        this.stop(job,"published");
      } catch {
        if (!job.controller.signal.aborted) return error(503,"Check the private release directory and retry.");
      } finally { job.publishing = false; }
      return response(job);
    }
    return busy();
  }
}
