/**
 * Which IFC classes a linked model's category setting covers. A file can write
 * a plain wall as IfcWall, IfcWallStandardCase or IfcWallElementedCase, and
 * "Walls" means all three. Written out rather than worked out from the name:
 * the standard case of IfcOpeningElement is IfcOpeningStandardCase.
 *
 * Curtain walls, stair flights and a slab typed as a roof are not here: they
 * are classes of their own, and a "Walls" setting doesn't name them. This is
 * about display only; what bounds a room is `linkedIfcKind`'s question.
 *
 * Keep this file free of imports: the editor's first screen loads it.
 */
const COVERED: Readonly<Record<string, readonly string[]>> = {
  IFCWALL: ["IFCWALLSTANDARDCASE", "IFCWALLELEMENTEDCASE"],
  IFCSLAB: ["IFCSLABSTANDARDCASE", "IFCSLABELEMENTEDCASE"],
  IFCDOOR: ["IFCDOORSTANDARDCASE"],
  IFCWINDOW: ["IFCWINDOWSTANDARDCASE"],
  IFCCOLUMN: ["IFCCOLUMNSTANDARDCASE"],
  IFCBEAM: ["IFCBEAMSTANDARDCASE"],
  IFCMEMBER: ["IFCMEMBERSTANDARDCASE"],
  IFCPLATE: ["IFCPLATESTANDARDCASE"],
  IFCOPENINGELEMENT: ["IFCOPENINGSTANDARDCASE"],
  IFCFURNISHINGELEMENT: ["IFCFURNITURE", "IFCSYSTEMFURNITUREELEMENT"],
};

const CATEGORY_OF: ReadonlyMap<string, string> = new Map(Object.entries(COVERED).flatMap(([category, classes]) => classes.map((c) => [c, category] as const)));

/** The category an IFC class (upper case) is set by: IFCWALL for IFCWALLSTANDARDCASE, itself when no other class covers it. */
export function linkedCategoryOf(ifcClass: string): string {
  return CATEGORY_OF.get(ifcClass) ?? ifcClass;
}

/** The other IFC classes a category's setting covers; none for most. */
export function classesCoveredBy(category: string): readonly string[] {
  return COVERED[category] ?? [];
}
