import type { PathPlacement } from "../placement/geometric";
import type { BimElement, MaterialLayer, Wall, WallRecess } from "../types";
import { resolveViewProps, type ViewProps } from "../documents";
import type { GroupEntry, OrganizationEntry, PhaseEntry, PhaseFilterEntry } from "../organization/model";
import { modelLevels } from "../levels";
import type { RunInsulation } from "../routing/run-insulation";
import { measuredTapDepth } from "../routing/fittings/geometry";
import { partHostSchema, type PartHost } from "../spatial";
import type { SiteContextMassing, SiteScatterGroup, SiteScatterInstance } from "../site";
import type { view3dPropsShape } from "../view3d";
import { partWithoutPictures } from "../materials/part-materials";
import { forkLoadOf } from "../part-model/load";
import { isStudSpaceLayer } from "../elements/material-layers";
import { layerSetOfEntry, materialDefOfEntry, PROJECT_LAYER_SET_ENTRY_TYPE, PROJECT_MATERIAL_ENTRY_TYPE } from "../materials/project";
import { classDisciplinesOf } from "../import/imported-disciplines";
import { guestShowOnly, showOnlyOf } from "../import/show-only-setting";
import { usablesOf } from "../use/usable";
import { wallCutsOf } from "../hosting/wall-cuts";
import type { KindPlayFace, PlayContext } from "./face";
import { playGame } from "./game";
import { picturesLeft, playMaterial } from "./material";
import { namedOnly, playDiscipline, sentOf, type Decided } from "./named";
import { playPartType, withKeptLook } from "./part-type";
import { playSky } from "./sky";
import { playValues } from "./values";

type Kernel = BimElement["kind"];
type KindOf<K extends Kernel> = Extract<BimElement, { kind: K }>;

/** A kernel kind's face. `fields` are checked against the record's own. */
function play<K extends Kernel>(
  kind: K,
  fields: readonly Exclude<keyof KindOf<K>, "values" | "version" | "provenance">[],
  rest: { readonly blank?: Partial<KindOf<K>>; readonly shape?: (el: KindOf<K>, ctx: PlayContext) => Partial<KindOf<K>> | null; readonly picturesLeft?: (el: KindOf<K>, ctx: Pick<PlayContext, "usesType">) => number } = {},
): readonly [K, KindPlayFace] {
  const { blank, shape, picturesLeft } = rest;
  const keepPlacement = fields.some(field => field === "placement");
  return [kind, {
    fields: fields as readonly string[],
    ...(blank ? { blank: blank as Readonly<Record<string, unknown>> } : {}),
    ...(shape || keepPlacement ? {
      shape(el, ctx) {
        if (el.kind !== kind) return null;
        const extra = shape ? shape(el as KindOf<K>, ctx) : {};
        if (extra === null) return null;
        if ("placement" in el && el.placement?.kind === "path" && keepPlacement) {
          return { ...extra, placement: guestPath(el.placement) };
        }
        return extra as Readonly<Record<string, unknown>>;
      },
    } : {}),
    ...(picturesLeft ? { picturesLeft: (el, ctx) => (el.kind === kind ? picturesLeft(el as KindOf<K>, ctx) : 0) } : {}),
  }];
}

/** Keep the path geometry in a guest copy without passing along author data
 * on the placement, its segments, vertices or vertical profile. */
function guestPath(p: PathPlacement): PathPlacement {
  const point = ({ x, y }: PathPlacement["start"]) => ({ x, y });
  return {
    kind: "path", levelId: p.levelId, offsetMm: p.offsetMm, lateral: p.lateral, start: point(p.start),
    ...(p.startStationMm === undefined ? {} : { startStationMm: p.startStationMm }),
    segments: p.segments.map(s => s.kind === "arc"
      ? { kind: s.kind, to: point(s.to), bulge: s.bulge }
      : { kind: "line", to: point(s.to) }),
    ...(p.profile ? { profile: p.profile.map(({ stationMm, elevationMm }) => ({ stationMm, elevationMm })) } : {}),
  };
}

/** The recesses a wall is drawn with, as shapes. Anything else stored among its cuts stays behind, and so do their ids. */
function playRecesses(wall: Wall, { elements }: PlayContext): Partial<Wall> {
  if (!wall.cuts) return {};
  return { cuts: wallCutsOf(elements, wall).recesses.map((r, i): WallRecess => ({
    id: `recess-${i + 1}`, kind: "recess", face: r.side === 1 ? "left" : "right", fromMm: r.a, toMm: r.b, bottomMm: r.lo, topMm: r.hi, depthMm: r.depthMm,
  })) };
}

/** How the view looks. What it hides one by one is gone through (`playView`). */
const VIEW_LOOK: readonly (keyof ViewProps)[] = ["projection", "visualStyle", "detailLevel", "phaseId", "phaseFilterId", "groupDisplay", "hiddenCategories", "categoryOverrides"];
/** Where a walk starts and what there is to play in it. Never what it is called, or whose view it is. A game goes word by word (`playGame`). */
const VIEW_3D: Decided<Pick<ViewProps, keyof typeof view3dPropsShape>> = { camera3d: true, walkProfile: true, walkCourse: true, walkPhoto: false, walkGame: false, cropBox3d: true, workingFor: false };
const VIEW_PROPS: readonly (keyof ViewProps)[] = [...VIEW_LOOK, ...(Object.keys(VIEW_3D) as (keyof typeof VIEW_3D)[]).filter((key) => VIEW_3D[key])];

function playView(view: KindOf<"view">, ctx: PlayContext): Partial<KindOf<"view">> | null {
  if (!ctx.viewIds.has(view.id)) return null;
  const from = resolveViewProps(ctx.elements, view).props;
  const { atmosphere, discipline, level, walkGame } = from;
  const props: Record<string, unknown> = {};
  for (const key of VIEW_PROPS) if (from[key] !== undefined) props[key] = from[key];
  // A box that isn't cropping is the host's own, so a guest hears only that nothing is cut off. Left out, the view would be.
  if (from.cropView === false) {
    delete props.cropBox3d;
    props.cropView = false;
  }
  // Nobody arrives in the others, so where they look from stays behind.
  if (view.id !== ctx.startViewId) delete props.camera3d;
  // What another view shows, or something drawn needs, is hidden here and sent. Of the rest a guest isn't told that it is there.
  for (const key of ["hiddenElementIds", "halftoneElementIds", "fullInkElementIds", "hatchedElementIds"] as const) {
    const sent = from[key]?.filter((id) => ctx.sent(id));
    if (sent?.length) props[key] = sent;
  }
  const game = walkGame && playGame(walkGame);
  if (game) props.walkGame = game;
  if (atmosphere) props.atmosphere = playSky(atmosphere);
  // Each thing says whether this leaves it out, so a guest isn't told whose work is shown.
  if (showOnlyOf(from)) props.showOnlyDisciplines = [guestShowOnly(view.id)];
  // What isn't of it is faded.
  if (discipline) props.discipline = playDiscipline(discipline);
  if (level !== undefined) {
    const own = modelLevels({ elements: ctx.elements }).find((l) => l.id === level || l.name === level);
    if (own) props.level = own.id;
  }
  return { props };
}

/** Copies of a typical unit are drawn on sheets only, with their labels and marks, so none of that goes. */
const GROUP: Decided<GroupEntry> = { type: true, name: false, color: true, description: false, locked: true, defaultVisibility: true, order: true, typical: false };
const PHASE: Decided<PhaseEntry> = { type: true, name: false, order: true };
const PHASE_FILTER: Decided<PhaseFilterEntry> = { type: true, name: false, statuses: true, order: true };

function playEntry(entry: OrganizationEntry): OrganizationEntry | null {
  switch (entry.type) {
    case "group":
      return { ...sentOf(entry, GROUP), name: "Group", description: "" };
    case "phase":
      return { ...sentOf(entry, PHASE), name: "Phase" };
    case "phase_filter":
      return { ...sentOf(entry, PHASE_FILTER), name: "Filter" };
    case "settings":
      return { type: "settings", activeGroupId: entry.activeGroupId, activePhaseId: entry.activePhaseId };
    // Which add-ons draw this model.
    case "addon":
      return { type: "addon", packId: entry.packId, version: entry.version, on: entry.on };
    default:
      return null;
  }
}

/** Only these words of a name, for code that recognises a thing by them. */
const wordsOnly = (name: string, words: RegExp): string => (name.match(words) ?? []).join(" ");

/** What tells the light that a wall is glass, and which side of it is outdoors. */
const WALL_WORDS = /\b(?:curtain|storefront|glass|glazed|window\s*wall|exterior|interior)\b/gi;
/** A steel or concrete section's own name ("W16x26"), out of whatever else the member is called. */
const SECTION_NAME = /(?<=^|\s)(?=\S*\d)[A-Za-z0-9.\/×-]+(?=\s|$)/;

/** Whoever works the forks is told by name which load is down, or why it won't lift. */
const isLoad = (el: BimElement, { elements }: PlayContext) => {
  const type = el.kind === "part" ? elements[el.typeId] : undefined;
  return type?.kind === "part_type" && forkLoadOf(type.definition) !== null;
};
/** What it is called shows when someone can use it or lift it with forks, and nowhere else. */
const markShown = (el: BimElement & { readonly mark?: string }, ctx: PlayContext): { mark?: string } =>
  (el.mark === undefined ? {} : { mark: el.mark && (isLoad(el, ctx) || usablesOf(ctx.elements, el.id).length > 0) ? el.mark : "" });

const LAYER: Decided<MaterialLayer> = { materialId: true, thicknessMm: true, function: true, studSpace: true };

/** The project's own finishes, as they look. Every other catalog record stays behind. */
function playCatalog(stored: object, elements: PlayContext["elements"]): Readonly<Record<string, unknown>> | null {
  const entry = stored as Readonly<Record<string, unknown>>;
  if (entry.type === PROJECT_LAYER_SET_ENTRY_TYPE) {
    const set = layerSetOfEntry(entry);
    // Its materials' categories stay behind, and those can be what says a layer is stud space.
    return set && { type: entry.type, id: set.id, name: "Layers", layers: set.layers.map((layer) => ({ ...sentOf(layer, LAYER), ...(isStudSpaceLayer(elements, layer) ? { studSpace: true } : {}) })) };
  }
  const def = entry.type === PROJECT_MATERIAL_ENTRY_TYPE ? materialDefOfEntry(entry) : null;
  return def && { type: entry.type, ...playMaterial(def) };
}

/** What stands around the building, as shapes. */
const MASSING: Decided<SiteContextMassing> = { id: true, label: false, outline: true, baseElevationMm: true, heightMm: true, materialId: true };
const SCATTER: Decided<SiteScatterGroup> = { id: true, assetId: true, label: false, instances: false };
const SCATTERED: Decided<SiteScatterInstance> = { x: true, y: true, z: true, scale: true, rotationDeg: true };

/** What a part stands on or hangs from: which record, and where on it. Never what a linked file calls it. */
const playHost = (host: PartHost): PartHost => namedOnly(partHostSchema, "name" in host ? { ...host, name: "Host" } : host) as PartHost;

const RUN = ["domain", "systemId", "levelId"] as const;
// Guests only need the layer geometry. Its material is free-form specification text.
const playInsulation = (layer: RunInsulation | undefined) => layer
  ? { insulation: { kind: layer.kind, thicknessMm: layer.thicknessMm } }
  : {};

/**
 * What a guest's copy holds of each kernel kind. A kind missing here stays
 * out: a sheet or a note without a word, a physical one with the host told.
 * `false` is a physical kind that nobody sees in a walk.
 */
export const KERNEL_PLAY: Readonly<Partial<Record<Kernel, KindPlayFace | false>>> = {
  ...Object.fromEntries([
    play("level", ["elevationMm", "buildingStory"], { shape: (level) => ({ name: level.id }) }),
    play("wall", ["start", "end", "thickness", "height", "endAttachments", "bodyProfile", "placement"], { shape: (wall, ctx) => ({ wallType: wordsOnly(wall.wallType, WALL_WORDS) || "Wall", ...playRecesses(wall, ctx) }) }),
    play("slab", ["outline", "thickness", "edgeThickenings", "placement"]),
    play("column", ["material", "position", "size", "height", "sectionOutline", "sectionHole", "placement"]),
    play("beam", ["start", "end", "widthMm", "depthMm", "depthMeasured", "sectionOutline", "sectionHole", "startCutDeg", "endCutDeg", "placement"], { shape: (beam) => ({ sectionName: beam.sectionName ? SECTION_NAME.exec(beam.sectionName)?.[0] ?? "" : "" }) }),
    play("component", ["category", "position", "size", "rotationDeg", "height", "placement"], { blank: { typeName: "" } }),
    play("ceiling", ["levelId", "outline", "holes", "form", "heightMm", "thicknessMm", "reference", "slope", "grid", "placement"]),
    play("opening", ["openingType", "hostId", "offset", "width", "height", "position", "placement"], { shape: markShown }),
    play("room", ["outline", "areaSqM", "heightMm"], { blank: { name: "", number: "" } }),
    play("space", ["levelId", "bounds", "ceilingHeightMm", "slabToSlabMm", "parentId"], { blank: { name: "", number: "", origin: { kind: "drawn" } } }),
    play("part", ["typeId", "levelId", "position", "offsetMm", "rotationDeg", "curbMm", "positionId", "mount", "intakes", "links"], {
      shape(part, ctx) {
        // Not placed yet, so there is nothing to see.
        if (part.planned) return null;
        const type = ctx.elements[part.typeId];
        const own = type?.kind === "part_type" ? playPartType(type.definition, ctx.viewWords).values : undefined;
        const { host } = part;
        // Whose drawings show it, worked out here: the IFC class that says so stays behind.
        const drawnFor = classDisciplinesOf(ctx.elements, part);
        // What it stands on in a linked file has that file's name on it, and where it stands is its own.
        return { ...markShown(part, ctx), values: playValues(part.values, own), ...(host && !("linkedModelId" in host) ? { host: playHost(host) } : {}), ...(drawnFor ? { drawnFor } : {}) };
      },
    }),
    play("part_type", [], { shape: (type, ctx) => (ctx.usesType(type.id) ? { definition: withKeptLook(playPartType(type.definition, ctx.viewWords).definition, ctx.elements) } : null),
      picturesLeft: (type, ctx) => (ctx.usesType(type.id) ? partWithoutPictures(type.definition).pictures : 0) }),
    play("element_type", ["forKinds", "size"], { shape: (type) => ({ name: type.id }) }),
    play("mep_system", ["systemKind", "domain"], {
      blank: { name: "" },
      shape: ({ graphics }) => (graphics?.colour ? { graphics: { colour: graphics.colour } } : {}),
    }),
    play("run_segment", [...RUN, "start", "end", "size", "links", "branches", "flex"], {
      blank: { flow: 0 },
      shape({ widthAxis, insulation }) {
        const layer = playInsulation(insulation);
        if (!widthAxis) return layer;
        const { x, y, z } = widthAxis;
        return [x, y, z].every(Number.isFinite) ? { ...layer, widthAxis: { x, y, z } } : layer;
      },
    }),
    play("run_fitting", [...RUN, "fittingType", "position", "angleDeg", "ports", "host", "family", "params"], {
      blank: { label: "" },
      shape(fitting) {
        const tapDepthMm = measuredTapDepth(fitting);
        return { ...playInsulation(fitting.insulation), ...(tapDepthMm === null ? {} : { tapDepthMm }) };
      },
    }),
    play("riser_segment", ["riserId", "service", "position", "profile"]),
    play("organization", [], {
      shape({ entry, deleted }) {
        const kept = playEntry(entry);
        return kept && { entry: kept, ...(deleted ? { deleted } : {}) };
      },
    }),
    play("service_catalog", [], {
      blank: { trade: "" },
      picturesLeft: ({ entry }) => picturesLeft(entry),
      shape: ({ entry }, { elements }) => {
        const kept = playCatalog(entry, elements);
        return kept && { entry: kept as KindOf<"service_catalog">["entry"] };
      },
    }),
    play("mounting_plane", ["levelId", "heightMm", "min", "max"], { blank: { name: "" } }),
    // Which way north is and what stands around it. Never where on earth it is, nor a picture of the place from above.
    play("site", ["basePoint", "surveyPoint", "trueNorthDeg", "workingAngleDeg"], {
      blank: { basePointShared: { eastWest: 0, northSouth: 0, elevation: 0 } },
      shape({ visualContext }) {
        if (!visualContext) return {};
        const { surroundingMassing, scatterGroups } = visualContext;
        return {
          visualContext: {
            ...(surroundingMassing ? { surroundingMassing: surroundingMassing.map((shape) => sentOf(shape, MASSING)) } : {}),
            ...(scatterGroups ? { scatterGroups: scatterGroups.map((group) => ({ ...sentOf(group, SCATTER), instances: group.instances.map((at) => sentOf(at, SCATTERED)) })) } : {}),
          },
        };
      },
    }),
    play("view", ["viewType", "cropMin", "cropMax"], { blank: { name: "Walk" }, shape: playView }),
  ]),
  grid: false,
  load_point: false,
  zone: false,
  space_separator: false,
};
