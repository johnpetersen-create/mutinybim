import { INTERNAL_ORIGIN, modelToShared, organizationOf, phaseDemolishedOf, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { querySurfaceElevation, siteOf } from "@permitzip/bim-pack/runtime";
import { datumKey, isProjectDatum, logMm, PROJECT_DATUM, type BoringCollar } from "./log";
import type { CollarPlace, GradeAtHole } from "./readout";

type Elements = Readonly<Record<string, BimElement>>;

/** Heights this close are one height. */
const SAME_MM = 0.5;

/**
 * The site's vertical datum and project zero's reading in it. The kernel
 * stores an unset tie as a zero shift, so a zero shift says nothing: a site
 * with a named datum and no shift isn't tied. A site whose project zero really
 * reads 0 is tied by giving the boring a conversion to `project`.
 */
function siteTie(elements: Elements): { readonly datum: string | null; readonly projectZeroMm: number | null } {
  const site = siteOf({ elements });
  const datum = site.crs?.verticalDatum?.trim() || null;
  const zero = modelToShared(site, INTERNAL_ORIGIN).elevation;
  return { datum, projectZeroMm: Number.isFinite(zero) && zero !== 0 ? zero : null };
}

/** Puts a collar at a model height, or says why the site and the log can't be compared. */
export function placeCollar(elements: Elements, collar: BoringCollar): CollarPlace {
  const logged = logMm(collar.elevation, collar.unit);
  const inProject = (mm: number): CollarPlace => ({ status: "placed", elevationsIn: PROJECT_DATUM, collarElevationMm: mm, collarModelZMm: mm });
  if (isProjectDatum(collar.datum)) return inProject(logged);

  const { conversion } = collar;
  const converted = conversion ? logged + logMm(conversion.add, conversion.unit) : null;
  const tie = siteTie(elements);
  const blocked = (reason: string): CollarPlace => ({ status: "blocked", reason });
  const direct = tie.datum !== null && datumKey(tie.datum) === datumKey(collar.datum);
  const toSite = tie.datum !== null && conversion !== undefined && datumKey(conversion.to) === datumKey(tie.datum);
  const toProject = conversion !== undefined && isProjectDatum(conversion.to);

  if (tie.datum !== null && (direct || toSite)) {
    const elevation = direct || converted === null ? logged : converted;
    if (tie.projectZeroMm !== null) {
      const z = elevation - tie.projectZeroMm;
      if (toProject && converted !== null && Math.abs(converted - z) > SAME_MM) {
        return blocked(`The site's own ${tie.datum} elevation and the boring's conversion to project elevations put the collar at two different heights. Correct one of them.`);
      }
      return { status: "placed", elevationsIn: tie.datum, collarElevationMm: elevation, collarModelZMm: z };
    }
    if (!toProject) return blocked(`The site names ${tie.datum}, but project zero has no elevation in it, or one of exactly 0, which looks the same. Set project zero's elevation, or give the boring a conversion to project elevations.`);
  }
  if (toProject && converted !== null) return inProject(converted);
  if (tie.datum === null) return blocked(`The boring is logged in ${collar.datum} and the site has no vertical datum. Set the site's datum and project zero's elevation in it.`);
  return blocked(
    conversion
      ? `The boring is logged in ${collar.datum} and its conversion ends in ${conversion.to}, but the site is in ${tie.datum}.`
      : `The boring is logged in ${collar.datum} and the site is in ${tie.datum}, with no conversion between them.`,
  );
}

/** Finished proposed ground: marked `proposed`, and not demolished in a later phase. */
function isProposedGround(elements: Elements): (el: BimElement) => boolean {
  return (el) => Reflect.get(el, "role") === "proposed" &&
    (el.phaseDemolished === undefined || phaseDemolishedOf(organizationOf({ elements, connections: [] }), el) === null);
}

/** Proposed ground over a point. Existing ground is never used in its place, and two surfaces that disagree give no answer. */
export function proposedGradeAt(elements: Elements, at: Vec2): GradeAtHole {
  const filter = isProposedGround(elements);
  const read = (pick: "highest" | "lowest") => querySurfaceElevation(elements, at.x, at.y, { filter, pick, includeSlope: false });
  const high = read("highest");
  const low = read("lowest");
  if (!high || !low) return { status: "not_read", reason: "No proposed ground covers the hole." };
  if (high.elevationMm - low.elevationMm > SAME_MM) return { status: "not_read", reason: `Two proposed surfaces disagree at the hole (${high.elementId} and ${low.elementId}).` };
  return { status: "read", modelZMm: high.elevationMm, surfaceId: high.elementId };
}
