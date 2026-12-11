/**
 * Three-way merge of a branch into Main (round 8 step 8b, lane M).
 *
 * Inputs are the element records at the branch's base revision, on Main's
 * head and on the branch's head, for the ids each side changed since the base
 * (the model server reads them with `state_at` / `changed_between`). Only the
 * changed set is touched: never a model scan.
 *
 * - Changed on the branch only: the branch's record is written to Main.
 * - Changed on both the same way: already on Main, nothing to do.
 * - Changed on both differently: a conflict, listed in words, resolved on the
 *   branch before merging.
 *
 * A landed part is an ordinary revision on Main: never a change order, never
 * a cost.
 */
import { canonicalJson } from "../canonical";
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { finish, withReportingSettings, type ExecuteResult } from "../command-core";
import { TrackedReader } from "../model";
import { mergedPhaseOrderProblem } from "../organization/phase-order";
import { currentSchemaVersion, schemaSteps, schemaVersionOf } from "../schema-version/registry";
import { draftElements } from "../store";
import { treeNetwork } from "../tree-network";
import { readModelSettings, type BimElement, type Connection, type ConnectorRef, type ElementId, type ModelSettings, type ModelState } from "../types";
import type { ElementCoverage } from "../responsibility/types";
import { MODEL_SETTINGS_MERGE_ID, type ConnectionChanges, type ElementAt, type MergeConflict, type MergeConflictKind, type MergeFieldConflict, type MergePart, type MergeResolution, type MergeWrite, type SettingsMergeResult, type ThreeWayMerge } from "./merge-types";

const IGNORED_MERGE_KEYS = new Set(["version", "authoredRev"]);

/**
 * Top-level keys written by registered derived tree totals (`recomputeDerived`).
 * Because derived totals are always recomputed from authored values on commit,
 * concurrent edits to disjoint leaves on the same shared upstream trunk or source
 * must not falsely conflict on these fields.
 */
function derivedTotalKeysOf(el: BimElement): ReadonlySet<string> {
  const keys = new Set<string>();
  const rec = el as unknown as Record<string, unknown>;
  for (const total of treeNetwork().totals) {
    const stored = total.stored(el);
    if (stored === undefined) continue;
    const probe = total.withTotal(el, stored + 1) as unknown as Record<string, unknown>;
    for (const key of Object.keys(probe)) {
      if (probe[key] !== rec[key]) keys.add(key);
    }
  }
  return keys;
}

/**
 * Topological / graph-coupling fields whose concurrent edits on the same element
 * can violate cross-element invariants (such as closing a directed loop across
 * service links or breaking host/connector backlinks). When BOTH sides modify
 * graph-coupling fields on the same element differently, never auto-merge silently.
 * When only ONE side changes graph-coupling fields and the other side edits
 * unrelated non-graph fields (e.g. `constructionStageId`, `classification`,
 * `values`), let field-level 3-way merge combine them cleanly.
 */
const GRAPH_COUPLING_MERGE_KEYS = new Set([
  "feeds",
  "served",
  "servedBy",
  "source",
  "members",
  "host",
  "hostId",
  "connectors",
  "ports",
  "connections",
  "parentId",
  "endpoints",
]);

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

function collectGraphCouplingConflictFields(
  baseObj: Record<string, unknown>,
  oursObj: Record<string, unknown>,
  theirsObj: Record<string, unknown>,
): MergeFieldConflict[] {
  let oursChanged = false;
  let theirsChanged = false;
  const touched: MergeFieldConflict[] = [];
  for (const key of GRAPH_COUPLING_MERGE_KEYS) {
    const bv = key in baseObj ? baseObj[key] : undefined;
    const ov = key in oursObj ? oursObj[key] : undefined;
    const tv = key in theirsObj ? theirsObj[key] : undefined;
    const oChanged = !sameValue(bv, ov);
    const tChanged = !sameValue(bv, tv);
    if (oChanged) oursChanged = true;
    if (tChanged) theirsChanged = true;
    if (oChanged || tChanged) {
      touched.push({ path: key, base: bv ?? null, ours: ov ?? null, theirs: tv ?? null });
    }
  }
  if (!oursChanged || !theirsChanged) return [];
  if (touched.every((f) => sameValue(f.ours, f.theirs))) return [];
  return touched;
}

/**
 * Recursive field-level 3-way merge over plain objects (e.g. `element`, `element.values`, `element.props`).
 * Disjoint edits merge cleanly; conflicting edits on the same leaf path are collected into `conflicts`.
 */
function mergeObjectThreeWay(
  baseObj: Record<string, unknown>,
  oursObj: Record<string, unknown>,
  theirsObj: Record<string, unknown>,
  prefix: string,
  conflicts: MergeFieldConflict[],
  skipIgnoredTopLevel: boolean,
  derivedKeys?: ReadonlySet<string>,
): Record<string, unknown> {
  const keys = new Set<string>([...Object.keys(baseObj), ...Object.keys(oursObj), ...Object.keys(theirsObj)]);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (skipIgnoredTopLevel && (IGNORED_MERGE_KEYS.has(key) || derivedKeys?.has(key))) {
      if (key in oursObj) out[key] = oursObj[key];
      continue;
    }
    const bHas = key in baseObj;
    const oHas = key in oursObj;
    const tHas = key in theirsObj;
    const bv = bHas ? baseObj[key] : undefined;
    const ov = oHas ? oursObj[key] : undefined;
    const tv = tHas ? theirsObj[key] : undefined;
    const path = prefix ? `${prefix}.${key}` : key;

    const oursChanged = !sameValue(bv, ov);
    const theirsChanged = !sameValue(bv, tv);

    if (!theirsChanged) {
      if (oHas) out[key] = ov;
      continue;
    }
    if (!oursChanged) {
      if (tHas) out[key] = tv;
      continue;
    }
    if (sameValue(ov, tv)) {
      if (oHas) out[key] = ov;
      continue;
    }
    // Both sides changed this key differently — recurse into nested plain maps (`values`, `props`, `fields`)
    if (isPlainRecord(bv) && isPlainRecord(ov) && isPlainRecord(tv) && (key === "values" || key === "props" || key === "fields" || key === "typeValues")) {
      out[key] = mergeObjectThreeWay(bv, ov, tv, path, conflicts, false);
      continue;
    }
    conflicts.push({ path, base: bv ?? null, ours: ov ?? null, theirs: tv ?? null });
    if (oHas) out[key] = ov;
  }
  return out;
}

function setFieldAtPath(obj: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".");
  if (parts.length === 1) {
    const next = { ...obj };
    if (value === undefined) delete next[parts[0]!];
    else next[parts[0]!] = value;
    return next;
  }
  const [head, ...rest] = parts;
  const child = isPlainRecord(obj[head!]) ? (obj[head!] as Record<string, unknown>) : {};
  return { ...obj, [head!]: setFieldAtPath(child, rest.join("."), value) };
}

function getFieldAtPath(obj: Record<string, unknown> | null, path: string): unknown {
  if (!obj) return undefined;
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!isPlainRecord(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function conflictKindOf(base: BimElement | null, main: BimElement | null, branch: BimElement | null): MergeConflictKind {
  if (main === null && base !== null) return "deleted_on_main";
  if (branch === null && base !== null) return "deleted_on_branch";
  if (base === null) return "both_added";
  return "both_modified";
}

/**
 * Upgrade one record in-memory through its pure per-record schema steps so
 * three-way merge compares semantic content rather than quiet on-edit schema
 * representation differences (e.g. flat legacy field vs lifted parameter value).
 */
function normalizeSchemaForMerge(el: BimElement | null): BimElement | null {
  if (el === null) return null;
  const chain = schemaSteps(el.kind);
  if (chain.length === 0) return el;
  const current = currentSchemaVersion(el.kind);
  let record = el;
  let version = schemaVersionOf(record);
  while (version < current) {
    const step = chain.find((s) => s.from === version);
    if (!step || !step.upgrade) break;
    record = Object.assign({}, step.upgrade(record), { schemaVersion: step.to });
    version = step.to;
  }
  return record;
}

/** A record's content without the per-side bookkeeping (version counters, authored-revision stamps, or quiet schema representation differences). */
function content(el: BimElement | null): string {
  const norm = normalizeSchemaForMerge(el);
  if (norm === null) return "null";
  const { version: _v, authoredRev: _a, ...rest } = norm;
  return canonicalJson(rest);
}

function textField(el: BimElement | null, key: "mark" | "name" | "label"): string | null {
  if (el === null || !(key in el)) return null;
  const value: unknown = Reflect.get(el, key);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** What people call an element in a conflict: its mark, name or label, else its kind and id. */
export function mergeElementName(el: BimElement | null, id: ElementId): string {
  const named = textField(el, "mark") ?? textField(el, "name") ?? textField(el, "label");
  if (named) return named;
  return el ? `${el.kind.replace(/_/g, " ")} ${id}` : id;
}

function conflictWords(id: ElementId, base: BimElement | null, main: BimElement | null, branch: BimElement | null): string {
  const name = mergeElementName(branch ?? main ?? base, id);
  if (main === null && base !== null) return `${name} was removed on Main after this branch started, but this branch changed it. Remove it on the branch too, or put it back on Main, then propose again.`;
  if (branch === null && base !== null) return `This branch removes ${name}, but Main changed it since the branch started. Keep it on the branch, or remove it on Main, then propose again.`;
  if (base === null) return `Main and this branch both added ${name}, differently. Make them match on the branch, then propose again.`;
  return `Main and this branch both changed ${name}, differently. Make the branch match Main or redo the change on the branch, then propose again.`;
}

function endKey(ref: ConnectorRef): string {
  return `${ref.elementId}|${ref.end}`;
}

function sameEnds(x: Connection, y: Connection): boolean {
  const a = [endKey(x.a), endKey(x.b)].sort().join("~");
  const b = [endKey(y.a), endKey(y.b)].sort().join("~");
  return a === b;
}

function mergeConnections(
  base: ElementAt,
  main: ElementAt,
  onBranch: ConnectionChanges,
  onMain: ConnectionChanges,
  conflicts: MergeConflict[],
): { add: Connection[]; remove: Connection[] } {
  const mainAddedByEnd = new Map<string, Connection>();
  for (const c of onMain.added) {
    mainAddedByEnd.set(endKey(c.a), c);
    mainAddedByEnd.set(endKey(c.b), c);
  }
  const mainRemoved = new Set(onMain.removed.map((c) => c.id));
  const add: Connection[] = [];
  for (const c of onBranch.added) {
    if (onMain.added.some((m) => m.id === c.id || sameEnds(m, c))) continue;
    const gone = [c.a.elementId, c.b.elementId].find((id) => main(id) === null && base(id) !== null);
    if (gone) {
      conflicts.push({ elementId: gone, kind: "connection", words: `This branch connects to ${mergeElementName(base(gone), gone)}, which was removed on Main since. Reconnect on the branch, then propose again.` });
      continue;
    }
    const clash = [c.a, c.b].map((end) => mainAddedByEnd.get(endKey(end))).find((m) => m !== undefined && !sameEnds(m, c));
    if (clash) {
      const id = c.a.elementId;
      conflicts.push({ elementId: id, kind: "connection", words: `Main and this branch both connected ${mergeElementName(main(id), id)} at the same place, to different things. Make the branch match Main, then propose again.` });
      continue;
    }
    add.push(c);
  }
  const remove = onBranch.removed.filter((c) => !mainRemoved.has(c.id));
  return { add, remove };
}

/**
 * The three-way merge for the changed sets. `connections`: what each side
 * made and cut since the base (from the changesets); absent, connections are
 * not merged.
 */
export function threeWayMerge(
  base: ElementAt,
  main: ElementAt,
  branch: ElementAt,
  changedOnBranch: readonly ElementId[],
  changedOnMain: ReadonlySet<ElementId> | readonly ElementId[],
  connections?: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges },
): ThreeWayMerge {
  const mainSet: ReadonlySet<ElementId> = changedOnMain instanceof Set ? changedOnMain : new Set(changedOnMain);
  const writes: MergeWrite[] = [];
  const alreadyOnMain: ElementId[] = [];
  const autoMerged: ElementId[] = [];
  const conflicts: MergeConflict[] = [];
  const seen = new Set<ElementId>();
  for (const id of changedOnBranch) {
    if (seen.has(id)) continue;
    seen.add(id);
    const theirs = branch(id);
    const baseEl = base(id);
    if (content(baseEl) === content(theirs)) {
      // Branch edited and later reverted this element back to its base state:
      // net no-op on the branch, so keep Main's state without conflict.
      alreadyOnMain.push(id);
      continue;
    }
    if (!mainSet.has(id)) {
      writes.push({ elementId: id, record: theirs });
      continue;
    }
    const ours = main(id);
    if (content(baseEl) === content(ours)) {
      // Main edited and later reverted this element back to its base state:
      // net no-op on Main, so take the branch's change without conflict.
      writes.push({ elementId: id, record: theirs });
      continue;
    }
    if (content(ours) === content(theirs)) {
      alreadyOnMain.push(id);
      continue;
    }
    const kind = conflictKindOf(baseEl, ours, theirs);
    if (baseEl !== null && ours !== null && theirs !== null && baseEl.kind === ours.kind && baseEl.kind === theirs.kind) {
      const sameSchema = schemaVersionOf(baseEl) === schemaVersionOf(ours) && schemaVersionOf(ours) === schemaVersionOf(theirs);
      const cmpBase = sameSchema ? baseEl : (normalizeSchemaForMerge(baseEl) ?? baseEl);
      const cmpOurs = sameSchema ? ours : (normalizeSchemaForMerge(ours) ?? ours);
      const cmpTheirs = sameSchema ? theirs : (normalizeSchemaForMerge(theirs) ?? theirs);
      const baseRec = cmpBase as unknown as Record<string, unknown>;
      const oursRec = cmpOurs as unknown as Record<string, unknown>;
      const theirsRec = cmpTheirs as unknown as Record<string, unknown>;
      const graphFields = collectGraphCouplingConflictFields(baseRec, oursRec, theirsRec);
      if (graphFields.length > 0) {
        conflicts.push({
          elementId: id,
          kind,
          fields: graphFields,
          words: conflictWords(id, baseEl, ours, theirs),
        });
        continue;
      }
      const fieldConflicts: MergeFieldConflict[] = [];
      const derivedKeys = derivedTotalKeysOf(ours);
      const mergedRecord = mergeObjectThreeWay(
        baseRec,
        oursRec,
        theirsRec,
        "",
        fieldConflicts,
        true,
        derivedKeys,
      ) as unknown as BimElement;
      if (fieldConflicts.length === 0) {
        if (content(mergedRecord) === content(ours)) {
          alreadyOnMain.push(id);
          continue;
        }
        autoMerged.push(id);
        writes.push({ elementId: id, record: mergedRecord });
        continue;
      }
      conflicts.push({
        elementId: id,
        kind,
        fields: fieldConflicts,
        words: conflictWords(id, baseEl, ours, theirs),
      });
      continue;
    }
    conflicts.push({ elementId: id, kind, words: conflictWords(id, baseEl, ours, theirs) });
  }
  const merged = connections ? mergeConnections(base, main, connections.branch, connections.main, conflicts) : { add: [], remove: [] };
  return {
    writes,
    addConnections: merged.add,
    removeConnections: merged.remove,
    alreadyOnMain,
    ...(autoMerged.length > 0 ? { autoMerged } : {}),
    conflicts,
  };
}

/**
 * Resolves conflicts from `threeWayMerge` using explicit per-element or per-field
 * resolutions supplied by a person or AI agent (`choose: "ours" | "theirs" | "custom"`).
 * Any conflict not covered by `resolutions` remains in `conflicts`.
 */
export function resolveThreeWayMerge(
  base: ElementAt,
  main: ElementAt,
  branch: ElementAt,
  changedOnBranch: readonly ElementId[],
  changedOnMain: ReadonlySet<ElementId> | readonly ElementId[],
  resolutions: readonly MergeResolution[],
  connections?: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges },
): ThreeWayMerge {
  const initial = threeWayMerge(base, main, branch, changedOnBranch, changedOnMain, connections);
  if (resolutions.length === 0 || initial.conflicts.length === 0) return initial;

  const byElement = new Map<ElementId, MergeResolution[]>();
  for (const r of resolutions) {
    const list = byElement.get(r.elementId) ?? [];
    list.push(r);
    byElement.set(r.elementId, list);
  }

  const writes: MergeWrite[] = [...initial.writes];
  const alreadyOnMain: ElementId[] = [...initial.alreadyOnMain];
  const autoMerged: ElementId[] = [...(initial.autoMerged ?? [])];
  const remainingConflicts: MergeConflict[] = [];

  for (const conflict of initial.conflicts) {
    const resList = byElement.get(conflict.elementId);
    if (!resList || resList.length === 0 || conflict.kind === "connection") {
      remainingConflicts.push(conflict);
      continue;
    }
    const baseEl = base(conflict.elementId);
    const ours = main(conflict.elementId);
    const theirs = branch(conflict.elementId);

    const whole = resList.find((r) => !r.field);
    if (whole) {
      if (whole.choose === "ours") {
        alreadyOnMain.push(conflict.elementId);
      } else if (whole.choose === "theirs") {
        writes.push({ elementId: conflict.elementId, record: theirs });
      } else if (whole.choose === "custom") {
        writes.push({ elementId: conflict.elementId, record: (whole.value ?? null) as BimElement | null });
      }
      continue;
    }

    if (baseEl && ours && theirs && conflict.fields && conflict.fields.length > 0) {
      const dummy: MergeFieldConflict[] = [];
      let merged = mergeObjectThreeWay(
        baseEl as unknown as Record<string, unknown>,
        ours as unknown as Record<string, unknown>,
        theirs as unknown as Record<string, unknown>,
        "",
        dummy,
        true,
      );
      const unresolvedFields: MergeFieldConflict[] = [];
      for (const fc of conflict.fields) {
        const match = resList.find((r) => r.field === fc.path);
        if (!match) {
          unresolvedFields.push(fc);
          continue;
        }
        const chosen =
          match.choose === "ours"
            ? getFieldAtPath(ours as unknown as Record<string, unknown>, fc.path)
            : match.choose === "theirs"
              ? getFieldAtPath(theirs as unknown as Record<string, unknown>, fc.path)
              : match.value;
        merged = setFieldAtPath(merged, fc.path, chosen);
      }
      if (unresolvedFields.length === 0) {
        autoMerged.push(conflict.elementId);
        writes.push({ elementId: conflict.elementId, record: merged as unknown as BimElement });
      } else {
        remainingConflicts.push({ ...conflict, fields: unresolvedFields });
      }
      continue;
    }

    remainingConflicts.push(conflict);
  }

  return {
    writes,
    addConnections: initial.addConnections,
    removeConnections: initial.removeConnections,
    alreadyOnMain,
    ...(autoMerged.length > 0 ? { autoMerged } : {}),
    conflicts: remainingConflicts,
  };
}

/**
 * Split the branch's changes into parts: elements of one discipline that need
 * the same approvals. `coverage` comes from `coveringResponsibilities` over
 * the changed records (each element's branch record, or its base record when
 * the branch removed it). Conflicting elements stay in their part so it waits.
 */
export function mergeParts(coverage: readonly ElementCoverage[]): MergePart[] {
  const byKey = new Map<string, { discipline: string; responsibilityIds: string[]; elementIds: ElementId[] }>();
  for (const c of coverage) {
    const ids = c.covering.map((r) => r.id).sort();
    const key = `${c.discipline}|${c.fallback ?? "covered"}|${ids.join(",")}`;
    const hit = byKey.get(key);
    if (hit) hit.elementIds.push(c.elementId);
    else byKey.set(key, { discipline: c.discipline, responsibilityIds: ids, elementIds: [c.elementId] });
  }
  return [...byKey.values()];
}

/**
 * A part's delta digest (the product owner's answer 2): SHA-256 over the branch's base
 * revision and the part's sorted element ids, each with the hash of its
 * branch-side canonical record (null when the branch removed it). An
 * approval names it; any change inside the part changes it, a change
 * elsewhere doesn't. It is what a round 9 signature on an approval covers.
 */
export function partDeltaDigest(part: Pick<MergePart, "elementIds">, baseRevision: number, branchRecord: (id: ElementId) => BimElement | null): string {
  const ids = [...part.elementIds].sort();
  const elements = ids.map((id) => {
    const record = branchRecord(id);
    return [id, record === null ? null : sha256HexOf(canonicalize(record))];
  });
  return sha256HexOf(canonicalize({ baseRevision, elements, v: 1 }));
}

const MODEL_SETTINGS_KEYS = [
  "minStraightMm",
  "tapEndClearanceMm",
  "minTapSpacingMm",
  "connectorToleranceMm",
  "packs",
  "requirementsSources",
  "strictProvenance",
  "unitSystem",
] as const;

type ModelSettingsKey = (typeof MODEL_SETTINGS_KEYS)[number];

const REPORTING_SETTINGS_KEYS = new Set<string>(["unitSystem", "strictProvenance"]);

function normalizeSettingValue(settings: ModelSettings, key: ModelSettingsKey): unknown {
  const raw = settings[key];
  if (key === "unitSystem") return raw ?? "imperial";
  if (key === "strictProvenance") return raw ?? false;
  return raw;
}

/** Keys whose effective values differ between two `ModelSettings` objects. */
export function changedSettingsKeys(before: ModelSettings, after: ModelSettings): string[] {
  const out: string[] = [];
  for (const key of MODEL_SETTINGS_KEYS) {
    if (!sameValue(normalizeSettingValue(before, key), normalizeSettingValue(after, key))) {
      out.push(key);
    }
  }
  return out;
}

/**
 * Key-level three-way merge over `ModelSettings`.
 * Disjoint key edits on Main (`ours`) and the branch (`theirs`) auto-merge;
 * edits reverted back to `base` are treated as semantic no-ops; competing
 * edits to the same key return a structured `MergeConflict` under
 * `MODEL_SETTINGS_MERGE_ID` (resolvable via `resolutions`).
 */
export function threeWayMergeSettings(
  base: ModelSettings,
  ours: ModelSettings,
  theirs: ModelSettings,
  resolutions: readonly MergeResolution[] = [],
): SettingsMergeResult {
  const resList = resolutions.filter((r) => r.elementId === MODEL_SETTINGS_MERGE_ID);
  const wholeRes = resList.find((r) => !r.field);
  const rawOut: Record<string, unknown> = { ...ours };
  const changedKeys: string[] = [];
  const autoMergedKeys: string[] = [];
  const alreadyOnMainKeys: string[] = [];
  const conflictFields: MergeFieldConflict[] = [];

  for (const key of MODEL_SETTINGS_KEYS) {
    const bNorm = normalizeSettingValue(base, key);
    const oNorm = normalizeSettingValue(ours, key);
    const tNorm = normalizeSettingValue(theirs, key);
    const oChanged = !sameValue(bNorm, oNorm);
    const tChanged = !sameValue(bNorm, tNorm);

    if (!tChanged) {
      if (ours[key] !== undefined) rawOut[key] = ours[key];
      else delete rawOut[key];
      continue;
    }
    if (!oChanged) {
      if (theirs[key] !== undefined) rawOut[key] = theirs[key];
      else delete rawOut[key];
      changedKeys.push(key);
      continue;
    }
    if (sameValue(oNorm, tNorm)) {
      if (ours[key] !== undefined) rawOut[key] = ours[key];
      else delete rawOut[key];
      alreadyOnMainKeys.push(key);
      continue;
    }

    const res = wholeRes ?? resList.find((r) => r.field === key || r.field === `settings.${key}`);
    if (res) {
      if (res.choose === "ours") {
        if (ours[key] !== undefined) rawOut[key] = ours[key];
        else delete rawOut[key];
        alreadyOnMainKeys.push(key);
      } else if (res.choose === "theirs") {
        if (theirs[key] !== undefined) rawOut[key] = theirs[key];
        else delete rawOut[key];
        changedKeys.push(key);
        autoMergedKeys.push(key);
      } else {
        const chosen = wholeRes && isPlainRecord(res.value) ? res.value[key] : res.value;
        if (chosen !== undefined) rawOut[key] = chosen;
        else delete rawOut[key];
        changedKeys.push(key);
        autoMergedKeys.push(key);
      }
      continue;
    }

    conflictFields.push({ path: key, base: bNorm ?? null, ours: oNorm ?? null, theirs: tNorm ?? null });
    changedKeys.push(key);
  }

  // Track disjoint keys auto-merged when Main changed at least one other key and Branch changed this key.
  const mainTouchedAny = MODEL_SETTINGS_KEYS.some((key) => !sameValue(normalizeSettingValue(base, key), normalizeSettingValue(ours, key)));
  if (mainTouchedAny && conflictFields.length === 0) {
    for (const key of changedKeys) {
      if (!autoMergedKeys.includes(key)) autoMergedKeys.push(key);
    }
  }

  const conflict: MergeConflict | null =
    conflictFields.length > 0
      ? {
          elementId: MODEL_SETTINGS_MERGE_ID,
          kind: "both_modified",
          fields: conflictFields,
          words: `Main and this branch both changed model settings (${conflictFields.map((f) => f.path).join(", ")}), differently. Reconcile them on the branch, then propose again.`,
        }
      : null;

  if (conflict) {
    return { nextSettings: null, changedKeys, autoMergedKeys, alreadyOnMainKeys, conflict };
  }

  const validated = readModelSettings(rawOut);
  const diffFromOurs = changedSettingsKeys(ours, validated);
  return {
    nextSettings: diffFromOurs.length === 0 ? null : validated,
    changedKeys: diffFromOurs,
    autoMergedKeys,
    alreadyOnMainKeys,
    conflict: null,
  };
}

/** Deterministic approval digest for a branch's `ModelSettings` change. */
export function settingsDeltaDigest(baseRevision: number, settings: ModelSettings): string {
  return sha256HexOf(canonicalize({ baseRevision, settings: readModelSettings(settings), v: 1 }));
}

/**
 * Land merged writes on Main as one ordinary revision: the branch's records
 * replace Main's (or remove them), and the branch's connections are made and
 * cut. Every element written is read from Main first, so the commit's read
 * set refuses it when Main moved on underneath.
 */
export function landMergePart(
  main: ModelState,
  writes: readonly MergeWrite[],
  connections: { readonly add: readonly Connection[]; readonly remove: readonly Connection[] } = { add: [], remove: [] },
  settings?: ModelSettings,
): ExecuteResult {
  const nextSettings = settings !== undefined ? readModelSettings(settings) : undefined;
  const settingsChanged = nextSettings !== undefined && changedSettingsKeys(main.settings, nextSettings).length > 0;
  const onlyReporting =
    settingsChanged &&
    changedSettingsKeys(main.settings, nextSettings).every((k) => REPORTING_SETTINGS_KEYS.has(k));

  if (writes.length === 0 && connections.add.length === 0 && connections.remove.length === 0 && settingsChanged && nextSettings !== undefined) {
    if (onlyReporting) {
      return withReportingSettings(
        {
          ok: true,
          model: main,
          changedIds: [],
          removedIds: [],
          addedConnections: [],
          removedConnections: [],
          readSet: {},
          authored: [],
          intents: [],
        },
        nextSettings,
      );
    }
    const baseWithSettings: ModelState = { ...main, settings: nextSettings };
    const reader = new TrackedReader(baseWithSettings);
    const working = draftElements(baseWithSettings.elements);
    return finish(reader, working, [], [], () => [], {});
  }

  const workingBase: ModelState = settingsChanged && nextSettings !== undefined ? { ...main, settings: nextSettings } : main;
  const reader = new TrackedReader(workingBase);
  const working = draftElements(workingBase.elements);
  const touched: ElementId[] = [];
  const removed: ElementId[] = [];
  for (const w of writes) {
    const current = reader.find(w.elementId);
    if (w.record === null) {
      if (current) {
        delete working[w.elementId];
        removed.push(w.elementId);
      }
      continue;
    }
    working[w.elementId] = w.record;
    touched.push(w.elementId);
  }
  const live = new Set(workingBase.connections.map((c) => c.id));
  const landed = finish(reader, working, touched, [], () => [], {
    removedIds: removed,
    removedConnections: connections.remove.filter((c) => live.has(c.id)),
    addedConnections: connections.add.filter((c) => !live.has(c.id)),
  });
  if (!landed.ok) return landed;
  const phase = mergedPhaseOrderProblem(main, landed.model, [...touched, ...removed]);
  if (phase) return { ok: false, error: { code: "invalid_value", message: `This merge would leave an invalid phase order. ${phase.message} Change the element's phases or their order, then merge again.`, elementIds: [phase.id] } };
  return landed;
}
