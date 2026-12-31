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
import { canonicalJson, sameCanonicalJson } from "../canonical";
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { finish, guard, withReportingSettings, type ExecuteResult } from "../command-core";
import { TrackedReader } from "../model";
import { mergedPhaseOrderProblem } from "../organization/phase-order";
import { currentSchemaVersion, schemaSteps, schemaVersionOf } from "../schema-version/registry";
import { GLOBAL_PARTITION, isGlobalByKind } from "../partition";
import { draftElements } from "../store";
import { treeNetwork } from "../tree-network";
import { MAX_VIEW_HIDDEN_ELEMENTS, MAY_BE_ON_SEVERAL_SHEETS, type DrawingItem, type Viewport } from "../documents";
import { viewVisibilitySchema } from "../view-visibility";
import { noteText } from "../annotation/rich-text";
import { textBlockFor } from "../annotation/text-note";
import { isUneditedFloorPlan } from "../drawing/level-plans";
import { parseStructuredBlockTable } from "../drawing/table-blocks";
import { DEFAULT_BRANCH_APPROVALS, readModelSettings, type BimElement, type Connection, type ConnectorRef, type ElementId, type ModelSettings, type ModelState, type ViewElement } from "../types";
import { branchReviewRulesOf } from "./review-rules";
import type { ElementCoverage } from "../responsibility/types";
import { danglingReferenceConflicts, mergeElementName, resolvedJointConflicts } from "./merge-refs";
export { mergeElementName } from "./merge-refs";
import { identifyMergeConflicts } from "./merge-conflict-summary";
import { addonsPinnedBy, turnsOnSetup } from "../organization/setup";
import { withModelStatePacks } from "../packs/scope";
import { boundedConflict, hasMergeResolutionValue, MODEL_SETTINGS_MERGE_ID, type ConnectionChanges, type ElementAt, type MergeBase, type MergeConflict, type MergeConflictKind, type MergeFieldConflict, type MergePart, type MergeResolution, type MergeSideNames, type MergeWrite, type SettingsMergeResult, type ThreeWayMerge } from "./merge-types";
import { rebuilt, storedFields, type StoredFields } from "../stored-record";

const IGNORED_MERGE_KEYS = new Set(["version", "authoredRev"]);

/**
 * Top-level keys written by registered derived tree totals (`recomputeDerived`).
 * Because derived totals are always recomputed from authored values on commit,
 * concurrent edits to disjoint leaves on the same shared upstream trunk or source
 * must not falsely conflict on these fields.
 */
function derivedTotalKeysOf(el: BimElement): ReadonlySet<string> {
  const keys = new Set<string>();
  const rec = storedFields(el);
  for (const total of treeNetwork().totals) {
    const stored = total.stored(el);
    if (stored === undefined) continue;
    const probe = storedFields(total.withTotal(el, stored + 1));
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
  "realizedBy",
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

/** A custom choice is untyped on the wire. Check endpoint shapes before
 * reading the proposed links, including ports on a whole replacement. */
function validJointFields(record: Record<string, unknown>): boolean {
  const endpoint = (v: unknown) => isPlainRecord(v) && typeof v.elementId === "string" && v.elementId.length > 0 && typeof v.port === "string" && v.port.length > 0;
  switch (record.kind) {
    case "part":
      return record.links === undefined || (isPlainRecord(record.links) && Object.values(record.links).every(endpoint));
    case "run_segment":
      return isPlainRecord(record.links) && Object.values(record.links).every(v => v === undefined || endpoint(v));
    case "run_fitting":
      return Array.isArray(record.ports) && record.ports.every((p: unknown) => isPlainRecord(p) && (p.link === undefined || endpoint(p.link)));
    case "load_point":
      return record.joinedTo === undefined || endpoint(record.joinedTo);
    default:
      return true;
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

function collectGraphCouplingConflictFields(
  baseObj: StoredFields,
  oursObj: StoredFields,
  theirsObj: StoredFields,
): MergeFieldConflict[] {
  let oursChanged = false;
  let theirsChanged = false;
  const touched: MergeFieldConflict[] = [];
  for (const key of GRAPH_COUPLING_MERGE_KEYS) {
    const bv = Object.hasOwn(baseObj, key) ? baseObj[key] : undefined;
    const ov = Object.hasOwn(oursObj, key) ? oursObj[key] : undefined;
    const tv = Object.hasOwn(theirsObj, key) ? theirsObj[key] : undefined;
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

function isIdList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((id) => typeof id === "string");
}

/** Only view visibility uses membership semantics. Keep the receiving order and append new hides. */
function mergeHiddenIds(base: unknown = [], ours: unknown = [], theirs: unknown = []): string[] | null {
  if (!isIdList(base) || !isIdList(ours) || !isIdList(theirs)) return null;
  const left = new Set(ours), right = new Set(theirs);
  const merged = new Set([...left, ...right]);
  // Revealing a previously hidden element on either side removes it from the result.
  for (const id of base) if (!left.has(id) || !right.has(id)) merged.delete(id);
  return merged.size <= MAX_VIEW_HIDDEN_ELEMENTS ? [...merged] : null;
}

/** Each id owns one complete value. Never mix fields of competing values or treat a dot in an id as a path. */
function mergeById(base: unknown = {}, ours: unknown = {}, theirs: unknown = {}): Record<string, unknown> | null {
  if (!isPlainRecord(base) || !isPlainRecord(ours) || !isPlainRecord(theirs)) return null;
  const result = new Map(Object.entries(ours));
  for (const id of new Set([...Object.keys(base), ...Object.keys(theirs)])) {
    const before = Object.hasOwn(base, id) ? base[id] : undefined;
    const incoming = Object.hasOwn(theirs, id) ? theirs[id] : undefined;
    if (sameValue(before, incoming)) continue;
    if (!sameValue(result.get(id), before) && !sameValue(result.get(id), incoming)) return null;
    if (incoming === undefined) result.delete(id);
    else result.set(id, incoming);
  }
  return Object.fromEntries(result);
}

/**
 * The actual slot in the new merge result. A display path can contain dots
 * inside a key. Never parse it to locate a chosen value, or clone a whole
 * values map for every choice. These targets never point at an input record.
 */
interface FoundConflict {
  readonly field: MergeFieldConflict;
  readonly target: Record<string, unknown>;
  readonly key: string;
  readonly ours: unknown;
  readonly theirs: unknown;
}

/**
 * Recursive field-level 3-way merge over plain objects (e.g. `element`, `element.values`, `element.props`).
 * Disjoint edits merge cleanly; conflicting edits on the same leaf path are collected into `conflicts`.
 */
function mergeObjectThreeWay(
  baseObj: StoredFields,
  oursObj: StoredFields,
  theirsObj: StoredFields,
  parents: readonly string[],
  conflicts: FoundConflict[],
  skipIgnoredTopLevel: boolean,
  derivedKeys?: ReadonlySet<string>,
  viewProps = false,
  reviewReverts = false,
): Record<string, unknown> {
  const keys = new Set<string>([...Object.keys(baseObj), ...Object.keys(oursObj), ...Object.keys(theirsObj)]);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (skipIgnoredTopLevel && (IGNORED_MERGE_KEYS.has(key) || derivedKeys?.has(key))) {
      if (Object.hasOwn(oursObj, key)) out[key] = oursObj[key];
      continue;
    }
    const bHas = Object.hasOwn(baseObj, key);
    const oHas = Object.hasOwn(oursObj, key);
    const tHas = Object.hasOwn(theirsObj, key);
    const bv = bHas ? baseObj[key] : undefined;
    const ov = oHas ? oursObj[key] : undefined;
    const tv = tHas ? theirsObj[key] : undefined;
    const at = [...parents, key];
    const differs = () => conflicts.push({ target: out, key, ours: ov, theirs: tv, field: { path: at.join("."), base: bv ?? null, ours: ov ?? null, theirs: tv ?? null } });

    const oursChanged = !sameValue(bv, ov);
    const theirsChanged = !sameValue(bv, tv);

    if (!theirsChanged) {
      if (oHas) out[key] = ov;
      continue;
    }
    if (!oursChanged) {
      // The target touched this record, but the prior source line cannot be verified.
      // A field equal to the fork may be a deliberate restoration after landing.
      if (reviewReverts) {
        differs();
        if (oHas) out[key] = ov;
        continue;
      }
      if (tHas) out[key] = tv;
      continue;
    }
    if (sameValue(ov, tv)) {
      if (oHas) out[key] = ov;
      continue;
    }
    // One member of a set or map may have been deliberately restored
    // even though the rest of the field differs from the fork.
    if (viewProps && key === "hiddenElementIds") {
      const ids = mergeHiddenIds(bv, ov, tv);
      if (ids && (!reviewReverts || sameValue(ids, ov))) {
        if (ids.length) out[key] = ids;
        continue;
      }
    }
    // Only a placed part has a map of independent connector ids. As in
    // withLink, omit the map when the last connector is disconnected.
    const partLinks = skipIgnoredTopLevel && baseObj.kind === "part" && key === "links";
    if (partLinks || (viewProps && key === "references")) {
      const entries = mergeById(bv, ov, tv);
      if (entries && (!reviewReverts || sameValue(entries, ov))) {
        if (!partLinks || Object.keys(entries).length) out[key] = entries;
        continue;
      }
    }
    if (skipIgnoredTopLevel && baseObj.kind === "view" && key === "props" &&
        (bv === undefined || isPlainRecord(bv)) && isPlainRecord(ov) && isPlainRecord(tv)) {
      out[key] = mergeObjectThreeWay(bv ?? {}, ov, tv, at, conflicts, false, undefined, true, reviewReverts);
      continue;
    }
    // The first values on a record: with none before, each name still merges on its own.
    if (key === "values" && bv === undefined && isPlainRecord(ov) && isPlainRecord(tv)) {
      out[key] = mergeObjectThreeWay({}, ov, tv, at, conflicts, false, undefined, false, reviewReverts);
      continue;
    }
    // Both sides changed this key differently — recurse into nested plain maps (`values`, `props`, `fields`)
    if (isPlainRecord(bv) && isPlainRecord(ov) && isPlainRecord(tv) && (key === "values" || key === "props" || key === "fields" || key === "typeValues")) {
      out[key] = mergeObjectThreeWay(bv, ov, tv, at, conflicts, false, undefined, false, reviewReverts);
      continue;
    }
    differs();
    if (oHas) out[key] = ov;
  }
  return out;
}

/** Walk the same normalized records for both preview and resolution. */
function mergeFields(base: BimElement, ours: BimElement, theirs: BimElement, reviewReverts = false) {
  const sameSchema = schemaVersionOf(base) === schemaVersionOf(ours) && schemaVersionOf(ours) === schemaVersionOf(theirs);
  const fieldsOf = (el: BimElement) => storedFields(sameSchema ? el : (normalizeSchemaForMerge(el) ?? el));
  const baseRec = fieldsOf(base), oursRec = fieldsOf(ours), theirsRec = fieldsOf(theirs);
  const graph = collectGraphCouplingConflictFields(baseRec, oursRec, theirsRec);
  const found: FoundConflict[] = [];
  const merged = mergeObjectThreeWay(baseRec, oursRec, theirsRec, [], found, true, derivedTotalKeysOf(ours), false, reviewReverts);
  const byPath = new Map<string, FoundConflict>();
  // Concurrent graph edits require choices even for links edited on just
  // one side. They do not settle unrelated conflicts on that same element.
  for (const field of graph) {
    const key = field.path;
    byPath.set(key, { field, key, target: merged, ours: ownValue(oursRec, key), theirs: ownValue(theirsRec, key) });
  }
  for (const item of found) {
    if (graph.length && item.target === merged && GRAPH_COUPLING_MERGE_KEYS.has(item.key)) continue;
    // Two different slots with one display name require a whole-record choice.
    if (byPath.has(item.field.path)) return { merged, byPath: null };
    byPath.set(item.field.path, item);
  }
  return { merged, byPath };
}

/** Take the matching rows out of `list` itself, keeping the order of the rest. */
function removeFrom<T>(list: T[], goes: (row: T) => boolean): void {
  let kept = 0;
  for (const row of list) {
    if (!goes(row)) list[kept++] = row;
  }
  list.length = kept;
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

/**
 * A record's content without the per-side bookkeeping (version counters, authored-revision stamps, or quiet schema
 * representation differences). A level or part type stored without a partition reads as one that states the global partition.
 */
function contentOf(el: BimElement | null): object | null {
  const norm = normalizeSchemaForMerge(el);
  if (norm === null) return null;
  const { version: _v, authoredRev: _a, ...rest } = norm;
  return isGlobalByKind(norm) ? { ...rest, partition: GLOBAL_PARTITION } : rest;
}

/** Whether two records hold the same content for merging (bookkeeping such as version counters ignored). */
export function sameMergeContent(a: BimElement | null, b: BimElement | null): boolean {
  return a === b || sameCanonicalJson(contentOf(a), contentOf(b));
}

function ownValue(rec: unknown, key: string): unknown {
  return isPlainRecord(rec) && Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** The entry both sides hold, else the prior one; `nested` settles a value the merge combines piece by piece. */
function agreedEntries(prior: unknown, main: Record<string, unknown>, branch: Record<string, unknown>, nested?: (key: string, p: unknown, m: unknown, b: unknown) => unknown): Record<string, unknown> {
  const out: [string, unknown][] = [];
  for (const key of new Set([...(isPlainRecord(prior) ? Object.keys(prior) : []), ...Object.keys(main), ...Object.keys(branch)])) {
    const p = ownValue(prior, key), m = ownValue(main, key), b = ownValue(branch, key);
    const value = sameValue(m, b) ? b : nested ? nested(key, p, m, b) : p;
    if (value !== undefined) out.push([key, value]);
  }
  return Object.fromEntries(out);
}

/** The pieces `mergeObjectThreeWay` combines separately also agree separately. Any other value agrees whole or not at all. */
function agreedNested(kind: unknown, topLevel: boolean, viewProps: boolean): (key: string, p: unknown, m: unknown, b: unknown) => unknown {
  return (key, p, m, b) => {
    if (viewProps && key === "hiddenElementIds") {
      const was = p ?? [], on = m ?? [], by = b ?? [];
      if (!isIdList(was) || !isIdList(on) || !isIdList(by)) return p;
      const inPrior = new Set(was), inMain = new Set(on), inBranch = new Set(by);
      const shared = [...by.filter((id) => inMain.has(id) || inPrior.has(id)), ...was.filter((id) => !inBranch.has(id) && inMain.has(id))];
      return b === undefined && shared.length === 0 ? undefined : shared;
    }
    const byId = (topLevel && kind === "part" && key === "links") || (viewProps && key === "references");
    const map = byId || key === "values" || key === "props" || key === "fields" || key === "typeValues";
    const main = m ?? (byId ? {} : m), branch = b ?? (byId ? {} : b);
    if (!map || !isPlainRecord(main) || !isPlainRecord(branch)) return p;
    const agreed = agreedEntries(p, main, branch, byId ? undefined : agreedNested(kind, false, topLevel && kind === "view" && key === "props"));
    // Nothing shared, and one of them has no such field: an empty one would read as a change.
    return (p === undefined || b === undefined) && Object.keys(agreed).length === 0 ? undefined : agreed;
  };
}

/**
 * The last version of a record Main and a branch shared, once a landing from
 * the branch touched it: `main` is Main's record right after that landing,
 * `branch` the branch's record it was computed from, `prior` what they shared
 * before. Only values both sides held then count, so a record the landing
 * merely recomputed (its own part still waits) keeps its prior version, and
 * a value only Main or only the branch had changed stays that side's change.
 * `created`: the landing made the record on Main.
 */
export function agreedRecord(prior: BimElement | null, main: BimElement | null, branch: BimElement | null, created = false): BimElement | null {
  if (sameMergeContent(main, branch)) return branch;
  if (!main || !branch || main.kind !== branch.kind || (prior ? prior.kind !== main.kind : !created)) return prior;
  const sameSchema = schemaVersionOf(main) === schemaVersionOf(branch) && (!prior || schemaVersionOf(prior) === schemaVersionOf(main));
  // Totals recompute on every commit: they say nothing about what landed.
  const derived = new Set([...derivedTotalKeysOf(main), ...derivedTotalKeysOf(branch)]);
  const settled = (key: string) => !IGNORED_MERGE_KEYS.has(key) && !derived.has(key);
  const [was, onMain, onBranch] = [prior, main, branch].map((el) => Object.entries((sameSchema ? el : normalizeSchemaForMerge(el)) ?? {}));
  const compared = (fields: [string, unknown][] = []) => Object.fromEntries(fields.filter(([key]) => settled(key)));
  const agreed = agreedEntries(compared(was), compared(onMain), compared(onBranch), agreedNested(main.kind, true, false));
  // A field without a shared version is absent, never Main's own value.
  const unshared = Object.fromEntries([...(onMain ?? []), ...(onBranch ?? [])].map(([key]) => [key, undefined]));
  const kept: Record<string, unknown> = Object.fromEntries((was ?? []).filter(([key]) => !settled(key)));
  return Object.assign({}, main, { ...unshared, ...kept, ...agreed });
}

/** A record's values one by one, by path. A view's hidden ids count one by one too, as the merge treats them. */
function valuesByPath(el: BimElement | null): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const add = (value: unknown, path: readonly string[]) => {
    if (isPlainRecord(value)) for (const [key, inner] of Object.entries(value)) add(inner, [...path, key]);
    else if (path.at(-1) === "hiddenElementIds" && isIdList(value)) for (const id of value) out.set(JSON.stringify([...path, id]), "true");
    else if (value !== undefined) out.set(JSON.stringify(path), canonicalJson(value));
  };
  for (const [key, value] of Object.entries(normalizeSchemaForMerge(el) ?? {})) if (!IGNORED_MERGE_KEYS.has(key)) add(value, [key]);
  return out;
}

/**
 * Where the two sides agreed at an older landing. Compare the versions
 * explaining the most changes on Main. If equally
 * supported versions imply different bases, a rollback can look unchanged.
 * Return undefined for that ambiguity. Null means they agreed on a deletion.
 */
export function landedAgreement(versions: readonly (BimElement | null)[], prior: BimElement | null, before: BimElement | null | undefined, main: BimElement | null): BimElement | null | undefined {
  const same = versions.findLast((version) => sameMergeContent(version, main));
  // An exact match can be accidental when Main already had independent
  // edits. In that case only the fields the landing changed distinguish versions.
  if (same !== undefined && (main === null || before == null || sameMergeContent(prior, before))) return same;
  const was = valuesByPath(before === undefined ? prior : before), now = valuesByPath(main);
  const changed = [...new Set([...was.keys(), ...now.keys()])].filter((path) => was.get(path) !== now.get(path));
  // No matching change means no evidence to move the base.
  let most = 0;
  let agreement: BimElement | null | undefined = prior;
  for (const version of versions) {
    const held = valuesByPath(version);
    const matching = changed.filter((path) => held.get(path) === now.get(path)).length;
    if (!matching || matching < most) continue;
    const next = agreedRecord(prior, main, version, before === null);
    if (matching > most) agreement = next;
    else if (agreement !== undefined && !sameMergeContent(agreement, next)) agreement = undefined;
    most = matching;
  }
  return agreement;
}

/** Branch-to-branch words: name both branches and settle with resolutions, then preview again. */
const PREVIEW_AGAIN = "then preview the merge again";

function settleWords(id: ElementId, ours: string, theirs: string): string {
  return `Resolve ${id} with "ours" to ${ours}, "theirs" to ${theirs}, or "custom", ${PREVIEW_AGAIN}.`;
}

function conflictWords(id: ElementId, base: BimElement | null, main: BimElement | null, branch: BimElement | null, sides?: MergeSideNames): string {
  const name = mergeElementName(branch ?? main ?? base, id);
  if (sides) {
    const { receiving: r, incoming: i } = sides;
    if (main === null && base !== null) return `${name} was removed on ${r} since the merge base, but ${i} changed it. ${settleWords(id, "leave it removed", `bring back the copy on ${i}`)}`;
    if (branch === null && base !== null) return `${i} removes ${name}, but ${r} changed it since the merge base. ${settleWords(id, `keep the copy on ${r}`, "remove it")}`;
    const did = base === null ? "added" : "changed";
    return `${r} and ${i} both ${did} ${name}, differently. ${settleWords(id, `keep the one on ${r}`, `take the one on ${i}`)}`;
  }
  if (main === null && base !== null) return `${name} was removed on Main after this branch started, but this branch changed it. Remove it on the branch too, or put it back on Main, then propose again.`;
  if (branch === null && base !== null) return `This branch removes ${name}, but Main changed it since the branch started. Keep it on the branch, or remove it on Main, then propose again.`;
  if (base === null) return `Main and this branch both added ${name}, differently. Make them match on the branch, then propose again.`;
  return `Main and this branch both changed ${name}, differently. Make the branch match Main or redo the change on the branch, then propose again.`;
}

/** How words name the receiving side, the incoming side and where to fix the incoming side. Absent sides: Main. */
function sideNames(sides: MergeSideNames | undefined): { readonly r: string; readonly i: string; readonly onI: string } {
  return sides ? { r: sides.receiving, i: sides.incoming, onI: `on ${sides.incoming}` } : { r: "Main", i: "this branch", onI: "on the branch" };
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
  sides?: MergeSideNames,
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
      const goneName = mergeElementName(base(gone), gone);
      const words = sides
        ? `${sides.incoming} connects to ${goneName}, which was removed on ${sides.receiving} since the merge base. Reconnect on ${sides.incoming}, ${PREVIEW_AGAIN}.`
        : `This branch connects to ${goneName}, which was removed on Main since. Reconnect on the branch, then propose again.`;
      conflicts.push({ elementId: gone, kind: "connection", words });
      continue;
    }
    const clash = [c.a, c.b].map((end) => mainAddedByEnd.get(endKey(end))).find((m) => m !== undefined && !sameEnds(m, c));
    if (clash) {
      const id = c.a.elementId;
      const clashName = mergeElementName(main(id), id);
      const words = sides
        ? `${sides.receiving} and ${sides.incoming} both connected ${clashName} at the same place, to different things. Make ${sides.incoming} match ${sides.receiving}, ${PREVIEW_AGAIN}.`
        : `Main and this branch both connected ${clashName} at the same place, to different things. Make the branch match Main, then propose again.`;
      conflicts.push({ elementId: id, kind: "connection", words });
      continue;
    }
    add.push(c);
  }
  const remove = onBranch.removed.filter((c) => !mainRemoved.has(c.id));
  return { add, remove };
}

/** Normalized document/view name for semantic duplicate comparison. */
export function normalizeDocumentName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Semantic schedule kind/category key across v1, v2 list, and form schedules. */
export function scheduleCategoryKey(view: ViewElement): string {
  const props = view.props;
  if (props?.schedule) {
    return `v1:${props.schedule.category.trim().toLowerCase()}`;
  }
  if (props?.scheduleV2) {
    if (props.scheduleV2.presentation.kind === "form") {
      const form = props.scheduleV2.presentation.form;
      const kind = (form?.kind ?? props.scheduleV2.presentation.template).trim().toLowerCase();
      const el = form?.elementId ? `:${form.elementId}` : "";
      return `form:${kind}${el}`;
    }
    const src = props.scheduleV2.source;
    if (src.kind === "classes") {
      const classes = [...src.classes].map((c) => c.trim().toLowerCase()).sort().join(",");
      return `v2:classes:${classes}`;
    }
    return `v2:${src.kind}:${canonicalJson(src)}`;
  }
  if (props?.formSchedule) {
    const kind = props.formSchedule.kind.trim().toLowerCase();
    const el = props.formSchedule.elementId ? `:${props.formSchedule.elementId}` : "";
    return `form:${kind}${el}`;
  }
  return "schedule";
}

/**
 * True when two live schedule views represent the same schedule document:
 * - same normalized view name (unique-view-name invariant across branches), OR
 * - same normalized form `kind` bound to the same nonempty `elementId`.
 */
export function isEquivalentScheduleView(a: ViewElement, b: ViewElement): boolean {
  if (a.deleted || b.deleted) return false;
  if (a.viewType !== "schedule" || b.viewType !== "schedule") return false;
  const nameA = normalizeDocumentName(a.name);
  const nameB = normalizeDocumentName(b.name);
  if (nameA !== "" && nameA === nameB) return true;
  const formA = a.props?.formSchedule ?? (a.props?.scheduleV2?.presentation.kind === "form" ? a.props.scheduleV2.presentation.form : undefined);
  const formB = b.props?.formSchedule ?? (b.props?.scheduleV2?.presentation.kind === "form" ? b.props.scheduleV2.presentation.form : undefined);
  if (
    formA &&
    formB &&
    formA.elementId &&
    formB.elementId &&
    formA.kind.trim().toLowerCase() === formB.kind.trim().toLowerCase() &&
    formA.elementId === formB.elementId
  ) {
    return true;
  }
  return false;
}

/** Paper-mm center distance threshold below which two viewports on the same sheet are treated as stacked. */
const VIEWPORT_STACK_CENTER_MM = 25;

/**
 * True when two live viewports on the same sheet overlap on paper (either their
 * centers are within `VIEWPORT_STACK_CENTER_MM` or their frames intersect by at
 * least `minOverlapRatio` of the smaller viewport's area, with > 1 mm penetration
 * on both axes so edge-adjacent tables never false-positive).
 */
export function viewportsOverlapOnSheet(a: Viewport, b: Viewport, minOverlapRatio = 0): boolean {
  if (a.deleted || b.deleted || a.sheetId !== b.sheetId) return false;
  const centerDist = Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y);
  if (centerDist <= VIEWPORT_STACK_CENTER_MM) return true;
  return framesOverlap(a, b, minOverlapRatio);
}

function framesOverlap(a: Pick<Viewport, "center" | "size">, b: Pick<Viewport, "center" | "size">, minOverlapRatio: number): boolean {
  const overlapX = Math.min(a.center.x + a.size.x / 2, b.center.x + b.size.x / 2) - Math.max(a.center.x - a.size.x / 2, b.center.x - b.size.x / 2);
  const overlapY = Math.min(a.center.y + a.size.y / 2, b.center.y + b.size.y / 2) - Math.max(a.center.y - a.size.y / 2, b.center.y - b.size.y / 2);
  if (overlapX <= 1 || overlapY <= 1) return false;
  if (minOverlapRatio <= 0) return true;
  const minArea = Math.min(Math.max(0, a.size.x) * Math.max(0, a.size.y), Math.max(0, b.size.x) * Math.max(0, b.size.y));
  return minArea > 0 && (overlapX * overlapY) / minArea >= minOverlapRatio;
}

/** Find an existing live schedule view semantically duplicated by `candidate`. */
export function findDuplicateScheduleView(candidate: ViewElement, existingViews: readonly ViewElement[]): ViewElement | null {
  if (candidate.deleted || candidate.viewType !== "schedule") return null;
  for (const existing of existingViews) {
    if (existing.id === candidate.id || existing.deleted) continue;
    if (isEquivalentScheduleView(existing, candidate)) return existing;
  }
  return null;
}

export type DuplicateViewportReason = "same_view" | "duplicate_schedule_on_sheet" | "overlapping_schedule_on_sheet";

/**
 * Find an existing live viewport duplicated or stacked over by `candidate`:
 * - same `viewId` on the same sheet, or on any sheet when views of its type go on only one,
 * - same `sheetId` + equivalent schedule view,
 * - same `sheetId` + same schedule category/kind with overlapping frames, OR
 * - same `sheetId` + schedule viewports heavily overlapping on paper (>= 25% of smaller frame or centers within 25 mm).
 */
export function findDuplicateOrOverlappingViewport(
  candidate: Viewport,
  candidateView: ViewElement | null,
  existingViewports: readonly Viewport[],
  lookupExistingView: (id: ElementId) => ViewElement | null,
): { readonly viewport: Viewport; readonly reason: DuplicateViewportReason } | null {
  if (candidate.deleted) return null;
  for (const existing of existingViewports) {
    if (existing.id === candidate.id || existing.deleted) continue;
    // Sections of one split schedule belong together, on one sheet or several.
    if (existing.viewId === candidate.viewId && candidateView?.viewType === "schedule" && (existing.scheduleSection ?? candidate.scheduleSection)) continue;
    if (existing.viewId === candidate.viewId && (existing.sheetId === candidate.sheetId || !candidateView || !MAY_BE_ON_SEVERAL_SHEETS[candidateView.viewType])) {
      return { viewport: existing, reason: "same_view" };
    }
    if (existing.sheetId !== candidate.sheetId) continue;
    const existingView = lookupExistingView(existing.viewId);
    if (
      candidateView &&
      existingView &&
      !candidateView.deleted &&
      !existingView.deleted &&
      candidateView.viewType === "schedule" &&
      existingView.viewType === "schedule"
    ) {
      if (isEquivalentScheduleView(existingView, candidateView)) {
        return { viewport: existing, reason: "duplicate_schedule_on_sheet" };
      }
      if (scheduleCategoryKey(existingView) === scheduleCategoryKey(candidateView) && viewportsOverlapOnSheet(existing, candidate)) {
        return { viewport: existing, reason: "overlapping_schedule_on_sheet" };
      }
      if (viewportsOverlapOnSheet(existing, candidate, 0.25)) {
        return { viewport: existing, reason: "overlapping_schedule_on_sheet" };
      }
    }
  }
  return null;
}

type Placement = DrawingItem | Viewport;

function isPlacement(el: BimElement | null): el is Placement {
  return !!el && (el.kind === "viewport" || (el.kind === "drawing_item" && (el.shape === "text" || el.shape === "field_block"))) && !el.deleted;
}

function mixedScheduleTitle(a: Placement, b: Placement, readView: ElementAt): string | null {
  if (a.kind === b.kind) return null;
  const item = a.kind === "drawing_item" ? a : b;
  const vp = a.kind === "viewport" ? a : b;
  if (item.kind !== "drawing_item" || vp.kind !== "viewport" || item.ownerId !== vp.sheetId) return null;
  const view = readView(vp.viewId);
  if (view?.kind !== "view" || view.deleted || view.viewType !== "schedule") return null;
  if (item.note && (item.note.space !== "paper" || item.note.box.rotation !== 0)) return null;
  const field = item.shape === "field_block" ? item.block : undefined;
  // Computed blocks use the template as an editor caption, not as their printed table.
  if (field?.calc || field?.table) return null;
  const raw = field?.template ?? (item.note ? noteText(item.note.paragraphs) : item.text ?? "");
  if (!raw.includes("|")) return null;
  const table = parseStructuredBlockTable(raw, field?.title);
  if (!table?.title || !table.rows.length) return null;
  const title = normalizeDocumentName(table.title);
  const names = [view.name, view.props?.scheduleV2?.name, view.props?.schedule?.title];
  if (!title || !names.some((s) => typeof s === "string" && normalizeDocumentName(s) === title)) return null;
  if (field) {
    // A field block's final width depends on nearby obstacles. Require its
    // printed top-left inside the viewport rather than guessing its extent.
    const p = item.points[0];
    return p && Math.abs(p.x - vp.center.x) < vp.size.x / 2 - 1 &&
      Math.abs(p.y - vp.center.y) < vp.size.y / 2 - 1 ? table.title : null;
  }
  const block = textBlockFor(item, (p) => p);
  if (!block) return null;
  const { width, height } = block.layout;
  const center = { x: block.origin.x + width / 2, y: block.origin.y + height / 2 };
  return framesOverlap(vp, { center, size: { x: width, y: height } }, 0.25) ? table.title : null;
}

/**
 * New schedules and placed views in `writes` that would sit on one the merge
 * keeps after all: `kept` lists records whose removal or move from the incoming
 * side does not land. The first comparison counted them as gone or moved.
 */
export function keptPlacementConflicts(kept: Iterable<ElementId>, main: ElementAt, incoming: ElementAt, writes: readonly MergeWrite[], sides?: MergeSideNames): MergeConflict[] {
  const viewports: Viewport[] = [];
  const schedules: ViewElement[] = [];
  for (const id of kept) {
    const el = main(id);
    if (el?.kind === "viewport" && !el.deleted) viewports.push(el);
    else if (el?.kind === "view" && el.viewType === "schedule" && !el.deleted) schedules.push(el);
  }
  if (viewports.length === 0 && schedules.length === 0) return [];
  const { r, i, onI } = sideNames(sides);
  const viewOf = (at: ElementAt) => (id: ElementId): ViewElement | null => {
    const el = at(id);
    return el?.kind === "view" && !el.deleted ? el : null;
  };
  const conflicts: MergeConflict[] = [];
  for (const { elementId, record } of writes) {
    if (!isNewlyAddedLiveRecord(main(elementId), record)) continue;
    if (record?.kind === "view") {
      const dup = findDuplicateScheduleView(record, schedules);
      if (dup) conflicts.push({ elementId, kind: "duplicate_document", duplicateOfElementId: dup.id, words: `${r} keeps schedule view "${dup.name}" (${dup.id}); adding "${record.name}" (${elementId}) from ${i} would create a duplicate schedule. Remove the duplicate ${onI} or resolve the conflict before merging.` });
    } else if (record?.kind === "viewport") {
      const view = viewOf(incoming)(record.viewId) ?? viewOf(main)(record.viewId);
      const dup = findDuplicateOrOverlappingViewport(record, view, viewports, viewOf(main));
      const sheet = main(record.sheetId);
      const sheetLabel = `sheet ${sheet?.kind === "sheet" ? sheet.number : record.sheetId}`;
      if (dup) conflicts.push({ elementId, kind: "duplicate_document", duplicateOfElementId: dup.viewport.id, words: duplicateViewportWords(record, view, dup.viewport, viewOf(main)(dup.viewport.viewId), sheetLabel, dup.reason, sides) });
    }
  }
  return conflicts;
}

/** Compare incoming paper placements with retained Main placements after all
 * writes, including removals. Never report a pair that already overlapped. */
export function mixedScheduleConflicts(
  existing: Iterable<BimElement>, main: ElementAt, proposed: ElementAt, writes: readonly MergeWrite[],
): MergeConflict[] {
  const bySheet = new Map<ElementId, Placement[]>();
  const changed = new Set<ElementId>();
  for (const { elementId, record } of writes) {
    changed.add(elementId);
    if (!isPlacement(record)) continue;
    const sheet = record.kind === "viewport" ? record.sheetId : record.ownerId;
    const list = bySheet.get(sheet) ?? [];
    list.push(record);
    bySheet.set(sheet, list);
  }
  if (!bySheet.size) return [];
  const blocked = new Map<ElementId, MergeConflict>();
  for (const prior of existing) {
    if (!isPlacement(prior) || changed.has(prior.id)) continue;
    const sheet = prior.kind === "viewport" ? prior.sheetId : prior.ownerId;
    for (const next of bySheet.get(sheet) ?? []) {
      if (next.kind === prior.kind || blocked.has(next.id)) continue;
      const title = mixedScheduleTitle(next, prior, proposed);
      if (!title) continue;
      const old = main(next.id);
      if (isPlacement(old) && mixedScheduleTitle(old, prior, main)) continue;
      blocked.set(next.id, {
        elementId: next.id, kind: "duplicate_document", duplicateOfElementId: prior.id,
        words: 'Schedule "' + title + '" on sheet ' + sheet + ' would overlap a legacy table and a native schedule (' +
          next.id + ' and ' + prior.id + '). Remove the old table or reposition the incoming document.',
      });
    }
  }
  return [...blocked.values()];
}

function isNewlyAddedLiveRecord(baseEl: BimElement | null, theirs: BimElement | null): boolean {
  if (theirs === null) return false;
  if ("deleted" in theirs && theirs.deleted) return false;
  if (baseEl === null) return true;
  if ("deleted" in baseEl && baseEl.deleted) return true;
  return false;
}

/** Every word the live ones of these records hold, as a value or a key, but not a record's own id: whatever one of them uses (a viewport's view, a note's owner, a callout) is in it. */
function wordsIn(ids: readonly ElementId[], read: ElementAt): ReadonlySet<string> {
  const words = new Set<string>();
  const add = (value: unknown, own: string): void => {
    if (typeof value === "string") {
      if (value !== own) words.add(value);
    } else if (Array.isArray(value)) for (const item of value) add(item, own);
    else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        if (key !== own) words.add(key);
        add(item, own);
      }
    }
  };
  for (const id of ids) {
    const el = read(id);
    if (el !== null && !("deleted" in el && el.deleted)) add(el, id);
  }
  return words;
}

/**
 * Two imports into one model each make the plan of a floor they share, under one id, round their own work. When the
 * incoming copy was never edited it says nothing the receiving one doesn't, so the receiving one stays, whatever its
 * people did with it since. Not when they deleted it and something incoming still uses it: that would dangle.
 */
function keepsReceivingFloorPlan(base: BimElement | null, ours: BimElement | null, theirs: BimElement | null, usedByIncoming: () => boolean): boolean {
  if (base !== null || ours?.kind !== "view" || ours.viewType !== "floor_plan" || !isUneditedFloorPlan(theirs, ours)) return false;
  if (ours.props?.level !== theirs.props?.level || ours.groupId !== theirs.groupId || ours.phaseCreated !== theirs.phaseCreated) return false;
  return !ours.deleted || !usedByIncoming();
}

function duplicateViewportWords(
  candidate: Viewport,
  candidateView: ViewElement | null,
  existing: Viewport,
  existingView: ViewElement | null,
  sheetLabel: string,
  reason: DuplicateViewportReason,
  sides?: MergeSideNames,
): string {
  const { r, i, onI } = sideNames(sides);
  const theirsName = candidateView ? `"${candidateView.name}"` : candidate.viewId;
  const oursName = existingView ? `"${existingView.name}"` : existing.viewId;
  if (reason === "same_view") {
    return `${r} already placed ${oursName} (viewport ${existing.id}); adding viewport ${candidate.id} from ${i} would place the same view twice. Remove the duplicate ${onI} or resolve the conflict before merging.`;
  }
  if (reason === "duplicate_schedule_on_sheet") {
    return `${r} already placed matching schedule ${oursName} (viewport ${existing.id}) on ${sheetLabel}; adding ${theirsName} (viewport ${candidate.id}) from ${i} would duplicate it on the same sheet. Remove the duplicate ${onI} or resolve the conflict before merging.`;
  }
  return `${r} already placed schedule ${oursName} (viewport ${existing.id}) at an overlapping position on ${sheetLabel}; adding ${theirsName} (viewport ${candidate.id}) from ${i} would stack two schedules on top of each other. Reposition or remove the duplicate ${onI}, or resolve the conflict before merging.`;
}

/**
 * The three-way merge for the changed sets. `connections`: what each side
 * made and cut since the base (from the changesets); absent, connections are
 * not merged. Optional `mainElements` supplies existing live Main document
 * elements (views, viewports and paper tables) so semantic duplicate schedule/viewport checks
 * also catch collisions with pre-fork Main schedules.
 */
export function threeWayMerge(
  base: MergeBase,
  main: ElementAt,
  branch: ElementAt,
  changedOnBranch: readonly ElementId[],
  changedOnMain: ReadonlySet<ElementId> | readonly ElementId[],
  connections?: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges },
  mainElements?: Iterable<BimElement>,
  sides?: MergeSideNames,
  reviewReverts = false,
): ThreeWayMerge {
  const { r: receiving, i: incoming, onI: onIncoming } = sideNames(sides);
  const mainSet: ReadonlySet<ElementId> = changedOnMain instanceof Set ? changedOnMain : new Set(changedOnMain);
  const writes: MergeWrite[] = [];
  const alreadyOnMain: ElementId[] = [];
  const autoMerged: ElementId[] = [];
  const conflicts: MergeConflict[] = [];
  const seen = new Set<ElementId>();
  /** Read once, and only when a made plan was deleted on the receiving side. */
  let incomingWords: ReadonlySet<string> | undefined;

  // Index live Main schedule views and viewports so newly-added branch documents
  // cannot silently duplicate or stack on top of Main's schedules on the same sheet.
  const mainScheduleViewById = new Map<ElementId, ViewElement>();
  const mainViewportById = new Map<ElementId, Viewport>();
  const mainTablesById = new Map<ElementId, DrawingItem>();
  const collectMainDoc = (el: BimElement | null): void => {
    if (!el) return;
    if (el.kind === "view" && el.viewType === "schedule" && !el.deleted) {
      mainScheduleViewById.set(el.id, el);
    } else if (el.kind === "viewport" && !el.deleted) {
      mainViewportById.set(el.id, el);
    } else if (el.kind === "drawing_item" && isPlacement(el)) {
      mainTablesById.set(el.id, el);
    }
  };
  if (mainElements) {
    for (const el of mainElements) collectMainDoc(el);
  }
  for (const mid of mainSet) collectMainDoc(main(mid));
  // Compare with the paper as this merge leaves it. A view the branch took off a sheet and placed again under a new id
  // is one placement, and a schedule it moved is no longer in the old spot.
  const landed = new Set<ElementId>();
  const removedPlacements = new Set<string>();
  for (const id of changedOnBranch) {
    if (base.uncertainLandings?.has(id) || (reviewReverts && mainSet.has(id))) continue;
    const before = base(id);
    if (before?.kind !== "viewport" && before?.kind !== "view") continue;
    // Changed on both sides: the merge below decides, so Main's stands.
    if (mainSet.has(id) && !sameMergeContent(main(id), before)) continue;
    const after = branch(id);
    landed.add(id);
    if (after?.kind === "viewport" && !after.deleted) {
      if (mainViewportById.has(id)) mainViewportById.set(id, after);
    } else if (before.kind === "viewport") {
      mainViewportById.delete(id);
      removedPlacements.add(`${before.sheetId}|${before.viewId}`);
    } else if (after?.kind === "view" && !after.deleted && after.viewType === "schedule") {
      if (mainScheduleViewById.has(id)) mainScheduleViewById.set(id, after);
    } else {
      mainScheduleViewById.delete(id);
    }
  }
  const lookupMainView = (vid: ElementId): ViewElement | null => {
    const cached = mainScheduleViewById.get(vid);
    if (cached) return cached;
    const el = main(vid);
    return el?.kind === "view" && !el.deleted ? el : null;
  };

  for (const id of changedOnBranch) {
    if (seen.has(id)) continue;
    seen.add(id);
    const theirs = branch(id);
    const baseEl = base(id);
    if (base.uncertainLandings?.has(id)) {
      const ours = main(id);
      if (sameMergeContent(ours, theirs)) alreadyOnMain.push(id);
      else conflicts.push({
        elementId: id,
        kind: !theirs ? "deleted_on_branch" : !ours ? "deleted_on_main" : "both_modified",
        words: `${mergeElementName(theirs ?? ours, id)} has more than one possible base after an older merge. Choose which version to keep before merging again.`,
      });
      continue;
    }
    if (sameMergeContent(baseEl, theirs)) {
      // Branch edited and later reverted this element back to its base state:
      // net no-op on the branch, so keep Main's state without conflict.
      alreadyOnMain.push(id);
      continue;
    }
    // A landed deletion can leave Main at the new base even though its history
    // touched this id. Restoring a document still needs the duplicate checks.
    const ours = mainSet.has(id) ? main(id) : baseEl;
    if (ours === baseEl || sameMergeContent(baseEl, ours)) {
      // After a source rebase we may be comparing from before a prior landing.
      // A net-zero edit can then be the target removing work it received.
      if (reviewReverts && mainSet.has(id)) {
        conflicts.push({
          elementId: id,
          kind: ours === null ? "deleted_on_main" : "both_modified",
          words: `${receiving} restored ${id} to its earlier state. The previous merge base cannot be verified. Keep that choice or explicitly accept the change from ${incoming}.`,
        });
        continue;
      }
      if (isNewlyAddedLiveRecord(baseEl, theirs) && theirs !== null) {
        if (theirs.kind === "view" && theirs.viewType === "schedule") {
          const dup = findDuplicateScheduleView(theirs, [...mainScheduleViewById.values()]);
          if (dup) {
            conflicts.push({
              elementId: id,
              kind: "duplicate_document",
              duplicateOfElementId: dup.id,
              words: `${receiving} already has a matching schedule view "${dup.name}" (${dup.id}); adding "${theirs.name}" (${id}) from ${incoming} would create a duplicate schedule. Remove the duplicate ${onIncoming} or resolve the conflict before merging.`,
            });
            continue;
          }
        } else if (theirs.kind === "viewport") {
          const rawBranchView = branch(theirs.viewId) ?? lookupMainView(theirs.viewId);
          const branchView = rawBranchView?.kind === "view" && !rawBranchView.deleted ? rawBranchView : null;
          const mainSheetEl = main(theirs.sheetId);
          const sheetLabel = mainSheetEl?.kind === "sheet" ? `sheet ${mainSheetEl.number}` : `sheet ${theirs.sheetId}`;
          const dupVp = findDuplicateOrOverlappingViewport(theirs, branchView, [...mainViewportById.values()], lookupMainView);
          if (dupVp) {
            conflicts.push({
              elementId: id,
              kind: "duplicate_document",
              duplicateOfElementId: dupVp.viewport.id,
              words: duplicateViewportWords(theirs, branchView, dupVp.viewport, lookupMainView(dupVp.viewport.viewId), sheetLabel, dupVp.reason, sides),
            });
            continue;
          }
          // Fallback when `mainViewports` didn't include a pre-fork viewport, but `main(sheetId)` lists its views.
          if (branchView?.viewType === "schedule" && mainSheetEl?.kind === "sheet" && !mainSheetEl.deleted) {
            let dupSheetView: ViewElement | null = null;
            for (const vid of mainSheetEl.viewIds) {
              if (removedPlacements.has(`${mainSheetEl.id}|${vid}`)) continue;
              const existingView = lookupMainView(vid);
              if (existingView && (vid === theirs.viewId || isEquivalentScheduleView(existingView, branchView))) {
                dupSheetView = existingView;
                break;
              }
            }
            if (dupSheetView) {
              conflicts.push({
                elementId: id,
                kind: "duplicate_document",
                duplicateOfElementId: dupSheetView.id,
                words: `${receiving} already placed matching schedule "${dupSheetView.name}" (${dupSheetView.id}) on ${sheetLabel}; adding "${branchView.name}" (viewport ${id}) from ${incoming} would duplicate it on the same sheet. Remove the duplicate ${onIncoming} or resolve the conflict before merging.`,
              });
              continue;
            }
          }
        }
      }
      writes.push({ elementId: id, record: theirs });
      continue;
    }
    if (sameMergeContent(ours, theirs)) {
      alreadyOnMain.push(id);
      continue;
    }
    if (keepsReceivingFloorPlan(baseEl, ours, theirs, () => (incomingWords ??= wordsIn(changedOnBranch, branch)).has(id))) {
      alreadyOnMain.push(id);
      continue;
    }
    const kind = conflictKindOf(baseEl, ours, theirs);
    if (baseEl !== null && ours !== null && theirs !== null && baseEl.kind === ours.kind && baseEl.kind === theirs.kind) {
      const { merged, byPath } = mergeFields(baseEl, ours, theirs, reviewReverts);
      if (byPath?.size === 0) {
        const mergedRecord = rebuilt(ours, merged);
        if (sameMergeContent(mergedRecord, ours)) {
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
        ...(byPath ? { fields: Array.from(byPath.values(), (item) => item.field) } : {}),
        words: conflictWords(id, baseEl, ours, theirs, sides),
      });
      continue;
    }
    conflicts.push({ elementId: id, kind, words: conflictWords(id, baseEl, ours, theirs, sides) });
  }
  if (writes.some((w) => isPlacement(w.record))) {
    const delta = new Map(writes.map((w) => [w.elementId, w.record] as const));
    const proposedView: ElementAt = (id) => delta.has(id) ? delta.get(id) ?? null : lookupMainView(id) ?? branch(id);
    const mixed = mixedScheduleConflicts([...mainViewportById.values(), ...mainTablesById.values()], main, proposedView, writes);
    if (mixed.length) {
      const blocked = new Set(mixed.map((c) => c.elementId));
      conflicts.push(...mixed);
      removeFrom(writes, (w) => blocked.has(w.elementId));
      removeFrom(autoMerged, (id) => blocked.has(id));
    }
  }
  // #1402: a removal one side makes must not strand records the other side still uses.
  const refs = danglingReferenceConflicts({ base, ours: main, changedOnOurs: mainSet, writes, alreadyConflicting: new Set(conflicts.map((c) => c.elementId)), ...(sides ? { sides } : {}) });
  if (refs.conflicts.length > 0) {
    conflicts.push(...refs.conflicts);
    const blocked = new Set<ElementId>(refs.blocked);
    for (const c of keptPlacementConflicts([...refs.blocked].filter((id) => landed.has(id)), main, branch, writes, sides)) {
      if (blocked.has(c.elementId)) continue;
      conflicts.push(c);
      blocked.add(c.elementId);
    }
    removeFrom(writes, (w) => blocked.has(w.elementId));
    removeFrom(autoMerged, (id) => blocked.has(id));
  }
  const merged = connections ? mergeConnections(base, main, connections.branch, connections.main, conflicts, sides) : { add: [], remove: [] };
  return {
    writes,
    addConnections: merged.add,
    removeConnections: merged.remove,
    alreadyOnMain,
    ...(autoMerged.length > 0 ? { autoMerged } : {}),
    conflicts: identifyMergeConflicts(conflicts.map(boundedConflict), (id) => branch(id) ?? main(id) ?? base(id)),
  };
}

/**
 * Resolves conflicts from `threeWayMerge` using explicit per-element or per-field
 * resolutions supplied by a person or AI agent (`choose: "ours" | "theirs" | "custom"`).
 * Any conflict not covered by `resolutions` remains in `conflicts`.
 */
export function resolveThreeWayMerge(
  base: MergeBase,
  main: ElementAt,
  branch: ElementAt,
  changedOnBranch: readonly ElementId[],
  changedOnMain: ReadonlySet<ElementId> | readonly ElementId[],
  resolutions: readonly MergeResolution[],
  connections?: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges },
  mainElements?: Iterable<BimElement>,
  sides?: MergeSideNames,
): ThreeWayMerge {
  // A caller may pass a one-shot iterator. Keep it available for checking custom placements.
  const documents = mainElements && resolutions.length > 0 && !Array.isArray(mainElements) ? [...mainElements] : mainElements;
  const initial = threeWayMerge(base, main, branch, changedOnBranch, changedOnMain, connections, documents, sides);
  const resolved = resolveMergeConflicts(initial, { base, main, branch, changedOnMain, resolutions, ...(documents ? { mainElements: documents } : {}), ...(sides ? { sides } : {}) });
  if (!resolutions.length || resolved.conflicts.length) return resolved;
  const joints = resolvedJointConflicts(main, resolved.writes);
  if (!joints.blocked.size) return resolved;
  return {
    ...resolved,
    writes: resolved.writes.filter(w => !joints.blocked.has(w.elementId)),
    autoMerged: (resolved.autoMerged ?? []).filter(id => !joints.blocked.has(id)),
    conflicts: identifyMergeConflicts(joints.conflicts.map(boundedConflict), id => branch(id) ?? main(id) ?? base(id)),
  };
}

/**
 * Settles the conflicts of a `threeWayMerge` result already computed (the
 * same inputs it was computed from) with `resolutions`, the same way
 * `resolveThreeWayMerge` does. For a caller that also reads the unresolved
 * result, so the merge isn't computed twice. `mainElements` is read more than
 * once: pass an array, never a one-shot iterator. Pass the same `sides` the
 * merge was computed with, so the words name the same branches.
 */
export function resolveMergeConflicts(
  initial: ThreeWayMerge,
  input: {
    readonly base: ElementAt;
    readonly main: ElementAt;
    readonly branch: ElementAt;
    readonly changedOnMain: ReadonlySet<ElementId> | readonly ElementId[];
    readonly resolutions: readonly MergeResolution[];
    readonly mainElements?: Iterable<BimElement>;
    readonly sides?: MergeSideNames;
  },
): ThreeWayMerge {
  const { base, main, branch, changedOnMain, resolutions, sides } = input;
  const documents = input.mainElements;
  if (resolutions.length === 0 || initial.conflicts.length === 0) return initial;

  const byElement = new Map<ElementId, MergeResolution[]>();
  for (const r of resolutions) {
    if (!hasMergeResolutionValue(r)) continue;
    const list = byElement.get(r.elementId) ?? [];
    list.push(r);
    byElement.set(r.elementId, list);
  }

  let writes: MergeWrite[] = [...initial.writes];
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

    const invalidVisibility = (props: unknown) => {
      if (props === undefined || viewVisibilitySchema.safeParse(props).success) return false;
      remainingConflicts.push({
        ...conflict,
        words: `View ${conflict.elementId} needs valid linked display settings and at most ${MAX_VIEW_HIDDEN_ELEMENTS} hidden element IDs. Correct the custom choice or keep one side.`,
      });
      return true;
    };
    const whole = resList.find((r) => !r.field);
    if (whole) {
      if (whole.choose === "ours") {
        alreadyOnMain.push(conflict.elementId);
      } else if (whole.choose === "theirs") {
        writes.push({ elementId: conflict.elementId, record: theirs });
      } else if (whole.choose === "custom") {
        const record = (whole.value ?? null) as BimElement | null;
        if (record !== null && (!isPlainRecord(record) || !validJointFields(record))) {
          remainingConflicts.push({ ...conflict, words: "Give each connected port a complete elementId and port, then preview again." });
          continue;
        }
        if (record?.kind === "view" && invalidVisibility(record.props)) continue;
        if (conflict.kind === "duplicate_document" && record !== null) {
          // A whole-record replacement must identify the same document. Reject
          // incomplete edits before the overlap check reads a name or frame.
          const valid = record.id === conflict.elementId && record.kind === theirs?.kind && (
            (record.kind === "view" && record.viewType === "schedule" && typeof record.name === "string" && record.name.trim().length > 0) ||
            (record.kind === "viewport" && typeof record.viewId === "string" && typeof record.sheetId === "string" &&
              [record.center?.x, record.center?.y, record.size?.x, record.size?.y].every(Number.isFinite)) ||
            (record.kind === "drawing_item" && theirs?.kind === "drawing_item" &&
              record.points?.length === 1 && [record.points[0]?.x, record.points[0]?.y].every(Number.isFinite) &&
              sameValue({ ...record, points: theirs.points }, theirs))
          );
          if (!valid) {
            remainingConflicts.push({ ...conflict, words: `Supply the complete schedule, viewport or relocated table with its original id, or keep ${sides ? `the copy on ${sides.receiving} ("ours")` : "Main"}.` });
            continue;
          }
        }
        writes.push({ elementId: conflict.elementId, record });
      }
      continue;
    }

    if (baseEl && ours && theirs && conflict.fields && conflict.fields.length > 0) {
      let { merged, byPath } = mergeFields(baseEl, ours, theirs);
      // A restored field may also be offered for review. Rebuild that
      // preview only if its additional choices are actually needed.
      if (byPath && conflict.fields.some((fc) => !byPath?.has(fc.path))) {
        ({ merged, byPath } = mergeFields(baseEl, ours, theirs, true));
      }
      const choices = new Map<string, MergeResolution>();
      for (const choice of resList) {
        if (choice.field && !choices.has(choice.field)) choices.set(choice.field, choice);
      }
      const unresolvedFields: MergeFieldConflict[] = [];
      for (const fc of conflict.fields) {
        const match = choices.get(fc.path);
        const slot = byPath?.get(fc.path);
        if (!match || !slot || !sameValue(slot.field.base, fc.base) || !sameValue(slot.field.ours, fc.ours) || !sameValue(slot.field.theirs, fc.theirs)) {
          unresolvedFields.push(fc);
          continue;
        }
        const chosen = match.choose === "ours" ? slot.ours : match.choose === "theirs" ? slot.theirs : match.value;
        if (chosen === undefined) delete slot.target[slot.key];
        else slot.target[slot.key] = chosen;
      }
      if (unresolvedFields.length === 0) {
        if (resList.some(r => r.choose === "custom")) {
          if (!validJointFields(merged)) {
            remainingConflicts.push({ ...conflict, words: "Give each connected port a complete elementId and port, then preview again." });
            continue;
          }
          if (merged.kind === "view" && invalidVisibility(merged.props)) continue;
        }
        autoMerged.push(conflict.elementId);
        writes.push({ elementId: conflict.elementId, record: rebuilt(ours, merged) });
      } else {
        remainingConflicts.push({ ...conflict, fields: unresolvedFields });
      }
      continue;
    }

    remainingConflicts.push(conflict);
  }

  // A duplicate lives under a different id. Writing the branch record alone
  // cannot replace that Main record. Recheck the chosen documents together so
  // a renamed view or relocated viewport can still resolve the conflict.
  const duplicateIds = new Set(initial.conflicts.filter((c) => c.kind === "duplicate_document").map((c) => c.elementId));
  const chosen = writes.filter((w) => duplicateIds.has(w.elementId)).map((w) => w.elementId);
  if (chosen.length > 0) {
    const proposed = new Map(writes.map((w) => [w.elementId, w.record] as const));
    const readProposed: ElementAt = (id) => proposed.has(id) ? proposed.get(id) ?? null : main(id);
    const blocked = new Set<ElementId>();
    for (const id of chosen) {
      const viewport = readProposed(id);
      if (viewport?.kind !== "viewport" || viewport.deleted) continue;
      const view = readProposed(viewport.viewId);
      if (view?.kind === "view" && !view.deleted) continue;
      // A branch-only schedule may have been discarded by choosing Main.
      blocked.add(id);
      remainingConflicts.push({
        elementId: id, kind: "duplicate_document",
        words: `Viewport ${id} needs view ${viewport.viewId}. Keep the view too or discard its viewport.`,
      });
    }
    // A separate conflict may have been resolved by deleting the old table.
    const deleted = new Set(writes.filter(({ record }) => !record || ("deleted" in record && record.deleted)).map((w) => w.elementId));
    const retained: ElementAt = (id) => deleted.has(id) ? null : main(id);
    const retainedDocs = documents && deleted.size ? [...documents].filter((el) => !deleted.has(el.id)) : documents;
    const rechecked = threeWayMerge(base, retained, readProposed, chosen.filter((id) => !blocked.has(id)), changedOnMain, undefined, retainedDocs, sides);
    for (const c of rechecked.conflicts) blocked.add(c.elementId);
    for (const c of rechecked.conflicts) {
      const still = sides
        ? ` Keeping the copy on ${sides.incoming} still creates a duplicate. Choose "ours" or change the document on ${sides.incoming} first.`
        : " Keeping the branch copy still creates a duplicate. Choose Main or change the branch document first.";
      remainingConflicts.push({ ...c, words: c.words + still });
    }
    removeFrom(writes, (w) => blocked.has(w.elementId));
  }

  // A resolution that takes a removal back ("theirs") still can't strand what the receiving side uses (#1402).
  const refs = danglingReferenceConflicts({ base, ours: main, changedOnOurs: changedOnMain, writes, alreadyConflicting: new Set(remainingConflicts.map((c) => c.elementId)), ...(sides ? { sides } : {}) });
  if (refs.conflicts.length > 0) {
    remainingConflicts.push(...refs.conflicts);
    removeFrom(writes, (w) => refs.blocked.has(w.elementId));
    removeFrom(autoMerged, (id) => refs.blocked.has(id));
  }
  // A move that looked certain can itself conflict (for example with a
  // legacy table). Compare added schedules against the actual positions
  // left by the choices, including a custom move or a move kept out.
  const retained = new Map<ElementId, BimElement | null>();
  for (const { elementId } of initial.conflicts) {
    const prior = main(elementId);
    if (prior?.kind === "viewport" || (prior?.kind === "view" && prior.viewType === "schedule")) retained.set(elementId, prior);
  }
  if (retained.size) {
    for (const { elementId, record } of writes) if (retained.has(elementId)) retained.set(elementId, record);
    const effective: ElementAt = (id) => retained.has(id) ? retained.get(id) ?? null : main(id);
    const overlap = keptPlacementConflicts(retained.keys(), effective, branch, writes, sides);
    if (overlap.length) {
      remainingConflicts.push(...overlap);
      const blocked = new Set(overlap.map((c) => c.elementId));
      writes = writes.filter((w) => !blocked.has(w.elementId));
    }
  }
  return {
    writes,
    addConnections: initial.addConnections,
    removeConnections: initial.removeConnections,
    alreadyOnMain,
    ...(autoMerged.length > 0 ? { autoMerged } : {}),
    conflicts: identifyMergeConflicts(remainingConflicts.map(boundedConflict), (id) => branch(id) ?? main(id) ?? base(id)),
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

/** The hash of one record as it stands, for `partDeltaDigest`. */
export function mergeRecordDigest(record: BimElement): string {
  return sha256HexOf(canonicalize(record));
}

/**
 * A part's delta digest (the product owner's answer 2): SHA-256 over the branch's base
 * revision and the part's sorted element ids, each with the hash of its
 * branch-side canonical record (null when the branch removed it). An
 * approval names it; any change inside the part changes it, a change
 * elsewhere doesn't. It is what a round 9 signature on an approval covers.
 *
 * A record that already landed once and changed again also names the target
 * revision it landed as (`landedAt`), so an approval of an earlier landing
 * never counts for a later one, such as deleting the same record twice.
 */
export function partDeltaDigest(
  part: Pick<MergePart, "elementIds">,
  baseRevision: number,
  branchRecord: (id: ElementId) => BimElement | null,
  landedAt?: (id: ElementId) => number | undefined,
  /** `mergeRecordDigest` of a record, when the caller has worked it out already. */
  digestOf: (record: BimElement) => string = mergeRecordDigest,
): string {
  const ids = [...part.elementIds].sort();
  const elements = ids.map((id) => {
    const record = branchRecord(id);
    const landed = landedAt?.(id);
    return [id, record === null ? null : digestOf(record), ...(landed === undefined ? [] : [landed])];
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
  "branchApprovals",
  "branchReviewRules",
] as const;

type ModelSettingsKey = (typeof MODEL_SETTINGS_KEYS)[number];

const REPORTING_SETTINGS_KEYS = new Set<string>(["unitSystem", "strictProvenance"]);

function normalizeSettingValue(settings: ModelSettings, key: ModelSettingsKey): unknown {
  const raw = settings[key];
  if (key === "unitSystem") return raw ?? "imperial";
  if (key === "strictProvenance") return raw ?? false;
  if (key === "branchApprovals") return raw ?? DEFAULT_BRANCH_APPROVALS;
  if (key === "branchReviewRules") return branchReviewRulesOf(settings);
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

/** `agreedRecord` for model settings: each key both sides held after a landing, else the prior value. */
export function agreedSettings(prior: ModelSettings, main: ModelSettings, branch: ModelSettings): ModelSettings {
  const out: Record<string, unknown> = { ...prior };
  for (const key of MODEL_SETTINGS_KEYS) {
    if (!sameValue(normalizeSettingValue(main, key), normalizeSettingValue(branch, key))) continue;
    if (branch[key] === undefined) delete out[key];
    else out[key] = branch[key];
  }
  return readModelSettings(out);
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
  sides?: MergeSideNames,
  reviewRestoredKeys?: ReadonlySet<string>,
): SettingsMergeResult {
  const resList = resolutions.filter((r) => r.elementId === MODEL_SETTINGS_MERGE_ID && hasMergeResolutionValue(r));
  const wholeRes = resList.find((r) => !r.field);
  const rawOut: Record<string, unknown> = { ...ours };
  const changedKeys: string[] = [];
  const autoMergedKeys: string[] = [];
  const alreadyOnMainKeys: string[] = [];
  const conflictFields: MergeFieldConflict[] = [];

  for (const key of MODEL_SETTINGS_KEYS) {
    // The target owns its approval and review-submission policies. A branch snapshot
    // may predate revocation on Main and must never carry permission through a merge.
    if (key === "branchApprovals" || key === "branchReviewRules") continue;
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
    if (!oChanged && !reviewRestoredKeys?.has(key)) {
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
      ? boundedConflict<MergeConflict>({
          elementId: MODEL_SETTINGS_MERGE_ID,
          kind: "both_modified",
          fields: conflictFields,
          words: sides
            ? `${sides.receiving} and ${sides.incoming} both changed model settings (${conflictFields.map((f) => f.path).join(", ")}), differently. Resolve ${MODEL_SETTINGS_MERGE_ID} with "ours" to keep the settings on ${sides.receiving}, "theirs" to take those on ${sides.incoming}, or "custom", ${PREVIEW_AGAIN}.`
            : `Main and this branch both changed model settings (${conflictFields.map((f) => f.path).join(", ")}), differently. Reconcile them on the branch, then propose again.`,
        })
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

/** `model` with the stored records already in place: the landing's starting point (they stay touched, so they are written and derived). */
function withStoredRecords(model: ModelState, writes: readonly MergeWrite[], stored: ReadonlySet<ElementId>): ModelState {
  const elements = draftElements(model.elements);
  for (const w of writes) if (w.record !== null && stored.has(w.elementId)) elements[w.elementId] = w.record;
  return { ...model, elements };
}

/** Deterministic approval digest for a branch's `ModelSettings` change (`landedAt`: as on `partDeltaDigest`). */
export function settingsDeltaDigest(baseRevision: number, settings: ModelSettings, landedAt?: number): string {
  return sha256HexOf(canonicalize({ baseRevision, settings: readModelSettings(settings), ...(landedAt === undefined ? {} : { landedAt }), v: 1 }));
}

/**
 * Land merged writes on Main as one ordinary revision: the branch's records
 * replace Main's (or remove them), and the branch's connections are made and
 * cut. Every element written is read from Main first, so the commit's read
 * set refuses it when Main moved on underneath.
 *
 * `asStored` names writes the receiving line already stores exactly as written
 * (a rebase carrying a branch's own record that Main never changed; never a
 * removal). The landing starts from Main with those records in place, so the
 * edit gates read them as stored records: a value they already carried
 * round-trips, they are derived like any write, and an issue they already
 * have stays open instead of refusing. They are not read from Main.
 *
 * A landing that turns on an add-on or pins a discipline can bring the work
 * filed under it: refused without the setup, it is read again with it on. Not
 * the other way round, as an add-on's own checks don't refuse the work a
 * branch did before turning it on: they report it from the next edit.
 */
export function landMergePart(
  main: ModelState,
  writes: readonly MergeWrite[],
  connections: { readonly add: readonly Connection[]; readonly remove: readonly Connection[] } = { add: [], remove: [] },
  settings?: ModelSettings,
  asStored: readonly ElementId[] = [],
): ExecuteResult {
  const land = () => landRecords(main, writes, connections, settings, asStored);
  const setup = new Set(writes.flatMap((w) => (turnsOnSetup(w.record) ? [w.elementId] : [])));
  const inSettings = settings !== undefined && addonsPinnedBy(main.settings, settings).length > 0;
  if (setup.size === writes.length || (setup.size === 0 && !inSettings)) return land();
  const without = guard(land);
  if (without.ok) return without;
  return withModelStatePacks({ ...withStoredRecords(main, writes, setup), ...(settings ? { settings: readModelSettings(settings) } : {}) }, land);
}

function landRecords(
  main: ModelState,
  writes: readonly MergeWrite[],
  connections: { readonly add: readonly Connection[]; readonly remove: readonly Connection[] },
  settings: ModelSettings | undefined,
  asStored: readonly ElementId[],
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

  const settled: ModelState = settingsChanged && nextSettings !== undefined ? { ...main, settings: nextSettings } : main;
  const recorded = asStored.length > 0 ? new Set(writes.filter((w) => w.record !== null).map((w) => w.elementId)) : null;
  const stored = new Set(recorded ? asStored.filter((id) => recorded.has(id)) : []);
  const workingBase = stored.size > 0 ? withStoredRecords(settled, writes, stored) : settled;
  const reader = new TrackedReader(workingBase);
  const working = draftElements(workingBase.elements);
  const touched: ElementId[] = [];
  const removed: ElementId[] = [];
  for (const w of writes) {
    if (stored.has(w.elementId)) {
      touched.push(w.elementId);
      continue;
    }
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
    ...(stored.size > 0 ? { storedIds: [...stored] } : {}),
  });
  if (!landed.ok) return landed;
  const phase = mergedPhaseOrderProblem(stored.size > 0 ? workingBase : main, landed.model, [...touched, ...removed]);
  if (phase) return { ok: false, error: { code: "invalid_value", message: `This merge would leave an invalid phase order. ${phase.message} Change the element's phases or their order, then merge again.`, elementIds: [phase.id] } };
  return landed;
}
