import { elementsOfKind, isLiveElement } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { underlayHostLevelId } from "./space-geometry";
import type { DrawingUnderlay, UnderlaySource } from "./types";

/**
 * Linked drawing revision metadata (`drawingKey`, `revision`, `revisionDate`,
 * `supersedes`) and deterministic, fail-closed latest-revision resolution
 * (`underlays:revision_metadata`).
 *
 * Pure and zero-dependency so commands, scripts, and downstream consumers share
 * one exact ordering and ambiguity rule.
 */
export const UNDERLAYS_REVISION_METADATA_FEATURE = "underlays:revision_metadata";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_REV_RE = /^(?:(?:rev(?:ision)?\.?|r|#)\s*[-_:.]?\s*)?(\d+(?:\.\d+)*)$/i;
const ALPHA_REV_RE = /^(?:(?:rev(?:ision)?\.?)\s*[-_:.]?\s*)?([a-z]{1,2})$/i;

/** Normalize a drawing series key for case- and whitespace-insensitive matching. */
export function normalizeDrawingKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

/** True iff `value` is a real calendar date formatted strictly as `YYYY-MM-DD`. */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export type ParsedRevisionLabel =
  | { readonly family: "numeric"; readonly parts: readonly number[] }
  | { readonly family: "alpha"; readonly rank: number }
  | { readonly family: "iso_date"; readonly date: string };

/**
 * Parse a revision label into a deterministic comparable key when unambiguous.
 * Supports:
 * - Numeric: `"0"`, `"1"`, `"2"`, `"10"`, `"1.2"`, `"Rev 2"`, `"Rev. 10"`, `"R2"`, `"Revision 3"`
 * - Alphabetic (1–2 letters, bijective base-26): `"A"`..`"Z"`, `"AA"`..`"ZZ"`, `"Rev A"`, `"Rev. B"`, `"Revision AA"`
 * - ISO calendar dates: `"2026-03-15"`
 *
 * Returns `null` for free-form or prefixed labels (such as `"Bulletin A"` or
 * `"Addendum 1"`) so callers fail closed as `ambiguous` instead of guessing.
 */
export function parseRevisionLabel(raw: string): ParsedRevisionLabel | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isValidIsoDate(trimmed)) {
    return { family: "iso_date", date: trimmed };
  }
  const numMatch = NUMERIC_REV_RE.exec(trimmed);
  if (numMatch?.[1] !== undefined) {
    const parts = numMatch[1].split(".").map((segment) => Number(segment));
    if (parts.every((n) => Number.isSafeInteger(n) && n >= 0)) {
      return { family: "numeric", parts };
    }
  }
  const alphaMatch = ALPHA_REV_RE.exec(trimmed);
  if (alphaMatch?.[1] !== undefined) {
    const letters = alphaMatch[1].toUpperCase();
    let rank = 0;
    for (let i = 0; i < letters.length; i++) {
      rank = rank * 26 + (letters.charCodeAt(i) - 64);
    }
    return { family: "alpha", rank };
  }
  return null;
}

/**
 * Compare two parsed revision labels from the same family.
 * Returns `-1` (`a < b`), `0` (`a === b`), `1` (`a > b`), or `null` when
 * the two labels belong to different families and cannot be compared.
 */
export function compareParsedRevisionLabels(a: ParsedRevisionLabel, b: ParsedRevisionLabel): -1 | 0 | 1 | null {
  if (a.family !== b.family) return null;
  if (a.family === "iso_date" && b.family === "iso_date") {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  }
  if (a.family === "alpha" && b.family === "alpha") {
    return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
  }
  if (a.family === "numeric" && b.family === "numeric") {
    const len = Math.max(a.parts.length, b.parts.length);
    for (let i = 0; i < len; i++) {
      const av = a.parts[i] ?? 0;
      const bv = b.parts[i] ?? 0;
      if (av !== bv) return av < bv ? -1 : 1;
    }
    return 0;
  }
  return null;
}

export interface UnderlayRevisionEntry {
  readonly id: string;
  readonly name: string;
  readonly format: UnderlaySource["format"];
  readonly page?: number;
  readonly levelId: string | null;
  readonly drawingKey: string | null;
  readonly revision: string | null;
  readonly revisionDate: string | null;
  readonly supersedes: string | null;
  readonly sourceFileDigest?: string;
  readonly hidden: boolean;
}

export type LatestUnderlayOrder =
  | "single"
  | "supersedes"
  | "revision_date"
  | "revision_label"
  | "revision_date_and_label";

export interface LatestUnderlayQuery {
  /** Drawing series key (e.g. `"S-101"`) or the element id of any linked underlay in the series. */
  readonly drawing: string;
  /** Optional file format filter (`"pdf"`, `"dwg"`, `"dxf"`, or `"image"`). */
  readonly format?: UnderlaySource["format"];
  /** Optional host level id filter. */
  readonly levelId?: ElementId;
  /** Include hidden underlays (default `true`, because archived or paired revisions are commonly hidden). */
  readonly includeHidden?: boolean;
}

export interface LatestUnderlayResult {
  readonly status: "found" | "not_found" | "ambiguous";
  readonly drawingKey: string;
  readonly format: UnderlaySource["format"] | null;
  readonly levelId: string | null;
  readonly latest: UnderlayRevisionEntry | null;
  readonly history: readonly UnderlayRevisionEntry[];
  readonly candidates: readonly UnderlayRevisionEntry[];
  readonly orderedBy: LatestUnderlayOrder | null;
  readonly reason: string;
}

function toEntry(u: DrawingUnderlay): UnderlayRevisionEntry {
  return {
    id: u.id,
    name: u.source.name,
    format: u.source.format,
    ...(u.source.page !== undefined ? { page: u.source.page } : {}),
    levelId: underlayHostLevelId(u) ?? null,
    drawingKey: u.source.drawingKey ?? null,
    revision: u.source.revision ?? null,
    revisionDate: u.source.revisionDate ?? null,
    supersedes: u.source.supersedes ?? null,
    ...(u.source.sourceFileDigest !== undefined ? { sourceFileDigest: u.source.sourceFileDigest } : {}),
    hidden: u.hidden === true,
  };
}

/**
 * Validate a proposed `supersedes` edge on `underlayId` against live elements.
 * Returns a plain-language refusal message if invalid, or `null` when valid.
 */
export function supersedesLinkProblem(
  elements: ModelState["elements"],
  underlayId: ElementId,
  supersedesId: ElementId,
  drawingKey: string | undefined,
): { readonly code: "element_not_found" | "invalid_value"; readonly message: string } | null {
  if (supersedesId === underlayId) {
    return { code: "invalid_value", message: `Underlay "${underlayId}" cannot supersede itself.` };
  }
  const target = elements[supersedesId];
  if (!isLiveElement(target) || target.kind !== "drawing_underlay") {
    return { code: "element_not_found", message: `Prior underlay "${supersedesId}" was not found.` };
  }
  if (drawingKey !== undefined && target.source.drawingKey !== undefined) {
    if (normalizeDrawingKey(drawingKey) !== normalizeDrawingKey(target.source.drawingKey)) {
      return {
        code: "invalid_value",
        message: `Cannot supersede "${supersedesId}" (drawing "${target.source.drawingKey}") under different drawingKey "${drawingKey}".`,
      };
    }
  }
  // Walk existing supersedes pointers from target to make sure we never reach underlayId.
  const visited = new Set<string>([underlayId]);
  let cursor: DrawingUnderlay | undefined = target;
  while (cursor) {
    if (visited.has(cursor.id)) {
      return {
        code: "invalid_value",
        message: `Setting supersedes to "${supersedesId}" would create a cycle in the revision chain for "${underlayId}".`,
      };
    }
    visited.add(cursor.id);
    const nextId: ElementId | undefined = cursor.source.supersedes;
    if (!nextId) break;
    const nextEl: BimElement | undefined = elements[nextId];
    cursor = isLiveElement(nextEl) && nextEl.kind === "drawing_underlay" ? nextEl : undefined;
  }
  return null;
}

/**
 * Validate that setting `drawingKey` on `underlayId` does not conflict with any
 * live underlay that directly supersedes `underlayId` or is superseded by it.
 */
export function drawingKeySupersedesConflict(
  elements: ModelState["elements"],
  underlayId: ElementId,
  drawingKey: string | undefined,
  supersedesId: ElementId | undefined,
): string | null {
  if (drawingKey === undefined) return null;
  const norm = normalizeDrawingKey(drawingKey);
  if (supersedesId !== undefined) {
    const prior = elements[supersedesId];
    if (isLiveElement(prior) && prior.kind === "drawing_underlay" && prior.source.drawingKey !== undefined) {
      if (normalizeDrawingKey(prior.source.drawingKey) !== norm) {
        return `Drawing key "${drawingKey}" conflicts with superseded underlay "${prior.id}" ("${prior.source.drawingKey}").`;
      }
    }
  }
  for (const el of elementsOfKind(elements, "drawing_underlay")) {
    if (el.id === underlayId) continue;
    if (el.source.supersedes === underlayId && el.source.drawingKey !== undefined) {
      if (normalizeDrawingKey(el.source.drawingKey) !== norm) {
        return `Drawing key "${drawingKey}" conflicts with newer underlay "${el.id}" ("${el.source.drawingKey}") that supersedes "${underlayId}".`;
      }
    }
  }
  return null;
}

function collectSeries(liveUnderlays: readonly DrawingUnderlay[], drawing: string): {
  readonly members: readonly DrawingUnderlay[];
  readonly drawingKey: string;
} {
  const byId = new Map<string, DrawingUnderlay>();
  const childrenOf = new Map<string, DrawingUnderlay[]>();
  for (const u of liveUnderlays) {
    byId.set(u.id, u);
    const parentId = u.source.supersedes;
    if (parentId) {
      const list = childrenOf.get(parentId);
      if (list) list.push(u);
      else childrenOf.set(parentId, [u]);
    }
  }

  const trimmed = drawing.trim();
  const seed = byId.get(trimmed);
  const initial: DrawingUnderlay[] = [];
  let keyNorm: string | null = null;
  let displayKey = trimmed;

  if (seed) {
    if (seed.source.drawingKey) {
      displayKey = seed.source.drawingKey;
      keyNorm = normalizeDrawingKey(seed.source.drawingKey);
      for (const u of liveUnderlays) {
        if (u.source.drawingKey && normalizeDrawingKey(u.source.drawingKey) === keyNorm) {
          initial.push(u);
        }
      }
    } else {
      initial.push(seed);
    }
  } else {
    keyNorm = normalizeDrawingKey(trimmed);
    for (const u of liveUnderlays) {
      if (u.source.drawingKey && normalizeDrawingKey(u.source.drawingKey) === keyNorm) {
        if (displayKey === trimmed) displayKey = u.source.drawingKey;
        initial.push(u);
      }
    }
  }

  // Expand along live supersedes edges (both directions) while respecting non-conflicting drawingKeys.
  const collected = new Map<string, DrawingUnderlay>();
  const queue = [...initial];
  while (queue.length > 0) {
    const u = queue.shift();
    if (!u || collected.has(u.id)) continue;
    collected.set(u.id, u);
    const canTraverse = (other: DrawingUnderlay) =>
      keyNorm === null || !other.source.drawingKey || normalizeDrawingKey(other.source.drawingKey) === keyNorm;
    if (u.source.supersedes) {
      const prior = byId.get(u.source.supersedes);
      if (prior && !collected.has(prior.id) && canTraverse(prior)) queue.push(prior);
    }
    for (const child of childrenOf.get(u.id) ?? []) {
      if (!collected.has(child.id) && canTraverse(child)) queue.push(child);
    }
  }

  const members = [...collected.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (keyNorm === null) {
    const firstKeyed = members.find((u) => u.source.drawingKey);
    if (firstKeyed?.source.drawingKey) displayKey = firstKeyed.source.drawingKey;
  }
  return { members, drawingKey: displayKey };
}

function findSupersedesCycle(candidates: readonly DrawingUnderlay[]): readonly DrawingUnderlay[] | null {
  const byId = new Map(candidates.map((u) => [u.id, u]));
  const state = new Map<string, "visiting" | "done">();
  const stack: DrawingUnderlay[] = [];

  for (const start of candidates) {
    if (state.get(start.id) === "done") continue;
    let cur: DrawingUnderlay | undefined = start;
    stack.length = 0;
    while (cur) {
      const st = state.get(cur.id);
      if (st === "visiting") {
        const curId = cur.id;
        const idx = stack.findIndex((item) => item.id === curId);
        return idx >= 0 ? stack.slice(idx) : [cur];
      }
      if (st === "done") break;
      state.set(cur.id, "visiting");
      stack.push(cur);
      const nextId = cur.source.supersedes;
      if (!nextId) break;
      if (nextId === cur.id) return [cur];
      cur = byId.get(nextId);
    }
    for (const item of stack) state.set(item.id, "done");
  }
  return null;
}

function validDateOf(u: DrawingUnderlay): string | null {
  const d = u.source.revisionDate;
  return d !== undefined && isValidIsoDate(d) ? d : null;
}

function compareFallbackOrder(a: DrawingUnderlay, b: DrawingUnderlay): number {
  const da = validDateOf(a);
  const db = validDateOf(b);
  if (da && db && da !== db) return da < db ? -1 : 1;
  const la = a.source.revision ? parseRevisionLabel(a.source.revision) : null;
  const lb = b.source.revision ? parseRevisionLabel(b.source.revision) : null;
  if (la && lb) {
    const cmp = compareParsedRevisionLabels(la, lb);
    if (cmp !== null && cmp !== 0) return cmp;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Topological order (oldest -> newest) for an acyclic supersedes DAG. */
function topoHistory(candidates: readonly DrawingUnderlay[]): readonly DrawingUnderlay[] {
  const byId = new Map(candidates.map((u) => [u.id, u]));
  const inDegree = new Map<string, number>();
  const children = new Map<string, DrawingUnderlay[]>();
  for (const u of candidates) {
    inDegree.set(u.id, 0);
    children.set(u.id, []);
  }
  for (const u of candidates) {
    const priorId = u.source.supersedes;
    if (priorId && byId.has(priorId)) {
      inDegree.set(u.id, (inDegree.get(u.id) ?? 0) + 1);
      children.get(priorId)?.push(u);
    }
  }
  const ready = candidates.filter((u) => (inDegree.get(u.id) ?? 0) === 0).sort(compareFallbackOrder);
  const out: DrawingUnderlay[] = [];
  while (ready.length > 0) {
    const u = ready.shift();
    if (!u) break;
    out.push(u);
    for (const child of children.get(u.id) ?? []) {
      const nextDeg = (inDegree.get(child.id) ?? 0) - 1;
      inDegree.set(child.id, nextDeg);
      if (nextDeg === 0) {
        ready.push(child);
        ready.sort(compareFallbackOrder);
      }
    }
  }
  return out;
}

function formatList(items: readonly DrawingUnderlay[]): string {
  return items.map((u) => `${u.id} (${u.source.format}${u.source.revision ? `, rev ${u.source.revision}` : ""}${u.source.revisionDate ? `, ${u.source.revisionDate}` : ""})`).join(", ");
}

/**
 * Resolve the latest linked drawing revision for a drawing series key or
 * underlay element id, failing closed (`status: "ambiguous"`) whenever
 * competing heads, cycles, contradictions, or incomparable labels exist.
 * Read-only.
 */
export function resolveLatestUnderlay(
  model: Pick<ModelState, "elements">,
  query: LatestUnderlayQuery,
): LatestUnderlayResult {
  const trimmed = query.drawing.trim();
  const format = query.format ?? null;
  const levelId = query.levelId ? asElementId(query.levelId) : null;
  const includeHidden = query.includeHidden !== false;

  if (!trimmed) {
    return {
      status: "not_found",
      drawingKey: "",
      format,
      levelId,
      latest: null,
      history: [],
      candidates: [],
      orderedBy: null,
      reason: "Provide a drawing key or linked underlay id.",
    };
  }

  const liveUnderlays = elementsOfKind(model.elements, "drawing_underlay");

  const series = collectSeries(liveUnderlays, trimmed);
  const filtered = series.members.filter((u) => {
    if (format !== null && u.source.format !== format) return false;
    if (levelId !== null && underlayHostLevelId(u) !== levelId) return false;
    if (!includeHidden && u.hidden === true) return false;
    return true;
  });

  if (filtered.length === 0) {
    const scopeNotes = [
      format ? `format "${format}"` : null,
      levelId ? `level "${levelId}"` : null,
      !includeHidden ? "visible only" : null,
    ].filter((s): s is string => s !== null);
    return {
      status: "not_found",
      drawingKey: series.drawingKey,
      format,
      levelId,
      latest: null,
      history: [],
      candidates: [],
      orderedBy: null,
      reason: scopeNotes.length > 0
        ? `No linked drawing found for "${trimmed}" (${scopeNotes.join(", ")}).`
        : `No linked drawing found for "${trimmed}".`,
    };
  }

  // 1. Detect any cycle in supersedes pointers within the matched set.
  const cycle = findSupersedesCycle(filtered);
  if (cycle) {
    const entries = filtered.map(toEntry);
    const cycleEntries = cycle.map(toEntry);
    return {
      status: "ambiguous",
      drawingKey: series.drawingKey,
      format,
      levelId,
      latest: null,
      history: entries,
      candidates: cycleEntries,
      orderedBy: null,
      reason: `Revision supersedes chain for "${series.drawingKey}" contains a cycle (${cycle.map((u) => u.id).join(" -> ")}). Fix the supersedes links before selecting a latest revision.`,
    };
  }

  if (filtered.length === 1) {
    const [singleUnderlay] = filtered;
    if (singleUnderlay) {
      const only = toEntry(singleUnderlay);
      return {
        status: "found",
        drawingKey: series.drawingKey,
        format,
        levelId,
        latest: only,
        history: [only],
        candidates: [only],
        orderedBy: "single",
        reason: `Single linked revision "${only.id}" for "${series.drawingKey}".`,
      };
    }
  }

  // 2. Follow explicit supersedes chains first.
  const byId = new Map(filtered.map((u) => [u.id, u]));
  const supersededIds = new Set<string>();
  for (const u of filtered) {
    if (u.source.supersedes && byId.has(u.source.supersedes)) {
      supersededIds.add(u.source.supersedes);
    }
  }
  const heads = filtered.filter((u) => !supersededIds.has(u.id));

  if (supersededIds.size > 0) {
    if (heads.length === 1) {
      const [head] = heads;
      if (head) {
        const ordered = topoHistory(filtered).map(toEntry);
        const latest = toEntry(head);
        return {
          status: "found",
          drawingKey: series.drawingKey,
          format,
          levelId,
          latest,
          history: ordered,
          candidates: [latest],
          orderedBy: "supersedes",
          reason: `Resolved latest revision "${latest.id}" for "${series.drawingKey}" via supersedes chain (${ordered.length} revisions).`,
        };
      }
    }
    const ordered = topoHistory(filtered).map(toEntry);
    const headEntries = heads.map(toEntry);
    const headFormats = [...new Set(heads.map((u) => u.source.format))].sort();
    const formatHint = format === null && headFormats.length > 1
      ? ` Multiple formats present (${headFormats.join(", ")}); pass format to narrow the query.`
      : "";
    return {
      status: "ambiguous",
      drawingKey: series.drawingKey,
      format,
      levelId,
      latest: null,
      history: ordered,
      candidates: headEntries,
      orderedBy: null,
      reason: `Competing latest revision heads for "${series.drawingKey}": ${formatList(heads)}.${formatHint}`,
    };
  }

  // 3. No supersedes edges within the matched set: fall back to revisionDate and deterministic revision-label ordering, strictly fail-closed.
  const dates = filtered.map((u) => validDateOf(u));
  const allDated = dates.every((d): d is string => d !== null);
  const parsedLabels = filtered.map((u) => (u.source.revision !== undefined ? parseRevisionLabel(u.source.revision) : null));
  const firstFamily = parsedLabels[0]?.family ?? null;
  const allLabelsComparable =
    firstFamily !== null && parsedLabels.every((p): p is ParsedRevisionLabel => p !== null && p.family === firstFamily);

  // Check for contradictions between revisionDate and comparable revision labels whenever both exist on a pair.
  if (allLabelsComparable) {
    for (let i = 0; i < filtered.length; i++) {
      const ui = filtered[i];
      const di = dates[i];
      const li = parsedLabels[i];
      if (!ui || !di || !li) continue;
      for (let j = i + 1; j < filtered.length; j++) {
        const uj = filtered[j];
        const dj = dates[j];
        const lj = parsedLabels[j];
        if (!uj || !dj || !lj || di === dj) continue;
        const labelCmp = compareParsedRevisionLabels(li, lj);
        const dateCmp = di < dj ? -1 : 1;
        if (labelCmp !== null && labelCmp !== 0 && labelCmp !== dateCmp) {
          const entries = filtered.map(toEntry);
          return {
            status: "ambiguous",
            drawingKey: series.drawingKey,
            format,
            levelId,
            latest: null,
            history: entries,
            candidates: entries,
            orderedBy: null,
            reason: `Conflicting revisionDate and revision label order for "${series.drawingKey}" between ${ui.id} (${ui.source.revision}, ${di}) and ${uj.id} (${uj.source.revision}, ${dj}). Link them with supersedes to establish precedence.`,
          };
        }
      }
    }
  }

  // 3a. Every candidate has a valid ISO revisionDate.
  if (allDated) {
    const datedPairs: { readonly u: DrawingUnderlay; readonly date: string; readonly label: ParsedRevisionLabel | null }[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const u = filtered[i];
      const date = dates[i];
      if (u && date) datedPairs.push({ u, date, label: parsedLabels[i] ?? null });
    }
    const [firstDated] = datedPairs;
    if (firstDated) {
      const maxDate = datedPairs.reduce((best, cur) => (cur.date > best ? cur.date : best), firstDated.date);
      const topByDate = datedPairs.filter((p) => p.date === maxDate);

      if (topByDate.length === 1 && topByDate[0]) {
        const sorted = [...datedPairs]
          .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : compareFallbackOrder(a.u, b.u)))
          .map((p) => toEntry(p.u));
        const latest = toEntry(topByDate[0].u);
        return {
          status: "found",
          drawingKey: series.drawingKey,
          format,
          levelId,
          latest,
          history: sorted,
          candidates: [latest],
          orderedBy: "revision_date",
          reason: `Resolved latest revision "${latest.id}" for "${series.drawingKey}" by revisionDate ${maxDate}.`,
        };
      }

      // Multiple revisions share the latest date: break the tie only if all tied heads have mutually comparable labels with a unique maximum.
      const [firstTop] = topByDate;
      const topFamily = firstTop?.label?.family ?? null;
      const topComparable =
        topFamily !== null && topByDate.every((p) => p.label !== null && p.label.family === topFamily);
      if (topComparable && firstTop && firstTop.label) {
        let best = firstTop;
        let bestLabel = firstTop.label;
        let winners = [best];
        for (const cur of topByDate.slice(1)) {
          if (!cur.label) continue;
          const cmp = compareParsedRevisionLabels(cur.label, bestLabel);
          if (cmp === 1) {
            best = cur;
            bestLabel = cur.label;
            winners = [cur];
          } else if (cmp === 0) {
            winners.push(cur);
          }
        }
        if (winners.length === 1 && winners[0]) {
          const sorted = [...datedPairs]
            .sort((a, b) => {
              if (a.date !== b.date) return a.date < b.date ? -1 : 1;
              if (a.label && b.label) {
                const cmp = compareParsedRevisionLabels(a.label, b.label);
                if (cmp !== null && cmp !== 0) return cmp;
              }
              return a.u.id < b.u.id ? -1 : a.u.id > b.u.id ? 1 : 0;
            })
            .map((p) => toEntry(p.u));
          const latest = toEntry(winners[0].u);
          return {
            status: "found",
            drawingKey: series.drawingKey,
            format,
            levelId,
            latest,
            history: sorted,
            candidates: [latest],
            orderedBy: "revision_date_and_label",
            reason: `Resolved latest revision "${latest.id}" for "${series.drawingKey}" by revisionDate ${maxDate} and revision "${latest.revision}".`,
          };
        }
      }

      const headFormats = [...new Set(topByDate.map((p) => p.u.source.format))].sort();
      const formatHint = format === null && headFormats.length > 1
        ? ` Multiple formats present (${headFormats.join(", ")}); pass format to narrow the query.`
        : "";
      return {
        status: "ambiguous",
        drawingKey: series.drawingKey,
        format,
        levelId,
        latest: null,
        history: filtered.map(toEntry),
        candidates: topByDate.map((p) => toEntry(p.u)),
        orderedBy: null,
        reason: `Multiple revisions of "${series.drawingKey}" share the latest revisionDate ${maxDate} without a deterministic winner: ${formatList(topByDate.map((p) => p.u))}.${formatHint}`,
      };
    }
  }

  // 3b. Every candidate has a mutually comparable deterministic revision label.
  if (allLabelsComparable) {
    const labelPairs: { readonly u: DrawingUnderlay; readonly label: ParsedRevisionLabel; readonly date: string | null }[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const u = filtered[i];
      const label = parsedLabels[i];
      if (u && label) labelPairs.push({ u, label, date: dates[i] ?? null });
    }
    const [firstLabel] = labelPairs;
    if (firstLabel) {
      let best = firstLabel;
      let winners = [best];
      for (const cur of labelPairs.slice(1)) {
        const cmp = compareParsedRevisionLabels(cur.label, best.label);
        if (cmp === 1) {
          best = cur;
          winners = [cur];
        } else if (cmp === 0) {
          winners.push(cur);
        }
      }
      if (winners.length === 1 && winners[0]) {
        const sorted = [...labelPairs]
          .sort((a, b) => {
            const cmp = compareParsedRevisionLabels(a.label, b.label);
            if (cmp !== null && cmp !== 0) return cmp;
            return compareFallbackOrder(a.u, b.u);
          })
          .map((p) => toEntry(p.u));
        const latest = toEntry(winners[0].u);
        return {
          status: "found",
          drawingKey: series.drawingKey,
          format,
          levelId,
          latest,
          history: sorted,
          candidates: [latest],
          orderedBy: "revision_label",
          reason: `Resolved latest revision "${latest.id}" for "${series.drawingKey}" by revision label "${latest.revision}".`,
        };
      }

      // Tied top revision labels: break tie only if all tied heads have valid revisionDate with a unique maximum.
      const datedWinners = winners.filter((w): w is { u: DrawingUnderlay; label: ParsedRevisionLabel; date: string } => w.date !== null);
      if (datedWinners.length === winners.length && datedWinners[0]) {
        const maxDate = datedWinners.reduce((acc, cur) => (cur.date > acc ? cur.date : acc), datedWinners[0].date);
        const dateWinners = datedWinners.filter((w) => w.date === maxDate);
        if (dateWinners.length === 1 && dateWinners[0]) {
          const sorted = [...labelPairs]
            .sort((a, b) => {
              const cmp = compareParsedRevisionLabels(a.label, b.label);
              if (cmp !== null && cmp !== 0) return cmp;
              return compareFallbackOrder(a.u, b.u);
            })
            .map((p) => toEntry(p.u));
          const latest = toEntry(dateWinners[0].u);
          return {
            status: "found",
            drawingKey: series.drawingKey,
            format,
            levelId,
            latest,
            history: sorted,
            candidates: [latest],
            orderedBy: "revision_date_and_label",
            reason: `Resolved latest revision "${latest.id}" for "${series.drawingKey}" by revision label "${latest.revision}" and revisionDate ${maxDate}.`,
          };
        }
      }

      const headFormats = [...new Set(winners.map((p) => p.u.source.format))].sort();
      const formatHint = format === null && headFormats.length > 1
        ? ` Multiple formats present (${headFormats.join(", ")}); pass format to narrow the query.`
        : "";
      return {
        status: "ambiguous",
        drawingKey: series.drawingKey,
        format,
        levelId,
        latest: null,
        history: filtered.map(toEntry),
        candidates: winners.map((p) => toEntry(p.u)),
        orderedBy: null,
        reason: `Multiple revisions of "${series.drawingKey}" tie on the latest revision label: ${formatList(winners.map((p) => p.u))}.${formatHint}`,
      };
    }
  }

  // 3c. Incomparable or incomplete metadata: fail closed honestly.
  const allFormats = [...new Set(filtered.map((u) => u.source.format))].sort();
  const formatHint = format === null && allFormats.length > 1
    ? ` Multiple formats present (${allFormats.join(", ")}); pass format to narrow the query.`
    : "";
  return {
    status: "ambiguous",
    drawingKey: series.drawingKey,
    format,
    levelId,
    latest: null,
    history: filtered.map(toEntry),
    candidates: filtered.map(toEntry),
    orderedBy: null,
    reason: `Cannot unambiguously order revisions of "${series.drawingKey}" (${formatList(filtered)}). Add supersedes links, ISO revisionDate values, or comparable revision labels.${formatHint}`,
  };
}
