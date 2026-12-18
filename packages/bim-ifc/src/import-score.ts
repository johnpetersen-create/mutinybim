import {
  DEFAULT_SETTINGS,
  IFC_IMPORT_RULE_POINT,
  activeClassRegistry,
  asElementId,
  asRevision,
  elementLevel,
  hostLineOf,
  landImport,
  listDisciplines,
  OPENING_VOID_ROW,
  planIfcImport,
  wallBaseAtMm,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { activePackSet, withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { isIfcGuid } from "./guid";
import { readIfcSource, schemaEntity } from "./import";
import { specificEntityOf } from "./import/legacy-entities";
import { isInstantiableEntity } from "./schema-ifc4x3";
import { readStep, type ReadEntity, type StepFile, type StepToken } from "./read";

/**
 * Import score: a sibling of the export score (`export-score.ts`). It reads an
 * IFC file, plans its import with the active packs, lands the plan with
 * `landImport` (the model's own rules refuse some records there), and reports
 * for every object in the file what became of it:
 *
 * - whether the file gives it a shape, and whether a geometry engine can draw it;
 * - whether it is a native object after landing, redrawn as one of our own
 *   types (doors, windows, stairs, rooms), or left on the linked model and why;
 * - for native objects, how far their 3D body is from the original (mm) and how
 *   their volume differs (%), against limits of 10 mm and 2 %;
 * - for doors and windows, whether what we store and the hole we cut match what
 *   the file states (its overall width and height, and its opening's size and
 *   place), as a schedule and the wall's hole use them; when the file states
 *   neither, their body against the original's. A body that differs from the
 *   stated size (frame trim, a fitting gap) is counted and listed on its own;
 * - objects the import report never mentions.
 *
 * The score itself is pure TypeScript, like the export score. Shapes come in
 * through `IfcImportShapes`, a port the caller fills: the original's mesh from
 * a geometry engine (web-ifc in `mutiny score import`) and what the app draws
 * for each record. Without it, the shape columns say "not measured".
 *
 * Counts serve as a ratchet (`compareIfcImportScores`) and every row names its
 * GlobalId, STEP id and record, so the score is also a worklist.
 */

export const IFC_IMPORT_SCORE_FORMAT = "mutinybim-ifc-import-score/1";

/** How far a native body may be from the original before it counts as off. */
export const IFC_IMPORT_SCORE_LIMITS = { offMm: 10, volumePct: 2 } as const;

/** An axis-aligned box and volume, in the model frame: millimetres, Z up. */
export interface IfcShapeMeasure {
  readonly minMm: readonly [number, number, number];
  readonly maxMm: readonly [number, number, number];
  /** Enclosed volume, m³. Meaningful only when `closed`. */
  readonly volumeM3: number;
  /** Every piece is a closed mesh with its faces turned the same way, so `volumeM3` can be trusted. */
  readonly closed: boolean;
  readonly triangles: number;
  /** A native body set at an angle that is not a multiple of 90° in plan: its box width mixes width and depth. */
  readonly angled?: boolean;
  /**
   * A native body's plan direction: for a door or window, its host wall's; else the one way all its pieces
   * face (their own length). `along` is that unit direction, with the body's extent along it and across it, mm.
   * Lets a door or window in a wall running any way be judged along the wall. Absent when the pieces disagree.
   */
  readonly plan?: { readonly along: readonly [number, number]; readonly alongMm: readonly [number, number]; readonly acrossMm: readonly [number, number] };
}

/** The geometry port: what an engine reads from the original, and what the app draws for a record. */
export interface IfcImportShapes {
  /**
   * Each product's own mesh, by GlobalId, as the engine draws it. An absent id is an object the engine could not draw.
   * Openings (IfcOpeningElement) may be included, with `plan` in their own frame, so the hole a door or window fills
   * can be compared with ours; without them a door or window is judged on its stated size and its body's place.
   */
  readonly original: ReadonlyMap<string, IfcShapeMeasure>;
  /** What the app draws for each landed record, by element id. An absent id has no 3D body. */
  native(model: ModelState): ReadonlyMap<string, IfcShapeMeasure>;
  /** A short name for the engine, kept in the score ("web-ifc 0.0.81"). */
  readonly engine: string;
}

export type IfcImportOutcome = "native" | "redrawn" | "linked" | "not_mentioned";

/**
 * How a converted object's body compares with the original's.
 * within: inside both limits. not_checked: inside the size limit, but one of
 * the two meshes is not closed, so its volume can't be measured and the shape
 * is not checked (an open mesh can fill a small part of its box): never counted
 * as right. off: outside a
 * limit. no_body: the record has no 3D body. not_measured: no engine, or the
 * engine drew nothing for the original.
 */
export type IfcImportFit = "within" | "not_checked" | "off" | "no_body" | "not_measured";

export interface IfcImportScoreObject {
  readonly stepId: number;
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
  /** The file gives it a shape: its own representation, or its type's. */
  readonly hasShape: boolean;
  /** The engine drew triangles for it. Null when no engine ran. */
  readonly drawable: boolean | null;
  readonly outcome: IfcImportOutcome;
  /** The landed record it became (native and redrawn). */
  readonly elementId?: string;
  /** How many objects of the file share that record (a stair and its flights). */
  readonly sharedBy?: number;
  /** Linked: why, in the importer's words. */
  readonly reason?: string;
  readonly fit?: IfcImportFit;
  /**
   * Native: largest gap between the two boxes' faces, mm (size and position).
   * Redrawn: how far it is moved, mm: the plan centre and the bottom. Doors and windows: along the wall
   * (the host wall's direction, also in an angled wall), the bottom, and how far the original's centre lies
   * outside our body's depth in the wall.
   */
  readonly offMm?: number;
  /**
   * Doors and windows: how far the body's centre is from the original's across the wall, mm.
   * Reported, not judged by itself: our body fills the wall's thickness, the file's often only its frame.
   * Null when the body's pieces face different ways at an angle; the row is then not checked along the wall.
   */
  readonly depthMm?: number | null;
  /** Redrawn: difference in plan width and in height, mm. Width is null when the body is at an angle. */
  readonly widthMm?: number | null;
  readonly heightMm?: number;
  /** Native: volume difference, % of the original. Null when it can't be compared. */
  readonly volumePct?: number | null;
  /**
   * Doors and windows: what `fit` judges. stated: what we store against the file's overall width and height,
   * and the hole we cut against the opening it fills, when the file states either (the body's place is used
   * when it states no opening). body: the file states neither, so the bodies are compared as above.
   * `offMm`, `widthMm`, `heightMm` and `depthMm` always compare the bodies.
   */
  readonly judgedBy?: "stated" | "body";
  /** Doors and windows: our width and height against the file's OverallWidth and OverallHeight, mm. Null when the file doesn't state it. */
  readonly statedWidthMm?: number | null;
  readonly statedHeightMm?: number | null;
  /**
   * Doors and windows that fill an opening the engine drew: the hole we cut against it, mm. Place: along the
   * wall and the bottom. Width is null when neither the opening's own frame nor the wall is square to the plan.
   */
  readonly openingOffMm?: number;
  readonly openingWidthMm?: number | null;
  readonly openingHeightMm?: number;
  /**
   * Judged by what the file states, but its body differs from ours by more than the limit (frame trim outside the
   * opening, a frame smaller than its opening): reported here and counted in `redrawnBodyDiffers`, whatever the fit.
   */
  readonly bodyDiffers?: boolean;
}

export interface IfcImportScoreCounts {
  /** Objects in the file: products that are things (no spatial structure, zones, openings, ports, grids or analysis members). */
  readonly objects: number;
  readonly withShape: number;
  /** Null when no engine ran. */
  readonly drawable: number | null;
  readonly native: number;
  readonly redrawn: number;
  readonly linked: number;
  readonly notMentioned: number;
  /** Native objects, by fit. */
  readonly within: number;
  readonly notChecked: number;
  readonly off: number;
  readonly noBody: number;
  readonly notMeasured: number;
  /** Redrawn objects, by fit (position, width and height only). */
  readonly redrawnWithin: number;
  readonly redrawnOff: number;
  /** Doors and windows at an angle whose position along the wall can't be measured. */
  readonly redrawnNotChecked: number;
  readonly redrawnNoBody: number;
  readonly redrawnNotMeasured: number;
  /** Doors and windows judged by what the file states whose own body differs from ours by more than the limit. Describes the file; not compared. */
  readonly redrawnBodyDiffers: number;
}

export interface IfcImportScore {
  readonly format: typeof IFC_IMPORT_SCORE_FORMAT;
  readonly file: { readonly name: string; readonly digest?: string; readonly schema: string };
  readonly limits: typeof IFC_IMPORT_SCORE_LIMITS;
  /** The engine that measured shapes, or null. */
  readonly engine: string | null;
  readonly counts: IfcImportScoreCounts;
  /** Linked objects by reason, most first. */
  readonly linkedReasons: readonly { readonly reason: string; readonly count: number }[];
  readonly objects: readonly IfcImportScoreObject[];
  /** Things to look at in the score itself: products the reader read that are not objects here, ids used twice, reasons it could not place. */
  readonly notes: readonly string[];
  readonly importSummary: string;
}

export interface ScoreIfcImportOptions {
  /** The file's name, for the report. */
  readonly fileName: string;
  /** A digest of the file's bytes ("sha384:<hex>"), so two runs can be checked to read the same file. */
  readonly digest?: string;
  readonly shapes?: IfcImportShapes;
  /** Disciplines to import as; default: every registered discipline. */
  readonly disciplines?: readonly string[];
  /** The model to import into; default: a new model with one level, Level 1 at 0. */
  readonly host?: ModelState;
}

/** Products that are not objects of their own: spatial structure, zones, voids, ports, grids, positioning and analysis items. */
const NOT_OBJECTS = /^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|SPATIALZONE|EXTERNALSPATIALELEMENT|FACILITY|FACILITYPART\w*|BRIDGE|BRIDGEPART|ROAD|ROADPART|RAILWAY|RAILWAYPART|MARINEFACILITY|MARINEPART|TUNNEL|TUNNELPART|OPENINGELEMENT|OPENINGSTANDARDCASE|VOIDINGFEATURE|EARTHWORKSCUT|VIRTUALELEMENT|DISTRIBUTIONPORT|PORT|GRID|GRIDAXIS|ALIGNMENT\w*|REFERENT|LINEARPOSITIONINGELEMENT|POSITIONINGELEMENT|STRUCTURAL\w+)$/;
const PLACEMENTS = new Set(["IFCLOCALPLACEMENT", "IFCGRIDPLACEMENT", "IFCLINEARPLACEMENT"]);
/** Objects we redraw as our own type rather than keep their shape: compared on position, width and height. */
const REDRAWN = new Set(["IfcDoor", "IfcWindow", "IfcStair", "IfcStairFlight", "IfcSpace"]);
/** Redrawn objects placed along a wall: their position is judged along it, not across it. */
const IN_WALL = new Set(["IfcDoor", "IfcWindow"]);

function str(t: StepToken | undefined): string | null {
  if (!t) return null;
  if (t.kind === "string") return t.value;
  if (t.kind === "typed") return str(t.value);
  return null;
}

function refIds(t: StepToken | undefined): number[] {
  if (!t) return [];
  if (t.kind === "ref") return [t.id];
  if (t.kind === "list") return t.items.flatMap((i) => (i.kind === "ref" ? [i.id] : []));
  return [];
}

interface FileObject {
  readonly e: ReadEntity;
  readonly globalId: string;
  readonly entity: string;
  /** The entity the importer reads it as (an IFC2X3 IfcFlowSegment typed IfcPipeSegmentType is an IfcPipeSegment). */
  readonly readAs: string;
  readonly name: string | null;
  readonly hasShape: boolean;
}

/**
 * Every object in the file, read from the STEP text and not from the importer,
 * so the score can find objects the import never mentions. An object is an
 * entity with a valid GlobalId first and a placement (or one of the element
 * entities, placed or not), and is not spatial structure or a non-thing.
 */
function fileObjects(step: StepFile): { readonly objects: readonly FileObject[]; readonly children: ReadonlyMap<string, readonly string[]> } {
  const typeOf = new Map<number, ReadEntity>();
  for (const e of step.entities.values()) {
    if (e.type !== "IFCRELDEFINESBYTYPE") continue;
    const t = step.entities.get(refIds(e.args[5])[0] ?? -1);
    if (t) for (const o of refIds(e.args[4])) typeOf.set(o, t);
  }
  const objects: FileObject[] = [];
  for (const e of step.entities.values()) {
    const globalId = str(e.args[0]);
    if (!isIfcGuid(globalId)) continue;
    if (NOT_OBJECTS.test(e.type) || e.type.startsWith("IFCREL") || e.type.endsWith("TYPE")) continue;
    const written = schemaEntity(e.type);
    const placementRef = e.args[5];
    const placed = placementRef?.kind === "ref" && PLACEMENTS.has(step.entities.get(placementRef.id)?.type ?? "");
    // Unplaced, it still counts when its entity is an element (the importer reports it unread); IFC2X3-only entities count when placed.
    const element = written === "IfcSpace" || written === "IfcAnnotation" || (!written.endsWith("Type") && isInstantiableEntity(written));
    if (!placed && !element) continue;
    const type = typeOf.get(e.id);
    const ownShape = refIds(e.args[6]).some((id) => refIds(step.entities.get(id)?.args[2]).length > 0);
    const typeShape = type !== undefined && refIds(type.args[6]).length > 0;
    objects.push({ e, globalId, entity: written, readAs: specificEntityOf(written, type?.type) ?? written, name: str(e.args[2]), hasShape: ownShape || typeShape });
  }
  const ids = new Map<number, string>(objects.map((o) => [o.e.id, o.globalId]));
  const children = new Map<string, string[]>();
  for (const e of step.entities.values()) {
    if (e.type !== "IFCRELAGGREGATES" && e.type !== "IFCRELNESTS") continue;
    const whole = ids.get(refIds(e.args[4])[0] ?? -1);
    if (!whole) continue;
    for (const c of refIds(e.args[5])) {
      const part = ids.get(c);
      if (part && part !== whole) children.set(whole, [...(children.get(whole) ?? []), part]);
    }
  }
  return { objects, children };
}

/** The box around several measures, with their volumes added. Null when none. */
function union(measures: readonly IfcShapeMeasure[]): IfcShapeMeasure | null {
  if (measures.length === 0) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let volumeM3 = 0;
  let triangles = 0;
  let closed = true;
  let angled = false;
  for (const m of measures) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, m.minMm[i]!);
      max[i] = Math.max(max[i]!, m.maxMm[i]!);
    }
    volumeM3 += m.volumeM3;
    triangles += m.triangles;
    closed &&= m.closed;
    angled ||= m.angled === true;
  }
  return { minMm: min, maxMm: max, volumeM3, triangles, closed, ...(angled ? { angled } : {}) };
}

/** Largest gap between matching faces of two boxes, mm. */
function boxGapMm(a: IfcShapeMeasure, b: IfcShapeMeasure): number {
  let gap = 0;
  for (let i = 0; i < 3; i++) gap = Math.max(gap, Math.abs(a.minMm[i]! - b.minMm[i]!), Math.abs(a.maxMm[i]! - b.maxMm[i]!));
  return gap;
}

/** The plan frame of an axis-aligned box: along its longer side. */
function axisFrame(m: IfcShapeMeasure): NonNullable<IfcShapeMeasure["plan"]> {
  const x = m.maxMm[0] - m.minMm[0] >= m.maxMm[1] - m.minMm[1];
  return x
    ? { along: [1, 0], alongMm: [m.minMm[0], m.maxMm[0]], acrossMm: [m.minMm[1], m.maxMm[1]] }
    : { along: [0, 1], alongMm: [m.minMm[1], m.maxMm[1]], acrossMm: [-m.maxMm[0], -m.minMm[0]] };
}

/** Rounded as printed. A value is judged after rounding, so what reads as 10 mm is never off. */
const round = (n: number, places = 1): number => {
  const k = 10 ** places;
  return Math.round(n * k) / k;
};

/** Defaults to every registered discipline, as the export score does. */
function defaultDisciplines(): readonly string[] {
  return listDisciplines().map((d) => d.id);
}

/** A new model, as the app makes one: one level, Level 1 at 0, which a file with no storey of its own lands on. */
function newModel(): ModelState {
  const level = { id: asElementId("L1"), kind: "level" as const, version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
  return { modelId: "import-score", revision: asRevision(1), elements: { [level.id]: level }, connections: [], settings: DEFAULT_SETTINGS };
}

/** What a door or window states, compared with ours: see `IfcImportScoreObject.statedWidthMm` and `openingOffMm`. */
type StatedCheck = Pick<IfcImportScoreObject, "statedWidthMm" | "statedHeightMm" | "openingOffMm" | "openingWidthMm" | "openingHeightMm">;

/** Within half a degree. */
const SQUARE = Math.sin((0.5 * Math.PI) / 180);

/**
 * For a door or window (by STEP id) that became an opening record: its width and height against the file's
 * OverallWidth and OverallHeight, and the hole we cut against the opening it fills (IfcRelFillsElement) as the
 * engine drew it. Null when the file states neither, or the record isn't an opening in a wall we can read.
 */
function statedOpenings(
  step: StepFile,
  products: readonly { readonly sourceId: string; readonly overall?: { readonly width: number | null; readonly height: number | null } }[],
  original: ReadonlyMap<string, IfcShapeMeasure> | undefined,
  model: ModelState,
): (stepId: number, recordId: string) => StatedCheck | null {
  const fills = new Map<number, number>();
  for (const e of step.entities.values()) {
    if (e.type !== "IFCRELFILLSELEMENT") continue;
    const opening = refIds(e.args[4])[0];
    const filler = refIds(e.args[5])[0];
    if (opening !== undefined && filler !== undefined) fills.set(filler, opening);
  }
  const overall = new Map(products.map((p) => [p.sourceId, p.overall]));
  return (stepId, recordId) => {
    const el = model.elements[recordId];
    if (!el || el.kind !== "opening") return null;
    const host = model.elements[el.hostId];
    const line = host ? hostLineOf(host, model.elements) : null;
    const hole = host ? OPENING_VOID_ROW.voidOf(el, host, model.elements) : null;
    if (!host || !line || !hole) return null;
    const guid = str(step.entities.get(stepId)?.args[0]);
    const says = guid ? overall.get(guid) : undefined;
    const statedWidthMm = typeof says?.width === "number" && says.width > 0 ? round(Math.abs(says.width - el.width)) : null;
    const statedHeightMm = typeof says?.height === "number" && says.height > 0 ? round(Math.abs(says.height - el.height)) : null;
    const openingId = fills.get(stepId);
    const openingGuid = openingId === undefined ? null : str(step.entities.get(openingId)?.args[0]);
    const theirs = openingGuid ? original?.get(openingGuid) : undefined;
    if (statedWidthMm === null && statedHeightMm === null && !theirs) return null;
    const out: { -readonly [K in keyof StatedCheck]: StatedCheck[K] } = { statedWidthMm, statedHeightMm };
    if (theirs) {
      // Ours: the void the model cuts, along the wall from its start and up from its base.
      const length = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
      const u = [(line.end.x - line.start.x) / length, (line.end.y - line.start.y) / length] as const;
      const xs = hole.profile.map((q) => q.x), ys = hole.profile.map((q) => q.y);
      const s0 = line.start.x * u[0] + line.start.y * u[1];
      const base = (elementLevel(model.elements, host)?.elevationMm ?? 0) + wallBaseAtMm(host, el.offset);
      const ours = { along: [s0 + Math.min(...xs), s0 + Math.max(...xs)] as const, z: [base + Math.min(...ys), base + Math.max(...ys)] as const };
      const along = alongWall(theirs, u);
      const mid = (r: readonly [number, number]) => (r[0] + r[1]) / 2;
      out.openingOffMm = round(Math.max(Math.abs(mid(along.range) - mid(ours.along)), Math.abs(theirs.minMm[2] - ours.z[0])));
      out.openingWidthMm = along.square ? round(Math.abs((along.range[1] - along.range[0]) - (ours.along[1] - ours.along[0]))) : null;
      out.openingHeightMm = round(Math.abs((theirs.maxMm[2] - theirs.minMm[2]) - (ours.z[1] - ours.z[0])));
    }
    return out;
  };
}

/**
 * A measure's extent along the wall direction `u`: from its own plan frame when that is square to the wall,
 * else from its box when the wall is square to the plan. Otherwise only its centre is known (`square` false).
 */
function alongWall(m: IfcShapeMeasure, u: readonly [number, number]): { readonly range: readonly [number, number]; readonly square: boolean } {
  const p = m.plan;
  if (p) {
    const dot = p.along[0] * u[0] + p.along[1] * u[1];
    const cross = p.along[0] * u[1] - p.along[1] * u[0];
    // Parallel: along its own length; square: its across coordinate runs along (-y, x) of its own direction.
    if (Math.abs(cross) <= SQUARE) return { range: sorted(p.alongMm[0] * Math.sign(dot), p.alongMm[1] * Math.sign(dot)), square: true };
    if (Math.abs(dot) <= SQUARE) return { range: sorted(p.acrossMm[0] * Math.sign(cross), p.acrossMm[1] * Math.sign(cross)), square: true };
  }
  const corners = [[m.minMm[0], m.minMm[1]], [m.maxMm[0], m.minMm[1]], [m.minMm[0], m.maxMm[1]], [m.maxMm[0], m.maxMm[1]]].map(([x, y]) => x! * u[0] + y! * u[1]);
  const square = Math.abs(u[0]) <= SQUARE || Math.abs(u[1]) <= SQUARE;
  if (square) return { range: [Math.min(...corners), Math.max(...corners)], square };
  const c = ((m.minMm[0] + m.maxMm[0]) / 2) * u[0] + ((m.minMm[1] + m.maxMm[1]) / 2) * u[1];
  return { range: [c, c], square };
}

const sorted = (a: number, b: number): readonly [number, number] => (a <= b ? [a, b] : [b, a]);

/** Score how `text`, an IFC file, comes into MutinyBIM. */
export function scoreIfcImport(text: string, opts: ScoreIfcImportOptions): IfcImportScore {
  const step = readStep(text);
  const { objects, children } = fileObjects(step);
  const host: ModelState = opts.host ?? newModel();
  const notes: string[] = [];

  // The STEP row identifies one occurrence even if its name contains another product's GlobalId.
  const unreadable = new Map<number, { entity: string; reason: string }>();
  // Read, plan with the active packs, and land. The plan names each linked product's reason.
  const { source, plan, landed } = withUpgradePolicy(() => true, () => {
    const source = readIfcSource(text, {
      sourceId: "import-score", label: opts.fileName, disciplines: opts.disciplines ?? defaultDisciplines(),
      onUnreadable: (id, entity, reason) => unreadable.set(id, { entity, reason }),
    });
    const { registry, rules } = withModelStatePacks(host, () => ({ registry: activeClassRegistry(), rules: activePackSet().items(IFC_IMPORT_RULE_POINT) }));
    const plan = planIfcImport(source, { model: host, referenceId: "import-score", sourceKey: "score", registry, rules, collectLinkedReasons: true });
    const landed = landImport(host, plan.records);
    return { source, plan, landed };
  });
  const setAside = new Map<string, string>();
  for (const x of [...landed.dropped, ...landed.dependents]) setAside.set(x.id, x.reason);

  const products = new Set(source.products.map((p) => p.sourceId));
  const sharing = new Map<string, number>();
  for (const id of plan.converted.values()) sharing.set(id, (sharing.get(id) ?? 0) + 1);

  const objectIds = new Set(objects.map((o) => o.globalId));
  const extra = new Map<string, number>();
  for (const p of source.products) if (!objectIds.has(p.sourceId)) extra.set(p.entity, (extra.get(p.entity) ?? 0) + 1);
  if (extra.size > 0) notes.push(`The importer read ${[...extra].map(([e, n]) => `${n} ${e}`).join(", ")} that this score does not count as objects.`);
  const seenIds = new Map<string, number>();
  for (const o of objects) seenIds.set(o.globalId, (seenIds.get(o.globalId) ?? 0) + 1);
  const twice = [...seenIds].filter(([, n]) => n > 1);
  if (twice.length > 0) notes.push(`${twice.length} GlobalId${twice.length === 1 ? " is" : "s are"} used by more than one object (${twice.slice(0, 3).map(([g]) => g).join(", ")}${twice.length > 3 ? ", …" : ""}); the planner tracks converted records by GlobalId.`);

  const reasonFor = (o: FileObject): { outcome: "linked" | "not_mentioned"; reason?: string } => {
    const failure = unreadable.get(o.e.id);
    if (failure) {
      unreadable.delete(o.e.id);
      return { outcome: "linked", reason: `not read: ${failure.reason}` };
    }
    if (!products.has(o.globalId)) return { outcome: "not_mentioned" };
    return { outcome: "linked", reason: plan.linked?.get(o.globalId) ?? "the import gave no reason for it" };
  };

  const original = opts.shapes?.original;
  const native = opts.shapes ? withUpgradePolicy(() => true, () => opts.shapes!.native(landed.model)) : undefined;
  /** The original's shape: its own mesh, or else its parts' together. */
  const originalOf = (guid: string, seen = new Set<string>()): IfcShapeMeasure | null => {
    const own = original?.get(guid);
    if (own) return own;
    if (seen.has(guid)) return null;
    seen.add(guid);
    return union((children.get(guid) ?? []).flatMap((c) => originalOf(c, seen) ?? []));
  };
  /** The sources that became one record, without a whole and its own parts counted twice: a whole drawn on its own stands for its parts. */
  const sourcesOf = new Map<string, string[]>();
  for (const [guid, id] of plan.converted) sourcesOf.set(id, [...(sourcesOf.get(id) ?? []), guid]);
  const recordOriginals = new Map<string, IfcShapeMeasure | null>();
  const recordOriginal = (id: string): IfcShapeMeasure | null => {
    if (!recordOriginals.has(id)) recordOriginals.set(id, recordUnion(id));
    return recordOriginals.get(id) ?? null;
  };
  const recordUnion = (id: string): IfcShapeMeasure | null => {
    const set = new Set(sourcesOf.get(id) ?? []);
    const covered = new Set<string>();
    const cover = (g: string) => {
      for (const c of children.get(g) ?? []) if (!covered.has(c)) {
        covered.add(c);
        cover(c);
      }
    };
    for (const g of set) if (original?.has(g)) cover(g);
    return union([...set].filter((g) => !covered.has(g)).flatMap((g) => originalOf(g) ?? []));
  };

  const redrawnRecords = new Set<string>();
  const inWallRecords = new Set<string>();
  for (const o of objects) {
    const id = plan.converted.get(o.globalId);
    if (id === undefined) continue;
    if (REDRAWN.has(o.entity) || REDRAWN.has(o.readAs)) redrawnRecords.add(id);
    if (IN_WALL.has(o.entity) || IN_WALL.has(o.readAs)) inWallRecords.add(id);
  }
  const stated = statedOpenings(step, source.products, original, landed.model);
  const rows: IfcImportScoreObject[] = [];
  const reasons = new Map<string, number>();
  for (const o of objects) {
    const base = {
      stepId: o.e.id,
      globalId: o.globalId,
      entity: o.entity,
      name: o.name,
      hasShape: o.hasShape,
      drawable: original ? original.has(o.globalId) : null,
    };
    const recordId = unreadable.has(o.e.id) ? undefined : plan.converted.get(o.globalId);
    if (recordId === undefined || !landed.model.elements[recordId]) {
      const r = recordId !== undefined
        ? { outcome: "linked" as const, reason: `the model refused it on landing: ${setAside.get(recordId) ?? "something it needs was refused"}` }
        : reasonFor(o);
      if (r.reason) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
      rows.push({ ...base, outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}) });
      continue;
    }
    // A record any of whose sources we redraw (a stair, with its flights and landing) is redrawn for all of them.
    const redrawn = redrawnRecords.has(recordId);
    const common = { ...base, outcome: redrawn ? "redrawn" as const : "native" as const, elementId: recordId, sharedBy: sharing.get(recordId) ?? 1 };
    if (!native) {
      rows.push({ ...common, fit: "not_measured" });
      continue;
    }
    const n = native.get(recordId);
    if (!n) {
      rows.push({ ...common, fit: "no_body" });
      continue;
    }
    // Several objects of the file can make one record (a stair and its flights): each is compared as their union.
    const a = recordOriginal(recordId);
    if (!a) {
      rows.push({ ...common, fit: "not_measured" });
      continue;
    }
    if (redrawn) {
      // Position: the plan centre and the bottom. Width: the larger plan side. Height: the vertical size.
      const centre = (m: IfcShapeMeasure, i: number) => (m.minMm[i]! + m.maxMm[i]!) / 2;
      const span = (m: IfcShapeMeasure, i: number) => m.maxMm[i]! - m.minMm[i]!;
      const bottom = Math.abs(a.minMm[2] - n.minMm[2]);
      const side = (m: IfcShapeMeasure) => Math.max(span(m, 0), span(m, 1));
      const widthMm = n.angled ? null : round(Math.abs(side(a) - side(n)));
      const heightMm = round(Math.abs(span(a, 2) - span(n, 2)));
      const limit = IFC_IMPORT_SCORE_LIMITS.offMm;
      // A door or window the file states a size or an opening for is judged on what it states (`statedOpenings`):
      // the body's place stands in for the opening's when it fills none. Its body is compared and reported all the same.
      const said = inWallRecords.has(recordId) && (sharing.get(recordId) ?? 1) === 1 ? stated(o.e.id, recordId) : null;
      const byStatement = (placeMm: number | null, bodyOff: boolean, extra: { depthMm?: number | null }, offMm: number) => {
        const s = said!;
        const size = Math.max(s.statedWidthMm ?? 0, s.statedHeightMm ?? 0, s.openingWidthMm ?? 0, s.openingHeightMm ?? 0);
        const place = s.openingOffMm ?? placeMm;
        const fit: IfcImportFit = Math.max(size, place ?? 0) > limit ? "off" : place === null ? "not_checked" : "within";
        rows.push({ ...common, fit, offMm, ...extra, widthMm, heightMm, judgedBy: "stated", ...s, ...(bodyOff ? { bodyDiffers: true } : {}) });
      };
      const judge = (offMm: number, extra: { depthMm?: number | null } = {}) => {
        const off = Math.max(offMm, widthMm ?? 0, heightMm) > limit;
        if (said) return byStatement(offMm, off, extra, offMm);
        rows.push({ ...common, fit: off ? "off" : "within", offMm, ...extra, widthMm, heightMm, ...(inWallRecords.has(recordId) ? { judgedBy: "body" as const } : {}) });
      };
      if (!inWallRecords.has(recordId)) {
        judge(round(Math.max(Math.abs(centre(a, 0) - centre(n, 0)), Math.abs(centre(a, 1) - centre(n, 1)), bottom)));
        continue;
      }
      // A door or window is placed along its wall, in its host wall's direction (`IfcShapeMeasure.plan`). Our body fills the wall's
      // thickness and a file's is often only the frame, so across the wall it is off only when the original's
      // centre lies outside our body's depth; how far the two centres are apart there is reported as depth.
      const frame = n.plan ?? (n.angled ? null : axisFrame(n));
      if (!frame) {
        // Pieces facing different ways at an angle: no one wall direction to measure along.
        const offMm = round(bottom);
        if (said) {
          // Its place along the wall can't be read from the body: the opening's, when the file has one, else not checked.
          byStatement(said.openingOffMm === undefined && offMm <= limit ? null : offMm, Math.max(offMm, heightMm) > limit, { depthMm: null }, offMm);
          continue;
        }
        rows.push({ ...common, fit: Math.max(offMm, heightMm) > IFC_IMPORT_SCORE_LIMITS.offMm ? "off" : "not_checked", offMm, depthMm: null, widthMm, heightMm, judgedBy: "body" });
        continue;
      }
      const [ux, uy] = frame.along;
      const cx = centre(a, 0), cy = centre(a, 1);
      const onAlong = cx * ux + cy * uy, onAcross = -cx * uy + cy * ux;
      const alongMm = Math.abs(onAlong - (frame.alongMm[0] + frame.alongMm[1]) / 2);
      const outsideMm = Math.max(0, frame.acrossMm[0] - onAcross, onAcross - frame.acrossMm[1]);
      judge(round(Math.max(alongMm, outsideMm, bottom)), { depthMm: round(Math.abs(onAcross - (frame.acrossMm[0] + frame.acrossMm[1]) / 2)) });
      continue;
    }
    const offMm = round(boxGapMm(a, n));
    const volumePct = a.closed && n.closed && a.volumeM3 > 1e-12 ? round((Math.abs(n.volumeM3 - a.volumeM3) / a.volumeM3) * 100, 2) : null;
    const off = offMm > IFC_IMPORT_SCORE_LIMITS.offMm || (volumePct !== null && volumePct > IFC_IMPORT_SCORE_LIMITS.volumePct);
    rows.push({ ...common, fit: off ? "off" : volumePct === null ? "not_checked" : "within", offMm, volumePct });
  }
  const unmatched = new Map<string, number>();
  for (const { entity } of unreadable.values()) unmatched.set(entity, (unmatched.get(entity) ?? 0) + 1);
  for (const [entity, left] of unmatched) notes.push(`The reader left ${left} ${entity} unread that this score could not match to an object.`);

  return {
    format: IFC_IMPORT_SCORE_FORMAT,
    file: { name: opts.fileName, ...(opts.digest ? { digest: opts.digest } : {}), schema: step.schemas.join(", ") },
    limits: IFC_IMPORT_SCORE_LIMITS,
    engine: opts.shapes?.engine ?? null,
    counts: scoreCounts(rows, original !== undefined),
    linkedReasons: [...reasons].map(([reason, n]) => ({ reason, count: n })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    objects: rows,
    notes,
    importSummary: plan.report.summary,
  };
}

function scoreCounts(rows: readonly IfcImportScoreObject[], measured: boolean): IfcImportScoreCounts {
  const count = (pred: (r: IfcImportScoreObject) => boolean) => rows.reduce((total, row) => total + Number(pred(row)), 0);
  const is = (outcome: IfcImportOutcome, fit?: IfcImportFit) => (r: IfcImportScoreObject) => r.outcome === outcome && (fit === undefined || r.fit === fit);
  return {
    objects: rows.length,
    withShape: count((r) => r.hasShape),
    drawable: measured ? count((r) => r.drawable === true) : null,
    native: count(is("native")),
    redrawn: count(is("redrawn")),
    linked: count(is("linked")),
    notMentioned: count(is("not_mentioned")),
    within: count(is("native", "within")),
    notChecked: count(is("native", "not_checked")),
    off: count(is("native", "off")),
    noBody: count(is("native", "no_body")),
    notMeasured: count(is("native", "not_measured")),
    redrawnWithin: count(is("redrawn", "within")),
    redrawnOff: count(is("redrawn", "off")),
    redrawnNotChecked: count(is("redrawn", "not_checked")),
    redrawnNoBody: count(is("redrawn", "no_body")),
    redrawnNotMeasured: count(is("redrawn", "not_measured")),
    redrawnBodyDiffers: count((r) => r.outcome === "redrawn" && r.bodyDiffers === true),
  };
}

/** Counts where more is better; every other count is better lower. `withShape`, `objects` and `notChecked` describe the file or the meshes, not the import, and are not compared. */
const MORE_IS_BETTER: ReadonlySet<keyof IfcImportScoreCounts> = new Set(["native", "redrawn", "within", "redrawnWithin", "drawable"]);
const NOT_COMPARED: ReadonlySet<keyof IfcImportScoreCounts> = new Set(["objects", "withShape", "notChecked", "redrawnBodyDiffers"]);
/** Counts added after the format was first written: a score saved before them is read without them. */
const ADDED_LATER: ReadonlySet<keyof IfcImportScoreCounts> = new Set(["redrawnBodyDiffers"]);

export interface IfcImportScoreChange {
  readonly count: keyof IfcImportScoreCounts;
  readonly before: number;
  readonly after: number;
}

export interface IfcImportScoreComparison {
  /** Counts that got worse. Any entry here or in `objectsWorse` means the newer run is worse. */
  readonly worse: readonly IfcImportScoreChange[];
  readonly better: readonly IfcImportScoreChange[];
  /** Objects whose outcome or fit got worse, by GlobalId. */
  readonly objectsWorse: readonly { readonly globalId: string; readonly entity: string; readonly before: string; readonly after: string }[];
  /** Why the two runs can't be compared fairly (different files, one measured shapes and the other didn't). Empty when they can. */
  readonly mismatch: readonly string[];
}

const RANK: Readonly<Record<string, number>> = { within: 5, not_checked: 4, not_measured: 3, off: 2, no_body: 1 };
const standing = (r: IfcImportScoreObject): string => (r.outcome === "native" || r.outcome === "redrawn" ? `${r.outcome} ${r.fit ?? "not_measured"}` : r.outcome);
/**
 * Higher is better: converted within the limits, then converted but less sure (not checked, not measured),
 * then converted but off, then converted with no body, then linked, then never mentioned. So one object
 * going from linked to native-but-off is not a worse object; the `off` count catches it.
 */
const rankOf = (r: IfcImportScoreObject): number => (r.outcome === "native" || r.outcome === "redrawn" ? 10 + (RANK[r.fit ?? "not_measured"] ?? 0) : r.outcome === "linked" ? 5 : 0);

/** Verify the comparison inputs of a saved score before treating it as a baseline.
 * Recompute counts with the scorer itself. Missing rows or counts must never turn a failure into a pass. */
export function isIfcImportScore(value: unknown): value is IfcImportScore {
  const s = value as Partial<IfcImportScore> | null;
  if (!s || s.format !== IFC_IMPORT_SCORE_FORMAT || typeof s.file?.name !== "string" || typeof s.file.schema !== "string"
    || (s.file.digest !== undefined && (typeof s.file.digest !== "string" || !/^sha384:[0-9a-f]{96}$/.test(s.file.digest)))
    || (s.engine !== null && typeof s.engine !== "string")
    || !Number.isFinite(s.limits?.offMm) || !Number.isFinite(s.limits?.volumePct)
    || !Array.isArray(s.objects) || !s.counts || s.objects.length !== s.counts.objects
    || !Array.isArray(s.notes) || !Array.isArray(s.linkedReasons) || typeof s.importSummary !== "string") return false;
  const ids = new Set<number>();
  for (const row of s.objects as readonly IfcImportScoreObject[]) {
    if (!row || !Number.isSafeInteger(row.stepId) || ids.has(row.stepId) || !isIfcGuid(row.globalId)
      || typeof row.entity !== "string" || typeof row.hasShape !== "boolean"
      || (s.engine === null ? row.drawable !== null : typeof row.drawable !== "boolean")) return false;
    ids.add(row.stepId);
    if (row.outcome === "native" || row.outcome === "redrawn") {
      if (typeof row.fit !== "string" || !Object.hasOwn(RANK, row.fit)) return false;
    } else if (row.outcome !== "linked" && row.outcome !== "not_mentioned") return false;
  }
  const expected = scoreCounts(s.objects, s.engine !== null);
  return (Object.keys(expected) as (keyof IfcImportScoreCounts)[]).every((key) => s.counts?.[key] === expected[key] || (ADDED_LATER.has(key) && s.counts?.[key] === undefined));
}

/** Compare two scores of the same file: what got worse, what got better. */
export function compareIfcImportScores(before: IfcImportScore, after: IfcImportScore): IfcImportScoreComparison {
  const mismatch: string[] = [];
  if (before.format !== IFC_IMPORT_SCORE_FORMAT || after.format !== IFC_IMPORT_SCORE_FORMAT) mismatch.push(`Both runs must be ${IFC_IMPORT_SCORE_FORMAT} scores.`);
  if (!before.file.digest || !after.file.digest) mismatch.push("A file digest is missing. Score both files with their byte digests before comparing.");
  else if (before.file.digest !== after.file.digest) mismatch.push(`The runs read different files (${before.file.name}, ${after.file.name}).`);
  if ((before.engine === null) !== (after.engine === null)) mismatch.push("One run measured shapes and the other didn't; score both with or both without shapes.");
  else if (before.engine !== after.engine) mismatch.push(`The runs drew the original with different engines (${before.engine}, ${after.engine}); score both with the same one.`);
  if (before.limits?.offMm !== after.limits?.offMm || before.limits?.volumePct !== after.limits?.volumePct) mismatch.push("The runs used different limits.");
  // A different source or measuring setup cannot establish a regression or improvement.
  if (mismatch.length > 0) return { mismatch, worse: [], better: [], objectsWorse: [] };
  const earlier = new Map<string, IfcImportScoreObject>();
  for (const r of before.objects) earlier.set(`${r.globalId}#${r.stepId}`, r);
  if (before.objects.length !== after.objects.length || after.objects.some((r) => !earlier.has(`${r.globalId}#${r.stepId}`))) {
    mismatch.push("The runs scored different object sets. Check the STEP IDs and GlobalIds before comparing.");
    return { mismatch, worse: [], better: [], objectsWorse: [] };
  }
  const worse: IfcImportScoreChange[] = [];
  const better: IfcImportScoreChange[] = [];
  for (const key of Object.keys(after.counts) as (keyof IfcImportScoreCounts)[]) {
    if (NOT_COMPARED.has(key)) continue;
    const a = before.counts?.[key];
    const b = after.counts[key];
    if (typeof a !== "number" || typeof b !== "number" || a === b) continue;
    const up = MORE_IS_BETTER.has(key) ? b > a : b < a;
    (up ? better : worse).push({ count: key, before: a, after: b });
  }
  const objectsWorse: IfcImportScoreComparison["objectsWorse"][number][] = [];
  for (const r of after.objects) {
    const was = earlier.get(`${r.globalId}#${r.stepId}`);
    if (was && rankOf(r) < rankOf(was)) objectsWorse.push({ globalId: r.globalId, entity: r.entity, before: standing(was), after: standing(r) });
  }
  return { worse, better, objectsWorse, mismatch };
}
