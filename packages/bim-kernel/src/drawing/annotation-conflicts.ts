import { leadersOf, noteHasRefs, resolveReference } from "../annotation/anchor-resolution";
import { unitSystemOf } from "../display-units";
import { DEFAULT_DETAIL_SCALE, type DrawingItem } from "../documents";
import { documentIndex } from "../commands/views";
import { viewCrop } from "../crop";
import { drawDetailItem } from "../annotation/detailing";
import { organizationOf } from "../organization/model";
import { choosesNoFill, setsAppearance } from "./graphic-style-items";
import { tagItemBox } from "../annotation/annotations";
import { hiddenById } from "../categories/element";
import type { ModelState, Vec2 } from "../types";
import { fillGrey, TONE_GREY, type Primitive } from "./sheet";
import { buildViewScene } from "./views";
import { graphicsProfileOf } from "./graphics-profile";
import {
  area, boundsMeet, boundsOf, centerOf, clipPolygon, clipSegmentToPolygon, cross, greyLuminance, hexLuminance, intersect, len, noteLineBoxes,
  onSegment, pointInPolygon, polyPolyNear, primitiveTextBox, segPolyNear, segSegNear, shrinkQuad, sub, SegGrid,
  type Bounds, type Near, type Poly, type Seg, type TextBox,
} from "./annotation-geometry";

/**
 * Read-only annotation conflict analysis for a drawing view.
 *
 * It reports where annotation graphics collide: leader against leader, leader against text, text against text, text
 * against linework, and annotation against a dimension. It reads the view's own scene (the geometry that prints), changes
 * nothing, moves nothing and corrects nothing. It is trade-neutral: no rule names a discipline, a detail or a layout.
 *
 * Contract, for the tools that consume it (anchors, routing, placement, avoidance):
 * - Everything is in paper millimetres, with the view's scale and, when the view is unrotated, model coordinates.
 * - A conflict names the items involved (`itemId`), each one's role, where it is, how bad it is, whether the result is
 *   exact or approximate and why, and how the linework was attributed.
 * - Intentional relationships are not conflicts: a leader touching its own note, leaders that end at one shared point,
 *   a leader's own arrowhead, linework hidden by a text mask. They are counted in `excluded` so nothing is silent.
 * - A class that cannot be detected reliably is listed under `unsupported`, never guessed.
 *
 * Coverage. The default (`standard`) is Phase 5A's: leader/leader, leader/text, text/text, text/linework and annotation
 * against dimension lines. `extended` adds leader/geometry, annotation/symbol-and-tag, annotation/filled-region and
 * dimension/dimension, and measures dimension and free text with the font metrics the writers use. `clearance` adds
 * minimum-separation findings in paper mm. Both are opt-in; without them the output is what 5A produced.
 *
 * Every finding carries a `classification` so a consumer need not guess whether it is a defect:
 * - `definite`: a graphical conflict (text through text, a leader through unmasked text, two dimension lines on each other).
 * - `potential`: a readability risk that is sometimes deliberate (a leader across an outline, text too close to a line).
 * - `uncertain`: attribution is ambiguous or missing, so intent cannot be judged. Never promoted to definite.
 * - `permitted` and `intentional` (a leader ending on its target; a leader over hatch; text over a light fill) are counted
 *   in `excluded` and returned only with `includePermitted`.
 */

export type AnnotationConflictType =
  | "leader_leader"
  | "leader_text"
  | "text_text"
  | "text_linework"
  | "annotation_dimension"
  | "leader_geometry"
  | "annotation_symbol"
  | "annotation_region"
  | "dimension_dimension";

export type ConflictClassification = "definite" | "potential" | "uncertain" | "permitted" | "intentional";

const CONFLICT_TYPES: readonly AnnotationConflictType[] = ["leader_leader", "leader_text", "text_text", "text_linework", "annotation_dimension", "leader_geometry", "annotation_symbol", "annotation_region", "dimension_dimension"];

/** The classes a minimum clearance can be set for (paper mm). */
export type ClearanceClass = "leader_leader" | "leader_text" | "text_text" | "text_linework" | "annotation_dimension" | "annotation_symbol" | "dimension_dimension";

export interface AnnotationClearanceRules {
  /** Minimum separation in paper mm for every class without its own rule. Absent or 0: no check. */
  readonly defaultMm?: number;
  /** Per-class minimum separation in paper mm. */
  readonly rules?: Partial<Record<ClearanceClass, number>>;
}

/** What an involved piece of the drawing is. */
export type AnnotationPartRole = "leader" | "arrowhead" | "note_text" | "dimension_line" | "dimension_text" | "free_text" | "linework" | "hatch" | "symbol" | "tag" | "fill";

export type AnnotationSeverity = "error" | "warning" | "info";

export interface AnnotationConflictPart {
  /** The drawing item, or null when the scene does not say which item drew it (see `attribution`). */
  readonly itemId: string | null;
  readonly role: AnnotationPartRole;
  /** The text involved, when there is one. */
  readonly text?: string;
  /**
   * `item`: the owner is recorded in the scene. `matched`: re-drawn from the item and matched exactly. `inferred`: lies
   * inside the item's region. `ambiguous`: more than one item could have drawn it (`itemId` is null, see `candidates`).
   * `none`: not attributable.
   */
  readonly attribution: "item" | "matched" | "inferred" | "ambiguous" | "none";
  /** Every item that could own this part, sorted, when `attribution` is `ambiguous`. */
  readonly candidates?: readonly string[];
  /** The pen of the linework involved, when it is linework. */
  readonly pen?: string;
}

export interface AnnotationConflictLocation {
  /** A point, a segment or a polygon, in paper mm. */
  readonly kind: "point" | "segment" | "polygon";
  readonly paperMm: readonly Vec2[];
  /** The same in the view's model mm; absent when the view is turned. */
  readonly modelMm?: readonly Vec2[];
}

export interface AnnotationConflict {
  /** Stable for the same drawing: type, the two parts' items and a running number. */
  readonly id: string;
  readonly type: AnnotationConflictType;
  /** The finer kind: `crossing`, `overlap`, `touch`, `inside` or `overlaps_text`. */
  readonly kind: string;
  readonly viewId: string;
  readonly sheetId?: string;
  readonly a: AnnotationConflictPart;
  readonly b: AnnotationConflictPart;
  /** Every distinct item id involved, sorted. */
  readonly itemIds: readonly string[];
  readonly location: AnnotationConflictLocation;
  /** Overlap area in paper mm², for text overlaps. */
  readonly areaMm2?: number;
  /** Length of one part inside the other, in paper mm, for a line through text. */
  readonly lengthMm?: number;
  /** How many separate crossings or overlapping lines this one conflict stands for. */
  readonly count: number;
  /** `error`: unreadable. `warning`: degraded. `info`: cosmetic or likely deliberate. */
  readonly severity: AnnotationSeverity;
  readonly exactness: "exact" | "approximate";
  /** Why the result is approximate, when it is. */
  readonly basis?: string;
  /** True when the text involved is masked (the mask hides what is under it). */
  readonly masked?: boolean;
  /** Whether this is a defect, a risk, unjudgeable, or a relationship the drawing meant. */
  readonly classification: ConflictClassification;
  /** For a `clearance` finding: the actual separation in paper mm. */
  readonly clearanceMm?: number;
  /** For a `clearance` finding: the rule it broke. */
  readonly rule?: { readonly name: ClearanceClass; readonly minMm: number };
  /** For a leader that ends on what its own reference names (a note leader with `ref`): that reference. The intent is then known, not inferred from where the tip landed. */
  readonly targetRef?: { readonly elementId: string; readonly anchor: string };
}

export interface AnnotationConflictOptions {
  /** Also report text over hatching, as `info`. Default false: hatching under text is rarely a defect. */
  readonly includeHatch?: boolean;
  /** Paper mm a text box is shrunk by before testing linework, so touching an underline is not a hit. Default 0.25. */
  readonly textClearanceMm?: number;
  /** Paper mm within which two ends count as one point (a shared target, a joint). Default 0.2. */
  readonly endToleranceMm?: number;
  /** Smallest text overlap to report, in paper mm². Default 0.1. */
  readonly minOverlapAreaMm2?: number;
  /** Lowest severity to return. Default `info`. */
  readonly minSeverity?: AnnotationSeverity;
  /** Also return every annotation shape the analysis used, for tools that place things. Default false. */
  readonly includeInventory?: boolean;
  /** The sheet the view is placed on, carried into each conflict for context. */
  readonly sheetId?: string;
  /** Add leader/geometry, annotation/symbol-and-tag, annotation/filled-region and dimension/dimension, with measured text bounds. Default false (Phase 5A coverage). */
  readonly extended?: boolean;
  /** Report separations under a minimum, in paper mm (so the rule means the same at every drawing scale). Implies `extended`. Default: no clearance check. */
  readonly clearance?: AnnotationClearanceRules;
  /** Also return `permitted` and `intentional` relationships (a leader on its target, over hatch; text over a light fill) as `info`. Default false: they are only counted. */
  readonly includePermitted?: boolean;
}

/** One minimum-separation rule class, for rule lookup. */
function clearanceFor(rules: AnnotationClearanceRules | undefined, cls: ClearanceClass): number {
  const own = rules?.rules?.[cls];
  const v = own !== undefined ? own : (rules?.defaultMm ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export interface AnnotationInventoryEntry {
  readonly itemId: string | null;
  readonly role: AnnotationPartRole;
  readonly text?: string;
  /** Paper-mm outline: a text line's box, or the points of a segment. */
  readonly paperMm: readonly Vec2[];
  readonly masked?: boolean;
}

export interface UnsupportedConflictClass {
  readonly class: string;
  readonly reason: string;
}

export interface AnnotationConflictReport {
  readonly viewId: string;
  readonly sheetId?: string;
  /** Model mm per paper mm. */
  readonly scale: number;
  readonly turned: boolean;
  readonly clean: boolean;
  /** `standard`: Phase 5A's classes. `extended`: also the 5B-1 classes. */
  readonly coverage: "standard" | "extended";
  /** The clearance rules that were applied, in paper mm; absent when none were. */
  readonly clearanceRules?: Readonly<Partial<Record<ClearanceClass, number>>>;
  readonly counts: Readonly<Record<AnnotationConflictType, number>> & { readonly total: number; readonly error: number; readonly warning: number; readonly info: number };
  readonly conflicts: readonly AnnotationConflict[];
  /** What the analysis looked at. */
  readonly analyzed: {
    readonly notes: number; readonly leaderSegments: number; readonly dimensions: number; readonly textBoxes: number; readonly lineworkSegments: number; readonly attributedLinework: number;
    /** Linework that more than one item could have drawn. */
    readonly ambiguousLinework: number;
    readonly tagBoxes: number; readonly fills: number; readonly leaderTips: number;
    /** Leaders that name their target (`ref`) and resolve. Present only when there are some. */
    readonly anchoredLeaders?: number;
  };
  /** Relationships that looked like conflicts and were left out as intentional or permitted. */
  readonly excluded: {
    readonly ownNoteLeaders: number; readonly sharedLeaderEnds: number; readonly jointsAndArrowheads: number; readonly lineworkUnderMask: number; readonly hatchUnderText: number;
    /** A leader's end touching the geometry it points at. */
    readonly leaderTerminations: number;
    /** Of those, ends on the leader's own referenced target. Present only when there are some. */
    readonly anchoredTerminations?: number;
    readonly leaderThroughHatch: number;
    /** Text over a fill it stays readable on (contrast at least 4.5:1), or a masked note over any fill. */
    readonly textOverReadableFill: number;
    readonly leaderInFill: number;
  };
  readonly unsupported: readonly UnsupportedConflictClass[];
  readonly inventory?: readonly AnnotationInventoryEntry[];
}

/** A fill's printed luminance: its own colour when it has one, else its grey; a tone lifts either toward white. */
function fillLuminance(p: Extract<Primitive, { kind: "fill" }>): number {
  const own = hexLuminance(p.color);
  if (own === null) return greyLuminance(fillGrey(p.grey, p.tone));
  const lift = TONE_GREY[p.tone ?? "ink"];
  return own + (1 - own) * lift;
}

const SEVERITY_RANK: Record<AnnotationSeverity, number> = { info: 0, warning: 1, error: 2 };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pr = (p: Vec2): Vec2 => ({ x: r3(p.x), y: r3(p.y) });

// ── geometry (paper mm) ──────────────────────────────────────────────────────
// ── scene reading ────────────────────────────────────────────────────────────

interface AnnotSeg extends Seg {
  readonly owner: string;
  readonly role: "leader" | "arrowhead" | "dimension_line";
  /** For a dimension: false when the segment is an extension line or a terminator, not the string itself. */
  readonly string?: boolean;
}

interface Line {
  readonly seg: Seg;
  readonly pen: string;
  readonly itemId: string | null;
  readonly role: "linework" | "hatch" | "symbol";
  readonly attribution: "matched" | "inferred" | "ambiguous" | "none";
  readonly candidates?: readonly string[];
}

interface FillShape {
  /** Position in the scene's drawing order: a later fill covers an earlier one. */
  readonly order: number;
  readonly poly: Poly;
  /** Relative luminance of the printed fill (0 black, 1 white). */
  readonly lum: number;
  readonly itemId: string | null;
  readonly attribution: "matched" | "inferred" | "ambiguous" | "none";
  readonly candidates?: readonly string[];
}

const segKey = (a: Vec2, b: Vec2): string => {
  const ka = `${r3(a.x)},${r3(a.y)}`;
  const kb = `${r3(b.x)},${r3(b.y)}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

const SUPPORTED_ITEM_SHAPES: ReadonlySet<string> = new Set(["line", "rect", "circle", "arc", "polyline", "spline", "region", "component", "batt", "break_line"]);

// ── analysis ─────────────────────────────────────────────────────────────────

/**
 * The annotation conflicts in a view. Pure and read-only: the same model gives the same report. Throws only for a view
 * that does not exist; every other input yields a report (an empty view is clean).
 */
export function analyzeAnnotationConflicts(model: ModelState, viewId: string, options: AnnotationConflictOptions = {}): AnnotationConflictReport {
  const view = model.elements[viewId];
  if (!view || view.kind !== "view" || view.deleted) throw new Error(`View ${viewId} does not exist`);
  const minRank = SEVERITY_RANK[options.minSeverity ?? "info"];
  const clearance = options.textClearanceMm ?? 0.25;
  const endTol = options.endToleranceMm ?? 0.2;
  const minArea = options.minOverlapAreaMm2 ?? 0.1;
  const ext = options.extended === true || options.clearance !== undefined;
  const permittedToo = options.includePermitted === true;

  const { scene, frame } = buildViewScene(model, view.id);
  const turned = Boolean(frame.rotationDeg);
  const toModel = (p: Vec2): Vec2 => ({ x: r3(frame.modelCenter.x + (p.x - frame.center.x) * frame.scale), y: r3(frame.modelCenter.y - (p.y - frame.center.y) * frame.scale) });
  const where = (kind: AnnotationConflictLocation["kind"], pts: readonly Vec2[]): AnnotationConflictLocation => ({ kind, paperMm: pts.map(pr), ...(turned ? {} : { modelMm: pts.map((p) => toModel(p)) }) });

  const items = (documentIndex(model).itemsByOwner.get(view.id) ?? []).filter((it) => !it.deleted);
  const byId = new Map<string, DrawingItem>(items.map((it) => [it.id, it]));
  const ownerShape = (id: string | undefined): string | null => (id ? (byId.get(id)?.shape ?? null) : null);

  // Which way a dimension's string runs, so its extension lines and terminators are not mistaken for it. Linear and aligned
  // dimensions have one; for any other kind every line counts as the string.
  const stringDir = new Map<string, Vec2 | null>();
  const dimDirection = (id: string): Vec2 | null => {
    if (stringDir.has(id)) return stringDir.get(id) as Vec2 | null;
    let dir: Vec2 | null = null;
    const it = byId.get(id);
    const k = it?.dim?.kind as string | undefined;
    if (it?.dim && !frame.rotationDeg && (k === "linear" || k === "aligned")) {
      if (k === "linear" && it.dim.direction) dir = it.dim.direction === "horizontal" ? { x: 1, y: 0 } : { x: 0, y: 1 };
      else if (k === "aligned") {
        const pts = it.points;
        const first = pts[0];
        const last = pts[pts.length - 1];
        if (first && last) {
          const dx = last.x - first.x;
          const dy = -(last.y - first.y);
          const l = Math.hypot(dx, dy);
          if (l > 1e-9) dir = { x: dx / l, y: dy / l };
        }
      }
    }
    stringDir.set(id, dir);
    return dir;
  };
  const isDimString = (id: string, seg: Seg): boolean => {
    const dir = dimDirection(id);
    if (!dir) return true;
    const l = len(seg);
    if (l < 1e-9) return false;
    return Math.abs(cross({ x: (seg.b.x - seg.a.x) / l, y: (seg.b.y - seg.a.y) / l }, dir)) < 0.02;
  };

  // Annotation geometry the scene records an owner for.
  const annot: AnnotSeg[] = [];
  const texts: TextBox[] = [];
  const dimensionItems = new Set<string>();
  const noteItems = new Set<string>();
  let otherAnnotationPrims = 0;
  for (const p of scene.primitives) {
    const shape = ownerShape(p.noteId);
    if (!p.noteId) continue;
    if (shape === "text") {
      noteItems.add(p.noteId);
      if (p.kind === "line") annot.push({ a: p.a, b: p.b, owner: p.noteId, role: "leader" });
      else if (p.kind === "fill") for (let i = 0; i < p.points.length; i++) annot.push({ a: p.points[i] as Vec2, b: p.points[(i + 1) % p.points.length] as Vec2, owner: p.noteId, role: "arrowhead" });
    } else if (shape === "dimension") {
      dimensionItems.add(p.noteId);
      if (p.kind === "line") annot.push({ a: p.a, b: p.b, owner: p.noteId, role: "dimension_line", string: isDimString(p.noteId, p) });
      else if (p.kind === "fill") for (let i = 0; i < p.points.length; i++) annot.push({ a: p.points[i] as Vec2, b: p.points[(i + 1) % p.points.length] as Vec2, owner: p.noteId, role: "dimension_line", string: false });
      else if (p.kind === "text" && p.text.trim()) texts.push(primitiveTextBox(p, "dimension_text", ext));
    } else otherAnnotationPrims += 1;
  }
  for (const block of scene.textBlocks ?? []) {
    noteItems.add(block.itemId);
    texts.push(...noteLineBoxes(block));
  }
  const freeText: TextBox[] = [];
  for (const p of scene.primitives) if (p.kind === "text" && p.text.trim() && !p.noteId) freeText.push(primitiveTextBox(p, "free_text", ext));
  // Tags: the item's own measured box stands for the tag's text, so the words inside it are not counted a second time.
  const framePaper = (pt: Vec2): Vec2 => ({ x: frame.center.x + (pt.x - frame.modelCenter.x) / frame.scale, y: frame.center.y - (pt.y - frame.modelCenter.y) / frame.scale });
  const whiteFills = scene.primitives.filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && !p.noteId && p.grey >= 0.99 && p.points.length >= 3);
  let tagBoxes = 0;
  const inTag = new Set<TextBox>();
  if (ext && !turned) {
    for (const it of items) {
      if (it.shape !== "tag" || hiddenById(view.props, it.id)) continue;
      const b = tagItemBox(model, view, it, framePaper);
      if (!b) continue;
      const quad: Poly = [{ x: b.min.x, y: b.min.y }, { x: b.max.x, y: b.min.y }, { x: b.max.x, y: b.max.y }, { x: b.min.x, y: b.max.y }];
      const words = freeText.filter((t) => pointInPolygon(centerOf(t.quad), quad, 0.3));
      if (words.length === 0) continue; // the tag is not drawn in this view
      for (const w of words) inTag.add(w);
      const masked = whiteFills.some((f) => pointInPolygon(centerOf(f.points), quad, 0.3));
      texts.push({ owner: it.id, role: "tag", text: words.map((w) => w.text).join(" "), quad, masked, exact: false, basis: "The tag's box is axis-aligned; a turned tag's true outline is smaller.", lum: 0 });
      tagBoxes += 1;
    }
  }
  texts.push(...freeText.filter((t) => !inTag.has(t)));

  // Linework: lines the scene does not give to an annotation, attributed to items by re-drawing each item and matching.
  // When more than one item could have drawn a line, nothing is chosen: the line is ambiguous and says who the candidates are.
  const owned = new Map<string, string[]>();
  const plain: Array<{ seg: Seg; id: string }> = [];
  const regionPolys: Array<{ id: string; poly: Poly }> = [];
  const regionById = new Map<string, Poly>();
  if (view.viewType === "detail") {
    const crop = viewCrop(view);
    const cx = (crop.min.x + crop.max.x) / 2;
    const cy = (crop.min.y + crop.max.y) / 2;
    const toPaper = (pt: Vec2): Vec2 => ({ x: frame.center.x + (pt.x - cx) / frame.scale, y: frame.center.y - (pt.y - cy) / frame.scale });
    for (const it of items) {
      if (!SUPPORTED_ITEM_SHAPES.has(it.shape)) continue;
      // A plain line or rectangle is drawn by the view's own painter, not the detail painter: it is matched by where it lies.
      const a0 = it.points[0];
      const b0 = it.points[1];
      if ((it.shape === "line" || it.shape === "rect") && a0 && b0) {
        const pa = toPaper(a0);
        const pb = toPaper(b0);
        const edges: Seg[] = it.shape === "line" ? [{ a: pa, b: pb }] : [{ a: pa, b: toPaper({ x: b0.x, y: a0.y }) }, { a: toPaper({ x: b0.x, y: a0.y }), b: pb }, { a: pb, b: toPaper({ x: a0.x, y: b0.y }) }, { a: toPaper({ x: a0.x, y: b0.y }), b: pa }];
        for (const e of edges) plain.push({ seg: e, id: it.id });
        continue;
      }
      const drawn: Primitive[] = [];
      if (!drawDetailItem({ unitSystem: unitSystemOf(model), toPaper, scale: frame.scale ?? DEFAULT_DETAIL_SCALE, prims: drawn }, it)) continue;
      for (const pr2 of drawn) if (pr2.kind === "line") {
        const k = segKey(pr2.a, pr2.b);
        const list = owned.get(k);
        if (!list) owned.set(k, [it.id]);
        else if (!list.includes(it.id)) list.push(it.id);
      }
      if (it.shape === "region" && it.points.length >= 3) regionById.set(it.id, it.points.map(toPaper));
      // A region drawn as an outline only (its style says just what the line is) hatches nothing.
      const style = it.styleRef === undefined ? undefined : organizationOf(model).graphicStyleById.get(it.styleRef)?.entry;
      const outlineOnly = style !== undefined && !setsAppearance(style) && choosesNoFill(it.fill);
      if (it.shape === "region" && it.points.length >= 3 && !outlineOnly && !it.fill?.masking && (it.fill?.pattern !== "solid" || it.styleRef)) regionPolys.push({ id: it.id, poly: it.points.map(toPaper) });
    }
  }
  const lines: Line[] = [];
  let attributed = 0;
  let ambiguousLines = 0;
  for (const p of scene.primitives) {
    if (p.kind !== "line" || p.noteId) continue;
    const seg = { a: p.a, b: p.b };
    const found = new Set<string>(owned.get(segKey(p.a, p.b)) ?? []);
    for (const q of plain) if (onSegment(p.a, q.seg) && onSegment(p.b, q.seg)) found.add(q.id);
    let itemId: string | null = null;
    let attribution: Line["attribution"] = "none";
    let candidates: string[] | undefined;
    let role: Line["role"] = "linework";
    if (found.size === 1) {
      itemId = [...found][0] as string;
      attribution = "matched";
      const owner = byId.get(itemId);
      // A region's own outline is linework; any other line inside a region that carries a pattern is its hatching.
      if (owner?.shape === "region" && !isRegionEdge(owner, p, frame, viewCrop(view))) role = "hatch";
      else if (ext && owner?.shape === "component") role = "symbol";
    } else if (found.size > 1) {
      attribution = "ambiguous";
      candidates = [...found].sort();
    } else {
      const mid = { x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2 };
      const homes = regionPolys.filter((r) => pointInPolygon(mid, r.poly) && pointInPolygon(p.a, r.poly, 0.05) && pointInPolygon(p.b, r.poly, 0.05));
      if (homes.length === 1) {
        itemId = (homes[0] as { id: string }).id;
        attribution = "inferred";
        role = "hatch";
      } else if (homes.length > 1) {
        attribution = "ambiguous";
        candidates = homes.map((h) => h.id).sort();
      }
    }
    if (attribution === "matched") attributed += 1;
    if (attribution === "ambiguous") ambiguousLines += 1;
    lines.push({ seg, pen: p.pen, itemId, role, attribution, ...(candidates ? { candidates } : {}) });
  }
  const lineGrid = new SegGrid();
  lines.forEach((ln, i) => lineGrid.add(i, boundsOf([ln.seg.a, ln.seg.b])));
  const linePart = (ln: Line): AnnotationConflictPart => ({ itemId: ln.itemId, role: ln.role, attribution: ln.attribution, pen: ln.pen, ...(ln.candidates ? { candidates: ln.candidates } : {}) });

  // Filled areas (poche, soil, masks): what text can sit on and a leader can enter.
  const fills: FillShape[] = [];
  if (ext) {
    for (const [order, p] of scene.primitives.entries()) {
      if (p.kind !== "fill" || p.noteId || p.points.length < 3) continue;
      let attribution: FillShape["attribution"] = "none";
      let itemId: string | null = null;
      let candidates: string[] | undefined;
      const same = [...regionById.entries()].filter(([, poly]) => poly.length === p.points.length && poly.every((q, i) => Math.hypot(q.x - (p.points[i] as Vec2).x, q.y - (p.points[i] as Vec2).y) < 0.05));
      if (same.length === 1) {
        itemId = (same[0] as [string, Poly])[0];
        attribution = "matched";
      } else {
        const c = centerOf(p.points);
        const homes = [...regionById.entries()].filter(([, poly]) => pointInPolygon(c, poly)).map(([id]) => id).sort();
        if (same.length > 1) {
          attribution = "ambiguous";
          candidates = same.map(([id]) => id).sort();
        } else if (homes.length === 1) {
          itemId = homes[0] as string;
          attribution = "inferred";
        } else if (homes.length > 1) {
          attribution = "ambiguous";
          candidates = homes;
        }
      }
      fills.push({ order, poly: p.points, lum: fillLuminance(p), itemId, attribution, ...(candidates ? { candidates } : {}) });
    }
  }

  const conflicts: AnnotationConflict[] = [];
  const excluded = { ownNoteLeaders: 0, sharedLeaderEnds: 0, jointsAndArrowheads: 0, lineworkUnderMask: 0, hatchUnderText: 0, leaderTerminations: 0, leaderThroughHatch: 0, textOverReadableFill: 0, leaderInFill: 0 };
  let anchoredTerminations = 0;
  let anchoredCount = 0;
  // A leader that names its target (`ref`) has a known intent: where that reference resolves is where it is meant to end.
  const anchoredTips = new Map<string, Array<{ at: Vec2; ref: { elementId: string; anchor: string } }>>();
  for (const it of items) {
    if (it.shape !== "text" || !noteHasRefs(it.note)) continue;
    for (const l of leadersOf(it.note)) {
      if (!l.ref) continue;
      const r = resolveReference(model, view, l.ref);
      if (r.state !== "ok") continue;
      const list = anchoredTips.get(it.id) ?? [];
      list.push({ at: framePaper(r.at), ref: { elementId: l.ref.elementId, anchor: l.ref.anchor } });
      anchoredTips.set(it.id, list);
      anchoredCount += 1;
    }
  }
  const partOf = (owner: string | null, role: AnnotationPartRole, extra: Partial<AnnotationConflictPart> = {}): AnnotationConflictPart => ({ itemId: owner, role, attribution: owner ? "item" : "none", ...extra });
  const counter = new Map<string, number>();
  const isDimension = (id: string | null): boolean => id !== null && byId.get(id)?.shape === "dimension";
  /** In extended coverage a finding that involves a tag or symbol, or two dimensions, is reported under that class. */
  const classOf = (type: AnnotationConflictType, a: AnnotationConflictPart, b: AnnotationConflictPart): AnnotationConflictType => {
    if (!ext) return type;
    if (type === "text_text" || type === "text_linework" || type === "leader_text" || type === "leader_geometry") {
      if (a.role === "tag" || b.role === "tag" || a.role === "symbol" || b.role === "symbol") return type === "leader_geometry" ? type : "annotation_symbol";
    }
    if ((type === "text_text" || type === "annotation_dimension" || type === "leader_text") && isDimension(a.itemId) && isDimension(b.itemId)) return "dimension_dimension";
    return type;
  };
  type Pushed = Omit<AnnotationConflict, "id" | "viewId" | "sheetId" | "itemIds" | "classification" | "type"> & { readonly type: AnnotationConflictType; readonly classification?: ConflictClassification };
  const push = (c: Pushed): void => {
    const type = classOf(c.type, c.a, c.b);
    const classification: ConflictClassification = c.classification ?? (c.kind === "touch" ? "potential" : "definite");
    if ((classification === "permitted" || classification === "intentional") && !permittedToo) return;
    const ids = [...new Set([c.a.itemId, c.b.itemId].filter((x): x is string => x !== null))].sort();
    const base = `${type}/${c.a.itemId ?? "?"}/${c.b.itemId ?? "?"}`;
    const n = (counter.get(base) ?? 0) + 1;
    counter.set(base, n);
    if (SEVERITY_RANK[c.severity] < minRank) return;
    conflicts.push({ ...c, type, classification, id: `${base}#${n}`, viewId: view.id, ...(options.sheetId ? { sheetId: options.sheetId } : {}), itemIds: ids });
  };

  // 1. Leader against leader, and annotation against a dimension's lines. Every hit between the same two items is one conflict.
  interface SegHitGroup { type: AnnotationConflictType; kind: string; s: AnnotSeg; t: AnnotSeg; loc: AnnotationConflictLocation; length?: number; count: number; rank: number }
  const segGroups = new Map<string, SegHitGroup>();
  const sharedShoulder = view.kind === "view" && graphicsProfileOf(model, view) !== null;
  for (let i = 0; i < annot.length; i++) {
    for (let j = i + 1; j < annot.length; j++) {
      const s = annot[i] as AnnotSeg;
      const t = annot[j] as AnnotSeg;
      const sDim = s.role === "dimension_line";
      const tDim = t.role === "dimension_line";
      if (sDim && tDim && (!ext || s.owner === t.owner || s.string === false || t.string === false)) continue; // dimension against dimension is an extended class, and only string against string
      const same = s.owner === t.owner;
      // A note's leader always meets its own arrowhead.
      if (same && (s.role === "arrowhead" || t.role === "arrowhead") && s.role !== t.role) {
        if (intersect(s, t)) excluded.jointsAndArrowheads += 1;
        continue;
      }
      const hit = intersect(s, t);
      if (!hit) continue;
      const dim = sDim || tDim;
      let kind: string;
      let loc: AnnotationConflictLocation;
      let length: number | undefined;
      if (hit.kind === "cross") {
        const nearA = hit.distA <= endTol;
        const nearB = hit.distB <= endTol;
        if (nearA && nearB) {
          if (same) excluded.jointsAndArrowheads += 1;
          else excluded.sharedLeaderEnds += 1;
          continue;
        }
        if (same && (nearA || nearB)) {
          excluded.jointsAndArrowheads += 1;
          continue;
        }
        kind = nearA || nearB ? "touch" : "crossing";
        loc = where("point", [hit.at]);
      } else {
        if (same && hit.length <= endTol) continue;
        // On a profiled view a note's legs share one landing: the same line drawn twice from the same end is not a crossing.
        if (same && sharedShoulder && [s.a, s.b].some((p) => [t.a, t.b].some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= endTol))) {
          excluded.jointsAndArrowheads += 1;
          continue;
        }
        kind = "overlap";
        loc = where("segment", [hit.from, hit.to]);
        length = hit.length;
      }
      const [lo, hi] = s.owner <= t.owner ? [s, t] : [t, s];
      const type: AnnotationConflictType = sDim && tDim ? "dimension_dimension" : dim ? "annotation_dimension" : "leader_leader";
      const key = `${type}|${lo.owner}|${hi.owner}`;
      // Prefer reporting the leader lines themselves over an arrowhead edge, and a crossing over a touch.
      const rank = (s.role === "arrowhead" || t.role === "arrowhead" ? 0 : 2) + (kind === "touch" ? 0 : 1);
      const g = segGroups.get(key);
      if (!g) segGroups.set(key, { type, kind, s: lo, t: hi, loc, ...(length !== undefined ? { length } : {}), count: 1, rank });
      else {
        g.count += 1;
        if (rank > g.rank) Object.assign(g, { kind, s: lo, t: hi, loc, rank, ...(length !== undefined ? { length } : {}) });
      }
    }
  }
  for (const [, g] of [...segGroups.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    // Two dimension strings cross wherever an extension line meets another string: only a crossing inside both is a risk, and only an overlap is a defect.
    const dd = g.type === "dimension_dimension";
    push({
      type: g.type,
      kind: g.kind,
      a: partOf(g.s.owner, g.s.role),
      b: partOf(g.t.owner, g.t.role),
      location: g.loc,
      ...(g.length !== undefined ? { lengthMm: r3(g.length) } : {}),
      count: g.count,
      severity: g.kind === "touch" || (dd && g.kind !== "overlap") ? "info" : "warning",
      exactness: "exact",
      ...(dd ? { classification: g.kind === "overlap" ? ("definite" as const) : ("potential" as const) } : {}),
    });
  }

  // 2. Leader (or dimension line) against another item's text.
  const grouped = new Map<string, { seg: AnnotSeg; box: TextBox; spans: Seg[]; length: number }>();
  for (const box of texts) {
    const quad = shrinkQuad(box.quad, Math.min(clearance, 0.1)) ?? box.quad;
    for (const seg of annot) {
      if (box.owner !== null && seg.owner === box.owner) {
        if (seg.role === "leader" || seg.role === "arrowhead") excluded.ownNoteLeaders += 1;
        continue;
      }
      const inside = clipSegmentToPolygon(seg, quad);
      if (!inside || len(inside) < 0.05) continue;
      const dim = seg.role === "dimension_line" || box.role === "dimension_text";
      const key = `${dim ? "d" : "l"}|${seg.owner}|${seg.role}|${box.owner ?? `free:${box.text}`}|${box.role}`;
      const g = grouped.get(key) ?? { seg, box, spans: [], length: 0 };
      g.spans.push(inside);
      g.length += len(inside);
      grouped.set(key, g);
    }
  }
  for (const [key, g] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const dim = key.startsWith("d|");
    const first = g.spans[0] as Seg;
    push({
      type: dim ? "annotation_dimension" : "leader_text",
      kind: "inside",
      a: partOf(g.seg.owner, g.seg.role === "dimension_line" ? "dimension_line" : g.seg.role),
      b: partOf(g.box.owner, g.box.role, { text: g.box.text }),
      location: where("segment", [first.a, first.b]),
      lengthMm: r3(g.length),
      count: g.spans.length,
      severity: g.box.masked ? "warning" : "error",
      exactness: g.box.exact ? "exact" : "approximate",
      ...(g.box.exact ? {} : { basis: g.box.basis ?? "The text's height is estimated from its size; its width is measured." }),
      ...(g.box.masked ? { masked: true, classification: "potential" as const } : {}),
    });
  }

  // 3. Text against text.
  const textBounds = texts.map((t) => boundsOf(t.quad));
  const textGrid = new SegGrid();
  textBounds.forEach((b, i) => textGrid.add(i, b));
  const pairs = new Map<string, { a: TextBox; b: TextBox; area: number; best: Poly; bestArea: number; n: number }>();
  for (let i = 0; i < texts.length; i++) {
    for (const j of textGrid.query(textBounds[i] as Bounds)) {
      if (j <= i) continue;
      const a = texts[i] as TextBox;
      const b = texts[j] as TextBox;
      if (a.owner !== null && a.owner === b.owner) continue;
      if (!boundsMeet(textBounds[i] as Bounds, textBounds[j] as Bounds)) continue;
      const poly = clipPolygon(a.quad, b.quad);
      const ar = poly.length >= 3 ? Math.abs(area(poly)) : 0;
      if (ar < minArea) continue;
      const key = `${a.owner ?? `free:${a.text}`}|${b.owner ?? `free:${b.text}`}`;
      const g = pairs.get(key) ?? { a, b, area: 0, best: poly, bestArea: ar, n: 0 };
      g.area += ar;
      g.n += 1;
      if (ar > g.bestArea) {
        g.best = poly;
        g.bestArea = ar;
      }
      pairs.set(key, g);
    }
  }
  for (const [, g] of [...pairs.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const dim = g.a.role === "dimension_text" || g.b.role === "dimension_text";
    const exact = g.a.exact && g.b.exact;
    push({
      type: dim && !(g.a.role === "dimension_text" && g.b.role === "dimension_text") ? "annotation_dimension" : "text_text",
      kind: "overlaps_text",
      a: partOf(g.a.owner, g.a.role, { text: g.a.text }),
      b: partOf(g.b.owner, g.b.role, { text: g.b.text }),
      location: where("polygon", g.best),
      areaMm2: r3(g.area),
      count: g.n,
      severity: "error",
      exactness: exact ? "exact" : "approximate",
      ...(exact ? {} : { basis: g.a.basis ?? g.b.basis ?? "A dimension's text height is estimated from its size; its width is measured." }),
      ...(g.a.masked || g.b.masked ? { masked: true } : {}),
    });
  }

  // 4. Text against linework.
  const hitMap = new Map<string, { box: TextBox; line: Line; spans: Seg[]; length: number }>();
  for (let bi = 0; bi < texts.length; bi++) {
    const box = texts[bi] as TextBox;
    const quad = shrinkQuad(box.quad, clearance);
    if (!quad) continue;
    for (const li of lineGrid.query(boundsOf(quad))) {
      const ln = lines[li] as Line;
      const inside = clipSegmentToPolygon(ln.seg, quad);
      if (!inside || len(inside) < 0.05) continue;
      if (box.masked) {
        excluded.lineworkUnderMask += 1;
        continue;
      }
      if (ln.role === "hatch" && !options.includeHatch) {
        excluded.hatchUnderText += 1;
        continue;
      }
      const key = `${box.owner ?? `free:${box.text}`}|${box.role}|${ln.itemId ?? (ln.candidates ? `amb:${ln.candidates.join(",")}` : "none")}|${ln.role}|${ln.pen}`;
      const g = hitMap.get(key) ?? { box, line: ln, spans: [], length: 0 };
      g.spans.push(inside);
      g.length += len(inside);
      hitMap.set(key, g);
    }
  }
  for (const [, g] of [...hitMap.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const first = g.spans[0] as Seg;
    const heavy = g.line.pen === "heavy" || g.line.pen === "wide" || g.line.pen === "medium";
    const uncertain = g.line.attribution === "ambiguous";
    push({
      type: g.box.role === "dimension_text" ? "annotation_dimension" : "text_linework",
      kind: "crossing",
      a: partOf(g.box.owner, g.box.role, { text: g.box.text }),
      b: linePart(g.line),
      location: where("segment", [first.a, first.b]),
      lengthMm: r3(g.length),
      count: g.spans.length,
      severity: g.line.role === "hatch" ? "info" : heavy ? "warning" : "info",
      exactness: g.box.exact ? "exact" : "approximate",
      ...(g.box.exact ? {} : { basis: g.box.basis ?? "The text's height is estimated from its size; its width is measured." }),
      ...(g.line.role === "hatch" ? { classification: "potential" as const } : uncertain ? { classification: "uncertain" as const } : {}),
    });
  }

  // ── 5B-1: extended coverage ────────────────────────────────────────────────
  // Where a leader ends: the end of a leader chain that is not on its own note.
  const tips = new Map<string, Vec2[]>();
  if (ext) {
    const ends = new Map<string, Map<string, { pt: Vec2; n: number }>>();
    for (const sg of annot) {
      if (sg.role !== "leader") continue;
      const m = ends.get(sg.owner) ?? new Map<string, { pt: Vec2; n: number }>();
      for (const pt of [sg.a, sg.b]) {
        const k = `${r3(pt.x)},${r3(pt.y)}`;
        const e = m.get(k);
        if (e) e.n += 1;
        else m.set(k, { pt, n: 1 });
      }
      ends.set(sg.owner, m);
    }
    for (const [owner, m] of [...ends.entries()].sort(([x], [y]) => x.localeCompare(y))) {
      const own = texts.filter((t) => t.owner === owner);
      const list: Vec2[] = [];
      for (const [, e] of m) {
        if (e.n !== 1) continue;
        const onNote = own.some((t) => segPolyNear({ a: e.pt, b: e.pt }, t.quad).d <= 0.5);
        if (!onNote) list.push(e.pt);
      }
      tips.set(owner, list);
    }

    // 5. Leader against drawn geometry. A leader ending on what it points at is the point of a leader; a leader over hatch
    // is how hatch is annotated. Only a leader that crosses other linework on its way is a risk, and only when the
    // linework's owner is known can it be weighed.
    const tipTol = Math.max(endTol, 0.35);
    const lg = new Map<string, { sg: AnnotSeg; ln: Line; at: Vec2; count: number }>();
    for (const sg of annot) {
      if (sg.role !== "leader") continue;
      const mine = tips.get(sg.owner) ?? [];
      for (const li of lineGrid.query(boundsOf([sg.a, sg.b]))) {
        const ln = lines[li] as Line;
        const hit = intersect(sg, ln.seg);
        if (!hit) continue;
        const at = hit.kind === "cross" ? hit.at : hit.from;
        // A leader that names its target ends there even when an arrowhead hides its tip from the end-counting above.
        const named = (anchoredTips.get(sg.owner) ?? []).find((a) => Math.hypot(a.at.x - at.x, a.at.y - at.y) <= tipTol);
        if (named || mine.some((tp) => Math.hypot(tp.x - at.x, tp.y - at.y) <= tipTol)) {
          excluded.leaderTerminations += 1;
          if (named) anchoredTerminations += 1;
          if (permittedToo) push({ type: "leader_geometry", kind: "termination", a: partOf(sg.owner, "leader"), b: linePart(ln), location: where("point", [at]), count: 1, severity: "info", exactness: "exact", classification: "intentional", ...(named ? { targetRef: named.ref } : {}) });
          continue;
        }
        if (ln.role === "hatch") {
          excluded.leaderThroughHatch += 1;
          if (permittedToo) push({ type: "leader_geometry", kind: "crossing", a: partOf(sg.owner, "leader"), b: linePart(ln), location: where("point", [at]), count: 1, severity: "info", exactness: "exact", classification: "permitted" });
          continue;
        }
        const key = `${sg.owner}|${ln.itemId ?? (ln.candidates ? `amb:${ln.candidates.join(",")}` : "none")}|${ln.role}|${ln.attribution}`;
        const g = lg.get(key);
        if (g) g.count += 1;
        else lg.set(key, { sg, ln, at, count: 1 });
      }
    }
    for (const [, g] of [...lg.entries()].sort(([x], [y]) => x.localeCompare(y))) {
      const known = g.ln.attribution === "matched" || g.ln.attribution === "inferred";
      push({
        type: "leader_geometry",
        kind: "crossing",
        a: partOf(g.sg.owner, "leader"),
        b: linePart(g.ln),
        location: where("point", [g.at]),
        count: g.count,
        // A leader to something inside a body (a bar in a footing) must cross the body's outline, so a crossing alone is never more than a note.
        severity: "info",
        exactness: "exact",
        classification: known ? "potential" : "uncertain",
        ...(known ? {} : { basis: "The linework's owner is unknown or ambiguous, so whether this is the leader's own target cannot be judged." }),
      });
    }

    // Leaders inside a filled area are counted, not reported: a leader may enter a fill.
    for (const sg of annot) {
      if (sg.role !== "leader") continue;
      const mid = { x: (sg.a.x + sg.b.x) / 2, y: (sg.a.y + sg.b.y) / 2 };
      if (fills.some((f) => f.lum < 0.9 && pointInPolygon(mid, f.poly))) excluded.leaderInFill += 1;
    }

    // 6. Text over a filled area. What matters is the background the reader sees: where fills stack, the last one drawn
    // covers the others (a section bubble is a black wedge under an opaque white disc, and its number sits on the white).
    // Each text box is sampled on a grid and the topmost fill at each sample decides its contrast. Light fill, or masked
    // text: readable, permitted. Enough of the box on a fill it cannot be read on: a readability defect.
    const fillGrid = new SegGrid();
    const fillBounds = fills.map((f) => boundsOf(f.poly));
    fillBounds.forEach((b, i) => fillGrid.add(i, b));
    const COLS = 7;
    const ROWS = 3;
    for (let ti = 0; ti < texts.length; ti++) {
      const box = texts[ti] as TextBox;
      const nearFills = fillGrid.query(textBounds[ti] as Bounds).filter((fi) => boundsMeet(fillBounds[fi] as Bounds, textBounds[ti] as Bounds));
      if (nearFills.length === 0) continue;
      const q = box.quad;
      const o = q[0] as Vec2;
      const u = sub(q[1] as Vec2, o);
      const w = sub(q[3] as Vec2, o);
      let onFill = 0;
      let failing = 0;
      const under = new Map<number, number>();
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const pt = { x: o.x + u.x * ((c + 0.5) / COLS) + w.x * ((r + 0.5) / ROWS), y: o.y + u.y * ((c + 0.5) / COLS) + w.y * ((r + 0.5) / ROWS) };
          let top = -1;
          for (const fi of nearFills) if ((fills[fi] as FillShape).order > ((top >= 0 ? (fills[top] as FillShape).order : -1)) && pointInPolygon(pt, (fills[fi] as FillShape).poly)) top = fi;
          if (top < 0) continue;
          const f = fills[top] as FillShape;
          if (f.lum >= 0.9) continue; // paper or an opaque white mask: nothing to read against but white
          onFill += 1;
          const hi = Math.max(f.lum, box.lum);
          const lo = Math.min(f.lum, box.lum);
          if ((hi + 0.05) / (lo + 0.05) < 4.5) {
            failing += 1;
            under.set(top, (under.get(top) ?? 0) + 1);
          }
        }
      }
      if (onFill === 0) continue;
      const poly = (fi: number) => ({ itemId: (fills[fi] as FillShape).itemId, role: "fill" as const, attribution: (fills[fi] as FillShape).attribution, ...((fills[fi] as FillShape).candidates ? { candidates: (fills[fi] as FillShape).candidates } : {}) });
      if (box.masked || failing === 0) {
        excluded.textOverReadableFill += 1;
        if (permittedToo) {
          const fi = nearFills.find((x) => (fills[x] as FillShape).lum < 0.9) as number;
          push({ type: "annotation_region", kind: "overlap", a: partOf(box.owner, box.role, { text: box.text }), b: poly(fi), location: where("polygon", box.quad), areaMm2: r3(Math.abs(area(box.quad)) * (onFill / (COLS * ROWS))), count: 1, severity: "info", exactness: "approximate", basis: "Sampled on a grid across the text box.", classification: "permitted", ...(box.masked ? { masked: true } : {}) });
        }
        continue;
      }
      const dominant = [...under.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0] as [number, number];
      const frac = failing / (COLS * ROWS);
      const f = fills[dominant[0]] as FillShape;
      push({
        type: "annotation_region",
        kind: "overlap",
        a: partOf(box.owner, box.role, { text: box.text }),
        b: poly(dominant[0]),
        location: where("polygon", box.quad),
        areaMm2: r3(Math.abs(area(box.quad)) * frac),
        count: 1,
        severity: frac > 0.5 ? "error" : "warning",
        exactness: "approximate",
        basis: "Sampled on a grid across the text box: the share of the box on a fill it cannot be read against.",
        classification: f.attribution === "ambiguous" ? "uncertain" : "definite",
      });
    }
  }

  // ── 5B-1: clearance (paper mm, so the same at every scale) ─────────────────
  const rules: Partial<Record<ClearanceClass, number>> = {};
  if (options.clearance) {
    for (const cls of ["leader_leader", "leader_text", "text_text", "text_linework", "annotation_dimension", "annotation_symbol", "dimension_dimension"] as const) {
      const v = clearanceFor(options.clearance, cls);
      if (v > 0) rules[cls] = v;
    }
  }
  const ruleList = Object.entries(rules) as Array<[ClearanceClass, number]>;
  if (ruleList.length > 0) {
    const maxRule = Math.max(...ruleList.map(([, v]) => v));
    const near = new Map<string, { cls: ClearanceClass; a: AnnotationConflictPart; b: AnnotationConflictPart; d: number; p: Vec2; q: Vec2; exact: boolean; basis?: string; masked?: boolean }>();
    const note = (cls: ClearanceClass, a: AnnotationConflictPart, b: AnnotationConflictPart, n: Near, exact: boolean, basis?: string, masked?: boolean): void => {
      const min = rules[cls];
      if (min === undefined || !(n.d < min)) return;
      const key = `${cls}|${a.itemId ?? `?${a.role}`}|${b.itemId ?? `?${b.role}`}|${b.candidates?.join(",") ?? ""}`;
      const prev = near.get(key);
      if (!prev || n.d < prev.d) near.set(key, { cls, a, b, d: n.d, p: n.p, q: n.q, exact, ...(basis ? { basis } : {}), ...(masked ? { masked } : {}) });
    };
    const textClass = (a: TextBox, b: TextBox): ClearanceClass => {
      const pa = partOf(a.owner, a.role);
      const pb = partOf(b.owner, b.role);
      return classOf("text_text", pa, pb) as ClearanceClass;
    };

    // text against text
    for (let i = 0; i < texts.length; i++) {
      const ca = textBounds[i] as Bounds;
      const reach = { x0: ca.x0 - maxRule, y0: ca.y0 - maxRule, x1: ca.x1 + maxRule, y1: ca.y1 + maxRule };
      for (const j of textGrid.query(reach)) {
        if (j <= i) continue;
        const a = texts[i] as TextBox;
        const b = texts[j] as TextBox;
        if (a.owner !== null && a.owner === b.owner) continue;
        const cb = textBounds[j] as Bounds;
        if (!boundsMeet(reach, cb)) continue;
        const n = polyPolyNear(a.quad, b.quad);
        if (n.d <= 0) continue; // an overlap, reported above
        const cls = textClass(a, b);
        note(cls, partOf(a.owner, a.role, { text: a.text }), partOf(b.owner, b.role, { text: b.text }), n, a.exact && b.exact, a.basis ?? b.basis);
      }
    }
    // unmasked text against linework it does not already cross
    if (rules.text_linework !== undefined || rules.annotation_symbol !== undefined || rules.annotation_dimension !== undefined) {
      for (let bi = 0; bi < texts.length; bi++) {
        const box = texts[bi] as TextBox;
        if (box.masked) continue;
        const crossed = shrinkQuad(box.quad, clearance);
        for (const li of lineGrid.query(boundsOf(box.quad, maxRule))) {
          const ln = lines[li] as Line;
          if (ln.role === "hatch" && !options.includeHatch) continue;
          if (crossed) {
            const into = clipSegmentToPolygon(ln.seg, crossed);
            if (into && len(into) >= 0.05) continue; // a crossing, reported above
          }
          const n = segPolyNear(ln.seg, box.quad);
          const cls = classOf("text_linework", partOf(box.owner, box.role), linePart(ln)) as ClearanceClass;
          note(cls, partOf(box.owner, box.role, { text: box.text }), linePart(ln), { d: n.d, p: n.q, q: n.p }, box.exact, box.basis);
        }
      }
    }
    // leaders against other leaders and other notes' text
    const leaderSegs = annot.filter((sg) => sg.role === "leader");
    const nearTip = (owner: string, pt: Vec2): boolean => (tips.get(owner) ?? []).some((tp) => Math.hypot(tp.x - pt.x, tp.y - pt.y) <= 1.5);
    if (rules.leader_leader !== undefined) {
      for (let i = 0; i < leaderSegs.length; i++) {
        for (let j = i + 1; j < leaderSegs.length; j++) {
          const s1 = leaderSegs[i] as AnnotSeg;
          const t1 = leaderSegs[j] as AnnotSeg;
          if (s1.owner === t1.owner) continue;
          const n = segSegNear(s1, t1);
          if (n.d <= endTol) continue; // meeting or crossing: reported above, or a shared end
          if (nearTip(s1.owner, n.p) && nearTip(t1.owner, n.q)) continue; // two leaders converging on one target
          note("leader_leader", partOf(s1.owner, "leader"), partOf(t1.owner, "leader"), n, true);
        }
      }
    }
    if (rules.leader_text !== undefined) {
      for (let bi = 0; bi < texts.length; bi++) {
        const box = texts[bi] as TextBox;
        const shrunk = shrinkQuad(box.quad, Math.min(clearance, 0.1)) ?? box.quad;
        for (const sg of leaderSegs) {
          if (box.owner !== null && sg.owner === box.owner) continue;
          const into = clipSegmentToPolygon(sg, shrunk);
          if (into && len(into) >= 0.05) continue; // through the text: reported above
          const n = segPolyNear(sg, box.quad);
          const cls = classOf("leader_text", partOf(sg.owner, "leader"), partOf(box.owner, box.role)) as ClearanceClass;
          note(cls, partOf(sg.owner, "leader"), partOf(box.owner, box.role, { text: box.text }), n, box.exact, box.basis, box.masked);
        }
      }
    }
    // dimension strings against each other
    if (rules.dimension_dimension !== undefined) {
      const dimSegs = annot.filter((sg) => sg.role === "dimension_line" && sg.string !== false);
      for (let i = 0; i < dimSegs.length; i++) {
        for (let j = i + 1; j < dimSegs.length; j++) {
          const s1 = dimSegs[i] as AnnotSeg;
          const t1 = dimSegs[j] as AnnotSeg;
          if (s1.owner === t1.owner) continue;
          const n = segSegNear(s1, t1);
          if (n.d <= endTol) continue; // meeting or crossing
          note("dimension_dimension", partOf(s1.owner, "dimension_line"), partOf(t1.owner, "dimension_line"), n, true);
        }
      }
    }
    for (const [, g] of [...near.entries()].sort(([x], [y]) => x.localeCompare(y))) {
      const min = rules[g.cls] as number;
      push({
        type: g.cls,
        kind: "clearance",
        a: g.a,
        b: g.b,
        location: where("segment", [g.p, g.q]),
        count: 1,
        clearanceMm: r3(g.d),
        rule: { name: g.cls, minMm: min },
        severity: g.d < min / 2 ? "warning" : "info",
        exactness: g.exact ? "exact" : "approximate",
        ...(g.exact ? {} : { basis: g.basis ?? "The text's height is estimated." }),
        classification: g.a.attribution === "ambiguous" || g.b.attribution === "ambiguous" ? "uncertain" : "potential",
        ...(g.masked ? { masked: true } : {}),
      });
    }
  }

  conflicts.sort((x, y) => (x.type === y.type ? x.id.localeCompare(y.id) : x.type.localeCompare(y.type)));
  const counts = { ...Object.fromEntries(CONFLICT_TYPES.map((t) => [t, 0])), total: 0, error: 0, warning: 0, info: 0 } as Record<AnnotationConflictType, number> & { total: number; error: number; warning: number; info: number };
  for (const c of conflicts) {
    counts[c.type] += 1;
    counts[c.severity] += 1;
    counts.total += 1;
  }

  const unsupported: UnsupportedConflictClass[] = [
    ...(ext
      ? [
          { class: "leader_target_intent", reason: "A leader ending on linework is treated as ending on its target; the scene does not say which item the leader was meant to point at, so a leader that ends on the wrong item is not caught." },
          { class: "leader_geometry_clearance", reason: "Clearance between a leader and drawn geometry is not checked: without the intended target, a leader nearing its own target cannot be told from one grazing something else." },
          { class: "fill_draw_order", reason: "Whether a fill is drawn over or under text is not read from the scene's order; text over a dark fill is reported as if the text were on top." },
          { class: "plan_and_section_symbols", reason: "Model-element symbols and linework in plans and sections are not attributed to items; they are seen as unattributed linework." },
          { class: "tag_outline_when_turned", reason: "A tag's box is the axis-aligned box of its item; a turned tag's true outline is smaller, so its findings are approximate." },
        ]
      : [
          { class: "leader_linework", reason: "Not analysed in standard coverage. Request `extended` to report a leader crossing drawn geometry." },
          { class: "tags_and_symbol_markers", reason: "Not analysed in standard coverage. Request `extended` for tag boxes and symbol linework." },
          { class: "annotation_over_filled_regions", reason: "Not analysed in standard coverage. Request `extended`." },
          { class: "dimension_to_dimension", reason: "Not analysed in standard coverage. Request `extended`." },
        ]),
    { class: "sheet_level_annotations", reason: "Only the annotations inside a view are analysed. Items placed directly on a sheet are outside it." },
    ...(turned ? [{ class: "model_coordinates", reason: "The view is turned, so conflicts are located in paper millimetres only." }] : []),
    ...(ext && turned ? [{ class: "tags", reason: "Tag boxes are not analysed in a turned view." }] : []),
    ...(view.viewType !== "detail" ? [{ class: "linework_attribution", reason: "Linework is attributed to items only in detail views; in other views it is reported as unattributed." }] : []),
    ...(otherAnnotationPrims > 0 ? [{ class: "other_annotation_primitives", reason: `${otherAnnotationPrims} primitives belong to annotations that are not notes or dimensions and were not analysed.` }] : []),
  ];

  const inventory: AnnotationInventoryEntry[] | undefined = options.includeInventory
    ? [
        ...annot.map((s): AnnotationInventoryEntry => ({ itemId: s.owner, role: s.role, paperMm: [pr(s.a), pr(s.b)] })),
        ...texts.map((t): AnnotationInventoryEntry => ({ itemId: t.owner, role: t.role, text: t.text, paperMm: t.quad.map(pr), ...(t.masked ? { masked: true } : {}) })),
        ...fills.map((f): AnnotationInventoryEntry => ({ itemId: f.itemId, role: "fill", paperMm: f.poly.map(pr) })),
      ]
    : undefined;

  return {
    viewId: view.id,
    ...(options.sheetId ? { sheetId: options.sheetId } : {}),
    scale: frame.scale,
    turned,
    clean: conflicts.every((c) => c.severity === "info"),
    coverage: ext ? "extended" : "standard",
    ...(ruleList.length > 0 ? { clearanceRules: rules } : {}),
    counts,
    conflicts,
    analyzed: {
      notes: noteItems.size,
      leaderSegments: annot.filter((s) => s.role === "leader").length,
      dimensions: dimensionItems.size,
      textBoxes: texts.length,
      lineworkSegments: lines.length,
      attributedLinework: attributed,
      ambiguousLinework: ambiguousLines,
      tagBoxes,
      fills: fills.length,
      leaderTips: [...tips.values()].reduce((a, l) => a + l.length, 0),
      ...(anchoredCount > 0 ? { anchoredLeaders: anchoredCount } : {}),
    },
    excluded: anchoredTerminations > 0 ? { ...excluded, anchoredTerminations } : excluded,
    unsupported,
    ...(inventory ? { inventory } : {}),
  };
}

/** True when a scene line is one edge of the region's own outline (rather than a hatch line inside it). */
function isRegionEdge(region: DrawingItem, p: Extract<Primitive, { kind: "line" }>, frame: { readonly center: Vec2; readonly scale: number }, crop: { readonly min: Vec2; readonly max: Vec2 }): boolean {
  const cx = (crop.min.x + crop.max.x) / 2;
  const cy = (crop.min.y + crop.max.y) / 2;
  const toPaper = (pt: Vec2): Vec2 => ({ x: frame.center.x + (pt.x - cx) / frame.scale, y: frame.center.y - (pt.y - cy) / frame.scale });
  const pts = region.points.map(toPaper);
  const k = segKey(p.a, p.b);
  for (let i = 0; i < pts.length; i++) if (segKey(pts[i] as Vec2, pts[(i + 1) % pts.length] as Vec2) === k) return true;
  return false;
}
