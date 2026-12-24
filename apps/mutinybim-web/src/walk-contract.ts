import { z } from "zod";

// These are the only guest fields relayed to other walkers. No actions, element references or arbitrary extras.
const coordinate = z.number().min(-1e6).max(1e6);
export const walkPose = z.strictObject({
  x: coordinate, y: coordinate, z: coordinate,
  yaw: z.number().min(-Math.PI).max(Math.PI), pitch: z.number().min(-Math.PI).max(Math.PI),
  eyeHeight: z.number().min(0).max(5),
});
export const walkKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const guestName = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const attendance = z.looseObject({
  peers: z.array(z.looseObject({ id: z.string(), name: guestName, pose: walkPose })),
  remainingMs: z.number().positive(),
});
export const linkStatus = z.looseObject({
  active: z.looseObject({ expires: z.number(), revision: z.number(), key: walkKey.optional() }).nullable(),
});
const point = z.tuple([coordinate, coordinate, coordinate]);
export const walkStart = z.looseObject({ eye: point, target: point, fov: z.number().min(5).max(120) }).nullable();
