import { z } from "zod";
import { behaviorReader, type PartBehaviorRow } from "../part-model/behaviors";
import { GROUND_BODY, isPartModel3 } from "../part-model/schema-3";
import type { PartIssue, PartTypeDefinition } from "../parts";

export const partRideSchema = z.looseObject({
  /** The body this is about, or one drawn feature by its id. Absent: everything without a line of its own. */
  body: z.string().min(1).max(80).optional(),
  /** The moving piece of the carrier it goes with. Absent: the one it sits on. */
  piece: z.string().min(1).max(48).optional(),
  /** It is fixed to the building and never moves. */
  stays: z.literal(true).optional(),
}).refine((r) => !(r.stays && r.piece !== undefined), "goes with a piece or stays, not both");
export type PartRide = z.infer<typeof partRideSchema>;

export const partRidesSchema = z.looseObject({ bodies: z.array(partRideSchema).min(1).max(256) });
export type PartRides = z.infer<typeof partRidesSchema>;

/** Each body is named once, and only bodies and features the part has. */
function rideIssues({ bodies }: PartRides, def: PartTypeDefinition): PartIssue[] {
  const own = def.model && isPartModel3(def.model) ? def.model.bodies.map((b) => b.id) : [];
  const has = new Set([GROUND_BODY, ...own, ...(def.model?.features ?? []).map((f) => f.id)]);
  const seen = new Set<string | undefined>();
  return bodies.flatMap(({ body }) => {
    const again = seen.has(body);
    seen.add(body);
    if (again) return [{ field: "bodies", message: body === undefined ? "Two lines say how the rest of the part goes along; keep one" : `${body} is listed twice` }];
    if (body === undefined || has.has(body)) return [];
    return [{ field: "bodies", message: `There is no body or feature ${body} to go along; the part has ${[...has].slice(0, 20).join(", ")}` }];
  });
}

/** Which of a part's bodies go along when what it is put on moves (ride.ts). */
export const RIDES_BEHAVIOR: PartBehaviorRow<PartRides> = {
  kind: "rides",
  label: "Goes along",
  schema: partRidesSchema,
  issues: (rides, { definition }) => rideIssues(rides, definition),
};

export const ridesOf = behaviorReader(RIDES_BEHAVIOR);
