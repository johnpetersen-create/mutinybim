// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import {
  assemblyFireEvidenceReport, assemblyFireInputProblem, ASSEMBLY_FIRE_MAX_ROWS,
  type AssemblyFireEvidenceInput, type AssemblyFireEvidenceReport,
} from "@permitzip/bim-pack-architecture";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceOf } from "./working";
import { sliceHoldsAll } from "./slice";
import { savedHandoff, type HandoffSnapshot } from "./handoff-evidence";

export type { AssemblyFireEvidenceInput, AssemblyFireEvidenceReport } from "@permitzip/bim-pack-architecture";

export interface AssemblyFireEvidenceSpec {
  /** The saved model and revision you reviewed. A different revision is refused. */
  readonly expected?: HandoffSnapshot;
  /** One to 30 assemblies. */
  readonly rows: readonly AssemblyFireEvidenceInput[];
}

const FIRE_OPTIONS = knownOptionKeys<AssemblyFireEvidenceSpec>({ expected: true, rows: true });
const SNAPSHOT_OPTIONS = knownOptionKeys<HandoffSnapshot>({ modelId: true, revision: true });
const ROW_OPTIONS = knownOptionKeys<AssemblyFireEvidenceInput>({
  id: true, role: true, participants: true, requirement: true, declaration: true, evidence: true,
});
type Requirement = NonNullable<AssemblyFireEvidenceInput["requirement"]>;
const REQUIREMENT_OPTIONS = knownOptionKeys<Requirement>({ fire: true, basis: true });
const PIN_OPTIONS = knownOptionKeys<Requirement["basis"]>({ underlayId: true, digest: true, locator: true });
const DECLARATION_OPTIONS = knownOptionKeys<NonNullable<AssemblyFireEvidenceInput["declaration"]>>({ fire: true, assemblyReference: true });
const EVIDENCE_OPTIONS = knownOptionKeys<NonNullable<AssemblyFireEvidenceInput["evidence"]>[number]>({
  source: true, coverage: true, assemblyReference: true, performanceKind: true,
});

/**
 * Fire evidence for a handoff: per assembly, the modeled members and any rating written on them, the stated
 * requirement and its source pin, the declared assembly performance and the evidence pins. Read-only. A row with
 * anything missing stays "unverified"; none is ever marked as passing.
 */
export function assemblyFireEvidence(ctx: ScriptContext, spec: AssemblyFireEvidenceSpec): AssemblyFireEvidenceReport {
  assertKnownOptions(spec, FIRE_OPTIONS, "checks.assemblyFireEvidence");
  if (spec.expected) assertKnownOptions(spec.expected, SNAPSHOT_OPTIONS, "checks.assemblyFireEvidence expected");
  if (!isReadonlyArray(spec.rows) || !spec.rows.length || spec.rows.length > ASSEMBLY_FIRE_MAX_ROWS) {
    throw new ScriptRunError(`Give one to ${ASSEMBLY_FIRE_MAX_ROWS} assemblies for a fire evidence review.`);
  }
  const ids = new Set<string>();
  for (const row of spec.rows) {
    assertKnownOptions(row, ROW_OPTIONS, "checks.assemblyFireEvidence row");
    const problem = assemblyFireInputProblem(row);
    if (problem) throw new ScriptRunError(problem);
    if (ids.has(row.id)) throw new ScriptRunError(`Assembly "${row.id}" is listed twice.`);
    if (row.requirement) {
      assertKnownOptions(row.requirement, REQUIREMENT_OPTIONS, "fire requirement");
      assertKnownOptions(row.requirement.basis, PIN_OPTIONS, "fire requirement source");
    }
    if (row.declaration) assertKnownOptions(row.declaration, DECLARATION_OPTIONS, "fire declaration");
    for (const item of row.evidence ?? []) {
      assertKnownOptions(item, EVIDENCE_OPTIONS, "fire evidence");
      assertKnownOptions(item.source, PIN_OPTIONS, "fire evidence source");
    }
    ids.add(row.id);
  }
  return savedHandoff(ctx, "checks.assemblyFireEvidence", spec.expected, (model) => {
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptRunError("Run the fire evidence review without a level or zone filter.");
    // A record outside the requested reads must not look like a confirmed absence.
    if (slice && !slice.complete && !slice.reads.all) {
      const requested = new Set(slice.reads.ids === "selection" ? slice.selection : slice.reads.ids);
      const requireRead = (id: string, kind?: string) => {
        if (Object.hasOwn(model.elements, id) || requested.has(id) || (kind && sliceHoldsAll(slice, kind))) return;
        throw new ScriptRunError(`Include "${id}" in reads.ids before reviewing fire evidence.`);
      };
      for (const row of spec.rows) {
        for (const id of row.participants) {
          requireRead(id);
          const el = model.elements[id];
          if (el && "typeId" in el && typeof el.typeId === "string") requireRead(el.typeId, el.kind === "part" ? "part_type" : "element_type");
        }
        if (row.requirement) requireRead(row.requirement.basis.underlayId, "drawing_underlay");
        for (const item of row.evidence ?? []) requireRead(item.source.underlayId, "drawing_underlay");
      }
    }
    return assemblyFireEvidenceReport(model, spec.rows);
  });
}
