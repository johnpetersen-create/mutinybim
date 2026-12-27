// SPDX-License-Identifier: Apache-2.0
import { occupancyOf, type BimElement, type Space, type SpaceOccupancy, type VentilationCite } from "@permitzip/bim-kernel";

interface OccupancyIssue {
  readonly severity: "warning";
  readonly message: string;
  readonly cite: readonly VentilationCite[];
}

const both = (o: SpaceOccupancy): string => `${o.label} (${o.designPeople} people, ${o.tablePeople} by the table)`;

/**
 * What a system's outdoor air rests on when rooms are designed for fewer
 * people than their table counts: each count that still needs approval, and
 * the rooms whose absent people a diversity below 1 may take off a second
 * time. Words only; no airflow changes. Every calculation built on the
 * multi-zone result carries these through its issues.
 */
export function occupancyIssues(elements: Readonly<Record<string, BimElement>>, spaces: readonly Space[], diversityUsed: number, cite: VentilationCite): OccupancyIssue[] {
  const below = [...new Map(spaces.map((s) => [s.id, s])).keys()].flatMap((id) => {
    const o = occupancyOf(elements, id);
    return o?.relation === "below" ? [o] : [];
  });
  const issues = below.filter((o) => o.needsApproval).map((o): OccupancyIssue => ({ severity: "warning", message: `This outdoor air counts fewer people than the table in ${o.label}. ${o.statement}`, cite: [cite] }));
  if (diversityUsed < 1 && below.length > 0) {
    const one = below.length === 1;
    issues.push({ severity: "warning", message: `The same absent people may be credited twice: D = ${diversityUsed} lowers the system's people, and ${below.map(both).join(", ")} ${one ? "is" : "are"} already designed for fewer people than the table. Check that D was found from the entered counts.`, cite: [cite] });
  }
  return issues;
}
