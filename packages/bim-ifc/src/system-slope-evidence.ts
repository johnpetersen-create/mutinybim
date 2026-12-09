import { pipeDesignSchema, type PipeDesign } from "@permitzip/bim-kernel";

/** Source-declared size bands in the model's own units, never an authorization to use them. */
export const SYSTEM_SLOPE_BANDS = "SlopeBandsInPerFt";

export function readSystemSlopeBands(value: unknown): NonNullable<PipeDesign["slopes"]> | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const result = pipeDesignSchema.shape.slopes.safeParse(JSON.parse(value));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
