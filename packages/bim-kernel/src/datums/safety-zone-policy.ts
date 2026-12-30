// SPDX-License-Identifier: Apache-2.0
import { isPlannedDate } from "../construction/stage-dates";
import { addCalendarDays } from "../construction/gantt-cpm";
import { isReadonlyArray } from "../is-readonly-array";
import { isBuildingStoryLevel, isRoofDatumLevel, nextStoryLevel } from "../routing/levels-across";
import { spaceLabel, spaceOutlines } from "../spaces/space-geometry";
import type { Space, Zone } from "../spaces/types";
import { zoneBoundsOf } from "../spaces/zone-bounds";
import { elementsOfKind } from "../store";
import type { Level, ModelState, Vec2 } from "../types";
import {
  SITE_ZONE_FROM_KEY,
  SITE_ZONE_STAGE_KEY,
  SITE_ZONE_TO_KEY,
  siteZoneRing,
  siteZoneStageWindow,
  siteZoneWindowProblems,
  type SiteZoneStage,
  type SiteZoneWindow,
} from "./site-zones";

/**
 * Operational site-safety zone policies (#1541): a spatial zone that carries
 * a safety kind, an active time window (explicit dates/times or a linked 4D
 * construction stage), audience policy rules (who it excludes, warns, or
 * permits: machines, people, or a named role such as a signaller), and an
 * optional motion trigger (always, moving, slewing, reversing).
 *
 * Stored on a `zone` element's `values` under the `site_safety.*` namespace so
 * every reader (motion checks, IFC 4.3 export, schedules and scripts) reads
 * the exact same authored source of truth without changing `site_safety.zone`
 * GeoJSON tracking zones (#2283).
 */

/** Operational safety zone kinds. */
export const SAFETY_ZONE_KINDS = [
  "exclusion",
  "pedestrian_route",
  "swing_sector",
  "fall_zone",
  "reversing_path",
] as const;
export type SafetyZoneKind = (typeof SAFETY_ZONE_KINDS)[number];

/** How a safety zone treats a matching subject while live. */
export const SAFETY_ZONE_POLICIES = ["exclude", "warn", "permit"] as const;
export type SafetyZonePolicy = (typeof SAFETY_ZONE_POLICIES)[number];

/** When a safety zone's hazard activates during its live time window. */
export const SAFETY_ZONE_TRIGGERS = ["always", "moving", "slewing", "reversing"] as const;
export type SafetyZoneTrigger = (typeof SAFETY_ZONE_TRIGGERS)[number];

/** Broad subject categories a safety zone rule can target directly. */
export const SAFETY_ZONE_SUBJECT_CATEGORIES = ["machines", "people"] as const;
export type SafetyZoneSubjectCategory = (typeof SAFETY_ZONE_SUBJECT_CATEGORIES)[number];

/** Activity state evaluated against a safety zone's trigger. */
export type SafetyZoneActivity = "stationary" | "moving" | "slewing" | "reversing";

/** Value keys stored on a `Zone` element's `values` under `site_safety.*`. */
export const SAFETY_ZONE_KIND_KEY = "site_safety.kind";
export const SAFETY_ZONE_RULES_KEY = "site_safety.rules";
export const SAFETY_ZONE_TRIGGER_KEY = "site_safety.trigger";

/** Maximum rules stored on one safety zone. */
export const MAX_SAFETY_ZONE_RULES = 32;

const KIND_LABELS: Readonly<Record<SafetyZoneKind, string>> = {
  exclusion: "Exclusion",
  pedestrian_route: "Pedestrian route",
  swing_sector: "Swing sector",
  fall_zone: "Fall zone",
  reversing_path: "Reversing path",
};

/** One audience rule: who it targets (`machines`, `people`, or a named role) and how. */
export interface SafetyZoneRule {
  readonly subject: string;
  readonly policy: SafetyZonePolicy;
}

/** Subject being checked against safety zones. */
export interface SafetyZoneSubject {
  readonly category: SafetyZoneSubjectCategory;
  /** Optional named role (e.g. "signaller"), matched before category rules. */
  readonly role?: string;
}

/** Resolved active time window: authored ISO strings plus UTC ms bounds. */
export interface SafetyZoneWindowSpan {
  readonly from?: string;
  readonly to?: string;
  /** Inclusive start in UTC ms (-Infinity when open-ended). */
  readonly startMs: number;
  /** Inclusive end in UTC ms (+Infinity when open-ended; date-only end covers through 23:59:59.999Z). */
  readonly endMs: number;
  readonly stage?: SiteZoneStage;
}

/** One resolved operational safety zone read from a model `Zone`. */
export interface SafetyZoneRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: SafetyZoneKind;
  readonly levelId: string;
  readonly levelName: string;
  readonly polygons: readonly (readonly Vec2[])[];
  readonly bottomMm: number;
  /** Null when no storey/roof above closes the vertical range. */
  readonly topMm: number | null;
  readonly window: SafetyZoneWindowSpan;
  readonly rules: readonly SafetyZoneRule[];
  readonly trigger: SafetyZoneTrigger;
}

export interface SafetyZonesRead {
  readonly zones: readonly SafetyZoneRecord[];
  /** Marked zones that could not be read, each with the reason. */
  readonly skipped: readonly string[];
}

export function isSafetyZoneKind(v: unknown): v is SafetyZoneKind {
  return typeof v === "string" && (SAFETY_ZONE_KINDS as readonly string[]).includes(v);
}

export function isSafetyZonePolicy(v: unknown): v is SafetyZonePolicy {
  return typeof v === "string" && (SAFETY_ZONE_POLICIES as readonly string[]).includes(v);
}

export function isSafetyZoneTrigger(v: unknown): v is SafetyZoneTrigger {
  return typeof v === "string" && (SAFETY_ZONE_TRIGGERS as readonly string[]).includes(v);
}

export function isSafetyZoneSubjectCategory(v: unknown): v is SafetyZoneSubjectCategory {
  return typeof v === "string" && (SAFETY_ZONE_SUBJECT_CATEGORIES as readonly string[]).includes(v);
}

/** Human-readable label for a safety zone kind (also used for IFC `ObjectType`). */
export function safetyZoneKindLabel(kind: SafetyZoneKind): string {
  return KIND_LABELS[kind];
}

/**
 * Normalize a rule subject (`"machines"`, `"people"`, or a named role such as
 * `"signaller"`). Accepts an optional `"role:"` prefix and strips it.
 * Returns null if empty, too long, or containing `:` or `;`.
 */
export function normalizeSafetyZoneSubject(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (/^role:/i.test(s)) s = s.slice(5).trim();
  if (!s || s.length > 80 || /[:;\r\n]/.test(s)) return null;
  const lower = s.toLowerCase();
  if (lower === "machines" || lower === "people") return lower;
  return s;
}

/** Validate and format rules into their canonical `site_safety.rules` string (`"people:exclude; signaller:permit"`). */
export function formatSafetyZoneRules(rules: readonly SafetyZoneRule[]): string {
  if (!isReadonlyArray(rules) || rules.length === 0) {
    throw new Error("A safety zone needs at least one audience rule, e.g. [{ subject: \"people\", policy: \"exclude\" }].");
  }
  if (rules.length > MAX_SAFETY_ZONE_RULES) {
    throw new Error(`A safety zone holds at most ${MAX_SAFETY_ZONE_RULES} rules, not ${rules.length}.`);
  }
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const [i, r] of rules.entries()) {
    const subj = normalizeSafetyZoneSubject(r?.subject);
    if (!subj) throw new Error(`Rule ${i + 1} needs a subject ("machines", "people", or a named role without ":" or ";").`);
    if (!isSafetyZonePolicy(r?.policy)) throw new Error(`Rule ${i + 1} policy must be one of ${SAFETY_ZONE_POLICIES.join(", ")}.`);
    const key = subj.toLowerCase();
    if (seen.has(key)) throw new Error(`Rules list subject "${subj}" more than once.`);
    seen.add(key);
    parts.push(`${subj}:${r.policy}`);
  }
  return parts.join("; ");
}

/** Parse a stored `site_safety.rules` string back into typed rules, or explain why it cannot be read. */
export function parseSafetyZoneRules(raw: unknown): { readonly rules: readonly SafetyZoneRule[] } | { readonly problem: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { problem: `its ${SAFETY_ZONE_RULES_KEY} is missing; set at least one rule such as "people:exclude"` };
  }
  const chunks = raw.split(";").map((c) => c.trim()).filter((c) => c.length > 0);
  if (chunks.length === 0 || chunks.length > MAX_SAFETY_ZONE_RULES) {
    return { problem: `its ${SAFETY_ZONE_RULES_KEY} must contain 1 to ${MAX_SAFETY_ZONE_RULES} "subject:policy" entries` };
  }
  const seen = new Set<string>();
  const rules: SafetyZoneRule[] = [];
  for (const chunk of chunks) {
    const idx = chunk.lastIndexOf(":");
    if (idx <= 0 || idx === chunk.length - 1) {
      return { problem: `its rule ${JSON.stringify(chunk)} must be written as "subject:policy"` };
    }
    const subj = normalizeSafetyZoneSubject(chunk.slice(0, idx));
    const pol = chunk.slice(idx + 1).trim();
    if (!subj) return { problem: `its rule ${JSON.stringify(chunk)} has an invalid subject` };
    if (!isSafetyZonePolicy(pol)) {
      return { problem: `its rule ${JSON.stringify(chunk)} policy must be one of ${SAFETY_ZONE_POLICIES.join(", ")}` };
    }
    const key = subj.toLowerCase();
    if (seen.has(key)) return { problem: `its rules repeat subject ${JSON.stringify(subj)}` };
    seen.add(key);
    rules.push({ subject: subj, policy: pol });
  }
  return { rules };
}

/**
 * Resolve which rule applies to `subject`: a specific named `role` takes
 * precedence over the broad `category` (`"people"` or `"machines"`), so a
 * `"signaller": "permit"` rule explicitly allows a signaller inside a zone
 * that excludes `"people"`. Returns null when no rule targets the subject.
 */
export function resolveSafetyZonePolicy(
  rules: readonly SafetyZoneRule[],
  subject: SafetyZoneSubject,
): { readonly policy: SafetyZonePolicy; readonly matchedRule: SafetyZoneRule } | null {
  const roleKey = subject.role !== undefined ? normalizeSafetyZoneSubject(subject.role)?.toLowerCase() ?? null : null;
  if (roleKey) {
    const roleMatch = rules.find((r) => r.subject.toLowerCase() === roleKey);
    if (roleMatch) return { policy: roleMatch.policy, matchedRule: roleMatch };
  }
  const catKey = subject.category.toLowerCase();
  const catMatch = rules.find((r) => r.subject.toLowerCase() === catKey);
  return catMatch ? { policy: catMatch.policy, matchedRule: catMatch } : null;
}

/** Parse one ISO 8601 date or date-time into UTC ms. Date-only end covers through 23:59:59.999Z. */
function parseIsoBoundMs(value: string, bound: "start" | "end"): number {
  if (isPlannedDate(value)) {
    if (bound === "start") return Date.parse(`${value}T00:00:00.000Z`);
    const nextDay = addCalendarDays(value, 1);
    return Date.parse(`${nextDay}T00:00:00.000Z`) - 1;
  }
  const hasTz = /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
  return Date.parse(hasTz ? value : `${value}Z`);
}

/** Resolve an optional `{ from?, to? }` window into UTC ms bounds. */
export function safetyZoneWindowSpan(window?: SiteZoneWindow, stage?: SiteZoneStage): SafetyZoneWindowSpan {
  const startMs = window?.from !== undefined ? parseIsoBoundMs(window.from, "start") : -Infinity;
  const endMs = window?.to !== undefined ? parseIsoBoundMs(window.to, "end") : Infinity;
  return {
    ...(window?.from !== undefined ? { from: window.from } : {}),
    ...(window?.to !== undefined ? { to: window.to } : {}),
    startMs,
    endMs,
    ...(stage ? { stage } : {}),
  };
}

/** Resolve an instant (`at`), explicit window (`from`/`to`), or 4D stage id into a `SafetyZoneWindowSpan`. */
export function resolveSafetyZoneQueryWindow(
  elements: ModelState["elements"],
  when:
    | { readonly at: string }
    | { readonly from?: string; readonly to?: string }
    | { readonly stageId: string }
    | undefined,
): { readonly span: SafetyZoneWindowSpan } | { readonly problem: string } {
  if (when === undefined) return { span: safetyZoneWindowSpan() };
  if ("at" in when) {
    const problems = siteZoneWindowProblems({ from: when.at });
    if (problems.length) return { problem: `when.at: ${problems.join("; ")}` };
    const ms = parseIsoBoundMs(when.at, "start");
    const endMs = isPlannedDate(when.at) ? parseIsoBoundMs(when.at, "end") : ms;
    return { span: { from: when.at, to: when.at, startMs: ms, endMs } };
  }
  if ("stageId" in when) {
    const resolved = siteZoneStageWindow(elements, when.stageId);
    if ("problem" in resolved) return { problem: resolved.problem };
    return { span: safetyZoneWindowSpan(resolved.window, resolved.stage) };
  }
  const problems = siteZoneWindowProblems({ from: when.from, to: when.to });
  if (problems.length) return { problem: problems.join("; ") };
  return { span: safetyZoneWindowSpan({ ...(when.from !== undefined ? { from: when.from } : {}), ...(when.to !== undefined ? { to: when.to } : {}) }) };
}

/**
 * True when two windows overlap. Adjacent timestamp intervals (`[07:00, 12:00]`
 * and `[12:00, 17:00]`) share only a boundary instant and do not overlap; point
 * queries (`startMs === endMs`) use inclusive bounds.
 */
export function safetyZoneWindowsOverlap(a: SafetyZoneWindowSpan, b: SafetyZoneWindowSpan): boolean {
  if (a.startMs === a.endMs) return b.startMs <= a.startMs && a.startMs <= b.endMs;
  if (b.startMs === b.endMs) return a.startMs <= b.startMs && b.startMs <= a.endMs;
  return Math.max(a.startMs, b.startMs) < Math.min(a.endMs, b.endMs);
}

/** True when a zone's trigger is activated by any of the active motion/activity states. */
export function safetyZoneTriggerMatches(
  zoneTrigger: SafetyZoneTrigger,
  activities: readonly SafetyZoneActivity[],
): boolean {
  if (zoneTrigger === "always") return true;
  if (zoneTrigger === "moving") return activities.some((a) => a === "moving" || a === "slewing" || a === "reversing");
  return activities.includes(zoneTrigger);
}

/**
 * Counter-clockwise circumscribed regular polygon enclosing a circle of
 * `radiusMm` around `center`. Circumscribing ensures points at exact radius
 * `radiusMm` lie conservatively inside the safety polygon.
 */
export function circleOutline(center: Vec2, radiusMm: number, segments = 32): Vec2[] {
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) throw new Error("Circle center coordinates must be finite.");
  if (!Number.isFinite(radiusMm) || radiusMm <= 0) throw new Error("Circle radius must be a positive finite number in mm.");
  if (!Number.isInteger(segments) || segments < 8 || segments > 128) throw new Error("Circle segments must be an integer from 8 to 128.");
  const r = radiusMm / Math.cos(Math.PI / segments);
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    pts.push({
      x: Math.round((center.x + r * Math.cos(a)) * 1000) / 1000,
      y: Math.round((center.y + r * Math.sin(a)) * 1000) / 1000,
    });
  }
  return pts;
}

/** Human-readable summary of a zone's rules for IFC `Pset_Risk.MitigationPlanned` and reports. */
export function summarizeSafetyZoneRules(rules: readonly SafetyZoneRule[]): string {
  const byPolicy = new Map<SafetyZonePolicy, string[]>();
  for (const r of rules) {
    const list = byPolicy.get(r.policy) ?? [];
    list.push(r.subject);
    byPolicy.set(r.policy, list);
  }
  const order: readonly [SafetyZonePolicy, string][] = [["exclude", "Exclude"], ["warn", "Warn"], ["permit", "Permit"]];
  return order
    .filter(([p]) => (byPolicy.get(p)?.length ?? 0) > 0)
    .map(([p, label]) => `${label}: ${(byPolicy.get(p) ?? []).join(", ")}`)
    .join("; ");
}

function windowOfZone(
  elements: ModelState["elements"],
  values: Readonly<Record<string, unknown>> | undefined,
): { readonly window?: SiteZoneWindow; readonly stage?: SiteZoneStage; readonly problem?: string } {
  const from = values?.[SITE_ZONE_FROM_KEY];
  const to = values?.[SITE_ZONE_TO_KEY];
  const stageId = values?.[SITE_ZONE_STAGE_KEY];
  if (stageId !== undefined) {
    if (from !== undefined || to !== undefined) return { problem: `it has both its own window and ${SITE_ZONE_STAGE_KEY}; keep one` };
    return siteZoneStageWindow(elements, stageId);
  }
  if (from === undefined && to === undefined) return {};
  const problems = siteZoneWindowProblems({ from, to });
  if (problems.length) return { problem: problems.join("; ") };
  return { window: { ...(typeof from === "string" ? { from } : {}), ...(typeof to === "string" ? { to } : {}) } };
}

/** Read a single `Zone` element's operational safety-zone policy, if it carries `site_safety.kind`. */
export function readSafetyZoneOnElement(
  elements: ModelState["elements"],
  zone: Zone,
): { readonly kind: SafetyZoneKind; readonly rules: readonly SafetyZoneRule[]; readonly trigger: SafetyZoneTrigger; readonly window: SafetyZoneWindowSpan } | { readonly problem: string } | null {
  const values = zone.values as Readonly<Record<string, unknown>> | undefined;
  const rawKind = values?.[SAFETY_ZONE_KIND_KEY];
  if (rawKind === undefined) return null;
  if (!isSafetyZoneKind(rawKind)) {
    return { problem: `${SAFETY_ZONE_KIND_KEY} is ${JSON.stringify(rawKind)}, not one of ${SAFETY_ZONE_KINDS.join(", ")}` };
  }
  const parsedRules = parseSafetyZoneRules(values?.[SAFETY_ZONE_RULES_KEY]);
  if ("problem" in parsedRules) return { problem: parsedRules.problem };
  const rawTrigger = values?.[SAFETY_ZONE_TRIGGER_KEY];
  let trigger: SafetyZoneTrigger = "always";
  if (rawTrigger !== undefined) {
    if (!isSafetyZoneTrigger(rawTrigger)) {
      return { problem: `${SAFETY_ZONE_TRIGGER_KEY} is ${JSON.stringify(rawTrigger)}, not one of ${SAFETY_ZONE_TRIGGERS.join(", ")}` };
    }
    trigger = rawTrigger;
  }
  const win = windowOfZone(elements, values);
  if (win.problem) return { problem: win.problem };
  return {
    kind: rawKind,
    rules: parsedRules.rules,
    trigger,
    window: safetyZoneWindowSpan(win.window, win.stage),
  };
}

/**
 * Read every operational site-safety zone (`site_safety.kind`) in the model.
 * Uses kind-indexed lookups only (`elementsOfKind`). Any marked zone with
 * unreadable geometry, window, rules, or trigger is reported in `skipped`.
 */
export function readSafetyZones(model: Pick<ModelState, "elements">): SafetyZonesRead {
  const elements = model.elements;
  const levels = elementsOfKind(elements, "level").filter((l) => isBuildingStoryLevel(l) || isRoofDatumLevel(l));
  const tops = new Map<string, number | null>();
  const topOf = (level: Level): number | null => {
    if (!tops.has(level.id)) tops.set(level.id, nextStoryLevel(levels, level.elevationMm, 1)?.elevationMm ?? null);
    return tops.get(level.id) ?? null;
  };

  const candidates = elementsOfKind(elements, "zone")
    .filter((z) => (z.values as Readonly<Record<string, unknown>> | undefined)?.[SAFETY_ZONE_KIND_KEY] !== undefined)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const zones: SafetyZoneRecord[] = [];
  const skipped: string[] = [];

  for (const zone of candidates) {
    const label = `${zone.name.trim() || zone.id} (${zone.id})`;
    const policy = readSafetyZoneOnElement(elements, zone);
    if (policy === null) continue;
    if ("problem" in policy) {
      skipped.push(`${label}: ${policy.problem}.`);
      continue;
    }

    const parts: { level: Level; polygons: Vec2[][] }[] = [];
    const problems: string[] = [];
    const addPart = (level: Level, outline: readonly Vec2[], what: string) => {
      const ring = siteZoneRing(outline);
      if (!ring) {
        problems.push(`${what} has no readable outline`);
        return;
      }
      const existing = parts.find((p) => p.level.id === level.id);
      if (existing) existing.polygons.push(ring);
      else parts.push({ level, polygons: [ring] });
    };

    const bounds = zoneBoundsOf(zone);
    let bottomOffset = 0;
    let topOffset: number | undefined;
    if (bounds.kind === "outline") {
      const level = elements[bounds.levelId];
      if (level?.kind !== "level") problems.push(`its level ${bounds.levelId} is gone`);
      else addPart(level, bounds.outline, "its outline");
      bottomOffset = typeof bounds.bottom === "number" && Number.isFinite(bounds.bottom) ? bounds.bottom : 0;
      topOffset = typeof bounds.top === "number" && Number.isFinite(bounds.top) ? bounds.top : undefined;
    } else if (bounds.kind === "spaces") {
      if (bounds.spaceIds.length === 0) problems.push("it has no spaces");
      for (const sid of bounds.spaceIds) {
        const sp = elements[sid];
        if (sp?.kind !== "space") { problems.push(`its space ${sid} is gone`); continue; }
        const space = sp as Space;
        if (space.bounds.kind === "bounded" && space.bounds.open) {
          problems.push(`its space ${spaceLabel(space)} has an open boundary`);
          continue;
        }
        const level = space.levelId ? elements[space.levelId] : undefined;
        const outlines = spaceOutlines(elements, space);
        if (level?.kind !== "level") problems.push(`its space ${spaceLabel(space)} is on no level`);
        else if (!outlines.length) problems.push(`its space ${spaceLabel(space)} isn't drawn yet`);
        else for (const outline of outlines) addPart(level, outline, `its space ${spaceLabel(space)}`);
      }
    } else if (bounds.kind === "derived") {
      problems.push("it is a derived zone without a static outline");
    } else {
      problems.push(`its bounds kind (${bounds.storedKind}) cannot be read`);
    }

    if (parts.length === 0) {
      skipped.push(`${label}: ${problems.join("; ") || "no readable geometry"}.`);
      continue;
    }
    if (problems.length) skipped.push(`${label}: ${problems.join("; ")}. The readable parts remain active.`);

    const split = parts.length > 1;
    for (const part of parts) {
      const bottomMm = part.level.elevationMm + bottomOffset;
      const topMm = topOffset !== undefined ? part.level.elevationMm + topOffset : topOf(part.level);
      zones.push({
        id: split ? `${zone.id}@${part.level.id}` : zone.id,
        name: split ? `${zone.name.trim() || zone.id} (${part.level.name})` : (zone.name.trim() || zone.id),
        kind: policy.kind,
        levelId: part.level.id,
        levelName: part.level.name,
        polygons: part.polygons,
        bottomMm,
        topMm,
        window: policy.window,
        rules: policy.rules,
        trigger: policy.trigger,
      });
    }
  }

  return { zones, skipped };
}
