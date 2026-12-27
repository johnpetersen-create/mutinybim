import type { LengthLabel } from "@permitzip/bim-units";
import { z } from "zod";
import { lengthText, paperLengthText, type UnitSystem } from "./display-units";

/** A measured value in a generated caption. Keep the measurement, so changing
 * display units never requires parsing a label or rounding it a second time. */
export const lengthLabelSchema: z.ZodType<LengthLabel> = z.object({
  kind: z.literal("length"),
  format: z.literal("size").optional(),
  mm: z.number().finite(),
  prefix: z.string().max(420),
  suffix: z.string().max(60),
  units: z.enum(["imperial", "metric"]),
}).strict();

export type { LengthLabel };

/** Without a model (for example the original command preview), use the author's units. */
export function lengthLabelText(label: LengthLabel, units: UnitSystem = label.units): string {
  const print = label.format === "size" ? paperLengthText : lengthText;
  return label.prefix + print(label.mm, units) + label.suffix;
}
