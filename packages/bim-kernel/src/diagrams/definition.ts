import { z } from "zod";
import { ONE_LINE_ORIENTATIONS } from "../layout/one-line";

/**
 * A live diagram: a drafting view whose drawing is derived, at every
 * evaluation, from the building model's connection graph by one adapter (the
 * electrical one-line, the electrical riser, the plumbing riser). The view
 * stores only this definition: which adapter, and the engineer's layout
 * hints. Never line work: the lines, symbols and text are drawn fresh from
 * the model each time, so a changed bus rating, feeder or enclosure shows
 * the moment it is saved (DIAGRAMS.md).
 */

/**
 * The four stored kinds every peer since round 5 reads. Any other kind is an
 * add-on's row on `DIAGRAM_LAYOUT_POINT` (a first-party add-on's bare id, any
 * other add-on's `<pack>.<name>`) and is written only to peers that advertise
 * `DIAGRAM_OPEN_KINDS_FEATURE`: an older peer's view schema lists these four.
 */
export const DIAGRAM_KINDS = ["one_line", "electrical_riser", "plumbing_riser", "plumbing_isometric"] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

/** A stored diagram kind: one of `DIAGRAM_KINDS`, or the kind of an add-on's diagram layout row. Readers keep a kind they can't draw. */
export type StoredDiagramKind = string;

export const DIAGRAM_KIND_LABELS: Readonly<Record<DiagramKind, string>> & Readonly<Partial<Record<StoredDiagramKind, string>>> = {
  one_line: "One-line diagram",
  electrical_riser: "Electrical riser diagram",
  plumbing_riser: "Plumbing riser diagram",
  plumbing_isometric: "Plumbing isometric",
};

/** One of the four kinds every peer reads. */
export function isRound5DiagramKind(kind: StoredDiagramKind): kind is DiagramKind {
  return (DIAGRAM_KINDS as readonly string[]).includes(kind);
}

/** The diagrams drawn from routed piping (plumbing-graph.ts) rather than from feeders. */
export const PIPING_DIAGRAM_KINDS: ReadonlySet<StoredDiagramKind> = new Set(["plumbing_riser", "plumbing_isometric"]);

/** Same shape as a diagram layout row's kind: lower case words with underscores, `<pack>.<name>` for a pack's own. */
export const DIAGRAM_KIND_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/;

/** Peers that store a diagram kind other than `DIAGRAM_KINDS` (an add-on's row). An older peer's strict view schema refuses one. */
export const DIAGRAM_OPEN_KINDS_FEATURE = "diagrams:open_kinds";

/** What each piece of pipe prints on a piping diagram; absent: by system (drains size, DFU, slope; gas size, MBH, length; water size, WFU). */
export const PIPE_LABELS = ["size", "load", "slope", "invert", "length"] as const;
export type PipeLabel = (typeof PIPE_LABELS)[number];

/** flat: text beside each symbol. box3d: each piece of equipment's text in a box drawn with depth (the "3D box" look). */
export const DIAGRAM_STYLES = ["flat", "box3d"] as const;
export type DiagramStyle = (typeof DIAGRAM_STYLES)[number];

/** full: every rating and conductor. schematic: names, buses and systems only (early design, before schedules exist). */
export const DIAGRAM_DETAILS = ["full", "schematic"] as const;
export type DiagramDetail = (typeof DIAGRAM_DETAILS)[number];

/** Which text block a template list is for. */
export const DIAGRAM_LABEL_KINDS = ["bus", "transformer", "equipment"] as const;
export type DiagramLabelKind = (typeof DIAGRAM_LABEL_KINDS)[number];


const idSchema = z.string().trim().min(1).max(80);
const text = z.string().trim().min(1).max(120);

/** The corners a piping isometric can be seen from. */
export const ISOMETRIC_AZIMUTHS = ["sw", "se", "nw", "ne"] as const;
export type IsometricAzimuth = (typeof ISOMETRIC_AZIMUTHS)[number];

export const diagramHintsSchema = z
  .object({
    orientation: z.enum(ONE_LINE_ORIENTATIONS),
    style: z.enum(DIAGRAM_STYLES),
    detail: z.enum(DIAGRAM_DETAILS),
    order: z.record(idSchema, z.array(idSchema).max(60)),
    pins: z.record(idSchema, z.object({ dx: z.number().finite().min(-5000).max(5000), dy: z.number().finite().min(-5000).max(5000) }).strict()),
    sections: z.array(z.object({ id: idSchema, label: text, elementIds: z.array(idSchema).min(1).max(200) }).strict()).max(20),
    futureSpaces: z.record(idSchema, z.number().int().min(0).max(12)),
    hidden: z.array(idSchema).max(400),
    roots: z.array(idSchema).max(20),
    utility: z.boolean(),
    showWarnings: z.boolean(),
    showLoads: z.boolean(),
    /** Print calculated demand load labels on distribution links (e.g. kVA / flow). Absent: off. */
    showLinkLoads: z.boolean(),
    labels: z.partialRecord(z.enum(DIAGRAM_LABEL_KINDS), z.array(z.string().max(160)).max(8)),
    title: text,
    notes: z.array(z.string().trim().min(1).max(200)).max(12),
    systemKinds: z.array(z.string().trim().min(1).max(40)).max(12),
    pipeLabels: z.array(z.enum(PIPE_LABELS)).max(PIPE_LABELS.length),
    /** Print load / capacity annotations on runs where rated capacity is known. Absent: off. */
    showCapacity: z.boolean(),
    /** Highlight the governing critical path from source to most remote terminal with pressure drop callout. Absent: off. */
    highlightCriticalPath: z.boolean(),
    /** Text moved by hand, keyed by `diagramTextKey` (drawing mm). The text keeps reading the model; only where it sits changes. leader: draw one back (absent: when moved well away). elbow/anchor: optional hand-dragged leader knee & attachment point (drawing mm). */
    textOffsets: z.record(
      z.string().trim().min(1).max(200),
      z
        .object({
          dx: z.number().finite().min(-5000).max(5000),
          dy: z.number().finite().min(-5000).max(5000),
          leader: z.boolean().optional(),
          elbow: z.object({ x: z.number().finite().min(-50000).max(50000), y: z.number().finite().min(-50000).max(50000) }).strict().optional(),
          freeEnd: z.object({ x: z.number().finite().min(-50000).max(50000), y: z.number().finite().min(-50000).max(50000) }).strict().optional(),
          anchor: z.object({ x: z.number().finite().min(-50000).max(50000), y: z.number().finite().min(-50000).max(50000) }).strict().optional(),
        })
        .strict(),
    ),
    /** Round 12: print the available fault current at each bus. Absent: off. Written only when every peer advertises `DIAGRAM_FAULT_CURRENT_FEATURE`. */
    faultCurrent: z.boolean(),
    /** How run lengths without an explicit `lengthFt` are resolved (`explicit` = 0 ft worst-case, `shortest` = 3D straight-line, `manhattan` = 3D rectilinear). */
    lengthMode: z.enum(["explicit", "shortest", "manhattan"]),
    /** Minimum protective device rating (A) for branch loads / equipment shown on this diagram. Absent or 0: show all. */
    minLoadRatingA: z.number().finite().min(0).max(10000),
    /** Renovation/phase scope for this diagram: all equipment, new work only (hides demolished), existing only, or demolition view. */
    phaseScope: z.enum(["all", "new", "existing", "demolition"]),
    /** Specific equipment element ids to always include as diagram loads (bypassing minLoadRatingA / showLoads). */
    includeEquipmentIds: z.array(idSchema).max(200),
    /** Specific equipment element ids to exclude from diagram loads even when they match minLoadRatingA. A controls diagram leaves these devices and loads off. */
    excludeEquipmentIds: z.array(idSchema).max(200),
    /** Target maximum diagram paper width (mm) for wide risers (e.g. 820 mm for ARCH D). A power riser tightens, then wraps onto rows to stay within it. Absent: unconstrained natural width. */
    maxWidthMm: z.number().finite().min(80).max(5000),
    /** Tighten horizontal column and stack spacing for dense multi-stack risers. Absent: standard spacing. */
    compact: z.boolean(),
    /** 1-based sheet index when splitting a wide diagram across multiple sheets. Absent: single sheet. */
    sheetIndex: z.number().int().min(1).max(20).optional(),
    /** Total number of sheets across which a wide diagram is split. Absent: single sheet. */
    sheetCount: z.number().int().min(1).max(20).optional(),
    /** Optional display labels for each sheet in 1-based order, used on continuation callouts. */
    sheetNumbers: z.array(z.string().trim().min(1).max(24)).max(20).optional(),
    /** Draw internal part sections inside composable schematic blocks. Absent: true for composable parts. */
    showInternalSections: z.boolean(),
    /** Draw logical control and signal links alongside physical flow paths on system schematics. Absent: true. */
    showControls: z.boolean(),
    /** Filter a system schematic to a named scope or subsystem group (add-on defined). */
    systemScope: z.string().trim().min(1).max(40),
    /** The corner a piping isometric is seen from. Absent: `sw`. Written only when every peer advertises `DIAGRAM_PIPING_HINTS_FEATURE`, like the two below. */
    azimuth: z.enum(ISOMETRIC_AZIMUTHS),
    /** Mark each floor, with its name and height, where a standing pipe of a piping isometric passes it. Absent: off. */
    showFloorDatums: z.boolean(),
    /** Show ceilings and other levels that are not storeys on a piping riser, and with `showFloorDatums` on an isometric. Absent: only those with equipment on them. */
    showCeilingLevels: z.boolean(),
  })
  .partial()
  .strict();

/** Peers that store and draw a one-line's "Show fault current" (an older peer's strict hints schema refuses the field). */
export const DIAGRAM_FAULT_CURRENT_FEATURE = "diagrams:fault_current";
/** Peers that store and evaluate diagram load-rating and phase-scope filters (`minLoadRatingA`, `phaseScope`). */
export const DIAGRAM_FILTERS_FEATURE = "diagrams:filters";
/** Peers that store and evaluate distribution link demand-load labels (`showLinkLoads`). */
export const DIAGRAM_LINK_LOADS_FEATURE = "diagrams:link_loads";
/** Peers that store composable schematic hints (`showInternalSections`, `showControls`, `systemScope`). */
export const DIAGRAM_SCHEMATIC_HINTS_FEATURE = "diagrams:schematic_hints";
/** Peers that store a piping isometric's viewing corner, its floor marks and a riser's ceiling levels (`azimuth`, `showFloorDatums`, `showCeilingLevels`). */
export const DIAGRAM_PIPING_HINTS_FEATURE = "diagrams:piping_hints";

export const diagramDefinitionSchema = z
  .object({ kind: z.string().max(80).regex(DIAGRAM_KIND_ID, "A diagram kind is lower case words with underscores (an add-on's own: <pack>.<name>)."), hints: diagramHintsSchema.optional() })
  .strict();

/** The default text block of each kind of equipment, as field templates. */
export const DEFAULT_DIAGRAM_LABELS: Readonly<Record<DiagramDetail, Readonly<Record<DiagramLabelKind, readonly string[]>>>> = {
  full: {
    bus: ["{name}", "{bus_rating}A BUS {mains_text}", "{voltage_system} {phases_wires}", "{enclosure} {kaic}"],
    transformer: ["{name}", "[{kva} KVA]", "{primary_system} - {secondary_system}", "{enclosure}"],
    equipment: ["{name}", "{voltage_system} {phases_wires}", "{enclosure}"],
  },
  schematic: {
    bus: ["{name}", "{bus_rating}A BUS", "{voltage_system}"],
    transformer: ["{name}", "[{kva} KVA]"],
    equipment: ["{name}"],
  },
};

/** Engineer's layout choices. Every field is optional; absent: the default. None of it is drawing geometry. */
export type DiagramHints = z.infer<typeof diagramHintsSchema>;
export type DiagramDefinition = z.infer<typeof diagramDefinitionSchema>;
export type DiagramSection = NonNullable<DiagramHints["sections"]>[number];
