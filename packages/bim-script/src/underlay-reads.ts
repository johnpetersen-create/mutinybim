import {
  allUnderlays,
  type FlatLineworkSegment as Seg,
  lengthText,
  resolveUnderlayFrame,
  resolveUnderlayVectors,
  underlayPointToModel3d,
  unitSystemOf,
  type DrawingUnderlay,
  type ModelState,
  type PlanFrame,
  type PlanReadPoint,
  type RegisteredPlan,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { fixtureSymbolsFromLinework, type FixtureSymbol } from "@permitzip/bim-calc";
import { measure, measureIn } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import type { PlanPoint } from "./kit-building";
import { knownOptionKeys } from "./option-keys";

/**
 * Reads from a linked drawing's stored vectors (`documents.linkCad`, or a
 * vector PDF or CAD file linked in the editor). They only read: they place
 * nothing and change nothing. Positions come back in model millimetres
 * through the drawing's own calibration and placement.
 */

/** A calibrated vector drawing on a level, and how its source points land in the model. */
export interface PlanUnderlay {
  readonly underlay: DrawingUnderlay;
  readonly vectors: UnderlayVectorData;
  readonly levelId: string;
  /** `"pdf-point"` for a vector PDF, the CAD drawing unit otherwise. */
  readonly sourceUnit: string;
  /** A source point (PDF points or CAD units) in model millimetres. */
  readonly toModel: (x: number, y: number) => { readonly x: number; readonly y: number };
  /** Whether a source layer index is one of the layers asked for (every layer when none were). */
  readonly onLayer: (layerIndex: number) => boolean;
  readonly layerName: (layerIndex: number) => string;
  /** A model length in the model's display units, for messages. */
  readonly length: (mm: number) => string;
}

type PlanCrop = PlanFrame["crop"];

function resolveLayerFilter(
  vectors: UnderlayVectorData,
  underlayName: string,
  layers: readonly string[] | undefined,
  helper: string,
): { readonly onLayer: (i: number) => boolean; readonly layerName: (i: number) => string } {
  const names = vectors.layers.map((l) => l.name);
  let wanted: ReadonlySet<number> | null = null;
  if (layers && layers.length > 0) {
    const idx = new Set<number>();
    for (const name of layers) {
      const key = name.trim().toLowerCase();
      const hits = names.flatMap((n, i) => (n.trim().toLowerCase() === key ? [i] : []));
      if (hits.length === 0) {
        throw new ScriptRunError(`${helper}: "${underlayName}" has no layer "${name}". Its layers are ${names.map((n) => `"${n}"`).join(", ")}.`);
      }
      for (const i of hits) idx.add(i);
    }
    wanted = idx;
  }
  return {
    onLayer: (i) => wanted === null || wanted.has(i),
    layerName: (i) => names[i] ?? String(i),
  };
}

/** Finds a linked drawing by id or name and checks that it is a calibrated vector drawing on a level. */
export function planUnderlay(model: ModelState, ref: string, layers: readonly string[] | undefined, helper: string): PlanUnderlay {
  const want = ref.trim().toLowerCase();
  const linked = allUnderlays(model.elements);
  // An exact id wins over a drawing whose source name happens to equal it.
  const u = linked.find((d) => d.id === ref) ?? linked.find((d) => d.source.name.trim().toLowerCase() === want);
  if (!u) throw new ScriptRunError(`${helper}: no linked drawing is called "${ref}". documents.underlays(ctx) lists them; link one with documents.linkCad.`);
  const resolved = resolveUnderlayVectors(model.elements, u);
  if (resolved.status === "missing") {
    throw new ScriptRunError(`${helper}: ${resolved.reason}`);
  }
  if (u.source.format === "image" || resolved.status === "none") {
    throw new ScriptRunError(`${helper}: "${u.source.name}" is a picture, not linework. Link the vector PDF or the CAD file instead.`);
  }
  const vectors = resolved.vectors;
  if (!u.calibration) {
    throw new ScriptRunError(`${helper}: "${u.source.name}" has no scale yet. Calibrate it, or link it with a paperScale, before reading positions from it.`);
  }
  if (u.placement && u.placement.kind !== "level") {
    throw new ScriptRunError(`${helper}: "${u.source.name}" is placed on a ${u.placement.kind.replace("_", " ")}, not a level. Read plans from a drawing linked onto a level.`);
  }
  const frame = resolveUnderlayFrame(model.elements, u);
  const levelId = u.placement?.levelId ?? u.levelId;
  if (!frame || model.elements[levelId]?.kind !== "level") {
    throw new ScriptRunError(`${helper}: the level "${u.source.name}" sits on is not in this script's reads. Add levels: true to the script's reads.`);
  }
  const { onLayer, layerName } = resolveLayerFilter(vectors, u.source.name, layers, helper);
  const cal = u.calibration;
  const units = unitSystemOf(model);
  return {
    underlay: u,
    vectors,
    levelId,
    sourceUnit: u.source.format === "pdf" ? "pdf-point" : (vectors.cadUnit ?? "drawing unit"),
    toModel: (x, y) => {
      const p = underlayPointToModel3d(frame, cal, { x, y });
      return { x: Math.round(p.x * 10) / 10 + 0, y: Math.round(p.y * 10) / 10 + 0 };
    },
    onLayer,
    layerName,
    length: (mm) => lengthText(mm, units),
  };
}

export interface ReadDrawingTagsSpec {
  /**
   * Tag prefixes to read, as drawn before the number: `["WC", "LAV", "SK"]`
   * reads `WC-1`, `LAV 2` and `SK1`. Letters only.
   */
  readonly prefixes: readonly string[];
  /** Read text on these layers only (layer names as `documents.underlays` lists them). Default: every layer. */
  readonly layers?: readonly string[];
}

export const READ_DRAWING_TAGS_OPTIONS = knownOptionKeys<ReadDrawingTagsSpec>({ prefixes: true, layers: true });

export interface DrawingTag {
  /** The tag as `PREFIX-NUMBER`, upper case: `"WC-1"`. */
  readonly mark: string;
  readonly prefix: string;
  /** The text exactly as the drawing holds it. */
  readonly text: string;
  /** Where the tag's text is anchored, in the model, on the drawing's level. */
  readonly at: PlanPoint;
  /** Where that position came from. Only the tag's own text so far: no fixture symbol was looked for. */
  readonly locatedBy: "tag_text";
  /** The text anchor in the drawing's own units (`sourceUnit` on the read). */
  readonly source: { readonly x: number; readonly y: number };
  readonly layer: string;
}

export interface DrawingTagRead {
  readonly underlayId: string;
  readonly underlayName: string;
  /** The level the drawing is on: place what the tags name there. */
  readonly levelId: string;
  readonly sourceUnit: string;
  /** Every tag read, sorted by mark, then left to right, then bottom to top. */
  readonly tags: readonly DrawingTag[];
  /** How many times each mark appears on the drawing. */
  readonly counts: readonly { readonly mark: string; readonly count: number }[];
  /** What was seen but not read, in plain words. */
  readonly notes: readonly string[];
}

const TAG_LIKE = /^([A-Z]{1,6})-(\d{1,4}[A-Z]?)$/;

function markOrder(a: string, b: string): number {
  const [pa = "", na = ""] = a.split("-");
  const [pb = "", nb = ""] = b.split("-");
  if (pa !== pb) return pa < pb ? -1 : 1;
  const d = parseInt(na, 10) - parseInt(nb, 10);
  if (d !== 0) return d;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const inCrop = (crop: PlanCrop | undefined, x: number, y: number): boolean =>
  !crop || (x >= crop.minX && x <= crop.maxX && y >= crop.minY && y <= crop.maxY);

interface IndexedDrawingTag extends DrawingTag {
  readonly atMm: PlanReadPoint;
  readonly textId: string;
  readonly textIndex: number;
}

function normalizeTagPrefixes(raw: readonly string[], helper: string): readonly string[] {
  if (!Array.isArray(raw)) {
    throw new ScriptRunError(`${helper}: give the tag prefixes to read, for example prefixes: ["WC", "LAV", "SK"].`);
  }
  const list: readonly unknown[] = raw;
  const prefixes = [...new Set(list.map((p) => (typeof p === "string" ? p.trim().toUpperCase() : String(p))))];
  if (prefixes.length === 0) throw new ScriptRunError(`${helper}: give the tag prefixes to read, for example prefixes: ["WC", "LAV", "SK"].`);
  const bad = prefixes.find((p) => !/^[A-Z]{1,6}$/.test(p));
  if (bad !== undefined) throw new ScriptRunError(`${helper}: "${bad}" is not a tag prefix. Give the letters before the number, one to six of them ("WC", not "WC-").`);
  return prefixes;
}

function readDrawingTagsCore(
  plan: PlanUnderlay,
  spec: ReadDrawingTagsSpec,
  helper: string,
  crop?: PlanCrop,
): {
  readonly tags: readonly IndexedDrawingTag[];
  readonly counts: readonly { readonly mark: string; readonly count: number }[];
  readonly notes: readonly string[];
  readonly matchedTextIndices: ReadonlySet<number>;
} {
  const prefixes = normalizeTagPrefixes(spec.prefixes, helper);
  const asked = new RegExp(`^(${prefixes.join("|")})[- ]?(\\d{1,4}[A-Z]?)$`);
  const tags: IndexedDrawingTag[] = [];
  const matchedTextIndices = new Set<number>();
  const unasked = new Map<string, string[]>();
  const texts = plan.vectors.texts ?? [];
  for (let idx = 0; idx < texts.length; idx++) {
    const t = texts[idx];
    if (!t) continue;
    if (!inCrop(crop, t.x, t.y)) continue;
    if (!plan.onLayer(t.layerIndex)) continue;
    const text = t.text.trim().replace(/\s+/g, " ").toUpperCase();
    const [, hitPrefix, hitNumber] = asked.exec(text) ?? [];
    if (hitPrefix && hitNumber) {
      const p = plan.toModel(t.x, t.y);
      matchedTextIndices.add(idx);
      tags.push({
        mark: `${hitPrefix}-${hitNumber}`,
        prefix: hitPrefix,
        text: t.text,
        at: { x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") },
        atMm: p,
        textId: `t${idx}`,
        textIndex: idx,
        locatedBy: "tag_text",
        source: { x: t.x, y: t.y },
        layer: plan.layerName(t.layerIndex),
      });
      continue;
    }
    const like = TAG_LIKE.exec(text);
    const likePrefix = like?.[1];
    if (likePrefix) unasked.set(likePrefix, [...(unasked.get(likePrefix) ?? []), text]);
  }
  tags.sort((a, b) => markOrder(a.mark, b.mark) || a.source.x - b.source.x || a.source.y - b.source.y);
  const counts = new Map<string, number>();
  for (const t of tags) counts.set(t.mark, (counts.get(t.mark) ?? 0) + 1);
  const name = plan.underlay.source.name;
  const notes: string[] = [];
  for (const p of prefixes) {
    if (!tags.some((t) => t.prefix === p)) notes.push(`No ${p} tags were read on "${name}". Check the prefix as drawn, or the layers read.`);
  }
  for (const [p, unaskedTexts] of [...unasked].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const seen = [...new Set(unaskedTexts)].sort(markOrder);
    const one = unaskedTexts.length === 1;
    notes.push(`${unaskedTexts.length} tag${one ? "" : "s"} with the prefix ${p} (${seen.slice(0, 3).join(", ")}${seen.length > 3 ? ", ..." : ""}) ${one ? "was" : "were"} not read. Add "${p}" to prefixes to read ${one ? "it" : "them"}.`);
  }
  return {
    tags,
    counts: [...counts].sort(([a], [b]) => markOrder(a, b)).map(([mark, count]) => ({ mark, count })),
    notes,
    matchedTextIndices,
  };
}

/** Reads tags such as `WC-1` or `LAV-2` from a linked drawing's text, each with where it sits in the model. */
export function readDrawingTags(model: ModelState, ref: string, spec: ReadDrawingTagsSpec): DrawingTagRead {
  const helper = "documents.readDrawingTags";
  // Validate prefix shape before inspecting the underlay so bad prefixes fail fast consistently.
  normalizeTagPrefixes(spec.prefixes, helper);
  const plan = planUnderlay(model, ref, spec.layers, helper);
  const { tags, counts, notes } = readDrawingTagsCore(plan, spec, helper);
  return {
    underlayId: plan.underlay.id,
    underlayName: plan.underlay.source.name,
    levelId: plan.levelId,
    sourceUnit: plan.sourceUnit,
    tags: tags.map(({ mark, prefix, text, at, locatedBy, source, layer }) => ({ mark, prefix, text, at, locatedBy, source, layer })),
    counts,
    notes,
  };
}

export interface ReadFixtureSymbolsSpec {
  /** Read linework on these layers only (the fixture layer, say). Default: every layer. */
  readonly layers?: readonly string[];
}

export const READ_FIXTURE_SYMBOLS_OPTIONS = knownOptionKeys<ReadFixtureSymbolsSpec>({ layers: true });

export type { FixtureSymbol } from "@permitzip/bim-calc";

export interface FixtureSymbolRead {
  readonly underlayId: string;
  readonly underlayName: string;
  readonly levelId: string;
  readonly sourceUnit: string;
  /** Every symbol read, left to right, then bottom to top. */
  readonly symbols: readonly FixtureSymbol[];
  /** Outlines seen but not read as a known symbol, in plain words. Nothing is guessed. */
  readonly notes: readonly string[];
}

interface IndexedModelSeg {
  readonly index: number;
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

function readFixtureSymbolsCore(
  plan: PlanUnderlay,
  crop?: PlanCrop,
): {
  readonly symbols: readonly FixtureSymbol[];
  readonly notes: readonly string[];
  readonly indexed: readonly IndexedModelSeg[];
} {
  const raw: Seg[] = [];
  const indexed: IndexedModelSeg[] = [];
  for (let idx = 0; idx < plan.vectors.segments.length; idx++) {
    const seg = plan.vectors.segments[idx];
    if (!seg) continue;
    const [ax, ay, bx, by, layer] = seg;
    if (!plan.onLayer(layer)) continue;
    if (crop && !(inCrop(crop, ax, ay) && inCrop(crop, bx, by))) continue;
    const a = plan.toModel(ax, ay);
    const b = plan.toModel(bx, by);
    raw.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y });
    indexed.push({ index: idx, ax: a.x, ay: a.y, bx: b.x, by: b.y });
  }
  const { symbols, notes } = fixtureSymbolsFromLinework(raw, plan.length);
  return { symbols, notes, indexed };
}

/**
 * Reads plumbing fixture and locker symbols from a linked drawing's linework.
 * The fixture-symbols convention includes a sink (an outline holding one to three drain
 * circles, one per bowl) and a locker bank (an outline split by full-depth
 * lines into three or more equal leaves, with no drain). Anything else of
 * that size is listed in `notes`.
 */
export function readFixtureSymbols(model: ModelState, ref: string, spec: ReadFixtureSymbolsSpec = {}): FixtureSymbolRead {
  const helper = "plumbing.readFixtureSymbols";
  const plan = planUnderlay(model, ref, spec.layers, helper);
  const { symbols, notes } = readFixtureSymbolsCore(plan);
  return { underlayId: plan.underlay.id, underlayName: plan.underlay.source.name, levelId: plan.levelId, sourceUnit: plan.sourceUnit, symbols, notes };
}

// ---------------------------------------------------------------------------
// Unified documents.readPlan join: walls + openings + labels + tags + fixtures
// ---------------------------------------------------------------------------

/** Extended frame for `documents.readPlan` with opt-in drawing tags (#2183) and fixture symbols (#2191). */
export interface ReadPlanFrame extends PlanFrame {
  /** Opt-in drawing tag read inside `frame.crop`, projected through the same checked grid controls. Read-only. */
  readonly tags?: ReadDrawingTagsSpec;
  /** Opt-in plumbing fixture and locker symbol read inside `frame.crop`, projected through the same checked grid controls. Read-only. */
  readonly fixtures?: ReadFixtureSymbolsSpec;
}

/** Unique nearest non-tag room label inside the plan window. */
export interface PlanReadNearestLabel {
  readonly text: string;
  readonly distanceMm: number;
}

/** A drawing tag read inside `documents.readPlan`'s checked window, with source traceability and room label context. */
export interface PlanReadTag extends DrawingTag {
  /** Model coordinates (mm) in the registered plan frame, matching wall, door, window and label coordinates. */
  readonly atMm: PlanReadPoint;
  /** Source text identifier (`t<index>` into the underlay's stored `texts`). */
  readonly textId: string;
  /** Unique nearest non-tag room label inside `frame.crop`, or `null` when none exist or two tie. Never guessed. */
  readonly nearestLabel: PlanReadNearestLabel | null;
}

/** Joined drawing tags section of `documents.readPlan`, present only when `frame.tags` was requested. */
export interface PlanReadTags {
  readonly sourceUnit: string;
  /** Every matched tag inside `frame.crop`, sorted by mark, then left to right, then bottom to top. */
  readonly marks: readonly PlanReadTag[];
  /** How many times each mark appears inside `frame.crop`. */
  readonly counts: readonly { readonly mark: string; readonly count: number }[];
  /** Missing requested prefixes or unrequested tag-like prefixes seen inside `frame.crop`, in plain words. */
  readonly notes: readonly string[];
}

/** An unambiguous nearby tag linked to a fixture symbol in the same `documents.readPlan` report. */
export interface PlanReadFixtureTagMatch {
  readonly mark: string;
  readonly textId: string;
  readonly distanceMm: number;
}

/** A fixture or locker symbol read inside `documents.readPlan`'s checked window, with source segments and optional tag link. */
export interface PlanReadFixture extends FixtureSymbol {
  /** `FIX1`, `FIX2`... in reading order (left to right, then bottom to top). */
  readonly id: string;
  /** Centre in model millimetres in the registered plan frame. */
  readonly atMm: PlanReadPoint;
  /** Source segment ids (`s<index>` into the underlay's stored segments) contributing to this symbol. */
  readonly segmentIds: readonly string[];
  /** Unambiguous nearby tag when `frame.tags` was also requested, else `null`. Ambiguities are noted, never guessed. */
  readonly matchedTag: PlanReadFixtureTagMatch | null;
  /** Unique nearest non-tag room label inside `frame.crop`, or `null` when none exist or two tie. Never guessed. */
  readonly nearestLabel: PlanReadNearestLabel | null;
}

/** Joined fixture symbols section of `documents.readPlan`, present only when `frame.fixtures` was requested. */
export interface PlanReadFixtures {
  readonly sourceUnit: string;
  /** Every recognized fixture or locker symbol inside `frame.crop`, left to right then bottom to top. */
  readonly symbols: readonly PlanReadFixture[];
  /** How many times each recognized symbol kind appears inside `frame.crop`. */
  readonly counts: readonly { readonly kind: FixtureSymbol["kind"]; readonly count: number }[];
  /** Unresolved outlines or ambiguous tag-to-fixture associations seen inside `frame.crop`. Nothing is guessed. */
  readonly notes: readonly string[];
}

/** Combined counts across all sections of a `documents.readPlan` read-only report. */
export interface PlanReadSummary {
  readonly walls: number;
  readonly doors: number;
  readonly windows: number;
  readonly labels: number;
  readonly tags: number;
  readonly fixtures: number;
  readonly linkedFixtures: number;
  readonly notes: number;
}

/** Unified read-only report returned by `documents.readPlan`. */
export interface RegisteredPlanReport extends RegisteredPlan {
  readonly underlayId: string;
  /** The level the drawing is linked to: place accepted walls, openings, rooms and fixtures here. */
  readonly levelId: string;
  /** Joined drawing tag read (#2183) inside `frame.crop`, present only when `frame.tags` was requested. */
  readonly tags?: PlanReadTags;
  /** Joined fixture symbol read (#2191) inside `frame.crop`, present only when `frame.fixtures` was requested. */
  readonly fixtures?: PlanReadFixtures;
  /** Combined counts across walls, openings, labels, tags, fixtures and notes in this report. */
  readonly summary: PlanReadSummary;
}

const SYMBOL_SEG_TOL_MM = 3;
const MAX_TAG_EDGE_DISTANCE_MM = 600;
const TAG_LINK_AMBIGUITY_MARGIN_MM = 50;
const LABEL_TIE_TOL_MM = 1;

function registeredTransform(frame: PlanFrame): (x: number, y: number) => PlanReadPoint {
  const [first, second] = frame.controls;
  if (!first || !second) throw new ScriptRunError("documents.readPlan: give at least three finite grid controls inside this plan window.");
  const dx = second.sheet.x - first.sheet.x;
  const dy = second.sheet.y - first.sheet.y;
  const mx = second.modelMm.x - first.modelMm.x;
  const my = second.modelMm.y - first.modelMm.y;
  const denom = dx * dx + dy * dy;
  const a = (mx * dx + my * dy) / denom;
  const b = (my * dx - mx * dy) / denom;
  return (x, y) => {
    const u = x - first.sheet.x;
    const v = y - first.sheet.y;
    return {
      x: r1(first.modelMm.x + a * u - b * v),
      y: r1(first.modelMm.y + b * u + a * v),
    };
  };
}

function segmentIdsForFixture(sym: FixtureSymbol, indexed: readonly IndexedModelSeg[]): readonly string[] {
  const cx = measureIn(sym.at.x, "mm");
  const cy = measureIn(sym.at.y, "mm");
  const halfL = measureIn(sym.width, "mm") / 2;
  const halfS = measureIn(sym.depth, "mm") / 2;
  const rad = (sym.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const tol = SYMBOL_SEG_TOL_MM;
  const hits: number[] = [];
  for (const seg of indexed) {
    const ua = (seg.ax - cx) * ux + (seg.ay - cy) * uy;
    const va = -(seg.ax - cx) * uy + (seg.ay - cy) * ux;
    const ub = (seg.bx - cx) * ux + (seg.by - cy) * uy;
    const vb = -(seg.bx - cx) * uy + (seg.by - cy) * ux;
    const insideBox =
      Math.abs(ua) <= halfL + tol && Math.abs(va) <= halfS + tol &&
      Math.abs(ub) <= halfL + tol && Math.abs(vb) <= halfS + tol;
    const onLongEdge =
      (Math.abs(va - halfS) <= tol && Math.abs(vb - halfS) <= tol ||
        Math.abs(va + halfS) <= tol && Math.abs(vb + halfS) <= tol) &&
      Math.min(ua, ub) <= -halfL + tol && Math.max(ua, ub) >= halfL - tol;
    const onShortEdge =
      (Math.abs(ua - halfL) <= tol && Math.abs(ub - halfL) <= tol ||
        Math.abs(ua + halfL) <= tol && Math.abs(ub + halfL) <= tol) &&
      Math.min(va, vb) <= -halfS + tol && Math.max(va, vb) >= halfS - tol;
    if (insideBox || onLongEdge || onShortEdge) hits.push(seg.index);
  }
  return [...new Set(hits)].sort((a, b) => a - b).map((i) => `s${i}`);
}

function fixtureEdgeDistanceMm(sym: FixtureSymbol, point: PlanReadPoint): number {
  const cx = measureIn(sym.at.x, "mm");
  const cy = measureIn(sym.at.y, "mm");
  const halfL = measureIn(sym.width, "mm") / 2;
  const halfS = measureIn(sym.depth, "mm") / 2;
  const rad = (sym.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const u = (point.x - cx) * ux + (point.y - cy) * uy;
  const v = -(point.x - cx) * uy + (point.y - cy) * ux;
  const du = Math.max(0, Math.abs(u) - halfL);
  const dv = Math.max(0, Math.abs(v) - halfS);
  return Math.hypot(du, dv);
}

function nearestRoomLabel(
  point: PlanReadPoint,
  roomLabels: readonly { readonly text: string; readonly at: PlanReadPoint }[],
): PlanReadNearestLabel | null {
  if (roomLabels.length === 0) return null;
  const ranked = roomLabels
    .map((label) => ({ text: label.text, d: Math.hypot(point.x - label.at.x, point.y - label.at.y) }))
    .sort((a, b) => a.d - b.d || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  const [first, second] = ranked;
  if (!first) return null;
  if (second && second.d - first.d <= LABEL_TIE_TOL_MM) return null;
  return { text: first.text, distanceMm: r1(first.d) };
}

/**
 * Joins opt-in drawing tags (#2183) and fixture symbols (#2191) into the registered
 * `documents.readPlan` report using the exact checked grid-control transform and crop window.
 */
export function joinPlanTagsAndFixtures(
  model: ModelState,
  underlay: DrawingUnderlay,
  vectors: UnderlayVectorData,
  frame: ReadPlanFrame,
  basePlan: RegisteredPlan,
): RegisteredPlanReport {
  const helper = "documents.readPlan";
  const levelId = underlay.placement?.kind === "level" ? underlay.placement.levelId : underlay.levelId;
  const sourceUnit = underlay.source.format === "pdf" ? "pdf-point" : (vectors.cadUnit ?? "drawing unit");
  const units = unitSystemOf(model);
  const length = (mm: number) => lengthText(mm, units);
  const toModel = registeredTransform(frame);

  let rawTagsResult: ReturnType<typeof readDrawingTagsCore> | undefined;
  if (frame.tags !== undefined) {
    const { onLayer, layerName } = resolveLayerFilter(vectors, underlay.source.name, frame.tags.layers, helper);
    const tagPlan: PlanUnderlay = { underlay, vectors, levelId, sourceUnit, toModel, onLayer, layerName, length };
    rawTagsResult = readDrawingTagsCore(tagPlan, frame.tags, helper, frame.crop);
  }

  // Room label candidates inside the crop exclude matched tags and single-token tag-like texts (e.g. WC-1, FD-1).
  const matchedIndices = rawTagsResult?.matchedTextIndices ?? new Set<number>();
  const roomLabels: Array<{ readonly text: string; readonly at: PlanReadPoint }> = [];
  const allTexts = vectors.texts ?? [];
  for (let idx = 0; idx < allTexts.length; idx++) {
    const t = allTexts[idx];
    if (!t) continue;
    if (!inCrop(frame.crop, t.x, t.y)) continue;
    const trimmed = t.text.trim();
    if (!trimmed) continue;
    if (matchedIndices.has(idx)) continue;
    if (TAG_LIKE.test(trimmed.replace(/\s+/g, " ").toUpperCase())) continue;
    roomLabels.push({ text: trimmed, at: toModel(t.x, t.y) });
  }

  const tagsSection: PlanReadTags | undefined = rawTagsResult
    ? {
      sourceUnit,
      marks: rawTagsResult.tags.map(({ mark, prefix, text, at, atMm, textId, locatedBy, source, layer }) => ({
        mark,
        prefix,
        text,
        at,
        atMm,
        textId,
        locatedBy,
        source,
        layer,
        nearestLabel: nearestRoomLabel(atMm, roomLabels),
      })),
      counts: rawTagsResult.counts,
      notes: rawTagsResult.notes,
    }
    : undefined;

  let fixturesSection: PlanReadFixtures | undefined;
  let linkedFixtures = 0;
  if (frame.fixtures !== undefined) {
    const { onLayer, layerName } = resolveLayerFilter(vectors, underlay.source.name, frame.fixtures.layers, helper);
    const fixPlan: PlanUnderlay = { underlay, vectors, levelId, sourceUnit, toModel, onLayer, layerName, length };
    const { symbols, notes: symbolNotes, indexed } = readFixtureSymbolsCore(fixPlan, frame.crop);
    const notes = [...symbolNotes];

    const matchedByFixture = new Map<number, PlanReadFixtureTagMatch>();
    if (tagsSection && tagsSection.marks.length > 0 && symbols.length > 0) {
      const nearTagsByFixture = symbols.map((sym) =>
        tagsSection.marks
          .map((tag, ti) => ({ ti, tag, d: fixtureEdgeDistanceMm(sym, tag.atMm) }))
          .filter((entry) => entry.d <= MAX_TAG_EDGE_DISTANCE_MM)
          .sort((a, b) => a.d - b.d || a.ti - b.ti),
      );
      const nearFixturesByTag = tagsSection.marks.map((tag) =>
        symbols
          .map((sym, fi) => ({ fi, sym, d: fixtureEdgeDistanceMm(sym, tag.atMm) }))
          .filter((entry) => entry.d <= MAX_TAG_EDGE_DISTANCE_MM)
          .sort((a, b) => a.d - b.d || a.fi - b.fi),
      );

      const bestTagForFixture = new Map<number, { readonly ti: number; readonly tag: PlanReadTag; readonly d: number }>();
      nearTagsByFixture.forEach((near, fi) => {
        const [first, second] = near;
        if (!first) return;
        if (second && second.d - first.d <= TAG_LINK_AMBIGUITY_MARGIN_MM) {
          const sym = symbols[fi];
          if (!sym) return;
          const cx = measureIn(sym.at.x, "mm");
          const cy = measureIn(sym.at.y, "mm");
          const tiedMarks = near
            .filter((entry) => entry.d - first.d <= TAG_LINK_AMBIGUITY_MARGIN_MM)
            .map((entry) => entry.tag.mark);
          notes.push(`Fixture FIX${fi + 1} at (${length(cx)}, ${length(cy)}) sits equally close to tags ${tiedMarks.join(", ")}; not linked automatically.`);
          return;
        }
        bestTagForFixture.set(fi, first);
      });

      const bestFixtureForTag = new Map<number, number>();
      nearFixturesByTag.forEach((near, ti) => {
        const [first, second] = near;
        if (!first) return;
        if (second && second.d - first.d <= TAG_LINK_AMBIGUITY_MARGIN_MM) {
          const tag = tagsSection.marks[ti];
          if (!tag) return;
          const tiedIds = near
            .filter((entry) => entry.d - first.d <= TAG_LINK_AMBIGUITY_MARGIN_MM)
            .map((entry) => `FIX${entry.fi + 1}`);
          notes.push(`Tag "${tag.mark}" at (${length(tag.atMm.x)}, ${length(tag.atMm.y)}) sits equally close to fixtures ${tiedIds.join(", ")}; not linked automatically.`);
          return;
        }
        bestFixtureForTag.set(ti, first.fi);
      });

      for (const [fi, best] of bestTagForFixture) {
        if (bestFixtureForTag.get(best.ti) === fi) {
          matchedByFixture.set(fi, { mark: best.tag.mark, textId: best.tag.textId, distanceMm: r1(best.d) });
        }
      }
    }

    const joinedSymbols: PlanReadFixture[] = symbols.map((sym, idx) => {
      const atMm: PlanReadPoint = { x: r1(measureIn(sym.at.x, "mm")), y: r1(measureIn(sym.at.y, "mm")) };
      const matchedTag = matchedByFixture.get(idx) ?? null;
      if (matchedTag) linkedFixtures++;
      return {
        ...sym,
        id: `FIX${idx + 1}`,
        atMm,
        segmentIds: segmentIdsForFixture(sym, indexed),
        matchedTag,
        nearestLabel: nearestRoomLabel(atMm, roomLabels),
      };
    });

    const kindCounts = new Map<FixtureSymbol["kind"], number>();
    for (const s of joinedSymbols) kindCounts.set(s.kind, (kindCounts.get(s.kind) ?? 0) + 1);
    const counts = [...kindCounts]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([kind, count]) => ({ kind, count }));

    fixturesSection = { sourceUnit, symbols: joinedSymbols, counts, notes };
  }

  const summary: PlanReadSummary = {
    walls: basePlan.walls.length,
    doors: basePlan.doors.length,
    windows: basePlan.windows.length,
    labels: basePlan.labels.length,
    tags: tagsSection?.marks.length ?? 0,
    fixtures: fixturesSection?.symbols.length ?? 0,
    linkedFixtures,
    notes: basePlan.notes.length + (tagsSection?.notes.length ?? 0) + (fixturesSection?.notes.length ?? 0),
  };

  return {
    ...basePlan,
    underlayId: underlay.id,
    levelId,
    ...(tagsSection ? { tags: tagsSection } : {}),
    ...(fixturesSection ? { fixtures: fixturesSection } : {}),
    summary,
  };
}
