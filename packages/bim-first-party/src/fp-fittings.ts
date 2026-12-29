import {
  canonicalJson, commandSchema, elementsOfKind, runSizeSchema, familyMismatch, fittingFamily, isLiveElement, isReadonlyArray, jointIssue, paramIssue, pipeJointEndType, pipeDims, pipeRow, segmentLength3,
  specOfSize, transitionReason, type ModelState, type RunFitting, type RunSegment,
} from "@permitzip/bim-kernel";
import type { Edge, Minor } from "./fp-tree";

type Snapshot = Pick<ModelState,"elements">;
type Point = RunSegment["start"];

function point(p: Point) {
  return Number.isFinite(p?.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function coincident(a: Point, b: Point) {
  return point(a) && point(b) && Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z) <= 0.01;
}

function bore(r: RunSegment) {
  const size = r.size;
  if (r.domain !== "pipe" || r.flex !== undefined || size.shape !== "pipe" || !runSizeSchema.safeParse(size).success ||
      !point(r.start) || !point(r.end)) throw Error("Expected straight pipe " + r.id);
  const product = specOfSize(size);
  const row = pipeRow(size);
  const dims = pipeDims(size);
  if (!product || !row || !dims.listed || product.materialId !== (size.materialId ?? size.material) ||
      (!size.spec || size.spec !== product.spec) ||
      !(Math.abs(row.nominalIn * 25.4 - size.nominalMm) <= 1e-6))
    throw Error("No exact pipe product for " + r.id);
  return dims.idMm / 25.4;
}

// Use the same saved-family, parameter and pipe-product checks as native routing.
function checkNativeFit(model: Snapshot, r: RunSegment, f: RunFitting, sizes: readonly RunSegment["size"][]) {
  const family = f.family && fittingFamily(f.family);
  const system = model.elements[r.systemId];
  if (!family || !isLiveElement(system) || system.kind !== "mep_system" || system.systemKind !== "fire_protection_wet")
    throw Error("Unsupported fitting " + f.id);
  // Native routing validates the parameter container before applying family defaults.
  // A malformed persisted scalar/array must not silently become an empty set.
  if (!commandSchema.safeParse({type:"swap_fitting", fittingId:f.id, family:f.family, params:f.params}).success)
    throw Error("Fitting native compatibility " + f.id + ": malformed parameter container");
  const params = f.params ?? {};
  if (params.joint !== undefined && params.end_type !== undefined &&
      pipeJointEndType({joint:params.joint}) !== params.end_type)
    throw Error("Fitting native compatibility " + f.id + ": conflicting joint and end type");
  const issue = familyMismatch(family, { fittingType:f.fittingType, domain:f.domain, sizes,
    systemKind:system.systemKind, params, ...(f.host ? { main:r.size } : {}),
    ...(f.angleDeg !== undefined ? { angleDeg:f.angleDeg } : {}) })
    ?? paramIssue(family,params)
    ?? sizes.map(size => jointIssue(family,params,size)).find(problem => problem !== null);
  if (issue) throw Error("Fitting native compatibility " + f.id + ": " + issue);
}

// No default K, inferred valve position or request-side replacement coefficient.
function body(model: Snapshot, r: RunSegment, f: RunFitting, kind: Minor["kind"]): Minor {
  if (!isLiveElement(model.elements[f.id]) || !isLiveElement(model.elements[r.id]) ||
      f.domain !== "pipe" || f.systemId !== r.systemId || f.levelId !== r.levelId)
    throw Error("Fitting level or system mismatch " + f.id);
  if (!Number.isSafeInteger(f.version) || f.version < 0) throw Error("Missing or invalid fitting version " + f.id);
  const ov = f.coefficientOverride;
  if (!ov || typeof ov.by !== "string" || ov.by.trim() !== ov.by || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ov.by) ||
      (ov.note !== undefined && /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ov.note)) ||
      ov.role !== "body" || !Number.isFinite(ov.c) ||
      Object.keys(ov).some(key => !["role","c","by","at","note"].includes(key)) ||
      !commandSchema.safeParse({ type:"set_fitting_coefficient", fittingId:f.id, ...ov }).success)
    throw Error("AUTHORED_BODY_K_REQUIRED " + f.id);
  return { id:f.id, kind, k:ov.c, referenceIn:bore(r) };
}

export function valveLoss(model: Snapshot, r: RunSegment, f: RunFitting): Minor {
  if (f.fittingType !== "accessory" || !f.host || f.host.segmentId !== r.id || !isReadonlyArray(r.branches) || !r.branches.includes(f.id) ||
      (f.host.side !== 1 && f.host.side !== -1) || !isReadonlyArray(f.ports) || f.ports.length || !f.family || !["pipe.valve.study_gate","pipe.valve.study_ball"].includes(f.family) ||
      !fittingFamily(f.family)?.fittingTypes.includes("accessory"))
    throw Error("Unsupported hosted fitting " + f.id);
  const t = f.host.s / segmentLength3(r);
  if (!Number.isFinite(f.host.s) || !(t > 0 && t < 1) || !coincident(f.position, {
    x:r.start.x + t * (r.end.x-r.start.x),
    y:r.start.y + t * (r.end.y-r.start.y),
    z:r.start.z + t * (r.end.z-r.start.z),
  })) throw Error("Valve station mismatch " + f.id);
  const state = f.params?.valve_state;
  if (state !== "open") throw Error((state === "closed" ? "VALVE_CLOSED " : "VALVE_UNKNOWN ") + f.id);
  checkNativeFit(model,r,f,[r.size]);
  return body(model,r,f,"valve");
}

function checkPort(f: RunFitting, port: RunFitting["ports"][number], r: RunSegment, side: "end"|"start") {
  const link = r.links[side];
  if (port.link?.elementId !== r.id || port.link.port !== side || link?.elementId !== f.id || link.port !== port.id ||
      r.levelId !== f.levelId || r.systemId !== f.systemId || !coincident(port.position,r[side]) ||
      !coincident(port.position,f.position)) throw Error("Transition port mismatch " + f.id);
  if (canonicalJson(port.size) !== canonicalJson(r.size)) throw Error("Transition port size mismatch " + f.id);
  const d = port.direction;
  const scale = (side === "end" ? -1 : 1) / segmentLength3(r);
  if (!point(d) || !(Math.hypot(d.x-scale*(r.end.x-r.start.x),d.y-scale*(r.end.y-r.start.y),
      d.z-scale*(r.end.z-r.start.z)) <= 1e-4)) throw Error("Transition port direction mismatch " + f.id);
}

export function transitionLoss(model: Snapshot, r: RunSegment, f: RunFitting) {
  const family = f.family && fittingFamily(f.family);
  if (f.host !== undefined || f.fittingType !== "transition" || f.family !== "pipe.water.reducer" ||
      !family || !family.fittingTypes.includes("transition") || !isReadonlyArray(f.ports) || f.ports.length !== 2 ||
      !f.ports.some(p => p.id === "a") || !f.ports.some(p => p.id === "b"))
    throw Error("Unsupported transition " + f.id);
  const inlet = f.ports.find(p => p.id === r.links.end?.port);
  const outlet = f.ports.find(p => p.id !== inlet?.id);
  const next = outlet?.link && model.elements[outlet.link.elementId];
  if (inlet?.size.shape !== "pipe" || outlet?.size.shape !== "pipe" || !isLiveElement(next) ||
      next.kind !== "run_segment" || next.id === r.id)
    throw Error("Broken transition " + f.id);
  checkPort(f,inlet,r,"end");
  checkPort(f,outlet,next,"start");
  // Bound the entire connection, even when each port separately meets tolerance.
  if (!coincident(inlet.position,outlet.position) || !coincident(r.end,next.start) ||
      !coincident(r.end,f.position) || !coincident(next.start,f.position) ||
      !coincident(r.end,outlet.position) || !coincident(next.start,inlet.position))
    throw Error("Transition port mismatch " + f.id);
  const a = inlet.direction, b = outlet.direction;
  if (!(Math.hypot(a.x+b.x,a.y+b.y,a.z+b.z) <= 1e-4))
    throw Error("Non-concentric transition " + f.id);
  const from = inlet.size, to = outlet.size;
  if ((from.materialId ?? from.material) !== (to.materialId ?? to.material))
    throw Error("Material change requires a listed coupling " + f.id);
  const issue = transitionReason(from,to,family);
  if (issue) throw Error(issue);
  checkNativeFit(model,r,f,[r.size,next.size]);
  const loss = body(model,r,f,"transition");
  if (loss.referenceIn === bore(next)) throw Error("Expected unequal transition bores " + f.id);
  return { loss, downstreamId:next.id, downstreamPort:outlet.id };
}

// The forward walk cannot see extra live references from outside the tree.
// A valve belongs to its one host. Reducers link exclusively to their two
// segment endpoints. Neither uses the model's separate connection graph.
export function checkBodyLinks(model: ModelState, edges: readonly Edge[]) {
  const ids = new Set(edges.flatMap(e => e.minor?.map(v => v.id) ?? []));
  if (!ids.size) return;
  const ambiguous = (id:string) => { throw Error("Ambiguous fitting connection " + id); };
  if (!isReadonlyArray(model.connections)) throw Error("Missing fitting connection scope");
  for (const c of model.connections) {
    if (!c?.a?.elementId || !c.b?.elementId || !c.a.end || !c.b.end) throw Error("Invalid connection scope");
    if (ids.has(c.a.elementId)) ambiguous(c.a.elementId);
    if (ids.has(c.b.elementId)) ambiguous(c.b.elementId);
  }
  for (const e of elementsOfKind(model.elements,"run_segment","run_fitting")) {
    if (!isLiveElement(e)) continue;
    if (e.kind === "run_fitting") {
      if (e.host && ids.has(e.host.segmentId)) ambiguous(e.host.segmentId);
      for (const p of e.ports ?? []) if (p.link && ids.has(p.link.elementId)) ambiguous(p.link.elementId);
      continue;
    }
    for (const id of e.branches ?? []) {
      if (!ids.has(id)) continue;
      const f = model.elements[id];
      if (f?.kind !== "run_fitting" || f.host?.segmentId !== e.id) ambiguous(id);
    }
    for (const [side,ref] of Object.entries(e.links ?? {})) {
      if (!ref || !ids.has(ref.elementId)) continue;
      const f = model.elements[ref.elementId];
      if (f?.kind !== "run_fitting" || !f.ports.some(p =>
        p.id === ref.port && p.link?.elementId === e.id && p.link.port === side)) ambiguous(ref.elementId);
    }
  }
}
