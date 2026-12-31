// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CONSTRUCTABILITY_CATEGORIES, CONSTRUCTABILITY_CATEGORY_WORDS, constructabilityOptionsProblem, constructabilityReview, type ConstructabilityCategory, type ConstructabilityOptions } from "@permitzip/bim-lint";

/**
 * `architecture.constructability_review` as a live, project-wide block: the
 * constructability rule set over the whole model, its findings counted by
 * category and level, the first findings listed, each rule's state and what
 * the review could not judge. Worked out on every read, so it follows the
 * model; a sheet holding it redraws on any model edit. Coordination and
 * buildability findings, not a code check.
 */

export const CONSTRUCTABILITY_SHEET_ID = "architecture.constructability_review";

/** Findings listed by default, and at most. */
const ROWS = 30;
const MAX_ROWS = 60;
const MAX_ROOM_ROWS = 20;

const SHORT: Readonly<Record<ConstructabilityCategory, string>> = {
  "gap at structure": "Gap",
  "through the shell": "Shell",
  "opening conflict": "Opening",
  "no service clearance": "Clearance",
  "blocked door": "Door",
  "unsupported": "Unsupported",
  "open end": "Open end",
  "fall hazard": "Fall",
};

/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/²/g, "2");

function optionsOf(raw: Readonly<Record<string, unknown>> | undefined): { readonly options: ConstructabilityOptions; readonly rows: number; readonly roomRows: number } | { readonly refused: string } {
  const o = raw ?? {};
  const known = new Set(["levels", "rooms", "categories", "minSeverity", "units", "rows", "roomRows"]);
  const unknown = Object.keys(o).filter((k) => !known.has(k));
  if (unknown.length > 0) return { refused: `The constructability review takes levels, rooms, categories, minSeverity, units, rows and roomRows; ${unknown.join(", ")} is not one of them.` };
  // A saved calculation block carries scalar options. The in-memory sheet
  // builder also accepts the full lists used by the lint and script readers.
  const levels = typeof o.levels === "string" ? [o.levels] : o.levels;
  const rooms = typeof o.rooms === "string" ? [o.rooms] : o.rooms;
  const categories = typeof o.categories === "string" ? [o.categories] : o.categories;
  const rows = o.rows === undefined ? ROWS : o.rows;
  if (typeof rows !== "number" || !Number.isInteger(rows) || rows < 0 || rows > MAX_ROWS) return { refused: `rows is a whole number from 0 to ${MAX_ROWS}.` };
  const roomRows = o.roomRows === undefined ? 0 : o.roomRows;
  if (typeof roomRows !== "number" || !Number.isInteger(roomRows) || roomRows < 0 || roomRows > MAX_ROOM_ROWS) return { refused: `roomRows is a whole number from 0 to ${MAX_ROOM_ROWS}.` };
  return {
    options: {
      ...(levels !== undefined ? { levels: levels as readonly string[] } : {}),
      ...(rooms !== undefined ? { rooms: rooms as readonly string[] } : {}),
      ...(categories !== undefined ? { categories: categories as readonly ConstructabilityCategory[] } : {}),
      ...(o.minSeverity !== undefined ? { minSeverity: o.minSeverity as NonNullable<ConstructabilityOptions["minSeverity"]> } : {}),
      ...(o.units !== undefined ? { units: o.units as NonNullable<ConstructabilityOptions["units"]> } : {}),
      maxFindings: rows,
    },
    rows,
    roomRows,
  };
}

export function constructabilitySheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = optionsOf(request.options);
  if ("refused" in parsed) return parsed;
  const problem = constructabilityOptionsProblem(model, parsed.options);
  if (problem) return { refused: problem };
  const review = constructabilityReview(model, parsed.options);
  const { areaRisk } = review;
  const areaUnitLabel = printable(areaRisk.areaUnit);
  const densityPerLabel = printable(areaRisk.densityPer);
  const areaByLevelName = new Map(areaRisk.byLevel.map((b) => [b.levelName, b] as const));
  const shown = parsed.options.categories ?? CONSTRUCTABILITY_CATEGORIES;
  const scope = parsed.options.levels ? parsed.options.levels.join(", ") : "every level";
  const unjudged = [
    ...review.rules.filter((r) => r.state !== "ran").map((r) => [r.rule, r.state === "turned off" ? (r.why ?? "Turned off by a firm or project setting") : `Not run: ${r.why ?? "nothing in the model it can check"}`]),
    ...review.notChecked.map((n) => [n.rule, n.message]),
    ...(review.unread ? [["Unread solids", `${review.unread.message} ${review.unread.elementIds.slice(0, 6).join(", ")}${review.unread.count > 6 ? " ..." : ""}`]] : []),
  ].map((row) => row.map(printable));
  const measuredLevels = areaRisk.byLevel.filter((b) => b.area !== null);
  const totalMeasuredArea = measuredLevels.reduce((s, b) => s + (b.area ?? 0), 0);
  const allLocatedMeasured = areaRisk.unlocated.total === 0 && areaRisk.byLevel.length > 0 && measuredLevels.length === areaRisk.byLevel.length && totalMeasuredArea > 0;
  const densityBase = areaRisk.units === "metric" ? 100 : 1000;
  const allAreaCell = totalMeasuredArea > 0 ? String(Math.round(totalMeasuredArea * 100) / 100) : "n/a";
  const allDensityCell = allLocatedMeasured ? String(Math.round(((review.total * densityBase) / totalMeasuredArea) * 100) / 100) : "n/a";
  const roomRows = parsed.roomRows > 0 ? areaRisk.byRoom.filter((b) => b.roomId !== undefined && b.total > 0) : [];
  const roomLabel = (b: (typeof roomRows)[number]) => printable([b.roomNumber?.trim(), b.roomName?.trim()].filter(Boolean).join(" ") || b.roomId || b.key);
  return {
    template: CONSTRUCTABILITY_SHEET_ID,
    title: `Constructability review, ${scope}: ${review.total} finding${review.total === 1 ? "" : "s"}`,
    inputs: [{ key: "total", label: "Findings in all", unit: "1", bind: { from: "typed", value: review.total }, basis: "each counted once, under its rule's category and its level" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Coordination, not compliance", note: "Details that often become RFIs, from the constructability rule set (checks.rules ruleset constructability). Not a code check and not a prediction of RFIs." },
      { section: "Area-weighted density", note: printable(`Counts and densities (${areaRisk.unitBasis}) side by side using located rooms' floor area; unlocated findings are excluded from denominators. No composite risk score.`) },
      { section: "A zero is not a pass", note: "Read the rules that did not run and what could not be judged before relying on a count." },
    ],
    sections: [
      { title: "Categories", headers: ["Category", "What it flags"], rows: shown.map((c) => [`${SHORT[c]}: ${c}`, CONSTRUCTABILITY_CATEGORY_WORDS[c]]) },
      {
        title: "By level and category",
        headers: ["Level", ...shown.map((c) => SHORT[c]), "Total", `Area (${areaUnitLabel})`, `Per ${densityPerLabel}`],
        rows: [
          ...review.byLevel.map((r) => {
            const areaRow = areaByLevelName.get(r.level);
            return [
              printable(r.level),
              ...shown.map((c) => String(r.byCategory[c])),
              String(r.total),
              areaRow && areaRow.area !== null ? String(areaRow.area) : "n/a",
              areaRow && areaRow.density !== null ? String(areaRow.density) : "n/a",
            ];
          }),
          ["All", ...shown.map((c) => String(review.byCategory[c])), String(review.total), allAreaCell, allDensityCell],
        ],
      },
      ...(roomRows.length > 0 ? [{
        title: roomRows.length > parsed.roomRows ? `By room (top ${parsed.roomRows} of ${roomRows.length})` : "By room",
        headers: ["Room", "Level", "Total", `Area (${areaUnitLabel})`, `Per ${densityPerLabel}`],
        rows: roomRows.slice(0, parsed.roomRows).map((b) => [
          roomLabel(b),
          printable(b.levelName),
          String(b.total),
          b.area !== null ? String(b.area) : "n/a",
          b.density !== null ? String(b.density) : "n/a",
        ]),
      }] : []),
      ...(areaRisk.unlocated.total > 0 ? [{
        title: "Unlocated findings",
        headers: ["Findings", "Treatment"],
        rows: [[String(areaRisk.unlocated.total), "no room or level; excluded from density denominators"]],
      }] : []),
      ...(review.outside !== undefined ? [{ title: "Elsewhere", headers: ["Findings outside these levels", "Treatment"], rows: [[String(review.outside), "not counted above"]] }] : []),
      {
        title: review.total > review.shown ? `Findings (first ${review.shown} of ${review.total})` : "Findings",
        headers: ["Category", "Level", "Elements", "Finding"],
        rows: review.findings.map((f) => [f.category, printable(f.level), f.elementIds.slice(0, 3).join(", ") + (f.elementIds.length > 3 ? " ..." : ""), printable(f.message)]),
      },
      { title: "Rules in the set", headers: ["Rule", "Category", "State", "Findings"], rows: review.rules.map((r) => [r.rule, r.category, r.state, String(r.findings)]) },
      { title: "Could not judge", headers: ["Rule", "Why"], rows: unjudged.length > 0 ? unjudged : [["(none)", "every rule ran and read every element it checks"]] },
    ],
    result: { key: "total", label: "Constructability findings (details that often become RFIs)" },
  };
}

export const CONSTRUCTABILITY_SHEET: CalcSheetTemplateRow = {
  id: CONSTRUCTABILITY_SHEET_ID,
  label: "Constructability review: details that often become RFIs",
  discipline: "architecture",
  build: (model, request) => constructabilitySheetSpec(model, request),
};
