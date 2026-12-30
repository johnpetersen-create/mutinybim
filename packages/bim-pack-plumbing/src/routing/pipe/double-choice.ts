import type { BimElement, DoubleChoiceBranch, FittingFamily, FittingFamilyRow, PartInstance } from "@permitzip/bim-kernel";
import { fixtureClassOf } from "../../checks/vent-layout";
import { isPumpedDischargePart } from "../../checks/venting";

/**
 * Which double a second branch makes (#1176, #1193). Back-to-back water closets
 * and any branch receiving pumping-action discharge (pumped-discharge fixtures,
 * appliances, pumps, or lifted `flow.pumped` runs) take the long-turn double
 * fixture fitting: a short-pattern double sanitary tee doesn't receive them
 * (IPC 706.3), and the double fixture fitting is the pattern made for them.
 * Two of anything else keep the first double in library order (a double
 * sanitary tee). A route that names a double in `fittings` gets that one, and
 * the `common-vent` rule still reports a short pattern it shouldn't have.
 */
export function plumbingDoubleFor(
  single: FittingFamily,
  ends: readonly (PartInstance | null)[],
  elements: Readonly<Record<string, BimElement>>,
  branches?: readonly DoubleChoiceBranch[],
): string | null {
  if (single.id !== "dwv.sanitary_tee") return null;
  const closets = ends.filter((p): p is PartInstance => p !== null && fixtureClassOf(elements, p) === "water_closet");
  if (closets.length >= 2) return "dwv.double_fixture_fitting";
  if (branches) {
    if (branches.some((b) => b.pumped || (b.part !== null && isPumpedDischargePart(elements, b.part, b.connectorId ?? undefined)))) {
      return "dwv.double_fixture_fitting";
    }
  } else if (ends.some((p) => p !== null && isPumpedDischargePart(elements, p))) {
    return "dwv.double_fixture_fitting";
  }
  return null;
}

/** The plumbing fitting rows with the add-on's choice of double on the single families that have one. */
export function withDoubleChoice(rows: readonly FittingFamilyRow[]): readonly FittingFamilyRow[] {
  return rows.map((row) => (row.family.id === "dwv.sanitary_tee" ? { ...row, doubleFor: plumbingDoubleFor } : row));
}
