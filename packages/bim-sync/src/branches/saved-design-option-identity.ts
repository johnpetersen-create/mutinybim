import { actorSchema, isBranchId } from "@permitzip/bim-kernel";
import { z } from "zod";

// Receipts and selections refer to the same native history. Never normalize
// a saved ID like a display label, even when a user pastes a pin.
const present = (id: string) => id.trim().length > 0;
export const optionActorId = actorSchema.shape.id.refine(present);
export const optionBaseId = z.string().max(200).refine((id) => present(id) && !id.includes("~"));
export const optionBranchId = z.string().max(64).refine(isBranchId);
export const optionVersion = z.strictObject({
  versionId: z.string().max(160).refine(present),
  revision: z.number().int().nonnegative(),
});
export const savedOptionVersion = optionVersion.extend({ savedBy: optionActorId });
