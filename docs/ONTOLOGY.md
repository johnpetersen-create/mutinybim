# MutinyBIM Engineering Ontology (`mutinybim.ontology/1`)

MutinyBIM publishes a versioned, read-only engineering ontology over authoritative native model records so local scripts, the editor, MCP clients, and independent external hosts can answer graph, change-impact, and provenance questions consistently—without introducing a second mutable model and without guessing topology from display names or spatial proximity.

- **Ontology vocabulary version:** `mutinybim.ontology/1`
- **Portable JSON export format:** `mutinybim.ontology-graph/1`
- **Authoritative runtime definitions:** [`packages/bim-kernel/src/graph/ontology-schema.ts`](../packages/bim-kernel/src/graph/ontology-schema.ts), [`packages/bim-kernel/src/graph/ontology.ts`](../packages/bim-kernel/src/graph/ontology.ts)
- **Script API:** `checks.ontologySchema()`, `checks.ontologyGraph(ctx, spec)`, `checks.changeImpact(ctx, spec)` in [`packages/bim-script/src/kit-ontology.ts`](../packages/bim-script/src/kit-ontology.ts)

> **Core semantics:**
> - A reachable requirement is a **candidate for review** (`reviewNote: "candidate_for_review"`). A failed check requires a separate evaluation.
> - An edit recorded for an agent or tool does **not** prove a human approved it (`humanApprovalProven: false`).
> - Caller visibility (`projectModelForAudience` and any scope restrictions) is applied **before** graph construction, traversal, counts, diagnostics, and export.

---

## 1. Shared Vocabulary and Concrete Model

### Topology & requirements diagram

```mermaid
flowchart LR
  A[Equipment] -->|feeds| B[Equipment]
  B -->|serves| C[Zone]
  C -->|contains| D[Space]
  E[Sensor] -->|measures_at| B
  F[Requirement] -->|applies_to| D
```

### Change impact & provenance diagram

```mermaid
flowchart TD
  W[Wall] -->|hosts| O[Opening]
  D[Duct] -->|passes_through| O
  D -->|part_of| S[Air system]
  S -->|serves| Z[Zone]
  R[Ventilation requirement] -->|applies_to| Z
  Q[Coordination question] -->|references| O
  E[Engineering decision] -->|answers| Q
  E -->|cites| R
  H[Sheet] -->|shows| D
  A[Authorized actor] -->|performed| X[Edit]
  X -->|generated| V[Model revision]
  V -->|includes| W
```

### Sample edge provenance classification

Every edge emitted in `mutinybim.ontology-graph/1` is explicitly marked as `recorded` (directly authored on an authoritative native record) or `derived` (computed by a named deterministic rule). Unregistered predicates requested in a query are reported under `coverage.unsupported` with `status: "unsupported"` rather than silently dropped or guessed.

| Sample Edge | Predicate | Classification | Named Rule / Authoritative Source Field |
| --- | --- | --- | --- |
| `AHU-1 -> VAV-2` | `feeds` | `recorded` (or `derived`) | `service_link.source.elementId -> members[].elementId` (or `derived`: `directed_connector_link` from `model.connections[out->in]`) |
| `VAV-2 -> Zone East` | `serves` | `recorded` | `zone.servedBy` |
| `Zone East -> Room 101` | `contains` | `recorded` | `zone.spaceIds` / `zone.bounds.spaceIds` |
| `Sensor T2 -> VAV-2` | `measures_at` | `recorded` (or `derived`) | `service_link[role=measurement]`, `*.control_point.values[*.point_host]`, `part.values[sensor.measures_at]` (or `derived`: `sensor_hosted_on_target` / `sensor_mounted_on_run`) |
| `Ventilation requirement -> Room 101` | `applies_to` | `derived` (or `recorded`) | `derived`: `requirements_graph_anchor` via `requirementsOf(model)` (or `recorded`: `requirement_state.state.requirementId` / `rule.appliesAt.anchors`) |
| `Wall -> Opening` | `hosts` | `recorded` | `opening.hostId` |
| `Duct -> Opening` | `passes_through` | `derived` (or `recorded`) | `derived`: `exact_opening_void_intersection` (exact 3D centerline-vs-opening cut prism; or `recorded`: `run_segment.values[ontology.passes_through]`) |
| `Duct -> Air system` | `part_of` | `recorded` (or `derived`) | `run_segment.systemId` / `run_fitting.systemId` (or `derived`: `part_connected_to_system_run`) |
| `Air system -> Zone` | `serves` | `recorded` (or `derived`) | `zone.servedBy` (or `derived`: `system_serves_zone_via_equipment`) |
| `Coordination question -> Opening` | `references` | `recorded` | `question.anchor.elementIds` |
| `Engineering decision -> Coordination question` | `answers` | `recorded` (or `derived`) | `determination.links[resolves\|decided_from]`, `question_answer.answer.questionId` (or `derived`: `question_answer_outcome_link`) |
| `Engineering decision -> Ventilation requirement` | `cites` | `recorded` (or `derived`) | `record.links`, `determination.inputs[].elementId`, `record.evidence` (or `derived`: `decision_cites_rule_requirement`) |
| `Sheet -> Duct` | `shows` | `derived` | `derived`: `sheet_viewport_or_linked_detail` via `sheetsShowingElements(model, ids)` (identical to `elementCoordinationTrace` and `coordinationRecordsForSheet`) |
| `Authorized actor -> Edit` | `performed` | `recorded` | `changeset.actor` |
| `Edit -> Model revision` | `generated` | `recorded` | `changeset.revision` |
| `Model revision -> Wall` | `includes` | `recorded` | `changeset.elements` / `changeset.removedIds` |
| *Unregistered custom predicate (e.g. `custom:near_to`)* | *(requested)* | `unsupported` | Reported in `coverage.unsupported` with `status: "unsupported"` and reason; never guessed from proximity or display names |

---

## 2. Versioned Node Types (`mutinybim.ontology/1`)

| Node Type | Stable ID Format | Authoritative Native Sources | Units (where applicable) |
| --- | --- | --- | --- |
| `part` | `element:<elementId>` | `part` (equipment / unit / device) | Parameter units via `@permitzip/bim-units` |
| `sensor` | `element:<elementId>` | `part` (sensor section or `ontology.role="sensor"`), `*.control_point` | Measurement unit on point/part when stated |
| `run` | `element:<elementId>` | `run_segment`, `run_fitting`, `riser_segment` | `mm` (geometry/size); system flow unit when derived |
| `system` | `element:<elementId>` | `mep_system` | none |
| `zone` | `element:<elementId>` | `zone` | `m2` (derived from member spaces or outline) |
| `space` | `element:<elementId>` | `space`, `room` | `m2` (floor area), `mm` (heights) |
| `host` | `element:<elementId>` | `wall`, `slab`, `ceiling`, `beam`, `column`, `component`, `level` | `mm` (geometry/dimensions) |
| `opening` | `element:<elementId>` | `opening` | `mm` (offset, sill, width, height) |
| `requirement` | `requirement:<provider>:<ruleId>:<key>:<anchorId\|model>` or `element:<ruleOrStateId>` | Derived `Requirement`, `rule`, `requirement_state` | Typed `@permitzip/bim-units` code on `Requirement.unit` |
| `question` | `element:<elementId>` | `question` | none |
| `decision` | `element:<elementId>` | `determination`, `question_answer`, `submittal`, `divergence` | Unit on determination value when stated |
| `sheet` | `element:<elementId>` | `sheet` | `mm` (paper dimensions) |
| `actor` | `actor:<provider?>:<actorId>` | `Changeset.actor` | none |
| `edit` | `edit:<modelId>:<branchId\|main>:rev:<revision>` | `Changeset` | none |
| `revision` | `revision:<modelId>:<branchId\|main>:<revision>` | `Changeset.revision`, `ModelState.revision` | Monotonic integer revision |
| `evidence` | `evidence:<digest>:<assetRef>` | `DocumentEvidenceAnchor` | none |
| `model` | `model:<modelId>` | `ModelState.modelId` | none |

### Cross-model aliases

Nodes carry an `aliases` array built strictly from recorded provenance identifiers (never display names):
- `model_element:<modelId>:<elementId>` (model-local canonical ID; never used to join across different models)
- `ifc:<ifcGlobalId>` (from `element.provenance.ifcGlobalId` or `linkedCopy.globalId`)
- `linked:<linkId>:<globalId>` (from `element.provenance.linkedCopy`)
- `external:<provider>:<ref>` (from `externalRefs` or `rule.sourceRef`)
- `digest:<digest>` / `asset:<assetRef>` (on document evidence nodes)

Queries (`startIds` / `targetIds`) accept either native element IDs or exact recorded portable aliases, and `matchOntologyAliases(exportA, exportB)` correlates nodes across two models solely on portable aliases (`ifc:*`, `linked:*`, `external:*`, `lineage:*`).

---

## 3. Versioned Predicate Table (`mutinybim.ontology/1`)

All 15 core predicates are directed (`from --predicate--> to`).

| Predicate | Inverse | Allowed Domain -> Range | Provenance | Units | Authoritative Source Fields & Named Rules |
| --- | --- | --- | --- | --- | --- |
| `feeds` | `fed_by` | `part \| run` -> `part \| run` | `recorded` or `derived` | Optional link design quantities | `service_link.source -> members`; derived rule `directed_connector_link` (`model.connections[out->in]`) |
| `serves` | `served_by` | `part \| system` -> `zone \| space` | `recorded` or `derived` | none | `zone.servedBy`; derived rule `system_serves_zone_via_equipment` |
| `contains` | `contained_in` | `zone \| space` -> `space \| zone` | `recorded` | none | `zone.spaceIds`, `zone.bounds.spaceIds`, `zone.parentId`, `space.parentId` |
| `hosts` | `hosted_by` | `host \| run` -> `opening \| part \| sensor \| run` | `recorded` | `mm` | `opening.hostId`, `part.host.elementId`, `run_fitting.host.segmentId` |
| `passes_through` | `passed_through_by` | `run` -> `opening` | `recorded` or `derived` | `mm` | `run_segment.values[ontology.passes_through]`; derived rule `exact_opening_void_intersection` |
| `part_of` | `has_part` | `run \| part` -> `system` | `recorded` or `derived` | none | `run_segment.systemId`, `run_fitting.systemId`; derived rule `part_connected_to_system_run` |
| `measures_at` | `measured_by` | `sensor` -> `part \| run \| space \| zone` | `recorded` or `derived` | Measurement unit when stated | `service_link[role=measurement]`, `*.control_point.values[*.point_host\|*.point_serves]`, `part.values[sensor.measures_at]`; derived rules `sensor_hosted_on_target`, `sensor_mounted_on_run` |
| `applies_to` | `has_requirement` | `requirement` -> `space \| zone \| part \| host \| opening \| run \| system \| model` | `recorded` or `derived` | `Requirement.unit` | `requirement_state.state.requirementId`, `rule.appliesAt.anchors`; derived rule `requirements_graph_anchor` |
| `references` | `referenced_by` | `question \| decision` -> `opening \| host \| run \| part \| system \| zone \| space \| sheet \| requirement` | `recorded` | none | `question.anchor.elementIds`, `question.anchor.documentRefs`, `question.anchor.requirementRefs`, `determination.subject.id`, `submittal.offeredFor.elementIds`, `divergence.designBasis.elementIds` |
| `answers` | `answered_by` | `decision` -> `question` | `recorded` or `derived` | none | `question_answer.answer.questionId`, `determination.links[resolves\|decided_from]`; derived rule `question_answer_outcome_link` |
| `cites` | `cited_by` | `decision \| question \| requirement` -> `requirement \| decision \| evidence \| host \| part \| space \| zone \| opening \| run \| system` | `recorded` or `derived` | Input unit when stated | `record.links`, `determination.inputs[].elementId`, `record.evidence`; derived rule `decision_cites_rule_requirement` |
| `shows` | `shown_on` | `sheet` -> `host \| opening \| run \| part \| sensor \| space \| zone \| sheet` | `derived` | none | Derived rule `sheet_viewport_or_linked_detail` via `sheetsShowingElements(model, ids)` |
| `performed` | `performed_by` | `actor` -> `edit` | `recorded` | none | `changeset.actor` |
| `generated` | `generated_by` | `edit` -> `revision` | `recorded` | Integer revision | `changeset.revision` |
| `includes` | `included_in` | `revision` -> `host \| opening \| run \| part \| sensor \| system \| zone \| space \| question \| decision \| sheet \| requirement` | `recorded` | none | `changeset.elements`, `changeset.removedIds` |

### Extension Rules

- **Open string IDs:** Portable readers keep unknown node types, predicates, and extra object keys (`z.looseObject` in `ontologyGraphExportSchema`) so newer producers never break older consumers.
- **Namespace pattern:** Add-ons and external hosts MUST prefix extension predicates and node types with `<namespace>:<name>` matching `/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/` (validated by `isValidOntologyExtension`).
- **No silent guessing:** If a query requests a predicate with no registered extractor, it is reported explicitly in `coverage.unsupported` with `status: "unsupported"`.

---

## 4. Comparison with Brick, Google Digital Buildings, and W3C PROV-O

External ontology tooling is strictly optional. The table below documents exact, approximate, and unmapped correspondences so external consumers can translate `mutinybim.ontology-graph/1` exports cleanly without inventing false equivalences.

| MutinyBIM Predicate | Brick Schema | Google Digital Buildings (DBO) | W3C PROV-O |
| --- | --- | --- | --- |
| `feeds` | **exact** — `brick:feeds` | **exact** — `dbo:feeds` | **unmapped** |
| `serves` | **approximate** — `brick:feeds` (Brick uses `feeds` for equipment-to-zone) | **approximate** — `dbo:feeds` (DBO uses `feeds` for equipment-to-zone) | **unmapped** |
| `contains` | **exact** — `brick:hasPart` (inverse `brick:isPartOf`) | **exact** — `dbo:contains` | **unmapped** |
| `hosts` | **approximate** — `brick:hasPart` (no structural host-void distinction) | **unmapped** | **unmapped** |
| `passes_through` | **unmapped** | **unmapped** | **unmapped** |
| `part_of` | **exact** — `brick:isPartOf` | **approximate** — `dbo:isPartOf` | **approximate** — `prov:hadMember` (inverse direction) |
| `measures_at` | **exact** — `brick:isPointOf` | **approximate** — `dbo:isPartOf` (telemetry/point attached to equipment) | **unmapped** |
| `applies_to` | **unmapped** | **unmapped** | **unmapped** |
| `references` | **unmapped** | **unmapped** | **approximate** — `prov:used` |
| `answers` | **unmapped** | **unmapped** | **approximate** — `prov:wasDerivedFrom` |
| `cites` | **unmapped** | **unmapped** | **exact** — `prov:wasDerivedFrom` |
| `shows` | **unmapped** | **unmapped** | **approximate** — `prov:wasDerivedFrom` |
| `performed` | **unmapped** | **unmapped** | **exact** — inverse of `prov:wasAssociatedWith` |
| `generated` | **unmapped** | **unmapped** | **exact** — `prov:generated` |
| `includes` | **unmapped** | **unmapped** | **exact** — `prov:hadMember` |

---

## 5. Visibility, Provenance, and Non-Leakage

- **Pre-traversal audience projection:** `queryOntologyGraph` and `queryChangeImpact` apply `projectModelForAudience(model, { readerPartyId })` (fail-closed: `null` strips all `privateNote` and `privateNotes` entries across every governed record kind) plus any `restrictedIds`, `allowedIds`, or `allowedDisciplines` BEFORE extracting nodes, edges, paths, counts, or diagnostics.
- **Changeset sanitization:** Changeset histories are filtered by the same visibility predicate and private-note stripping rule before `performed`, `generated`, and `includes` edges are emitted.
- **No cross-caller unfiltered caches:** Queries operate on the caller's projected view so restricted text, identifiers, relationships, and counts cannot bleed across callers.
- **Script sandboxing:** Inside `@permitzip/bim-script`, `checks.ontologyGraph` and `checks.changeImpact` read `slice.includePrivateNotes` from the host slice and never allow a script to widen visibility beyond what the host authorized.

---

## 6. Reproducible Offline Command and Independent Consumer Compatibility

Run the bundled example completely offline without a hosted account:

```bash
npm run example -- ontology-change-impact
```

Or run read-only against the bundled Showcase model (zero edits):

```bash
npm run example -- ontology-change-impact --showcase
```

### Expected output shape (synthetic offline run)

The command prints a JSON report containing:
- `format`: `"mutinybim.ontology-graph/1"`
- `ontologyVersion`: `"mutinybim.ontology/1"`
- `predicateCount`: `15`
- `model`: `{ modelId, branchId, branchName, revision }`
- `query`: `{ kind: "change_impact", startIds, resolvedStartNodeIds, unresolvedStartIds, direction, predicates, maxDepth, maxNodes, maxEdges, maxPaths }`
- `coverage`: `{ recordedEdges, derivedEdges, totalNodes, totalEdges, evaluatedRules: ["exact_opening_void_intersection", "sheet_viewport_or_linked_detail", ...], unsupported: [], cyclesDetected: 0, provenanceAvailable, sheetsEvaluated: true, requirementsEvaluated: true, visibilityApplied: true }`
- `truncation`: `{ truncated, reasons, maxDepth, maxNodes, maxEdges, maxPaths, omittedNodes, omittedEdges, omittedPaths }`
- `impact`: categorized `affectedOpenings`, `affectedRuns`, `affectedSystems`, `affectedZones`, `affectedSpaces`, `affectedQuestions`, `affectedDecisions`, `affectedSheets`, `candidateRequirements`, `provenanceChain`, `missingLinks`, and `disconnectedTargetIds`
- `sampleEdges`: edges marked `recorded` or `derived` (with named `rule` and `sourceField`)

### Independent consumer verification

An independent consumer can parse and validate any exported JSON payload without importing model-authoring internals:

```ts
import { matchOntologyAliases, parseOntologyGraphExport } from "@permitzip/bim-kernel";

const parsed = parseOntologyGraphExport(JSON.parse(rawJson));
if (!parsed.ok) throw new Error(parsed.error);

const graph = parsed.data;
// Forward-compatible: unknown future fields and extension predicates are preserved.
const sheets = graph.impact?.affectedSheets.map((s) => s.label) ?? [];
const crossModelLinks = matchOntologyAliases(graph, otherModelGraph);
```

Existing saved model JSON files require no migration and remain 100% readable by `readModelSnapshot`.
