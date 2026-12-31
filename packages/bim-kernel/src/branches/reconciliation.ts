// SPDX-License-Identifier: Apache-2.0
import { sha384Digest } from "@permitzip/bim-authorship";
import { designFields } from "../elements/design-fields";
import { topTieRow, tiedHeightMm } from "../placement/top-tie";
import { canonicalJson } from "../canonical";
import { withModelStatePacks } from "../packs/scope";
import { surfaceFaceRow } from "../surfaces/faces";
import { compareModelSnapshots } from "../graph/model-diff";
import { elementPlanBox, planBoxesMeet, type PlanBox } from "../drawing/plan-bounds";
import { serviceIssues } from "../connections/validate";
import { serviceNeighbours } from "../connections/links";
import type { ValidationIssue } from "../validate";
import { draftElements, elementValues, isLiveElement } from "../store";
import { asConnectionId, asElementId, type BimElement, type ElementId, type ModelElementBase, type ModelState } from "../types";
import { mergeTargetLocks } from "./merge-locks";
import { recordRefs } from "./merge-deps";
import { mergeElementName, requiredMergeIds, resolvedJointConflicts } from "./merge-refs";
import type { MergeWrite } from "./merge-types";

export interface ReconcileChoice {
  readonly id: string;
  readonly action: "adopt" | "keep" | "defer";
  /** Explicit resolution of a candidate. null asks for a new object. */
  readonly target?: string | null;
}

const hash = (v: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson(v)));
type Tracked = BimElement & Pick<ModelElementBase, "reconciliation">;
const stamp = (el: BimElement) => hash(designFields(el));
const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const field = (o: unknown, k: string): unknown => o && typeof o === "object" ? Reflect.get(o, k) : undefined;
function point(o: unknown) {
  const x = field(o, "x"), y = field(o, "y");
  return typeof x === "number" && typeof y === "number" ? { x, y } : undefined;
}

/** Compare bases in the level's local frame. The level elevations are checked separately. */
function verticalPlacement(el: BimElement, all: Map<string, BimElement>) {
  const p = "placement" in el ? el.placement : null;
  if (!p || (p.kind !== "line" && p.kind !== "point") || (p.kind === "line" && p.baseSurface)) return;
  const row = topTieRow(el.kind);
  if (!row) return;
  const base = p.kind === "point" ? p.offsetMm : Math.min(p.startOffsetMm, p.endOffsetMm);
  if (!Number.isFinite(base)) return;
  const height = tiedHeightMm(p, id => {
    const level = all.get(id);
    return level?.kind === "level" ? level.elevationMm : null;
  }) ?? row.height(el);
  return { base, height: height && Number.isFinite(height) && height > 0 ? height : null };
}

function signature(el: BimElement, all: Map<string, BimElement>) {
  const bounds = field(el, "bounds");
  const polygon = field(el, "outline") ?? field(bounds, "outline");
  const points = (Array.isArray(polygon) ? polygon : ["start", "end", "position", "at"].map(k => field(el, k)))
    .map(point).filter(p => p !== undefined);
  // An extra collinear vertex must not move the match across a room.
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    bottom = Math.min(bottom, p.y);
    top = Math.max(top, p.y);
  }
  const center = points.length ? { x: (left + right) / 2, y: (bottom + top) / 2 } : undefined;
  const length = points.length === 2 ? Math.hypot(right - left, top - bottom) : undefined;
  const name = mergeElementName(el, el.id);
  const number = field(el, "number");
  const label = typeof number === "string" ? number : name === el.id || name === el.kind.replace(/_/g, " ") + " " + el.id ? "" : name;
  const context = ["levelId", "hostId", "typeId", "systemId", "sheetId"].map(k => {
    const id = field(el, k) ?? field(field(el, "placement"), k);
    const ref = typeof id === "string" ? all.get(id) : undefined;
    if (!ref) return "";
    if (ref.kind === "level" && Number.isFinite(ref.elevationMm)) return "elevation/" + ref.elevationMm;
    return key(String(field(ref, "number") ?? field(ref, "name") ?? field(field(ref, "definition"), "typeName") ?? ""));
  });
  const datum = el.kind === "level" && Number.isFinite(el.elevationMm) ? el.elevationMm : undefined;
  return { el, context, center, length, datum, vertical: verticalPlacement(el, all), label: key(label), name: label || el.id, classification: field(el, "classId") ?? field(el, "openingType") };
}

type Signature = ReturnType<typeof signature>;
function buckets(s: Signature, search: boolean) {
  const keys: string[] = [];
  if (s.datum !== undefined) keys.push("datum/" + s.datum);
  if (s.label) keys.push("name/" + s.label);
  if (s.center) {
    const radius = search ? 1 : 0;
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++)
      keys.push(Math.floor(s.center.x / 1000) + i + "/" + (Math.floor(s.center.y / 1000) + j));
  }
  return keys.map(k => s.el.kind + "/" + k);
}

function evidence(a: Signature, b: Signature) {
  if (a.classification && b.classification && a.classification !== b.classification) return 0;
  // A full storey and a parapet can have the same centreline and even overlap at the eave.
  // Keep the candidate for manual review if its base has shifted by a whole member height.
  const av = a.vertical, bv = b.vertical;
  const shifted = av && bv
    ? Math.abs(av.base - bv.base) >= Math.min(av.height ?? Infinity, bv.height ?? Infinity)
    : ((av ?? bv)?.base ?? 0) !== 0;
  let score = a.label && a.label === b.label ? 6 : 0;
  if (a.datum !== undefined && a.datum === b.datum) score += 7;
  if (a.center && b.center) {
    const distance = Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y);
    if (distance > 1000) return 0;
    score += distance < 5 ? 8 : distance < 150 ? 5 : 2;
    if (a.length && b.length && Math.abs(a.length - b.length) < 150) score += 2;
    if (a.classification && a.classification === b.classification) score++;
  }
  if (a.context[0] && b.context[0] && a.context[0] !== b.context[0]) return 0;
  if (score) for (const [i, ref] of a.context.entries()) if (ref && ref === b.context[i]) score += 2;
  // A single segment of a split run can share the centre of the entire run.
  // A span under half its counterpart outside the length tolerance needs review.
  const partial = a.length !== undefined && b.length !== undefined &&
    Math.abs(a.length - b.length) >= 150 && 2 * Math.min(a.length, b.length) < Math.max(a.length, b.length);
  return shifted || partial ? Math.min(score, 1) : score;
}

/** Index candidates once. Equal evidence and competing sources require an explicit choice. */
export function reconciliationCandidates(local: readonly BimElement[], incoming: readonly BimElement[]) {
  const targets = new Map(local.map(el => [String(el.id), el]));
  const sources = new Map(incoming.map(el => [String(el.id), el]));
  const index = new Map<string, Signature[]>();
  for (const el of local) {
    const s = signature(el, targets);
    for (const k of buckets(s, false)) {
      const group = index.get(k);
      if (group) group.push(s);
      else index.set(k, [s]);
    }
  }
  const claimed = new Set<string>(), collisions = new Set<string>();
  const matches = incoming.map(el => {
    const s = signature(el, sources);
    const nearby = new Set<Signature>();
    let crowded = false;
    for (const k of buckets(s, true)) {
      const group = index.get(k);
      if (group && group.length > 128) crowded = true;
      else for (const item of group ?? []) nearby.add(item);
    }
    const candidates = [...nearby].map(other => ({ id: other.el.id, score: evidence(s, other) }))
      .filter(c => c.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 8);
    const best = candidates[0];
    const target = !crowded && best && best.score >= 5 && best.score > (candidates[1]?.score ?? 0) + 1 ? best.id : undefined;
    if (target && claimed.has(target)) collisions.add(target);
    if (target) claimed.add(target);
    return { id: el.id, label: s.name, candidates: candidates.map(c => c.id), crowded, target };
  });
  return matches.map(m => ({ ...m, target: m.target && !collisions.has(m.target) ? m.target : undefined }));
}

// Only rewrite identifier slots. A label, text or parameter equal to an id is still text.
const referenceField = /(?:Id|Ids|Hint)$|^(?:branches|splits|supports|members|realizedBy|feeds|served|servedBy|spaces|level|elements|hidden|targets|include|exclude)$/;
function rewrite(el: BimElement, lookup: (id: ElementId) => ElementId): BimElement {
  const refs = new Set([...requiredMergeIds(el), ...recordRefs(el)]);
  function visit(v: unknown, k: string, parent: string): unknown {
    // Parameter names are user-defined, even when they look like reference fields.
    // recordRefs already accounts for typed material and layer-set dependencies.
    if (typeof v === "object" && (k === "values" || k === "typeValues" || k === "authoredRev")) return v;
    if (typeof v === "string" && (referenceField.test(k) || parent === "served" || (k === "id" && parent === "subject")) && k !== "classId") return lookup(asElementId(v));
    if (Array.isArray(v)) return v.map(item => visit(item, k, parent));
    if (!v || typeof v !== "object" || k === "reconciliation") return v;
    return Object.fromEntries(Object.entries(v).map(([name, item]) => [name, visit(item, name, k)]));
  }
  for (const ref of refs) lookup(ref);
  return visit(el, "", "") as BimElement;
}
const allowed = new Set(["wall", "slab", "opening", "grid", "column", "beam", "room", "level", "space", "ceiling", "space_separator",
  "part", "part_type", "element_type", "mep_system", "run_segment", "run_fitting", "service_link", "load_point", "zone", "view", "view_template",
  "sheet", "sheet_set", "viewport", "tag", "dimension", "drawing_item", "reference_plane", "mounting_plane"]);

export function reconciliationRefs(el: BimElement, model: ModelState) {
  const ids = new Set<ElementId>();
  rewrite(el, id => {
    if (id !== el.id && Object.hasOwn(model.elements, id)) ids.add(id);
    return id;
  });
  return [...ids];
}

/** Only resolve sources already visible to the caller. No mapping grants access.
 * Baselines belong to individual objects and may span many upstream revisions. */
export function reconciliationBaselines(local: ModelState, accessible: readonly string[]) {
  const names = new Map<string, string>(accessible.map(id => [hash([local.modelId, id]), id]));
  const result = new Map<string, { earliest: number; latest: number; objects: number }>();
  for (const el of elementValues(local.elements)) {
    if (!isLiveElement(el)) continue;
    for (const m of (el as Tracked).reconciliation ?? []) {
      const name = names.get(m.source);
      if (!name) continue;
      const pin = result.get(name) ?? { earliest: m.revision, latest: m.revision, objects: 0 };
      pin.earliest = Math.min(pin.earliest, m.revision);
      pin.latest = Math.max(pin.latest, m.revision);
      pin.objects++;
      result.set(name, pin);
    }
  }
  return result;
}

/** The host may attest the immutable snapshot that created an independent copy.
 * This selects a correspondence namespace, never a branch parent or a permission. */
export interface ReconciliationOrigin {
  readonly modelId: string;
  readonly revision: number;
}

export function planReconciliation(local: ModelState, incoming: ModelState, choices: readonly ReconcileChoice[], origin?: ReconciliationOrigin) {
  if (origin && (incoming.revision !== 0 || !origin.modelId || origin.modelId === incoming.modelId ||
      !Number.isSafeInteger(origin.revision) || origin.revision < 0)) throw Error("Only an original fork snapshot can represent an upstream revision.");
  return withModelStatePacks(local, () => planInDestination(local, incoming, choices, origin ?? incoming));
}

function planInDestination(local: ModelState, incoming: ModelState, choices: readonly ReconcileChoice[], identity: ReconciliationOrigin) {
  if (local.modelId === incoming.modelId || local.modelId === identity.modelId) throw Error("Choose an independent model.");
  const source = hash([local.modelId, identity.modelId]);
  const objects = elementValues(incoming.elements).filter(isLiveElement);
  const current: Tracked[] = elementValues(local.elements).filter(isLiveElement);
  const decisions = new Map(choices.map(c => [c.id, c]));
  if (decisions.size !== choices.length) throw Error("Choose once per object.");
  const mapped = new Map<string, Tracked>();
  const affected = new Map<string, string[]>();
  for (const el of current) {
    for (const m of el.reconciliation ?? []) if (m.source === source) {
      if (mapped.has(m.object)) throw Error("Resolve duplicate accepted mappings first.");
      mapped.set(m.object, el);
    }
    for (const ref of reconciliationRefs(el, local)) {
      const list = affected.get(ref);
      if (list) list.push(el.id);
      else affected.set(ref, [el.id]);
    }
  }
  const candidates = reconciliationCandidates(current, objects);
  const ids = new Map<ElementId, ElementId>();
  const peers = new Map<string, Set<ElementId>>();
  for (const { a, b } of incoming.connections) for (const [from, to] of [[a, b], [b, a]] as const) {
    const ends = peers.get(from.elementId) ?? new Set<ElementId>();
    ends.add(to.elementId);
    peers.set(from.elementId, ends);
  }
  const taken = new Set<string>();
  const rows = objects.map((el, i) => {
    const match = candidates[i];
    if (!match) throw Error("Missing correspondence.");
    const prev = mapped.get(el.id);
    const base = prev?.reconciliation?.find(m => m.source === source && m.object === el.id);
    const choice = decisions.get(el.id);
    decisions.delete(el.id);
    const selected = choice?.target;
    if (selected != null && !match.candidates.some(c => c === selected) && selected !== prev?.id) throw Error("Choose a listed candidate.");
    if (prev && selected !== undefined && selected !== prev.id) throw Error("An accepted mapping cannot be redirected.");
    const target = prev?.id ?? (selected === undefined ? match.target : selected ? asElementId(selected) : undefined);
    const destination: Tracked | undefined = target ? local.elements[target] : undefined;
    const ambiguous = !target && selected === undefined && (match.crowded || match.candidates.length > 0);
    const action = choice?.action ?? "defer";
    const changed = base && base.incoming !== stamp(el);
    const edited = base && prev && base.local !== stamp(prev);
    const state = base ? changed ? edited ? "conflict" : "updated" : edited ? "local edits" : "accepted"
      : ambiguous ? "ambiguous" : target ? "match" : "new";
    const out = target ?? asElementId("rc-" + hash([source, el.id]).slice(7, 39));
    const blocked = (!allowed.has(el.kind) && !surfaceFaceRow(el.kind)) || !!(base && identity.revision < base.revision) ||
      (!target && Object.hasOwn(local.elements, out)) || !!destination?.reconciliation?.some(m => m.source === source && m.object !== el.id);
    if (action !== "defer") {
      if (blocked || ambiguous || (!target && action === "keep")) throw Error("Resolve or defer " + el.id);
      if (taken.has(out)) throw Error("Two source objects cannot claim " + out);
      taken.add(out);
      ids.set(el.id, out);
    }
    if (prev && !blocked && !changed) ids.set(el.id, prev.id);
    const title = String(field(el, "title") ?? (el.kind === "sheet" ? field(el, "name") : "") ?? "");
    const dependencies = [...new Set([...reconciliationRefs(el, incoming), ...(peers.get(el.id) ?? [])])];
    const differences = destination && state !== "accepted" ? compareModelSnapshots(
      { [out]: destination }, { [out]: el }, { ids: [out], maxFieldsPerElement: 12 }
    ).modified[0]?.fields ?? [] : [];
    return { differences, id: el.id, kind: el.kind, label: [match.label, title].filter(Boolean).join(" · "), state, action, target, candidates: match.candidates,
      blocked, baseline: base?.revision, dependencies, impacts: affected.get(out) ?? [],
      caution: /superseded|owner.?s? (?:concept|changes)/i.test(title) ? "Reference drawing. Confirm design authority." : undefined };
  });
  if (decisions.size) throw Error("Source selection changed.");
  const writes: MergeWrite[] = [];
  const missing = new Set<string>();
  const adopted = new Set<string>();
  const changes: BimElement[] = [];
  for (const row of rows) {
    if (row.action === "defer" || row.state === "accepted" || row.state === "local edits") continue;
    const el = incoming.elements[row.id];
    const id = ids.get(row.id);
    if (!el || !id) throw Error("Resolve the source selection first.");
    const old: Tracked | undefined = local.elements[id];
    const take = row.action === "adopt";
    if (take) {
      adopted.add(el.id);
      for (const dep of row.dependencies) if (!ids.has(dep)) missing.add(dep);
    }
    const next = take ? rewrite(el, ref => {
      if (!Object.hasOwn(incoming.elements, ref)) return ref;
      if (!ids.has(ref)) missing.add(ref);
      return ids.get(ref) ?? ref;
    }) : old;
    if (!next) throw Error("Choose an existing record to keep.");
    const record = { ...next, id, version: old?.version ?? 0, authoredRev: old?.authoredRev ?? {} };
    const baseline = { source, object: el.id, revision: identity.revision, incoming: stamp(el), local: stamp(record) };
    const tracked: Tracked = { ...record, reconciliation: [...(old?.reconciliation ?? []).filter(m => m.source !== source), baseline] };
    if (take) changes.push(tracked);
    writes.push({ elementId: id, record: tracked });
  }
  const connectionKeys = (c: ModelState["connections"][number]) => [canonicalJson(c.a), canonicalJson(c.b)].sort().join("|");
  const existing = new Set(local.connections.map(connectionKeys));
  const occupied = new Map(local.connections.map(c => [c.id, connectionKeys(c)]));
  const problems = resolvedJointConflicts(id => local.elements[id] ?? null, writes).conflicts.map(c => c.words);
  if (!missing.size && writes.length) {
    for (const hit of mergeTargetLocks(local, writes)) problems.push(hit.words);
    // A kept endpoint can strand either the old service link or its replacement.
    const projected = draftElements(local.elements);
    const check = new Set<ElementId>();
    for (const { elementId, record } of writes) if (record) {
      for (const peer of serviceNeighbours(local.elements[elementId])) check.add(peer);
      projected[elementId] = record;
      check.add(elementId);
    }
    const issues: ValidationIssue[] = [];
    for (const id of check) {
      const record = projected[id];
      if (record) serviceIssues(projected, record, issues);
    }
    for (const issue of issues) problems.push(issue.message);
  }
  const add = incoming.connections.flatMap(c => {
    if (!adopted.has(c.a.elementId) && !adopted.has(c.b.elementId)) return [];
    const a = ids.get(c.a.elementId), b = ids.get(c.b.elementId);
    if (!a || !b) { missing.add(!a ? c.a.elementId : c.b.elementId); return []; }
    const ends = { a: { ...c.a, elementId: a }, b: { ...c.b, elementId: b } };
    const id = asConnectionId("rc-" + hash([source, c.id]).slice(7, 39));
    const proposed = { id, ...ends };
    if (existing.has(connectionKeys(proposed))) return [];
    if (occupied.has(id)) problems.push("Resolve the moved connection " + c.id + " before adopting.");
    return [proposed];
  });
  const removed = [...mapped].filter(([id]) => !isLiveElement(incoming.elements[id])).map(([, el]) => el.id);
  return { rows, writes, add, changes, missing: [...missing], problems, removed };
}

interface ImpactBounds {
  readonly ids: ReadonlySet<ElementId>;
  readonly boxes: readonly PlanBox[];
}

function collectBounds(model: ModelState, ids: ReadonlySet<ElementId>, boxes: PlanBox[]) {
  for (const id of ids) {
    const el = model.elements[id];
    const box = el && isLiveElement(el) && elementPlanBox(model, el);
    if (box) boxes.push(box);
  }
}

/** Before decisions, check only reviewed correspondences. Resolve bounds in each model's
 * own type and host graph, then traverse sibling references using destination IDs only. */
export function reconciliationImpactScope(local: ModelState, incoming: ModelState,
  plan: ReturnType<typeof planReconciliation>, choices: readonly ReconcileChoice[]) {
  if (choices.length) return { kind: "adopted" as const, objects: plan.changes.length, changes: plan.changes };
  const ids = new Set(plan.removed);
  const sourceIds = new Set<ElementId>();
  for (const row of plan.rows) {
    if (!row.target || (row.state !== "updated" && row.state !== "conflict")) continue;
    ids.add(row.target);
    sourceIds.add(row.id);
  }
  const boxes: PlanBox[] = [];
  withModelStatePacks(local, () => collectBounds(local, ids, boxes));
  withModelStatePacks(incoming, () => collectBounds(incoming, sourceIds, boxes));
  return { kind: "mapped" as const, objects: ids.size, changes: { ids, boxes } };
}

/** Plan overlap is a coordination hint, never proof of a clash or a reason to edit a sibling. */
export function reconciliationImpact(model: ModelState, changes: readonly BimElement[] | ImpactBounds) {
  return withModelStatePacks(model, () => impactInBranch(model, changes));
}

function impactInBranch(model: ModelState, changes: readonly BimElement[] | ImpactBounds) {
  const reverse = new Map<ElementId, ElementId[]>();
  const affected = "ids" in changes ? changes.ids : new Set(changes.map(el => el.id));
  const boxes = "boxes" in changes ? [...changes.boxes] : [];
  collectBounds(model, affected, boxes);
  if (!("ids" in changes)) for (const change of changes) {
    const box = elementPlanBox(model, change);
    if (box) boxes.push(box);
  }
  const nearby = new Set<ElementId>();
  for (const el of elementValues(model.elements)) {
    if (!isLiveElement(el)) continue;
    for (const id of reconciliationRefs(el, model)) {
      const list = reverse.get(id);
      if (list) list.push(el.id);
      else reverse.set(id, [el.id]);
    }
    if (affected.has(el.id) || !boxes.length) continue;
    const box = elementPlanBox(model, el);
    if (box && boxes.some(other => planBoxesMeet(box, other, 600))) nearby.add(el.id);
  }
  const reached = new Set([...affected, ...nearby]);
  for (const id of reached) for (const item of reverse.get(id) ?? []) reached.add(item);
  return [...reached].filter(id => !affected.has(id)).map(id => ({ id, nearby: nearby.has(id) }));
}
