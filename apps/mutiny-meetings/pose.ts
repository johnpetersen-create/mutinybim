import { z } from "zod";

export const MAX_PROJECT_DIAGONAL_M = 5000;
export const BUILTIN_VIEW_M = 125;

// The walker sends feet in scene metres and normalizes yaw with atan2.
// These are wire limits, independent of the size of the selected building.
export const poseSchema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
  yaw: z.number().min(-Math.PI).max(Math.PI),
  pitch: z
    .number()
    .min(-Math.PI / 2)
    .max(Math.PI / 2),
  eyeHeight: z.number().min(0.5).max(2.5),
});

// The relay never sees the GLB. It can enforce the import ceiling, while
// each viewer uses the loaded diagonal. The front of the building is z=0,
// so allow its full depth plus the usual clearance for spawning and flight.
export function stageReach(stage: string, diagonalM = MAX_PROJECT_DIAGONAL_M) {
  if (stage === "lobby" || stage === "studio") return BUILTIN_VIEW_M;
  if (
    (stage === "project" || stage.startsWith("project:")) &&
    diagonalM > 0 &&
    diagonalM <= MAX_PROJECT_DIAGONAL_M
  )
    return diagonalM + BUILTIN_VIEW_M;
  return 0;
}

export function readPose(value: unknown, reach: number) {
  if (!(reach > 0 && reach <= MAX_PROJECT_DIAGONAL_M + BUILTIN_VIEW_M)) return null;
  const result = poseSchema.safeParse(value);
  if (!result.success) return null;
  const { x, y, z } = result.data;
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= reach ? result.data : null;
}
