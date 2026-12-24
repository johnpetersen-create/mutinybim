import { inchesOfDn } from "../routing/pipe/nominal-size";
import { reviewPipeBody, type PipeBodyReview } from "../routing/pipe/specs";
import type { RunSize } from "../routing/types";

/** A stated diameter this near the drawn one is the drawn one, mm. */
const SAME_DIAMETER_MM = 0.1;

/** Read the same stated diameter for a known product and for each possible material choice.
 * Check a listed nominal first. Only external diameters can instead name an exact DN. */
export function importedPipeBody(size: Extract<RunSize, { shape: "pipe" }>, outsideMm: number, allowDn: boolean): PipeBodyReview | "outside" | null {
  const direct = reviewPipeBody(size, outsideMm);
  if (direct || !allowDn) return direct;
  const dn = Math.round(size.nominalMm);
  const inches = Math.abs(dn - size.nominalMm) < 1e-6 ? inchesOfDn(dn) : null;
  if (inches === null) return null;
  const named = reviewPipeBody({ ...size, nominalMm: Number((inches * 25.4).toPrecision(15)) }, outsideMm);
  if (!named) return null;
  // A tube sold by its outside diameter (15 mm copper) can be closer to that width than to the DN's.
  const asOutside = named.status === "matches" ? Math.abs(named.outsideMm - outsideMm) : SAME_DIAMETER_MM;
  return Math.abs(size.nominalMm - outsideMm) < asOutside ? "outside" : named;
}
