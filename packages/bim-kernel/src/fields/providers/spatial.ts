import { PARAM_UNIT_BINDINGS } from "@permitzip/bim-units";
import { PRODUCT_SELECTION_STATES, productValues } from "../../qto/product-values";
import { activePackSet } from "../../packs/scope";
import { packSetReadsRecorded, type PackSet } from "../../packs/set";
import { measureElement } from "../../qto/measure";
import { runSegmentProduct, systemRunLength } from "../../qto/run-bill-of-materials";
import { SPOOL_VALUE_KEY, isSpoolDomain, spoolOfSegment } from "../../qto/spools";
import { partDisplayName } from "../../part-display-name";
import { locatingSheets as shownOnSheets } from "../../drawing/sheet-lookup";
import { gridLocationOf } from "../../datums/grid-location";
import { constructionStageIdOf } from "../../qto/group";
import { ALLOCATION_POLICY_LABELS, allocationPolicyOf } from "../../requirements/policy";
import { groupIdOf, isOrganized, organizationOf } from "../../organization/model";
import { BUILTIN_CLASSES } from "../../registry/builtin";
import type { ClassId, FieldProvider, FieldReader, FieldWriter, ObjectClass, Registry, RelationshipResolver } from "../../registry/types";
import { segmentAxisLengthMm } from "../../routing/geometry";
import { specOfSize } from "../../routing/pipe/specs";
import { sizeLabel } from "../../routing/rules";
import { insulationLabel } from "../../routing/run-insulation";
import { elementOrder, elementValues, elementsOfKind, isFrozenElements } from "../../store";
import { registerRevisionCarry } from "../../revision-carry";
import { OCCUPANCY_COLUMNS, occupancyColumnValue } from "../../spaces/occupancy-fields";
import { spaceBasis } from "../../spaces/space-density";
import { isCalibrated, spaceLabel } from "../../spaces/space-geometry";
import { spaceMeasure, spaceOf, spacesOfZone, zonesOfSpace, zonesServedBy } from "../../spaces/space-index";
import { pinnedUse } from "../../spaces/space-use";
import type { DrawingUnderlay, Space, Zone } from "../../spaces/types";
import type { BimElement, ElementId, Room } from "../../types";
import { levelOf, roomOf } from "./level-room";
import { RISER_FIELDS } from "./riser";
import { command, finite, locked, textOrNull, type ProviderField } from "./support";

/**
 * Base fields every discipline shares (mark, type, family, level, room,
 * count), the level and room relationships they read through, and the
 * site's and levels' own quantities. A class a firm library adds (a
 * sprinkler head, a takeoff item) gets the base fields by
 * `withBaseFields`, so fire protection and general contracting rows read the
 * same vocabulary as everything else without a provider of their own.
 */

type Elements = Readonly<Record<string, BimElement>>;


// ---------------------------------------------------------------- level and room

export { levelOf, roomOf } from "./level-room";

/** "101 Office". */
export function roomText(r: Room): string | null {
  return textOrNull([r.number, r.name].filter((s) => s.trim() !== "").join(" "));
}

/** Kinds whose edit can move another element's answer (a level, the rooms/spaces, an opening's wall, a load point's run): an edit touching one rebuilds the index. */
const SHAPING_KINDS: ReadonlySet<BimElement["kind"]> = new Set(["level", "room", "space", "wall", "run_segment", "run_fitting"]);

type Inverse = ReadonlyMap<string, readonly ElementId[]>;

/**
 * Elements that point at `target` through `forward`, by target id, once per
 * model state, in model order. Carried to the next revision (the revision
 * carry, `revision-carry.ts`) when the edit touched none of `SHAPING_KINDS`:
 * then only the changed elements can have moved, and each is moved between
 * its old and new target's list at its place in model order.
 */
function inverseIndex(name: string, forward: (el: BimElement, elements: Elements) => string | null): (target: BimElement, elements: Elements) => readonly ElementId[] {
  const cache = new WeakMap<Elements, Inverse>();
  registerRevisionCarry(`spatial.${name}`, (from, to, changedIds) => {
    const index = cache.get(from);
    if (!index || cache.has(to) || !isFrozenElements(to)) return;
    const moves: Array<{ readonly id: ElementId; readonly was: string | null; readonly now: string | null }> = [];
    for (const id of changedIds) {
      const before = from[id];
      const after = to[id];
      if ((before && SHAPING_KINDS.has(before.kind)) || (after && SHAPING_KINDS.has(after.kind))) return;
      const el = after ?? before;
      if (!el) continue;
      const was = before ? forward(before, from) : null;
      const now = after ? forward(after, to) : null;
      if (was !== now) moves.push({ id: el.id, was, now });
    }
    if (moves.length === 0) {
      cache.set(to, index);
      return;
    }
    const order = elementOrder(to);
    const map = new Map(index);
    for (const { id, was, now } of moves) {
      if (was !== null) {
        const list = (map.get(was) ?? []).filter((x) => x !== id);
        if (list.length > 0) map.set(was, list);
        else map.delete(was);
      }
      if (now !== null) {
        const list = [...(map.get(now) ?? [])];
        const at = order.get(id) ?? Number.MAX_SAFE_INTEGER;
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((order.get(list[mid] ?? "") ?? Number.MAX_SAFE_INTEGER) < at) lo = mid + 1;
          else hi = mid;
        }
        list.splice(lo, 0, id);
        map.set(now, list);
      }
    }
    cache.set(to, map);
  });
  return (target, elements) => {
    let index = cache.get(elements);
    if (!index) {
      const map = new Map<string, ElementId[]>();
      for (const el of elementValues(elements)) {
        const to = forward(el, elements);
        if (to === null) continue;
        const list = map.get(to);
        if (list) list.push(el.id);
        else map.set(to, [el.id]);
      }
      index = map;
      cache.set(elements, index);
    }
    return index.get(target.id) ?? [];
  };
}

const levelMembers = inverseIndex("level_members", (el, elements) => levelOf(elements, el)?.id ?? null);
const roomMembers = inverseIndex("room_members", (el, elements) => roomOf(elements, el)?.id ?? null);

const onLevel: RelationshipResolver = (el, ctx) => {
  const l = levelOf(ctx.elements, el);
  return l ? [l.id] : [];
};
const inRoom: RelationshipResolver = (el, ctx) => {
  const r = roomOf(ctx.elements, el);
  return r ? [r.id] : [];
};

// ---------------------------------------------------------------- base fields

export const markOf = (el: BimElement): string | null => {
  if ("mark" in el && typeof el.mark === "string") return textOrNull(el.mark);
  if (el.kind === "riser_segment") return textOrNull(el.riserId);
  if (el.kind === "mep_system") return textOrNull(el.name);
  if (el.kind !== "load_point" && "values" in el && el.values && typeof el.values.mark === "string") return textOrNull(el.values.mark);
  return null;
};

export function typeNameOf(elements: Elements, el: BimElement, units?: "imperial" | "metric"): string | null {
  if (el.kind === "part") {
    const t = elements[el.typeId];
    return t?.kind === "part_type" ? textOrNull(partDisplayName(t.definition, units)) : null;
  }
  if (el.kind === "wall") return textOrNull(el.wallType);
  if (el.kind === "beam") return textOrNull(el.sectionName);
  if (el.kind === "run_segment") {
    return el.size.shape === "pipe"
      ? textOrNull(specOfSize(el.size)?.name ?? el.size.materialId ?? el.size.material)
      : textOrNull(sizeLabel(el.size));
  }
  if (el.kind === "riser_segment") return textOrNull(sizeLabel(el.profile));
  if (el.kind === "load_point") return textOrNull(el.connectionType);
  if ("typeName" in el && typeof el.typeName === "string") return textOrNull(el.typeName);
  return null;
}

function typeMarkOf(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "part") return null;
  const t = elements[el.typeId];
  return t?.kind === "part_type" ? textOrNull(t.definition.typeMark) : null;
}

export function familyOf(elements: Elements, el: BimElement): string | null {
  if (el.kind === "part") {
    const t = elements[el.typeId];
    return t?.kind === "part_type" ? textOrNull(t.definition.familyName) : null;
  }
  if (el.kind === "run_segment") return el.domain === "pipe" ? "Pipe" : textOrNull(el.domain.charAt(0).toUpperCase() + el.domain.slice(1));
  if (el.kind === "riser_segment") return "Riser";
  if (el.kind === "mep_system") return "System";
  if (el.kind === "load_point") return "Load point";
  return null;
}

/** How a class's mark is typed in: parts through their parameters, load points through the point. */
function markWriter(registry: Registry, root: ClassId): FieldWriter {
  const recognized = registry.descendants(root).map((c) => registry.getClass(c)?.recognize);
  if (recognized.some((r) => (r?.partCategories?.length ?? 0) > 0)) return command("set_parameters", "mark");
  if (recognized.some((r) => r?.elementKinds?.includes("load_point"))) return command("edit_load_point", "mark");
  return locked("This kind of element has no mark to type in.");
}

const MOVE_LEVEL = "Move it to another level to change this.";
const ROOMS = "Worked out from the room it stands in.";
const SHEETS = "Show it on a plan, or link a detail to it, to change this.";
const STAGES = "Assign it to a construction stage to change this.";
const GRIDS = "Worked out from where it stands and the grid lines.";

/** The construction stage an element is assigned to, when that stage still exists. */
export function liveStageIdOf(elements: Elements, el: BimElement): ElementId | null {
  const id = constructionStageIdOf(el);
  const stage = id === null ? undefined : elements[id];
  return stage?.kind === "construction_stage" && !("deleted" in stage && stage.deleted === true) ? stage.id : null;
}

function baseFields(registry: Registry, roots: readonly ClassId[]): ProviderField[] {
  const out: ProviderField[] = [];
  for (const root of roots) {
    const classes = [root];
    const read = (f: (elements: Elements, el: BimElement) => string | null): FieldReader => (el, ctx) => f(ctx.elements, el);
    const rootDiscipline = registry.getClass(root)?.discipline;
    const disciplineOfRoot = rootDiscipline && rootDiscipline !== "general" ? rootDiscipline : null;
    out.push(
      { path: "mark", label: "Mark", classes, valueType: "text", writer: markWriter(registry, root), group: "Identity", read: (el) => markOf(el) },
      {
        path: "group_id",
        label: "Group ID",
        classes,
        valueType: "text",
        writer: locked("Assign the element to a different model group."),
        group: "Identity",
        deps: { elementKinds: ["organization"] },
        description: "The model group’s stable ID. Renaming the group keeps schedule filters intact.",
        read: read((elements, el) => isOrganized(el) ? groupIdOf(organizationOf({ elements, connections: [] }), el) : null),
      },
      { path: "type_mark", label: "Type Mark", classes, valueType: "text", writer: locked("Edit the part type to change its Type Mark."), deps: { elementKinds: ["part_type"] }, group: "Identity", read: read(typeMarkOf) },
      { path: "type_name", label: "Type", classes, valueType: "text", writer: locked("Change its type to change this."), deps: { elementKinds: ["part_type"] }, group: "Identity", read: (el, ctx) => typeNameOf(ctx.elements, el, ctx.unitSystem) },
      { path: "family", label: "Family", classes, valueType: "text", writer: locked("Change its type to change this."), deps: { elementKinds: ["part_type"] }, group: "Identity", read: read(familyOf) },
      {
        path: "level_id",
        label: "Level ID",
        classes,
        valueType: "element",
        writer: locked(MOVE_LEVEL),
        deps: { elementKinds: ["level", "wall", "run_segment", "run_fitting"] },
        group: "Location",
        description: "The level’s stable ID. A schedule filtered by this field follows a level rename.",
        read: read((els, el) => levelOf(els, el)?.id ?? null),
      },
      { path: "level", label: "Level", classes, valueType: "text", writer: locked(MOVE_LEVEL), deps: { elementKinds: ["level"] }, group: "Location", read: read((els, el) => textOrNull(levelOf(els, el)?.name)) },
      {
        path: "room",
        label: "Room",
        classes,
        valueType: "text",
        writer: locked(ROOMS, "in_room"),
        deps: { elementKinds: ["room", "space"] },
        group: "Location",
        read: read((els, el) => {
          const r = roomOf(els, el);
          return r ? roomText(r) : null;
        }),
      },
      {
        path: "sheet",
        label: "Sheet",
        classes,
        valueType: "text",
        writer: locked(SHEETS),
        deps: { elementKinds: ["sheet", "view", "viewport", "level", "organization", "part_type"] },
        group: "Location",
        description: "The first sheet that locates it: a plan that shows it, a detail linked to it. Its own discipline's sheets first. Sections and 3D views show everything, so they don't count.",
        read: read((els, el) => shownOnSheets(els, el, disciplineOfRoot)[0]?.number ?? null),
      },
      {
        path: "construction_stage_id",
        label: "Construction stage ID",
        classes,
        valueType: "element",
        writer: locked(STAGES),
        deps: { elementKinds: ["construction_stage"] },
        group: "Construction",
        description: "The construction stage's stable ID. A schedule filtered by this field follows a stage rename.",
        read: read(liveStageIdOf),
      },
      {
        path: "grid_location",
        label: "Grid location",
        classes,
        valueType: "text",
        writer: locked(GRIDS),
        // A load stands at its run end or device: reread it when only that moves.
        deps: { elementKinds: ["grid"], trackedKinds: ["run_segment", "run_fitting", "part"] },
        group: "Location",
        description: "The grid crossing nearest where it stands, named by its two grid lines (1/A). Lines cross where they are drawn. Empty with no crossing grid lines.",
        read: (el, ctx) => gridLocationOf(ctx.elements, el, ctx.trackRead)?.name ?? null,
      },
      { path: "count", label: "Count", classes, valueType: "quantity", kind: "count", unit: "ea", aggregation: "sum", writer: locked("Each row counts once."), group: "Quantities", read: () => 1 },
    );
  }
  return out;
}

/** Classes base fields never apply to: drawings and the level datum containers other rows read through. */
const NOT_BASE = new Set<ClassId>(["gen.level"]);

const isBaseRoot = (cls: ObjectClass): boolean => cls.parent === undefined && cls.discipline !== "documentation" && !NOT_BASE.has(cls.id);

/** The base fields for every root class of `registry` that doesn't have them yet (a library's new classes). */
export function baseFieldProvider(registry: Registry): FieldProvider {
  const roots = registry
    .listClasses({ includeAbstract: true })
    .filter(isBaseRoot)
    .map((c) => c.id)
    .filter((id) => registry.field(id, "count") === undefined);
  return { id: `base:${roots.join(",") || "none"}`, fields: baseFields(registry, roots) };
}

/** `registry` with base fields on every class that lacks them. Run after layering a library's classes. */
export function withBaseFields(registry: Registry): Registry {
  const provider = baseFieldProvider(registry);
  return (provider.fields?.length ?? 0) === 0 ? registry : registry.extend().addProvider(provider).build();
}

// ---------------------------------------------------------------- site and levels (the building and structural classes' fields are their add-ons')

const buildingFields: ProviderField[] = [
  { path: "true_north", label: "True north", classes: ["civil.site"], valueType: "quantity", kind: "angle", unit: "deg", aggregation: "none", writer: locked("Set it in the project's coordinates."), group: "Coordinates", read: (el) => (el.kind === "site" ? finite(el.trueNorthDeg) : null) },
  { path: "name", label: "Level name", classes: ["gen.level"], valueType: "text", writer: locked("Rename the level in the model."), group: "Identity", read: (el) => (el.kind === "level" ? textOrNull(el.name) : null) },
  { path: "elevation", label: "Elevation", classes: ["gen.level"], valueType: "quantity", kind: "length", unit: "mm", aggregation: "none", writer: command("update_level", "elevationMm"), group: "Dimensions", read: (el) => (el.kind === "level" ? finite(el.elevationMm) : null) },
];

// ---------------------------------------------------------------- spaces, zones, underlays

const SPACE = ["gen.space"];
const ZONE = ["gen.zone"];
const UNDERLAY = ["doc.drawing_underlay"];
const AREA_FROM_GEOMETRY = "Area comes from the space's outline (or its rooms). Redraw it to change this.";

const asSpace = (el: BimElement): Space | null => (el.kind === "space" ? el : null);
const asZone = (el: BimElement): Zone | null => (el.kind === "zone" ? el : null);
const asUnderlay = (el: BimElement): DrawingUnderlay | null => (el.kind === "drawing_underlay" ? el : null);

function originText(elements: Elements, s: Space): string {
  const o = s.origin;
  switch (o.kind) {
    case "typed":
      return "Typed, not drawn yet";
    case "drawn":
      return "Drawn";
    case "traced": {
      const u = elements[o.underlayId];
      return `Traced over ${u?.kind === "drawing_underlay" ? u.source.name : "a drawing that was removed"}`;
    }
    case "from_room":
      return "From room";
    case "from_linked_room":
      return "From a linked model's room";
    case "detected":
      return o.accepted ? `Detected (${o.detector}), accepted` : `Proposed by ${o.detector}, not accepted yet`;
  }
}

function zoneNames(elements: Elements, s: Space): string | null {
  return textOrNull(zonesOfSpace(elements, s.id).map((z) => z.name).join(", "));
}

function serverMark(elements: Elements, id: ElementId | undefined): string | null {
  if (!id) return null;
  const el = elements[id];
  if (!el) return null;
  return "mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark : id;
}

function zoneTotals(elements: Elements, z: Zone): { readonly areaM2: number; readonly occupants: number } {
  let areaM2 = 0;
  let occupants = 0;
  for (const s of spacesOfZone(elements, z.id)) {
    const b = spaceBasis(elements, s);
    areaM2 += b.areaM2 ?? 0;
    occupants += b.occupants ?? 0;
  }
  return { areaM2, occupants };
}

/** A space's people columns (occupancy-fields.ts), which tags read by the same names. */
const occupancyFields: ProviderField[] = OCCUPANCY_COLUMNS.map((c): ProviderField => ({
  path: c.path,
  label: c.label,
  classes: SPACE,
  ...(c.kind === "people" ? { valueType: "quantity", kind: "occupants", unit: "occ", aggregation: "sum" } : { valueType: "text" }),
  writer: locked("Enter the number of people, and why, where spaces are listed, or with building.editSpace."),
  deps: { elementKinds: ["room"] },
  group: "Occupancy",
  description: c.description,
  read: (el, ctx) => {
    const v = el.kind === "space" ? occupancyColumnValue(ctx.elements, el.id, c.path) : null;
    return typeof v === "number" ? finite(v) : textOrNull(v);
  },
}));

const spaceFields: ProviderField[] = [
  ...occupancyFields,
  { path: "number", label: "Space number", classes: SPACE, valueType: "text", writer: command("edit_space", "number"), group: "Identity", read: (el) => textOrNull(asSpace(el)?.number) },
  { path: "name", label: "Space name", classes: SPACE, valueType: "text", writer: command("edit_space", "name"), group: "Identity", read: (el) => textOrNull(asSpace(el)?.name) },
  { path: "space_use", label: "Use", classes: SPACE, valueType: "text", writer: locked("Pick the use from the list in the Spaces panel; it brings its code rates with it."), group: "Use", read: (el) => { const s = asSpace(el); return s ? textOrNull(pinnedUse(s)?.name ?? null) : null; } },
  { path: "area", label: "Area", classes: SPACE, valueType: "quantity", kind: "area", unit: "m2", aggregation: "sum", writer: locked(AREA_FROM_GEOMETRY), deps: { elementKinds: ["room"] }, group: "Dimensions", read: (el, ctx) => (el.kind === "space" ? finite(spaceMeasure(ctx.elements, el.id)?.areaM2 ?? null) : null) },
  { path: "occupants", label: "Occupants", classes: SPACE, valueType: "quantity", kind: "occupants", unit: "occ", aggregation: "sum", writer: command("edit_space", "occupants"), deps: { elementKinds: ["room"] }, group: "Use", read: (el, ctx) => { const s = asSpace(el); return s ? finite(spaceBasis(ctx.elements, s).occupants) : null; } },
  { path: "occupants_basis", label: "Occupants from", classes: SPACE, valueType: "text", writer: locked("Type a number of occupants to override the use's default."), group: "Use", read: (el, ctx) => { const s = asSpace(el); if (!s) return null; const b = spaceBasis(ctx.elements, s).occupantsBasis; return b === "typed" ? "Typed" : b === "use_default" ? "Use default density" : null; } },
  { path: "ceiling_height", label: "Ceiling height", classes: SPACE, valueType: "quantity", kind: "length", unit: "mm", aggregation: "none", writer: command("edit_space", "ceilingHeightMm"), group: "Dimensions", read: (el) => finite(asSpace(el)?.ceilingHeightMm ?? null) },
  { path: "slab_to_slab", label: "Slab to slab", classes: SPACE, valueType: "quantity", kind: "length", unit: "mm", aggregation: "none", writer: command("edit_space", "slabToSlabMm"), group: "Dimensions", read: (el) => finite(asSpace(el)?.slabToSlabMm ?? null) },
  { path: "estimate_counting", label: "Estimates count", classes: SPACE, valueType: "text", writer: locked("Choose how estimates count in the space's Loads settings in the Spaces panel."), deps: { elementKinds: ["service_catalog"] }, group: "Use", description: "How the estimates on this space count once devices are placed in it: the space's own choice, else the model's.", read: (el, ctx) => { const s = asSpace(el); return s ? ALLOCATION_POLICY_LABELS[s.estimateCounting ?? allocationPolicyOf(ctx.elements)] : null; } },
  { path: "zones", label: "Zones", classes: SPACE, valueType: "text", writer: locked("Add the space to a zone in the Spaces panel."), deps: { elementKinds: ["zone"] }, group: "Location", read: (el, ctx) => { const s = asSpace(el); return s ? zoneNames(ctx.elements, s) : null; } },
  { path: "origin", label: "Made by", classes: SPACE, valueType: "text", writer: locked("How the outline was made; redraw or trace it to change this."), deps: { elementKinds: ["drawing_underlay"] }, group: "Identity", read: (el, ctx) => { const s = asSpace(el); return s ? originText(ctx.elements, s) : null; } },
  { path: "name", label: "Zone name", classes: ZONE, valueType: "text", writer: command("edit_zone", "name"), group: "Identity", read: (el) => textOrNull(asZone(el)?.name) },
  { path: "purpose", label: "Purpose", classes: ZONE, valueType: "text", writer: command("edit_zone", "purpose"), group: "Identity", read: (el) => { const z = asZone(el); return z ? z.purpose.replace(/^firm:/, "").replace(/_/g, " ") : null; } },
  { path: "space_count", label: "Spaces", classes: ZONE, valueType: "quantity", kind: "count", unit: "ea", aggregation: "sum", writer: locked("Add or remove spaces in the Spaces panel."), group: "Quantities", read: (el) => (el.kind === "zone" ? el.spaceIds.length : null) },
  { path: "area", label: "Area", classes: ZONE, valueType: "quantity", kind: "area", unit: "m2", aggregation: "sum", writer: locked("The sum of its spaces' areas."), deps: { elementKinds: ["space", "room"] }, group: "Dimensions", read: (el, ctx) => { const z = asZone(el); return z ? finite(zoneTotals(ctx.elements, z).areaM2) : null; } },
  { path: "occupants", label: "Occupants", classes: ZONE, valueType: "quantity", kind: "occupants", unit: "occ", aggregation: "sum", writer: locked("The sum of its spaces' occupants."), deps: { elementKinds: ["space", "room"] }, group: "Quantities", read: (el, ctx) => { const z = asZone(el); return z ? finite(zoneTotals(ctx.elements, z).occupants) : null; } },
  { path: "served_by", label: "Served by", classes: ZONE, valueType: "text", writer: locked("Assign the zone to equipment in the Spaces panel."), deps: { elementKinds: ["part"], sources: true }, group: "Service", read: (el, ctx) => { const z = asZone(el); return z ? serverMark(ctx.elements, z.servedBy) : null; } },
  { path: "name", label: "Drawing", classes: UNDERLAY, valueType: "text", writer: locked("Replace the underlay to change its file."), group: "Identity", read: (el) => textOrNull(asUnderlay(el)?.source.name) },
  { path: "calibrated", label: "Calibrated", classes: UNDERLAY, valueType: "boolean", writer: locked("Calibrate it on the plan: two points and a distance, or the printed scale."), group: "Identity", read: (el) => { const u = asUnderlay(el); return u ? isCalibrated(u) : null; } },
];

const inSpace: RelationshipResolver = (el, ctx) => {
  const s = spaceOf(ctx.elements, el.id);
  return s && s.id !== el.id ? [s.id] : [];
};

const spaceMembersOf = new WeakMap<Elements, ReadonlyMap<string, readonly ElementId[]>>();

/** Parts and loads by the space they are in, once per model state (parts and load points only, read by kind). */
function spaceMembers(target: BimElement, elements: Elements): readonly ElementId[] {
  if (target.kind !== "space") return [];
  let index = spaceMembersOf.get(elements);
  if (!index) {
    const map = new Map<string, ElementId[]>();
    for (const el of elementsOfKind(elements, "part", "load_point")) {
      const s = spaceOf(elements, el.id);
      if (!s) continue;
      const list = map.get(s.id);
      if (list) list.push(el.id);
      else map.set(s.id, [el.id]);
    }
    index = map;
    spaceMembersOf.set(elements, index);
  }
  return index.get(target.id) ?? [];
}

const inZone: RelationshipResolver = (el, ctx) => {
  const s = el.kind === "space" ? el : spaceOf(ctx.elements, el.id);
  return s ? zonesOfSpace(ctx.elements, s.id).map((z) => z.id) : [];
};

const zoneMembers: RelationshipResolver = (el, ctx) => (el.kind === "zone" ? spacesOfZone(ctx.elements, el.id).map((s) => s.id) : []);

/** "101 Kitchen". */
export function spaceText(s: Space): string {
  return spaceLabel(s);
}

const PIPE_CLASS: readonly ClassId[] = ["mep.pipe"];
/** Every built-in run-segment class, derived from class recognition rules so the kernel names no trades. */
const RUN_CLASSES: readonly ClassId[] = BUILTIN_CLASSES.filter((c) => c.recognize?.elementKinds?.includes("run_segment")).map((c) => c.id);
const SYSTEM_CLASS: readonly ClassId[] = ["mep.system"];

// A run's product is stored on its system (#2285): the bill of materials by length reads it through these fields.
const systemProductField = {
  classes: SYSTEM_CLASS,
  group: "Identity",
  writer: locked("Set the product on the system (routes.setSystemProduct)."),
} as const;

const systemProduct = (el: BimElement) => (el.kind === "mep_system" ? productValues(el.values ?? {}) : null);

// The system's runs, measured: re-read when any run changes.
// The filter, quantity and size columns share the same measurement. Keep
// only scalar values here so a schedule does not retain a second list of ids.
type RunFields = { length: number; sizes: string } | null;
const runFieldsByModel = new WeakMap<Elements, { set: PackSet; values: Map<string, RunFields> }>();
function runFields(elements: Elements, id: string): RunFields {
  let index;
  if (isFrozenElements(elements) && !packSetReadsRecorded()) {
    const set = activePackSet();
    index = runFieldsByModel.get(elements);
    if (!index || index.set !== set) {
      index = { set, values: new Map<string, RunFields>() };
      runFieldsByModel.set(elements, index);
    }
    const cached = index.values.get(id);
    if (cached !== undefined) return cached;
  }
  const runs = systemRunLength(elements, id);
  const result = runs ? { length: runs.quantity, sizes: runs.sizes.map((s) => s.size).join(", ") } : null;
  index?.values.set(id, result);
  return result;
}

const systemRunsField = {
  classes: SYSTEM_CLASS,
  group: "Quantities",
  deps: { elementKinds: ["run_segment"] },
  writer: locked("Measured from the system's runs."),
} as const;

const SYSTEM_PRODUCT_FIELDS: ProviderField[] = [
  { ...systemProductField, path: "system_product_manufacturer", label: "Product manufacturer", valueType: "text", read: (el) => systemProduct(el)?.manufacturer ?? null },
  {
    ...systemProductField, path: "system_product_selection_state", label: "Product selection", valueType: "choice", choices: PRODUCT_SELECTION_STATES,
    read: (el) => systemProduct(el)?.selectionState ?? null,
  },
  {
    ...systemProductField, path: "system_product_display", label: "Product", valueType: "text",
    read: (el) => systemProduct(el)?.productSummary ?? null,
  },
  {
    ...systemProductField, path: "system_product_model", label: "Selected product model", valueType: "text",
    read: (el) => {
      const product = systemProduct(el);
      return product?.manufacturer ? product.model : null;
    },
  },
  {
    ...systemProductField, path: "system_cut_sheet", label: "Cut sheet", valueType: "text",
    read: (el) => {
      const v = el.kind === "mep_system" ? el.values?.cut_sheet : undefined;
      return typeof v === "string" ? textOrNull(v.trim()) : null;
    },
  },
  { ...systemProductField, path: "system_lead_weeks", label: "Sourced lead time (weeks)", valueType: "quantity", ...PARAM_UNIT_BINDINGS.none, read: (el) => systemProduct(el)?.weeks ?? null },
  {
    ...systemProductField, path: "system_lead_source", label: "Lead time source", valueType: "text",
    read: (el) => {
      const product = systemProduct(el);
      return product && product.weeks !== null ? product.source : null;
    },
  },
  {
    ...systemRunsField, path: "system_run_length", label: "Run length", valueType: "quantity", kind: "length", unit: "m", aggregation: "sum",
    description: "Centreline length of the system's runs, slope included.",
    read: (el, ctx) => (el.kind === "mep_system" ? runFields(ctx.elements, el.id)?.length ?? null : null),
  },
  {
    ...systemRunsField, path: "system_run_sizes", label: "Run sizes", valueType: "text",
    description: "The sizes of the system's runs, longest first.",
    read: (el, ctx) => (el.kind === "mep_system" ? textOrNull(runFields(ctx.elements, el.id)?.sizes ?? null) : null),
  },
];

// Per-size run product fields on run_segment (#2285): used by per-size run BOM schedules.
const runProductField = {
  classes: RUN_CLASSES,
  group: "Identity",
  deps: { trackedKinds: ["mep_system"] },
  writer: locked("Set the product on the system (routes.setSystemProduct)."),
} as const;

const RUN_PRODUCT_FIELDS: ProviderField[] = [
  {
    ...runProductField, path: "run_system_id", label: "System ID", valueType: "text",
    read: (el, ctx) => (el.kind === "run_segment" && runSegmentProduct(ctx.elements, el, ctx.trackRead) ? el.systemId : null),
  },
  {
    ...runProductField, path: "run_system_kind", label: "System kind", valueType: "text",
    read: (el, ctx) => {
      if (el.kind !== "run_segment") return null;
      const p = runSegmentProduct(ctx.elements, el, ctx.trackRead);
      return p ? textOrNull(String(p.system.systemKind)) : null;
    },
  },
  {
    ...runProductField, path: "run_product_manufacturer", label: "Product manufacturer", valueType: "text",
    read: (el, ctx) => (el.kind === "run_segment" ? runSegmentProduct(ctx.elements, el, ctx.trackRead)?.manufacturer ?? null : null),
  },
  {
    ...runProductField, path: "run_product_selection_state", label: "Product selection", valueType: "choice", choices: PRODUCT_SELECTION_STATES,
    read: (el, ctx) => (el.kind === "run_segment" ? runSegmentProduct(ctx.elements, el, ctx.trackRead)?.selectionState ?? null : null),
  },
  {
    ...runProductField, path: "run_product_display", label: "Product", valueType: "text",
    read: (el, ctx) => (el.kind === "run_segment" ? runSegmentProduct(ctx.elements, el, ctx.trackRead)?.productSummary ?? null : null),
  },
  {
    ...runProductField, path: "run_product_model", label: "Selected product model", valueType: "text",
    read: (el, ctx) => {
      if (el.kind !== "run_segment") return null;
      const p = runSegmentProduct(ctx.elements, el, ctx.trackRead);
      return p?.manufacturer ? p.model : null;
    },
  },
  {
    ...runProductField, path: "run_cut_sheet", label: "Cut sheet", valueType: "text",
    read: (el, ctx) => (el.kind === "run_segment" ? runSegmentProduct(ctx.elements, el, ctx.trackRead)?.cutSheet ?? null : null),
  },
  {
    ...runProductField, path: "run_lead_weeks", label: "Sourced lead time (weeks)", valueType: "quantity", ...PARAM_UNIT_BINDINGS.none,
    read: (el, ctx) => (el.kind === "run_segment" ? runSegmentProduct(ctx.elements, el, ctx.trackRead)?.weeks ?? null : null),
  },
  {
    ...runProductField, path: "run_lead_source", label: "Lead time source", valueType: "text",
    read: (el, ctx) => {
      if (el.kind !== "run_segment") return null;
      const p = runSegmentProduct(ctx.elements, el, ctx.trackRead);
      return p && p.weeks !== null ? p.source : null;
    },
  },
  {
    path: "run_length",
    label: "Run length",
    classes: RUN_CLASSES,
    valueType: "quantity",
    kind: "length",
    unit: "m",
    aggregation: "sum",
    writer: locked("Measured from the run geometry."),
    group: "Quantities",
    read: (el, ctx) => {
      if (el.kind !== "run_segment") return null;
      const m = measureElement(ctx.elements, el);
      const primary = m?.rule.measures.find((d) => d.primary) ?? m?.rule.measures[0];
      const v = primary ? m?.values[primary.key] : undefined;
      return typeof v === "number" && Number.isFinite(v) ? v : segmentAxisLengthMm(el) / 1000;
    },
  },
];

const runBaseFields: ProviderField[] = [
  {
    path: "system",
    label: "System",
    classes: RUN_CLASSES,
    valueType: "text",
    writer: locked("Assigned from the run's system."),
    deps: { elementKinds: ["mep_system", "run_segment"] },
    group: "Identity",
    read: (el, ctx) => {
      if (el.kind !== "run_segment") return null;
      const sys = el.systemId ? ctx.elements[el.systemId] : undefined;
      return sys?.kind === "mep_system" ? textOrNull(sys.name) : null;
    },
  },
  {
    path: "size",
    label: "Size",
    classes: RUN_CLASSES,
    valueType: "text",
    writer: command("resize_run", "profile"),
    group: "Dimensions",
    read: (el, ctx) => (el.kind === "run_segment" ? textOrNull(sizeLabel(el.size, ctx.unitSystem)) : null),
  },
  {
    path: SPOOL_VALUE_KEY,
    label: "Spool number",
    classes: RUN_CLASSES,
    valueType: "text",
    writer: locked("Assign segments together with routes.makeSpools."),
    group: "Identity",
    read: (el) => (el.kind === "run_segment" && isSpoolDomain(el.domain) ? spoolOfSegment(el) : null),
  },
  {
    path: "material",
    label: "Material",
    classes: PIPE_CLASS,
    valueType: "text",
    writer: locked("Comes from the pipe specification on the run."),
    group: "Identity",
    read: (el) =>
      el.kind === "run_segment" && el.size.shape === "pipe"
        ? textOrNull(specOfSize(el.size)?.name ?? el.size.materialId ?? el.size.material)
        : null,
  },
  {
    path: "length",
    label: "LENGTH",
    classes: RUN_CLASSES,
    valueType: "quantity",
    kind: "length",
    unit: "mm",
    aggregation: "sum",
    writer: locked("Measured from the run geometry."),
    group: "Dimensions",
    read: (el) => {
      if (el.kind !== "run_segment") return null;
      return segmentAxisLengthMm(el);
    },
  },
  {
    path: "insulation",
    label: "Insulation",
    classes: RUN_CLASSES,
    valueType: "text",
    writer: locked("Set on the run's insulation properties."),
    group: "Identity",
    read: (el) => (el.kind === "run_segment" ? textOrNull(insulationLabel(el.insulation)) : null),
  },
  {
    path: "insulation_thickness",
    label: "Insulation thickness",
    classes: RUN_CLASSES,
    valueType: "quantity",
    kind: "length",
    unit: "mm",
    aggregation: "none",
    writer: locked("Set on the run's insulation properties."),
    group: "Identity",
    read: (el) => (el.kind === "run_segment" && el.insulation ? finite(el.insulation.thicknessMm) : null),
  },
  {
    path: "insulation_material",
    label: "Insulation material",
    classes: RUN_CLASSES,
    valueType: "text",
    writer: locked("Set on the run's insulation properties."),
    group: "Identity",
    read: (el) => (el.kind === "run_segment" && el.insulation ? textOrNull(el.insulation.material) : null),
  },
];

const systemBaseFields: ProviderField[] = [
  ...SYSTEM_PRODUCT_FIELDS,
  {
    path: "name",
    label: "System name",
    classes: SYSTEM_CLASS,
    valueType: "text",
    writer: locked("Edit the system to rename it."),
    group: "Identity",
    read: (el) => (el.kind === "mep_system" ? textOrNull(el.name) : null),
  },
  {
    path: "system_kind",
    label: "System kind",
    classes: SYSTEM_CLASS,
    valueType: "text",
    writer: locked("Assigned when the system is created."),
    group: "Identity",
    read: (el) => (el.kind === "mep_system" ? textOrNull(el.systemKind) : null),
  },
  {
    path: "domain",
    label: "Domain",
    classes: SYSTEM_CLASS,
    valueType: "text",
    writer: locked("Assigned when the system is created."),
    group: "Identity",
    read: (el) => (el.kind === "mep_system" ? textOrNull(el.domain) : null),
  },
];

export const SPATIAL_FIELD_PROVIDER: FieldProvider = {
  id: "base.spatial",
  fields: [...buildingFields, ...spaceFields, ...runBaseFields, ...RUN_PRODUCT_FIELDS, ...systemBaseFields, ...RISER_FIELDS],
  resolvers: {
    on_level: onLevel,
    in_space: inSpace,
    space_members: (el, ctx) => spaceMembers(el, ctx.elements),
    in_zone: inZone,
    zone_members: zoneMembers,
    zone_served_by: (el) => (el.kind === "zone" && el.servedBy ? [el.servedBy] : []),
    serves_zones: (el, ctx) => zonesServedBy(ctx.elements, el.id).map((z) => z.id),
    level_members: (el, ctx) => levelMembers(el, ctx.elements),
    in_room: inRoom,
    contains: (el, ctx) => roomMembers(el, ctx.elements),
  },
};
