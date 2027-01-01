import { fpTeeCommand, readTee, validateTeeMarkers } from "./fp-tee";
import { valveLoss, transitionLoss, checkBodyLinks } from "./fp-fittings";
import { evaluateFpSupply, fpSupplyCommand, supplyMarginCoverage, supplySchema } from "./fp-supply";
import { z } from "zod";
import { auditWet } from "./fp-evidence";
import { formScheduleSupport, isDoubleBranch, contentDigestOfSync, parseContentDigest, utf8Bytes, copyPlainData, rederiveHosted, canonicalJson, commandSchema, isLiveElement, elementsOfKind, runEndOf, pipeDesignSchema, pipeDims, segmentLength3, portInfoIn, resolveConnectors, connectorRunFit, fittingFamily, familyMismatch, paramIssue, jointIssue, branchFitMessage, systemRules, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { readFpDevices } from "./fp-devices";
import { solveWet, type Edge, type Pipe } from "./fp-tree";

interface Study { snapshotDigest: string; modelId: string; revision: number; systemId: string }
const target = z.strictObject({systemId:z.string().min(1)});
export const snapshotDigestSchema = z.string().refine(value => {
  const alg = parseContentDigest(value)?.alg;
  return alg === "sha384" || alg === "sha512";
});
const studySchema: z.ZodType<Study> = target.extend({
  modelId:z.string().min(1),
  revision:z.number().int().nonnegative(),
  snapshotDigest:snapshotDigestSchema,
});

function digest(value: unknown, algorithm: "sha384" | "sha512") {
  return contentDigestOfSync(utf8Bytes(canonicalJson(value)),algorithm);
}

/** The whole model's digest, in the algorithm of `pin` so the two can be compared. */
export function snapshotDigestOf(model: ModelState, pin?: string) {
  return digest(model,pin?.startsWith("sha384:") ? "sha384" : "sha512");
}

function calculate(model: ModelState, study: Study) {
  if (study.modelId !== model.modelId || study.revision !== model.revision)
    throw Error("STALE_STUDY Reconfirm model ID and revision");
  if (study.snapshotDigest !== snapshotDigestOf(model,study.snapshotDigest)) throw Error("STALE_SNAPSHOT Reconfirm the complete model");
  return solvePinned(model,study);
}

/**
 * The study behind a pin just made from this same immutable model, so its
 * digest isn't taken again. A pin from anywhere else goes through FP_SCHEDULE.
 */
export function solvePinned(model: ModelState, study: Study) {
  const { snapshotDigest } = study;
  const algorithm = snapshotDigest.startsWith("sha384:") ? "sha384" : "sha512";
  const solved = readTree(model,study.systemId);
  const studyDigest = digest(study,algorithm);
  return { modelId:model.modelId, revision:model.revision, ...solved,
    receipt:{ snapshotDigest,studyDigest,resultDigest:digest({ snapshotDigest,studyDigest,solved },algorithm) } };
}

/** One system solved on a snapshot whose digest the caller has already taken. */
export function studyAt(model: ModelState, systemId: string, snapshotDigest: string) {
  return solvePinned(model,{modelId:model.modelId,revision:model.revision,systemId,snapshotDigest});
}

export function readTree(model: ModelState, systemId: string) {
  const e = model.elements;
  const sys = e[systemId];
  if (!isLiveElement(sys) || sys.kind !== "mep_system" || sys.id !== systemId ||
      sys.systemKind !== "fire_protection_wet" || !sys.entryId)
    throw Error("A wet system with recorded entry is required");
  const design = sys.design?.pipe;
  const c = design?.hazenC;
  if (design?.frictionMethod !== "hazen_williams" || typeof c !== "number" || !pipeDesignSchema.safeParse(design).success)
    throw Error("Explicit Hazen-Williams system C required");
  if (design.fixedLossesPsi) throw Error("Fixed system losses unsupported");
  // Both marker checks must see the same connection evidence for this read.
  const connected = { elements:e, connections:model.connections };
  const markers = validateTeeMarkers(connected, sys.id);
  const devices = new Map(readFpDevices(model,sys.id).map(d => [d.id,d] as const));
  const pipes: Pipe[] = [];
  const seen = new Set<string>();
  const edges: Edge[] = [];
  const splits = new Map<number,string>();
  const jobs = [{ id: String(sys.entryId), parent: -1, fitting: "", port: "" }];
  const take = (id: string) => {
    const record = e[id];
    if (!isLiveElement(record) || record.id !== id) throw Error("Missing or deleted " + id);
    if (seen.has(id)) throw Error("Loop or duplicate " + id);
    seen.add(id);
  };
  for (const job of jobs) {
    take(job.id);
    const r = e[job.id];
    if (r?.kind !== "run_segment" || r.systemId !== sys.id || r.domain !== "pipe" || r.flex || r.size.shape !== "pipe")
      throw Error("Expected straight wet pipe " + job.id);
    const level = e[r.levelId];
    if (!isLiveElement(level) || level.kind !== "level" || level.id !== r.levelId || !Number.isFinite(level.elevationMm))
      throw Error("Missing pipe level " + r.levelId);
    const dims = pipeDims(r.size);
    const span = segmentLength3(r);
    if (!dims.listed || !Number.isFinite(dims.idMm) || dims.idMm <= 0 || !Number.isFinite(span) || span <= 0)
      throw Error("Listed pipe with finite length required " + job.id);
    const p = { id:r.id, c, insideIn:dims.idMm / 25.4, lengthFt:span / 304.8, riseFt:(r.end.z-r.start.z) / 304.8 };
    pipes.push(p);
    const start = r.links.start, end = r.links.end;
    if (job.parent < 0 ? !!start : start?.elementId !== job.fitting || start.port !== job.port)
      throw Error("Invalid upstream connection " + job.id);
    if (!end) throw Error("Unserved end " + job.id);
    let edge: Edge = { ...p, parent: job.parent, children: [] };
    let index = edges.push(edge) - 1;
    if (job.parent >= 0) {
      const parent = edges[job.parent];
      if (!parent) throw Error("Invalid upstream connection " + job.id);
      parent.children.push(index);
    }
    // Split only the analytical sections. Preserve every native port.
    const station = (id: string) => {
      const f = e[id];
      if (f?.kind !== "run_fitting" || f.host?.segmentId !== r.id ||
          !Number.isFinite(f.host.s) || f.host.s <= 0 || f.host.s >= span)
        throw Error("Invalid host station " + id);
      // Run and fitting elevations are local to their levels, not world elevations.
      if (f.levelId !== r.levelId) throw Error("Hosted fitting level mismatch " + id);
      return f.host.s;
    };
    let from = 0, last = -1;
    for (const id of [...r.branches].sort((a,b) => station(a) - station(b))) {
      take(id);
      const v = e[id];
      const s = station(id);
      if (s === last) throw Error("Ambiguous coincident fittings");
      last = s;
      if (v?.kind === "run_fitting" && v.fittingType === "tee") {
        const ports = v.ports;
        if (!v.position || !Array.isArray(v.ports)) throw Error("Missing hosted tee geometry " + id);
        const t = s / span;
        if (!(Math.hypot(v.position.x - r.start.x - t*(r.end.x-r.start.x),
          v.position.y - r.start.y - t*(r.end.y-r.start.y),
          v.position.z - r.start.z - t*(r.end.z-r.start.z)) <= 0.01))
          throw Error("Tee position does not match host station");
        const port = ports[0];
        if (isDoubleBranch(v)) throw Error("This study doesn't read a cross yet: " + id);
        if (v.systemId !== sys.id || v.domain !== "pipe" || v.coefficientOverride ||
            ports.length !== 1 || !port || port.link?.port !== "start")
          throw Error("Expected one connected hosted tee port");
        // A branch and port can move together while the host stays put.
        // Offset takeouts require their own geometry and loss accounting.
        if (!port.position || !(Math.hypot(port.position.x-v.position.x,
            port.position.y-v.position.y,port.position.z-v.position.z) <= 0.01))
          throw Error("Unsupported tee port offset " + id);
        const branch = e[port.link.elementId];
        if (branch?.kind !== "run_segment" || branch.levelId !== r.levelId ||
            !(Math.hypot(branch.start.x - port.position.x,
              branch.start.y - port.position.y, branch.start.z - port.position.z) <= 0.01))
          throw Error("Branch must meet actual fitting port");
        if (r.size.shape !== "pipe" || branch.size.shape !== "pipe" || !port.size ||
            canonicalJson(port.size) !== canonicalJson(branch.size))
          throw Error("Hosted tee port size mismatch " + id);
        if ((r.size.materialId ?? r.size.material) !== (branch.size.materialId ?? branch.size.material))
          throw Error("Material change requires a listed coupling " + id);
        const branchProblem = branchFitMessage(port.size,r.size,v.host?.face,
          systemRules(sys.systemKind).branchMayEqualTrunk,"its",v.host?.t);
        if (branchProblem) throw Error("Hosted tee branch does not fit trunk " + id + ": " + branchProblem);
        // Native routing validates parameter shape before applying family defaults.
        // Malformed saved scalars and arrays are not a missing optional record.
        if (!commandSchema.safeParse({type:"swap_fitting", fittingId:v.id, family:v.family, params:v.params}).success)
          throw Error("Malformed hosted tee parameter container " + id);
        const family = v.family ? fittingFamily(v.family) : null;
        const angle = v.angleDeg ?? v.host?.angleDeg ?? 90;
        if (!family || family.pipe?.doubleOf !== undefined || !Number.isFinite(angle) ||
            Math.abs(angle - 90) > 0.5 ||
            familyMismatch(family, { fittingType:"tee", domain:"pipe", sizes:[port.size],
              systemKind:sys.systemKind, main:r.size, angleDeg:angle }) ||
            paramIssue(family,v.params) || jointIssue(family,v.params ?? {},port.size))
          throw Error("Unsupported hosted tee family or parameters " + id);
        const length = segmentLength3(branch);
        const dir = port.direction;
        if (!dir || !(length > 0) || !(Math.hypot(dir.x - (branch.end.x-branch.start.x)/length,
            dir.y - (branch.end.y-branch.start.y)/length,
            dir.z - (branch.end.z-branch.start.z)/length) <= 1e-4))
          throw Error("Hosted tee port direction mismatch " + id);
        const hostDir = { x:(r.end.x-r.start.x)/span, y:(r.end.y-r.start.y)/span, z:(r.end.z-r.start.z)/span };
        if (!(Math.abs(hostDir.x*dir.x + hostDir.y*dir.y + hostDir.z*dir.z) <= Math.sin(0.5*Math.PI/180)))
          throw Error("Hosted tee branch must be perpendicular to host " + id);
        // A stored port and its attached branch can agree on the wrong side.
        // Compare to native routing without repairing the supplied snapshot.
        if (rederiveHosted(e,v)) throw Error("Stale hosted tee geometry " + id);
        splits.set(index,id);
        const rise = (r.end.z - r.start.z) / 304.8;
        edge.lengthFt = (s - from) / 304.8;
        edge.riseFt = rise * ((s - from) / span);
        edge.fromMm = from;
        edge.toMm = s;
        jobs.push({ id: branch.id, parent: index, fitting: id, port: port.id });
        const rest: Edge = { ...edge, minor:undefined, parent: index, children: [], fromMm: s,
          toMm: span, lengthFt: (span - s) / 304.8, riseFt: rise * ((span - s) / span) };
        edge.children.push(edges.length);
        index = edges.push(rest) - 1;
        edge = rest;
        from = s;
        continue;
      }
      if (v?.kind !== "run_fitting") throw Error("Missing hosted fitting " + id);
      (edge.minor ??= []).push(valveLoss(model,r,v));
    }
    const next = e[end.elementId];
    if (!isLiveElement(next) || next.id !== end.elementId) throw Error("Missing or mismatched downstream record " + end.elementId);
    if (isLiveElement(next) && next.kind === "run_segment") {
      const upstream = e[job.fitting];
      if (upstream?.kind !== "run_fitting" || upstream.fittingType !== "tee" || !upstream.host || end.port !== "start" ||
          next.links.start?.elementId !== r.id || next.links.start.port !== "end" ||
          next.systemId !== sys.id || next.domain !== "pipe" || next.levelId !== r.levelId ||
          r.flex || next.flex || r.size.shape !== "pipe" || next.size.shape !== "pipe" ||
          canonicalJson(r.size) !== canonicalJson(next.size))
        throw Error("Unsupported direct pipe join " + r.id);
      const a: [number, number, number] = [r.end.x-r.start.x,r.end.y-r.start.y,r.end.z-r.start.z];
      const b: [number, number, number] = [next.end.x-next.start.x,next.end.y-next.start.y,next.end.z-next.start.z];
      const n = Math.hypot(...a)*Math.hypot(...b);
      const dot = a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
      if (!(Math.hypot(r.end.x-next.start.x,r.end.y-next.start.y,r.end.z-next.start.z)<=0.01) ||
          !(n > 0 && dot/n >= 1-1e-8))
        throw Error("Direct pipe join is not straight and coincident " + r.id);
      jobs.push({id:next.id,parent:index,fitting:r.id,port:"end"});
      continue;
    }
    if (next?.kind === "part") {
      const d = devices.get(next.id);
      if (end.port !== "inlet" || d?.kind !== "sprinkler" || d.runId !== r.id || !d.kGpmSqrtPsi || !d.minPsi)
        throw Error("Expected reciprocal rated sprinkler on " + r.id);
      // The link alone is not geometric evidence. Resolve the actual mounted,
      // rotated inlet into the pipe's level frame; a compensated cross-level
      // placement is valid, but missing levels must not default to zero.
      for (const levelId of [r.levelId,next.levelId]) {
        const level = e[levelId];
        if (!isLiveElement(level) || level.kind !== "level" || level.id !== levelId || !Number.isFinite(level.elevationMm))
          throw Error("Sprinkler inlet level missing or invalid " + next.id);
      }
      let inlet: ReturnType<typeof portInfoIn>;
      try { inlet = portInfoIn(e,{elementId:next.id,port:"inlet"},r.levelId); }
      catch { throw Error("Sprinkler inlet geometry unresolved " + next.id); }
      // The FP study uses its existing 0.01 mm coincident-port tolerance,
      // deliberately tighter than general editing/connection tolerance.
      if (!inlet || !(Math.hypot(r.end.x-inlet.position.x,r.end.y-inlet.position.y,
          r.end.z-inlet.position.z) <= 0.01))
        throw Error("Sprinkler inlet does not meet actual pipe end within 0.01 mm " + next.id);
      // A stored reciprocal link also survives a rotation in place. Use the
      // same resolved outward vectors as the native straight pipe connection:
      // a pipe end and a sprinkler inlet must face each other.
      const pipeEnd = portInfoIn(e,{elementId:r.id,port:"end"},r.levelId);
      const a = pipeEnd?.direction, b = inlet.direction;
      if (!a || !b) throw Error("Sprinkler inlet direction unresolved " + next.id);
      const n = Math.hypot(a.x,a.y,a.z) * Math.hypot(b.x,b.y,b.z);
      const facing = a.x*b.x+a.y*b.y+a.z*b.z;
      if (!Number.isFinite(n) || Math.abs(n-1) > 1e-4 || !(facing <= -0.999))
        throw Error("Sprinkler inlet does not face actual pipe end " + next.id);
      // A coincident link can survive a type edit that changes its resolved
      // diameter or material requirement. A transition must be modeled explicitly.
      const type = e[next.typeId];
      const connector = type?.kind === "part_type" && type.id === next.typeId
        ? resolveConnectors(type.definition, next.values, end.port)[0] : undefined;
      // Generic routing allows a size-free connector (shape "none"). A
      // rated sprinkler study needs an actual finite, positive round inlet.
      if (!connector || connector.shape !== "round" || typeof connector.diameter !== "number"
          || !Number.isFinite(connector.diameter) || connector.diameter <= 0
          || connectorRunFit(connector, r.size) !== "direct")
        throw Error("Sprinkler inlet profile incompatible " + next.id);
      take(d.id);
      edge.head = { id: d.id, k: d.kGpmSqrtPsi, min: d.minPsi };
      continue;
    }
    if (next?.kind === "run_fitting" && next.fittingType === "transition") {
      take(next.id);
      const { loss, downstreamId, downstreamPort } = transitionLoss(model,r,next);
      (edge.minor ??= []).push(loss);
      jobs.push({id:downstreamId,parent:index,fitting:next.id,port:downstreamPort});
      continue;
    }
    throw Error("Unsupported junction or unserved pipe " + r.id);
  }
  const unused = elementsOfKind(e,"run_segment","run_fitting")
    .find(r => r.systemId === sys.id && !seen.has(r.id));
  if (unused) throw Error("DISCONNECTED_RECORD " + unused.id);
  // Run-end loads occupy a port independently of its links. A moved load
  // retains its old id, so resolve its current anchor on the studied tree.
  for (const load of elementsOfKind(e, "load_point")) {
    if (!isLiveElement(load)) continue;
    const at = runEndOf(load);
    if (at && seen.has(at.elementId))
      throw Error("Unsupported load point " + load.id + " on " + at.elementId + " " + at.port);
  }
  for (const part of elementsOfKind(e,"part")) {
    for (const link of Object.values(part.links ?? {})) {
      if (link && seen.has(link.elementId) && (!seen.has(part.id) || Object.keys(part.links ?? {}).length !== 1))
        throw Error("Unexpected outlet link " + part.id);
    }
  }
  // Wait until every native child is linked. A host can contain several tees,
  // so a path coefficient must never be copied across successive host cuts.
  const charged = new Set<number>();
  for (const [parent,id] of splits) {
    const tee = e[id];
    if (tee?.kind !== "run_fitting" || !tee.host) continue;
    const marker = markers.get(id) ?? readTee(model, id);
    if (!marker) continue;
    const children = edges[parent]?.children;
    const side = tee.ports[0]?.link?.elementId;
    if (!marker.id || !marker.source?.trim() || children?.length !== 2 || !side ||
        ![marker.mainK,marker.branchK].every(k => Number.isFinite(k) && k >= 0 && k <= 100))
      throw Error("Invalid hosted tee study " + id);
    const paths = children.map(i => edges[i]);
    const main = paths.find(edge => edge?.id === tee.host?.segmentId);
    const branch = paths.find(edge => edge?.id === side);
    if (!main || !branch || main === branch || main.parent !== parent || branch.parent !== parent ||
        main.fromMm !== tee.host.s || main.tee || branch.tee)
      throw Error("Invalid hosted tee paths " + id);
    const basis = { id, markerId:marker.id, source:marker.source };
    main.tee = { ...basis, role:"main", k:marker.mainK };
    branch.tee = { ...basis, role:"branch", k:marker.branchK };
    charged.add(parent);
  }
  checkBodyLinks(model,edges);
  const solved = solveWet(edges);
  const supplyCurve = evaluateFpSupply(connected,sys.id,solved.totalGpm,solved.entryPsi);
  const audit = auditWet(model,sys.id,edges,solved,pipes);
  const junctions = Array.from(splits,([parent,id]) => {
    const tee = e[id];
    const children = edges[parent]?.children;
    if (tee?.kind !== "run_fitting" || children?.length !== 2) throw Error("Invalid junction " + id);
    return { id,version:tee.version ?? null,hostId:tee.host?.segmentId ?? null,
      stationMm:tee.host?.s ?? null,ports:tee.ports.map(p => ({id:p.id,link:p.link ? {...p.link} : null})),
      parent,children:[...children],loss:charged.has(parent) ? "tee losses included" : "tee loss omitted" };
  });
  return { systemId:sys.id, ...solved, audit:{ ...audit,...(supplyCurve ? { supplyCurve:supplyMarginCoverage(supplyCurve,junctions) } : {}),junctions,entryId:sys.entryId,systemVersion:sys.version ?? null } };
}

export function complete(model: ModelState, scope: Parameters<PackReadDef["run"]>[2]) {
  if (!formScheduleSupport.completeModel(model)) return false;
  return scope?.complete === true && ["level","part","part_type","mep_system","run_segment","run_fitting","service_link","load_point"].every(k => scope.holdsAll(k));
}

export function snapshotRequest(input: unknown) {
  return copyPlainData(input, () => { throw Error("Expected a plain hydraulic request"); });
}

// Pin the working model inside the read boundary. Scripts only see a slice reader.
export const FP_PIN = {
  id:"fire_protection.hydraulic_pin",
  label:"Pin a wet study on the complete working model. Pass systemId. Returns the request for fire_protection.hydraulic_schedule.",
  run(model,input,scope) {
    if (!complete(model,scope)) return { refused:"INCOMPLETE_SCOPE Complete FP scope required" };
    try {
      const parsed = target.safeParse(snapshotRequest(input));
      if (!parsed.success) return { refused:"Invalid hydraulic pin request" };
      return {modelId:model.modelId,revision:model.revision,systemId:parsed.data.systemId,snapshotDigest:digest(model,"sha512")};
    } catch (err) {
      return {refused:err instanceof Error ? err.message : "Invalid hydraulic pin request"};
    }
  }
} satisfies PackReadDef;

export const FP_SCHEDULE = {
  id: "fire_protection.hydraulic_schedule",
  label: "Wet sprinkler tree scenario in gpm and psi. Use fire_protection.hydraulic_pin or pass modelId, revision, snapshotDigest (sha384 or sha512 tagged digest of canonicalJson of the entire model) and systemId. Requires rated sprinklers, listed straight pipes, supported fittings and explicit system Hazen-Williams C. Uses stored centreline lengths for friction and elevation. Authored tee K uses outgoing flow and bore per path. An absent study means tee loss omitted. Incomplete pairs refuse. Open study valves and same-material water reducers require authored body K referenced to the incoming bore. Optional entry supply uses static psi at zero flow and residual psi at the authored residual gpm, with exponent 1.852 and no extrapolation. Omitted tee losses allow only a modeled margin. No compliance assessment.",
  run(model, input, scope) {
    if (!complete(model,scope)) return { refused:"INCOMPLETE_SCOPE Complete FP scope required" };
    try {
      const parsed = studySchema.safeParse(snapshotRequest(input));
      if (!parsed.success) return {refused:"Invalid hydraulic study request"};
      return calculate(model,parsed.data);
    } catch (err) {
      return { refused: err instanceof Error ? err.message : "Invalid hydraulic data" };
    }
  }
} satisfies PackReadDef;

const teeRequest = z.strictObject({
  systemId: z.string().min(1), teeId: z.string().min(1),
  mainK: z.number().min(0).max(100), branchK: z.number().min(0).max(100),
  source: z.string().min(1).max(512),
});

// Only the native reader has the whole working model needed to bind a placement to the tee.
export const FP_PREPARE_TEE = {
  id: "fire_protection.prepare_tee",
  label: "Prepare a native study marker for one unmarked hosted wet tee. Requires complete scope, systemId, teeId, dimensionless mainK and branchK (0 to 100), and source. Apply the returned command before reading the new snapshot.",
  run(model, input, scope) {
    if (!complete(model,scope)) return { refused:"INCOMPLETE_SCOPE Complete FP scope required" };
    try {
      const { systemId, teeId, mainK, branchK, source } = teeRequest.parse(snapshotRequest(input));
      const junction = readTree(model,systemId).audit.junctions.find(j => j.id === teeId);
      if (junction?.loss !== "tee loss omitted") return { refused:"Expected an unmarked hosted tee on this wet tree" };
      const marker = fpTeeCommand(model,teeId,mainK,branchK,source);
      if (model.elements[marker.partId] || model.elements[marker.typeId]) return { refused:"Existing tee marker identity" };
      return { command: commandSchema.parse(marker), geometryDigest: marker.values.fp_tee_geometry };
    } catch (err) {
      return { refused:err instanceof Error ? err.message : "Invalid tee study" };
    }
  },
} satisfies PackReadDef;

const supplyRequest = supplySchema.extend({systemId:z.string().min(1)});

// Validate the same complete native tree used for the subsequent pinned study.
export const FP_PREPARE_SUPPLY = {
  id: "fire_protection.prepare_supply",
  label: "Prepare one disconnected entry study marker on a complete wet tree. Provide systemId, staticPsi at zero flow, residualPsi at residualGpm and source. Requires a free upstream entry. Apply the command and re-pin before evaluating.",
  run(model, input, scope) {
    if (!complete(model,scope)) return {refused:"INCOMPLETE_SCOPE Complete FP scope required"};
    try {
      const {systemId,...points} = supplyRequest.parse(snapshotRequest(input));
      const marker = fpSupplyCommand(model,systemId,points);
      readTree(model,systemId);
      return {command:commandSchema.parse(marker), markerId:marker.partId};
    } catch (err) {
      return {refused:err instanceof Error ? err.message : "Invalid supply study"};
    }
  },
} satisfies PackReadDef;
