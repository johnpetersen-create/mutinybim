import { activePackSet } from "../packs/scope";
import { asElementId, type BimElement, type ModelState, type PartInstance } from "../types";
import { ridesOf, type PartRide } from "./ride-schema";
import { rideSettings } from "./settings";
import { USABLE_SOURCE_POINT } from "./usable";

/**
 * A part that goes along when something else moves: the hardware on what
 * opens, a sign on a gate. Each body of it can go with a different piece of
 * what carries it, and one that is fixed to the building stays.
 *
 * The part's type says it once (its `rides` behaviour), for the thing its parts are put on.
 * What isn't said is worked out from where the body sits, by whatever moves
 * the carrier. A placed part's own `use.rides*` values win.
 */

/** How one body goes along: with this piece, not at all, or `null` for "see where it sits". */
export type RideOf = { readonly piece: string } | "stays" | null;

/** One part on one carrier. */
export interface Ride {
  of(body: string, feature?: string): RideOf;
}

type Elements = ModelState["elements"];

const BY_PLACE: Ride = { of: () => null };

function statedRide(rides: readonly PartRide[]): Ride {
  const rest = rides.find((r) => r.body === undefined);
  const byBody = new Map(rides.flatMap((r) => (r.body === undefined ? [] : [[r.body, r] as const])));
  return {
    of(body, feature = "") {
      const line = byBody.get(feature) ?? byBody.get(body) ?? rest;
      return line?.stays ? "stays" : line?.piece !== undefined ? { piece: line.piece } : null;
    },
  };
}

/** Whether an add-on says this part is put on that element. One that fails says nothing. */
function putOn(part: PartInstance, carrier: BimElement, elements: Elements): boolean {
  return activePackSet().items(USABLE_SOURCE_POINT).some((row) => {
    if (!row.carries || !row.kinds.includes(carrier.kind)) return false;
    try {
      return row.carries(carrier, part, elements);
    } catch {
      return false;
    }
  });
}

/** How this part goes along when `carrierId` moves; null when it has nothing to do with it. */
export function rideOn(elements: Elements, carrierId: string, partId: string): Ride | null {
  const part = elements[asElementId(partId)];
  const carrier = elements[asElementId(carrierId)];
  if (part?.kind !== "part" || !carrier || carrierId === partId) return null;
  const own = rideSettings(part, elements);
  if (own.rides === false) return null;
  const type = elements[part.typeId];
  const stated = type?.kind === "part_type" ? ridesOf(type.definition)?.bodies : undefined;
  if (own.on !== undefined ? own.on !== carrierId : !putOn(part, carrier, elements)) return null;
  const { piece } = own;
  if (piece !== undefined) return { of: () => ({ piece }) };
  return stated ? statedRide(stated) : BY_PLACE;
}

/** Whether this part is told not to go along with anything. */
export function staysPut(elements: Elements, partId: string): boolean {
  const part = elements[asElementId(partId)];
  return part?.kind === "part" && rideSettings(part, elements).rides === false;
}
