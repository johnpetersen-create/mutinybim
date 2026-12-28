import { z } from "zod";

/** The add-ons a run or lookup names: the model's set as the host resolved it. */
export const scriptAddOnsSchema = z.array(z.object({
  id: z.string().min(1).max(200),
  version: z.string().min(1).max(64),
  digest: z.string().min(1).max(128).optional(),
  tier: z.string().min(1).max(40).optional(),
})).max(100);
