// SPDX-License-Identifier: Apache-2.0
import type { BlockDependencyDef } from "../blocks/dependency-point";
import type { FieldResolverDef } from "../fields/resolver";
import { asElementId, type BimElement } from "../types";
import {
  SPOOL_CUT_RULES, SPOOL_NUMBER_PATTERN, SPOOL_VALUE_KEY, isSpoolDomain, spoolCouldRead, spoolOfSegment, spoolReads, spoolScheduleLines, spoolSheetLines, spoolTakeoff,
  type SpoolCutRule,
} from "./spools";

/**
 * Spool sheets on drawings (#2293), worked out from the model each time they
 * print, never typed in. A field block whose subject is the spool's run
 * system reads:
 *
 * - `{spool_sheet.SP_101}`: spool SP-101's cut list, fittings, joints and
 *   anything to check (a hyphen in the number is an underscore in the path);
 *   `{spool_sheet.SP_101.centre}` cuts centre to centre;
 *   `{spool_sheet.SP_101.fabricator}` uses the system's fabricator take-out table;
 * - `{spool_schedule}`: one line per spool on the subject system.
 *
 * Move a segment, change a fitting or renumber a spool and the block follows
 * at the next print. The same read as `routes.spoolTakeoff`.
 */

export const SPOOL_SHEET_FIELD = "spool_sheet";
export const SPOOL_SCHEDULE_FIELD = "spool_schedule";

type Elements = Readonly<Record<string, BimElement>>;

/** The path a block reads spool `number` by. */
export function spoolSheetFieldPath(number: string, cutRule: SpoolCutRule = "takeout"): string {
  if (!SPOOL_NUMBER_PATTERN.test(number)) throw new RangeError(`"${number}" can't be a spool number.`);
  return `${SPOOL_SHEET_FIELD}.${number.replace(/-/g, "_")}${cutRule === "takeout" ? "" : `.${cutRule}`}`;
}

export function spoolScheduleFieldPath(cutRule: SpoolCutRule = "takeout"): string {
  return cutRule === "takeout" ? SPOOL_SCHEDULE_FIELD : `${SPOOL_SCHEDULE_FIELD}.${cutRule}`;
}

function scheduleRule(path: string): SpoolCutRule | undefined {
  return SPOOL_CUT_RULES.find((rule) => spoolScheduleFieldPath(rule) === path);
}

function parseSheetPath(path: string): { number: string; cutRule: SpoolCutRule } | null {
  const m = /^spool_sheet\.([A-Za-z0-9][A-Za-z0-9_]{0,31})(?:\.([a-z]+))?$/.exec(path);
  if (!m?.[1]) return null;
  const cutRule = (m[2] ?? "takeout") as SpoolCutRule;
  if (!(SPOOL_CUT_RULES as readonly string[]).includes(cutRule)) return null;
  return { number: m[1].replace(/_/g, "-"), cutRule };
}

function isSystem(elements: Elements, id: string): boolean {
  return elements[id]?.kind === "mep_system";
}

export const SPOOL_FIELD_RESOLVER: FieldResolverDef = {
  id: "spools",
  resolveRank: 41,
  listRank: 81,
  // A block's multi-line list, not a one-value field for tags or columns.
  paths: [],
  resolvable: (path) => path === SPOOL_VALUE_KEY || scheduleRule(path) !== undefined || parseSheetPath(path) !== null,
  computedBare: new Set([SPOOL_SCHEDULE_FIELD]),
  resolve(elements, elementId, path, opts) {
    if (path === SPOOL_VALUE_KEY) {
      const el = elements[elementId];
      if (el?.kind !== "run_segment" || !isSpoolDomain(el.domain)) return { value: null, text: "" };
      const n = spoolOfSegment(el);
      return { value: n, text: n ?? "" };
    }
    const units = opts.unitSystem;
    const cutRule = scheduleRule(path);
    if (cutRule) {
      if (!isSystem(elements, elementId)) return { value: null, text: "" };
      const text = spoolScheduleLines(elements, elementId, { cutRule, ...(units ? { units } : {}) }).join("\n");
      return { value: text, text };
    }
    const sheet = parseSheetPath(path);
    if (!sheet) return null;
    const sys = elements[elementId];
    if (sys?.kind !== "mep_system") return { value: null, text: "" };
    const expectedDomain = isSpoolDomain(sys.domain) ? sys.domain : undefined;
    const text = spoolSheetLines(spoolTakeoff(elements, sheet.number, { cutRule: sheet.cutRule, ...(units ? { units } : {}) }), units, expectedDomain).join("\n");
    return { value: text, text };
  },
  reads: (elements, elementId) => (isSystem(elements, elementId) ? spoolReads(elements, elementId).map(asElementId) : []),
};

/**
 * A spool block on a system reads every run on it, and every segment that
 * carries a spool number (one joining or leaving a spool changes it). Adds
 * them and never claims the system, so a trade's own row still applies.
 */
export const SPOOL_BLOCK_READS: BlockDependencyDef = {
  id: "spools",
  collect(elements, id, out) {
    if (!isSystem(elements, id)) return false;
    for (const read of spoolReads(elements, id)) out.add(asElementId(read));
    return false;
  },
  couldRead: (elements, id, candidate) => isSystem(elements, id) && spoolCouldRead(elements, id, candidate),
};
