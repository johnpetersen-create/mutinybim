// SPDX-License-Identifier: Apache-2.0
import {
  branchModelId,
  elementCount,
  isBranchId,
  type ElementId,
  type ModelState,
} from "@permitzip/bim-kernel";
import { ROOT_LINEAGE_ID, type Lineage } from "@permitzip/bim-kernel/lineages";
import type { SyncClient } from "../client";
import {
  diffSnapshotIds,
  sanitizeModelSnapshot,
} from "./compare-to-base";

type Reader = Pick<SyncClient, "confirmedModel" | "request" | "lineageRequest">;
type WithReader = <T>(modelId: string, work: (reader: Reader) => Promise<T>) => Promise<T | null>;

/** Maximum `option` copies compared in one read (matches `MAX_DESIGN_OPTIONS`). */
export const MAX_OPTION_COPIES = 4;
/** Maximum live elements carried in an option-copy metric snapshot (covers full Showcase-scale models while remaining bounded). */
export const OPTION_COPIES_MAX_SNAPSHOT_ELEMENTS = 25_000;
/** The lineage role required for option-copy comparison (`lineages/roles.ts`). */
export const OPTION_COPY_LINEAGE_ROLE = "option" as const;

export type OptionCopyRefusalReason =
  | "not_found"
  | "ambiguous"
  | "role_not_option"
  | "wrong_parent"
  | "stale_base"
  | "closed"
  | "unavailable"
  | "snapshot_limit";

export interface OptionCopyRefusal {
  /** Requested selector (lineage id or name) or discovered lineage id. */
  readonly requested: string;
  readonly lineageId?: string;
  readonly name?: string;
  readonly role?: string;
  readonly reason: OptionCopyRefusalReason;
  readonly message: string;
}

export interface OptionCopySnapshot {
  readonly lineageId: string;
  readonly modelId: string;
  readonly label: string;
  readonly lineageRole: "option";
  readonly state: "open" | "frozen";
  readonly parentModelId: string;
  readonly parentLineageId: string;
  readonly baseRevision: number;
  readonly headRevision: number;
  /** Sanitized head `ModelState` of the option copy (private notes stripped, live elements only). */
  readonly model: ModelState;
  /** All element ids differing between the base model and this option copy (added, removed, or changed). */
  readonly changedIds: readonly ElementId[];
}

export interface OptionCopiesSpec {
  /** Base model family id supplied by the authenticated host, never the script. */
  readonly baseModelId: string;
  /** Current model's lineage id (`"main"` or current copy id). Supplied by the host. */
  readonly parentLineageId: string;
  /** Current model's full model id (`baseModelId` or `baseModelId~parentLineageId`). Supplied by the host. */
  readonly parentModelId: string;
  /** Current model revision that every option copy must share as its fork base. */
  readonly baseRevision: number;
  /** `true` to auto-discover open/frozen child `option` copies, or 1..4 explicit copy ids or exact names. */
  readonly selector: true | readonly string[];
}

export type OptionCopiesReadResult =
  | {
      readonly available: true;
      readonly parentModelId: string;
      readonly parentLineageId: string;
      readonly baseRevision: number;
      readonly copies: readonly OptionCopySnapshot[];
      readonly refused: readonly OptionCopyRefusal[];
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

const idShape = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const validModelId = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 200;

function expectedParentModelId(baseModelId: string, parentLineageId: string): string {
  return parentLineageId === ROOT_LINEAGE_ID ? baseModelId : branchModelId(baseModelId, parentLineageId);
}

function validateSpec(spec: OptionCopiesSpec): string | null {
  if (!spec || !idShape.test(spec.baseModelId)) return "The base model could not be identified.";
  if (typeof spec.parentLineageId !== "string" || !isBranchId(spec.parentLineageId)) {
    return "The current lineage could not be identified.";
  }
  if (!validModelId(spec.parentModelId) || spec.parentModelId !== expectedParentModelId(spec.baseModelId, spec.parentLineageId)) {
    return "The current model id does not match its lineage.";
  }
  if (!Number.isSafeInteger(spec.baseRevision) || spec.baseRevision < 0) {
    return "The base revision must be a non-negative integer.";
  }
  if (spec.selector !== true) {
    if (!Array.isArray(spec.selector) || spec.selector.length < 1 || spec.selector.length > MAX_OPTION_COPIES) {
      return `Name 1 to ${MAX_OPTION_COPIES} option copy ids or names, or pass true to discover child option copies.`;
    }
    const seen = new Set<string>();
    for (const entry of spec.selector) {
      if (typeof entry !== "string" || entry.trim().length === 0 || entry.length > 120) {
        return "Each option copy reference must be a non-empty lineage id or exact copy name (at most 120 characters).";
      }
      const trimmed = entry.trim();
      if (seen.has(trimmed)) return `Option copy "${trimmed}" is named twice.`;
      seen.add(trimmed);
    }
  }
  return null;
}

/**
 * Authorized reader for design options stored as `option` lineage copies
 * (`role: "option"` in `lineages/roles.ts`, #2262 Later Step 3).
 *
 * Every read goes through caller-authorized per-lineage readers:
 * - Queries `lineage_list` on the current model (already filtered by the server to lineages the caller may read).
 * - Strictly enforces `role === "option"`, matching parent lineage, open/frozen state, and matching base revision.
 * - Opens each candidate copy with its own authorized reader, strips private notes fail-closed, and computes `changedIds`.
 * - Never fabricates metrics, never crosses authorization boundaries, and never exposes restricted copies.
 */
export async function readOptionCopies(
  readers: ReadonlyMap<string, Reader> | WithReader,
  spec: OptionCopiesSpec,
): Promise<OptionCopiesReadResult> {
  const problem = validateSpec(spec);
  if (problem) return { available: false, reason: problem };

  const use = async <T>(modelId: string, work: (reader: Reader) => Promise<T>): Promise<T | null> => {
    const guarded = async (reader: Reader | undefined) => (reader?.confirmedModel()?.modelId === modelId ? work(reader) : null);
    try {
      return typeof readers === "function" ? await readers(modelId, guarded) : await guarded(readers.get(modelId));
    } catch {
      return null;
    }
  };

  const parentRead = await use(spec.parentModelId, async (reader) => {
    const head = reader.confirmedModel();
    if (!head || head.modelId !== spec.parentModelId) {
      return { ok: false as const, reason: "The base model snapshot could not be read." };
    }
    if (Number(head.revision) !== spec.baseRevision) {
      return {
        ok: false as const,
        reason: `The base model revision changed (expected ${spec.baseRevision}, read ${Number(head.revision)}).`,
      };
    }
    if (elementCount(head.elements) > OPTION_COPIES_MAX_SNAPSHOT_ELEMENTS) {
      return {
        ok: false as const,
        reason: `The base model exceeds the ${OPTION_COPIES_MAX_SNAPSHOT_ELEMENTS.toLocaleString("en-US")}-element metric snapshot limit.`,
      };
    }
    const lineage = await reader.lineageRequest({ type: "lineage_list" });
    if (lineage.type !== "lineages") {
      return {
        ok: false as const,
        reason: lineage.type === "request_refused" ? lineage.reason : "This server does not support reading lineage copies.",
      };
    }
    return {
      ok: true as const,
      baseSnapshot: sanitizeModelSnapshot(head, spec.baseRevision),
      lineages: lineage.lineages,
    };
  });

  if (!parentRead) {
    return { available: false, reason: "The base model could not be opened to read option copies." };
  }
  if (!parentRead.ok) {
    return { available: false, reason: parentRead.reason };
  }

  const { baseSnapshot, lineages } = parentRead;
  const refused: OptionCopyRefusal[] = [];
  const candidates: { readonly requested: string; readonly row: Lineage }[] = [];

  if (spec.selector === true) {
    const children = lineages.filter(
      (row) =>
        row.role === OPTION_COPY_LINEAGE_ROLE &&
        row.parent !== null &&
        row.parent.lineageId === spec.parentLineageId &&
        (row.state === "open" || row.state === "frozen"),
    );
    const matching: Lineage[] = [];
    for (const row of children) {
      const parent = row.parent;
      if (!parent || parent.revision !== spec.baseRevision) {
        refused.push({
          requested: row.id,
          lineageId: row.id,
          name: row.name,
          role: row.role,
          reason: "stale_base",
          message: `Option copy "${row.name}" (${row.id}) was forked at revision ${parent?.revision ?? -1}, while the current model is at revision ${spec.baseRevision}. Every compared option must share one base revision.`,
        });
      } else {
        matching.push(row);
      }
    }
    if (matching.length > MAX_OPTION_COPIES) {
      return {
        available: false,
        reason: `Found ${matching.length} option copies on "${spec.parentLineageId}" at revision ${spec.baseRevision}; at most ${MAX_OPTION_COPIES} can be compared at once. Name up to ${MAX_OPTION_COPIES} copy ids or names in reads.optionCopies.`,
      };
    }
    for (const row of matching) candidates.push({ requested: row.id, row });
  } else {
    const resolvedIds = new Set<string>();
    for (const raw of spec.selector) {
      const requested = raw.trim();
      const byId = lineages.filter((row) => row.id === requested);
      const matches = byId.length > 0 ? byId : lineages.filter((row) => row.name === requested);
      if (matches.length === 0) {
        refused.push({
          requested,
          reason: "not_found",
          message: `Option copy "${requested}" was not found or you do not have access to read it.`,
        });
        continue;
      }
      if (matches.length > 1) {
        refused.push({
          requested,
          reason: "ambiguous",
          message: `Option copy name "${requested}" matches ${matches.length} copies (${matches.map((m) => m.id).join(", ")}). Name the copy by its lineage id instead.`,
        });
        continue;
      }
      const row = matches[0];
      if (!row) continue;
      if (row.role !== OPTION_COPY_LINEAGE_ROLE) {
        refused.push({
          requested,
          lineageId: row.id,
          name: row.name,
          role: row.role,
          reason: "role_not_option",
          message: `Copy "${row.name}" (${row.id}) has lineage role "${row.role}", not "option". Only copies with role "option" can be read as option copies.`,
        });
        continue;
      }
      if (!row.parent || row.parent.lineageId !== spec.parentLineageId) {
        refused.push({
          requested,
          lineageId: row.id,
          name: row.name,
          role: row.role,
          reason: "wrong_parent",
          message: `Option copy "${row.name}" (${row.id}) was forked from "${row.parent?.lineageId ?? "none"}", not from "${spec.parentLineageId}".`,
        });
        continue;
      }
      if (row.state !== "open" && row.state !== "frozen") {
        refused.push({
          requested,
          lineageId: row.id,
          name: row.name,
          role: row.role,
          reason: "closed",
          message: `Option copy "${row.name}" (${row.id}) is "${row.state}" and cannot be compared.`,
        });
        continue;
      }
      if (row.parent.revision !== spec.baseRevision) {
        refused.push({
          requested,
          lineageId: row.id,
          name: row.name,
          role: row.role,
          reason: "stale_base",
          message: `Option copy "${row.name}" (${row.id}) was forked at revision ${row.parent.revision}, while the current model is at revision ${spec.baseRevision}. Every compared option must share one base revision.`,
        });
        continue;
      }
      if (resolvedIds.has(row.id)) {
        return {
          available: false,
          reason: `Option copy "${row.name}" (${row.id}) is named more than once in reads.optionCopies.`,
        };
      }
      resolvedIds.add(row.id);
      candidates.push({ requested, row });
    }
  }

  const readResults = await Promise.all(
    candidates.map(async ({ requested, row }): Promise<{ readonly ok: true; readonly snapshot: OptionCopySnapshot } | { readonly ok: false; readonly refusal: OptionCopyRefusal }> => {
      const copyModelId = branchModelId(spec.baseModelId, row.id);
      const opened = await use(copyModelId, async (reader) => {
        const head = reader.confirmedModel();
        if (!head || head.modelId !== copyModelId) return null;
        // Re-verify lineage metadata on the copy's own session to guard against concurrent mutation/revocation.
        const copyLineage = await reader.lineageRequest({ type: "lineage_list" });
        if (copyLineage.type !== "lineages") return null;
        const fresh = copyLineage.lineages.find((l) => l.id === row.id);
        if (!fresh) return null;
        if (fresh.role !== OPTION_COPY_LINEAGE_ROLE) {
          return {
            ok: false as const,
            refusal: {
              requested,
              lineageId: fresh.id,
              name: fresh.name,
              role: fresh.role,
              reason: "role_not_option" as const,
              message: `Copy "${fresh.name}" (${fresh.id}) has lineage role "${fresh.role}", not "option".`,
            },
          };
        }
        if (!fresh.parent || fresh.parent.lineageId !== spec.parentLineageId) {
          return {
            ok: false as const,
            refusal: {
              requested,
              lineageId: fresh.id,
              name: fresh.name,
              role: fresh.role,
              reason: "wrong_parent" as const,
              message: `Option copy "${fresh.name}" (${fresh.id}) was forked from "${fresh.parent?.lineageId ?? "none"}", not from "${spec.parentLineageId}".`,
            },
          };
        }
        if (fresh.state !== "open" && fresh.state !== "frozen") {
          return {
            ok: false as const,
            refusal: {
              requested,
              lineageId: fresh.id,
              name: fresh.name,
              role: fresh.role,
              reason: "closed" as const,
              message: `Option copy "${fresh.name}" (${fresh.id}) is "${fresh.state}" and cannot be compared.`,
            },
          };
        }
        const copyState: "open" | "frozen" = fresh.state === "frozen" ? "frozen" : "open";
        if (fresh.parent.revision !== spec.baseRevision) {
          return {
            ok: false as const,
            refusal: {
              requested,
              lineageId: fresh.id,
              name: fresh.name,
              role: fresh.role,
              reason: "stale_base" as const,
              message: `Option copy "${fresh.name}" (${fresh.id}) was forked at revision ${fresh.parent.revision}, while the current model is at revision ${spec.baseRevision}.`,
            },
          };
        }
        if (elementCount(head.elements) > OPTION_COPIES_MAX_SNAPSHOT_ELEMENTS) {
          return {
            ok: false as const,
            refusal: {
              requested,
              lineageId: fresh.id,
              name: fresh.name,
              role: fresh.role,
              reason: "snapshot_limit" as const,
              message: `Option copy "${fresh.name}" (${fresh.id}) exceeds the ${OPTION_COPIES_MAX_SNAPSHOT_ELEMENTS.toLocaleString("en-US")}-element metric snapshot limit.`,
            },
          };
        }
        const headRevision = Number(head.revision);
        const clean = sanitizeModelSnapshot(head, headRevision);
        const snapshot: OptionCopySnapshot = {
          lineageId: fresh.id,
          modelId: copyModelId,
          label: fresh.name,
          lineageRole: OPTION_COPY_LINEAGE_ROLE,
          state: copyState,
          parentModelId: spec.parentModelId,
          parentLineageId: spec.parentLineageId,
          baseRevision: fresh.parent.revision,
          headRevision,
          model: clean,
          changedIds: diffSnapshotIds(baseSnapshot.elements, clean.elements),
        };
        return { ok: true as const, snapshot };
      });
      if (!opened) {
        return {
          ok: false,
          refusal: {
            requested,
            lineageId: row.id,
            name: row.name,
            role: row.role,
            reason: "unavailable",
            message: `Option copy "${row.name}" (${row.id}) could not be opened or read with your current access.`,
          },
        };
      }
      return opened;
    }),
  );

  const copies: OptionCopySnapshot[] = [];
  for (const r of readResults) {
    if (r.ok) copies.push(r.snapshot);
    else refused.push(r.refusal);
  }

  return {
    available: true,
    parentModelId: spec.parentModelId,
    parentLineageId: spec.parentLineageId,
    baseRevision: spec.baseRevision,
    copies,
    refused,
  };
}
