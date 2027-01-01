import { independentFork } from "./graph/audience-projection";
import type { OrganizationEntry } from "./organization/model";
import { MESH_FILE_KIND, meshFileIdsOf } from "./part-model/mesh-file";
import { standardProjectParameter } from "./project-parameters";
import { elementValues } from "./store";
import type { BimElement, ModelState, Sheet, ViewElement } from "./types";
import type { DrawingItem } from "./documents";

/**
 * How a model draws, without what it draws: the start of a new project.
 *
 * Kept: levels, sheets with their title blocks and notes, views, view
 * templates, details, text and tag styles, groups, phases, types and
 * settings. Left out: every modelled element and its connections, reviews,
 * revisions, placed pictures and PDFs, and the facts that name one project (its number, address,
 * client, engineer and issue date). The firm's name stays, and a firm's own
 * project fields stay without their values.
 *
 * The list of kinds is what is kept, so a kind this build doesn't know is
 * left out rather than carried into someone's next project.
 */

/** The one standard fact that belongs to the firm rather than to a project. */
const FIRM_FACT = "firm_name";

/** View settings that name elements, linked models or grids of the building being left behind. */
const BUILDING_VIEW_PROPS: ReadonlySet<string> = new Set([
  "hiddenElementIds", "halftoneElementIds", "fullInkElementIds", "hatchedElementIds", "installStatusFilter", "linkedElementIds", "linkedSystemIds", "lastReviewedRevision",
  "references", "gridHeads", "gridHeadOffsetsMm", "runLabelMoves", "openingMarks", "walkCourse", "walkPhoto", "flythrough",
]);

function withoutBuildingProps<P extends object>(props: P): P {
  return Object.fromEntries(Object.entries(props).filter(([key]) => !BUILDING_VIEW_PROPS.has(key))) as P;
}

function setupEntry(entry: OrganizationEntry): OrganizationEntry | null {
  switch (entry.type) {
    case "group": {
      const { typical: _copies, ...group } = entry;
      return group;
    }
    case "settings": {
      const { lockedElementIds: _locked, ...settings } = entry;
      return settings;
    }
    case "project_parameter":
      if (entry.publication) return null;
      if (entry.key === FIRM_FACT) return entry;
      return standardProjectParameter(entry.key) || !entry.def ? null : { ...entry, value: "" };
    case "phase":
    case "phase_filter":
    case "tag_style":
    case "text_style":
    case "addon":
    case "discipline":
    case "operating_schedule":
    case "performance_curve":
    case "routing_zone_rules":
      return entry;
    default:
      return null;
  }
}

function setupSheet(sheet: Sheet): Sheet {
  const { revisions: _revisions, fields, ...props } = sheet.props ?? {};
  const firm = fields?.[FIRM_FACT];
  return { ...sheet, props: { ...props, ...(firm ? { fields: { [FIRM_FACT]: firm } } : {}) } };
}

/** The record as the setup keeps it, before anything that needs a left-out record goes too. Null: left out. */
function setupRecord(el: BimElement): BimElement | null {
  // A removed default (a text style, a phase) stays removed; nothing else removed is worth carrying.
  if (el.kind === "organization") {
    const entry = setupEntry(el.entry);
    return entry && { ...el, entry };
  }
  if ("deleted" in el && el.deleted) return null;
  switch (el.kind) {
    case "level": {
      const { source: _link, ...level } = el;
      return level;
    }
    case "part_type":
    case "element_type":
    case "service_catalog":
    case "viewport":
      return el;
    case "view_template":
      return { ...el, props: withoutBuildingProps(el.props) };
    case "view":
      // A person's own working 3D view is not part of the set.
      return el.props?.workingFor ? null : { ...el, ...(el.props ? { props: withoutBuildingProps(el.props) } : {}) };
    case "sheet":
      return setupSheet(el);
    case "sheet_set":
      return el;
    case "drawing_item":
      return itemBelongsToSetup(el) ? el : null;
    default:
      return null;
  }
}

/** Notes and linework stay. Tags label elements, clouds and markups record a review, and a placed picture or PDF (a survey, a site photo) is the old project's. */
function itemBelongsToSetup(item: DrawingItem): boolean {
  if (item.shape === "tag" || item.shape === "cloud" || item.shape === "markup") return false;
  return item.figure?.kind !== "image" && item.figure?.kind !== "pdf";
}

interface Ids { has(id: string): boolean }

/** Fields that hold element ids without saying so in their name: a profile's structures and a diagram's hints. */
const ID_FIELDS: ReadonlySet<string> = new Set(["id", "hidden", "roots", "systemScope"]);
/** A component's or chart's own settings, whose names its add-on chooses. */
const OPEN_FIELDS: ReadonlySet<string> = new Set(["options", "params"]);
const holdsId = (field: string): boolean => /Ids?$/.test(field) || ID_FIELDS.has(field) || OPEN_FIELDS.has(field);

/**
 * Each of `ids` a stored value names, at any depth. Only fields that hold ids
 * count: a person can call an element "site", which is also a word settings use.
 */
function* idsNamed(value: unknown, ids: Ids, isId = false): Generator<string> {
  if (typeof value === "string") {
    if (isId && ids.has(value)) yield value;
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const inner of value) yield* idsNamed(inner, ids, isId);
    return;
  }
  for (const [field, inner] of Object.entries(value) as [string, unknown][]) {
    // Under an open field, every setting may be an id.
    yield* idsNamed(inner, ids, holdsId(field));
    if (OPEN_FIELDS.has(field) && typeof inner === "object" && inner !== null) yield* idsNamed(Object.values(inner), ids, true);
  }
}

const names = (value: unknown, ids: Ids): boolean => idsNamed(value, ids).next().done !== true;

/** The parts of a drawing record that can name another record. */
function drawingNeeds(el: BimElement): unknown {
  switch (el.kind) {
    case "view":
      return el.props;
    case "viewport":
      return { sheetId: el.sheetId, viewId: el.viewId };
    case "drawing_item":
      return { ownerId: el.ownerId, parts: [el.dim, el.callout, el.block, el.figure, el.component, el.lengthLabel, el.note] };
    default:
      return undefined;
  }
}

/** Notes drawn in model space describe the building, unless the view is a detail that stands on its own. */
function drawnOverBuilding(item: DrawingItem, elements: ReadonlyMap<string, BimElement>): boolean {
  const owner = elements.get(item.ownerId);
  if (owner?.kind === "sheet") return false;
  return !(owner?.kind === "view" && (owner as ViewElement).viewType === "detail");
}

/**
 * A new, independent model holding only `source`'s drawing setup. Reads every
 * record once, then the kept drawings until none needs a record that was left
 * out: one element's schedule goes with that element, and its viewport goes too.
 */
export function drawingSetupOf(source: ModelState, modelId: string): ModelState {
  const kept = new Map<string, BimElement>();
  const left = new Set<string>();
  const meshes = new Map<string, BimElement>();
  for (const el of elementValues(source.elements)) {
    const record = setupRecord(el);
    if (record) kept.set(el.id, record);
    else left.add(el.id);
    if ((el.kind as string) === MESH_FILE_KIND) meshes.set(el.id, el);
  }
  // An imported part type draws from a mesh stored beside it: the type can't be placed again without it.
  if (meshes.size > 0) {
    for (const el of [...kept.values()]) {
      if (el.kind !== "part_type") continue;
      for (const id of new Set([...idsNamed(el.definition, meshes), ...meshFileIdsOf(el.definition)])) {
        const mesh = meshes.get(id);
        if (mesh) kept.set(id, mesh);
        left.delete(id);
      }
    }
  }
  for (const [id, el] of kept) {
    if (el.kind !== "drawing_item" || !drawnOverBuilding(el, kept)) continue;
    kept.delete(id);
    left.add(id);
  }
  for (let settled = false; !settled; ) {
    settled = true;
    for (const [id, el] of kept) {
      if (!names(drawingNeeds(el), left)) continue;
      kept.delete(id);
      left.add(id);
      settled = false;
    }
  }
  const elements: Record<string, BimElement> = {};
  for (const [id, el] of kept) {
    elements[id] = el.kind === "sheet"
      ? { ...el, viewIds: el.viewIds.filter((view) => kept.has(view)) }
      : el.kind === "sheet_set"
        ? { ...el, sheetIds: el.sheetIds.filter((sheetId) => kept.has(sheetId)) }
        : el;
  }
  return independentFork({ ...source, elements, connections: [] }, modelId);
}
