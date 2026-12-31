// SPDX-License-Identifier: Apache-2.0
/** `building.hostReview` (#232): is what is mounted on a wall, slab, roof or another part still on it? */
import { reviewHosts } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export interface HostReviewSpec {
  /** Only these placed parts. Left out: every placed part that names a host. */
  readonly parts?: readonly string[];
}

/**
 * `detached`: the host is gone, or there is none of it where the part is. `out_of_place`: the part is off its host or sunk
 * into it. `look`: it sits on its host, partly over an opening. `linked_not_read`: the host is in a linked file.
 */
export type HostReviewStatus = "detached" | "out_of_place" | "look" | "linked_not_read" | "sound";

export interface HostReviewItem {
  readonly partId: string;
  readonly mark: string;
  readonly hostKind: "slab" | "linked" | "wall_face" | "element" | "part" | "point_component" | "linked_wall_face";
  /** Null for a linked host. */
  readonly hostId: string | null;
  readonly host: string;
  readonly status: HostReviewStatus;
  readonly reason:
    /** `host_demolished`: the host is demolished while the part stays. */
    | "host_gone" | "host_demolished" | "host_cannot_support" | "over_opening" | "off_slab"
    | "past_wall_end" | "above_wall_top" | "below_wall_base" | "in_wall_opening"
    | "off_host" | "sunk_into_host" | "partly_over_opening" | "linked_host" | null;
  /** How far off, mm, where the reason is a distance. */
  readonly byMm: number | null;
  /** The opening cut where the part is mounted, for `in_wall_opening`. */
  readonly openingId: string | null;
}

export interface HostReview {
  readonly counts: Readonly<Record<HostReviewStatus, number>>;
  /** Everything that isn't sound, worst first. */
  readonly items: readonly HostReviewItem[];
  readonly soundIds: readonly string[];
}

const HELPER = "building.hostReview";
const OPTIONS = knownOptionKeys<HostReviewSpec>({ parts: true });

export function readHostReview(ctx: ScriptContext, spec: HostReviewSpec): HostReview {
  assertKnownOptions(spec, OPTIONS, HELPER);
  if (spec.parts !== undefined && !Array.isArray(spec.parts)) throw new ScriptRunError(`${HELPER}: parts is a list of placed part ids.`);
  return onCompleteWorking(ctx, HELPER, (model) => {
    try {
      const rows: readonly HostReviewItem[] = reviewHosts(model, spec.parts);
      const counts = { detached: 0, out_of_place: 0, look: 0, linked_not_read: 0, sound: 0 };
      for (const r of rows) counts[r.status] += 1;
      return { counts, items: rows.filter((r) => r.status !== "sound"), soundIds: rows.filter((r) => r.status === "sound").map((r) => r.partId) };
    } catch (error) {
      if (error instanceof RangeError) throw new ScriptRunError(`${HELPER}: ${error.message}`);
      throw error;
    }
  });
}
