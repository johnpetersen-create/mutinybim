import { activeClassRegistry, classSolidsFace, kindNatureOf, kindRowOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";

/** The kernel's own natures for what isn't built. An add-on's own nature (`<pack>.<name>`) says nothing we can rely on. */
const NOT_BUILT: ReadonlySet<string> = new Set(["intent", "record", "document"]);

/**
 * Why nothing can touch this record: its kind's row says it is an intent, a record or a document, as the IFC and
 * mesh exports read it. Null when the kind is physical, unknown, or anything else about the record could draw a body.
 * `kindHasBody` can't answer this: it is false for walls, slabs and columns, whose bodies the kernel draws itself.
 */
export function bodilessRecord(e: BimElement, elements: ModelState["elements"]): string | null {
  const row = kindRowOf(e.kind);
  const nature = row && kindNatureOf(row);
  if (!row || !nature || !NOT_BUILT.has(nature)) return null;
  // `moveObstacle` marks a kind that mixes bodies and inputs; only its own word on each record counts.
  if (row.solid || row.displaySupplement || row.moveObstacle) return null;
  const classes = activeClassRegistry();
  const classId = "classId" in e ? e.classId : undefined;
  if (classId && !classes.getClass(classId) || classSolidsFace(e, elements, classes)) return null;
  return `${nature}-not-a-built-thing`;
}
