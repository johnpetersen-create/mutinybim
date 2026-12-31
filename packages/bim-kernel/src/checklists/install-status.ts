// SPDX-License-Identifier: Apache-2.0
import { takesInstallStatus } from "../construction/commands";
import {
  INSTALL_BY_MAX_LENGTH,
  INSTALL_NOTE_MAX_LENGTH,
  installStatusOn,
  nextInstallRecord,
  readInstallRecord,
  type InstallStatus,
} from "../construction/install-status";
import { isPlannedDate } from "../construction/stage-dates";
import { fieldProviderRegistry } from "../fields/providers";
import type { Registry } from "../registry/types";
import type { BimElement, InstallStatusRecord } from "../types";
import type { Checklist } from "./checklist";
import { matchChecklistElements, type ChecklistTemplate } from "./match";

/**
 * Pure planner that maps checklist inspection outcomes to installed-status
 * updates (#2291 / #2286). Given a checklist (either an expanded `Checklist`
 * or a `ChecklistTemplate`), per-(elementId, checkId) outcomes, and a status
 * day (`on`), it classifies each covered element into:
 *
 * - `eligible`: every required check for the element passed, no conflicting
 *   or invalid outcome exists for it, and `nextInstallRecord` accepts the
 *   transition to `targetStatus` on `on`.
 * - `alreadyAtStatus`: every required check passed and the element is already
 *   recorded at (or past) `targetStatus` on or before `on` (when `!replace`),
 *   so callers emit zero redundant no-op edits.
 * - `blocked`: any check failed, is missing / `not_inspected`, has a
 *   conflicting outcome, has an invalid result entry, or fails the status
 *   transition rule (for example, not yet recorded `installed` before
 *   `inspected`). Never advanced.
 *
 * Fail-closed everywhere: an element with 0 required checklist items is never
 * eligible; duplicate conflicting outcomes block the element; unknown element
 * or check ids and invalid dates are reported explicitly in `problems`.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const CHECKLIST_OUTCOMES = ["pass", "fail", "not_inspected"] as const;
export type ChecklistOutcome = (typeof CHECKLIST_OUTCOMES)[number];

export const CHECKLIST_TARGET_STATUSES = ["inspected", "installed"] as const;
export type ChecklistTargetStatus = (typeof CHECKLIST_TARGET_STATUSES)[number];

/** Canonical check id for the 1-based n-th item in a checklist (`"check_1"`, `"check_2"`, ...). */
export const checklistCheckId = (itemNumber: number): string => `check_${itemNumber}`;

export interface ChecklistCheckRef {
  readonly checkId: string;
  readonly itemNumber: number;
  readonly item: string;
}

/** One inspection check outcome for one element. */
export interface ChecklistCheckResult {
  readonly elementId: string;
  /**
   * Check identifier: canonical id (`"check_1"`), 1-based item number (`"1"`),
   * or the check text from `checklist.items` (case-insensitive).
   */
  readonly checkId: string;
  readonly outcome: ChecklistOutcome;
  /** Optional day this check was recorded (YYYY-MM-DD); must be valid and on or before options.on. */
  readonly on?: string;
  readonly by?: string;
  readonly note?: string;
}

export const CHECKLIST_RESULT_KEYS = Object.freeze([
  "elementId",
  "checkId",
  "outcome",
  "on",
  "by",
  "note",
] as const satisfies readonly (keyof ChecklistCheckResult)[]);

export interface ChecklistInstallStatusOptions {
  /** Status day (YYYY-MM-DD) to record on eligible elements. Never reads the clock. */
  readonly on: string;
  /** Optional recorder (person, crew, or role), at most 80 characters. */
  readonly by?: string;
  /** Optional caller note appended to the provenance note. */
  readonly note?: string;
  /** Target status for eligible elements: `"inspected"` (default) or `"installed"`. */
  readonly targetStatus?: ChecklistTargetStatus;
  /** When true, allow overwriting an existing step at `targetStatus` on another day or recorder. */
  readonly replace?: boolean;
}

export const CHECKLIST_INSTALL_STATUS_OPTION_KEYS = Object.freeze([
  "on",
  "by",
  "note",
  "targetStatus",
  "replace",
] as const satisfies readonly (keyof ChecklistInstallStatusOptions)[]);

export interface ChecklistEligibleElement {
  readonly elementId: string;
  readonly tag: string | null;
  readonly previousStatus: InstallStatus;
  readonly targetStatus: ChecklistTargetStatus;
  readonly passedChecks: readonly string[];
  readonly note: string;
}

export interface ChecklistAlreadyAtStatusElement {
  readonly elementId: string;
  readonly tag: string | null;
  readonly status: InstallStatus;
  readonly recordedOn: string;
  readonly recordedBy: string | null;
}

export interface ChecklistBlockedElement {
  readonly elementId: string;
  readonly tag: string | null;
  readonly currentStatus: InstallStatus;
  readonly passedChecks: readonly string[];
  readonly failedChecks: readonly string[];
  readonly pendingChecks: readonly string[];
  readonly conflictingChecks: readonly string[];
  readonly reasons: readonly string[];
  readonly reason: string;
}

export type ChecklistStatusProblemKind =
  | "unknown_element"
  | "missing_element"
  | "unsupported_element"
  | "unknown_check"
  | "invalid_outcome"
  | "invalid_date"
  | "invalid_result"
  | "conflicting_outcome"
  | "unreadable_status"
  | "placement";

export interface ChecklistStatusProblem {
  readonly kind: ChecklistStatusProblemKind;
  readonly elementId: string | null;
  readonly checkId?: string;
  readonly message: string;
}

export interface ChecklistInstallStatusPlan {
  readonly checklistName: string;
  readonly targetStatus: ChecklistTargetStatus;
  readonly on: string;
  readonly by: string | null;
  readonly checks: readonly ChecklistCheckRef[];
  readonly eligible: readonly ChecklistEligibleElement[];
  readonly alreadyAtStatus: readonly ChecklistAlreadyAtStatusElement[];
  readonly blocked: readonly ChecklistBlockedElement[];
  readonly problems: readonly ChecklistStatusProblem[];
  readonly summary: readonly string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Validate planner options (`{ on, by?, note?, targetStatus?, replace? }`). Returns refusal words or null. */
export function checklistInstallStatusOptionsProblem(options: unknown): string | null {
  if (!isRecord(options)) return "give options as { on, by?, note?, targetStatus?, replace? }";
  const unknown = Object.keys(options).filter((k) => !(CHECKLIST_INSTALL_STATUS_OPTION_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0) {
    return `${unknown.join(", ")} isn't a checklist status option; use ${CHECKLIST_INSTALL_STATUS_OPTION_KEYS.join(", ")}`;
  }
  const on = options.on;
  if (typeof on !== "string" || !isPlannedDate(on)) {
    return `"${String(on ?? "")}" is not a date. Write on as YYYY-MM-DD, for example 2026-12-20`;
  }
  const targetStatus = options.targetStatus;
  if (targetStatus !== undefined && (typeof targetStatus !== "string" || !(CHECKLIST_TARGET_STATUSES as readonly string[]).includes(targetStatus))) {
    return `targetStatus must be ${CHECKLIST_TARGET_STATUSES.join(" or ")}`;
  }
  const by = options.by;
  if (by !== undefined && (typeof by !== "string" || by.trim() === "" || by.trim().length > INSTALL_BY_MAX_LENGTH)) {
    return `by must be 1 to ${INSTALL_BY_MAX_LENGTH} characters`;
  }
  const note = options.note;
  if (note !== undefined && (typeof note !== "string" || note.trim() === "" || note.trim().length > INSTALL_NOTE_MAX_LENGTH)) {
    return `note must be 1 to ${INSTALL_NOTE_MAX_LENGTH} characters`;
  }
  if (options.replace !== undefined && typeof options.replace !== "boolean") {
    return "replace must be true or false";
  }
  return null;
}

/**
 * Format a concise provenance note for `set_install_status`, keeping the
 * passed-check count intact and bounding total length to `INSTALL_NOTE_MAX_LENGTH`.
 */
export function formatChecklistStatusNote(
  checklistName: string,
  passedCount: number,
  totalCount: number,
  callerNote?: string,
): string {
  const cleanName = checklistName.trim().replace(/\s+/g, " ");
  const cleanCaller = callerNote?.trim().replace(/\s+/g, " ") ?? "";
  const badge = ` (${passedCount}/${totalCount} passed)`;
  const full = cleanCaller ? `${cleanName}${badge} — ${cleanCaller}` : `${cleanName}${badge}`;
  if (full.length <= INSTALL_NOTE_MAX_LENGTH) return full;

  if (!cleanCaller) {
    const budget = Math.max(1, INSTALL_NOTE_MAX_LENGTH - badge.length - 1);
    return `${cleanName.slice(0, budget).trimEnd()}…${badge}`;
  }
  const sep = " — ";
  const halfNameBudget = Math.max(16, Math.floor((INSTALL_NOTE_MAX_LENGTH - badge.length - sep.length) * 0.55));
  const keptName = cleanName.length <= halfNameBudget ? cleanName : `${cleanName.slice(0, halfNameBudget - 1).trimEnd()}…`;
  const prefix = `${keptName}${badge}${sep}`;
  const noteBudget = Math.max(1, INSTALL_NOTE_MAX_LENGTH - prefix.length);
  const keptNote = cleanCaller.length <= noteBudget
    ? cleanCaller
    : `${cleanCaller.slice(0, Math.max(1, noteBudget - 1)).trimEnd()}…`;
  return `${prefix}${keptNote}`;
}

interface ResolvedChecklistElement {
  readonly elementId: string;
  readonly tag: string | null;
  readonly requiredCheckIds: readonly string[];
  readonly invalidRows?: boolean;
}

interface ResolvedChecklistInput {
  readonly name: string;
  readonly checks: readonly ChecklistCheckRef[];
  readonly covered: readonly ResolvedChecklistElement[];
  readonly placementProblems: readonly ChecklistStatusProblem[];
}

function isExpandedChecklist(value: Record<string, unknown>): boolean {
  return "rows" in value;
}

function isTemplateChecklist(value: Record<string, unknown>): boolean {
  return "filter" in value;
}

function resolveChecklistInput(
  elements: Elements,
  checklistOrTemplate: Checklist | ChecklistTemplate,
  registry: Registry,
): ResolvedChecklistInput {
  if (!isRecord(checklistOrTemplate)) {
    throw new Error("give checklist as a Checklist from documents.checklist or a ChecklistTemplate { name, filter, items }");
  }
  const hasRows = isExpandedChecklist(checklistOrTemplate);
  const hasFilter = isTemplateChecklist(checklistOrTemplate);
  if (hasRows && hasFilter) {
    throw new Error("pass either an expanded Checklist or a ChecklistTemplate { name, filter, items }, not both");
  }
  if (!hasRows && !hasFilter) {
    throw new Error("give checklist as a Checklist (with rows) or a ChecklistTemplate (with filter)");
  }

  if (hasFilter) {
    const matched = matchChecklistElements(elements, checklistOrTemplate as ChecklistTemplate, registry);
    const checks: ChecklistCheckRef[] = matched.items.map((item, i) => ({
      checkId: checklistCheckId(i + 1),
      itemNumber: i + 1,
      item,
    }));
    const allCheckIds = checks.map((c) => c.checkId);
    const covered: ResolvedChecklistElement[] = matched.matched.map((m) => ({
      elementId: m.elementId,
      tag: m.tag,
      requiredCheckIds: allCheckIds,
    }));
    const placementProblems: ChecklistStatusProblem[] = matched.problems.map((p) => ({
      kind: "placement",
      elementId: p.elementId,
      message: p.message,
    }));
    return { name: matched.name, checks, covered, placementProblems };
  }

  // Expanded Checklist validation.
  const raw = checklistOrTemplate as Record<string, unknown>;
  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new Error("checklist.name must be a non-empty string");
  }
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.some((x) => typeof x !== "string" || x.trim() === "")) {
    throw new Error("checklist.items must be a non-empty list of check descriptions");
  }
  if (!Array.isArray(raw.rows)) {
    throw new Error("checklist.rows must be a list of checklist rows");
  }

  const seenItems = new Set<string>();
  const checks: ChecklistCheckRef[] = [];
  for (let i = 0; i < raw.items.length; i++) {
    const item = (raw.items[i] as string).trim();
    const key = item.toLowerCase();
    if (seenItems.has(key)) throw new Error(`checklist.items lists "${item}" twice`);
    seenItems.add(key);
    checks.push({ checkId: checklistCheckId(i + 1), itemNumber: i + 1, item });
  }
  const checkByNumber = new Map(checks.map((c) => [c.itemNumber, c] as const));

  const elementOrderList: string[] = [];
  const tags = new Map<string, string | null>();
  const requiredByElement = new Map<string, Set<string>>();
  const inconsistent = new Set<string>();

  const registerElement = (elementId: string, tag: string | null) => {
    if (!requiredByElement.has(elementId)) {
      elementOrderList.push(elementId);
      tags.set(elementId, tag);
      requiredByElement.set(elementId, new Set());
    }
  };

  if (raw.elements !== undefined) {
    if (!Array.isArray(raw.elements)) throw new Error("checklist.elements must be a list when supplied");
    for (const entry of raw.elements) {
      if (!isRecord(entry) || typeof entry.elementId !== "string" || entry.elementId.trim() === "") {
        throw new Error("each entry in checklist.elements must have a non-empty elementId");
      }
      registerElement(entry.elementId.trim(), typeof entry.tag === "string" ? entry.tag : null);
    }
  }

  for (let i = 0; i < raw.rows.length; i++) {
    const row: unknown = raw.rows[i];
    if (!isRecord(row) || typeof row.elementId !== "string" || row.elementId.trim() === "") {
      throw new Error(`checklist.rows[${i}] must have a non-empty elementId`);
    }
    const itemNumber = row.itemNumber;
    const matchedCheck = typeof itemNumber === "number" && Number.isInteger(itemNumber) ? checkByNumber.get(itemNumber) : undefined;
    if (!matchedCheck) {
      throw new Error(`checklist.rows[${i}].itemNumber (${String(itemNumber)}) is not a check number in checklist.items`);
    }
    const elementId = row.elementId.trim();
    if (raw.elements !== undefined && !requiredByElement.has(elementId)) inconsistent.add(elementId);
    registerElement(elementId, typeof row.tag === "string" ? row.tag : null);
    const req = requiredByElement.get(elementId);
    if (req?.has(matchedCheck.checkId) || typeof row.item !== "string" || row.item.trim() !== matchedCheck.item) {
      inconsistent.add(elementId);
    }
    req?.add(matchedCheck.checkId);
  }

  // A printed checklist has one row per element and item. A partial export must
  // never silently reduce the checks the planner requires for that element.
  const covered: ResolvedChecklistElement[] = elementOrderList.map((elementId) => ({
    elementId,
    tag: tags.get(elementId) ?? null,
    requiredCheckIds: [...(requiredByElement.get(elementId) ?? [])],
    invalidRows: inconsistent.has(elementId) || requiredByElement.get(elementId)?.size !== checks.length,
  }));

  const placementProblems: ChecklistStatusProblem[] = [];
  if (Array.isArray(raw.problems)) {
    for (const p of raw.problems) {
      if (isRecord(p) && typeof p.elementId === "string" && typeof p.message === "string") {
        placementProblems.push({ kind: "placement", elementId: p.elementId, message: p.message });
      }
    }
  }

  return { name: raw.name.trim(), checks, covered, placementProblems };
}

function buildCheckLookup(checks: readonly ChecklistCheckRef[]): (rawCheckId: string) => ChecklistCheckRef | null {
  // A description can itself be another item's number or canonical id.
  // Only accept a spelling that identifies exactly one check.
  const lookup = new Map<string, ChecklistCheckRef | null>();
  for (const c of checks) {
    for (const key of [c.checkId.toLowerCase(), String(c.itemNumber), c.item.toLowerCase()]) {
      const found = lookup.get(key);
      lookup.set(key, found === undefined || found === c ? c : null);
    }
  }
  return (rawCheckId) => lookup.get(rawCheckId.trim().toLowerCase()) ?? null;
}

/**
 * Evaluate inspection check outcomes against a checklist and the model's
 * current `installStatus` records, returning a deterministic, fail-closed plan
 * of which elements are eligible to advance, which are already at the target
 * status, which are blocked (with exact check ids and reasons), and any
 * problems found. Never mutates the model.
 */
export function planInstallStatusFromChecklist(
  elements: Elements,
  checklistOrTemplate: Checklist | ChecklistTemplate,
  results: readonly ChecklistCheckResult[],
  options: ChecklistInstallStatusOptions,
  registry: Registry = fieldProviderRegistry(),
): ChecklistInstallStatusPlan {
  const optProblem = checklistInstallStatusOptionsProblem(options);
  if (optProblem) throw new Error(optProblem);
  if (!Array.isArray(results)) {
    throw new Error("results must be a list of { elementId, checkId, outcome } entries");
  }

  const targetStatus: ChecklistTargetStatus = options.targetStatus ?? "inspected";
  const on = options.on;
  const by = options.by !== undefined ? options.by.trim() : null;
  const callerNote = options.note !== undefined ? options.note.trim() : undefined;
  const replace = options.replace === true;

  const resolved = resolveChecklistInput(elements, checklistOrTemplate, registry);
  const checkById = new Map(resolved.checks.map((c) => [c.checkId, c] as const));
  const lookupCheck = buildCheckLookup(resolved.checks);
  const coveredSet = new Set(resolved.covered.map((e) => e.elementId));
  const problems: ChecklistStatusProblem[] = [...resolved.placementProblems];

  // Track outcomes and problems per covered element.
  const outcomesByElement = new Map<string, Map<string, ChecklistOutcome>>();
  const conflictsByElement = new Map<string, Set<string>>();
  const elementResultProblems = new Map<string, string[]>();

  const addElementProblem = (elementId: string, message: string) => {
    let list = elementResultProblems.get(elementId);
    if (!list) {
      list = [];
      elementResultProblems.set(elementId, list);
    }
    if (!list.includes(message)) list.push(message);
  };

  for (let i = 0; i < results.length; i++) {
    const raw: unknown = results[i];
    if (!isRecord(raw)) {
      problems.push({ kind: "invalid_result", elementId: null, message: `results[${i}] is not an object` });
      continue;
    }
    const elementId = typeof raw.elementId === "string" ? raw.elementId.trim() : "";
    if (elementId === "") {
      problems.push({ kind: "invalid_result", elementId: null, message: `results[${i}] is missing elementId` });
      continue;
    }
    if (!coveredSet.has(elementId)) {
      const exists = elements[elementId] !== undefined;
      problems.push({
        kind: "unknown_element",
        elementId,
        message: exists
          ? `${elementId} is not covered by checklist "${resolved.name}"`
          : `${elementId} is not in the model and not covered by checklist "${resolved.name}"`,
      });
      continue;
    }

    const rawCheckId = typeof raw.checkId === "string" ? raw.checkId.trim() : "";
    const matchedCheck = lookupCheck(rawCheckId);
    if (!matchedCheck) {
      const msg = `${elementId}: unknown check "${rawCheckId}" or ambiguous identifier (expected ${resolved.checks.map((c) => c.checkId).join(", ")})`;
      problems.push({ kind: "unknown_check", elementId, checkId: rawCheckId, message: msg });
      addElementProblem(elementId, `unknown check "${rawCheckId}" or ambiguous identifier`);
      continue;
    }

    const outcome = raw.outcome;
    if (typeof outcome !== "string" || !(CHECKLIST_OUTCOMES as readonly string[]).includes(outcome)) {
      const msg = `${elementId} (${matchedCheck.checkId}): invalid outcome "${String(outcome)}" (expected ${CHECKLIST_OUTCOMES.join(", ")})`;
      problems.push({ kind: "invalid_outcome", elementId, checkId: matchedCheck.checkId, message: msg });
      addElementProblem(elementId, `invalid outcome "${String(outcome)}" on ${matchedCheck.checkId}`);
      continue;
    }

    if (raw.on !== undefined) {
      if (typeof raw.on !== "string" || !isPlannedDate(raw.on)) {
        const msg = `${elementId} (${matchedCheck.checkId}): result date "${String(raw.on)}" is not a valid YYYY-MM-DD date`;
        problems.push({ kind: "invalid_date", elementId, checkId: matchedCheck.checkId, message: msg });
        addElementProblem(elementId, `invalid result date "${String(raw.on)}" on ${matchedCheck.checkId}`);
        continue;
      }
      if (raw.on > on) {
        const msg = `${elementId} (${matchedCheck.checkId}): result date ${raw.on} is after status day ${on}`;
        problems.push({ kind: "invalid_date", elementId, checkId: matchedCheck.checkId, message: msg });
        addElementProblem(elementId, `result date ${raw.on} on ${matchedCheck.checkId} is after status day ${on}`);
        continue;
      }
    }

    let elemMap = outcomesByElement.get(elementId);
    if (!elemMap) {
      elemMap = new Map<string, ChecklistOutcome>();
      outcomesByElement.set(elementId, elemMap);
    }
    const existing = elemMap.get(matchedCheck.checkId);
    if (existing !== undefined && existing !== outcome) {
      let conflicts = conflictsByElement.get(elementId);
      if (!conflicts) {
        conflicts = new Set<string>();
        conflictsByElement.set(elementId, conflicts);
      }
      conflicts.add(matchedCheck.checkId);
      const msg = `${elementId} (${matchedCheck.checkId}): conflicting outcomes "${existing}" and "${outcome}"`;
      problems.push({ kind: "conflicting_outcome", elementId, checkId: matchedCheck.checkId, message: msg });
      addElementProblem(elementId, `conflicting outcomes on ${matchedCheck.checkId} ("${existing}" vs "${outcome}")`);
      continue;
    }
    elemMap.set(matchedCheck.checkId, outcome as ChecklistOutcome);
  }

  const eligible: ChecklistEligibleElement[] = [];
  const alreadyAtStatus: ChecklistAlreadyAtStatusElement[] = [];
  const blocked: ChecklistBlockedElement[] = [];

  for (const item of resolved.covered) {
    const { elementId, tag, requiredCheckIds } = item;
    const label = tag ? `${tag} (${elementId})` : elementId;
    const el = elements[elementId];
    const elemOutcomes = outcomesByElement.get(elementId);
    const elemConflicts = conflictsByElement.get(elementId);
    const resProblems = elementResultProblems.get(elementId) ?? [];

    const passedChecks: string[] = [];
    const failedChecks: string[] = [];
    const pendingChecks: string[] = [];
    const conflictingChecks: string[] = [];

    for (const checkId of requiredCheckIds) {
      if (elemConflicts?.has(checkId)) {
        conflictingChecks.push(checkId);
        continue;
      }
      const outcome = elemOutcomes?.get(checkId);
      if (outcome === "pass") passedChecks.push(checkId);
      else if (outcome === "fail") failedChecks.push(checkId);
      else pendingChecks.push(checkId);
    }

    // Read current element & stored status.
    let currentStatus: InstallStatus = "not_started";
    let record: InstallStatusRecord | null = null;
    let modelBlocker: string | null = null;

    if (!el) {
      modelBlocker = "element is not in the model";
      problems.push({ kind: "missing_element", elementId, message: `${label}: ${modelBlocker}` });
    } else if (!takesInstallStatus(el)) {
      modelBlocker = "element isn't built, so it has no installed status";
      problems.push({ kind: "unsupported_element", elementId, message: `${label}: ${modelBlocker}` });
    } else {
      const read = readInstallRecord(el);
      if ("problem" in read) {
        modelBlocker = read.problem;
        problems.push({ kind: "unreadable_status", elementId, message: `${label}: ${read.problem}` });
      } else {
        record = read.record;
        currentStatus = installStatusOn(record, on);
      }
    }

    const reasons: string[] = [];
    if (item.invalidRows) reasons.push("checklist rows must match each listed check exactly once");
    if (requiredCheckIds.length === 0) {
      reasons.push("element has no required checklist items");
    }
    if (failedChecks.length > 0) {
      const names = failedChecks.map((id) => `${id} (${checkById.get(id)?.item ?? id})`).join(", ");
      reasons.push(`failed check${failedChecks.length === 1 ? "" : "s"}: ${names}`);
    }
    if (conflictingChecks.length > 0) {
      reasons.push(`conflicting check outcome${conflictingChecks.length === 1 ? "" : "s"}: ${conflictingChecks.join(", ")}`);
    }
    if (pendingChecks.length > 0) {
      const names = pendingChecks.map((id) => `${id} (${checkById.get(id)?.item ?? id})`).join(", ");
      reasons.push(`missing or uninspected check${pendingChecks.length === 1 ? "" : "s"}: ${names}`);
    }
    for (const p of resProblems) {
      if (!reasons.some((r) => r.includes(p))) reasons.push(p);
    }
    if (modelBlocker !== null) {
      reasons.push(modelBlocker);
    }

    if (reasons.length > 0) {
      blocked.push({
        elementId,
        tag,
        currentStatus,
        passedChecks,
        failedChecks,
        pendingChecks,
        conflictingChecks,
        reasons,
        reason: reasons.join("; "),
      });
      continue;
    }

    // All required checks passed and element record is readable.
    if (!replace) {
      if (targetStatus === "inspected" && currentStatus === "inspected" && record?.inspected) {
        alreadyAtStatus.push({
          elementId,
          tag,
          status: currentStatus,
          recordedOn: record.inspected.on,
          recordedBy: record.inspected.by ?? null,
        });
        continue;
      }
      if (targetStatus === "installed" && (currentStatus === "installed" || currentStatus === "inspected") && record?.installed) {
        alreadyAtStatus.push({
          elementId,
          tag,
          status: currentStatus,
          recordedOn: record.installed.on,
          recordedBy: record.installed.by ?? null,
        });
        continue;
      }
    }

    const note = formatChecklistStatusNote(resolved.name, passedChecks.length, requiredCheckIds.length, callerNote);
    const next = nextInstallRecord(record, {
      status: targetStatus,
      on,
      ...(by !== null ? { by } : {}),
      note,
      replace,
    });
    if ("refused" in next) {
      blocked.push({
        elementId,
        tag,
        currentStatus,
        passedChecks,
        failedChecks,
        pendingChecks,
        conflictingChecks,
        reasons: [next.refused],
        reason: next.refused,
      });
      continue;
    }
    if (!next.changed) {
      const heldStep = targetStatus === "inspected" ? record?.inspected : record?.installed;
      alreadyAtStatus.push({
        elementId,
        tag,
        status: currentStatus,
        recordedOn: heldStep?.on ?? on,
        recordedBy: heldStep?.by ?? null,
      });
      continue;
    }

    eligible.push({
      elementId,
      tag,
      previousStatus: currentStatus,
      targetStatus,
      passedChecks,
      note,
    });
  }

  const summary: string[] = [];
  const total = resolved.covered.length;
  if (total === 0) {
    summary.push(`Checklist "${resolved.name}" covers 0 elements; nothing to record.`);
  } else {
    summary.push(
      `Checklist "${resolved.name}" (${total} element${total === 1 ? "" : "s"}, ${resolved.checks.length} check${resolved.checks.length === 1 ? "" : "s"}) -> ${targetStatus} on ${on}: `
      + `${eligible.length} eligible, ${alreadyAtStatus.length} already at status, ${blocked.length} blocked.`,
    );
  }
  if (problems.length > 0) {
    summary.push(`${problems.length} problem${problems.length === 1 ? "" : "s"} reported; see problems.`);
  }

  return {
    checklistName: resolved.name,
    targetStatus,
    on,
    by,
    checks: resolved.checks,
    eligible,
    alreadyAtStatus,
    blocked,
    problems,
    summary,
  };
}
