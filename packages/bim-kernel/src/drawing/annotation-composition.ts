// SPDX-License-Identifier: Apache-2.0
/**
 * Whole-view annotation composition (Phase 5B-4): a read-only proposal for where a view's eligible notes should sit so
 * their words, and the leaders the 5B-3 router draws from them, stay clear of each other and of the view's other
 * annotation. Nothing here writes: a proposal is applied, if a person accepts it, as ordinary `move_text_note` edits
 * that move a note's box and leave every leader tip and the reference it follows untouched.
 *
 * Eligible: a note in a plan, section, elevation or detail whose leaders all route automatically (`route: "auto"`),
 * that is drawn in the view and that the caller did not lock or leave out. A note with a leader placed by hand, a note
 * with no leader, and every tag, dimension and symbol stay where they are and count as obstacles.
 *
 * What is clear stays clear: a note whose words and leaders are clear in the drawing at the start, and in no definite
 * conflict, keeps its position for the whole operation and stays clear. And no annotation that stays put (locked and
 * hand-placed notes, tags, dimensions, symbols, notes the composer leaves) and was in no definite conflict may gain one,
 * or have more of its words covered or its leaders blocked. The search avoids such positions, the
 * finished drawing is checked for it, a move that still disturbs something clear is held back and the rest composed
 * again, and if that can't be satisfied nothing is moved and the result says `unresolved`.
 *
 * Method (bounded, deterministic, local): notes are visited in item-id order. A note with a problem tries a fixed set of positions (rings of 3 to 22 paper mm around
 * where it is, spots 6 or 12 mm from its first tip in eight directions, and level with that tip; at most 61) that keep
 * its box inside the view's window and within 30 mm of where it was, and moves only to a position that is strictly
 * better on what matters, scored lexicographically (two passes, so a note can use room an earlier move made). A note
 * still in trouble may then trade places with one of the six nearest eligible notes within 40 mm, if the two together
 * come out strictly better (crossed leaders usually mean two notes sit in each other's order):
 *   1. words over other text, or other leaders or dimensions through its words (prohibited);
 *   2. leaders the router can't get past text, leaders or dimensions (unresolved routes);
 *   3. words closer than the clearance (1 mm) to other text;
 *   4. compromised routes;
 *   5. linework through its words;
 * then, among equally good positions, the smaller move (2 mm steps), the shorter leaders (5 mm steps) and the fixed
 * candidate order. A position is taken only if it beats the current one on 1 to 5; distance alone never moves a note.
 * The result is then checked on the real drawing: the moves are made on a scratch copy, the view is drawn again, and
 * the reported state after is what that drawing shows (routes and the 5B-1 conflict analysis), not the estimate.
 */
import type { ModelState, Vec2 } from "../types";
import type { DrawingItem } from "../documents";
import { documentIndex } from "../commands/views";
import { executeCommand } from "../commands";
import { withUpgradePolicy } from "../schema-version/registry";
import { leadersOf } from "../annotation/anchor-resolution";
import { boxToPaper, textBlockCorners, textBlockMaskRect, type TextBlock } from "../annotation/text-note";
import { collectLeaderRoutes, obstaclesFromScene, hasBend, routeLeader, TEXT_CROSSING_SHRINK_MM, type LeaderRouteReport, type LeaderRouteStatus, type RouteObstacles } from "../annotation/leader-routing";
import { analyzeAnnotationConflicts } from "./annotation-conflicts";
import { area, boundsOf, clipPolygon, clipSegmentToPolygon, len, noteLineBoxes, polyPolyNear, shrinkQuad, type Poly } from "./annotation-geometry";
import { buildViewScene, modelToPaper, paperToModel, type ViewFrame } from "./views";
import { graphicsProfileOf } from "./graphics-profile";

export const COMPOSE_CLEARANCE_MM = 1.0;
/** Ring distances around the note's own position, paper mm. */
const RING_MM = [3, 6, 10, 15, 22] as const;
/** Gaps from a tip to the near corner of the box, paper mm. */
const TIP_GAP_MM = [6, 12] as const;
/** East, west, north, south, then the diagonals: paper y grows down. */
const DIRECTIONS: readonly Vec2[] = [
  { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 },
  { x: 1, y: -1 }, { x: -1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 },
];
/** The analyzer's thresholds (`minOverlapAreaMm2` default, and the shortest span it counts inside text). */
const MIN_OVERLAP_MM2 = 0.1;
const MIN_INSIDE_MM = 0.05;
const WINDOW_MARGIN_MM = 1.0;
/** A profiled view's side layout, paper mm: the shortest leader that reads as one, the gap between stacked notes, the
 *  tries further out from the structure and up or down by lines, and how many partial layouts are kept. */
const MIN_LEADER_MM = 8;
/** The shortest angled leg into the tip that reads as one, paper mm. */
const MIN_LEG_MM = 5;
const STACK_GAP_MM = 1.5;
const STACK_OUT_MM = [4, 10, 18, 28] as const;
const STACK_LINES = 12;
const FITS_PER_SIDE = 3;
const STACK_KEPT = 3;
/** A tip this near the middle, as a share of the drawing's width, may be served from either column. */
const EITHER_SIDE = 0.15;
/** What standing on the far side of a target, or close in beside the work, costs as extra leader. */
const OTHER_SIDE_COST_MM = 60;
const TIGHT_ROUTE_COST_MM = 15;
/** Targets this close in height count as level. */
const LEVEL_BAND_MM = 6;
const INSIDE_COST_MM = 50;
/** A leader may start this far inside its note's mask, paper mm. */
const OWN_MASK_MM = 1.2;
const MOVE_STEP_MM = 2;
const LENGTH_STEP_MM = 5;
/** The furthest a note is moved by default, paper mm. */
export const COMPOSE_MAX_MOVE_MM = 30;
/** How many times moves that disturb something clear are held back and the rest composed again. */
const HOLD_ROUNDS = 3;
/** Visits of every eligible note: a second pass lets a note use room an earlier move made. */
const PASSES = 2;
/** How far, paper mm, and how many nearby notes a note in trouble may trade places with. */
const SWAP_REACH_MM = 40;
const SWAP_PARTNERS = 6;

export type NoteCompositionOutcome = "kept" | "moved" | "compromise" | "unresolved" | "fixed" | "unsupported";
export type ViewCompositionStatus = "composed" | "compromised" | "unresolved" | "nothing_to_compose";

/** What a note's position costs, as the composer counts it. Paper mm. */
export interface NotePlacementState {
  /** Its words over other text, or another leader or a dimension through its words. */
  readonly prohibited: number;
  readonly unresolvedRoutes: number;
  /** Its words closer than the clearance to other text. */
  readonly tooClose: number;
  readonly compromisedRoutes: number;
  /** Plain linework through its words. */
  readonly lineworkUnderText: number;
}

/** A note as the drawing shows it once the proposal's moves are made (or as it is, when nothing moves). */
export interface NoteDrawnState {
  /** The status of each routed leader, in leader order. */
  readonly routes: readonly LeaderRouteStatus[];
  /** Definite 5B-1 conflicts that involve the note, in words. */
  readonly definiteConflicts: readonly string[];
}

export interface NoteComposition {
  readonly itemId: string;
  readonly outcome: NoteCompositionOutcome;
  /** Why a note is fixed or unsupported, or what still stands in the way when it is unresolved. */
  readonly reason?: string;
  /** The note's point now and as proposed, in the view's model coordinates. Equal when it doesn't move. */
  readonly from: Vec2;
  readonly to: Vec2;
  /** The move on paper, mm. */
  readonly movePaperMm: Vec2;
  /** What the drawing shows now, before any move. */
  readonly before?: NotePlacementState;
  /** Estimated by the composer for the proposed position. */
  readonly after?: NotePlacementState;
  /** What the drawing shows with the proposal applied: the outcome is read from this, not from the estimate. */
  readonly drawn?: NoteDrawnState;
}

/** The drawing after the moves, read the same way as before: routes and definite 5B-1 conflicts that touch an eligible note. */
export interface CompositionCheck {
  readonly routes: Readonly<Record<LeaderRouteStatus, number>>;
  readonly definiteConflicts: number;
}

export interface ViewComposition {
  readonly viewId: string;
  /** The model revision the proposal was made on; applying checks it again. */
  readonly revision: number;
  readonly status: ViewCompositionStatus;
  /** Every text note in the view, in item-id order. */
  readonly notes: readonly NoteComposition[];
  /** Only the notes that move: what applying writes. */
  readonly moves: readonly { readonly itemId: string; readonly at: Vec2 }[];
  /** Tags, dimensions, symbols and other annotation in the view the composer never moves (they are obstacles). */
  readonly unsupported: readonly { readonly itemId: string; readonly shape: string }[];
  readonly before: CompositionCheck;
  /** The real drawing with the moves made (on a scratch copy). Equal to `before` when nothing moves. */
  readonly after: CompositionCheck;
  readonly candidatesTried: number;
  readonly options: ViewCompositionOptions;
}

export interface ViewCompositionOptions {
  /** Notes that must not move, whatever their state. */
  readonly lock?: readonly string[];
  /** Consider only these notes for moving (the rest stay as obstacles). */
  readonly only?: readonly string[];
  /** The furthest a note may move, paper mm (default 30). */
  readonly maxMoveMm?: number;
}

const ANNOTATION_SHAPES: ReadonlySet<string> = new Set(["tag", "dimension", "symbol", "callout", "keynote", "spot", "revision_cloud", "section_mark", "elevation_mark", "grid_head", "level_marker"]);

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const rv = (p: Vec2): Vec2 => ({ x: r3(p.x), y: r3(p.y) });
const ZERO: NotePlacementState = { prohibited: 0, unresolvedRoutes: 0, tooClose: 0, compromisedRoutes: 0, lineworkUnderText: 0 };
const quality = (s: NotePlacementState): number[] => [s.prohibited, s.unresolvedRoutes, s.tooClose, s.compromisedRoutes, s.lineworkUnderText];
const clean = (s: NotePlacementState): boolean => quality(s).every((n) => n === 0);

function lexLess(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

interface Placement {
  /** Its words or leaders would get in the way of annotation that was clear at the start. */
  readonly harms: boolean;
  readonly block: TextBlock;
  /** One path per routed leader, paper mm. */
  readonly paths: readonly (readonly Vec2[])[];
  readonly state: NotePlacementState;
  readonly lengthMm: number;
}

interface Eligible {
  readonly item: DrawingItem;
  readonly tips: readonly Vec2[];
  placement: Placement;
  readonly original: TextBlock;
  outcomeReason?: string;
}

const translated = (block: TextBlock, d: Vec2): TextBlock => ({ ...block, origin: { x: block.origin.x + d.x, y: block.origin.y + d.y } });

/** The rectangle a masked note paints white, on paper. */
function maskQuad(block: TextBlock): Poly | null {
  const r = block.mask ? textBlockMaskRect(block) : null;
  if (!r) return null;
  return [boxToPaper(block, { x: r.x, y: r.y }), boxToPaper(block, { x: r.x + r.width, y: r.y }), boxToPaper(block, { x: r.x + r.width, y: r.y + r.height }), boxToPaper(block, { x: r.x, y: r.y + r.height })];
}

/**
 * What a note covers on paper: its mask when it has one (a mask paints over whatever is under it, words or not), else
 * the box around each line of words (the whole box when it has none).
 */
function wordQuads(block: TextBlock): Poly[] {
  const mask = maskQuad(block);
  if (mask) return [mask];
  const quads = noteLineBoxes(block).map((t) => t.quad);
  return quads.length > 0 ? quads : [textBlockCorners(block)];
}

/** Add each masked note's painted rectangle as text, so nothing is placed or routed under it. */
function addMasks(obstacles: RouteObstacles, blocks: readonly TextBlock[]): void {
  for (const b of blocks) {
    const quad = maskQuad(b);
    if (quad) obstacles.addText({ owner: b.itemId, role: "note_text", text: "", quad, masked: true, exact: true, lum: 0 });
  }
}

/**
 * The drawn structure of a profiled view, as shapes on paper, or null without a profile. On such a view two faults are
 * as bad as words over words: a note that hides any of the structure (its lines, or the inside of a cut or filled
 * region) and a leader that crosses another. Earth regions are left out: their strokes are linework, and the ground
 * between them is clear paper.
 */
function solidsOf(model: ModelState, viewId: string, frame: ViewFrame): readonly Poly[] | null {
  const view = model.elements[viewId as keyof typeof model.elements];
  if (view?.kind !== "view" || !graphicsProfileOf(model, view)) return null;
  return structureOf(model, viewId).flatMap((i) => (i.shape === "region" ? [i.points.map((q) => modelToPaper(frame, q))] : []));
}

/**
 * The view's drawn work: its items less annotation, earth, masks and symbols. A symbol is a detail group that carries
 * words and whose filled parts are all solid ink with no outline, as an elevation datum's quarters are; its pieces say
 * nothing about where the structure is.
 */
function structureOf(model: ModelState, viewId: string): readonly DrawingItem[] {
  const items = [...(documentIndex(model).itemsByOwner.get(viewId) ?? [])].filter((i) => !i.deleted);
  const words = new Set(items.flatMap((i) => (i.shape === "text" && i.detailGroup ? [i.detailGroup] : [])));
  const inked = new Map<string, boolean>();
  for (const i of items) if (i.shape === "region" && i.detailGroup && words.has(i.detailGroup)) {
    const ink = i.fill?.pattern === "solid" && i.fill.boundary === false;
    inked.set(i.detailGroup, ink && (inked.get(i.detailGroup) ?? true));
  }
  return items.filter((i) => i.shape !== "text" && !ANNOTATION_SHAPES.has(i.shape) && i.fill?.pattern !== "earth" && !i.fill?.masking && !(i.detailGroup && inked.get(i.detailGroup)));
}

/** The view's earth regions: background, which notes and leaders may cross. */
function earthOf(model: ModelState, viewId: string): ReadonlySet<string> {
  return new Set([...(documentIndex(model).itemsByOwner.get(viewId) ?? [])].filter((i) => i.shape === "region" && i.fill?.pattern === "earth").map((i) => i.id as string));
}

/** Whether two segments cross, ends excluded: leaders may share a tip. */
function crosses(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const side = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** What a note's words cost where they are, and whether they get in the way of anything in `keep`. */
function wordsAt(block: TextBlock, itemId: string, obstacles: RouteObstacles, clearanceMm: number, keep: ReadonlySet<string>, solids: readonly Poly[] | null) {
  let prohibited = 0;
  let tooClose = 0;
  let linework = 0;
  let harms = false;
  for (const quad of wordQuads(block)) {
    // The 5B-1 analyzer's own tests, so a position counted clean here is clean there: text over text by more than
    // `MIN_OVERLAP_MM2` on the line boxes as drawn, and a line inside a box pulled in by `TEXT_CROSSING_SHRINK_MM`.
    const inner = shrinkQuad(quad, TEXT_CROSSING_SHRINK_MM) ?? quad;
    const near = boundsOf(quad, clearanceMm);
    for (const t of obstacles.textsNear(near)) {
      if (t.owner === itemId) continue;
      const overlap = clipPolygon(quad, t.quad);
      if (overlap.length >= 3 && Math.abs(area(overlap)) >= MIN_OVERLAP_MM2) prohibited++;
      else if (polyPolyNear(quad, t.quad).d < clearanceMm) tooClose++;
      else continue;
      if (t.owner && keep.has(t.owner)) harms = true;
    }
    for (const s of obstacles.segmentsNear(near)) {
      if (s.owner === itemId) continue;
      const inside = clipSegmentToPolygon(s.seg, inner);
      if (!inside || len(inside) < MIN_INSIDE_MM) continue;
      if (s.kind === "leader" || s.kind === "dimension" || solids) prohibited++;
      else linework++;
      if (s.kind !== "linework" && s.owner && keep.has(s.owner)) harms = true;
    }
    for (const solid of solids ?? []) {
      const covered = clipPolygon(solid as Poly, quad);
      if (covered.length >= 3 && Math.abs(area(covered)) >= MIN_OVERLAP_MM2) prohibited++;
    }
  }
  return { prohibited, tooClose, lineworkUnderText: linework, harms };
}

/** How many times these leader paths cross another note's. */
function leaderCrossings(paths: readonly (readonly Vec2[])[], itemId: string, obstacles: RouteObstacles): number {
  let n = 0;
  for (const path of paths) for (let k = 1; k < path.length; k++) {
    const [a, b] = [path[k - 1] as Vec2, path[k] as Vec2];
    for (const s of obstacles.segmentsNear(boundsOf([a, b]))) if (s.kind === "leader" && s.owner !== itemId && crosses(a, b, s.seg.a, s.seg.b)) n++;
  }
  return n;
}

/** Score one position of one note against everything else (already in `obstacles`). */
function placementAt(block: TextBlock, itemId: string, tips: readonly Vec2[], obstacles: RouteObstacles, clearanceMm: number, keep: ReadonlySet<string>, solids: readonly Poly[] | null): Placement {
  const words = wordsAt(block, itemId, obstacles, clearanceMm, keep, solids);
  let harms = words.harms;
  const paths: Vec2[][] = [];
  let unresolved = 0;
  let compromised = 0;
  let lengthMm = 0;
  for (const tip of tips) {
    const route = routeLeader(block, tip, obstacles, undefined, solids !== null);
    paths.push([...route.path]);
    lengthMm += route.lengthMm;
    if (route.status === "unresolved") unresolved++;
    else if (route.status === "compromised") compromised++;
    if (route.issues.some((i) => i.kind.startsWith("crosses_") && i.with !== null && i.with !== itemId && keep.has(i.with))) harms = true;
  }
  const crossed = solids ? leaderCrossings(paths, itemId, obstacles) : 0;
  return { harms, block, paths, state: { prohibited: words.prohibited + crossed, unresolvedRoutes: unresolved, tooClose: words.tooClose, compromisedRoutes: compromised, lineworkUnderText: words.lineworkUnderText }, lengthMm };
}

interface DrawnCheck extends CompositionCheck {
  /** Per eligible note: its routes and the definite conflicts that involve it, as the drawing shows them. */
  readonly perNote: ReadonlyMap<string, NoteDrawnState>;
  /** A note as this drawing shows it, measured the same way for every note. */
  readonly stateOf: (itemId: string) => NotePlacementState;
  /** Every item in a definite conflict, with the others in it. */
  readonly conflictsWith: ReadonlyMap<string, ReadonlySet<string>>;
  /** Whether a note's words get in the way of anything in `keep`, as drawn. */
  readonly harms: (itemId: string, keep: ReadonlySet<string>) => boolean;
  readonly drawn: ReturnType<typeof buildViewScene>;
  readonly routeReports: readonly LeaderRouteReport[];
}

function checkOf(model: ModelState, viewId: string, eligible: ReadonlySet<string>, ownerShape: (id: string) => string | null): DrawnCheck {
  const { value: drawn, routes: routeReports } = collectLeaderRoutes(() => buildViewScene(model, viewId));
  const { scene } = drawn;
  const seen = new Set<string>();
  const counts: Record<LeaderRouteStatus, number> = { valid: 0, compromised: 0, unresolved: 0 };
  const statuses = new Map<string, LeaderRouteStatus[]>();
  const perNote = new Map<string, { routes: LeaderRouteStatus[]; definiteConflicts: string[] }>();
  const of = (id: string) => perNote.get(id) ?? (perNote.set(id, { routes: [], definiteConflicts: [] }).get(id) as { routes: LeaderRouteStatus[]; definiteConflicts: string[] });
  for (const r of [...routeReports].sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : a.leader - b.leader))) {
    const key = `${r.itemId}#${r.leader}`;
    if (seen.has(key)) continue;
    seen.add(key);
    statuses.set(r.itemId, [...(statuses.get(r.itemId) ?? []), r.status]);
    if (!eligible.has(r.itemId)) continue;
    counts[r.status]++;
    of(r.itemId).routes.push(r.status);
  }
  const conflictsWith = new Map<string, Set<string>>();
  const definite = analyzeAnnotationConflicts(model, viewId).conflicts.filter((c) => c.classification === "definite");
  for (const c of definite) for (const id of c.itemIds) {
    const others = conflictsWith.get(id) ?? new Set<string>();
    for (const x of c.itemIds) if (x !== id) others.add(x);
    conflictsWith.set(id, others);
  }
  const conflicts = definite.filter((c) => c.itemIds.some((id) => eligible.has(id)));
  for (const c of conflicts) for (const id of c.itemIds) if (eligible.has(id)) of(id).definiteConflicts.push(`${c.type} with ${c.itemIds.filter((x) => x !== id).join(", ") || "itself"}`);
  const blocks = scene.textBlocks ?? [];
  const earth = solidsOf(model, viewId, drawn.frame) ? earthOf(model, viewId) : null;
  const obstacles = obstaclesFromScene(scene.primitives, blocks, ownerShape, (i) => earth?.has(scene.primitives[i]?.noteId ?? "") === true);
  addMasks(obstacles, blocks);
  const wordsOf = (id: string, keep: ReadonlySet<string>) => blocks.filter((b) => b.itemId === id).map((b) => wordsAt(b, id, obstacles, COMPOSE_CLEARANCE_MM, keep, solidsOf(model, viewId, drawn.frame)));
  const stateOf = (id: string): NotePlacementState => {
    const words = wordsOf(id, new Set());
    const sum = (f: (w: (typeof words)[number]) => number) => words.reduce((n, w) => n + f(w), 0);
    const routed = statuses.get(id) ?? [];
    return { prohibited: sum((w) => w.prohibited), unresolvedRoutes: routed.filter((r) => r === "unresolved").length, tooClose: sum((w) => w.tooClose), compromisedRoutes: routed.filter((r) => r === "compromised").length, lineworkUnderText: sum((w) => w.lineworkUnderText) };
  };
  const harms = (id: string, keep: ReadonlySet<string>) => wordsOf(id, keep).some((w) => w.harms);
  return { routes: counts, definiteConflicts: conflicts.length, perNote, stateOf, conflictsWith, harms, drawn, routeReports };
}

/**
 * The moved notes to blame for disturbing something; empty when nothing was. Two things are disturbed: a note that was
 * clear and no longer is, and any annotation that stayed put, was in no definite conflict, and now is, or has more words
 * covered or more blocked leaders than it did. When the drawing doesn't say which move did it, every move is blamed.
 */
function disturbers(before: DrawnCheck, after: DrawnCheck, clearNotes: ReadonlySet<string>, annotations: ReadonlySet<string>, keep: ReadonlySet<string>, moved: ReadonlySet<string>): Set<string> {
  const blame = new Set<string>();
  for (const id of annotations) {
    if (moved.has(id) || before.conflictsWith.has(id)) continue;
    const hit = after.conflictsWith.get(id);
    const was = before.stateOf(id);
    const is = after.stateOf(id);
    const worse = is.prohibited > was.prohibited || is.unresolvedRoutes > was.unresolvedRoutes || (clearNotes.has(id) && !clean(is));
    if (!hit && !worse) continue;
    const named = [...(hit ?? [])].filter((x) => moved.has(x));
    for (const x of named.length > 0 ? named : moved) blame.add(x);
  }
  for (const id of moved) if (after.harms(id, keep)) blame.add(id);
  return blame;
}

/** Whether the drawing after is better than before: fewer definite conflicts, then fewer unresolved, then fewer compromised routes. */
const better = (after: CompositionCheck, before: CompositionCheck): boolean =>
  lexLess([after.definiteConflicts, after.routes.unresolved, after.routes.compromised], [before.definiteConflicts, before.routes.unresolved, before.routes.compromised]);

/**
 * Propose positions for a view's eligible notes. Read-only: the model is not changed. Throws for a view that doesn't
 * exist or can't hold routed notes (a sheet, a 3D view).
 */
export function composeViewAnnotations(model: ModelState, viewId: string, options: ViewCompositionOptions = {}): ViewComposition {
  const view = model.elements[viewId];
  if (!view || view.kind !== "view" || view.deleted) throw new Error(`View ${viewId} does not exist.`);
  if (view.viewType === "three_d") throw new Error("Notes are composed on a plan, section, elevation or detail, not a 3D view.");
  const maxMove = options.maxMoveMm ?? COMPOSE_MAX_MOVE_MM;
  if (!(maxMove > 0)) throw new Error("maxMoveMm must be more than 0.");
  const lock = new Set(options.lock ?? []);
  const only = options.only ? new Set(options.only) : null;
  const clearance = COMPOSE_CLEARANCE_MM;

  const shapes = new Map<string, string>();
  const ownerShape = (id: string): string | null => {
    if (!shapes.has(id)) {
      const el = model.elements[id];
      shapes.set(id, el?.kind === "drawing_item" ? el.shape : "");
    }
    return shapes.get(id) || null;
  };
  // The drawing as it is, read once: what is clear in it now is what has to stay clear.
  const items = [...(documentIndex(model).itemsByOwner.get(viewId) ?? [])].filter((i) => !i.deleted).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const eligibleIds = new Set<string>();
  for (const item of items) {
    const leaders = item.shape === "text" && item.note ? leadersOf(item.note) : [];
    if (leaders.length > 0 && leaders.every((l) => l.route === "auto") && !lock.has(item.id) && (!only || only.has(item.id))) eligibleIds.add(item.id);
  }
  const now = checkOf(model, viewId, eligibleIds, ownerShape);
  const { drawn, routeReports: routes } = now;
  const { scene, frame } = drawn;
  const solids = solidsOf(model, viewId, frame);
  const blocks = new Map((scene.textBlocks ?? []).map((b) => [b.itemId, b] as const));
  const tipsOf = new Map<string, Map<number, LeaderRouteReport>>();
  for (const r of routes) {
    const m = tipsOf.get(r.itemId) ?? new Map<number, LeaderRouteReport>();
    if (!m.has(r.leader)) m.set(r.leader, r);
    tipsOf.set(r.itemId, m);
  }

  const notes: NoteComposition[] = [];
  const fixedNotes = new Map<string, NoteComposition>();
  const eligible: Eligible[] = [];
  const unsupported: { itemId: string; shape: string }[] = [];
  for (const item of items) {
    if (item.shape !== "text") {
      if (ANNOTATION_SHAPES.has(item.shape)) unsupported.push({ itemId: item.id, shape: item.shape });
      continue;
    }
    const at = item.points[0] ?? { x: 0, y: 0 };
    const fixed = (outcome: "fixed" | "unsupported", reason: string) => fixedNotes.set(item.id, { itemId: item.id, outcome, reason, from: at, to: at, movePaperMm: { x: 0, y: 0 } });
    const leaders = item.note ? leadersOf(item.note) : [];
    if (leaders.length === 0) fixed("fixed", "no leader");
    else if (leaders.some((l) => l.route !== "auto")) fixed("fixed", "leader placed by hand");
    else if (lock.has(item.id)) fixed("fixed", "locked");
    else if (only && !only.has(item.id)) fixed("fixed", "not selected");
    else {
      const block = blocks.get(item.id);
      const reports = tipsOf.get(item.id);
      if (!block || !reports || leaders.some((_, i) => !reports.has(i))) fixed("unsupported", "not drawn in this view");
      else eligible.push({ item, tips: leaders.map((_, i) => (reports.get(i) as LeaderRouteReport).tip), original: block, placement: { block, paths: leaders.map((_, i) => (reports.get(i) as LeaderRouteReport).path), state: ZERO, lengthMm: 0, harms: false } });
    }
  }

  // A note that isn't drawn in the view can't be composed.
  for (const id of [...eligibleIds]) if (!eligible.some((e) => e.item.id === id)) eligibleIds.delete(id);
  const clearNotes = new Set(items.filter((i) => i.shape === "text" && blocks.has(i.id) && clean(now.stateOf(i.id)) && !now.conflictsWith.has(i.id)).map((i) => i.id));
  const annotations = new Set(items.filter((i) => i.shape === "text" || ANNOTATION_SHAPES.has(i.shape)).map((i) => i.id));
  // What a position must not get in the way of: clear notes, and whatever can't move and is in no definite conflict.
  // A profiled view's notes are placed together, so a clear one moves with the rest rather than holding its spot.
  const keep: ReadonlySet<string> = new Set([...(solids ? [] : clearNotes), ...[...annotations].filter((id) => !eligibleIds.has(id) && !now.conflictsWith.has(id))]);
  const earth = solids ? earthOf(model, viewId) : null;
  const skipPrim = scene.primitives.map((p) => p.noteId !== undefined && (eligibleIds.has(p.noteId) || earth?.has(p.noteId) === true));
  const fixedBlocks = (scene.textBlocks ?? []).filter((b) => !eligibleIds.has(b.itemId));
  /** Everything but `skip`: the fixed drawing, the other eligible notes where they are now, and any `extra` placements. */
  const obstaclesExcept = (skip: ReadonlySet<string>, extra: readonly { readonly id: string; readonly placement: Placement }[] = []): RouteObstacles => {
    const others = [...eligible.filter((e) => !skip.has(e.item.id)).map((e) => ({ id: e.item.id, placement: e.placement })), ...extra];
    const blocksNow = [...fixedBlocks, ...others.map((o) => o.placement.block)];
    const obstacles = obstaclesFromScene(scene.primitives, blocksNow, ownerShape, (i) => skipPrim[i] === true);
    addMasks(obstacles, blocksNow);
    for (const o of others) for (const path of o.placement.paths) for (let k = 1; k < path.length; k++) obstacles.addSegment({ seg: { a: path[k - 1] as Vec2, b: path[k] as Vec2 }, kind: "leader", owner: o.id });
    return obstacles;
  };
  const obstaclesFor = (self: string): RouteObstacles => obstaclesExcept(new Set([self]));

  // The view's window on paper: a moved box stays wholly inside it.
  const win = { x0: frame.center.x - frame.size.x / 2 + WINDOW_MARGIN_MM, y0: frame.center.y - frame.size.y / 2 + WINDOW_MARGIN_MM, x1: frame.center.x + frame.size.x / 2 - WINDOW_MARGIN_MM, y1: frame.center.y + frame.size.y / 2 - WINDOW_MARGIN_MM };
  const inWindow = (block: TextBlock): boolean => {
    // Short text can leave much of the box empty, and a mask can extend past its edges.
    const b = boundsOf([...textBlockCorners(block), ...wordQuads(block).flat()]);
    return b.x0 >= win.x0 && b.y0 >= win.y0 && b.x1 <= win.x1 && b.y1 <= win.y1;
  };

  /**
   * A profiled view's notes are laid out together, as on a hand-arranged detail. Each goes to the side of the structure
   * its tip is on, and a side's notes stack in the order of their tips, so leaders don't cross. A leader has to be long
   * enough to read. No note hides the structure or a drawn line. Within that, each note stays level with its target.
   */
  const laidOut = new Set<string>();
  const stackBySide = (moving: readonly Eligible[]): void => {
    // Members drawn as lines are structure too, not only the filled regions.
    const shapes = structureOf(model, viewId).map((i) => i.points.map((q) => modelToPaper(frame, q))).filter((s) => s.length > 0);
    if (shapes.length === 0 || moving.length === 0) return;
    // Sides are read from the cut work. Columns may stand off it, or off everything drawn where lines reach past it.
    const whole = boundsOf(shapes.flat());
    const body = solids && solids.length > 0 ? boundsOf(solids.flat()) : whole;
    const frames = [body, whole].filter((b, i, all) => all.findIndex((c) => Math.abs(c.x0 - b.x0) < 0.5 && Math.abs(c.x1 - b.x1) < 0.5) === i);
    const middle = (body.x0 + body.x1) / 2;
    const spans = shapes.map((s) => boundsOf(s));
    /** How far the drawn work reaches, on one side, across a band of the sheet's height. */
    const edgeAt = (left: boolean, y0: number, y1: number): number | null => {
      const near = spans.filter((b) => b.y1 >= y0 && b.y0 <= y1);
      return near.length === 0 ? null : left ? Math.min(...near.map((b) => b.x0)) : Math.max(...near.map((b) => b.x1));
    };
    // A note with several targets reads from their middle.
    const tipOf = (e: Eligible): Vec2 => ({ x: e.tips.reduce((n, t) => n + t.x, 0) / e.tips.length, y: e.tips.reduce((n, t) => n + t.y, 0) / e.tips.length });
    const byId = (a: Eligible, b: Eligible) => (a.item.id < b.item.id ? -1 : 1);
    const band = (e: Eligible) => Math.round(tipOf(e).y / LEVEL_BAND_MM);
    /** How far a target is in from its own side. */
    const depth = (e: Eligible) => (tipOf(e).x < middle ? tipOf(e).x - body.x0 : body.x1 - tipOf(e).x);
    /** Top to bottom by target. Targets about level read either way round, depending on which side of them the notes stand. */
    const orders = (set: readonly Eligible[]): readonly (readonly Eligible[])[] => [
      [...set].sort((a, b) => tipOf(a).y - tipOf(b).y || byId(a, b)),
      [...set].sort((a, b) => band(a) - band(b) || depth(b) - depth(a) || byId(a, b)),
      [...set].sort((a, b) => band(a) - band(b) || depth(a) - depth(b) || byId(a, b)),
    ];
    type Layout = {
      readonly placed: readonly { readonly id: string; readonly placement: Placement }[];
      readonly score: readonly number[];
      /** The lowest words placed so far on each side. */
      readonly bottom: { readonly left: number; readonly right: number };
    };
    const byScore = (a: Layout, b: Layout) => (lexLess(a.score as number[], b.score as number[]) ? -1 : lexLess(b.score as number[], a.score as number[]) ? 1 : 0);
    /** One layout with both columns `out` mm off the drawing. `close` also lets a note stand beside the work at its own height. */
    const columns = (order: readonly Eligible[], frame: (typeof frames)[number], out: number, close: boolean): Layout => {
      const all = new Set(order.map((e) => e.item.id));
      let kept: Layout[] = [{ placed: [], score: [0, 0, 0, 0, 0], bottom: { left: -Infinity, right: -Infinity } }];
      for (const e of order) {
        const tip = tipOf(e);
        const natural = tip.x < middle;
        // A target near the middle, or targets on both sides of it, leave either column as good as the other.
        const either = Math.abs(tip.x - middle) < (body.x1 - body.x0) * EITHER_SIDE || (e.tips.some((t) => t.x < middle) && e.tips.some((t) => t.x >= middle));
        const straddles = e.tips.some((t) => t.x < middle) && e.tips.some((t) => t.x >= middle);
        const words = boundsOf(wordQuads(e.original).flat());
        const lineH = (words.y1 - words.y0) / Math.max(1, wordQuads(e.original).length);
        const next: Layout[] = [];
        for (const layout of kept) {
          const obstacles = obstaclesExcept(all, layout.placed);
          let fitted = 0;
          /** Places found whose leader also reads properly. */
          let readable = 0;
          const offer = (off: Vec2, side: "left" | "right" | null, extraMm: number) => {
            if (options.maxMoveMm !== undefined && Math.hypot(off.x, off.y) > maxMove) return;
            const block = translated(e.original, off);
            if (!inWindow(block)) return;
            tried++;
            // Words that cover something rule the position out before any leader is routed, which is the slow part.
            const at = wordsAt(block, e.item.id, obstacles, clearance, keep, solids);
            if (at.harms || at.prohibited > 0) return;
            const p = placementAt(block, e.item.id, e.tips, obstacles, clearance, keep, solids);
            // Only clear positions: a note with none is left for the nudge below.
            if (p.harms || p.state.prohibited > 0 || p.state.unresolvedRoutes > 0) return;
            fitted++;
            // Too short to read, or running back under the note's own words, where its mask paints it out.
            const own = maskQuad(block);
            const hidden = own !== null && p.paths.some((path) => path.slice(1).reduce((mm, b, i) => { const inside = clipSegmentToPolygon({ a: path[i] as Vec2, b }, own); return mm + (inside ? len(inside) : 0); }, 0) > OWN_MASK_MM);
            const stubby = p.paths.some((path) => { const [a, b] = path.slice(-2) as [Vec2, Vec2]; return Math.hypot(b.x - a.x, b.y - a.y) < MIN_LEG_MM; });
            const short = p.lengthMm < MIN_LEADER_MM * p.paths.length || stubby || hidden || !p.paths.every(hasBend) ? 1 : 0;
            // One bend rather than a zigzag.
            const zigzag = p.paths.some((path) => path.length > 3) ? 1 : 0;
            if (short + zigzag === 0) readable++;
            // A leader passing close by a line is worth some length to avoid, not any amount of it.
            const tight = p.state.compromisedRoutes * TIGHT_ROUTE_COST_MM;
            const cost = [p.state.prohibited + short + zigzag, p.state.unresolvedRoutes, p.state.tooClose, p.state.lineworkUnderText, Math.round((p.lengthMm / p.paths.length + extraMm + tight) / LENGTH_STEP_MM)];
            next.push({
              placed: [...layout.placed, { id: e.item.id, placement: p }],
              score: layout.score.map((n, i) => n + (cost[i] ?? 0)),
              bottom: side === null ? layout.bottom : { ...layout.bottom, [side]: words.y1 + off.y },
            });
          };
          const onSide = (left: boolean) => {
            const side = left ? "left" : "right";
            // Nearest level with the target first, and no further once enough clear places are found.
            const enough = readable + FITS_PER_SIDE;
            for (let n = 0; n <= STACK_LINES * 2 && readable < enough; n++) {
              const k = n % 2 === 0 ? n / 2 : -(n + 1) / 2;
              const y = r3(tip.y - (words.y0 + lineH / 2) + k * lineH);
              const top = words.y0 + y;
              if (top < layout.bottom[side] + STACK_GAP_MM) continue;
              const place = (x0: number, extraMm: number) => offer({ x: r3(left ? x0 - out - words.x1 : x0 + out - words.x0), y }, side, Math.abs(k * lineH) + extraMm);
              place(left ? frame.x0 : frame.x1, left === natural || straddles ? 0 : OTHER_SIDE_COST_MM);
              const local = close ? edgeAt(left, top, words.y1 + y) : null;
              if (local !== null) place(local, INSIDE_COST_MM);
            }
          };
          onSide(natural);
          // The far column sends a leader across the work: only for a target near the middle, or as the last resort.
          if (straddles || ((either || close) && fitted === 0)) onSide(!natural);
          // Targets either side of the middle can also be served from above or below, one leader falling to each.
          if (straddles) for (const up of [true, false]) offer({ x: r3(middle - (words.x0 + words.x1) / 2), y: r3(up ? body.y0 - out - words.y1 : body.y1 + out - words.y0) }, null, 0);
          // Nowhere to put it: it stays as drawn, and the others are still laid out.
          if (fitted === 0) next.push({ ...layout, score: layout.score.map((n, i) => (i === 0 ? n + 1 : n)) });
        }
        kept = next.sort(byScore).slice(0, STACK_KEPT);
      }
      return kept[0] as Layout;
    };
    // Columns that line up, at whichever distance reads best; close in only when no aligned layout holds every note.
    // Each widening of the search runs only while a note is still without a place, and none multiplies another.
    const rank = (a: Layout, b: Layout) => b.placed.length - a.placed.length || byScore(a, b);
    const search = (set: readonly Eligible[]): Layout => {
      const [first, ...others] = orders(set) as [readonly Eligible[], ...(readonly Eligible[])[]];
      let found = frames.flatMap((f) => STACK_OUT_MM.map((out) => columns(first, f, out, false))).sort(rank)[0] as Layout;
      if (found.placed.length < set.length) found = [found, ...others.flatMap((order) => frames.map((f) => columns(order, f, STACK_OUT_MM[1], false)))].sort(rank)[0] as Layout;
      if (found.placed.length < set.length) found = [found, ...STACK_OUT_MM.map((out) => columns(first, body, out, true))].sort(rank)[0] as Layout;
      return found;
    };
    let chosen = search(moving);
    // A note with no clear place stays where it is, an obstacle now, and the others are laid out once more around it.
    if (chosen.placed.length > 0 && chosen.placed.length < moving.length) {
      const placed = new Set(chosen.placed.map((x) => x.id));
      chosen = search(moving.filter((e) => placed.has(e.item.id)));
    }
    for (const { id, placement } of chosen.placed) {
      const e = moving.find((m) => m.item.id === id);
      if (e) {
        e.placement = placement;
        laidOut.add(id);
      }
    }
  };

  const asDrawn = new Map(eligible.map((e) => [e.item.id, e.placement] as const));
  const beforeState = new Map(eligible.map((e) => [e.item.id, now.stateOf(e.item.id)] as const));
  /** Notes left where they are because moving them disturbed something clear. */
  const held = new Set<string>();
  const moves: { itemId: string; at: Vec2 }[] = [];
  const proposed = new Map<string, { to: Vec2; move: Vec2 }>();
  const before: DrawnCheck = now;
  let after = before;
  let rejected: "no_better" | "disturbs" | null = null;
  let tried = 0;

  for (let round = 0; ; round++) {
    moves.length = 0;
    proposed.clear();
    after = before;
    /** Where a note stays put: clear at the start, or held back. */
    const stays = (e: Eligible) => keep.has(e.item.id) || held.has(e.item.id);

    // Current state of every eligible note that may move, against the others where they are (a note that stays put keeps
    // the leaders the drawing shows).
    for (const e of eligible) e.placement = asDrawn.get(e.item.id) as Placement;
    for (const e of eligible) e.placement = stays(e) ? { ...e.placement, state: beforeState.get(e.item.id) ?? ZERO } : placementAt(e.placement.block, e.item.id, e.tips, obstaclesFor(e.item.id), clearance, keep, solids);

    laidOut.clear();
    if (solids) stackBySide(eligible.filter((e) => !stays(e)));

    for (let pass = 0; pass < PASSES; pass++) for (const e of eligible) {
      if (stays(e) || laidOut.has(e.item.id)) continue;
      const obstacles = obstaclesFor(e.item.id);
      const current = placementAt(e.placement.block, e.item.id, e.tips, obstacles, clearance, keep, solids);
      e.placement = current;
      if (clean(current.state)) continue;
      const offsets: Vec2[] = [];
      for (const d of RING_MM) for (const u of DIRECTIONS) offsets.push({ x: (u.x * d) / Math.hypot(u.x, u.y), y: (u.y * d) / Math.hypot(u.x, u.y) });
      const b0 = boundsOf(wordQuads(e.original).flat());
      for (const tip of e.tips.slice(0, 1)) {
        for (const g of TIP_GAP_MM) for (const u of DIRECTIONS) {
          // Put the box's corner nearest the tip `g` mm from it, on the side `u` points to.
          const cx = u.x > 0 ? tip.x + g : u.x < 0 ? tip.x - g - (b0.x1 - b0.x0) : tip.x - (b0.x1 - b0.x0) / 2;
          const cy = u.y > 0 ? tip.y + g : u.y < 0 ? tip.y - g - (b0.y1 - b0.y0) : tip.y - (b0.y1 - b0.y0) / 2;
          offsets.push({ x: cx - b0.x0, y: cy - b0.y0 });
        }
      }
      // Level with the first tip, so the leader runs short and the notes read in the order of what they point at:
      // the box's middle on the tip's height, where it stands across, then nudged by a line either way.
      const tip0 = e.tips[0];
      if (tip0) {
        const lineH = (b0.y1 - b0.y0) / Math.max(1, wordQuads(e.original).length);
        for (const k of [0, -1, 1, -2, 2]) offsets.push({ x: 0, y: tip0.y - (b0.y0 + b0.y1) / 2 + k * lineH });
      }
      const start = { x: e.placement.block.origin.x - e.original.origin.x, y: e.placement.block.origin.y - e.original.origin.y };
      let best: { placement: Placement; score: number[] } | null = null;
      offsets.forEach((off, index) => {
        const total = { x: r3(off.x), y: r3(off.y) };
        const moveMm = Math.hypot(total.x, total.y);
        if (moveMm > maxMove || (Math.abs(total.x - start.x) < 1e-9 && Math.abs(total.y - start.y) < 1e-9)) return;
        const block = translated(e.original, total);
        if (!inWindow(block)) return;
        tried++;
        const p = placementAt(block, e.item.id, e.tips, obstacles, clearance, keep, solids);
        if (p.harms) return;
        const score = [...quality(p.state), Math.round(moveMm / MOVE_STEP_MM), Math.round(p.lengthMm / LENGTH_STEP_MM), index];
        if (!best || lexLess(score, best.score)) best = { placement: p, score };
      });
      const chosen = best as { placement: Placement; score: number[] } | null;
      if (chosen && lexLess(quality(chosen.placement.state), quality(current.state))) e.placement = chosen.placement;
      if (clean(e.placement.state)) continue;
      // Still in trouble: try trading places with a nearby eligible note (crossed leaders usually mean two notes sit in
      // the other's order). Taken only if the pair together is strictly better, and neither moves further than allowed.
      const partners = eligible
        .filter((f) => f !== e && !stays(f))
        .map((f) => ({ f, d: Math.hypot(f.placement.block.origin.x - e.placement.block.origin.x, f.placement.block.origin.y - e.placement.block.origin.y) }))
        .filter((x) => x.d <= SWAP_REACH_MM)
        .sort((a, b) => a.d - b.d || (a.f.item.id < b.f.item.id ? -1 : 1))
        .slice(0, SWAP_PARTNERS);
      for (const { f } of partners) {
        const pair = new Set([e.item.id, f.item.id]);
        const eNow = e.placement;
        const fNow = placementAt(f.placement.block, f.item.id, f.tips, obstaclesFor(f.item.id), clearance, keep, solids);
        if (clean(fNow.state)) continue;
        const toE = { x: f.placement.block.origin.x - e.original.origin.x, y: f.placement.block.origin.y - e.original.origin.y };
        const toF = { x: e.placement.block.origin.x - f.original.origin.x, y: e.placement.block.origin.y - f.original.origin.y };
        if (Math.hypot(toE.x, toE.y) > maxMove || Math.hypot(toF.x, toF.y) > maxMove) continue;
        const eBlock = translated(e.original, { x: r3(toE.x), y: r3(toE.y) });
        const fBlock = translated(f.original, { x: r3(toF.x), y: r3(toF.y) });
        if (!inWindow(eBlock) || !inWindow(fBlock)) continue;
        tried += 1;
        const fFirst = placementAt(fBlock, f.item.id, f.tips, obstaclesExcept(pair), clearance, keep, solids);
        const eSwap = placementAt(eBlock, e.item.id, e.tips, obstaclesExcept(pair, [{ id: f.item.id, placement: fFirst }]), clearance, keep, solids);
        const fSwap = placementAt(fBlock, f.item.id, f.tips, obstaclesExcept(pair, [{ id: e.item.id, placement: eSwap }]), clearance, keep, solids);
        const sum = (a: NotePlacementState, b: NotePlacementState) => quality(a).map((n, i) => n + (quality(b)[i] ?? 0));
        if (!eSwap.harms && !fSwap.harms && lexLess(sum(eSwap.state, fSwap.state), sum(eNow.state, fNow.state))) {
          e.placement = eSwap;
          f.placement = fSwap;
          break;
        }
      }
    }

    // Check on the real drawing: make the moves on a scratch copy and draw the view again.
    for (const e of eligible) {
      const d = { x: e.placement.block.origin.x - e.original.origin.x, y: e.placement.block.origin.y - e.original.origin.y };
      if (Math.abs(d.x) < 1e-9 && Math.abs(d.y) < 1e-9) continue;
      const from = e.item.points[0] ?? { x: 0, y: 0 };
      const m0 = paperToModel(frame, e.original.origin);
      const m1 = paperToModel(frame, e.placement.block.origin);
      const to = rv({ x: from.x + (m1.x - m0.x), y: from.y + (m1.y - m0.y) });
      moves.push({ itemId: e.item.id, at: to });
      proposed.set(e.item.id, { to, move: rv(d) });
    }
    if (moves.length === 0) break;
    let scratch = model;
    for (const m of moves) {
      // A scratch copy that is never saved or sent: no peer will read it, so the older-peer gates don't apply here.
      // Applying the proposal goes through `move_text_note` for real, under the session's own policy.
      const out = withUpgradePolicy(() => true, () => executeCommand(scratch, { type: "move_text_note", itemId: m.itemId, at: m.at }));
      if (!out.ok) throw new Error(`Composition could not try moving ${m.itemId}: ${out.error.message}`);
      scratch = out.model;
    }
    after = checkOf(scratch, viewId, eligibleIds, ownerShape);
    const blame = disturbers(before, after, clearNotes, annotations, keep, new Set(proposed.keys()));
    if (blame.size > 0 && round < HOLD_ROUNDS) {
      for (const id of blame) held.add(id);
      continue;
    }
    // The estimate is checked against the drawing: if the real result disturbs something clear, or is no better, propose
    // nothing.
    // Profiled: the layout is better or no worse on everything it can get wrong, taken together: hidden structure and
    // crossed leaders, definite conflicts and leaders with no way through. It may then only tidy what was already clear.
    const faults = (check: DrawnCheck) => [...eligibleIds].reduce((n, id) => n + check.stateOf(id).prohibited, 0) + check.definiteConflicts + check.routes.unresolved;
    rejected = blame.size > 0 ? "disturbs" : (solids ? faults(after) <= faults(now) : better(after, before)) ? null : "no_better";
    break;
  }
  if (rejected) {
    after = before;
    moves.length = 0;
    proposed.clear();
    for (const e of eligible) e.placement = { ...e.placement, block: e.original };
  }

  for (const item of items) {
    if (item.shape !== "text") continue;
    const f = fixedNotes.get(item.id);
    if (f) {
      notes.push(blocks.has(item.id) ? { ...f, before: now.stateOf(item.id) } : f);
      continue;
    }
    const e = eligible.find((x) => x.item.id === item.id) as Eligible;
    const from = item.points[0] ?? { x: 0, y: 0 };
    const p = proposed.get(item.id);
    const b = beforeState.get(item.id) ?? ZERO;
    const a = rejected ? b : e.placement.state;
    const drawnState: NoteDrawnState = after.perNote.get(item.id) ?? { routes: [], definiteConflicts: [] };
    // The worse of the drawing and the estimate: the 5B-1 analysis doesn't see what a mask paints over; the estimate does.
    const blocked = drawnState.definiteConflicts.length > 0 || drawnState.routes.includes("unresolved") || a.prohibited > 0;
    const outcome: NoteCompositionOutcome = blocked ? "unresolved" : drawnState.routes.includes("compromised") || a.tooClose > 0 || a.lineworkUnderText > 0 ? "compromise" : p ? "moved" : "kept";
    const reason =
      outcome === "unresolved"
        ? [...drawnState.definiteConflicts, ...(drawnState.routes.includes("unresolved") ? ["a leader can't get past text, a leader or a dimension"] : []), ...(a.prohibited > 0 && drawnState.definiteConflicts.length === 0 ? ["its words or mask still cover other text, or a leader or dimension runs through them"] : [])].join("; ") + (rejected === "no_better" ? " (the drawn result of the moves was no better, so none is proposed)" : rejected === "disturbs" || held.has(item.id) ? " (the moves tried would disturb annotation that was clear, so it was left)" : "")
        : outcome === "compromise"
          ? [drawnState.routes.includes("compromised") ? "a leader runs closer than 1 mm to something" : "", a.tooClose > 0 ? "its words are closer than 1 mm to other text" : "", a.lineworkUnderText > 0 ? "linework runs through its words" : ""].filter(Boolean).join("; ")
          : undefined;
    notes.push({ itemId: item.id, outcome, ...(reason ? { reason } : {}), from, to: p ? p.to : from, movePaperMm: p ? p.move : { x: 0, y: 0 }, before: b, after: a, drawn: drawnState });
  }

  const eligibleNotes = notes.filter((n) => eligibleIds.has(n.itemId));
  const status: ViewCompositionStatus =
    eligibleNotes.length === 0 ? "nothing_to_compose" : rejected === "disturbs" || eligibleNotes.some((n) => n.outcome === "unresolved") ? "unresolved" : eligibleNotes.some((n) => n.outcome === "compromise") ? "compromised" : "composed";
  return {
    viewId,
    revision: model.revision,
    status,
    notes,
    moves,
    unsupported,
    before: { routes: before.routes, definiteConflicts: before.definiteConflicts },
    after: { routes: after.routes, definiteConflicts: after.definiteConflicts },
    candidatesTried: tried,
    options: { ...(options.lock ? { lock: [...options.lock].sort() } : {}), ...(options.only ? { only: [...options.only].sort() } : {}), ...(options.maxMoveMm !== undefined ? { maxMoveMm: options.maxMoveMm } : {}) },
  };
}
