// SPDX-License-Identifier: Apache-2.0
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";

export interface TransformerCandidatesSpec {
  /** The board to feed, or a transformer already placed: its mark or id, or the placed part. */
  readonly panel: string | PlacedPart;
  /** The board it would be fed from. Absent: the primary voltage and the fault current aren't checked. */
  readonly source?: string | PlacedPart;
  /** Part types to compare, by library id (`builtin:transformer-45kva@1`) or by id in the model. Absent: every transformer type in the model. */
  readonly types?: readonly string[];
  readonly necEdition?: "2020" | "2023";
  /** The rest are the demand choices `ctx.read("electrical.loads", …)` takes. */
  readonly occupancy?: string;
  readonly method?: string;
  readonly profile?: string | Readonly<Record<string, unknown>>;
  readonly facts?: Readonly<Record<string, number>>;
}

export type TransformerCandidateCheck = "matches" | "differs" | "not_known";

export type TransformerCandidatesResult = { readonly refused: string } | {
  readonly refused?: undefined;
  readonly for: string;
  readonly source: string | null;
  readonly basis: { readonly demandVa: number; readonly continuousVa: number; readonly system: string; readonly notes: readonly string[] };
  readonly rules: { readonly id: string; readonly label: string; readonly placeholder: boolean };
  /** Smallest rating first. The order isn't a recommendation. */
  readonly candidates: readonly {
    readonly typeId: string;
    readonly name: string;
    readonly kva: number | null;
    readonly primary: string | null;
    readonly secondary: string | null;
    readonly result: TransformerCandidateCheck;
    readonly checks: { readonly secondary: TransformerCandidateCheck; readonly primary: TransformerCandidateCheck; readonly load: TransformerCandidateCheck };
    readonly reasons: readonly string[];
    readonly loadingPercent: number | null;
    readonly fullLoadA: { readonly primary: number; readonly secondary: number } | null;
    readonly impedancePercent: number | null;
    readonly secondaryFaultA: number | null;
  }[];
  readonly unresolved: readonly string[];
};

const OPTIONS = knownOptionKeys<TransformerCandidatesSpec>({ panel: true, source: true, types: true, necEdition: true, occupancy: true, method: true, profile: true, facts: true });

function boardKey(value: string | PlacedPart, what: string): string {
  const id = typeof value === "string" ? value : value?.id;
  if (typeof id !== "string" || id.trim().length === 0) throw new ScriptRunError(`electrical.transformerCandidates: name the ${what}: its mark ("LP-1") or id, or the placed part.`);
  return id;
}

/**
 * Compare transformer types with what a board needs: its demand under the rules you name, its voltage and phases,
 * and the source's voltage when you give one. Read only: it picks none, adds no spare capacity and doesn't size the
 * overcurrent protection. A board whose loads are incomplete is refused.
 */
export function transformerCandidates(ctx: ScriptContext, spec: TransformerCandidatesSpec): TransformerCandidatesResult {
  assertKnownOptions(spec, OPTIONS, "electrical.transformerCandidates");
  const { panel, source, types, necEdition, ...demand } = spec;
  const target = boardKey(panel, "board"), primary = source === undefined ? undefined : boardKey(source, "source");
  // The kit advertises a refusal that scripts can report. ctx.read raises these.
  try {
    return ctx.read<TransformerCandidatesResult>("electrical.transformer_candidates", {
      ...demand, panel: target,
      ...(primary === undefined ? {} : { source: primary }), ...(types === undefined ? {} : { type_ids: [...types] }), ...(necEdition ? { nec_edition: necEdition } : {}),
    });
  } catch (error) {
    if (!(error instanceof ScriptRunError)) throw error;
    return { refused: error.message };
  }
}
