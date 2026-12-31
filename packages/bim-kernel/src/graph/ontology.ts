// SPDX-License-Identifier: Apache-2.0
import type { Changeset } from "../changeset";
import { lengthText, unitSystemOf } from "../display-units";
import { sheetsShowingElements } from "../drawing/sheets-showing";
import { hostLineOf, openingSillMm } from "../hosting/rows";
import { isReadonlyArray } from "../is-readonly-array";
import { elementLevel } from "../surfaces/faces";
import { withModelStatePacks } from "../packs/scope";
import type { Question } from "../questions/types";
import { questionAnswersIn } from "../questions/records";
import type { Zone } from "../spaces/types";
import { zoneSpaceIds } from "../spaces/zone-bounds";
import { draftElements, elementValues, elementsOfKind, freezeElements } from "../store";
import { isRecord, storedField } from "../stored-record";
import { divergencesIn, submittalsIn } from "../submittals/records";
import type { BimElement, Level, ModelState, Opening, PartInstance, RunFitting, RunSegment, Wall } from "../types";
import { projectModelForAudience } from "./audience-projection";
import { anchorOfRequirementId, requirementsAt, requirementsOf } from "./engine";
import { drawingRefsOfRecord, evidenceOfRecord, filterPrivateNotesFor, linksOfRecord, publicNoteOf } from "./record-bedrock";
import { isDeterminationRecord, isRequirementStateRecord, isRuleRecordElement } from "./records";
import type { DeterminationBody, Requirement } from "./types";
import {
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_PREDICATES,
  ONTOLOGY_SCHEMA_VERSION,
  type KnownOntologyNodeType,
  type KnownOntologyPredicate,
  type OntologyChangeImpactSummary,
  type OntologyCoverage,
  type OntologyDirection,
  type OntologyEdge,
  type OntologyEdgeProvenance,
  type OntologyEvidenceRef,
  type OntologyGraphExport,
  type OntologyImpactItem,
  type OntologyMissingLink,
  type OntologyNode,
  type OntologyNodeType,
  type OntologyPath,
  type OntologyPathStep,
  type OntologyPredicate,
  type OntologyTruncation,
  type OntologyUnsupportedItem,
} from "./ontology-schema";

/**
 * Read-only engineering ontology graph projection, bounded traversal, and
 * change-impact queries over authoritative native kernel records (Issue #1880).
 *
 * Guarantees:
 * - Strictly read-only: never mutates `ModelState` and never keeps a second mutable model.
 * - Fail-closed visibility: applies `projectModelForAudience` and any caller
 *   visibility restrictions BEFORE building nodes, edges, counts, or diagnostics.
 * - No cross-caller unfiltered caches: visibility-restricted queries never observe
 *   another caller's nodes, edges, counts, or diagnostics.
 * - No topology guessing from display names or spatial proximity.
 */

export const DEFAULT_ONTOLOGY_MAX_DEPTH = 6;
export const MAX_ONTOLOGY_DEPTH = 12;
export const DEFAULT_ONTOLOGY_MAX_NODES = 200;
export const MAX_ONTOLOGY_NODES = 1000;
export const DEFAULT_ONTOLOGY_MAX_EDGES = 500;
export const MAX_ONTOLOGY_EDGES = 2500;
export const DEFAULT_ONTOLOGY_MAX_PATHS = 64;
export const MAX_ONTOLOGY_PATHS = 256;

export interface OntologyVisibility {
  /** Party id for `projectModelForAudience` (omit/null for outside audience, fail-closed; `"*"` only when host explicitly authorizes). */
  readonly readerPartyId?: string | null;
  /** Element/record IDs the caller may not observe. Filtered before traversal. */
  readonly restrictedIds?: readonly string[];
  /** Optional allowlist of element/record IDs visible to the caller. */
  readonly allowedIds?: readonly string[];
  /** Optional allowlist of partition disciplines visible to the caller. */
  readonly allowedDisciplines?: readonly string[];
}

export interface OntologyBranchInfo {
  readonly id?: string | null;
  readonly name?: string | null;
}

export interface OntologyGraphQueryOptions {
  /** Native element IDs, requirement IDs, node IDs, or exact recorded portable aliases (`ifc:*`, `linked:*`, `external:*`). */
  readonly startIds?: readonly string[];
  readonly direction?: OntologyDirection;
  readonly predicates?: readonly OntologyPredicate[];
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
  readonly maxPaths?: number;
  readonly includeSheets?: boolean;
  readonly includeRequirements?: boolean;
  readonly includeProvenance?: boolean;
  readonly changesets?: readonly Changeset[];
  readonly branch?: OntologyBranchInfo | null;
  readonly visibility?: OntologyVisibility;
}

export interface ChangeImpactQueryOptions {
  /** Native element IDs or exact recorded portable aliases to analyze for change impact. */
  readonly targetIds: readonly string[];
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
  readonly maxPaths?: number;
  readonly includeSheets?: boolean;
  readonly includeRequirements?: boolean;
  readonly includeProvenance?: boolean;
  readonly changesets?: readonly Changeset[];
  readonly branch?: OntologyBranchInfo | null;
  readonly visibility?: OntologyVisibility;
}

const KNOWN_PREDICATE_MAP = new Map<string, (typeof ONTOLOGY_PREDICATES)[number]>(
  ONTOLOGY_PREDICATES.map((p) => [p.id, p]),
);

const INVERSE_OF = (predicate: OntologyPredicate): string =>
  KNOWN_PREDICATE_MAP.get(predicate)?.inverse ?? `inverse_${predicate}`;

const clampInt = (value: number | undefined, fallback: number, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
};

const isDeleted = (el: BimElement | undefined): boolean =>
  !el || ("deleted" in el && (el as { readonly deleted?: boolean }).deleted === true);

const elemNodeId = (id: string): string => `element:${id}`;
const reqNodeId = (id: string): string => `requirement:${id}`;
const actorNodeId = (actor: Changeset["actor"]): string =>
  actor.provider ? `actor:${actor.provider}:${actor.id}` : `actor:${actor.id}`;
const branchKeyOf = (branch: OntologyBranchInfo | null | undefined): string =>
  branch?.id?.trim() || "main";
const editNodeId = (modelId: string, branchKey: string, rev: number): string =>
  `edit:${modelId}:${branchKey}:rev:${rev}`;
const revisionNodeId = (modelId: string, branchKey: string, rev: number): string =>
  `revision:${modelId}:${branchKey}:${rev}`;
const evidenceNodeId = (digest: string, assetRef: string): string =>
  `evidence:${digest}:${assetRef}`;
const modelRootNodeId = (modelId: string): string => `model:${modelId}`;

// ── Visibility projection (fail-closed, executed before graph construction) ──

interface VisibilityContext {
  readonly model: ModelState;
  readonly restricted: ReadonlySet<string>;
  readonly allowed: ReadonlySet<string> | null;
  readonly allowedDisciplines: ReadonlySet<string> | null;
  readonly applied: boolean;
}

function elementVisible(
  el: BimElement,
  restricted: ReadonlySet<string>,
  allowed: ReadonlySet<string> | null,
  allowedDisciplines: ReadonlySet<string> | null,
): boolean {
  const id = String(el.id);
  if (restricted.has(id)) return false;
  if (allowed !== null && !allowed.has(id)) return false;
  if (allowedDisciplines !== null) {
    const disc = el.partition?.discipline?.toLowerCase();
    if (disc && !allowedDisciplines.has(disc)) return false;
  }
  return true;
}

function projectModelForVisibility(model: ModelState, visibility: OntologyVisibility | undefined): VisibilityContext {
  const audienceProjected = projectModelForAudience(model, {
    readerPartyId: visibility?.readerPartyId ?? null,
  });
  const restricted = new Set((visibility?.restrictedIds ?? []).map(String));
  const allowed = visibility?.allowedIds ? new Set(visibility.allowedIds.map(String)) : null;
  const allowedDisciplines = visibility?.allowedDisciplines
    ? new Set(visibility.allowedDisciplines.map((d) => d.trim().toLowerCase()))
    : null;

  const applied =
    audienceProjected !== model ||
    restricted.size > 0 ||
    allowed !== null ||
    allowedDisciplines !== null ||
    (visibility?.readerPartyId?.trim() !== "*");

  if (restricted.size === 0 && allowed === null && allowedDisciplines === null) {
    return { model: audienceProjected, restricted, allowed, allowedDisciplines, applied };
  }

  const nextElements = draftElements(audienceProjected.elements);
  let removedAny = false;
  for (const el of elementValues(audienceProjected.elements)) {
    if (!elementVisible(el, restricted, allowed, allowedDisciplines)) {
      delete nextElements[el.id];
      removedAny = true;
    }
  }
  if (!removedAny) {
    return { model: audienceProjected, restricted, allowed, allowedDisciplines, applied };
  }
  const frozen = freezeElements(nextElements);
  const connections = audienceProjected.connections.filter(
    (c) => Boolean(frozen[c.a.elementId]) && Boolean(frozen[c.b.elementId]),
  );
  return {
    model: { ...audienceProjected, elements: frozen, connections },
    restricted,
    allowed,
    allowedDisciplines,
    applied: true,
  };
}

function sanitizeChangesets(
  changesets: readonly Changeset[] | undefined,
  vis: VisibilityContext,
  readerPartyId: string | null | undefined,
): readonly Changeset[] {
  if (!changesets || changesets.length === 0) return [];
  const visibleElement = (el: BimElement): boolean =>
    elementVisible(el, vis.restricted, vis.allowed, vis.allowedDisciplines);
  const visibleId = (id: string, prior?: BimElement | null): boolean => {
    if (vis.restricted.has(id)) return false;
    if (vis.allowed !== null && !vis.allowed.has(id)) return false;
    if (prior) return visibleElement(prior);
    const live = vis.model.elements[id];
    if (live) return visibleElement(live);
    return vis.allowedDisciplines === null;
  };
  const out: Changeset[] = [];
  for (const cs of changesets) {
    const filteredEls = cs.elements
      .filter(visibleElement)
      .map((el) => filterPrivateNotesFor(el, readerPartyId));
    const filteredRemoved = (cs.removedIds ?? []).filter((id) =>
      visibleId(String(id), cs.before?.[id] ?? null),
    );
    if (filteredEls.length === 0 && filteredRemoved.length === 0) continue;
    out.push({
      ...cs,
      elements: filteredEls,
      ...(filteredRemoved.length > 0 ? { removedIds: filteredRemoved } : { removedIds: undefined }),
      privateNoteOrigin: undefined,
    });
  }
  return out;
}

// ── Native element classification & portable alias extraction ────────────────

function isSensorPart(elements: ModelState["elements"], part: PartInstance): boolean {
  const roleVal = part.values["ontology.role"];
  if (roleVal === "sensor") return true;
  if (typeof part.values["sensor.measures_at"] === "string" && part.values["sensor.measures_at"].trim().length > 0) {
    return true;
  }
  const pt = elements[part.typeId];
  if (pt?.kind === "part_type") {
    const sections = pt.definition.sections ?? [];
    if (sections.length > 0 && sections.some((s) => s.role === "sensor")) return true;
  }
  return false;
}

function classifyElement(elements: ModelState["elements"], el: BimElement): KnownOntologyNodeType {
  if (el.kind === "part") return isSensorPart(elements, el) ? "sensor" : "part";
  if (el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "riser_segment") return "run";
  if (el.kind === "mep_system") return "system";
  if (el.kind === "zone") return "zone";
  if (el.kind === "space" || el.kind === "room") return "space";
  if (el.kind === "opening") return "opening";
  if (el.kind === "question") return "question";
  if (el.kind === "determination" || el.kind === "question_answer" || el.kind === "submittal" || el.kind === "divergence") {
    return "decision";
  }
  if (el.kind === "rule" || el.kind === "requirement_state") return "requirement";
  if (el.kind === "sheet") return "sheet";
  const kindStr: string = el.kind;
  if (kindStr.endsWith(".control_point") || kindStr === "control_point") return "sensor";
  return "host";
}

function labelOfElement(el: BimElement): string {
  switch (el.kind) {
    case "part":
      return el.mark || String(el.id);
    case "opening":
      return el.mark || String(el.id);
    case "space":
    case "room":
      return el.number && el.name ? `${el.number} ${el.name}` : el.name || el.number || String(el.id);
    case "zone":
    case "mep_system":
    case "level":
    case "view":
      return el.name || String(el.id);
    case "sheet":
      return `${el.number} ${el.title}`.trim();
    case "question":
      return el.number ? `${el.number}: ${el.text.slice(0, 64)}` : el.text.slice(0, 64);
    case "determination":
      return el.determination.title ?? el.determination.key;
    case "question_answer":
      return `Answer to ${el.answer.questionId}`;
    case "submittal":
      return el.submittal.title;
    case "divergence":
      return el.divergence.approvedProduct.label;
    case "rule":
      return el.rule.title;
    case "requirement_state":
      return el.state.requirementId;
    case "wall":
      return el.wallType ? `${el.wallType} (${el.id})` : String(el.id);
    case "run_fitting":
      return el.label || String(el.id);
    default: {
      const vals = storedField(el, "values");
      if (isRecord(vals)) {
        for (const [k, v] of Object.entries(vals)) {
          if (k.endsWith(".point_name") && typeof v === "string" && v.trim()) return v.trim();
        }
      }
      return String(el.id);
    }
  }
}

function aliasesOfElement(modelId: string, el: BimElement): readonly string[] {
  const aliases = new Set<string>([`model_element:${modelId}:${el.id}`]);
  const provenance = storedField(el, "provenance");
  if (isRecord(provenance)) {
    if (typeof provenance.ifcGlobalId === "string" && provenance.ifcGlobalId) {
      aliases.add(`ifc:${provenance.ifcGlobalId}`);
    }
    const linkedCopy = provenance.linkedCopy;
    if (isRecord(linkedCopy) && typeof linkedCopy.linkId === "string" && typeof linkedCopy.globalId === "string") {
      aliases.add(`linked:${linkedCopy.linkId}:${linkedCopy.globalId}`);
      aliases.add(`ifc:${linkedCopy.globalId}`);
    }
  }
  const externalRefs = storedField(el, "externalRefs");
  if (isReadonlyArray(externalRefs)) {
    for (const ref of externalRefs) {
      if (isRecord(ref) && typeof ref.provider === "string" && ref.provider && typeof ref.ref === "string" && ref.ref) {
        aliases.add(`external:${ref.provider}:${ref.ref}`);
      }
    }
  }
  const rule = storedField(el, "rule");
  if (isRecord(rule) && isRecord(rule.sourceRef) && typeof rule.sourceRef.provider === "string" && typeof rule.sourceRef.ref === "string") {
    aliases.add(`external:${rule.sourceRef.provider}:${rule.sourceRef.ref}`);
  }
  return [...aliases].sort();
}

function statusOfElement(el: BimElement): string | undefined {
  if (el.kind === "question") return el.status;
  if (el.kind === "determination") return el.determination.status;
  if (el.kind === "requirement_state") return el.state.status;
  if (el.kind === "rule") return el.rule.verification.status;
  if (el.kind === "submittal") return el.submittal.review?.state ?? "pending";
  if (el.kind === "divergence") return "divergence";
  return undefined;
}

function determinationTargetIds(det: DeterminationBody): readonly string[] {
  const ids = new Set<string>();
  const subj = det.subject as { readonly kind?: string; readonly id?: string; readonly ids?: readonly string[] };
  if (typeof subj.id === "string" && subj.id) ids.add(subj.id);
  if (isReadonlyArray(subj.ids)) {
    for (const id of subj.ids) if (typeof id === "string" && id) ids.add(id);
  }
  return [...ids];
}

// ── Exact geometric passes_through derivation (never proximity guessing) ────

function levelElevationMap(elements: ModelState["elements"]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const lvl of elementsOfKind(elements, "level") as readonly Level[]) {
    if (!isDeleted(lvl)) map.set(String(lvl.id), lvl.elevationMm);
  }
  return map;
}

function hostBaseElevationMm(elements: ModelState["elements"], host: BimElement): number {
  const lvl = elementLevel(elements, host);
  return lvl ? lvl.elevationMm : 0;
}

/**
 * Exact 3D intersection between a run segment centerline and an opening's cut
 * volume in its host wall. Requires the centerline to cross from one side of
 * the wall centerline plane to the other within the opening's exact width and
 * sill..head elevation window.
 */
function runPassesThroughOpening(
  elements: ModelState["elements"],
  levels: ReadonlyMap<string, number>,
  run: RunSegment,
  opening: Opening,
  host: Wall,
): { readonly hit: true; readonly sMm: number; readonly zMm: number } | null {
  const line = hostLineOf(host, elements);
  if (!line) return null;
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const runLvlZ = levels.get(String(run.levelId)) ?? 0;
  const ax = run.start.x;
  const ay = run.start.y;
  const az = runLvlZ + run.start.z;
  const bx = run.end.x;
  const by = run.end.y;
  const bz = runLvlZ + run.end.z;

  const dA = (ax - line.start.x) * nx + (ay - line.start.y) * ny;
  const dB = (bx - line.start.x) * nx + (by - line.start.y) * ny;
  // Must strictly cross the host plane (opposite sides, non-parallel).
  if (dA * dB >= 0) return null;
  const denom = dB - dA;
  if (Math.abs(denom) < 1e-6) return null;
  const t = -dA / denom;
  if (t < 0 || t > 1) return null;

  const hx = ax + t * (bx - ax);
  const hy = ay + t * (by - ay);
  const hz = az + t * (bz - az);

  const sHit = (hx - line.start.x) * ux + (hy - line.start.y) * uy;
  const halfW = opening.width / 2;
  if (sHit < opening.offset - halfW || sHit > opening.offset + halfW) return null;

  const baseZ = hostBaseElevationMm(elements, host);
  const sillZ = baseZ + openingSillMm(opening, elements);
  const headZ = sillZ + opening.height;
  if (hz < sillZ || hz > headZ) return null;

  return { hit: true, sMm: Math.round(sHit * 10) / 10, zMm: Math.round(hz * 10) / 10 };
}

// ── Internal mutable graph accumulator (read-only view over projected model) ─

interface GraphStore {
  readonly nodes: Map<string, OntologyNode>;
  readonly edges: Map<string, OntologyEdge>;
  readonly outgoing: Map<string, OntologyEdge[]>;
  readonly incoming: Map<string, OntologyEdge[]>;
  readonly evidence: Map<string, OntologyEvidenceRef>;
  readonly aliasIndex: Map<string, string[]>;
  readonly evaluatedRules: Set<string>;
}

function createGraphStore(): GraphStore {
  return {
    nodes: new Map(),
    edges: new Map(),
    outgoing: new Map(),
    incoming: new Map(),
    evidence: new Map(),
    aliasIndex: new Map(),
    evaluatedRules: new Set(),
  };
}

function addNode(store: GraphStore, node: OntologyNode): void {
  if (store.nodes.has(node.id)) return;
  store.nodes.set(node.id, node);
  const keys = [node.id, node.nativeId, ...node.aliases];
  for (const key of keys) {
    const list = store.aliasIndex.get(key);
    if (list) {
      if (!list.includes(node.id)) list.push(node.id);
    } else {
      store.aliasIndex.set(key, [node.id]);
    }
  }
}

function addEvidence(store: GraphStore, ev: OntologyEvidenceRef): string {
  if (!store.evidence.has(ev.id)) store.evidence.set(ev.id, ev);
  return ev.id;
}

function addEdge(
  store: GraphStore,
  edge: Omit<OntologyEdge, "id" | "inverse">,
): void {
  if (!store.nodes.has(edge.from) || !store.nodes.has(edge.to)) return;
  const id = `${edge.from}|${edge.predicate}|${edge.to}`;
  const existing = store.edges.get(id);
  if (existing) {
    // Prefer recorded provenance over derived if both exist; merge evidence IDs.
    const mergedEv = [...new Set([...existing.evidenceIds, ...edge.evidenceIds])];
    const provenance: OntologyEdgeProvenance =
      existing.provenance === "recorded" || edge.provenance === "recorded" ? "recorded" : "derived";
    const updated: OntologyEdge = {
      ...existing,
      provenance,
      ...(provenance === "recorded" ? { rule: undefined } : existing.rule ? { rule: existing.rule } : edge.rule ? { rule: edge.rule } : {}),
      evidenceIds: mergedEv,
    };
    store.edges.set(id, updated);
    const outList = store.outgoing.get(edge.from);
    if (outList) {
      const idx = outList.findIndex((e) => e.id === id);
      if (idx >= 0) outList[idx] = updated;
    }
    const inList = store.incoming.get(edge.to);
    if (inList) {
      const idx = inList.findIndex((e) => e.id === id);
      if (idx >= 0) inList[idx] = updated;
    }
    return;
  }
  const full: OntologyEdge = {
    ...edge,
    id,
    inverse: INVERSE_OF(edge.predicate),
  };
  store.edges.set(id, full);
  const outList = store.outgoing.get(edge.from);
  if (outList) outList.push(full);
  else store.outgoing.set(edge.from, [full]);
  const inList = store.incoming.get(edge.to);
  if (inList) inList.push(full);
  else store.incoming.set(edge.to, [full]);
  if (edge.provenance === "derived" && edge.rule) {
    store.evaluatedRules.add(edge.rule);
  }
}

function registerElementNode(store: GraphStore, model: ModelState, el: BimElement): string {
  const id = elemNodeId(String(el.id));
  if (store.nodes.has(id)) return id;
  const type = classifyElement(model.elements, el);
  const pubNote = publicNoteOf(el);
  const status = statusOfElement(el);
  let quantity: OntologyNode["quantity"];
  if (el.kind === "determination") {
    quantity = { value: el.determination.value, ...(el.determination.unit ? { unit: el.determination.unit } : {}) };
  }
  addNode(store, {
    id,
    type,
    nativeId: String(el.id),
    nativeKind: el.kind,
    label: labelOfElement(el),
    aliases: aliasesOfElement(model.modelId, el),
    ...(status ? { status } : {}),
    ...(quantity ? { quantity } : {}),
    ...(type === "requirement" ? { reviewNote: "candidate_for_review" as const } : {}),
    ...(pubNote ? { publicNote: pubNote } : {}),
  });
  return id;
}

function registerRequirementNode(store: GraphStore, req: Requirement): string {
  const id = reqNodeId(req.id);
  if (store.nodes.has(id)) return id;
  const aliases = [`requirement_id:${req.id}`, `rule:${req.provider}:${req.ruleId}`];
  if (req.sourceRef) aliases.push(`external:${req.sourceRef.provider}:${req.sourceRef.ref}`);
  addNode(store, {
    id,
    type: "requirement",
    nativeId: req.id,
    nativeKind: "requirement",
    label: req.title || req.key,
    aliases: [...new Set(aliases)].sort(),
    status: req.status,
    quantity: { value: req.value, ...(req.unit ? { unit: req.unit } : {}) },
    reviewNote: "candidate_for_review",
  });
  return id;
}

// ── Native record extraction into read-only ontology graph ───────────────────

function buildBaseOntologyGraph(
  model: ModelState,
  changesets: readonly Changeset[],
  branchKey: string,
  includeRequirements: boolean,
): { readonly store: GraphStore; readonly derivedReqs: readonly Requirement[] } {
  const store = createGraphStore();
  const elements = model.elements;

  // 1. Register live native elements (excluding purely structural/drawing noise like viewports/drawing_items/part_types/tags).
  const GRAPH_EXCLUDED_KINDS: ReadonlySet<string> = new Set([
    "part_type",
    "element_type",
    "viewport",
    "view",
    "view_template",
    "drawing_item",
    "tag",
    "dimension",
    "grid",
    "sheet_set",
    "service_link",
    "service_catalog",
    "ifc_set",
    "mesh_file",
    "underlay_vectors",
    "drawing_underlay",
    "space_separator",
    "group",
    "phase",
    "phase_filter",
    "organization_settings",
  ]);

  const liveById = new Map<string, BimElement>();
  for (const el of elementValues(elements)) {
    if (isDeleted(el)) continue;
    liveById.set(String(el.id), el);
    if (GRAPH_EXCLUDED_KINDS.has(el.kind)) continue;
    registerElementNode(store, model, el);
  }

  const hasLive = (id: string | undefined): id is string =>
    typeof id === "string" && id.length > 0 && liveById.has(id) && store.nodes.has(elemNodeId(id));

  // 2. Service links: `feeds` (recorded) and `measures_at` (recorded when role=measurement/measures_at).
  for (const link of elementsOfKind(elements, "service_link")) {
    if (isDeleted(link)) continue;
    const srcId = String(link.source.elementId);
    if (!hasLive(srcId)) continue;
    const roleStr: string = link.role;
    const isMeasurement = roleStr === "measurement" || roleStr === "measures_at";
    const isControl = link.adapter === "controls" || roleStr === "control_signal";
    for (const member of link.members) {
      const dstId = String(member.elementId);
      if (!hasLive(dstId)) continue;
      if (isMeasurement) {
        const evId = addEvidence(store, {
          id: `ev:service_link:${link.id}:${srcId}:${dstId}`,
          kind: "record_field",
          elementId: String(link.id),
          field: "service_link.source->members[role=measurement]",
          summary: `Service link ${link.id} records measurement from ${srcId} to ${dstId}`,
        });
        addEdge(store, {
          predicate: "measures_at",
          from: elemNodeId(srcId),
          to: elemNodeId(dstId),
          provenance: "recorded",
          sourceField: "service_link[role=measurement]",
          evidenceIds: [evId],
        });
      } else if (!isControl) {
        const evId = addEvidence(store, {
          id: `ev:service_link:${link.id}:${srcId}:${dstId}`,
          kind: "record_field",
          elementId: String(link.id),
          field: "service_link.source->members",
          summary: `Service link ${link.id} records ${srcId} feeds ${dstId}`,
        });
        addEdge(store, {
          predicate: "feeds",
          from: elemNodeId(srcId),
          to: elemNodeId(dstId),
          provenance: "recorded",
          sourceField: "service_link.source.elementId->members[].elementId",
          evidenceIds: [evId],
        });
      }
    }
  }

  // 3. Explicit directional model.connections (`out` -> `in`) -> derived `feeds`.
  for (const conn of model.connections) {
    const aId = String(conn.a.elementId);
    const bId = String(conn.b.elementId);
    if (!hasLive(aId) || !hasLive(bId)) continue;
    let fromId: string | null = null;
    let toId: string | null = null;
    if (conn.a.end === "out" && conn.b.end === "in") {
      fromId = aId;
      toId = bId;
    } else if (conn.b.end === "out" && conn.a.end === "in") {
      fromId = bId;
      toId = aId;
    }
    if (fromId && toId) {
      const evId = addEvidence(store, {
        id: `ev:conn:${conn.id}`,
        kind: "derived_rule",
        elementId: String(conn.id),
        rule: "directed_connector_link",
        summary: `Connection ${conn.id} joins ${fromId}:out to ${toId}:in`,
      });
      addEdge(store, {
        predicate: "feeds",
        from: elemNodeId(fromId),
        to: elemNodeId(toId),
        provenance: "derived",
        sourceField: "model.connections[out->in]",
        rule: "directed_connector_link",
        evidenceIds: [evId],
      });
    }
  }

  // 4. Runs (`run_segment`, `run_fitting`): `part_of` system (recorded) and `hosts` fitting on segment (recorded).
  const runSystemById = new Map<string, string>();
  for (const seg of elementsOfKind(elements, "run_segment") as readonly RunSegment[]) {
    if (isDeleted(seg)) continue;
    const segId = String(seg.id);
    const sysId = String(seg.systemId);
    if (hasLive(segId) && hasLive(sysId)) {
      runSystemById.set(segId, sysId);
      const evId = addEvidence(store, {
        id: `ev:run_sys:${segId}:${sysId}`,
        kind: "record_field",
        elementId: segId,
        field: "run_segment.systemId",
        summary: `Run segment ${segId} declares systemId ${sysId}`,
      });
      addEdge(store, {
        predicate: "part_of",
        from: elemNodeId(segId),
        to: elemNodeId(sysId),
        provenance: "recorded",
        sourceField: "run_segment.systemId",
        evidenceIds: [evId],
      });
    }
    // Explicit recorded passes_through opening IDs if authored on values["ontology.passes_through"].
    const explicitPass = seg.values?.["ontology.passes_through"];
    if (typeof explicitPass === "string" && explicitPass.trim()) {
      for (const rawOpId of explicitPass.split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!hasLive(rawOpId)) continue;
        const opEl = liveById.get(rawOpId);
        if (opEl?.kind !== "opening") continue;
        const evId = addEvidence(store, {
          id: `ev:run_pass_rec:${segId}:${rawOpId}`,
          kind: "record_field",
          elementId: segId,
          field: "run_segment.values[ontology.passes_through]",
          summary: `Run ${segId} explicitly records passage through opening ${rawOpId}`,
        });
        addEdge(store, {
          predicate: "passes_through",
          from: elemNodeId(segId),
          to: elemNodeId(rawOpId),
          provenance: "recorded",
          sourceField: "run_segment.values[ontology.passes_through]",
          evidenceIds: [evId],
        });
      }
    }
  }

  for (const fit of elementsOfKind(elements, "run_fitting") as readonly RunFitting[]) {
    if (isDeleted(fit)) continue;
    const fitId = String(fit.id);
    const sysId = String(fit.systemId);
    if (hasLive(fitId) && hasLive(sysId)) {
      runSystemById.set(fitId, sysId);
      const evId = addEvidence(store, {
        id: `ev:fit_sys:${fitId}:${sysId}`,
        kind: "record_field",
        elementId: fitId,
        field: "run_fitting.systemId",
        summary: `Run fitting ${fitId} declares systemId ${sysId}`,
      });
      addEdge(store, {
        predicate: "part_of",
        from: elemNodeId(fitId),
        to: elemNodeId(sysId),
        provenance: "recorded",
        sourceField: "run_fitting.systemId",
        evidenceIds: [evId],
      });
    }
    const hostSegId = fit.host?.segmentId ? String(fit.host.segmentId) : undefined;
    if (hasLive(fitId) && hasLive(hostSegId)) {
      const evId = addEvidence(store, {
        id: `ev:fit_host:${hostSegId}:${fitId}`,
        kind: "record_field",
        elementId: fitId,
        field: "run_fitting.host.segmentId",
        summary: `Run segment ${hostSegId} hosts fitting ${fitId}`,
      });
      addEdge(store, {
        predicate: "hosts",
        from: elemNodeId(hostSegId),
        to: elemNodeId(fitId),
        provenance: "recorded",
        sourceField: "run_fitting.host.segmentId",
        evidenceIds: [evId],
      });
    }
  }

  // 5. Placed parts: `part_of` system via links (derived), `hosts` via part.host (recorded), `measures_at` for sensors.
  const partSystems = new Map<string, Set<string>>();
  for (const part of elementsOfKind(elements, "part") as readonly PartInstance[]) {
    if (isDeleted(part)) continue;
    const partId = String(part.id);
    if (!hasLive(partId)) continue;
    const sensor = isSensorPart(elements, part);

    // Part connected to run_segment / run_fitting -> derived `part_of` system.
    if (part.links) {
      for (const [connector, ref] of Object.entries(part.links)) {
        const sysId = runSystemById.get(String(ref.elementId));
        if (!sysId || !hasLive(sysId)) continue;
        let set = partSystems.get(partId);
        if (!set) {
          set = new Set();
          partSystems.set(partId, set);
        }
        set.add(sysId);
        const evId = addEvidence(store, {
          id: `ev:part_sys:${partId}:${sysId}:${connector}`,
          kind: "derived_rule",
          elementId: partId,
          field: `part.links.${connector}`,
          rule: "part_connected_to_system_run",
          summary: `Part ${partId} connector "${connector}" joins run ${ref.elementId} of system ${sysId}`,
        });
        addEdge(store, {
          predicate: "part_of",
          from: elemNodeId(partId),
          to: elemNodeId(sysId),
          provenance: "derived",
          sourceField: "part.links->run_segment.systemId",
          rule: "part_connected_to_system_run",
          evidenceIds: [evId],
        });
      }
    }

    // Recorded `hosts` from part.host.elementId.
    const hostElId =
      part.host && "elementId" in part.host && typeof part.host.elementId === "string"
        ? String(part.host.elementId)
        : undefined;
    if (hasLive(hostElId)) {
      const evId = addEvidence(store, {
        id: `ev:part_host:${hostElId}:${partId}`,
        kind: "record_field",
        elementId: partId,
        field: "part.host.elementId",
        summary: `Element ${hostElId} hosts part ${partId}`,
      });
      addEdge(store, {
        predicate: "hosts",
        from: elemNodeId(hostElId),
        to: elemNodeId(partId),
        provenance: "recorded",
        sourceField: "part.host.elementId",
        evidenceIds: [evId],
      });
      if (sensor) {
        const mEvId = addEvidence(store, {
          id: `ev:sensor_host:${partId}:${hostElId}`,
          kind: "derived_rule",
          elementId: partId,
          field: "part.host.elementId",
          rule: "sensor_hosted_on_target",
          summary: `Sensor ${partId} measures at host ${hostElId}`,
        });
        addEdge(store, {
          predicate: "measures_at",
          from: elemNodeId(partId),
          to: elemNodeId(hostElId),
          provenance: "derived",
          sourceField: "part.host.elementId",
          rule: "sensor_hosted_on_target",
          evidenceIds: [mEvId],
        });
      }
    }

    // Recorded `part.values["sensor.measures_at"]`.
    const explicitTarget = part.values["sensor.measures_at"];
    if (typeof explicitTarget === "string" && hasLive(explicitTarget.trim())) {
      const targetId = explicitTarget.trim();
      const evId = addEvidence(store, {
        id: `ev:sensor_val:${partId}:${targetId}`,
        kind: "record_field",
        elementId: partId,
        field: "part.values[sensor.measures_at]",
        summary: `Sensor ${partId} explicitly measures at ${targetId}`,
      });
      addEdge(store, {
        predicate: "measures_at",
        from: elemNodeId(partId),
        to: elemNodeId(targetId),
        provenance: "recorded",
        sourceField: "part.values[sensor.measures_at]",
        evidenceIds: [evId],
      });
    }

    // Sensor mounted on run (`supportedRunId`).
    if (sensor && part.supportedRunId && hasLive(String(part.supportedRunId))) {
      const runId = String(part.supportedRunId);
      const evId = addEvidence(store, {
        id: `ev:sensor_run:${partId}:${runId}`,
        kind: "derived_rule",
        elementId: partId,
        field: "part.supportedRunId",
        rule: "sensor_mounted_on_run",
        summary: `Sensor ${partId} measures at supported run ${runId}`,
      });
      addEdge(store, {
        predicate: "measures_at",
        from: elemNodeId(partId),
        to: elemNodeId(runId),
        provenance: "derived",
        sourceField: "part.supportedRunId",
        rule: "sensor_mounted_on_run",
        evidenceIds: [evId],
      });
    }
  }

  // 6. Control point records (`*.control_point`) -> recorded `measures_at`.
  for (const el of liveById.values()) {
    const kindStr: string = el.kind;
    if (!(kindStr.endsWith(".control_point") || kindStr === "control_point")) continue;
    const ptId = String(el.id);
    if (!hasLive(ptId)) continue;
    const vals = storedField(el, "values");
    if (!isRecord(vals)) continue;
    for (const [k, v] of Object.entries(vals)) {
      if ((k.endsWith(".point_host") || k.endsWith(".point_serves")) && typeof v === "string" && hasLive(v)) {
        const evId = addEvidence(store, {
          id: `ev:cpoint:${ptId}:${k}:${v}`,
          kind: "record_field",
          elementId: ptId,
          field: `values[${k}]`,
          summary: `Control point ${ptId} measures at ${v} via ${k}`,
        });
        addEdge(store, {
          predicate: "measures_at",
          from: elemNodeId(ptId),
          to: elemNodeId(v),
          provenance: "recorded",
          sourceField: "control_point.values[*.point_host|*.point_serves]",
          evidenceIds: [evId],
        });
      }
    }
  }

  // 7. Openings (`hosts` recorded) and exact 3D `passes_through` (derived).
  const levels = levelElevationMap(elements);
  const liveRuns = (elementsOfKind(elements, "run_segment") as readonly RunSegment[]).filter((r) => !isDeleted(r));
  for (const opening of elementsOfKind(elements, "opening") as readonly Opening[]) {
    if (isDeleted(opening)) continue;
    const opId = String(opening.id);
    const hostId = String(opening.hostId);
    if (hasLive(opId) && hasLive(hostId)) {
      const evId = addEvidence(store, {
        id: `ev:open_host:${hostId}:${opId}`,
        kind: "record_field",
        elementId: opId,
        field: "opening.hostId",
        summary: `Host ${hostId} hosts opening ${opId}`,
      });
      addEdge(store, {
        predicate: "hosts",
        from: elemNodeId(hostId),
        to: elemNodeId(opId),
        provenance: "recorded",
        sourceField: "opening.hostId",
        unit: "mm",
        evidenceIds: [evId],
      });
    }
    const hostEl = liveById.get(hostId);
    if (hostEl?.kind === "wall" && hasLive(opId)) {
      for (const run of liveRuns) {
        const runId = String(run.id);
        if (!hasLive(runId)) continue;
        const hit = runPassesThroughOpening(elements, levels, run, opening, hostEl);
        if (!hit) continue;
        const units = unitSystemOf(model);
        const evId = addEvidence(store, {
          id: `ev:pass:${runId}:${opId}`,
          kind: "derived_rule",
          elementId: runId,
          rule: "exact_opening_void_intersection",
          summary: `Run ${runId} centerline intersects opening ${opId} on host ${hostId} at station ${lengthText(hit.sMm, units)}, elevation ${lengthText(hit.zMm, units)}`,
        });
        addEdge(store, {
          predicate: "passes_through",
          from: elemNodeId(runId),
          to: elemNodeId(opId),
          provenance: "derived",
          sourceField: "run_segment.start/end x opening cut prism",
          rule: "exact_opening_void_intersection",
          unit: "mm",
          evidenceIds: [evId],
        });
      }
    }
  }

  // 8. Zones & Spaces: `contains` (recorded) and `serves` (recorded + derived via system).
  for (const zone of elementsOfKind(elements, "zone") as readonly Zone[]) {
    if (isDeleted(zone)) continue;
    const zId = String(zone.id);
    if (!hasLive(zId)) continue;
    for (const spId of zoneSpaceIds(zone)) {
      if (!hasLive(String(spId))) continue;
      const evId = addEvidence(store, {
        id: `ev:zone_space:${zId}:${spId}`,
        kind: "record_field",
        elementId: zId,
        field: "zone.spaceIds",
        summary: `Zone ${zId} contains space ${spId}`,
      });
      addEdge(store, {
        predicate: "contains",
        from: elemNodeId(zId),
        to: elemNodeId(String(spId)),
        provenance: "recorded",
        sourceField: "zone.spaceIds",
        evidenceIds: [evId],
      });
    }
    if (zone.parentId && hasLive(String(zone.parentId))) {
      const pId = String(zone.parentId);
      const evId = addEvidence(store, {
        id: `ev:zone_parent:${pId}:${zId}`,
        kind: "record_field",
        elementId: zId,
        field: "zone.parentId",
        summary: `Zone ${pId} contains child zone ${zId}`,
      });
      addEdge(store, {
        predicate: "contains",
        from: elemNodeId(pId),
        to: elemNodeId(zId),
        provenance: "recorded",
        sourceField: "zone.parentId",
        evidenceIds: [evId],
      });
    }
    if (zone.servedBy && hasLive(String(zone.servedBy))) {
      const srvId = String(zone.servedBy);
      const evId = addEvidence(store, {
        id: `ev:zone_served:${srvId}:${zId}`,
        kind: "record_field",
        elementId: zId,
        field: "zone.servedBy",
        summary: `${srvId} serves zone ${zId}`,
      });
      addEdge(store, {
        predicate: "serves",
        from: elemNodeId(srvId),
        to: elemNodeId(zId),
        provenance: "recorded",
        sourceField: "zone.servedBy",
        evidenceIds: [evId],
      });
      // Derived: if servedBy is equipment connected to system(s), system also serves zone.
      for (const sysId of partSystems.get(srvId) ?? []) {
        if (!hasLive(sysId) || sysId === srvId) continue;
        const sysEvId = addEvidence(store, {
          id: `ev:sys_serves_zone:${sysId}:${zId}:${srvId}`,
          kind: "derived_rule",
          elementId: zId,
          rule: "system_serves_zone_via_equipment",
          summary: `System ${sysId} serves zone ${zId} through equipment ${srvId}`,
        });
        addEdge(store, {
          predicate: "serves",
          from: elemNodeId(sysId),
          to: elemNodeId(zId),
          provenance: "derived",
          sourceField: "zone.servedBy + part.links->run_segment.systemId",
          rule: "system_serves_zone_via_equipment",
          evidenceIds: [sysEvId],
        });
      }
    }
  }

  for (const space of elementsOfKind(elements, "space")) {
    if (isDeleted(space)) continue;
    const spId = String(space.id);
    if (space.parentId && hasLive(spId) && hasLive(String(space.parentId))) {
      const pId = String(space.parentId);
      const evId = addEvidence(store, {
        id: `ev:space_parent:${pId}:${spId}`,
        kind: "record_field",
        elementId: spId,
        field: "space.parentId",
        summary: `Space ${pId} contains child space ${spId}`,
      });
      addEdge(store, {
        predicate: "contains",
        from: elemNodeId(pId),
        to: elemNodeId(spId),
        provenance: "recorded",
        sourceField: "space.parentId",
        evidenceIds: [evId],
      });
    }
  }

  // 9. Requirements graph (`applies_to`) — derived requirements + requirement_state + manual rule anchors.
  const derivedReqs: Requirement[] = [];
  const reqIdsByRuleKey = new Map<string, string[]>();
  if (includeRequirements) {
    const reqs = withModelStatePacks(model, () => requirementsOf(model));
    for (const r of reqs) {
      derivedReqs.push(r);
      const rNodeId = registerRequirementNode(store, r);
      const rk = `${r.provider}:${r.ruleId}`;
      const list = reqIdsByRuleKey.get(rk);
      if (list) list.push(rNodeId);
      else reqIdsByRuleKey.set(rk, [rNodeId]);
      const byRuleOnly = reqIdsByRuleKey.get(r.ruleId);
      if (byRuleOnly) byRuleOnly.push(rNodeId);
      else reqIdsByRuleKey.set(r.ruleId, [rNodeId]);

      let targetNodeId: string | null = null;
      if (r.anchor.kind === "model" || r.anchor.id === null) {
        const mId = modelRootNodeId(model.modelId);
        addNode(store, {
          id: mId,
          type: "model",
          nativeId: model.modelId,
          nativeKind: "model",
          label: model.modelId,
          aliases: [`model:${model.modelId}`],
        });
        targetNodeId = mId;
      } else if (hasLive(r.anchor.id)) {
        targetNodeId = elemNodeId(r.anchor.id);
      }
      if (targetNodeId) {
        const evId = addEvidence(store, {
          id: `ev:req_apply:${r.id}:${targetNodeId}`,
          kind: "derived_rule",
          rule: "requirements_graph_anchor",
          summary: `Requirement ${r.id} (${r.citation.instrument} ${r.citation.edition} §${r.citation.section}) applies to ${r.anchor.id ?? "model"}`,
        });
        addEdge(store, {
          predicate: "applies_to",
          from: rNodeId,
          to: targetNodeId,
          provenance: "derived",
          sourceField: "rule.produces[].anchor",
          rule: "requirements_graph_anchor",
          ...(r.unit ? { unit: r.unit } : {}),
          evidenceIds: [evId],
        });
      }
    }

    // Stored `requirement_state` records whose anchor exists even if no compiled source emitted them.
    for (const el of elementsOfKind(elements, "requirement_state")) {
      if (isDeleted(el) || !isRequirementStateRecord(el)) continue;
      const stId = String(el.id);
      const anchor = anchorOfRequirementId(el.state.requirementId, elements);
      if (anchor?.id && hasLive(stId) && hasLive(String(anchor.id))) {
        const evId = addEvidence(store, {
          id: `ev:req_state:${stId}:${anchor.id}`,
          kind: "record_field",
          elementId: stId,
          field: "requirement_state.state.requirementId",
          summary: `Requirement state ${stId} applies to ${anchor.id}`,
        });
        addEdge(store, {
          predicate: "applies_to",
          from: elemNodeId(stId),
          to: elemNodeId(String(anchor.id)),
          provenance: "recorded",
          sourceField: "requirement_state.state.requirementId",
          ...(el.state.unit ? { unit: el.state.unit } : {}),
          evidenceIds: [evId],
        });
      }
    }

    // Manual local `rule` elements with explicit `appliesAt.anchors`.
    for (const el of elementsOfKind(elements, "rule")) {
      if (isDeleted(el) || !isRuleRecordElement(el)) continue;
      const ruleElId = String(el.id);
      if (!hasLive(ruleElId)) continue;
      for (const a of el.rule.appliesAt?.anchors ?? []) {
        if (a.id && hasLive(a.id)) {
          const evId = addEvidence(store, {
            id: `ev:rule_anchor:${ruleElId}:${a.id}`,
            kind: "record_field",
            elementId: ruleElId,
            field: "rule.appliesAt.anchors",
            summary: `Rule ${el.rule.ruleId} applies to ${a.id}`,
          });
          addEdge(store, {
            predicate: "applies_to",
            from: elemNodeId(ruleElId),
            to: elemNodeId(a.id),
            provenance: "recorded",
            sourceField: "rule.appliesAt.anchors",
            evidenceIds: [evId],
          });
        }
      }
    }
  }

  // 10. Questions (`references`), QuestionAnswers (`answers`), Determinations / Submittals / Divergences (`references`, `answers`, `cites`).
  for (const q of elementsOfKind(elements, "question") as readonly Question[]) {
    if (isDeleted(q)) continue;
    const qId = String(q.id);
    if (!hasLive(qId)) continue;
    for (const targetId of q.anchor.elementIds) {
      const tid = String(targetId);
      if (!hasLive(tid)) continue;
      const evId = addEvidence(store, {
        id: `ev:q_ref:${qId}:${tid}`,
        kind: "record_field",
        elementId: qId,
        field: "question.anchor.elementIds",
        summary: `Question ${q.number || qId} references ${tid}`,
      });
      addEdge(store, {
        predicate: "references",
        from: elemNodeId(qId),
        to: elemNodeId(tid),
        provenance: "recorded",
        sourceField: "question.anchor.elementIds",
        evidenceIds: [evId],
      });
    }
    for (const docRef of drawingRefsOfRecord(q)) {
      const tid = String(docRef.id);
      if (!hasLive(tid)) continue;
      const evId = addEvidence(store, {
        id: `ev:q_doc:${qId}:${tid}`,
        kind: "record_field",
        elementId: qId,
        field: "question.anchor.documentRefs",
        summary: `Question ${q.number || qId} references drawing ${tid}`,
      });
      addEdge(store, {
        predicate: "references",
        from: elemNodeId(qId),
        to: elemNodeId(tid),
        provenance: "recorded",
        sourceField: "question.anchor.documentRefs",
        evidenceIds: [evId],
      });
    }
    for (const reqRef of q.anchor.requirementRefs ?? []) {
      const targetNode = store.nodes.has(reqNodeId(reqRef))
        ? reqNodeId(reqRef)
        : hasLive(reqRef)
          ? elemNodeId(reqRef)
          : null;
      if (!targetNode) continue;
      const evId = addEvidence(store, {
        id: `ev:q_req:${qId}:${targetNode}`,
        kind: "record_field",
        elementId: qId,
        field: "question.anchor.requirementRefs",
        summary: `Question ${q.number || qId} references requirement ${reqRef}`,
      });
      addEdge(store, {
        predicate: "references",
        from: elemNodeId(qId),
        to: targetNode,
        provenance: "recorded",
        sourceField: "question.anchor.requirementRefs",
        evidenceIds: [evId],
      });
    }
  }

  for (const ans of questionAnswersIn(elements)) {
    if (isDeleted(ans)) continue;
    const ansId = String(ans.id);
    const qId = String(ans.answer.questionId);
    if (hasLive(ansId) && hasLive(qId)) {
      const evId = addEvidence(store, {
        id: `ev:ans_q:${ansId}:${qId}`,
        kind: "record_field",
        elementId: ansId,
        field: "question_answer.answer.questionId",
        summary: `Question answer ${ansId} answers question ${qId}`,
      });
      addEdge(store, {
        predicate: "answers",
        from: elemNodeId(ansId),
        to: elemNodeId(qId),
        provenance: "recorded",
        sourceField: "question_answer.answer.questionId",
        evidenceIds: [evId],
      });
    }
    for (const l of ans.answer.links ?? []) {
      if (l.kind === "determination" && hasLive(l.ref) && hasLive(qId)) {
        const evId = addEvidence(store, {
          id: `ev:ans_det:${ansId}:${l.ref}:${qId}`,
          kind: "derived_rule",
          elementId: ansId,
          rule: "question_answer_outcome_link",
          summary: `Determination ${l.ref} answers question ${qId} via answer record ${ansId}`,
        });
        addEdge(store, {
          predicate: "answers",
          from: elemNodeId(l.ref),
          to: elemNodeId(qId),
          provenance: "derived",
          sourceField: "question_answer.answer.links",
          rule: "question_answer_outcome_link",
          evidenceIds: [evId],
        });
      }
    }
  }

  for (const s of submittalsIn(elements)) {
    const sId = String(s.id);
    if (!hasLive(sId)) continue;
    const targets = new Set<string>();
    for (const id of s.submittal.offeredFor?.elementIds ?? []) targets.add(String(id));
    for (const item of s.submittal.items) {
      for (const id of item.offeredFor?.elementIds ?? []) targets.add(String(id));
    }
    for (const tid of targets) {
      if (!hasLive(tid)) continue;
      const evId = addEvidence(store, {
        id: `ev:sub_ref:${sId}:${tid}`,
        kind: "record_field",
        elementId: sId,
        field: "submittal.offeredFor.elementIds",
        summary: `Submittal ${s.submittal.title} references ${tid}`,
      });
      addEdge(store, {
        predicate: "references",
        from: elemNodeId(sId),
        to: elemNodeId(tid),
        provenance: "recorded",
        sourceField: "submittal.offeredFor.elementIds",
        evidenceIds: [evId],
      });
    }
  }

  for (const d of divergencesIn(elements)) {
    const dId = String(d.id);
    if (!hasLive(dId)) continue;
    for (const tid of d.divergence.designBasis?.elementIds ?? []) {
      const id = String(tid);
      if (!hasLive(id)) continue;
      const evId = addEvidence(store, {
        id: `ev:div_ref:${dId}:${id}`,
        kind: "record_field",
        elementId: dId,
        field: "divergence.designBasis.elementIds",
        summary: `Divergence ${d.divergence.approvedProduct.label} references ${id}`,
      });
      addEdge(store, {
        predicate: "references",
        from: elemNodeId(dId),
        to: elemNodeId(id),
        provenance: "recorded",
        sourceField: "divergence.designBasis.elementIds",
        evidenceIds: [evId],
      });
    }
  }

  // Determinations & governed record links/evidence (`references`, `answers`, `cites`).
  for (const el of liveById.values()) {
    const elId = String(el.id);
    if (!hasLive(elId)) continue;

    if (isDeterminationRecord(el)) {
      const det = el.determination;
      for (const tid of determinationTargetIds(det)) {
        if (!hasLive(tid)) continue;
        const evId = addEvidence(store, {
          id: `ev:det_subj:${elId}:${tid}`,
          kind: "record_field",
          elementId: elId,
          field: "determination.subject.id",
          summary: `Determination ${det.title ?? det.key} targets ${tid}`,
        });
        addEdge(store, {
          predicate: "references",
          from: elemNodeId(elId),
          to: elemNodeId(tid),
          provenance: "recorded",
          sourceField: "determination.subject.id",
          evidenceIds: [evId],
        });
      }
      for (const inp of det.inputs) {
        if (inp.elementId && hasLive(inp.elementId)) {
          const evId = addEvidence(store, {
            id: `ev:det_inp:${elId}:${inp.elementId}:${inp.key}`,
            kind: "record_field",
            elementId: elId,
            field: "determination.inputs[].elementId",
            summary: `Determination ${det.title ?? det.key} cites input ${inp.key} on ${inp.elementId}`,
          });
          addEdge(store, {
            predicate: "cites",
            from: elemNodeId(elId),
            to: elemNodeId(inp.elementId),
            provenance: "recorded",
            sourceField: "determination.inputs[].elementId",
            ...(inp.unit ? { unit: inp.unit } : {}),
            evidenceIds: [evId],
          });
        }
      }
    }

    // Typed cross-record links on any governed record (`determination`, `rule`, `question`, `submittal`, `divergence`, etc.).
    for (const link of linksOfRecord(el)) {
      const targetKind = link.target.kind;
      const targetId = link.target.id;
      const isQuestionTarget = targetKind === "question" && hasLive(targetId);
      if (isQuestionTarget && (link.relation === "resolves" || link.relation === "decided_from")) {
        const evId = addEvidence(store, {
          id: `ev:link_ans:${elId}:${link.relation}:${targetId}`,
          kind: "record_field",
          elementId: elId,
          field: "record.links",
          summary: `Record ${elId} (${link.relation}) answers question ${targetId}`,
        });
        addEdge(store, {
          predicate: "answers",
          from: elemNodeId(elId),
          to: elemNodeId(targetId),
          provenance: "recorded",
          sourceField: "record.links[resolves|decided_from]",
          evidenceIds: [evId],
        });
        continue;
      }

      // Link targeting a derived requirement ID directly, or a live native record.
      const reqTarget = store.nodes.has(reqNodeId(targetId)) ? reqNodeId(targetId) : null;
      const elemTarget = hasLive(targetId) ? elemNodeId(targetId) : null;
      const targetNode = reqTarget ?? elemTarget;
      if (targetNode) {
        const evId = addEvidence(store, {
          id: `ev:link_cite:${elId}:${link.relation}:${targetNode}`,
          kind: "record_field",
          elementId: elId,
          field: "record.links",
          summary: `Record ${elId} (${link.relation}) cites ${targetId}`,
        });
        addEdge(store, {
          predicate: "cites",
          from: elemNodeId(elId),
          to: targetNode,
          provenance: "recorded",
          sourceField: "record.links",
          evidenceIds: [evId],
        });
      }

      // If a determination links to a `rule` record, also derive `cites` edges to matching derived requirements.
      if (isDeterminationRecord(el) && targetKind === "rule") {
        const ruleEl = liveById.get(targetId);
        const ruleKey = ruleEl && isRuleRecordElement(ruleEl) ? `${ruleEl.rule.provider}:${ruleEl.rule.ruleId}` : targetId;
        for (const derivedReqNodeId of reqIdsByRuleKey.get(ruleKey) ?? []) {
          const evId = addEvidence(store, {
            id: `ev:det_rule_req:${elId}:${derivedReqNodeId}`,
            kind: "derived_rule",
            elementId: elId,
            rule: "decision_cites_rule_requirement",
            summary: `Determination ${elId} cites requirement ${derivedReqNodeId} derived from rule ${targetId}`,
          });
          addEdge(store, {
            predicate: "cites",
            from: elemNodeId(elId),
            to: derivedReqNodeId,
            provenance: "derived",
            sourceField: "determination.links -> requirementsOf(model)",
            rule: "decision_cites_rule_requirement",
            evidenceIds: [evId],
          });
        }
      }
    }

    // Document evidence anchors (`cites` -> `evidence` node).
    for (const anchor of evidenceOfRecord(el)) {
      const eNodeId = evidenceNodeId(anchor.digest, anchor.assetRef);
      addNode(store, {
        id: eNodeId,
        type: "evidence",
        nativeId: anchor.assetRef,
        nativeKind: "document_evidence",
        label: anchor.assetRef,
        aliases: [`digest:${anchor.digest}`, `asset:${anchor.assetRef}`],
      });
      const evId = addEvidence(store, {
        id: `ev:doc_anchor:${elId}:${anchor.digest}:${anchor.assetRef}`,
        kind: "document_anchor",
        elementId: elId,
        assetRef: anchor.assetRef,
        digest: anchor.digest,
        summary: `Record ${elId} cites document ${anchor.assetRef} (${anchor.digest})`,
      });
      addEdge(store, {
        predicate: "cites",
        from: elemNodeId(elId),
        to: eNodeId,
        provenance: "recorded",
        sourceField: "record.evidence",
        evidenceIds: [evId],
      });
    }
  }

  // 11. Changeset provenance (`actor --performed--> edit --generated--> revision --includes--> element`).
  for (const cs of changesets) {
    const aId = actorNodeId(cs.actor);
    addNode(store, {
      id: aId,
      type: "actor",
      nativeId: cs.actor.id,
      nativeKind: "actor",
      label: cs.actor.name,
      aliases: cs.actor.provider ? [`actor:${cs.actor.provider}:${cs.actor.id}`] : [`actor:${cs.actor.id}`],
      actorKind: cs.actor.kind,
    });
    const eId = editNodeId(model.modelId, branchKey, cs.revision);
    addNode(store, {
      id: eId,
      type: "edit",
      nativeId: cs.idempotencyKey,
      nativeKind: "changeset",
      label: `${cs.command.type} (rev ${cs.revision})`,
      aliases: [`idempotency:${cs.idempotencyKey}`, `edit_rev:${model.modelId}:${branchKey}:${cs.revision}`],
      revision: cs.revision,
      commandType: cs.command.type,
      humanApprovalProven: false,
    });
    const rId = revisionNodeId(model.modelId, branchKey, cs.revision);
    addNode(store, {
      id: rId,
      type: "revision",
      nativeId: String(cs.revision),
      nativeKind: "revision",
      label: `Rev ${cs.revision}`,
      aliases: [`revision:${model.modelId}:${branchKey}:${cs.revision}`],
      revision: cs.revision,
    });

    const perfEv = addEvidence(store, {
      id: `ev:cs_actor:${cs.revision}:${cs.actor.id}`,
      kind: "changeset",
      revision: cs.revision,
      field: "changeset.actor",
      summary: `Actor ${cs.actor.name} (${cs.actor.kind}) performed ${cs.command.type} at rev ${cs.revision}`,
    });
    addEdge(store, {
      predicate: "performed",
      from: aId,
      to: eId,
      provenance: "recorded",
      sourceField: "changeset.actor",
      evidenceIds: [perfEv],
    });

    const genEv = addEvidence(store, {
      id: `ev:cs_rev:${cs.revision}`,
      kind: "changeset",
      revision: cs.revision,
      field: "changeset.revision",
      summary: `Edit ${cs.idempotencyKey} generated rev ${cs.revision}`,
    });
    addEdge(store, {
      predicate: "generated",
      from: eId,
      to: rId,
      provenance: "recorded",
      sourceField: "changeset.revision",
      evidenceIds: [genEv],
    });

    for (const el of cs.elements) {
      const targetElemId = String(el.id);
      if (!store.nodes.has(elemNodeId(targetElemId))) continue;
      const incEv = addEvidence(store, {
        id: `ev:cs_inc:${cs.revision}:${targetElemId}`,
        kind: "changeset",
        elementId: targetElemId,
        revision: cs.revision,
        field: "changeset.elements",
        summary: `Rev ${cs.revision} (${cs.command.type}) updated ${targetElemId}`,
      });
      addEdge(store, {
        predicate: "includes",
        from: rId,
        to: elemNodeId(targetElemId),
        provenance: "recorded",
        sourceField: "changeset.elements",
        evidenceIds: [incEv],
      });
    }
    for (const remId of cs.removedIds ?? []) {
      const targetElemId = String(remId);
      if (!store.nodes.has(elemNodeId(targetElemId))) continue;
      const remEv = addEvidence(store, {
        id: `ev:cs_rem:${cs.revision}:${targetElemId}`,
        kind: "changeset",
        elementId: targetElemId,
        revision: cs.revision,
        field: "changeset.removedIds",
        summary: `Rev ${cs.revision} (${cs.command.type}) removed ${targetElemId}`,
      });
      addEdge(store, {
        predicate: "includes",
        from: rId,
        to: elemNodeId(targetElemId),
        provenance: "recorded",
        sourceField: "changeset.removedIds",
        evidenceIds: [remEv],
      });
    }
  }

  return { store, derivedReqs };
}

/** Attach derived `shows` edges strictly for the given element IDs using `sheetsShowingElements`. */
function attachSheetShowsEdges(store: GraphStore, model: ModelState, candidateElementIds: readonly string[]): void {
  if (candidateElementIds.length === 0) return;
  const matches = sheetsShowingElements(model, candidateElementIds);
  for (const match of matches) {
    const shNodeId = elemNodeId(match.sheetId);
    if (!store.nodes.has(shNodeId)) continue;
    for (const elId of match.matchedElementIds) {
      const targetNodeId = elemNodeId(elId);
      if (!store.nodes.has(targetNodeId)) continue;
      const evId = addEvidence(store, {
        id: `ev:sheet_shows:${match.sheetId}:${elId}`,
        kind: "sheet_view",
        elementId: match.sheetId,
        rule: "sheet_viewport_or_linked_detail",
        viewIds: match.viewIds,
        reasons: match.reasons,
        summary: `Sheet ${match.sheetNumber} (${match.sheetTitle}) shows ${elId} via ${match.reasons.join(", ")}`,
      });
      addEdge(store, {
        predicate: "shows",
        from: shNodeId,
        to: targetNodeId,
        provenance: "derived",
        sourceField: "sheet.viewIds/viewport/view.props.linkedElementIds",
        rule: "sheet_viewport_or_linked_detail",
        evidenceIds: [evId],
      });
    }
  }
}

// ── Bounded traversal & cycle detection ──────────────────────────────────────

interface TraversalResult {
  readonly visitedNodes: readonly string[];
  readonly visitedEdges: readonly OntologyEdge[];
  readonly paths: readonly OntologyPath[];
  readonly cyclesDetected: number;
  readonly truncation: OntologyTruncation;
}

function traverseBounded(
  store: GraphStore,
  startNodeIds: readonly string[],
  options: {
    readonly direction: OntologyDirection;
    readonly allowedPredicates: ReadonlySet<string> | null;
    readonly maxDepth: number;
    readonly maxNodes: number;
    readonly maxEdges: number;
    readonly maxPaths: number;
    readonly impactMode?: boolean;
  },
): TraversalResult {
  const { direction, allowedPredicates, maxDepth, maxNodes, maxEdges, maxPaths, impactMode = false } = options;
  const startSet = new Set(startNodeIds);
  const visitedNodeSet = new Set<string>();
  const visitedEdgeMap = new Map<string, OntologyEdge>();
  const paths: OntologyPath[] = [];
  const reasons = new Set<"max_depth" | "max_nodes" | "max_edges" | "max_paths">();
  let omittedNodes = 0;
  let omittedEdges = 0;
  let omittedPaths = 0;
  let cyclesDetected = 0;
  const seenCycleEdgeKeys = new Set<string>();

  interface QueueItem {
    readonly nodeId: string;
    readonly startNodeId: string;
    readonly depth: number;
    readonly steps: readonly OntologyPathStep[];
    readonly ancestorSet: ReadonlySet<string>;
  }

  const queue: QueueItem[] = [];
  for (const sId of startNodeIds) {
    if (!store.nodes.has(sId)) continue;
    if (!visitedNodeSet.has(sId)) {
      if (visitedNodeSet.size >= maxNodes) {
        reasons.add("max_nodes");
        omittedNodes += 1;
        continue;
      }
      visitedNodeSet.add(sId);
    }
    queue.push({
      nodeId: sId,
      startNodeId: sId,
      depth: 0,
      steps: [],
      ancestorSet: new Set([sId]),
    });
  }

  // Track best path depth per (startNodeId, endNodeId) to avoid exponential path blowup on diamonds.
  const reachedPairCount = new Map<string, number>();
  const MAX_PATHS_PER_PAIR = 3;

  const nextEdgesOf = (nodeId: string): readonly { readonly edge: OntologyEdge; readonly dir: "forward" | "reverse"; readonly nextId: string }[] => {
    const candidates: { readonly edge: OntologyEdge; readonly dir: "forward" | "reverse"; readonly nextId: string }[] = [];
    const nodeType = store.nodes.get(nodeId)?.type;
    const isNonStart = !startSet.has(nodeId);
    const blockProvenanceForward =
      impactMode && isNonStart && (nodeType === "revision" || nodeType === "edit" || nodeType === "actor");
    const blockSheetShowsForward = impactMode && isNonStart && nodeType === "sheet";
    if ((direction === "forward" || direction === "both") && !blockProvenanceForward) {
      for (const edge of store.outgoing.get(nodeId) ?? []) {
        if (allowedPredicates && !allowedPredicates.has(edge.predicate)) continue;
        if (blockSheetShowsForward && edge.predicate === "shows") continue;
        candidates.push({ edge, dir: "forward", nextId: edge.to });
      }
    }
    if (direction === "reverse" || direction === "both") {
      for (const edge of store.incoming.get(nodeId) ?? []) {
        if (allowedPredicates && !allowedPredicates.has(edge.predicate)) continue;
        candidates.push({ edge, dir: "reverse", nextId: edge.from });
      }
    }
    const edgePriority = (e: OntologyEdge): number => {
      if (e.predicate === "shows") return 2;
      return e.provenance === "recorded" ? 0 : 1;
    };
    candidates.sort(
      (a, b) =>
        edgePriority(a.edge) - edgePriority(b.edge) ||
        a.edge.id.localeCompare(b.edge.id) ||
        a.dir.localeCompare(b.dir),
    );
    return candidates;
  };

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (!current) break;
    const neighbors = nextEdgesOf(current.nodeId);
    for (const { edge, dir, nextId } of neighbors) {
      if (current.ancestorSet.has(nextId)) {
        // Ignore trivial immediate backtrack on the exact same edge in bidirectional mode.
        const prevStep = current.steps[current.steps.length - 1];
        if (prevStep && prevStep.edgeId === edge.id) continue;
        const cycleKey = `${edge.id}:${dir}:${nextId}`;
        if (!seenCycleEdgeKeys.has(cycleKey)) {
          seenCycleEdgeKeys.add(cycleKey);
          cyclesDetected += 1;
        }
        if (!visitedEdgeMap.has(edge.id) && visitedEdgeMap.size < maxEdges) {
          visitedEdgeMap.set(edge.id, edge);
        }
        continue;
      }

      if (current.depth >= maxDepth) {
        reasons.add("max_depth");
        if (!visitedNodeSet.has(nextId)) omittedNodes += 1;
        if (!visitedEdgeMap.has(edge.id)) omittedEdges += 1;
        continue;
      }

      if (!visitedNodeSet.has(nextId)) {
        if (visitedNodeSet.size >= maxNodes) {
          reasons.add("max_nodes");
          omittedNodes += 1;
          continue;
        }
        visitedNodeSet.add(nextId);
      }

      if (!visitedEdgeMap.has(edge.id)) {
        if (visitedEdgeMap.size >= maxEdges) {
          reasons.add("max_edges");
          omittedEdges += 1;
          continue;
        }
        visitedEdgeMap.set(edge.id, edge);
      }

      const step: OntologyPathStep = {
        edgeId: edge.id,
        predicate: edge.predicate,
        direction: dir,
        from: current.nodeId,
        to: nextId,
        provenance: edge.provenance,
        ...(edge.rule ? { rule: edge.rule } : {}),
      };
      const nextSteps = [...current.steps, step];
      const pairKey = `${current.startNodeId}\u0000${nextId}`;
      const pairCount = reachedPairCount.get(pairKey) ?? 0;
      if (pairCount < MAX_PATHS_PER_PAIR) {
        if (paths.length < maxPaths) {
          paths.push({
            startNodeId: current.startNodeId,
            endNodeId: nextId,
            hops: nextSteps.length,
            steps: nextSteps,
          });
          reachedPairCount.set(pairKey, pairCount + 1);
        } else {
          reasons.add("max_paths");
          omittedPaths += 1;
        }
      }

      if (pairCount === 0) {
        const nextAncestors = new Set(current.ancestorSet);
        nextAncestors.add(nextId);
        queue.push({
          nodeId: nextId,
          startNodeId: current.startNodeId,
          depth: current.depth + 1,
          steps: nextSteps,
          ancestorSet: nextAncestors,
        });
      }
    }
  }

  const visitedNodes = [...visitedNodeSet].sort();
  const visitedEdges = [...visitedEdgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  paths.sort((a, b) => a.hops - b.hops || a.startNodeId.localeCompare(b.startNodeId) || a.endNodeId.localeCompare(b.endNodeId));

  return {
    visitedNodes,
    visitedEdges,
    paths,
    cyclesDetected,
    truncation: {
      truncated: reasons.size > 0,
      reasons: [...reasons].sort(),
      maxDepth,
      maxNodes,
      maxEdges,
      maxPaths,
      omittedNodes,
      omittedEdges,
      omittedPaths,
    },
  };
}

function resolveStartIds(
  store: GraphStore,
  startIds: readonly string[] | undefined,
  maxNodes: number,
): { readonly resolved: readonly string[]; readonly unresolved: readonly string[] } {
  if (!startIds || startIds.length === 0) {
    return { resolved: [...store.nodes.keys()].sort().slice(0, maxNodes), unresolved: [] };
  }
  const resolved: string[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of startIds) {
    const key = String(raw).trim();
    if (!key) continue;
    const hits = store.aliasIndex.get(key);
    if (!hits || hits.length === 0) {
      unresolved.push(key);
      continue;
    }
    for (const nodeId of hits) {
      if (!seen.has(nodeId)) {
        seen.add(nodeId);
        resolved.push(nodeId);
      }
    }
  }
  return { resolved, unresolved };
}

function buildUnsupportedList(predicates: readonly OntologyPredicate[] | undefined): readonly OntologyUnsupportedItem[] {
  if (!predicates || predicates.length === 0) return [];
  const out: OntologyUnsupportedItem[] = [];
  for (const p of predicates) {
    if (!KNOWN_PREDICATE_MAP.has(p)) {
      out.push({
        predicate: p,
        status: "unsupported",
        reason: `Predicate "${p}" is not defined in ${ONTOLOGY_SCHEMA_VERSION}; no native record extractor is registered for it.`,
      });
    }
  }
  return out;
}

function collectEvidence(store: GraphStore, edges: readonly OntologyEdge[]): readonly OntologyEvidenceRef[] {
  const ids = new Set<string>();
  for (const edge of edges) {
    for (const id of edge.evidenceIds) ids.add(id);
  }
  const out: OntologyEvidenceRef[] = [];
  for (const id of [...ids].sort()) {
    const ev = store.evidence.get(id);
    if (ev) out.push(ev);
  }
  return out;
}

// ── Public read-only query functions ─────────────────────────────────────────

/**
 * Bounded, read-only ontology graph query returning versioned portable JSON
 * (`mutinybim.ontology-graph/1`).
 */
export function queryOntologyGraph(model: ModelState, options: OntologyGraphQueryOptions = {}): OntologyGraphExport {
  return runOntologyQuery(model, options, false);
}

function runOntologyQuery(model: ModelState, options: OntologyGraphQueryOptions, impactMode: boolean): OntologyGraphExport {
  const direction: OntologyDirection = options.direction ?? "both";
  const maxDepth = clampInt(options.maxDepth, DEFAULT_ONTOLOGY_MAX_DEPTH, 0, MAX_ONTOLOGY_DEPTH);
  const maxNodes = clampInt(options.maxNodes, DEFAULT_ONTOLOGY_MAX_NODES, 1, MAX_ONTOLOGY_NODES);
  const maxEdges = clampInt(options.maxEdges, DEFAULT_ONTOLOGY_MAX_EDGES, 0, MAX_ONTOLOGY_EDGES);
  const maxPaths = clampInt(options.maxPaths, DEFAULT_ONTOLOGY_MAX_PATHS, 0, MAX_ONTOLOGY_PATHS);
  const includeSheets = options.includeSheets !== false;
  const includeRequirements = options.includeRequirements !== false;
  const includeProvenance = options.includeProvenance !== false;
  const branchKey = branchKeyOf(options.branch);

  // 1. Apply caller visibility BEFORE building or traversing any graph structure.
  const vis = projectModelForVisibility(model, options.visibility);
  const projected = vis.model;
  const changesets = includeProvenance
    ? sanitizeChangesets(options.changesets, vis, options.visibility?.readerPartyId)
    : [];

  // 2. Build read-only graph over projected native records.
  const { store } = buildBaseOntologyGraph(projected, changesets, branchKey, includeRequirements);
  const unsupported = buildUnsupportedList(options.predicates);
  const allowedPredicates =
    options.predicates && options.predicates.length > 0 ? new Set<string>(options.predicates) : null;

  const { resolved, unresolved } = resolveStartIds(store, options.startIds, maxNodes);

  // 3. First bounded pass to collect reachable native elements, then attach `shows` edges strictly for them.
  const wantShows = includeSheets && (!allowedPredicates || allowedPredicates.has("shows"));
  if (wantShows && resolved.length > 0) {
    const pre = traverseBounded(store, resolved, {
      direction,
      allowedPredicates,
      maxDepth,
      maxNodes,
      maxEdges,
      maxPaths,
      impactMode,
    });
    const candidateElemIds: string[] = [];
    for (const nodeId of pre.visitedNodes) {
      const node = store.nodes.get(nodeId);
      if (node && node.id.startsWith("element:") && node.type !== "sheet") {
        candidateElemIds.push(node.nativeId);
      }
    }
    attachSheetShowsEdges(store, projected, candidateElemIds);
    // Also check sheets directly when a sheet itself is a start node (coordinationRecordsForSheet symmetry).
    const startSheets = resolved
      .map((id) => store.nodes.get(id))
      .filter((n): n is OntologyNode => Boolean(n && n.type === "sheet"));
    if (startSheets.length > 0) {
      const allDrawable: string[] = [];
      for (const n of store.nodes.values()) {
        if (n.id.startsWith("element:") && n.type !== "sheet") allDrawable.push(n.nativeId);
      }
      attachSheetShowsEdges(store, projected, allDrawable);
    }
  }

  // 4. Final bounded traversal including `shows` edges.
  const traversed = traverseBounded(store, resolved, {
    direction,
    allowedPredicates,
    maxDepth,
    maxNodes,
    maxEdges,
    maxPaths,
    impactMode,
  });

  const nodes = traversed.visitedNodes
    .map((id) => store.nodes.get(id))
    .filter((n): n is OntologyNode => Boolean(n));
  const edges = traversed.visitedEdges;
  const evidence = collectEvidence(store, edges);

  const recordedEdges = edges.filter((e) => e.provenance === "recorded").length;
  const derivedEdges = edges.filter((e) => e.provenance === "derived").length;

  const coverage: OntologyCoverage = {
    recordedEdges,
    derivedEdges,
    totalNodes: nodes.length,
    totalEdges: edges.length,
    evaluatedRules: [...store.evaluatedRules].sort(),
    unsupported,
    cyclesDetected: traversed.cyclesDetected,
    provenanceAvailable: changesets.length > 0,
    sheetsEvaluated: wantShows,
    requirementsEvaluated: includeRequirements,
    visibilityApplied: vis.applied,
  };

  return {
    format: ONTOLOGY_GRAPH_FORMAT,
    ontologyVersion: ONTOLOGY_SCHEMA_VERSION,
    model: {
      modelId: projected.modelId,
      branchId: options.branch?.id ?? null,
      branchName: options.branch?.name ?? null,
      revision: projected.revision,
    },
    query: {
      kind: "graph",
      startIds: [...(options.startIds ?? [])],
      resolvedStartNodeIds: resolved,
      unresolvedStartIds: unresolved,
      direction,
      predicates: options.predicates ? [...options.predicates] : null,
      maxDepth,
      maxNodes,
      maxEdges,
      maxPaths,
    },
    nodes,
    edges,
    paths: traversed.paths,
    evidence,
    coverage,
    truncation: traversed.truncation,
  };
}

/** Spot explicit missing links on reachable nodes so users can inspect gaps without guessing. */
function detectMissingLinks(store: GraphStore, nodeIds: readonly string[]): readonly OntologyMissingLink[] {
  const out: OntologyMissingLink[] = [];
  const hasOut = (id: string, pred: KnownOntologyPredicate): boolean =>
    (store.outgoing.get(id) ?? []).some((e) => e.predicate === pred);
  const hasIn = (id: string, pred: KnownOntologyPredicate): boolean =>
    (store.incoming.get(id) ?? []).some((e) => e.predicate === pred);

  for (const id of nodeIds) {
    const node = store.nodes.get(id);
    if (!node) continue;
    if (node.type === "opening" && !hasIn(id, "passes_through")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "passes_through",
        direction: "incoming",
        reason: `No run centerline passes through opening "${node.label}".`,
      });
    }
    if (node.type === "run" && !hasOut(id, "part_of")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "part_of",
        direction: "outgoing",
        reason: `Run "${node.label}" has no live parent system.`,
      });
    }
    if (node.type === "system" && !hasOut(id, "serves")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "serves",
        direction: "outgoing",
        reason: `System "${node.label}" is not linked to a served zone.`,
      });
    }
    if (node.type === "zone" && !hasOut(id, "contains")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "contains",
        direction: "outgoing",
        reason: `Zone "${node.label}" lists no member spaces.`,
      });
    }
    if (node.type === "part" && !hasOut(id, "feeds") && !hasIn(id, "feeds") && !hasOut(id, "serves")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "feeds",
        direction: "outgoing",
        reason: `Part "${node.label}" has no recorded feed or zone service links (disconnected).`,
      });
    }
    if (node.type === "question" && !hasIn(id, "answers")) {
      out.push({
        nodeId: id,
        nodeType: node.type,
        label: node.label,
        expectedPredicate: "answers",
        direction: "incoming",
        reason: `Question "${node.label}" has no linked answer or engineering decision.`,
      });
    }
  }
  return out;
}

/**
 * Bounded, read-only change-impact query: given target element IDs (or portable
 * aliases), returns the portable `mutinybim.ontology-graph/1` document with
 * categorized affected openings, runs, equipment, systems, zones, spaces,
 * sensors, candidate requirements, questions, decisions, sheets, provenance
 * chain, missing links, and disconnected targets.
 */
export function queryChangeImpact(model: ModelState, options: ChangeImpactQueryOptions): OntologyGraphExport {
  const base = runOntologyQuery(
    model,
    {
      startIds: options.targetIds,
      direction: "both",
      maxDepth: options.maxDepth ?? 8,
      maxNodes: options.maxNodes,
      maxEdges: options.maxEdges,
      maxPaths: options.maxPaths ?? 128,
      includeSheets: options.includeSheets,
      includeRequirements: options.includeRequirements,
      includeProvenance: options.includeProvenance,
      changesets: options.changesets,
      branch: options.branch,
      visibility: options.visibility,
    },
    true,
  );

  // Re-index nodes and paths for impact bucketing (strictly from the already visibility-filtered graph!).
  const nodeById = new Map<string, OntologyNode>(base.nodes.map((n) => [n.id, n]));
  const pathsByEnd = new Map<string, OntologyPath[]>();
  for (const p of base.paths) {
    const list = pathsByEnd.get(p.endNodeId);
    if (list) list.push(p);
    else pathsByEnd.set(p.endNodeId, [p]);
  }

  const targetSet = new Set(base.query.resolvedStartNodeIds);
  const edgeTouch = new Set<string>();
  for (const e of base.edges) {
    edgeTouch.add(e.from);
    edgeTouch.add(e.to);
  }
  const disconnectedTargetIds = base.query.resolvedStartNodeIds.filter((id) => !edgeTouch.has(id));

  const toImpact = (node: OntologyNode): OntologyImpactItem => {
    const ps = pathsByEnd.get(node.id) ?? [];
    return {
      nodeId: node.id,
      nativeId: node.nativeId,
      type: node.type,
      label: node.label,
      ...(node.status ? { status: node.status } : {}),
      ...(node.reviewNote ? { reviewNote: node.reviewNote } : {}),
      pathCount: ps.length,
      samplePath: ps[0]?.steps ?? [],
    };
  };

  const pathRank = (item: OntologyImpactItem): number =>
    item.samplePath.length > 0 ? item.samplePath.length : Number.MAX_SAFE_INTEGER;

  const bucket = (types: readonly OntologyNodeType[]): OntologyImpactItem[] => {
    const allowed = new Set<string>(types);
    return base.nodes
      .filter((n) => !targetSet.has(n.id) && allowed.has(n.type))
      .map(toImpact)
      .sort((a, b) => pathRank(a) - pathRank(b) || a.nodeId.localeCompare(b.nodeId));
  };

  // Build local adjacency on filtered graph for missing-link inspection (zero leak of hidden nodes!).
  const filteredStore = createGraphStore();
  for (const n of base.nodes) addNode(filteredStore, n);
  for (const e of base.edges) {
    filteredStore.edges.set(e.id, e);
    const out = filteredStore.outgoing.get(e.from);
    if (out) out.push(e);
    else filteredStore.outgoing.set(e.from, [e]);
    const inc = filteredStore.incoming.get(e.to);
    if (inc) inc.push(e);
    else filteredStore.incoming.set(e.to, [e]);
  }

  const missingLinks = detectMissingLinks(
    filteredStore,
    base.nodes.map((n) => n.id),
  );

  // Include direct requirement anchors on target nodes too (in case a requirement applies directly to a target space/zone/element).
  const candidateRequirements = base.nodes
    .filter((n) => n.type === "requirement")
    .map(toImpact)
    .sort((a, b) => a.samplePath.length - b.samplePath.length || a.nodeId.localeCompare(b.nodeId));

  const impact: OntologyChangeImpactSummary = {
    targetNodeIds: [...base.query.resolvedStartNodeIds],
    disconnectedTargetIds,
    affectedOpenings: bucket(["opening"]),
    affectedRuns: bucket(["run"]),
    affectedEquipment: bucket(["part"]),
    affectedSystems: bucket(["system"]),
    affectedZones: bucket(["zone"]),
    affectedSpaces: bucket(["space"]),
    affectedSensors: bucket(["sensor"]),
    candidateRequirements,
    affectedQuestions: bucket(["question"]),
    affectedDecisions: bucket(["decision"]),
    affectedSheets: bucket(["sheet"]),
    provenanceChain: bucket(["revision", "edit", "actor"]),
    missingLinks,
  };

  // Ensure nodeById reference is clean and unused vars are absent.
  void nodeById;

  return {
    ...base,
    query: {
      ...base.query,
      kind: "change_impact",
    },
    impact,
  };
}

/**
 * Targeted requirements helper for callers checking a single element/space/zone
 * anchor without traversing the whole model.
 */
export function requirementsForOntologyAnchor(model: ModelState, anchorId: string, visibility?: OntologyVisibility): readonly Requirement[] {
  const vis = projectModelForVisibility(model, visibility);
  const el = vis.model.elements[anchorId];
  if (!el || isDeleted(el)) return [];
  const kind = el.kind === "space" ? "space" : el.kind === "zone" ? "zone" : "element";
  return withModelStatePacks(vis.model, () => requirementsAt(vis.model, { kind, id: anchorId }));
}
