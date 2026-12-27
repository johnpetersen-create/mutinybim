import { ANALYTICAL_SOURCE_IDS_KEY, ANALYTICAL_SOURCE_MODEL_KEY, ANALYTICAL_STAND_IN_KEY, LINKED_WALL_ROOM_DETECTOR_ID,
  summarizeLinkedModels, type BimElement, type ModelState } from "@permitzip/bim-kernel";

/** Fields that say a record came from, or sits on, a linked model's element: hosts, copies, imports and stand-ins. */
const LINK_FIELDS: ReadonlySet<string> = new Set(["referenceId", "linkedModelId", "ifcReferenceId", "linkedCopy",
  ANALYTICAL_STAND_IN_KEY, ANALYTICAL_SOURCE_MODEL_KEY, ANALYTICAL_SOURCE_IDS_KEY]);
/** A linked element's key, as a dimension stores it, and how a space says it was made from a linked model. */
const isLinkText = (text: string) => /^linked:\S/.test(text) || text === "from_linked_room" || text === LINKED_WALL_ROOM_DETECTOR_ID;

/** Looks at every depth, so a link named somewhere new under one of these names still counts. */
function mentionsLink(value: unknown): boolean {
  if (typeof value === "string") return isLinkText(value);
  if (typeof value !== "object" || value === null) return false;
  const fields = value as Readonly<Record<string, unknown>>;
  for (const field in fields) if (LINK_FIELDS.has(field) && fields[field] || mentionsLink(fields[field])) return true;
  return false;
}

function namesLink(element: BimElement): boolean {
  if (element.kind === "view_template" && Object.keys(element.props?.references ?? {}).length > 0) return true;
  return mentionsLink(element);
}

/** The host can attest only to its registry. A fork or a staged edit can still name a link. */
export function modelNamesLink(model: ModelState, elements: readonly BimElement[]): boolean {
  return summarizeLinkedModels([], model.elements).length > 0 || elements.some(namesLink);
}
