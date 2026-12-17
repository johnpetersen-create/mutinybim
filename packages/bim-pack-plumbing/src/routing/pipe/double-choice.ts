import type { BimElement, FittingFamily, FittingFamilyRow, PartInstance } from "@permitzip/bim-kernel";
import { fixtureClassOf } from "../../checks/vent-layout";

/**
 * Which double a second branch makes (#1176). Back-to-back water closets take
 * the long-turn double fixture fitting: a double sanitary tee pattern doesn't
 * receive back-to-back water closets (IPC 706.3), and the double fixture
 * fitting is the fitting made for them. Two of anything else keep the first
 * double in library order (a double sanitary tee). A route that names a double
 * in `fittings` gets that one, and the `common-vent` rule still reports a short
 * pattern it shouldn't have.
 */
export function plumbingDoubleFor(single: FittingFamily, ends: readonly (PartInstance | null)[], elements: Readonly<Record<string, BimElement>>): string | null {
  if (single.id !== "dwv.sanitary_tee") return null;
  const closets = ends.filter((p): p is PartInstance => p !== null && fixtureClassOf(elements, p) === "water_closet");
  return closets.length >= 2 ? "dwv.double_fixture_fitting" : null;
}

/** The plumbing fitting rows with the add-on's choice of double on the single families that have one. */
export function withDoubleChoice(rows: readonly FittingFamilyRow[]): readonly FittingFamilyRow[] {
  return rows.map((row) => (row.family.id === "dwv.sanitary_tee" ? { ...row, doubleFor: plumbingDoubleFor } : row));
}
