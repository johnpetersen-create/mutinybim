// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Versioned engineering ontology vocabulary and portable graph export contract
 * (Issue #1880).
 *
 * Trade-neutral kernel schema: defines node kinds, directed predicates,
 * inverses, allowed endpoints, units where applicable, stable ID patterns,
 * authoritative native source fields, named derivation rules, extension rules,
 * and external vocabulary mappings (Brick, Google Digital Buildings, W3C PROV-O).
 *
 * Read-only view over authoritative native model records; never a second
 * mutable model.
 */

export const ONTOLOGY_SCHEMA_VERSION = "mutinybim.ontology/1" as const;
export const ONTOLOGY_GRAPH_FORMAT = "mutinybim.ontology-graph/1" as const;

/** Extension predicates and node types from add-ons use `<namespace>:<name>`. */
export const ONTOLOGY_EXTENSION_PATTERN = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;

export const ONTOLOGY_NODE_TYPE_IDS = [
  "part",
  "sensor",
  "run",
  "system",
  "zone",
  "space",
  "host",
  "opening",
  "requirement",
  "question",
  "decision",
  "sheet",
  "actor",
  "edit",
  "revision",
  "evidence",
  "model",
] as const;

export type KnownOntologyNodeType = (typeof ONTOLOGY_NODE_TYPE_IDS)[number];
export type OntologyNodeType = KnownOntologyNodeType | (string & {});

export const ONTOLOGY_PREDICATE_IDS = [
  "feeds",
  "serves",
  "contains",
  "hosts",
  "passes_through",
  "part_of",
  "measures_at",
  "applies_to",
  "references",
  "answers",
  "cites",
  "shows",
  "performed",
  "generated",
  "includes",
] as const;

export type KnownOntologyPredicate = (typeof ONTOLOGY_PREDICATE_IDS)[number];
export type OntologyPredicate = KnownOntologyPredicate | (string & {});

export type OntologyDirection = "forward" | "reverse" | "both";
export type OntologyEdgeProvenance = "recorded" | "derived";
export type OntologyMappingFidelity = "exact" | "approximate" | "unmapped";

export interface OntologyExternalMapping {
  readonly fidelity: OntologyMappingFidelity;
  readonly term: string | null;
  readonly note: string;
}

export interface OntologyNodeTypeDef {
  readonly id: KnownOntologyNodeType;
  readonly label: string;
  readonly stableIdFormat: string;
  readonly nativeSources: readonly string[];
  readonly units: string;
  readonly description: string;
}

export interface OntologyPredicateDef {
  readonly id: KnownOntologyPredicate;
  readonly inverse: string;
  readonly direction: "directed";
  readonly domain: readonly KnownOntologyNodeType[];
  readonly range: readonly KnownOntologyNodeType[];
  readonly provenanceMode: "recorded" | "derived" | "recorded_or_derived";
  readonly sourceFields: readonly string[];
  readonly derivedRules: readonly string[];
  readonly units: string;
  readonly description: string;
  readonly mappings: {
    readonly brick: OntologyExternalMapping;
    readonly digitalBuildings: OntologyExternalMapping;
    readonly provO: OntologyExternalMapping;
  };
}

export interface OntologyDerivedRuleDef {
  readonly id: string;
  readonly predicate: KnownOntologyPredicate;
  readonly description: string;
  readonly inputs: readonly string[];
  readonly guarantees: string;
}

export const ONTOLOGY_NODE_TYPES: readonly OntologyNodeTypeDef[] = Object.freeze([
  {
    id: "part",
    label: "Part / Equipment",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["part"],
    units: "instance parameter units via @permitzip/bim-units",
    description: "Placed equipment, unit, or device instance hosted in the model.",
  },
  {
    id: "sensor",
    label: "Sensor",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["part (sensor section/role)", "*.control_point"],
    units: "measurement unit on point or part parameter when stated",
    description: "Measurement device or control point linked to equipment, runs, or spaces.",
  },
  {
    id: "run",
    label: "Run",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["run_segment", "run_fitting", "riser_segment"],
    units: "mm (geometry/size); system flow unit when derived",
    description: "Routed distribution segment, fitting, or vertical riser piece.",
  },
  {
    id: "system",
    label: "System",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["mep_system"],
    units: "none",
    description: "Named service or distribution system grouping runs and connected equipment.",
  },
  {
    id: "zone",
    label: "Zone",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["zone"],
    units: "m2 (derived from member spaces or outline when bounded)",
    description: "Logical grouping of spaces or region for service, control, or code scope.",
  },
  {
    id: "space",
    label: "Space",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["space", "room"],
    units: "m2 (floor area), mm (heights)",
    description: "Occupied or analytical space or room in the building model.",
  },
  {
    id: "host",
    label: "Host",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["wall", "slab", "ceiling", "beam", "column", "component", "level"],
    units: "mm (geometry/dimensions)",
    description: "Building or structural host element that carries openings, parts, or boundaries.",
  },
  {
    id: "opening",
    label: "Opening",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["opening"],
    units: "mm (offset, sill, width, height)",
    description: "Hosted void or penetration in a host element.",
  },
  {
    id: "requirement",
    label: "Requirement",
    stableIdFormat: "requirement:<provider>:<ruleId>:<key>:<anchorId|model> | element:<ruleOrStateId>",
    nativeSources: ["derived Requirement (graph/engine)", "rule", "requirement_state"],
    units: "typed @permitzip/bim-units code on Requirement.unit when numeric",
    description: "Design or code requirement derived from bound rules or recorded rule/state records; reachability marks a review candidate, not an evaluation verdict.",
  },
  {
    id: "question",
    label: "Coordination Question",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["question"],
    units: "none",
    description: "Coordination question, RFI, assumption, or field verification anchored to elements or drawings.",
  },
  {
    id: "decision",
    label: "Engineering Decision",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["determination", "question_answer", "submittal", "divergence"],
    units: "unit on determination value when stated",
    description: "Recorded engineering determination, question answer, submittal review, or approved divergence.",
  },
  {
    id: "sheet",
    label: "Sheet",
    stableIdFormat: "element:<elementId>",
    nativeSources: ["sheet"],
    units: "mm (paper dimensions)",
    description: "Drawing sheet deliverable displaying views and linked details.",
  },
  {
    id: "actor",
    label: "Authorized Actor",
    stableIdFormat: "actor:<provider?>:<actorId>",
    nativeSources: ["Changeset.actor"],
    units: "none",
    description: "Human or agent identity recorded by the authority on a committed changeset.",
  },
  {
    id: "edit",
    label: "Edit",
    stableIdFormat: "edit:<modelId>:<branchId|main>:rev:<revision>",
    nativeSources: ["Changeset"],
    units: "none",
    description: "Committed atomic changeset command batch; a tool edit does not prove human approval.",
  },
  {
    id: "revision",
    label: "Model Revision",
    stableIdFormat: "revision:<modelId>:<branchId|main>:<revision>",
    nativeSources: ["Changeset.revision", "ModelState.revision"],
    units: "monotonic integer revision",
    description: "Immutable committed revision snapshot on a model or branch.",
  },
  {
    id: "evidence",
    label: "Document Evidence",
    stableIdFormat: "evidence:<digest>:<assetRef>",
    nativeSources: ["DocumentEvidenceAnchor"],
    units: "none",
    description: "Digest-pinned project document locator cited by a determination, rule, or question.",
  },
  {
    id: "model",
    label: "Model Root",
    stableIdFormat: "model:<modelId>",
    nativeSources: ["ModelState.modelId"],
    units: "none",
    description: "Model-wide anchor for model-scoped requirements and determinations.",
  },
]);

export const ONTOLOGY_PREDICATES: readonly OntologyPredicateDef[] = Object.freeze([
  {
    id: "feeds",
    inverse: "fed_by",
    direction: "directed",
    domain: ["part", "run"],
    range: ["part", "run"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["service_link.source.elementId -> service_link.members[].elementId", "model.connections[out->in]"],
    derivedRules: ["directed_connector_link"],
    units: "optional link design quantities when recorded",
    description: "Upstream source supplies medium, energy, or flow to a downstream target.",
    mappings: {
      brick: { fidelity: "exact", term: "brick:feeds", note: "Direct match for upstream-to-downstream medium or flow supply." },
      digitalBuildings: { fidelity: "exact", term: "dbo:feeds", note: "Direct match for equipment/distribution feed edges." },
      provO: { fidelity: "unmapped", term: null, note: "PROV-O models derivation/provenance rather than physical distribution flow." },
    },
  },
  {
    id: "serves",
    inverse: "served_by",
    direction: "directed",
    domain: ["part", "system"],
    range: ["zone", "space"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["zone.servedBy"],
    derivedRules: ["system_serves_zone_via_equipment"],
    units: "none",
    description: "Equipment or system provides service to a target zone or space.",
    mappings: {
      brick: { fidelity: "approximate", term: "brick:feeds", note: "Brick uses brick:feeds from equipment/system to zones/spaces." },
      digitalBuildings: { fidelity: "approximate", term: "dbo:feeds", note: "DBO models equipment-to-zone service with dbo:feeds." },
      provO: { fidelity: "unmapped", term: null, note: "No physical spatial service predicate in PROV-O." },
    },
  },
  {
    id: "contains",
    inverse: "contained_in",
    direction: "directed",
    domain: ["zone", "space"],
    range: ["space", "zone"],
    provenanceMode: "recorded",
    sourceFields: ["zone.spaceIds", "zone.bounds.spaceIds", "zone.parentId", "space.parentId"],
    derivedRules: [],
    units: "none",
    description: "Spatial or logical zone/space containment declared on native records.",
    mappings: {
      brick: { fidelity: "exact", term: "brick:hasPart", note: "Brick represents zone-to-space and space nesting with brick:hasPart (and inverse brick:isPartOf)." },
      digitalBuildings: { fidelity: "exact", term: "dbo:contains", note: "Direct match for spatial containment." },
      provO: { fidelity: "unmapped", term: null, note: "PROV-O does not model building spatial containment." },
    },
  },
  {
    id: "hosts",
    inverse: "hosted_by",
    direction: "directed",
    domain: ["host", "run"],
    range: ["opening", "part", "sensor", "run"],
    provenanceMode: "recorded",
    sourceFields: ["opening.hostId", "part.host.elementId", "run_fitting.host.segmentId"],
    derivedRules: [],
    units: "mm (host offset/elevation on hosted child)",
    description: "Host element carries an opening, mounted part, or hosted branch fitting.",
    mappings: {
      brick: { fidelity: "approximate", term: "brick:hasPart", note: "Brick has no dedicated structural hosting relation; closest is structural part composition." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "DBO does not model wall/slab-to-opening hosting geometry." },
      provO: { fidelity: "unmapped", term: null, note: "Not a provenance predicate." },
    },
  },
  {
    id: "passes_through",
    inverse: "passed_through_by",
    direction: "directed",
    domain: ["run"],
    range: ["opening"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["run_segment.start", "run_segment.end", "opening.hostId", "opening.offset", "opening.width", "opening.height", "run_segment.values[ontology.passes_through]"],
    derivedRules: ["exact_opening_void_intersection"],
    units: "mm (intersection plane crossing & clearance inside cut aperture)",
    description: "Run centerline intersects an opening cut aperture through its host wall (never guessed from proximity).",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Brick does not model geometric wall-opening penetrations." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "DBO does not model geometric opening penetrations." },
      provO: { fidelity: "unmapped", term: null, note: "Not a provenance predicate." },
    },
  },
  {
    id: "part_of",
    inverse: "has_part",
    direction: "directed",
    domain: ["run", "part"],
    range: ["system"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["run_segment.systemId", "run_fitting.systemId", "part.links"],
    derivedRules: ["part_connected_to_system_run"],
    units: "none",
    description: "Run or connected equipment belongs to a named distribution system.",
    mappings: {
      brick: { fidelity: "exact", term: "brick:isPartOf", note: "Direct match for system membership." },
      digitalBuildings: { fidelity: "approximate", term: "dbo:isPartOf", note: "DBO uses composition relations for subsystems/assemblies." },
      provO: { fidelity: "approximate", term: "prov:hadMember", note: "PROV-O collection membership is inverse (collection -> member)." },
    },
  },
  {
    id: "measures_at",
    inverse: "measured_by",
    direction: "directed",
    domain: ["sensor"],
    range: ["part", "run", "space", "zone"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["service_link[role=measurement]", "control_point.values[*.point_host|*.point_serves]", "part.values[sensor.measures_at]", "part.host.elementId", "part.supportedRunId"],
    derivedRules: ["sensor_hosted_on_target", "sensor_mounted_on_run"],
    units: "measurement unit on sensor/point when stated",
    description: "Sensor or control point observes a physical quantity at equipment, a run, a space, or a zone.",
    mappings: {
      brick: { fidelity: "exact", term: "brick:isPointOf", note: "Direct match for point/sensor attached to equipment or location." },
      digitalBuildings: { fidelity: "approximate", term: "dbo:isPartOf", note: "DBO associates telemetry fields/sensors with parent equipment entities." },
      provO: { fidelity: "unmapped", term: null, note: "Not a provenance predicate." },
    },
  },
  {
    id: "applies_to",
    inverse: "has_requirement",
    direction: "directed",
    domain: ["requirement"],
    range: ["space", "zone", "part", "host", "opening", "run", "system", "model"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["rule.produces[].anchor", "rule.appliesAt.anchors", "requirement_state.state.requirementId"],
    derivedRules: ["requirements_graph_anchor"],
    units: "Requirement.unit (@permitzip/bim-units code) paired with Requirement.value",
    description: "Requirement is anchored to a space, zone, element, or model; reachability identifies a review candidate only.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Brick focuses on operational topology and telemetry rather than design/code requirements." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "DBO has no design-code requirement anchor predicate." },
      provO: { fidelity: "unmapped", term: null, note: "PROV-O does not model engineering requirement scope." },
    },
  },
  {
    id: "references",
    inverse: "referenced_by",
    direction: "directed",
    domain: ["question", "decision"],
    range: ["opening", "host", "run", "part", "system", "zone", "space", "sheet", "requirement"],
    provenanceMode: "recorded",
    sourceFields: ["question.anchor.elementIds", "question.anchor.documentRefs", "question.anchor.requirementRefs", "determination.subject.id", "submittal.offeredFor.elementIds", "divergence.designBasis.elementIds"],
    derivedRules: [],
    units: "none",
    description: "Coordination question or engineering record explicitly targets model elements, drawings, or requirements.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Coordination records are outside Brick's domain." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Coordination records are outside DBO's domain." },
      provO: { fidelity: "approximate", term: "prov:used", note: "Approximate: an activity/record references an existing model entity." },
    },
  },
  {
    id: "answers",
    inverse: "answered_by",
    direction: "directed",
    domain: ["decision"],
    range: ["question"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["question_answer.answer.questionId", "determination.links[resolves|decided_from]", "question_answer.answer.links"],
    derivedRules: ["question_answer_outcome_link"],
    units: "none",
    description: "Engineering decision or answer record resolves or answers a coordination question.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Decision-to-question workflows are outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Decision-to-question workflows are outside DBO." },
      provO: { fidelity: "approximate", term: "prov:wasDerivedFrom", note: "Approximate: the decision was derived from/resolves the posed question." },
    },
  },
  {
    id: "cites",
    inverse: "cited_by",
    direction: "directed",
    domain: ["decision", "question", "requirement"],
    range: ["requirement", "decision", "evidence", "host", "part", "space", "zone", "opening", "run", "system"],
    provenanceMode: "recorded_or_derived",
    sourceFields: ["record.links", "determination.inputs[].elementId", "determination.inputs[].evidence", "record.evidence"],
    derivedRules: ["decision_cites_rule_requirement"],
    units: "input value unit when recorded on determination input",
    description: "Decision, question, or rule cites a requirement, prior decision, input element, or digest-pinned document evidence.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Citation provenance is outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Citation provenance is outside DBO." },
      provO: { fidelity: "exact", term: "prov:wasDerivedFrom", note: "Direct provenance citation to source evidence or prior basis." },
    },
  },
  {
    id: "shows",
    inverse: "shown_on",
    direction: "directed",
    domain: ["sheet"],
    range: ["host", "opening", "run", "part", "sensor", "space", "zone", "sheet"],
    provenanceMode: "derived",
    sourceFields: ["sheet.viewIds", "viewport.sheetId", "viewport.viewId", "view.props.linkedElementIds", "view.props.linkedSystemIds", "view.cropMin", "view.cropMax"],
    derivedRules: ["sheet_viewport_or_linked_detail"],
    units: "none",
    description: "Drawing sheet displays an element through a placed viewport or linked detail view (same engine as elementCoordinationTrace and coordinationRecordsForSheet).",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Drawing deliverables are outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Drawing deliverables are outside DBO." },
      provO: { fidelity: "approximate", term: "prov:wasDerivedFrom", note: "Approximate: sheet presentation derives from the depicted model elements." },
    },
  },
  {
    id: "performed",
    inverse: "performed_by",
    direction: "directed",
    domain: ["actor"],
    range: ["edit"],
    provenanceMode: "recorded",
    sourceFields: ["changeset.actor"],
    derivedRules: [],
    units: "none",
    description: "Authorized human or agent actor initiated a committed edit (tool execution does not prove human approval).",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Revision provenance is outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Revision provenance is outside DBO." },
      provO: { fidelity: "exact", term: "prov:wasAssociatedWith", note: "Exact inverse: edit prov:wasAssociatedWith actor." },
    },
  },
  {
    id: "generated",
    inverse: "generated_by",
    direction: "directed",
    domain: ["edit"],
    range: ["revision"],
    provenanceMode: "recorded",
    sourceFields: ["changeset.revision"],
    derivedRules: [],
    units: "monotonic integer revision",
    description: "Committed edit activity produced an immutable model revision.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Revision provenance is outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Revision provenance is outside DBO." },
      provO: { fidelity: "exact", term: "prov:generated", note: "Exact match (inverse prov:wasGeneratedBy)." },
    },
  },
  {
    id: "includes",
    inverse: "included_in",
    direction: "directed",
    domain: ["revision"],
    range: ["host", "opening", "run", "part", "sensor", "system", "zone", "space", "question", "decision", "sheet", "requirement"],
    provenanceMode: "recorded",
    sourceFields: ["changeset.elements", "changeset.removedIds"],
    derivedRules: [],
    units: "none",
    description: "Committed model revision recorded an upsert or removal of the target element.",
    mappings: {
      brick: { fidelity: "unmapped", term: null, note: "Revision membership is outside Brick." },
      digitalBuildings: { fidelity: "unmapped", term: null, note: "Revision membership is outside DBO." },
      provO: { fidelity: "exact", term: "prov:hadMember", note: "Exact match for revision entity membership." },
    },
  },
]);

export const ONTOLOGY_DERIVED_RULES: readonly OntologyDerivedRuleDef[] = Object.freeze([
  {
    id: "exact_opening_void_intersection",
    predicate: "passes_through",
    description: "Run centerline segment intersects the exact 3D cut volume of an opening hosted in a wall (crossing the host plane within the opening's offset ± width/2 and sill..head elevation band).",
    inputs: ["run_segment.start", "run_segment.end", "run_segment.levelId", "opening.hostId", "opening.offset", "opening.width", "opening.height", "opening.values[opening.sill_mm]", "wall.start", "wall.end", "wall.thickness"],
    guarantees: "Requires true 3D geometric intersection; never inferred from proximity or display names.",
  },
  {
    id: "directed_connector_link",
    predicate: "feeds",
    description: "Explicit model connection with directional outlet/inlet ends (out -> in) linking upstream and downstream elements.",
    inputs: ["model.connections"],
    guarantees: "Requires explicit directional connector ends; undirected connections are never guessed.",
  },
  {
    id: "system_serves_zone_via_equipment",
    predicate: "serves",
    description: "System serves a zone when equipment that is explicitly part of that system is recorded as zone.servedBy.",
    inputs: ["zone.servedBy", "run_segment.systemId", "part.links"],
    guarantees: "Composed strictly from recorded zone.servedBy and explicit system connectivity.",
  },
  {
    id: "part_connected_to_system_run",
    predicate: "part_of",
    description: "Placed part belongs to a system when one of its connector links explicitly joins a live run segment or fitting of that system.",
    inputs: ["part.links", "run_segment.systemId", "run_fitting.systemId"],
    guarantees: "Requires explicit connector link; never inferred from spatial overlap or marks.",
  },
  {
    id: "sensor_hosted_on_target",
    predicate: "measures_at",
    description: "Part classified as a sensor (via part_type sensor section or explicit sensor role) measures at its recorded host element.",
    inputs: ["part.host.elementId", "part_type.definition.sections"],
    guarantees: "Requires both explicit sensor role and recorded host element.",
  },
  {
    id: "sensor_mounted_on_run",
    predicate: "measures_at",
    description: "Part classified as a sensor measures at its explicitly supported run segment.",
    inputs: ["part.supportedRunId", "part_type.definition.sections"],
    guarantees: "Requires both explicit sensor role and recorded supportedRunId.",
  },
  {
    id: "requirements_graph_anchor",
    predicate: "applies_to",
    description: "Derived requirement from the kernel requirements engine anchored to its space, zone, element, or model.",
    inputs: ["requirementsOf(model)", "rule.produces[].anchor"],
    guarantees: "Reachability marks a review candidate; evaluation status is kept separate.",
  },
  {
    id: "question_answer_outcome_link",
    predicate: "answers",
    description: "Determination linked by a question_answer outcome record inherits the answer edge to that question.",
    inputs: ["question_answer.answer.questionId", "question_answer.answer.links"],
    guarantees: "Requires explicit outcome link pointing to a live determination.",
  },
  {
    id: "decision_cites_rule_requirement",
    predicate: "cites",
    description: "Determination linked to a rule record also cites live derived requirements produced by that rule on the determination's subject or referenced anchor.",
    inputs: ["determination.links", "requirementsOf(model)"],
    guarantees: "Requires explicit determination-to-rule link and matching derived requirement.",
  },
  {
    id: "sheet_viewport_or_linked_detail",
    predicate: "shows",
    description: "Drawing sheet shows an element via a live viewport crop/visibility check or explicit linked detail view (same primitive as elementCoordinationTrace and coordinationRecordsForSheet).",
    inputs: ["sheetsShowingElements(model, elementIds)"],
    guarantees: "Matches elementCoordinationTrace and coordinationRecordsForSheet identically.",
  },
]);

export interface OntologySchemaTable {
  readonly schemaVersion: typeof ONTOLOGY_SCHEMA_VERSION;
  readonly exportFormat: typeof ONTOLOGY_GRAPH_FORMAT;
  readonly extensionPattern: string;
  readonly nodeTypes: readonly OntologyNodeTypeDef[];
  readonly predicates: readonly OntologyPredicateDef[];
  readonly derivedRules: readonly OntologyDerivedRuleDef[];
}

export function ontologySchemaTable(): OntologySchemaTable {
  return {
    schemaVersion: ONTOLOGY_SCHEMA_VERSION,
    exportFormat: ONTOLOGY_GRAPH_FORMAT,
    extensionPattern: ONTOLOGY_EXTENSION_PATTERN.source,
    nodeTypes: ONTOLOGY_NODE_TYPES,
    predicates: ONTOLOGY_PREDICATES,
    derivedRules: ONTOLOGY_DERIVED_RULES,
  };
}

export function isValidOntologyExtension(name: string): boolean {
  return ONTOLOGY_EXTENSION_PATTERN.test(name);
}

// ── Portable graph export types ─────────────────────────────────────────────

export interface OntologyEvidenceRef {
  readonly id: string;
  readonly kind: "record_field" | "derived_rule" | "document_anchor" | "changeset" | "sheet_view";
  readonly elementId?: string;
  readonly field?: string;
  readonly rule?: string;
  readonly revision?: number;
  readonly viewIds?: readonly string[];
  readonly reasons?: readonly string[];
  readonly assetRef?: string;
  readonly digest?: string;
  readonly summary: string;
}

export interface OntologyQuantity {
  readonly value: number | string | boolean | null;
  readonly unit?: string;
}

export interface OntologyNode {
  readonly id: string;
  readonly type: OntologyNodeType;
  readonly nativeId: string;
  readonly nativeKind: string;
  readonly label: string;
  /** Exact recorded portable identifiers (IFC GlobalId, linkedCopy, externalRefs, model-qualified ID). Never display-name guesses. */
  readonly aliases: readonly string[];
  readonly status?: string;
  readonly quantity?: OntologyQuantity;
  /** Present on requirement nodes: reachability indicates review candidacy, distinct from evaluation status. */
  readonly reviewNote?: "candidate_for_review";
  /** Present on edit nodes: tool execution never proves human approval. */
  readonly humanApprovalProven?: false;
  readonly actorKind?: "human" | "agent";
  readonly revision?: number;
  readonly commandType?: string;
  readonly publicNote?: string;
}

export interface OntologyEdge {
  readonly id: string;
  readonly predicate: OntologyPredicate;
  readonly inverse: string;
  readonly from: string;
  readonly to: string;
  readonly provenance: OntologyEdgeProvenance;
  /** Authoritative native source field(s) read to produce this edge. */
  readonly sourceField: string;
  /** Named derivation rule when provenance === "derived". */
  readonly rule?: string;
  readonly unit?: string;
  readonly evidenceIds: readonly string[];
}

export interface OntologyPathStep {
  readonly edgeId: string;
  readonly predicate: OntologyPredicate;
  readonly direction: "forward" | "reverse";
  readonly from: string;
  readonly to: string;
  readonly provenance: OntologyEdgeProvenance;
  readonly rule?: string;
}

export interface OntologyPath {
  readonly startNodeId: string;
  readonly endNodeId: string;
  readonly hops: number;
  readonly steps: readonly OntologyPathStep[];
}

export interface OntologyUnsupportedItem {
  readonly predicate: string;
  readonly status: "unsupported";
  readonly reason: string;
}

export interface OntologyMissingLink {
  readonly nodeId: string;
  readonly nodeType: OntologyNodeType;
  readonly label: string;
  readonly expectedPredicate: OntologyPredicate;
  readonly direction: "outgoing" | "incoming";
  readonly reason: string;
}

export interface OntologyCoverage {
  readonly recordedEdges: number;
  readonly derivedEdges: number;
  readonly totalNodes: number;
  readonly totalEdges: number;
  readonly evaluatedRules: readonly string[];
  readonly unsupported: readonly OntologyUnsupportedItem[];
  readonly cyclesDetected: number;
  readonly provenanceAvailable: boolean;
  readonly sheetsEvaluated: boolean;
  readonly requirementsEvaluated: boolean;
  readonly visibilityApplied: boolean;
}

export interface OntologyTruncation {
  readonly truncated: boolean;
  readonly reasons: readonly ("max_depth" | "max_nodes" | "max_edges" | "max_paths")[];
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxPaths: number;
  readonly omittedNodes: number;
  readonly omittedEdges: number;
  readonly omittedPaths: number;
}

export interface OntologyImpactItem {
  readonly nodeId: string;
  readonly nativeId: string;
  readonly type: OntologyNodeType;
  readonly label: string;
  readonly status?: string;
  readonly reviewNote?: "candidate_for_review";
  readonly pathCount: number;
  readonly samplePath: readonly OntologyPathStep[];
}

export interface OntologyChangeImpactSummary {
  readonly targetNodeIds: readonly string[];
  readonly disconnectedTargetIds: readonly string[];
  readonly affectedOpenings: readonly OntologyImpactItem[];
  readonly affectedRuns: readonly OntologyImpactItem[];
  readonly affectedEquipment: readonly OntologyImpactItem[];
  readonly affectedSystems: readonly OntologyImpactItem[];
  readonly affectedZones: readonly OntologyImpactItem[];
  readonly affectedSpaces: readonly OntologyImpactItem[];
  readonly affectedSensors: readonly OntologyImpactItem[];
  readonly candidateRequirements: readonly OntologyImpactItem[];
  readonly affectedQuestions: readonly OntologyImpactItem[];
  readonly affectedDecisions: readonly OntologyImpactItem[];
  readonly affectedSheets: readonly OntologyImpactItem[];
  readonly provenanceChain: readonly OntologyImpactItem[];
  readonly missingLinks: readonly OntologyMissingLink[];
}

export interface OntologyGraphExport {
  readonly format: typeof ONTOLOGY_GRAPH_FORMAT;
  readonly ontologyVersion: typeof ONTOLOGY_SCHEMA_VERSION;
  readonly model: {
    readonly modelId: string;
    readonly branchId: string | null;
    readonly branchName: string | null;
    readonly revision: number;
  };
  readonly query: {
    readonly kind: "graph" | "change_impact";
    readonly startIds: readonly string[];
    readonly resolvedStartNodeIds: readonly string[];
    readonly unresolvedStartIds: readonly string[];
    readonly direction: OntologyDirection;
    readonly predicates: readonly string[] | null;
    readonly maxDepth: number;
    readonly maxNodes: number;
    readonly maxEdges: number;
    readonly maxPaths: number;
  };
  readonly nodes: readonly OntologyNode[];
  readonly edges: readonly OntologyEdge[];
  readonly paths: readonly OntologyPath[];
  readonly evidence: readonly OntologyEvidenceRef[];
  readonly coverage: OntologyCoverage;
  readonly truncation: OntologyTruncation;
  readonly impact?: OntologyChangeImpactSummary;
}

export interface OntologyAliasMatch {
  readonly alias: string;
  readonly leftModelId: string;
  readonly leftNodeId: string;
  readonly leftNativeId: string;
  readonly rightModelId: string;
  readonly rightNodeId: string;
  readonly rightNativeId: string;
}

// ── Independent-consumer Zod validation (looseObject for forward compatibility) ─

const pathStepSchema = z.looseObject({
  edgeId: z.string().min(1),
  predicate: z.string().min(1),
  direction: z.enum(["forward", "reverse"]),
  from: z.string().min(1),
  to: z.string().min(1),
  provenance: z.enum(["recorded", "derived"]),
  rule: z.string().optional(),
});

const impactItemSchema = z.looseObject({
  nodeId: z.string().min(1),
  nativeId: z.string().min(1),
  type: z.string().min(1),
  label: z.string(),
  status: z.string().optional(),
  reviewNote: z.literal("candidate_for_review").optional(),
  pathCount: z.number().int().min(0),
  samplePath: z.array(pathStepSchema),
});

export const ontologyGraphExportSchema: z.ZodType<OntologyGraphExport> = z.looseObject({
  format: z.literal(ONTOLOGY_GRAPH_FORMAT),
  ontologyVersion: z.literal(ONTOLOGY_SCHEMA_VERSION),
  model: z.looseObject({
    modelId: z.string().min(1),
    branchId: z.string().nullable(),
    branchName: z.string().nullable(),
    revision: z.number().int().min(0),
  }),
  query: z.looseObject({
    kind: z.enum(["graph", "change_impact"]),
    startIds: z.array(z.string()),
    resolvedStartNodeIds: z.array(z.string()),
    unresolvedStartIds: z.array(z.string()),
    direction: z.enum(["forward", "reverse", "both"]),
    predicates: z.array(z.string()).nullable(),
    maxDepth: z.number().int().min(0),
    maxNodes: z.number().int().min(1),
    maxEdges: z.number().int().min(0),
    maxPaths: z.number().int().min(0),
  }),
  nodes: z.array(
    z.looseObject({
      id: z.string().min(1),
      type: z.string().min(1),
      nativeId: z.string().min(1),
      nativeKind: z.string().min(1),
      label: z.string(),
      aliases: z.array(z.string()),
      status: z.string().optional(),
      quantity: z
        .looseObject({
          value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
          unit: z.string().optional(),
        })
        .optional(),
      reviewNote: z.literal("candidate_for_review").optional(),
      humanApprovalProven: z.literal(false).optional(),
      actorKind: z.enum(["human", "agent"]).optional(),
      revision: z.number().int().min(0).optional(),
      commandType: z.string().optional(),
      publicNote: z.string().optional(),
    }),
  ),
  edges: z.array(
    z.looseObject({
      id: z.string().min(1),
      predicate: z.string().min(1),
      inverse: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      provenance: z.enum(["recorded", "derived"]),
      sourceField: z.string().min(1),
      rule: z.string().optional(),
      unit: z.string().optional(),
      evidenceIds: z.array(z.string()),
    }),
  ),
  paths: z.array(
    z.looseObject({
      startNodeId: z.string().min(1),
      endNodeId: z.string().min(1),
      hops: z.number().int().min(0),
      steps: z.array(pathStepSchema),
    }),
  ),
  evidence: z.array(
    z.looseObject({
      id: z.string().min(1),
      kind: z.enum(["record_field", "derived_rule", "document_anchor", "changeset", "sheet_view"]),
      elementId: z.string().optional(),
      field: z.string().optional(),
      rule: z.string().optional(),
      revision: z.number().int().min(0).optional(),
      viewIds: z.array(z.string()).optional(),
      reasons: z.array(z.string()).optional(),
      assetRef: z.string().optional(),
      digest: z.string().optional(),
      summary: z.string(),
    }),
  ),
  coverage: z.looseObject({
    recordedEdges: z.number().int().min(0),
    derivedEdges: z.number().int().min(0),
    totalNodes: z.number().int().min(0),
    totalEdges: z.number().int().min(0),
    evaluatedRules: z.array(z.string()),
    unsupported: z.array(
      z.looseObject({
        predicate: z.string().min(1),
        status: z.literal("unsupported"),
        reason: z.string(),
      }),
    ),
    cyclesDetected: z.number().int().min(0),
    provenanceAvailable: z.boolean(),
    sheetsEvaluated: z.boolean(),
    requirementsEvaluated: z.boolean(),
    visibilityApplied: z.boolean(),
  }),
  truncation: z.looseObject({
    truncated: z.boolean(),
    reasons: z.array(z.enum(["max_depth", "max_nodes", "max_edges", "max_paths"])),
    maxDepth: z.number().int().min(0),
    maxNodes: z.number().int().min(1),
    maxEdges: z.number().int().min(0),
    maxPaths: z.number().int().min(0),
    omittedNodes: z.number().int().min(0),
    omittedEdges: z.number().int().min(0),
    omittedPaths: z.number().int().min(0),
  }),
  impact: z
    .looseObject({
      targetNodeIds: z.array(z.string()),
      disconnectedTargetIds: z.array(z.string()),
      affectedOpenings: z.array(impactItemSchema),
      affectedRuns: z.array(impactItemSchema),
      affectedEquipment: z.array(impactItemSchema),
      affectedSystems: z.array(impactItemSchema),
      affectedZones: z.array(impactItemSchema),
      affectedSpaces: z.array(impactItemSchema),
      affectedSensors: z.array(impactItemSchema),
      candidateRequirements: z.array(impactItemSchema),
      affectedQuestions: z.array(impactItemSchema),
      affectedDecisions: z.array(impactItemSchema),
      affectedSheets: z.array(impactItemSchema),
      provenanceChain: z.array(impactItemSchema),
      missingLinks: z.array(
        z.looseObject({
          nodeId: z.string().min(1),
          nodeType: z.string().min(1),
          label: z.string(),
          expectedPredicate: z.string().min(1),
          direction: z.enum(["outgoing", "incoming"]),
          reason: z.string(),
        }),
      ),
    })
    .optional(),
});

export type ParseOntologyExportResult =
  | { readonly ok: true; readonly data: OntologyGraphExport }
  | { readonly ok: false; readonly error: string };

/** Validate untrusted JSON against the portable `mutinybim.ontology-graph/1` contract. */
export function parseOntologyGraphExport(raw: unknown): ParseOntologyExportResult {
  const parsed = ontologyGraphExportSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join(".") || "root"}: ${issue.message}` : "invalid ontology graph export";
    return { ok: false, error: `Invalid ${ONTOLOGY_GRAPH_FORMAT} payload (${where})` };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Match nodes across two portable ontology exports strictly by exact recorded
 * cross-model aliases (`ifc:*`, `linked:*`, `external:*`, `lineage:*`).
 * Never correlates by display names or model-local `model_element:*` IDs.
 */
export function matchOntologyAliases(left: OntologyGraphExport, right: OntologyGraphExport): readonly OntologyAliasMatch[] {
  const portableAlias = (alias: string): boolean =>
    alias.startsWith("ifc:") || alias.startsWith("linked:") || alias.startsWith("external:") || alias.startsWith("lineage:");
  const rightByAlias = new Map<string, OntologyNode[]>();
  for (const node of right.nodes) {
    for (const alias of node.aliases) {
      if (!portableAlias(alias)) continue;
      const list = rightByAlias.get(alias);
      if (list) list.push(node);
      else rightByAlias.set(alias, [node]);
    }
  }
  const matches: OntologyAliasMatch[] = [];
  const seen = new Set<string>();
  for (const ln of left.nodes) {
    for (const alias of ln.aliases) {
      if (!portableAlias(alias)) continue;
      for (const rn of rightByAlias.get(alias) ?? []) {
        const key = `${alias}\u0000${ln.id}\u0000${rn.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matches.push({
          alias,
          leftModelId: left.model.modelId,
          leftNodeId: ln.id,
          leftNativeId: ln.nativeId,
          rightModelId: right.model.modelId,
          rightNodeId: rn.id,
          rightNativeId: rn.nativeId,
        });
      }
    }
  }
  return matches.sort((a, b) => a.alias.localeCompare(b.alias) || a.leftNodeId.localeCompare(b.leftNodeId) || a.rightNodeId.localeCompare(b.rightNodeId));
}
