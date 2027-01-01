/**
 * Print Proof: a printed sheet checked against the model that printed it.
 *
 * MutinyBIM draws its own sheets, so the answer key is free. `sheetProof`
 * reads each viewport of a sheet exactly as the sheet prints it, works out
 * which model element or drawing item printed each piece of text, and reports
 * where the paper says something the model does not:
 *
 * - `collision`: two printed labels (tags, marks, space labels, dimension
 *   text, notes) land on top of each other (#718), or a sheet note covers
 *   a viewport title, north arrow, schedule text or words in a sheet table.
 *   Full proof also reports overlapping sheet tables, once per pair.
 *   Their boxes cross by at least 1 mm both ways, or one is at least half
 *   covered. A sheet note also collides when the centerline of a printed
 *   line crosses at least 1 mm of a shaded 3D face. A solid horizontal
 *   sheet line crossing at least 1 mm of a schedule word also collides. `tight`: two text boxes
 *   cross by 0.3 to 1 mm, touching rather than illegible. Text boxes are
 *   estimated from the kernel's glyph widths, not measured from a font, so a
 *   near miss can read as a hit and the other way round. A dimension whose
 *   number is covered by a filled area drawn after it is a collision too: it
 *   prints as a line with no number. A view where so
 *   many labels collide that its scale can't hold them is `dense`.
 * - `part_mark_omitted`: every candidate for an automatic part mark fell
 *   outside the annotation crop. Deliberately hidden marks are excluded.
 * - `label_off_host`: a space's or room's label prints outside its own
 *   outline (#746), unless a leadered tag points back to it. Or a tag names a
 *   space on a level the plan doesn't show, with or without a leader.
 * - `value_mismatch`: a printed value disagrees with the model: an authored
 *   tag's text vs its host's mark, a tag printing "?" because its host has no
 *   value, a list-schedule cell the evaluated schedule holds but the paper
 *   doesn't print. Title-block fields set but not printed are the
 *   `title-field-not-printing` lint rule's job (bim-lint), not repeated here.
 * - `unit_leak`: on a metric model, printed text still says feet, inches,
 *   square feet or linear feet (#659), each tagged by source: `generated`
 *   (the kernel formatted a model value), `typed` (words a person entered) or
 *   `nominal` (a trade size such as 4" PVC, a name in metric markets too).
 *   The words inside text boxes are read too: a note's are typed, a live
 *   diagram's labels and a field block's lines are the kernel's.
 * - `title_block_overflow`: a title block value that does not fit its slot
 *   even wrapped and shrunk to the legible minimum (`title-block-fit.ts`),
 *   so it prints cut short with "…". The sheet is not issuable as drawn.
 *   A value that wrapped or shrank to fit is not a finding.
 * - `note_overhang`: a sheet or detail note, keynote list, table or other block prints outside the border or into the
 *   title strip.
 * - `faces_unordered`: a shaded view has so many surfaces passing through each
 *   other that they could not all be put in order (`paint-order.ts`).
 * - `moved_label_off_view`: a run's own label that a person moved doesn't
 *   print, because it or its entire run is outside the view's crop.
 * - `viewport_overhang`: a viewport's printed frame runs past the sheet's
 *   drawing area (inside the border, left of the title block), the same rule
 *   and words as the warning an edit gets (`frameOverhang`).
 * - `viewport_overlap`: two viewports' printed frames overlap (by more than
 *   0.5 mm both ways), e.g. a schedule whose footer notes or grand total run
 *   down onto the schedule placed under it.
 * - `schedule_overflow`: a split schedule has more rows than its sections
 *   have room for (the last one prints them all, past its height), or a
 *   section is too short for the headings and one row.
 *
 * Pure: it builds scenes and reads the model, and changes nothing.
 */
import { drawingCaps, withDrawingCapitals } from "../annotation/drawing-caps";
import { organizationOf } from "../organization/model";
import { drawTag, tagHasLeader } from "../annotation/annotations";
import { sheetDrawingBounds, sidePast, type SheetSide } from "../layout/sheet-layout";
import { boxToPaper, textBlockMaskRect, type TextBlock } from "../annotation/text-note";
import type { Rect } from "../crop";
import { printedNoteInk, printedSheetItems, type PrintedSheetItem } from "./printed-items";
import { elementLook, hiddenById } from "../categories/element";
import { documentIndex } from "../commands/views";
import { resolveViewElement, type DrawingItem, type Viewport } from "../documents";
import { fineLengthText, unitSystemOf } from "../display-units";
import { convexIntersection, signedPolygonArea } from "../placement/area-pieces";
import { viewFloorMm, viewLevelNames, viewModelLevel } from "../levels";
import { roomBody } from "../spaces/room-body";
import { elementLevel } from "../surfaces/faces";
import { elementsOfKind } from "../store";
import { formatScheduleCell } from "../schedules/cell-links";
import type { ScheduleTable } from "../schedules/schedule";
import { scheduleSectionProblems, scheduleViewportPaper } from "../schedules/sections";
import { scheduleViewPaper } from "../schedules/view";
import { spaceOutlines } from "../spaces/space-geometry";
import { spacesOnLevel } from "../spaces/space-index";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import { clipSegmentToPolygon, pointInPolygon } from "./polygon-clip";
import { OutlineGrid } from "../outline-grid";
import { modelFills, proofViewports, ProofViewports, tableCellLinesAt, viewportTextAt, withoutHiddenLines, type ProofViewport } from "./proof-viewports";
import { sheetPaintOrder, type Primitive, type SheetScene } from "./sheet";
import { estimatedTextBox, printedTextWidthMm } from "./printed-text";
import { draftingItemShown } from "../view-categories";
import { calloutHead, HEAD_RADIUS_MM } from "../annotation/callouts";
export { estimatedTextBox } from "./printed-text";
import { buildSheetSceneFor, drawView, printedIntersection, sheetViewportOverhangs, sheetViewportOverlaps, frameForViewport, modelToPaper, paperToModel, movedRunLabels, planAutoPartMarks, sheetViewports, spaceLabelAnchorInView, spaceLabelLines, type SheetDrawOptions, type ViewFrame } from "./views";

export type SheetProofKind = "collision" | "tight" | "label_off_host" | "value_mismatch" | "part_mark_omitted" | "unit_leak" | "title_block_overflow" | "viewport_overhang" | "viewport_overlap" | "schedule_overflow" | "note_overhang" | "faces_unordered" | "moved_label_off_view";

/** Where an imperial string on a metric sheet came from. */
export type UnitLeakSource = "generated" | "typed" | "nominal";

export interface SheetProofFinding {
  readonly kind: SheetProofKind;
  /** The elements, drawing items or views involved (a view id when the text has no model owner). */
  readonly ids: readonly string[];
  /** Paper mm on the sheet. */
  readonly at: Vec2;
  readonly message: string;
  /** Unit leaks: who wrote the imperial text. */
  readonly source?: UnitLeakSource;
  /** The view containing an omitted mark or both colliding labels. */
  readonly viewId?: string;
  /** Collisions and tight pairs inside a dense view (see `SheetProofView.dense`). */
  readonly dense?: boolean;
}

/** One viewport's labels: how many print, how many sit in a collision, and whether it is too dense for its scale. */
export interface SheetProofView {
  readonly viewId: string;
  readonly labels: number;
  readonly crowded: number;
  /** At least DENSE_VIEW_MIN_LABELS labels and DENSE_VIEW_CROWDED_SHARE of them in a collision: the scale can't hold them. */
  readonly dense: boolean;
}

export interface SheetProofResult {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly findings: readonly SheetProofFinding[];
  readonly counts: Readonly<Record<SheetProofKind, number>>;
  /** Distinct labels in at least one collision. */
  readonly crowdedLabels: number;
  readonly views: readonly SheetProofView[];
  /** With `callouts`: each callout whose head prints that its view is on no sheet, or gone. */
  readonly callouts?: readonly UnresolvedCallout[];
}

/** A printed callout whose view is on no sheet ("NOT ON A SHEET") or no longer exists ("VIEW REMOVED"). */
export interface UnresolvedCallout {
  readonly calloutId: string;
  /** The view the callout is drawn in. */
  readonly viewId: string;
  /** The view it points at, as stored; gone when `removed`. */
  readonly targetViewId: string;
  readonly removed: boolean;
  /** What prints beside the head; "" when the callout hides its label and only the head's "—" shows it. */
  readonly printed: string;
  /** Paper mm on the sheet. */
  readonly at: Vec2;
}

export interface SheetProofOptions extends Partial<Pick<SheetDrawOptions, "projectName" | "projectNumber" | "firmName" | "backgrounds">> {
  /** Boxes must overlap by more than this to count at all, paper mm (default 0.3). */
  readonly overlapToleranceMm?: number;
  /** Keep the complete native drawing when the caller also needs the print, for example to hash it. */
  readonly preparePrint?: boolean;
  /** Only the label checks (collision, tight): skips schedule value checks, hosts and units. */
  readonly labelsOnly?: boolean;
  /** With `labelsOnly`, also find a room or space label printed outside its own outline (`label_off_host`). */
  readonly labelHosts?: boolean;
  /** Also list the callouts that print an unresolved head (`callouts`). Set-mode proof asks; merge checks don't. */
  readonly callouts?: boolean;
}

type TextPrim = Extract<Primitive, { kind: "text" }>;

type OwnerKind = "tag" | "space_label" | "part_mark" | "dimension" | "note" | "grid" | "element_tag" | "view" | "sheet_block";

type LabelBox = Pick<PrintedText, "poly" | "box">;

interface PrintedText {
  /** Unmasked notes use their printed lines inside the box used for sorting. */
  readonly lines?: readonly LabelBox[];
  readonly text: string;
  readonly poly: readonly Vec2[];
  readonly center: Vec2;
  readonly box: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  /** Element or drawing item that printed it; null: the view itself (marks, level heads, unattributed). */
  readonly owner: string | null;
  readonly ownerKind: OwnerKind;
  readonly viewId: string | null;
  /** Viewport index on the sheet; -1 for sheet-level text. */
  readonly vp: number;
  readonly cellLines?: readonly string[];
  /** A schedule cell's row: the elements it lists. */
  readonly rowIds?: readonly string[];
}

const DEFAULT_TOLERANCE_MM = 0.3;
/** Boxes crossing this far both ways (paper mm) collide. */
export const COLLISION_DEPTH_MM = 1.0;
/** A label this much covered by another collides, however shallow the crossing. */
export const COLLISION_COVERED_SHARE = 0.5;
/** A view is dense when it prints at least this many labels... */
export const DENSE_VIEW_MIN_LABELS = 40;
/** ...and at least this share of them collide. */
export const DENSE_VIEW_CROWDED_SHARE = 0.3;
const key = (text: string, at: Vec2) => `${text}|${at.x.toFixed(2)}|${at.y.toFixed(2)}`;

function bboxOf(poly: readonly Vec2[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function centerOf(poly: readonly Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / poly.length, y: y / poly.length };
}

/** Penetration depth of two convex polygons by separating axes (<= 0: apart). */
function penetration(a: readonly Vec2[], b: readonly Vec2[]): number {
  let least = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      if (!p || !q) continue;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 1e-9) continue;
      const nx = -(q.y - p.y) / len;
      const ny = (q.x - p.x) / len;
      let aMin = Infinity;
      let aMax = -Infinity;
      let bMin = Infinity;
      let bMax = -Infinity;
      for (const v of a) {
        const d = v.x * nx + v.y * ny;
        if (d < aMin) aMin = d;
        if (d > aMax) aMax = d;
      }
      for (const v of b) {
        const d = v.x * nx + v.y * ny;
        if (d < bMin) bMin = d;
        if (d > bMax) bMax = d;
      }
      const over = Math.min(aMax, bMax) - Math.max(aMin, bMin);
      if (over < least) least = over;
      if (least <= 0) return least;
    }
  }
  return least;
}

function printed(t: TextPrim, owner: string | null, ownerKind: OwnerKind, viewId: string | null, vp: number): PrintedText {
  const poly = estimatedTextBox(t);
  return { text: t.text, poly, center: centerOf(poly), box: bboxOf(poly), owner, ownerKind, viewId, vp };
}

/**
 * What a text box prints, grouped by paragraph so soft-wrapped lines (e.g.
 * "Length 10" followed by "ft") stay joined for unit-leak checks. Its words are
 * laid out in the box rather than drawn as text primitives, so the unit check
 * reads them here. Only a stored note holds words a person typed. A field
 * block's filled-in template and a live diagram's labels are laid out by the
 * kernel from the model, so they are traced like the rest of its untraced text.
 * A list number or bullet is not part of the words.
 */
function blockLines(model: ModelState, block: TextBlock, viewId: string | null, vp: number): PrintedText[] {
  const item = elementOf(model, block.itemId);
  const note = item?.kind === "drawing_item" && item.shape === "text";
  const byParagraph = new Map<number, { parts: string[]; minX: number; minY: number; maxX: number; maxY: number }>();
  for (const line of block.layout.lines) {
    const text = line.pieces.filter((p) => !p.marker).map((p) => p.text).join("").trim();
    if (!text) continue;
    const entry = byParagraph.get(line.paragraph);
    if (entry) {
      entry.parts.push(text);
      entry.minX = Math.min(entry.minX, line.left);
      entry.minY = Math.min(entry.minY, line.top);
      entry.maxX = Math.max(entry.maxX, line.right);
      entry.maxY = Math.max(entry.maxY, line.top + line.height);
    } else {
      byParagraph.set(line.paragraph, { parts: [text], minX: line.left, minY: line.top, maxX: line.right, maxY: line.top + line.height });
    }
  }
  const out: PrintedText[] = [];
  for (const p of byParagraph.values()) {
    const poly = [
      { x: p.minX, y: p.minY },
      { x: p.maxX, y: p.minY },
      { x: p.maxX, y: p.maxY },
      { x: p.minX, y: p.maxY },
    ].map((pt) => boxToPaper(block, pt));
    out.push({ text: p.parts.join(" "), poly, center: centerOf(poly), box: bboxOf(poly), owner: note ? block.itemId : null, ownerKind: note ? "note" : "view", viewId, vp });
  }
  return out;
}

/** Where a printed box runs past a side: its corner there. */
function cornerAt(box: Rect, side: SheetSide): Vec2 {
  return { x: side === "right" ? box.max.x : box.min.x, y: side === "bottom" ? box.max.y : box.min.y };
}

/** What a sheet's own list, table or block is called in a finding. */
function blockName({ item, text }: PrintedSheetItem): string {
  const kind = item.block?.table?.kind;
  const noun = kind === "keynotes" ? "Keynote list" : kind === "legend" ? "Legend" : kind === "spec_sheet" ? "Specification" : text ? "Text block" : "Table";
  return item.block?.title ? `${noun} "${item.block.title}"` : noun;
}

function noteBox(origin: Vec2, w: number, h: number, rotation: number): Vec2[] {
  const rad = (rotation * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ].map((p) => ({ x: origin.x + p.x * c - p.y * s, y: origin.y + p.x * s + p.y * c }));
}

/** Keep one label per note. A white mask covers the gaps between lines too. */
function noteLabel(block: TextBlock, viewId: string | null, vp: number, item?: Pick<PrintedSheetItem, "box" | "lines">): PrintedText {
  const label = { text: "note", owner: block.itemId, ownerKind: "note" as const, viewId, vp };
  const mask = block.mask && textBlockMaskRect(block);
  if (mask) {
    const poly = noteBox(boxToPaper(block, mask), mask.width, mask.height, block.rotation);
    return { ...label, poly, center: centerOf(poly), box: bboxOf(poly) };
  }
  const ink = item ?? printedNoteInk(block);
  const lines = ink?.lines ?? [];
  const poly = lines[0] ?? [];
  if (lines.length === 1) return { ...label, poly, center: centerOf(poly), box: bboxOf(poly) };
  const box = ink ? bboxOf([ink.box.min, ink.box.max]) : bboxOf([block.origin]);
  const byTop = lines.map(line => ({ poly: line, box: bboxOf(line) })).sort((a, b) => a.box.minY - b.box.minY);
  return { ...label, poly, center: block.origin, box, lines: byTop };
}

const nameOfHost = (host: BimElement): string => ("name" in host && typeof host.name === "string" ? host.name : host.id);

/** Whether a room or space is on the level a plan shows, or tall enough to reach it from below. One with no known level isn't judged. */
function onViewFloor(model: ModelState, view: ViewElement, host: BimElement): boolean {
  const names = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
  const own = elementLevel(model.elements, host);
  const name = own?.name ?? host.partition?.level;
  if (!names || !name || names.has(name)) return true;
  const shown = viewFloorMm(model, view.props?.level, view.props?.levelElevationMm);
  if (!own || shown === null) return false;
  const body = host.kind === "room" ? roomBody(host) : null;
  const floor = own.elevationMm + (body?.floorOffsetMm ?? 0);
  const height = host.kind === "space" ? host.ceilingHeightMm : body?.heightMm;
  return height != null && floor <= shown && floor + height > shown;
}

const isPlan = (v: ViewElement) => v.viewType === "floor_plan" || v.viewType === "ceiling_plan";

/** Imperial units in printed text, by family. */
const IMPERIAL: ReadonlyArray<{ readonly family: string; readonly re: RegExp }> = [
  { family: "ft-in", re: /\d\s*['′]\s*-?\s*\d+(?:\s+\d+\/\d+)?\s*["″]/ },
  { family: "sq ft", re: /\d\s*(?:SF|SQ\.?\s*FT|ft²|ft2|sq\.?\s*ft)(?![A-Za-z0-9])/i },
  { family: "LF", re: /\d\s*LF\b/ },
  { family: "feet", re: /\d\s*['′](?![\w'])|\d\s*(?:FT|ft|feet|FEET)\b/ },
  // "in. w.g." / "in. w.c." is a pressure, not a length (rate and pressure units are their own family, #659 leaves them out).
  { family: "inches", re: /\d\s*["″]|\d\s*(?:in\.|IN\.|inch(?:es)?|INCH(?:ES)?)(?!\s*w\.?\s*[gc])/i },
];

/** Angles in degrees, minutes and seconds (`N 90°00'00" E`): the same marks as feet and inches, and no length. */
// Allow spaces in compass bearings. A freestanding degree value followed
// by a separate length (e.g. a bend and its offset) must keep that length.
const DMS_ANGLE = /\b[NS]\s*\d{1,3}\s*°\s*[0-5]?\d(?:\.\d+)?\s*['′](?:\s*[0-5]?\d(?:\.\d+)?\s*["″])?\s*[EW]\b|\d{1,3}°[0-5]?\d(?:\.\d+)?['′](?:[0-5]?\d(?:\.\d+)?["″])?/gi;

/** The imperial unit family a printed string uses, or null. */
export function imperialUnitIn(text: string): string | null {
  const lengths = text.replace(DMS_ANGLE, "°");
  for (const { family, re } of IMPERIAL) if (re.test(lengths)) return family;
  return null;
}

function elementOf(model: ModelState, id: string | null): BimElement | undefined {
  if (!id) return undefined;
  const el = model.elements[id];
  return el && !("deleted" in el && el.deleted) ? el : undefined;
}

function hostOutlines(model: ModelState, el: BimElement | undefined): Array<readonly Vec2[]> {
  if (!el) return [];
  if (el.kind === "space") return spaceOutlines(model.elements, el);
  if (el.kind === "room") return el.outline.length >= 3 ? [el.outline] : [];
  return [];
}

function describe(t: PrintedText): string {
  const where = t.owner ? `${t.ownerKind.replace("_", " ")} ${t.owner}` : t.rowIds?.length ? `schedule ${t.viewId} row ${t.rowIds[0]}` : t.viewId ? `view ${t.viewId}` : "sheet";
  return `"${t.text}" (${where})`;
}

/**
 * Check one printed sheet against the model: overlapping labels, labels off
 * their space, printed values that disagree with the model, and imperial
 * units on a metric model. Each finding names the sheet's items and where on
 * the paper (mm) to look.
 */
export function sheetProof(model: ModelState, sheetId: string, opts: SheetProofOptions = {}): SheetProofResult {
  return withDrawingCapitals(organizationOf(model).printCapitals, () => proofInScope(model, sheetId, opts));
}

function proofInScope(model: ModelState, sheetId: string, opts: SheetProofOptions): SheetProofResult {
  const sheet = model.elements[sheetId];
  if (!sheet || sheet.kind !== "sheet" || sheet.deleted) throw new Error(`Sheet ${sheetId} does not exist`);
  const tol = opts.overlapToleranceMm ?? DEFAULT_TOLERANCE_MM;
  const drawOpts: SheetDrawOptions = { projectName: opts.projectName ?? "", ...(opts.projectNumber ? { projectNumber: opts.projectNumber } : {}), ...(opts.firmName ? { firmName: opts.firmName } : {}), ...(opts.backgrounds ? { backgrounds: opts.backgrounds } : {}) };
  const findings: SheetProofFinding[] = [];
  const labels: PrintedText[] = [];
  const allTexts: PrintedText[] = [];
  const sheetInk: PrintedText[] = [];
  const noteLines: PrintedText[] = [];
  const viewTextKeys = new Set<string>();
  const index = documentIndex(model);
  const callouts: UnresolvedCallout[] = [];

  const collected = new ProofViewports();
  const sceneOptions = { ...drawOpts, includeMarkups: true, [proofViewports]: collected, [withoutHiddenLines]: !opts.preparePrint };
  const scene = buildSheetSceneFor(model, sheetId, sceneOptions);
  const sheetItems = printedSheetItems(model, sheet, scene);
  const area = sheetDrawingBounds(sheet);
  const overhangs = opts.labelsOnly ? [] : sheetViewportOverhangs(model, sheetId);
  // A frame already reported by Print Proof needs no second warning for its contents.
  const pastBorder = new Set(overhangs.filter(o => !o.at).map(o => o.viewportId));
  const hasSheetNotes = sheetItems.some(item => item.lines?.length);
  const crossed = new Set<PrintedText>();
  const checkRule = scheduleRules(index.itemsByOwner.get(sheet.id) ?? [], sheetItems, tol, findings, crossed);

  // A cached sheet has no per-viewport boundaries or original text blocks.
  function drawForProof(viewport: Viewport, rawView: ViewElement): ProofViewport {
    const frame = frameForViewport(model, viewport, rawView);
    const prims: Primitive[] = [];
    const tags: Parameters<typeof drawView>[1] = [];
    const blocks: NonNullable<Parameters<typeof drawView>[6]> = [];
    const drawn = drawView(prims, tags, model, rawView, frame, drawOpts.backgrounds?.[rawView.id] ?? [], blocks, undefined, [], undefined, undefined, true);
    const texts = prims.filter((p): p is TextPrim => p.kind === "text");
    return { ...drawn, frame, texts, tags, blocks };
  }

  // Grid labels are the same for every view on the sheet: read them once, on the first view that needs them.
  let grids: ReadonlyMap<string, string> | undefined;
  const viewIds: string[] = [];
  // Keep frames only when the real print omitted a mark. Reuse its decisions
  // for cached and freshly drawn sheets without replaying mark placement.
  const markFrames = !opts.labelsOnly && scene.unresolvedPartMarks?.length ? new Map<string, ViewFrame>() : undefined;
  const shaded: { view: ViewElement; faces: readonly Primitive[] }[] = [];
  let vpIndex = 0;
  for (const { viewport, view: rawView } of sheetViewports(model, sheet)) {
    const vp = vpIndex++;
    const view = resolveViewElement(model.elements, rawView);
    const { frame, texts, tags, blocks, facesUnordered, [modelFills]: faces } = collected.get(viewport) ?? drawForProof(viewport, rawView);
    if (hasSheetNotes && faces) shaded.push({ view, faces });
    markFrames?.set(view.id, frame);
    for (const t of texts) viewTextKeys.add(key(t.text, t.at));
    if (opts.callouts) unresolvedCallouts(model, [...new Set([rawView.id, view.id])].flatMap((id) => index.itemsByOwner.get(id) ?? []), view, frame, texts, callouts);
    if (facesUnordered && !opts.labelsOnly) {
      findings.push({ kind: "faces_unordered", ids: [rawView.id], viewId: rawView.id, at: round(frame.center), message: `Too many surfaces in view ${rawView.id} pass through each other to put in order, so a far one may print over a near one. Hide the parts that overlap, crop the view tighter, or print it in the hidden line style.` });
    }

    if (!opts.labelsOnly) {
      for (const l of movedRunLabels(model, rawView, frame)) {
        const run = l.result === "outside_crop" ? model.elements[l.runId] : undefined;
        if (run?.kind !== "run_segment") continue;
        const at = modelToPaper(frame, { x: (run.start.x + run.end.x) / 2, y: (run.start.y + run.end.y) / 2 });
        findings.push({
          kind: "moved_label_off_view", ids: [l.runId], viewId: rawView.id, at: round(at),
          message: `The ${l.label === "size" ? "size" : `code${l.which === undefined || l.which === 1 ? "" : ` ${l.which}`}`} label of run ${run.id} doesn't print because the label or its run is outside the crop of view ${rawView.name}. Move it closer, put it back (documents.resetRunLabel), or widen the crop.`,
        });
      }
    }

    if (view.viewType === "schedule") {
      // Lint needs schedule ink only where a sheet note or rule could cover it.
      if (opts.labelsOnly && !hasSheetNotes && !checkRule) continue;
      const reported = new Set<string>();
      const rows = opts.labelsOnly ? [] : scheduleProof(model, view, frame, texts, findings);
      texts.forEach((t, i) => {
        const rowIds = rows[i];
        const cell = { ...printed(t, null, "view", view.id, vp), ...(rowIds ? { rowIds } : {}) };
        checkRule?.(view, reported, t, cell);
        if (hasSheetNotes && t.text.trim()) sheetInk.push(cell);
        if (!opts.labelsOnly) allTexts.push(cell);
      });
      continue;
    }

    grids ??= gridIdsByLabel(model);
    const owners = attribute(model, view, rawView, frame, texts, tags, index.itemsByOwner.get(view.id) ?? [], grids);
    texts.forEach((t, i) => {
      const o = owners[i];
      if (!o) throw new Error(`No owner was worked out for the text "${t.text}" in view ${view.id}.`);
      const pt = printed(t, o.owner, o.kind, view.id, vp);
      allTexts.push(pt);
      labels.push(pt);
    });
    for (const b of blocks) {
      // A note edited after placement can outgrow a fixed detail frame. Check the
      // actual lines in paper coordinates, leaving blank space and masks out.
      const check = !opts.labelsOnly && view.viewType === "detail" && !pastBorder.has(viewport.id);
      const ink = check ? printedNoteInk(b) : null;
      labels.push(noteLabel(b, view.id, vp, ink ?? undefined));
      if (!ink) continue;
      const side = sidePast(ink.box, area);
      if (side) findings.push({
        kind: "note_overhang", ids: [b.itemId, viewport.id], viewId: view.id, at: round(cornerAt(ink.box, side)),
        message: `A note in "${view.name}" on sheet ${sheet.number} prints past the ${side} of the drawing area. Move the view or reflow the note.`,
      });
    }

    viewIds[vp] = view.id;
    if (isPlan(view) && (!opts.labelsOnly || opts.labelHosts)) labelOffHost(model, view, frame, labels.filter((l) => l.vp === vp), findings);
    if (opts.labelsOnly) continue;
    tagValueProof(model, view, labels.filter((l) => l.vp === vp), tags, findings);
  }

  // The whole printed sheet (titles, title block, sheet tables) for units; sheet notes join the overlap check below.
  for (const p of scene.primitives) {
    if (p.kind !== "stroke" || !p.markupLabel?.coversText) continue;
    const label = p.markupLabel;
    findings.push({
      kind: "collision", ids: label.markupIds ?? [sheetId], at: round(label.at),
      message: "A review label covers printed text. Move the markup before printing the check set.",
    });
  }
  coveredDimensions(model, scene, findings);
  const bySheetItem = new Map<string, PrintedSheetItem>(sheetItems.map(item => [item.item.id, item]));
  for (const p of scene.primitives) {
    if (p.kind !== "text") continue;
    if (hasSheetNotes && p.text.trim()) {
      const annotation = viewportTextAt.get(p.at);
      if (annotation?.arrow) {
        const { min, max } = annotation.arrow;
        const poly = noteBox(min, max.x - min.x, max.y - min.y, 0);
        sheetInk.push({ text: "north arrow", poly, center: centerOf(poly), box: bboxOf(poly), owner: null, ownerKind: "view", viewId: annotation.viewId, vp: -1 });
      } else if (annotation) sheetInk.push(printed(p, null, "view", annotation.viewId, -1));
      else if (p.noteId) {
        // A ruled table prints its words as individual primitives. A regular
        // note already contributes its lines below, and blank cells have no ink.
        const block = bySheetItem.get(p.noteId);
        if (block && !block.text) sheetInk.push(printed(p, p.noteId, "sheet_block", null, -1));
      }
    }
    if (viewTextKeys.has(key(p.text, p.at))) continue;
    allTexts.push({ ...printed(p, null, "view", null, -1), cellLines: tableCellLinesAt.get(p.at) });
  }
  const viewNotes = new Map<string | null, PrintedText>();
  for (const l of labels) if (l.ownerKind === "note") viewNotes.set(l.owner, l);
  for (const b of scene.textBlocks ?? []) {
    const inView = viewNotes.get(b.itemId);
    if (!inView) {
      const item = bySheetItem.get(b.itemId);
      const label = noteLabel(b, null, -1, item);
      labels.push(label);
      if (sheetInk.length && item) {
        // A white mask can hide a cell even where a short line leaves the paper blank.
        if (b.mask) noteLines.push(label);
        else for (const poly of item.lines ?? []) {
          noteLines.push({ text: "note", poly, center: centerOf(poly), box: bboxOf(poly), owner: b.itemId, ownerKind: "note", viewId: null, vp: -1 });
        }
      }
    }
    // Units read every text box the finished sheet prints, a view's and the sheet's own. A note the sheet turned into a table is not among them: its cells are text primitives, read above.
    if (!opts.labelsOnly) allTexts.push(...blockLines(model, b, inView?.viewId ?? null, inView?.vp ?? -1));
  }

  const crowded = overlaps(labels, sheetInk, noteLines, tol, findings);
  for (const cell of crossed) crowded.add(cell);
  if (shaded.length) {
    const hits = notesOnFaces(sheetItems, shaded, tol, findings);
    for (const label of labels) if (label.ownerKind === "note" && label.owner && hits.has(label.owner)) crowded.add(label);
  }
  const views: SheetProofView[] = [];
  viewIds.forEach((viewId, vp) => {
    if (!viewId) return;
    const mine = labels.filter((l) => l.vp === vp && l.ownerKind !== "note");
    const hit = mine.filter((l) => crowded.has(l)).length;
    views.push({ viewId, labels: mine.length, crowded: hit, dense: mine.length >= DENSE_VIEW_MIN_LABELS && hit >= DENSE_VIEW_CROWDED_SHARE * mine.length });
  });
  const denseIds = new Set(views.filter((v) => v.dense).map((v) => v.viewId));
  for (const [i, f] of findings.entries()) {
    if ((f.kind === "collision" || f.kind === "tight") && f.viewId && denseIds.has(f.viewId)) findings[i] = { ...f, dense: true };
  }
  if (!opts.labelsOnly && unitSystemOf(model) === "metric") {
    const authored = authoredTagTexts(model);
    for (const t of allTexts) {
      const family = imperialUnitIn(t.text);
      if (!family) continue;
      const ids = t.rowIds && t.rowIds.length > 0 ? [...t.rowIds.slice(0, 3), t.viewId ?? sheetId] : [t.owner ?? t.viewId ?? sheetId];
      const source = leakSource(t, authored);
      findings.push({ kind: "unit_leak", ids, at: round(t.center), message: `metric model prints ${family} (${source}): ${describe(t)}`, source });
    }
  }

  if (!opts.labelsOnly) {
    for (const mark of scene.unresolvedPartMarks ?? []) {
      if (!mark.viewId) continue;
      const frame = markFrames?.get(mark.viewId);
      const part = model.elements[mark.partId];
      if (!frame || part?.kind !== "part") continue;
      findings.push({
        kind: "part_mark_omitted", ids: [mark.partId], viewId: mark.viewId,
        at: round(modelToPaper(frame, part.position)),
        message: `Part mark "${mark.text}" did not print on sheet ${sheet.number}. None of the ${mark.candidatesTried} positions fit. Widen the annotation crop or place a tag.`,
      });
    }
    // Text heights and available slot widths can be smaller than the paper ruler step.
    const units = unitSystemOf(model);
    // The title block's own values: one finding per value that cannot fit its slot even at the legible minimum.
    for (const fit of scene.titleBlockFits ?? []) {
      if (fit.fits) continue;
      findings.push({
        kind: "title_block_overflow",
        ids: [sheetId],
        at: round(fit.at),
        message: `title block ${fit.field.replace(/_/g, " ")} "${fit.text}" does not fit its ${fineLengthText(fit.widthMm, units)} slot even at ${fineLengthText(fit.size, units)} text; it prints as "${fit.lines.join(" ")}". Shorten it, or use a title block with a wider slot.`,
      });
    }
    for (const o of overhangs) {
      const vp = model.elements[o.viewportId];
      const at = round(o.at ?? (vp?.kind === "viewport" ? vp.center : { x: 0, y: 0 }));
      findings.push({ kind: "viewport_overhang", ids: [o.viewportId, o.viewId], at, viewId: o.viewId, message: o.message });
    }
    for (const o of sheetViewportOverlaps(model, sheetId)) {
      findings.push({ kind: "viewport_overlap", ids: [...o.viewportIds, ...o.viewIds], at: round({ x: (o.box.min.x + o.box.max.x) / 2, y: (o.box.min.y + o.box.max.y) / 2 }), message: o.message });
    }
    const split = new Map(sheetViewports(model, sheet).filter(({ viewport, view }) => viewport.scheduleSection && view.viewType === "schedule").map(({ view }) => [view.id, view]));
    for (const view of split.values()) {
      for (const problem of scheduleSectionProblems(model, view)) {
        const vp = model.elements[problem.viewportId];
        if (problem.sheetId !== sheetId || vp?.kind !== "viewport") continue;
        findings.push({ kind: "schedule_overflow", ids: [problem.viewportId, view.id], at: round(vp.center), viewId: view.id, message: problem.message });
      }
    }
    // A table fills its entire printed rectangle. Check the same footprints as
    // inspectSheetLayout, even without sheet notes or coincident cell text.
    const tables = sheetItems.filter(p => !p.text && p.item.shape === "field_block")
      .sort((a, b) => a.box.min.x - b.box.min.x);
    for (const [i, a] of tables.entries()) {
      for (let j = i + 1; j < tables.length; j++) {
        const b = tables[j];
        if (!b || b.box.min.x >= a.box.max.x) break;
        const hit = printedIntersection([a.box], [b.box], Math.max(0, tol));
        if (!hit) continue;
        findings.push({
          kind: "collision", ids: [a.item.id, b.item.id],
          at: round({ x: (hit.min.x + hit.max.x) / 2, y: (hit.min.y + hit.max.y) / 2 }),
          message: `${blockName(a)} and ${blockName(b)} overlap on sheet ${sheet.number}. Move the tables apart.`,
        });
      }
    }
    for (const printed of sheetItems) {
      const side = sidePast(printed.box, area);
      if (!side) continue;
      findings.push({
        kind: "note_overhang", ids: [printed.item.id], at: round(cornerAt(printed.box, side)),
        message: printed.item.shape === "text" && printed.text
          ? `Note on sheet ${sheet.number} prints beyond the border or into the title block. Move the note or narrow its text box.`
          : `${blockName(printed)} on sheet ${sheet.number} runs past the ${side} of the drawing area, beyond the border or into the title block. Move it, shorten it, or continue it on another sheet.`,
      });
    }
  }

  const counts: Record<SheetProofKind, number> = { collision: 0, tight: 0, label_off_host: 0, value_mismatch: 0, part_mark_omitted: 0, unit_leak: 0, title_block_overflow: 0, viewport_overhang: 0, viewport_overlap: 0, schedule_overflow: 0, note_overhang: 0, faces_unordered: 0, moved_label_off_view: 0 };
  for (const f of findings) counts[f.kind] += 1;
  return { sheetId, sheetNumber: sheet.number, findings, counts, crowdedLabels: crowded.size, views, ...(opts.callouts ? { callouts } : {}) };
}

/**
 * The callouts in one placed view whose head prints that the view they point at is on no sheet or gone: the
 * "(NOT ON A SHEET)" or "VIEW REMOVED" beside the head, or, with the label hidden, the "—" in its lower half. Only
 * what printed counts: a callout the view hides or leaves off prints no text to find.
 */
function unresolvedCallouts(model: ModelState, items: readonly DrawingItem[], view: ViewElement, frame: ViewFrame, texts: readonly TextPrim[], out: UnresolvedCallout[]): void {
  const near = (want: string, at: Vec2, within: number): TextPrim | undefined => {
    let best: TextPrim | undefined;
    let bestD = within;
    for (const t of texts) {
      if (t.text !== want) continue;
      const d = Math.hypot(t.at.x - at.x, t.at.y - at.y);
      if (d <= bestD) [best, bestD] = [t, d];
    }
    return best;
  };
  for (const item of items) {
    const spec = item.callout;
    const headAt = item.points[2];
    if (item.shape !== "callout" || !draftingItemShown(view, item) || !spec || !headAt) continue;
    const live = calloutHead(model, spec);
    if (live.resolved) continue;
    const head = modelToPaper(frame, headAt);
    const name = live.viewName ? `${live.viewName} (NOT ON A SHEET)` : "VIEW REMOVED";
    // The label prints just right of the head (`drawCallout`); the head's lower half reads "—".
    const label = spec.showLabel !== false ? near(name, { x: head.x + HEAD_RADIUS_MM + 2, y: head.y }, HEAD_RADIUS_MM) : undefined;
    const mark = label ?? near(live.bottom, head, HEAD_RADIUS_MM);
    if (!mark) continue;
    out.push({ calloutId: item.id, viewId: view.id, targetViewId: spec.viewId, removed: !live.viewName, printed: label ? name : "", at: round(mark.at) });
  }
}

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });

/** Each grid's id by the label its bubble prints, from the kind index. */
function gridIdsByLabel(model: ModelState): Map<string, string> {
  const grids = new Map<string, string>();
  for (const el of elementsOfKind(model.elements, "grid")) grids.set(el.label, el.id);
  return grids;
}

/** Which element or drawing item printed each text of one view. */
function attribute(
  model: ModelState,
  view: ViewElement,
  rawView: ViewElement,
  frame: ViewFrame,
  texts: readonly TextPrim[],
  tags: readonly { readonly elementId: string; readonly text: string; readonly at: Vec2 }[],
  items: readonly BimElement[],
  grids: ReadonlyMap<string, string>,
): Array<{ owner: string | null; kind: OwnerKind }> {
  const toPaper = (p: Vec2) => modelToPaper(frame, p);
  const byKey = new Map<string, Array<{ owner: string; kind: OwnerKind }>>();
  const pushKey = (k: string, entry: { owner: string; kind: OwnerKind }) => {
    const list = byKey.get(k);
    if (list) list.push(entry);
    else byKey.set(k, [entry]);
  };
  // Drawing-item tags: replay each one alone and remember every occurrence in order so coincident tags keep distinct owners.
  for (const item of items) {
    if (item.kind !== "drawing_item" || item.shape !== "tag" || !item.tag || hiddenById(view.props, item.id)) continue;
    const prims: Primitive[] = [];
    try {
      drawTag({ model, view, toPaper, scale: frame.scale, prims }, item);
    } catch {
      continue;
    }
    for (const p of prims) if (p.kind === "text") pushKey(key(p.text, p.at), { owner: item.id, kind: "tag" });
  }
  for (const t of tags) {
    const k = key(t.text, t.at);
    if (!byKey.has(k)) pushKey(k, { owner: t.elementId, kind: "element_tag" });
  }

  // Default space labels: shared layout primitive transformed through the viewport's exact frame (rotation-aware).
  const spaceAt: Array<{ id: string; lines: ReadonlyArray<{ readonly up: string; readonly at: Vec2 }> }> = [];
  if (isPlan(view)) {
    const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
    if (level) {
      for (const space of spacesOnLevel(model.elements, level.id)) {
        if (!elementLook(model, view, space).visible) continue;
        const mid = spaceLabelAnchorInView(model, view, space);
        if (!mid) continue;
        const lines = spaceLabelLines(model, space, mid, frame.scale, frame.rotationDeg, view.props?.roomLabelFormat).map((l) => ({ up: drawingCaps(l.text.trim()), at: toPaper(l.at) }));
        if (lines.length > 0) spaceAt.push({ id: space.id, lines });
      }
    }
  }
  const marks = isPlan(view) ? safeMarks(model, rawView, frame) : [];

  return texts.map((t) => {
    if (t.noteId) return { owner: t.noteId, kind: "dimension" as const };
    const hits = byKey.get(key(t.text, t.at));
    const hit = hits && hits.length > 1 ? hits.shift() : hits?.[0];
    if (hit) return hit;
    const up = drawingCaps(t.text.trim());
    const space = spaceAt.find((s) => s.lines.some((l) => l.up === up && Math.hypot(l.at.x - t.at.x, l.at.y - t.at.y) < 0.05));
    if (space) return { owner: space.id, kind: "space_label" as const };
    const c = centerOf(estimatedTextBox(t));
    const mark = marks.find((m) => m.text === t.text && c.x >= m.box.min.x - 1 && c.x <= m.box.max.x + 1 && c.y >= m.box.min.y - 1 && c.y <= m.box.max.y + 1);
    if (mark) return { owner: mark.partId, kind: "part_mark" as const };
    const near = tags.find((g) => g.text === t.text && Math.hypot(g.at.x - t.at.x, g.at.y - t.at.y) < 6);
    if (near) return { owner: near.elementId, kind: "element_tag" as const };
    const grid = grids.get(t.text);
    if (grid && t.bold) return { owner: grid, kind: "grid" as const };
    return { owner: null, kind: "view" as const };
  });
}

/** Dimensions whose number prints under a filled area drawn after it (a loose white patch, a hatch's backing). */
function coveredDimensions(model: ModelState, scene: SheetScene, findings: SheetProofFinding[]): void {
  const numbers: Array<{ readonly id: string; readonly text: string; readonly at: Vec2; readonly spots: readonly Vec2[]; readonly box: PrintedText["box"]; covered: boolean }> = [];
  for (const p of sheetPaintOrder(scene).primitives) {
    if (p.kind === "text") {
      if (!p.noteId || !p.text.trim()) continue;
      const item = elementOf(model, p.noteId);
      if (item?.kind !== "drawing_item" || item.shape !== "dimension") continue;
      const poly = estimatedTextBox(p);
      const at = centerOf(poly);
      numbers.push({ id: p.noteId, text: p.text, at, spots: [at, ...poly.map((c) => ({ x: (c.x + at.x) / 2, y: (c.y + at.y) / 2 }))], box: bboxOf(poly), covered: false });
      continue;
    }
    if (p.kind !== "fill" || numbers.length === 0) continue;
    const box = bboxOf(p.points);
    const clip = p.clipId ? scene.clipRegions?.[p.clipId] : undefined;
    // A detail can crop the patch while leaving the dimension in the margin.
    const covers = (s: Vec2) => {
      if (!pointInPolygon(s, p.points)) return false;
      if (!clip) return true;
      if (clip.polygon && clip.polygon.length >= 3) return pointInPolygon(s, clip.polygon);
      return s.x >= clip.min.x && s.x <= clip.max.x && s.y >= clip.min.y && s.y <= clip.max.y;
    };
    for (const n of numbers) {
      if (n.covered || n.box.minX > box.maxX || n.box.maxX < box.minX || n.box.minY > box.maxY || n.box.maxY < box.minY) continue;
      // The middle and most of the points round it: a patch over one end leaves a number that can still be read.
      if (!covers(n.at) || n.spots.filter(covers).length < 4) continue;
      findings.push({
        kind: "collision", ids: [n.id], at: round(n.at),
        message: `A filled area drawn after dimension ${n.id} covers its number "${n.text}", so it prints as a line with no number. Delete the filled area and give the dimension its own opaque background, which always sits under its number.`,
      });
      n.covered = true;
    }
  }
}

/** Sheet lines print over viewports at their stored paper coordinates. Index just solid horizontal
 * drawing items so a schedule's own grid, a leader or a hatch can never become a rule here. */
function scheduleRules(items: readonly DrawingItem[], printedItems: readonly PrintedSheetItem[], tol: number, findings: SheetProofFinding[], crossed: Set<PrintedText>) {
  const rules = new OutlineGrid<{ outline: readonly Vec2[]; id: string; y: number; left: number; right: number }>(12, (poly, at) => pointInPolygon(at, poly));
  let any = false;
  for (const item of items) {
    if (item.shape !== "line" || (item.lineStyle?.pattern ?? "solid") !== "solid" || item.lineStyle?.colour?.toLowerCase() === "#ffffff") continue;
    const [a, b] = item.points;
    if (!a || !b || a.y !== b.y || a.x === b.x) continue;
    rules.add({ outline: [a, b], id: item.id, y: a.y, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x) });
    any = true;
  }
  if (!any) return;
  const masks = items.filter(item => item.shape === "region" && item.fill?.masking).map(item => item.points);
  for (const item of printedItems) if (item.text?.mask) masks.push(noteLabel(item.text, null, -1, item).poly);

  const maskGrid = masks.length ? new OutlineGrid(12, (poly, at) => pointInPolygon(at, poly), masks.map(outline => ({ outline }))) : undefined;

  // A mask can hide the midpoint but leave a substantial crossing on either side.
  // Merge clipped spans from left to right and mark one continuous, visible stretch.
  function crossing(left: number, right: number, y: number): Vec2 | undefined {
    const a = { x: left, y }, b = { x: right, y };
    const hidden = maskGrid?.candidates([a, b])
      .flatMap(mask => clipSegmentToPolygon(a, b, mask.outline))
      .sort(([p], [q]) => p.x - q.x);
    let start = left;
    if (hidden) for (const [from, to] of hidden) {
      if (from.x - start > tol && from.x - start >= COLLISION_DEPTH_MM) return { x: (start + from.x) / 2, y };
      start = Math.max(start, to.x);
    }
    if (right - start > tol && right - start >= COLLISION_DEPTH_MM) return { x: (start + right) / 2, y };
    return undefined;
  }

  return (view: ViewElement, reported: Set<string>, t: TextPrim, cell: PrintedText) => {
    if (t.rotate || !cell.text.trim()) return;
    const { minX, maxX, minY, maxY } = cell.box;
    for (const rule of rules.candidates(cell.poly)) {
      if (rule.y <= minY + tol || rule.y >= maxY - tol || rule.right <= minX || rule.left >= maxX) continue;
      // Keep whitespace between words usable. Locate the finding on the crossing itself.
      let x = minX;
      for (const part of cell.text.match(/\S+|\s+/g) ?? []) {
        const left = Math.max(rule.left, x);
        x += printedTextWidthMm(part, t.size, t.bold);
        const right = Math.min(rule.right, x);
        if (!part.trim() || right - left <= tol || right - left < COLLISION_DEPTH_MM) continue;
        const at = crossing(left, right, rule.y);
        if (!at) continue;
        // Count each struck label for lint, while giving one repair per line and schedule.
        crossed.add(cell);
        if (reported.has(rule.id)) break;
        findings.push({
          kind: "collision", ids: [rule.id, view.id], at: round(at),
          message: `A horizontal sheet line crosses "${cell.text}" in schedule "${view.name}". Move or shorten the line to clear the text.`,
        });
        reported.add(rule.id);
        break;
      }
    }
  };
}

/** Test the middle of each printed line against the actual clipped faces, including on a rotated note.
 * Index the few lines of sheet text, not every triangle. A note spanning many faces gets one finding per view. */
function notesOnFaces(items: readonly PrintedSheetItem[], shaded: readonly { view: ViewElement; faces: readonly Primitive[] }[], tol: number, findings: SheetProofFinding[]) {
  const lines = new OutlineGrid<{ outline: readonly Vec2[]; id: string; from: Vec2; to: Vec2 }>(12, (poly, at) => pointInPolygon(at, poly));
  for (const { item, lines: ink } of items) {
    if (item.shape !== "text") continue;
    for (const outline of ink ?? []) {
      const [a, b, c, d] = outline;
      if (a && b && c && d) lines.add({ outline, id: item.id, from: centerOf([a, d]), to: centerOf([b, c]) });
    }
  }
  const hits = new Set<string>();
  for (const { view, faces } of shaded) {
    const reported = new Set<string>();
    for (const face of faces) {
      if (face.kind !== "fill" || face.opacity === 0) continue;
      for (const line of lines.candidates(face.points)) {
        if (reported.has(line.id)) continue;
        for (const [a, b] of clipSegmentToPolygon(line.from, line.to, face.points)) {
          const crossed = Math.hypot(a.x - b.x, a.y - b.y);
          if (crossed <= tol || crossed < COLLISION_DEPTH_MM) continue;
          findings.push({
            kind: "collision", ids: [line.id, view.id], at: round(centerOf([a, b])),
            message: `A sheet note crosses a shaded face in 3D view "${view.name}". Move the note to clear paper.`,
          });
          reported.add(line.id);
          hits.add(line.id);
          break;
        }
      }
    }
  }
  return hits;
}

function safeMarks(model: ModelState, view: ViewElement, frame: ViewFrame) {
  try {
    return planAutoPartMarks(model, view, frame);
  } catch {
    return [];
  }
}

function boxOverlap(a: LabelBox, b: LabelBox, tol: number) {
  const depth = penetration(a.poly, b.poly);
  if (depth <= tol) return;
  const overlap = convexIntersection(a.poly, b.poly);
  if (!overlap.length) return;
  const covered = Math.abs(signedPolygonArea(overlap)) / Math.max(1e-9, Math.min(Math.abs(signedPolygonArea(a.poly)), Math.abs(signedPolygonArea(b.poly))));
  const collides = depth >= COLLISION_DEPTH_MM || covered >= COLLISION_COVERED_SHARE;
  return { collides, covered, overlap };
}

/** Sweep printed lines from the top. Report a pair once, preferring a collision to an earlier near miss. */
function labelOverlap(a: PrintedText, b: PrintedText, tol: number) {
  if (!a.lines && !b.lines) return boxOverlap(a, b, tol);
  const lines = b.lines ?? [b];
  let first = 0;
  let tight: ReturnType<typeof boxOverlap>;
  for (const left of a.lines ?? [a]) {
    for (let i = first; i < lines.length; i++) {
      const right = lines[i];
      if (!right || right.box.minY > left.box.maxY - tol) break;
      if (right.box.maxY < left.box.minY + tol) {
        if (i === first) first++;
        continue;
      }
      if (right.box.minX > left.box.maxX - tol || right.box.maxX < left.box.minX + tol) continue;
      const hit = boxOverlap(left, right, tol);
      if (hit?.collides) return hit;
      tight ??= hit;
    }
  }
  return tight;
}

/** Text boxes that cross by more than the tolerance, as collisions or tight pairs; returns the labels in a collision. A label's own lines and a note's own text never count. */
function overlaps(labels: readonly PrintedText[], sheetInk: PrintedText[], noteLines: PrintedText[], tol: number, findings: SheetProofFinding[]): Set<PrintedText> {
  const crowded = new Set<PrintedText>();
  const sorted = [...labels].sort((a, b) => a.box.minX - b.box.minX);
  for (const [i, a] of sorted.entries()) {
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (!b || b.box.minX > a.box.maxX - tol) break;
      compare(a, b);
    }
  }
  // A sheet note may use blank space. Compare its mask or printed lines only to nearby
  // cells and viewport annotations, never those objects to each other.
  if (sheetInk.length) {
    const byTop = (a: PrintedText, b: PrintedText) => a.box.minY - b.box.minY;
    const notes = noteLines.sort(byTop);
    const active = new Set<PrintedText>();
    let next = 0;
    for (const cell of sheetInk.sort(byTop)) {
      while (next < notes.length) {
        const note = notes[next];
        if (!note || note.box.minY > cell.box.maxY - tol) break;
        active.add(note);
        next++;
      }
      for (const note of active) {
        if (note.box.maxY < cell.box.minY + tol) active.delete(note);
        else if (note.box.minX <= cell.box.maxX - tol && cell.box.minX <= note.box.maxX - tol) compare(note, cell);
      }
    }
  }
  return crowded;

  function compare(a: PrintedText, b: PrintedText): void {
    if (b.box.minY > a.box.maxY - tol || a.box.minY > b.box.maxY - tol) return;
    if (a.owner !== null && a.owner === b.owner) return;
    // The same words printed twice in place (a mask pass under the ink) are one label, unless two different owners print them.
    if (a.text === b.text && (a.owner === null || b.owner === null) && Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y) < 0.05) return;
    const hit = labelOverlap(a, b, tol);
    if (!hit) return;
    const { collides, covered, overlap } = hit;
    if (collides) {
      crowded.add(a);
      crowded.add(b);
    }
    const ids = [...new Set([a.owner ?? a.viewId ?? "sheet", b.owner ?? b.viewId ?? "sheet"])];
    findings.push({
      kind: collides ? "collision" : "tight",
      ids,
      at: round(centerOf(overlap)),
      message: `estimated boxes of ${describe(a)} and ${describe(b)} ${collides ? "collide" : "touch"}: ${Math.round(covered * 100)} % covered`,
      ...(a.vp === b.vp && a.viewId ? { viewId: a.viewId } : {}),
    });
  }
}

/**
 * Trade sizes that stay imperial names in metric markets: a size with its
 * material code (4" PVC, 3/4" EMT, 2" CU), nominal lumber (2x4).
 */
const NOMINAL = /\d(?:[\d\s/.-]*\d)?\s*["″]\s*(?:Ø\s*)?(?:PVC|EMT|RMC|ENT|FMC|LFMC|CPVC|PEX|HDPE|DIP|DI|CI|CU|COPPER|STEEL|GALV|SCH\.?\s*\d+|NPS|C)\b|\b[1-9]x(?:[2-9]|1[02])\b/i;

/** The imperial text is a trade size's name, not a length. */
export function isNominalSize(text: string): boolean {
  return NOMINAL.test(text);
}

/** Texts printed by authored `tag` elements (words a person typed), by host. */
function authoredTagTexts(model: ModelState): Set<string> {
  const out = new Set<string>();
  for (const el of elementsOfKind(model.elements, "tag")) out.add(`${el.targetId}|${el.text}`);
  return out;
}

/**
 * Who wrote a leaked imperial string. Kernel-drawn dimension text, tags,
 * marks, scale labels and short measurement cells are generated; space names,
 * a note's words, authored tag text and prose are typed. Untraced text (a
 * live diagram's labels and a field block's lines included) counts as generated
 * when the measurement is nearly all it says (at most 8 other letters).
 */
function leakSource(t: PrintedText, authored: ReadonlySet<string>): UnitLeakSource {
  if (isNominalSize(t.text)) return "nominal";
  if (t.ownerKind === "space_label" || t.ownerKind === "note") return "typed";
  if (t.ownerKind === "element_tag" && authored.has(`${t.owner}|${t.text}`)) return "typed";
  if (t.ownerKind === "dimension" || t.ownerKind === "part_mark" || t.ownerKind === "tag" || t.ownerKind === "element_tag" || t.ownerKind === "grid") return "generated";
  if (/^\s*SCALE:/i.test(t.text)) return "generated";
  // A wrap can put the last measurement in a sentence on its own line.
  // Classify the whole cell, while still reporting each leak at its printed position.
  const rest = (t.cellLines?.join(" ") ?? t.text).replace(/\d[\d\s'′"″/.,+×x-]*(?:ft²|ft2|sq\.?\s*ft|SF|LF|FT|ft|feet|in\.?|inch(?:es)?)?/gi, " ").replace(/[^A-Za-z]/g, "");
  return rest.length <= 8 ? "generated" : "typed";
}

/** A space or room label printed outside its own outline (a leadered tag may sit outside on purpose). */
function labelOffHost(model: ModelState, view: ViewElement, frame: ViewFrame, labels: readonly PrintedText[], findings: SheetProofFinding[]): void {
  const byOwner = new Map<string, PrintedText[]>();
  for (const l of labels) {
    if (!l.owner || (l.ownerKind !== "space_label" && l.ownerKind !== "tag" && l.ownerKind !== "part_mark")) continue;
    const list = byOwner.get(l.owner) ?? [];
    list.push(l);
    byOwner.set(l.owner, list);
  }
  for (const [owner, list] of byOwner) {
    const own = elementOf(model, owner);
    const tag = own?.kind === "drawing_item" ? own.tag : undefined;
    if (own?.kind === "drawing_item" && !tag) continue;
    const host = tag ? elementOf(model, tag.elementId) : own;
    const outlines = hostOutlines(model, host);
    if (outlines.length === 0 || !host) continue;
    const c = centerOf(list.map((l) => l.center));
    // A room on another floor can lie right under the tag on plan. Neither its place nor a leader makes it this plan's room.
    if (tag && !onViewFloor(model, view, host)) {
      findings.push({
        kind: "label_off_host",
        ids: [...new Set([owner, host.id])],
        at: round(c),
        message: `label of ${host.kind} ${nameOfHost(host)} (${list.map((l) => `"${l.text}"`).join(", ")}) prints on a plan of another level`,
      });
      continue;
    }
    if (tag && tagHasLeader(model, tag)) continue;
    const m = paperToModel(frame, c);
    if (outlines.some((o) => pointInPolygon(m, o, 1))) continue;
    const name = nameOfHost(host);
    findings.push({
      kind: "label_off_host",
      ids: [...new Set([owner, host.id])],
      at: round(c),
      message: `label of ${host.kind} ${name} (${list.map((l) => `"${l.text}"`).join(", ")}) prints outside its outline`,
    });
  }
}

/** Match `mark` as a complete identifier token (allowing surrounding prose, rejecting prefix matches like FD-1 in FD-10). */
function containsIdentifierToken(text: string, mark: string): boolean {
  const escaped = mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, "i").test(text);
}

/** Authored tag text against its host, and tags that print "?" for a missing host or value. */
function tagValueProof(model: ModelState, view: ViewElement, labels: readonly PrintedText[], tags: readonly { readonly elementId: string; readonly text: string; readonly at: Vec2 }[], findings: SheetProofFinding[]): void {
  for (const l of labels) {
    if (l.ownerKind !== "tag" || l.owner === null || l.text.trim() !== "?") continue;
    const item = elementOf(model, l.owner);
    const hostId = item?.kind === "drawing_item" ? item.tag?.elementId : undefined;
    const reason = hostId && !elementOf(model, hostId)
      ? `its host ${hostId} is missing. Check the tag's target`
      : "its host has no value for the field the tag names";
    findings.push({ kind: "value_mismatch", ids: [l.owner, ...(hostId ? [hostId] : [])], at: round(l.center), message: `tag prints "?" in view ${view.id}: ${reason}` });
  }
  const tagEls = elementsOfKind(model.elements, "tag");
  if (tagEls.length === 0) return;
  for (const t of tags) {
    const authored = tagEls.find((e) => e.targetId === t.elementId && e.text === t.text);
    if (!authored) continue;
    const host = elementOf(model, authored.targetId);
    const mark = host && "mark" in host && typeof host.mark === "string" ? host.mark.trim() : "";
    const at = round(t.at);
    if (!host) findings.push({ kind: "value_mismatch", ids: [authored.id, authored.targetId], at, message: `tag "${t.text}" prints for ${authored.targetId}, which is gone` });
    else if (mark && !containsIdentifierToken(t.text, mark)) findings.push({ kind: "value_mismatch", ids: [authored.id, host.id], at, message: `tag prints "${t.text}" but its host's mark is "${mark}"` });
  }
}

/** A list schedule (v1 or v2), or the section of it this frame holds, as laid out on paper: its evaluated rows and the cells' places; null for form schedules. */
function scheduleLayout(model: ModelState, view: ViewElement, frame: ViewFrame): ScheduleTable | null {
  try {
    const paper = frame.scheduleViewportId ? scheduleViewportPaper(model, view, frame.scheduleViewportId) : scheduleViewPaper(model, view.props);
    return paper?.kind === "list" ? paper.table : null;
  } catch {
    return null;
  }
}

/** How far a printed line's anchor may sit outside its cell and still be read as in it, paper mm. */
const CELL_SLACK_MM = 0.01;

/**
 * The first span that holds `v` (within `slack`), or -1. The spans run end to end in order, as a table's rows or
 * columns do, so a binary search finds it: a long schedule reads each printed line in O(log rows), not O(rows).
 */
export function spanIndex(v: number, spans: ReadonlyArray<readonly [number, number]>, slack = 0): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((spans[mid]?.[1] ?? Infinity) + slack < v) lo = mid + 1;
    else hi = mid;
  }
  const span = spans[lo];
  return span && span[0] - slack <= v ? lo : -1;
}

/**
 * Every value a list schedule holds prints in its own cell on the paper (word for word, any case, across the lines a
 * wrapped cell prints on), and each printed cell is traced to its row's elements. A value printed in another row's cell
 * is a mismatch in both rows: two doors with each other's ratings print every number, but neither in its own row
 * (#1585). The table is laid out as `drawScheduleTable` lays it out, with its top-left corner at the frame's.
 */
export function scheduleTextProof(model: ModelState, view: ViewElement, frame: ViewFrame, texts: readonly TextPrim[]): { readonly owners: Array<readonly string[] | null>; readonly findings: SheetProofFinding[] } {
  const owners: Array<readonly string[] | null> = texts.map(() => null);
  const findings: SheetProofFinding[] = [];
  const table = scheduleLayout(model, view, frame);
  if (!table) return { owners, findings };
  const ev = table.evaluated;
  const x0 = frame.center.x - frame.size.x / 2;
  const y0 = frame.center.y - frame.size.y / 2;
  // Each column's and each row's [start, end] on paper, as drawScheduleTable lays them out.
  const spans = (start: number, sizes: readonly number[]): Array<readonly [number, number]> => {
    let at = start;
    return sizes.map((size) => [at, (at += size)] as const);
  };
  const columns = spans(x0, table.columnWidths);
  const rows = spans(y0 + table.titleHeight + table.headingHeight, ev.rows.map((_, r) => table.rowHeights[r] ?? table.rowHeight));
  const band = (v: number, at: ReadonlyArray<readonly [number, number]>): number => spanIndex(v, at, CELL_SLACK_MM);
  // The words printed in each cell, by "row:column"; a group row prints across the table, as column 0.
  const printed = new Map<string, Set<string>>();
  texts.forEach((t, i) => {
    const r = band(t.at.y, rows);
    if (r < 0) return;
    const group = ev.rowStyles?.[r] === "group";
    const c = group ? 0 : band(t.at.x, columns);
    if (c < 0) return;
    owners[i] = ev.elementIds[r] ?? [];
    const words = printed.get(`${r}:${c}`) ?? new Set<string>();
    printed.set(`${r}:${c}`, words);
    for (const w of t.text.split(/\s+/)) if (w) words.add(drawingCaps(w));
  });
  const at = round({ x: x0, y: y0 });
  ev.rows.forEach((row, r) => {
    // A group row prints as written, in one line across; every other cell prints what the schedule's own formatter makes of it (a link prints its label).
    const group = ev.rowStyles?.[r] === "group";
    row.forEach((cell, c) => {
      const shown = (group ? cell : formatScheduleCell(cell, { columnKey: ev.columnKeys?.[c], heading: ev.headings[c] }).text).trim();
      if (!shown) return;
      const words = printed.get(`${r}:${group ? 0 : c}`);
      const missing = shown.split(/\s+/).map(drawingCaps).filter((w) => w && !words?.has(w));
      if (missing.length === 0) return;
      const ids = (ev.elementIds[r] ?? []).slice(0, 3);
      const there = words && words.size > 0 ? `prints "${[...words].join(" ")}" there` : "prints nothing there";
      findings.push({ kind: "value_mismatch", ids: [view.id, ...ids], at, message: `schedule ${ev.title} column ${ev.headings[c] ?? c}, row ${r + 1}${ids.length > 0 ? ` (${ids.join(", ")})` : ""}: model value "${row[c] ?? ""}" doesn't print in its cell (missing ${missing.slice(0, 3).join(" ")}; the sheet ${there})` });
    });
  });
  return { owners, findings };
}

function scheduleProof(model: ModelState, view: ViewElement, frame: ViewFrame, texts: readonly TextPrim[], findings: SheetProofFinding[]): Array<readonly string[] | null> {
  const proof = scheduleTextProof(model, view, frame, texts);
  findings.push(...proof.findings);
  return proof.owners;
}
