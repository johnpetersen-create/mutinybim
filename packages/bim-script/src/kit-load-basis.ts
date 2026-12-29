// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import {
  loadBasisInputProblem, loadBasisReport, LOAD_BASIS_MAX_ROWS,
  type LoadBasisConsumerInput, type LoadBasisFacts, type LoadBasisReport,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceOf } from "./working";
import { sliceHoldsAll } from "./slice";
import { savedHandoff, type HandoffSnapshot } from "./handoff-evidence";

export type { LoadBasisConsumerInput, LoadBasisFacts, LoadBasisReport, LoadBasisRow } from "@permitzip/bim-pack-electrical";

export interface LoadBasisSpec {
  /** The saved model and revision you reviewed. A different revision is refused. */
  readonly expected?: HandoffSnapshot;
  /** One to 50 consumers. */
  readonly consumers: readonly LoadBasisConsumerInput[];
}

const SPEC_OPTIONS = knownOptionKeys<LoadBasisSpec>({ expected: true, consumers: true });
const SNAPSHOT_OPTIONS = knownOptionKeys<HandoffSnapshot>({ modelId: true, revision: true });
const ROW_OPTIONS = knownOptionKeys<LoadBasisConsumerInput>({ id: true, label: true, native: true, declared: true, exclusion: true });
const NATIVE_OPTIONS = knownOptionKeys<NonNullable<LoadBasisConsumerInput["native"]>>({ partId: true, connectorId: true });
type Declared = NonNullable<LoadBasisConsumerInput["declared"]>;
const DECLARED_OPTIONS = knownOptionKeys<Declared>({ source: true, facts: true });
const PIN_OPTIONS = knownOptionKeys<Declared["source"]>({ underlayId: true, digest: true, locator: true });
const FACT_OPTIONS = knownOptionKeys<LoadBasisFacts>({ connectedW: true, connectedVa: true, frequency: true, coincidence: true, inrush: true, phase: true });

/**
 * An electrical load basis for a handoff: per consumer, what its part and connector say in the model, what a pinned
 * source declares and what is still missing, with real power, apparent power, frequency, coincidence and inrush kept
 * as separate typed values. The connected subtotals say how many rows fed them. Read-only; not a demand or a verdict.
 */
export function loadBasis(ctx: ScriptContext, spec: LoadBasisSpec): LoadBasisReport {
  assertKnownOptions(spec, SPEC_OPTIONS, "electrical.loadBasis");
  if (spec.expected) assertKnownOptions(spec.expected, SNAPSHOT_OPTIONS, "electrical.loadBasis expected");
  if (!isReadonlyArray(spec.consumers)) throw new ScriptRunError(`Give one to ${LOAD_BASIS_MAX_ROWS} consumers for a load basis.`);
  for (const row of spec.consumers) {
    assertKnownOptions(row, ROW_OPTIONS, "electrical.loadBasis consumer");
    if (row.native) assertKnownOptions(row.native, NATIVE_OPTIONS, "electrical.loadBasis native");
    if (row.declared) {
      assertKnownOptions(row.declared, DECLARED_OPTIONS, "electrical.loadBasis declared");
      assertKnownOptions(row.declared.source, PIN_OPTIONS, "electrical.loadBasis declared source");
      assertKnownOptions(row.declared.facts, FACT_OPTIONS, "electrical.loadBasis declared facts");
    }
  }
  const problem = loadBasisInputProblem(spec.consumers);
  if (problem) throw new ScriptRunError(problem);
  return savedHandoff(ctx, "electrical.loadBasis", spec.expected, (model) => {
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptRunError("Run the load basis without a level or zone filter.");
    // A part, type or page outside the requested reads must not look like one missing from the model.
    if (slice && !slice.complete && !slice.reads.all) {
      const requested = new Set(slice.reads.ids === "selection" ? slice.selection : slice.reads.ids);
      const requireRead = (id: string, kind: string) => {
        if (Object.hasOwn(model.elements, id) || requested.has(id) || sliceHoldsAll(slice, kind)) return;
        throw new ScriptRunError(`Include "${id}" in reads.ids before reading the load basis.`);
      };
      for (const row of spec.consumers) {
        if (row.native) {
          requireRead(row.native.partId, "part");
          const part = model.elements[row.native.partId];
          if (part?.kind === "part" && !part.typeId.startsWith("builtin:")) requireRead(part.typeId, "part_type");
        }
        if (row.declared) requireRead(row.declared.source.underlayId, "drawing_underlay");
      }
    }
    return loadBasisReport(model, spec.consumers);
  });
}
