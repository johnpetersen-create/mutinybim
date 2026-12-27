import { disciplineLabel, disciplinesInUse } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { ScriptBuildError, onCompleteWorking } from "./working";

/** One discipline the model draws: its id (a class registry discipline), its words and how many elements have a class of it. */
export interface DisciplineInUseRow {
  readonly discipline: string;
  readonly label: string;
  readonly elements: number;
}

/**
 * checks.disciplinesInUse: what the model draws, by discipline. Elements with
 * no class (type records, viewports, organisation rows, run profiles no class
 * recognizes) are counted under unclassified by kind, never dropped.
 */
export interface DisciplinesInUseReport {
  readonly disciplines: readonly DisciplineInUseRow[];
  readonly unclassified: { readonly elements: number; readonly kinds: readonly { readonly kind: string; readonly elements: number }[] };
  /** Every element read, removed records left out: the disciplines' elements plus unclassified. */
  readonly elements: number;
}

/**
 * Which disciplines the whole model draws, read from each element's class
 * (the same reading the editor's Focused layout uses to show a trade's tab).
 * Takes no options; needs reads: { all: true }, so a partial read is refused
 * rather than reported as a model with fewer trades.
 */
export function disciplinesInUseRead(ctx: ScriptContext, ...rest: readonly unknown[]): DisciplinesInUseReport {
  if (rest.length > 0) throw new ScriptBuildError("checks.disciplinesInUse(ctx) takes no options: it reads every element of the model.");
  return onCompleteWorking(ctx, "checks.disciplinesInUse", (model) => {
    const read = disciplinesInUse(model.elements);
    const disciplines = read.disciplines.map((d) => ({ discipline: d.discipline, label: disciplineLabel(d.discipline), elements: d.elements }));
    const classified = disciplines.reduce((n, d) => n + d.elements, 0);
    return { disciplines, unclassified: read.unclassified, elements: classified + read.unclassified.elements };
  });
}
