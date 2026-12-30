import { AgentSessionError, type AgentEditResult } from "@permitzip/bim-sync";

/** How every MutinyBIM tool answers: JSON an agent reads, and plain lines it can repeat verbatim. */

/**
 * Payloads larger than this switch from indented (`null, 2`) to compact JSON
 * to avoid burning 35–53% of agent context on indentation whitespace.
 */
export const COMPACT_JSON_THRESHOLD_CHARS = 4_000;

export function stringifyToolJson(value: unknown, compactThreshold = COMPACT_JSON_THRESHOLD_CHARS): string {
  const compact = JSON.stringify(value);
  if (compact === undefined) return "null";
  if (compact.length > compactThreshold) return compact;
  // Indentation alone can take a deeply nested preview past the same budget.
  const indented = JSON.stringify(value, null, 2);
  return indented.length > compactThreshold ? compact : indented;
}

export function text(value: unknown) {
  return { content: [{ type: "text" as const, text: stringifyToolJson(withRefusalShape(value)) }] };
}

const REFUSED = new Set<unknown>(["refused", "would_refuse", "would_be_refused", "conflict"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every refusal an agent reads carries the rule's `code` and the
 * `element_ids` involved, whichever tool built it (the kernel always names
 * them; some tools dropped them on the way out).
 */
export function withRefusalShape(value: unknown): unknown {
  if (!isRecord(value) || !REFUSED.has(value.status)) return value;
  const { elementIds, ...rest } = value;
  const ids = Array.isArray(rest.element_ids) ? rest.element_ids : Array.isArray(elementIds) ? elementIds : [];
  const code = typeof rest.code === "string" ? rest.code : value.status === "conflict" ? "conflict" : "refused";
  return { ...rest, code, ...cappedElementIds(ids) };
}

/** "Not sent: <why>. Nothing changed." for an edit refused before it reached the model server. */
export function notSent(why: string): string {
  return `Not sent: ${why.replace(/\.$/, "")}. Nothing changed.`;
}

export function failure(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/**
 * How much of a large edit an answer echoes. A script that draws a site or a
 * typical floor saves hundreds of elements in one step; the answer names a
 * few and counts the rest, so the answer scales with the sample size
 * rather than the model size. Ordinary small edits answer as before.
 */
/** Changed ids the message names before "… and N more". */
export const MESSAGE_CHANGED_IDS = 10;
/** Changed ids `changedIds` lists before it is cut (with `changedIdCount` the true total). */
export const MAX_CHANGED_IDS = 50;
/** Summary lines kept as they are; a longer summary collapses repeated lines. */
export const SUMMARY_LINES_AS_IS = 12;
/** Summary lines an answer lists after collapsing, before "… and N more". */
export const MAX_SUMMARY_LINES = 20;
/** One summary line's length before it is cut. */
export const MAX_SUMMARY_LINE_CHARS = 300;

type Saved = Extract<AgentEditResult, { status: "saved" }>;

/** Keep whole ids in first-seen order. Repeated mentions do not use up the sample. */
function sampleIds<T extends string>(ids: readonly T[]) {
  const distinct = [...new Set(ids)];
  return { ids: distinct.slice(0, MAX_CHANGED_IDS), total: distinct.length };
}

/** Refusals can also come from a script check before a model edit is submitted. */
export function cappedElementIds(ids: readonly string[]) {
  const sample = sampleIds(ids);
  return {
    element_ids: sample.ids,
    ...(sample.total > sample.ids.length ? { elementIdCount: sample.total } : {}),
  };
}

/**
 * Only identical lines can be counted together. Different numbers can be
 * identifiers, different quantities or unrelated levels. A range loses that
 * distinction and could imply work on intermediate floors that never happened.
 */
function summaryFacts(lines: readonly string[]) {
  const fold = lines.length > SUMMARY_LINES_AS_IS;
  const counts = new Map<string, number>();
  if (fold) for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  const groups = fold ? [...counts.keys()] : lines;
  const more = groups.length > MAX_SUMMARY_LINES ? groups.length - (MAX_SUMMARY_LINES - 1) : 0;
  let truncated = more > 0;
  const shown = groups.slice(0, groups.length - more).map((line) => {
    const count = counts.get(line) ?? 1;
    const suffix = count > 1 ? ` ×${count}` : "";
    if (line.length + suffix.length <= MAX_SUMMARY_LINE_CHARS) return line + suffix;
    truncated = true;
    // Include the ellipsis and count in the limit and never split a surrogate pair.
    let end = MAX_SUMMARY_LINE_CHARS - suffix.length - 1;
    if (line.charCodeAt(end - 1) >= 0xd800 && line.charCodeAt(end - 1) <= 0xdbff) end--;
    return `${line.slice(0, end)}…${suffix}`;
  });
  if (more) shown.push(`… and ${more} more different lines`);
  return {
    summary: shown,
    ...(fold || truncated ? { summaryLineCount: lines.length } : {}),
    ...(truncated ? { summaryTruncated: true } : {}),
  };
}

export function compactSummary(lines: readonly string[]): readonly string[] {
  return summaryFacts(lines).summary;
}

/** "a, b, c" or, past MESSAGE_CHANGED_IDS, the first ten and "… and N more". */
function changedWords(ids: readonly string[], total: number): string {
  if (total <= MESSAGE_CHANGED_IDS) return ids.join(", ");
  return `${ids.slice(0, MESSAGE_CHANGED_IDS).join(", ")} … and ${total - MESSAGE_CHANGED_IDS} more (${total} in all)`;
}

/** Everything a save changed: elements, then settings and connections, which have no element id of their own. */
function allChangedWords(result: Saved, changed: ReturnType<typeof sampleIds>): string {
  const { changedSettings, changedConnections } = result;
  const more = [
    changedSettings && `model settings${changedSettings.length ? ` (${changedSettings.join(", ")})` : ""}`,
    changedConnections?.made ? `${changedConnections.made} connection${changedConnections.made === 1 ? "" : "s"} made` : undefined,
    changedConnections?.cut ? `${changedConnections.cut} connection${changedConnections.cut === 1 ? "" : "s"} cut` : undefined,
  ].filter(Boolean);
  return changed.total === 0 && more.length ? more.join("; ") : [changedWords(changed.ids, changed.total), ...more].join("; ");
}

/** Older save results may have confirmed writes but no settings or connection summary. */
function savedChanges(result: Saved, changed: ReturnType<typeof sampleIds>): string {
  if (result.changesUnread) return "What it changed couldn't be read back. Read the model before sending this again.";
  if (changed.total || result.changedSettings || result.changedConnections?.made || result.changedConnections?.cut) {
    return `Changed: ${allChangedWords(result, changed)}.`;
  }
  const writes = result.confirmedWrites;
  const connections = writes && (writes.addedConnectionIds.length > 0 || writes.removedConnectionIds.length > 0);
  if (writes?.modelSettingsChanged) return connections ? "Model settings and connections changed." : "Model settings changed.";
  if (connections) return "Connections changed.";
  return "No changed element IDs were reported.";
}

function savedLine(result: Saved, changed = sampleIds(result.changedIds), info = summaryFacts(result.summary ?? [])): string {
  const n = info.summaryLineCount;
  const said = n !== undefined
    ? ` See summary (${n} original line${n === 1 ? "" : "s"}${info.summaryTruncated ? ", truncated" : ""}).`
    : info.summary.length ? ` ${info.summary.join(". ")}.` : "";
  return `Saved as Rev ${result.revision}${result.rebased ? " (applied on top of newer changes that did not overlap)" : ""}. ${savedChanges(result, changed)}${said}${openIssuesLine(result.openIssues)}`;
}

/** Plain-language line an agent (and the tool card) can repeat verbatim. */
export function describeEditResult(result: AgentEditResult): string {
  switch (result.status) {
    case "saved":
      return savedLine(result);
    case "conflict":
      return `Not saved: ${result.message}${result.withRevision !== null ? ` (Rev ${result.withRevision})` : ""}. Read the model again at Rev ${result.latestRevision}; ask before overriding someone else's change.`;
    case "refused":
      return `Not saved: ${result.message}. Nothing changed.`;
    case "not_saved_yet":
      return `Not saved yet: ${result.message}`;
  }
}

/** Issues open before an edit that it left alone: said once, so a saved edit isn't read as "the model is clean". */
function openIssuesLine(issues: readonly { readonly message: string; readonly elementIds: readonly string[] }[] | undefined): string {
  if (!issues || issues.length === 0) return "";
  const [first] = issues;
  const more = issues.length > 1 ? ` and ${issues.length - 1} more` : "";
  return ` The model still has ${issues.length} open issue${issues.length === 1 ? "" : "s"} from before this edit (${first?.message}${more}); fix ${issues.length === 1 ? "it" : "them"} with edits to those elements (bim_validation_issues lists them).`;
}

/**
 * The saved edit's ids and summary as an answer carries them: as they are
 * within the caps; past them `changedIds` keeps its name and type with the
 * first MAX_CHANGED_IDS, `changedIdCount` is the true total, and `summary`
 * is folded (`summaryLineCount` the lines it had).
 */
function cappedFacts(result: Saved, modelId: string) {
  const { changedIds, summary, confirmedWrites, openIssues, savedSnapshot, ...rest } = result;
  const changed = sampleIds(changedIds);
  const info = summaryFacts(summary ?? []);
  return {
    ...rest,
    changedIds: changed.ids,
    ...(changed.total > changed.ids.length ? {
      changedIdCount: changed.total,
      changedIdsTruncated: true,
      changed_ids_hint: `changedIds lists the first ${changed.ids.length} of ${changed.total}. Check the changes for Rev ${result.revision} (model ${modelId}) in history. bim_query_elements can read surviving elements, but cannot identify removed ids.`,
    } : {}),
    ...(summary !== undefined ? info : {}),
    ...(confirmedWrites ? { confirmedWrites: cappedWrites(confirmedWrites) } : {}),
    message: savedLine(result, changed, info),
    model_id: modelId,
    ...(openIssues ? { open_issues: openIssues.length } : {}),
    ...(savedSnapshot ? { save_receipt: { kind: "confirmed_model_save", model_id: savedSnapshot.modelId, committed_revision: result.revision, basis: "authority_snapshot" } } : {}),
  };
}

type Writes = NonNullable<Saved["confirmedWrites"]>;
const WRITE_LISTS = ["updatedIds", "removedIds", "addedConnectionIds", "removedConnectionIds"] as const;

/** Observed writes as an answer carries them: a list past MAX_CHANGED_IDS is cut, its true length beside it. */
export type CappedWrites = Writes & { readonly [K in (typeof WRITE_LISTS)[number] as `${K}Count`]?: number };

function cappedWrites(writes: Writes): CappedWrites {
  const out: Record<string, unknown> = { ...writes };
  for (const key of WRITE_LISTS) {
    const { ids, total } = sampleIds(writes[key] as readonly string[]);
    out[key] = ids;
    if (total > ids.length) out[`${key}Count`] = total;
  }
  return out as CappedWrites;
}

/** An edit's answer as tools return it. Open issues as a count: the message names the first, bim_validation_issues reads them all. */
export function editResultBody(result: AgentEditResult, modelId: string) {
  if (result.status !== "saved") {
    // A refusal or conflict names the elements involved: the first MAX_CHANGED_IDS, and how many in all.
    if (!("elementIds" in result)) return { ...result, message: describeEditResult(result), model_id: modelId };
    const { ids, total } = sampleIds(result.elementIds);
    return { ...result, elementIds: ids, ...(total > ids.length ? { elementIdCount: total } : {}), message: describeEditResult(result), model_id: modelId };
  }
  return cappedFacts(result, modelId);
}

export function explain(err: unknown, tool: string) {
  console.error(`[mcp:${tool}] failed`, err);
  if (err instanceof AgentSessionError) {
    const lead = err.code === "denied" ? "The model server refused access" : "Could not reach the model server";
    return failure(`${lead}: ${err.message}`);
  }
  return failure(err instanceof Error ? err.message : `Unexpected error in ${tool}`);
}
