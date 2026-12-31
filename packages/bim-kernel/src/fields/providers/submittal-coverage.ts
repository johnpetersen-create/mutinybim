// SPDX-License-Identifier: Apache-2.0
import { livePartType } from "../../parts";
import { elementsOfKind } from "../../store";
import { submittalCoverage, submittalCoverageRefsText, submittalCoverageStatusText, type SubmittalCoverageEntry } from "../../submittals/coverage";
import type { FieldProvider, FieldReadContext, FieldReader } from "../../registry/types";
import type { BimElement } from "../../types";
import { PART_CLASSES } from "./placement";
import { locked } from "./support";

/**
 * Live submittal coverage fields on placed part types (#2303): read through
 * `submittalCoverage` once per model state (cached by `elements`), so a live
 * schedule and a script read never disagree and never duplicate revision or
 * divergence matching.
 */

type Elements = FieldReadContext["elements"];
const coverageCache = new WeakMap<Elements, ReadonlyMap<string, SubmittalCoverageEntry>>();

function coverageByType(elements: Elements): ReadonlyMap<string, SubmittalCoverageEntry> {
  const cached = coverageCache.get(elements);
  if (cached) return cached;
  const typeIds: string[] = [];
  const seen = new Set<string>();
  for (const part of elementsOfKind(elements, "part")) {
    if (part.planned !== undefined || seen.has(part.typeId)) continue;
    if (!livePartType(elements, part)) continue;
    seen.add(part.typeId);
    typeIds.push(part.typeId);
  }
  const map = new Map<string, SubmittalCoverageEntry>();
  if (typeIds.length > 0) {
    const cov = submittalCoverage(elements, { typeIds });
    for (const entry of cov.entries) {
      if ("typeId" in entry.ref) map.set(entry.ref.typeId, entry);
    }
  }
  coverageCache.set(elements, map);
  return map;
}

const READ_ONLY = "Add or review a submittal record, or record an approved substitution, to update coverage.";
const coverageField = {
  classes: PART_CLASSES,
  group: "Submittals",
  deps: { elementKinds: ["part_type", "submittal", "divergence"] },
  writer: locked(READ_ONLY),
} as const;

const read = (fn: (entry: SubmittalCoverageEntry) => string | number | boolean | null): FieldReader => (el: BimElement, ctx: FieldReadContext) => {
  if (el.kind !== "part" || el.planned !== undefined) return null;
  const entry = coverageByType(ctx.elements).get(el.typeId);
  return entry ? fn(entry) : null;
};

export const SUBMITTAL_COVERAGE_FIELD_PROVIDER: FieldProvider = {
  id: "submittal_coverage",
  fields: [
    {
      ...coverageField,
      path: "submittal_status",
      label: "Submittal status",
      valueType: "text",
      description: "Whether the product type is covered by a current submittal or approved substitution, and whether it is approved or open.",
      read: read((entry) => submittalCoverageStatusText(entry)),
    },
    {
      ...coverageField,
      path: "submittal_covered",
      label: "Submittal covered",
      valueType: "boolean",
      description: "True when a current submittal or approved substitution names this product type.",
      read: read((entry) => entry.covered !== null),
    },
    {
      ...coverageField,
      path: "submittal_approved",
      label: "Submittal approved",
      valueType: "boolean",
      description: "True when a current naming item is approved or approved as noted, or an approved substitution names this product type.",
      read: read((entry) => entry.approved),
    },
    {
      ...coverageField,
      path: "submittal_refs",
      label: "Submittals and review",
      valueType: "text",
      description: "Current submittal titles, revisions and review states naming this product type.",
      read: read((entry) => submittalCoverageRefsText(entry) || null),
    },
    {
      ...coverageField,
      path: "submittal_open_count",
      label: "Open submittal items",
      valueType: "quantity",
      kind: "count",
      unit: "ea",
      aggregation: "none",
      description: "Number of current submittal items naming this product type that are not yet approved.",
      read: read((entry) => entry.submittals.filter((n) => n.state !== "approved" && n.state !== "approved_as_noted").length),
    },
  ],
};
