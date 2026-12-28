import { fineLengthText, unitSystemOf } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/**
 * Structural annotation text. Reinforcement is drawn with the trade-neutral `drafting.path`, `drafting.distribute` and
 * `drafting.modify`; what is structural is only how a bar callout reads. Nothing here sizes or checks anything.
 */

export interface RebarLabelSpec {
  /** Bars in the group, if the label counts them. */
  readonly count?: number;
  /** The bar's name as the drawing writes it (`#5`, `16M`, `Ø16`). Never looked up or checked. */
  readonly bar: string;
  readonly spacing?: Measure;
  /** Text after the quantity and spacing (`TOP`, `EACH WAY`, `CONT.`). */
  readonly note?: string;
  /** The word between the bar and its spacing (default `@`). */
  readonly at?: string;
  /** The word after the spacing (default `O.C.`). Pass an empty string for none. */
  readonly onCenter?: string;
}

const LABEL_KEYS = knownOptionKeys<RebarLabelSpec>({ count: true, bar: true, spacing: true, note: true, at: true, onCenter: true });

export const reinforcement = {
  /**
   * The text of a bar callout from what the drawing states: `(4) #5 @ 12" O.C. TOP`. The bar's name is yours; nothing is
   * looked up. Spacing prints in the project's units. Pass the result to `drafting.calloutStack` or `drafting.note`.
   */
  label(ctx: ScriptContext, spec: RebarLabelSpec): string {
    assertKnownOptions(spec, LABEL_KEYS, "reinforcement.label");
    if (!spec.bar || !spec.bar.trim()) throw new ScriptRunError("reinforcement.label: `bar` is the bar's name as the drawing writes it (for example #5).");
    const parts: string[] = [];
    if (spec.count !== undefined) {
      if (!Number.isInteger(spec.count) || spec.count < 1) throw new ScriptRunError("reinforcement.label: count is a whole number of at least 1.");
      parts.push(`(${spec.count})`);
    }
    parts.push(spec.bar.trim());
    if (spec.spacing) {
      const s = measureIn(spec.spacing, "mm");
      if (!(s > 0)) throw new ScriptRunError("reinforcement.label: spacing must be more than zero.");
      const text = onWorking(ctx, "reinforcement.label", (m) => fineLengthText(s, unitSystemOf(m)));
      parts.push(`${spec.at ?? "@"} ${text}${(spec.onCenter ?? "O.C.") === "" ? "" : ` ${spec.onCenter ?? "O.C."}`}`);
    }
    if (spec.note) parts.push(spec.note.trim());
    return parts.join(" ");
  },
};
