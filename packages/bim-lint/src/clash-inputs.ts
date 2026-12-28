import { canonicalJson, KEYNOTE_FIELD, paramNamed, type BimElement, type ModelState } from "@permitzip/bim-kernel";

/**
 * What a clash check never reads. Two records that differ only here get the
 * same clash answer, so a save that only adds a keynote to a duct needs no
 * check of the duct's surroundings.
 *
 * This lists what is NOT read, so a field nobody thought of is checked: a slow
 * check is better than a missed clash. `clash-inputs.test.ts` in bim-script
 * runs the rules over the Showcase and fails when one reads a field listed here.
 */
export const NOT_READ_BY_CLASH_CHECKS = {
  /** On any record: which save wrote it. */
  record: ["version", "authoredRev"],
  /** Text metadata only, excluding declared part parameters. */
  values: [KEYNOTE_FIELD],
} as const;

const RECORD: ReadonlySet<string> = new Set(NOT_READ_BY_CLASH_CHECKS.record);
type Elements = ModelState["elements"];

// A library can name an actual dimension "keynote". A missing type also
// means we can't establish that a string is just an annotation.
function drawingText(el: BimElement, elements: Elements | undefined, key: string, value: unknown): boolean {
  if (typeof value !== "string" || !VALUES.has(key)) return false;
  if (el.kind !== "part") return true;
  const type = elements?.[el.typeId];
  return type?.kind === "part_type" && !paramNamed(type.definition, key);
}

const VALUES: ReadonlySet<string> = new Set(NOT_READ_BY_CLASH_CHECKS.values);

function without(record: object, left: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !left.has(key)));
}

function clashInputs(el: BimElement, elements: Elements | undefined): string {
  const record = without(el, RECORD);
  if (typeof record.values === "object" && record.values !== null) {
    const values = Object.fromEntries(Object.entries(record.values).filter(([key, value]) => !drawingText(el, elements, key, value)));
    // The first keynote on a part can also be its first value.
    if (Object.keys(values).length > 0) record.values = values;
    else delete record.values;
  }
  return canonicalJson(record);
}

/** Whether a clash check answers the same for both states of one record. A record made or removed never does. */
export function sameForClashChecks(was: BimElement | undefined, now: BimElement | undefined, before?: Elements, after?: Elements): boolean {
  return was === now || (was !== undefined && now !== undefined && clashInputs(was, before) === clashInputs(now, after));
}
