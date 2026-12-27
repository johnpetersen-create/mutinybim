import { activeClassRegistry, classSolidsFace, isOpenToStructure, kindNatureOf, kindRowOf, neverSeen, type BimElement, type ModelState } from "@permitzip/bim-kernel";

/** The kernel's own natures for what isn't built. An add-on's own nature (`<pack>.<name>`) says nothing we can rely on. */
const NOT_BUILT: ReadonlySet<string> = new Set(["intent", "record", "document"]);

/** Nothing says this record has a body of its own: not its kind, and not its class. A kind or class whose add-on isn't here says so of nothing. */
export function namesNoBody(e: BimElement, elements: ModelState["elements"]): boolean {
  const row = kindRowOf(e.kind);
  if (!row || row.solid || row.displaySupplement) return false;
  const classes = activeClassRegistry();
  const classId = "classId" in e ? e.classId : undefined;
  return !(classId && !classes.getClass(classId)) && !classSolidsFace(e, elements, classes);
}

/**
 * Why nothing can touch this record: its kind's row says it is an intent, a record or a document, as the IFC and
 * mesh exports read it. Null when the kind is physical, unknown, or anything else about the record could draw a body.
 * `kindHasBody` can't answer this: it is false for walls, slabs and columns, whose bodies the kernel draws itself.
 * An add-on can say it of a kind that has no row (`neverSeen`), and a ceiling open to the structure has no board.
 */
export function bodilessRecord(e: BimElement, elements: ModelState["elements"]): string | null {
  if (neverSeen(e.kind)) return "record-not-a-built-thing";
  if (e.kind === "ceiling" && isOpenToStructure(e)) return "ceiling-without-a-board";
  const row = kindRowOf(e.kind);
  const nature = row && kindNatureOf(row);
  if (!row || !nature || !NOT_BUILT.has(nature)) return null;
  // `moveObstacle` marks a kind that mixes bodies and inputs; only its own word on each record counts.
  return row.moveObstacle || !namesNoBody(e, elements) ? null : `${nature}-not-a-built-thing`;
}
