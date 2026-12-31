// SPDX-License-Identifier: Apache-2.0
import {
  isReadonlyArray,
  matchOntologyAliases,
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_SCHEMA_VERSION,
  ontologySchemaTable,
  parseOntologyGraphExport,
  queryChangeImpact,
  queryOntologyGraph,
  type Changeset,
  type OntologyDirection,
  type OntologyGraphExport,
  type OntologyPredicate,
  type OntologySchemaTable,
  type OntologyVisibility,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking, sliceOf } from "./working";

export {
  matchOntologyAliases,
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_SCHEMA_VERSION,
  ontologySchemaTable,
  parseOntologyGraphExport,
};

export interface OntologyGraphSpec {
  /** Native element IDs, requirement IDs, node IDs, or exact recorded portable aliases (`ifc:*`, `linked:*`, `external:*`). Omit to query bounded root nodes. */
  readonly startIds?: readonly string[];
  /** Traversal direction along directed predicates: `"forward"`, `"reverse"`, or `"both"` (default `"both"`). */
  readonly direction?: OntologyDirection;
  /** Optional predicate allowlist (`feeds`, `serves`, `contains`, `hosts`, `passes_through`, `part_of`, `measures_at`, `applies_to`, `references`, `answers`, `cites`, `shows`, `performed`, `generated`, `includes`). */
  readonly predicates?: readonly OntologyPredicate[];
  /** Maximum hop depth (default 6, max 12). */
  readonly maxDepth?: number;
  /** Maximum nodes returned (default 200, max 1000). */
  readonly maxNodes?: number;
  /** Maximum edges returned (default 500, max 2500). */
  readonly maxEdges?: number;
  /** Maximum traversal paths returned (default 64, max 256). */
  readonly maxPaths?: number;
  /** Include derived `shows` edges via `sheetsShowingElements` (default true). */
  readonly includeSheets?: boolean;
  /** Include derived `applies_to` requirement edges (default true). */
  readonly includeRequirements?: boolean;
  /** Include recorded `performed`/`generated`/`includes` provenance edges when changeset history is available on the slice (default true). */
  readonly includeProvenance?: boolean;
  /** Optional caller-narrowing restricted IDs excluded before traversal. Never widens host visibility. */
  readonly restrictedIds?: readonly string[];
  /** Optional caller-narrowing discipline allowlist excluded before traversal. Never widens host visibility. */
  readonly allowedDisciplines?: readonly string[];
}

export interface ChangeImpactSpec {
  /** One or more native element IDs or exact recorded portable aliases (`ifc:*`, `linked:*`, `external:*`) to evaluate for change impact. */
  readonly targetIds: readonly string[];
  /** Maximum hop depth (default 8, max 12). */
  readonly maxDepth?: number;
  /** Maximum nodes returned (default 200, max 1000). */
  readonly maxNodes?: number;
  /** Maximum edges returned (default 500, max 2500). */
  readonly maxEdges?: number;
  /** Maximum traversal paths returned (default 128, max 256). */
  readonly maxPaths?: number;
  /** Include derived `shows` edges via `sheetsShowingElements` (default true). */
  readonly includeSheets?: boolean;
  /** Include derived `applies_to` requirement edges (default true). */
  readonly includeRequirements?: boolean;
  /** Include recorded changeset provenance edges when history is available on the slice (default true). */
  readonly includeProvenance?: boolean;
  /** Optional caller-narrowing restricted IDs excluded before traversal. Never widens host visibility. */
  readonly restrictedIds?: readonly string[];
  /** Optional caller-narrowing discipline allowlist excluded before traversal. Never widens host visibility. */
  readonly allowedDisciplines?: readonly string[];
}

const ONTOLOGY_GRAPH_OPTIONS = knownOptionKeys<OntologyGraphSpec>({
  startIds: true,
  direction: true,
  predicates: true,
  maxDepth: true,
  maxNodes: true,
  maxEdges: true,
  maxPaths: true,
  includeSheets: true,
  includeRequirements: true,
  includeProvenance: true,
  restrictedIds: true,
  allowedDisciplines: true,
});

const CHANGE_IMPACT_OPTIONS = knownOptionKeys<ChangeImpactSpec>({
  targetIds: true,
  maxDepth: true,
  maxNodes: true,
  maxEdges: true,
  maxPaths: true,
  includeSheets: true,
  includeRequirements: true,
  includeProvenance: true,
  restrictedIds: true,
  allowedDisciplines: true,
});

const VALID_DIRECTIONS: ReadonlySet<string> = new Set(["forward", "reverse", "both"]);

function visibilityForSlice(
  ctx: ScriptContext,
  narrow: { readonly restrictedIds?: readonly string[]; readonly allowedDisciplines?: readonly string[] },
): OntologyVisibility {
  const slice = sliceOf(ctx);
  // Fail-closed: a script can never elevate itself above the host's slice authorization.
  const readerPartyId = slice?.includePrivateNotes === true ? "*" : null;
  return {
    readerPartyId,
    ...(narrow.restrictedIds ? { restrictedIds: narrow.restrictedIds } : {}),
    ...(narrow.allowedDisciplines ? { allowedDisciplines: narrow.allowedDisciplines } : {}),
  };
}

function sliceChangesets(ctx: ScriptContext): readonly Changeset[] | undefined {
  const slice = sliceOf(ctx);
  const undo = slice?.undo;
  if (undo && "history" in undo && isReadonlyArray(undo.history)) {
    return undo.history;
  }
  return undefined;
}

function sliceBranch(ctx: ScriptContext): { readonly id?: string; readonly name?: string } | null {
  const slice = sliceOf(ctx);
  return slice?.branch ? { id: slice.branch.id, name: slice.branch.name } : null;
}

/** Return the versioned engineering ontology schema table (`mutinybim.ontology/1`). */
export function ontologySchema(): OntologySchemaTable {
  return ontologySchemaTable();
}

/**
 * Run a bounded, read-only engineering ontology graph query over the working
 * model, returning portable `mutinybim.ontology-graph/1` JSON with nodes,
 * recorded/derived edges, traversal paths, evidence references, coverage, and
 * truncation metadata.
 */
export function ontologyGraph(ctx: ScriptContext, spec: OntologyGraphSpec = {}): OntologyGraphExport {
  assertKnownOptions(spec, ONTOLOGY_GRAPH_OPTIONS, "checks.ontologyGraph");
  if (spec.direction !== undefined && !VALID_DIRECTIONS.has(spec.direction)) {
    throw new ScriptRunError(`checks.ontologyGraph: direction must be "forward", "reverse", or "both".`);
  }
  if (spec.startIds !== undefined && !Array.isArray(spec.startIds)) {
    throw new ScriptRunError(`checks.ontologyGraph: startIds must be a list of element IDs or aliases.`);
  }
  const visibility = visibilityForSlice(ctx, spec);
  const changesets = sliceChangesets(ctx);
  const branch = sliceBranch(ctx);
  return onWorking(ctx, "checks.ontologyGraph", (model) =>
    queryOntologyGraph(model, {
      ...(spec.startIds !== undefined ? { startIds: spec.startIds } : {}),
      ...(spec.direction !== undefined ? { direction: spec.direction } : {}),
      ...(spec.predicates !== undefined ? { predicates: spec.predicates } : {}),
      ...(spec.maxDepth !== undefined ? { maxDepth: spec.maxDepth } : {}),
      ...(spec.maxNodes !== undefined ? { maxNodes: spec.maxNodes } : {}),
      ...(spec.maxEdges !== undefined ? { maxEdges: spec.maxEdges } : {}),
      ...(spec.maxPaths !== undefined ? { maxPaths: spec.maxPaths } : {}),
      ...(spec.includeSheets !== undefined ? { includeSheets: spec.includeSheets } : {}),
      ...(spec.includeRequirements !== undefined ? { includeRequirements: spec.includeRequirements } : {}),
      ...(spec.includeProvenance !== undefined ? { includeProvenance: spec.includeProvenance } : {}),
      ...(changesets !== undefined ? { changesets } : {}),
      branch,
      visibility,
    }),
  );
}

/**
 * Run a bounded, read-only change-impact query starting from one or more target
 * element IDs or portable aliases (`ifc:*`, `linked:*`, `external:*`), returning
 * portable `mutinybim.ontology-graph/1` JSON with categorized affected openings,
 * runs, equipment, systems, zones, spaces, sensors, candidate requirements,
 * questions, decisions, sheets, provenance chain, missing links, and
 * disconnected targets.
 */
export function changeImpact(ctx: ScriptContext, spec: ChangeImpactSpec): OntologyGraphExport {
  assertKnownOptions(spec, CHANGE_IMPACT_OPTIONS, "checks.changeImpact");
  if (!Array.isArray(spec.targetIds) || spec.targetIds.length === 0 || !spec.targetIds.every((id) => typeof id === "string" && id.trim().length > 0)) {
    throw new ScriptRunError(`checks.changeImpact: targetIds must be a non-empty list of element IDs or aliases.`);
  }
  const visibility = visibilityForSlice(ctx, spec);
  const changesets = sliceChangesets(ctx);
  const branch = sliceBranch(ctx);
  return onWorking(ctx, "checks.changeImpact", (model) =>
    queryChangeImpact(model, {
      targetIds: spec.targetIds,
      ...(spec.maxDepth !== undefined ? { maxDepth: spec.maxDepth } : {}),
      ...(spec.maxNodes !== undefined ? { maxNodes: spec.maxNodes } : {}),
      ...(spec.maxEdges !== undefined ? { maxEdges: spec.maxEdges } : {}),
      ...(spec.maxPaths !== undefined ? { maxPaths: spec.maxPaths } : {}),
      ...(spec.includeSheets !== undefined ? { includeSheets: spec.includeSheets } : {}),
      ...(spec.includeRequirements !== undefined ? { includeRequirements: spec.includeRequirements } : {}),
      ...(spec.includeProvenance !== undefined ? { includeProvenance: spec.includeProvenance } : {}),
      ...(changesets !== undefined ? { changesets } : {}),
      branch,
      visibility,
    }),
  );
}
