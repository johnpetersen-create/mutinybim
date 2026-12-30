// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { devicePartOf, elementsOfKind, loadPointsOfPart, partConnectionTypeName, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { FIXTURE_UNIT_KEYS, fixtureUnitBasisOf, type FixtureUnitBasisReading, type FixtureUnitBasisStatus, type FixtureUnitKey } from "../fields/fixture-unit-basis";

/**
 * Every fixture's fixture units and where each value comes from (#259), for scripts: the same readings a schedule's
 * `load.basis.*` columns print. Read only.
 */

const NEEDS = ["part", "part_type", "load_point", "service_catalog"] as const;
const inputSchema = z.object({
  fixture_ids: z.array(z.string().min(1).max(200)).max(5000).optional().describe("Fixtures or load points by id. Absent: every one with fixture units."),
}).strict();

export interface FixtureUnitSourceRow {
  readonly id: string;
  readonly mark: string;
  readonly connectionType: string | null;
  /** Cold, hot and total water supply units and drainage units; a value the fixture doesn't have is left out. */
  readonly values: Readonly<Partial<Record<FixtureUnitKey, FixtureUnitBasisReading>>>;
}

export interface FixtureUnitSourcesReport {
  readonly rows: readonly FixtureUnitSourceRow[];
  /** How many values have each status. */
  readonly counts: Readonly<Record<Exclude<FixtureUnitBasisStatus, "no_value">, number>>;
}

export function fixtureUnitSources(model: ModelState, input: unknown, scope?: PackReadScope): FixtureUnitSourcesReport | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input ?? {});
  if (!parsed.success) return { refused: `Those inputs don't fit: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}` };
  // A fixture's own value sits on its load point and a source on its connection type: without both, "Not stated" could be wrong.
  const missing = scope ? NEEDS.filter((k) => !scope.holdsAll(k)) : [];
  if (missing.length > 0) return { refused: `To read fixture-unit sources, include ${missing.join(", ")} in reads.kinds.` };
  const { elements } = model, ids = parsed.data.fixture_ids;
  let subjects: readonly BimElement[];
  if (ids) {
    const found = [...new Set(ids)].map((id) => [id, elements[id]] as const);
    const strangers = found.filter(([, el]) => el?.kind !== "part" && el?.kind !== "load_point").map(([id]) => id);
    if (strangers.length > 0) return { refused: `Not a fixture or a load point: ${strangers.join(", ")}.` };
    subjects = found.flatMap(([, el]) => (el ? [el] : []));
  } else {
    const parts = elementsOfKind(elements, "part");
    // A load point attached to a fixture is that fixture's row.
    subjects = [...parts, ...elementsOfKind(elements, "load_point").filter((lp) => elements[devicePartOf(lp) ?? ""]?.kind !== "part")];
  }
  const counts = { stated: 0, override: 0, stale: 0, not_stated: 0 };
  const rows: FixtureUnitSourceRow[] = [];
  for (const el of subjects) {
    const values: Partial<Record<FixtureUnitKey, FixtureUnitBasisReading>> = {};
    for (const q of FIXTURE_UNIT_KEYS) {
      const reading = fixtureUnitBasisOf(elements, el, q);
      if (!reading || reading.status === "no_value") continue;
      values[q] = reading;
      counts[reading.status] += 1;
    }
    if (!ids && Object.keys(values).length === 0) continue;
    const point = el.kind === "part" ? loadPointsOfPart(elements, el.id)[0] : el.kind === "load_point" ? el : undefined;
    const named = point?.connectionType || (el.kind === "part" ? partConnectionTypeName(elements, el) : null);
    rows.push({ id: el.id, mark: (el.kind === "part" || el.kind === "load_point" ? el.mark : undefined) ?? "", connectionType: named || null, values });
  }
  rows.sort((a, b) => a.mark.localeCompare(b.mark, "en", { numeric: true }) || a.id.localeCompare(b.id));
  return { rows, counts };
}
