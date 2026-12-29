import { localBounds, paramValue, paramsOfDims, partToWorld, referencedParams, type Dim, type ResolvedSymbol } from "../parts";
import { placedGeometry, placedSymbol } from "../part-placed";
import { elementLook, elementSymbolId } from "../categories/element";
import { resolveViewElement } from "../documents";
import { symbolById } from "../categories/symbol-registry";
import { planDisplayFor } from "../categories/symbols";
import { DETAIL_LEVELS, type DetailLevel } from "../part-model/schema";
import { isSolidProgramModel } from "../part-model/schema-3";
import { partSymbolLines } from "../part-model/symbols";
import type { ModelState, PartInstance, PartTypeElement, Vec2, ViewElement } from "../types";
import { pageIsSquare, UNTURNED, type PageAxes } from "./page-axes";

/**
 * Pure plan symbol / outline resolution for placed parts. Kept free of routing,
 * commands, solids, and annotation modules so both `drawing/runs.ts` and
 * `annotation/annotations.ts` can inspect exact part outlines without import cycles.
 */

export const DEFAULT_SYMBOL_SCALE = 48;

/** A 2D axis-aligned box in model millimetres, used to keep plan labels clear of symbols and each other. */
export interface PartLabelBox {
  readonly min: Vec2;
  readonly max: Vec2;
  /** Printed words (a mark, a tag, a size label, a room name), not linework: a label may cross a symbol or wall as a last resort, never words. */
  readonly words?: boolean;
  /**
   * On a plan turned off square, the box along the model's axes of what this
   * is a box on the page of. A wall turned 30 degrees takes a far bigger box
   * on the page than the wall itself: a label is on it only where it meets both.
   */
  readonly inModel?: { readonly min: Vec2; readonly max: Vec2 };
}

/** A label box with room left around it. */
export function paddedLabelBox(box: PartLabelBox, pad: number): PartLabelBox {
  const wider = ({ min, max }: Pick<PartLabelBox, "min" | "max">) => ({ min: { x: min.x - pad, y: min.y - pad }, max: { x: max.x + pad, y: max.y + pad } });
  return { ...box, ...wider(box), ...(box.inModel ? { inModel: wider(box.inModel) } : {}) };
}

type Extent = { minX: number; minY: number; maxX: number; maxY: number };

/** What is drawn in a plan, boxed on its page. */
export class PageExtent {
  readonly onPage: Extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  private readonly inModel: Extent | null;

  constructor(readonly page: PageAxes = UNTURNED) {
    this.inModel = pageIsSquare(page) ? null : { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  }

  /** Take in a model point, or a circle around it. */
  grow(q: Vec2, radius = 0): void {
    const mid = this.page.to(q);
    growBox(this.onPage, { x: mid.x - radius, y: mid.y - radius });
    growBox(this.onPage, { x: mid.x + radius, y: mid.y + radius });
    if (!this.inModel) return;
    growBox(this.inModel, { x: q.x - radius, y: q.y - radius });
    growBox(this.inModel, { x: q.x + radius, y: q.y + radius });
  }

  growAll(outline: readonly PlanOutline[]): void {
    for (const o of outline) {
      if (o.kind === "circle") {
        this.grow(o.c, o.r);
      } else {
        this.grow(o.a);
        this.grow(o.b);
      }
    }
  }

  box(): PartLabelBox | null {
    const [b, m] = [this.onPage, this.inModel];
    if (!Number.isFinite(b.minX)) return null;
    const box = { min: { x: b.minX, y: b.minY }, max: { x: b.maxX, y: b.maxY } };
    return m && Number.isFinite(m.minX) ? { ...box, inModel: { min: { x: m.minX, y: m.minY }, max: { x: m.maxX, y: m.maxY } } } : box;
  }
}

/** One boundary piece of a placed part's plan representation, in model millimetres. */
export type PlanOutline =
  | { readonly kind: "seg"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number };

export function arcPolyline(center: Vec2, r: number, startDeg: number, sweepDeg: number): Vec2[] {
  const steps = Math.max(2, Math.min(32, Math.ceil(Math.abs(sweepDeg) / 15)));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((startDeg + (sweepDeg * i) / steps) * Math.PI) / 180;
    return { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
  });
}

function scaleSymbolPrimitive(s: ResolvedSymbol, k: number): ResolvedSymbol {
  if (k === 1) return s;
  const sc = (p: Vec2): Vec2 => ({ x: p.x * k, y: p.y * k });
  switch (s.kind) {
    case "rect":
      return { ...s, center: sc(s.center), size: sc(s.size) };
    case "circle":
      return { ...s, center: sc(s.center), radius: s.radius * k };
    case "arc":
      return { ...s, center: sc(s.center), radius: s.radius * k };
    case "line":
      return { ...s, from: sc(s.from), to: sc(s.to) };
    case "polyline":
      return { ...s, points: s.points.map(sc) };
    case "text":
      // Keep paper offsets in the same local model space as the anchor. Model
      // offsets stay literal even when minPaperMm boosts the symbol geometry.
      return {
        ...s, at: sc(s.at), heightMm: s.units === "paper" ? s.heightMm : s.heightMm * k,
        ...(s.units === "paper" && s.uprightOffset ? { uprightOffset: [s.uprightOffset[0] * k, s.uprightOffset[1] * k] as const } : {}),
      };
  }
}

/**
 * Convert a part's filtered plan symbols into local model mm:
 * - `units === "paper"` primitives always plot at constant paper mm (`viewScale * symbolScale`).
 * - `units !== "paper"` primitives stay true 1:1 model size unless any carries `minPaperMm`
 *   and the model-unit group's plotted span shrinks below `minPaperMm * symbolScale`, in which
 *   case the whole model-unit group scales up uniformly around `(0, 0)` so it stays legible.
 */
function scaleLocalSymbols(rawSymbols: readonly ResolvedSymbol[], viewScale: number, symbolScale: number): readonly ResolvedSymbol[] {
  let maxFloorPaper = 0;
  let hasPaper = false;
  for (const s of rawSymbols) {
    if (s.units === "paper") {
      hasPaper = true;
    } else if (s.minPaperMm !== undefined && s.minPaperMm > maxFloorPaper) {
      maxFloorPaper = s.minPaperMm;
    }
  }
  let modelBoost = 1;
  if (maxFloorPaper > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of rawSymbols) {
      if (s.units === "paper") continue;
      switch (s.kind) {
        case "rect": {
          const hx = s.size.x * 0.5;
          const hy = s.size.y * 0.5;
          const x0 = s.center.x - hx;
          const x1 = s.center.x + hx;
          const y0 = s.center.y - hy;
          const y1 = s.center.y + hy;
          if (x0 < minX) minX = x0;
          if (x1 > maxX) maxX = x1;
          if (y0 < minY) minY = y0;
          if (y1 > maxY) maxY = y1;
          break;
        }
        case "circle":
        case "arc": {
          const x0 = s.center.x - s.radius;
          const x1 = s.center.x + s.radius;
          const y0 = s.center.y - s.radius;
          const y1 = s.center.y + s.radius;
          if (x0 < minX) minX = x0;
          if (x1 > maxX) maxX = x1;
          if (y0 < minY) minY = y0;
          if (y1 > maxY) maxY = y1;
          break;
        }
        case "line": {
          if (s.from.x < minX) minX = s.from.x;
          if (s.from.x > maxX) maxX = s.from.x;
          if (s.from.y < minY) minY = s.from.y;
          if (s.from.y > maxY) maxY = s.from.y;
          if (s.to.x < minX) minX = s.to.x;
          if (s.to.x > maxX) maxX = s.to.x;
          if (s.to.y < minY) minY = s.to.y;
          if (s.to.y > maxY) maxY = s.to.y;
          break;
        }
        case "polyline":
          for (const pt of s.points) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          break;
        case "text":
          if (s.at.x < minX) minX = s.at.x;
          if (s.at.x > maxX) maxX = s.at.x;
          if (s.at.y < minY) minY = s.at.y;
          if (s.at.y > maxY) maxY = s.at.y;
          break;
      }
    }
    const spanModel = Number.isFinite(minX) ? Math.max(maxX - minX, maxY - minY) : 0;
    const targetModel = maxFloorPaper * symbolScale * viewScale;
    if (spanModel > 1e-6 && spanModel < targetModel) modelBoost = targetModel / spanModel;
  }
  const paperK = viewScale * symbolScale;
  if (modelBoost === 1 && (!hasPaper || paperK === 1)) return rawSymbols;
  return rawSymbols.map((s) => scaleSymbolPrimitive(s, s.units === "paper" ? paperK : modelBoost));
}

export function lineEndpoints(s: Extract<ResolvedSymbol, { kind: "line" }>, w: (q: Vec2) => Vec2): readonly [Vec2, Vec2] {
  if (!s.upright) return [w(s.from), w(s.to)];
  const mid = w({ x: (s.from.x + s.to.x) / 2, y: (s.from.y + s.to.y) / 2 });
  const hx = (s.to.x - s.from.x) / 2;
  const hy = (s.to.y - s.from.y) / 2;
  return [{ x: mid.x - hx, y: mid.y - hy }, { x: mid.x + hx, y: mid.y + hy }];
}

export function growBox(box: { minX: number; minY: number; maxX: number; maxY: number }, p: Vec2): void {
  if (p.x < box.minX) box.minX = p.x;
  if (p.y < box.minY) box.minY = p.y;
  if (p.x > box.maxX) box.maxX = p.x;
  if (p.y > box.maxY) box.maxY = p.y;
}

function symbolAtDetail(symbol: Pick<ResolvedSymbol, "detailLevels">, detail: DetailLevel): boolean {
  return !symbol.detailLevels || symbol.detailLevels.includes(detail);
}

/** Shared class, detail and instance lines for drawing and symbol checks. */
function planLines(model: Pick<ModelState, "elements">, part: PartInstance, type: PartTypeElement, detail: DetailLevel) {
  const classSymbolId = elementSymbolId(model.elements, part);
  const classSymbol = classSymbolId === null ? null : symbolById(classSymbolId);
  const solidProgram = type.definition.model !== undefined && isSolidProgramModel(type.definition.model);
  const levelSymbol = !classSymbol && solidProgram ? partSymbolLines(type.definition, part.values, "plan", detail) : null;
  const directSymbol = type.definition.symbol;
  const symbolSource = classSymbol
    ? [...classSymbol.primitives]
    : levelSymbol !== null
      ? directSymbol.length > 0
        ? [...levelSymbol, ...directSymbol]
        : levelSymbol
      : null;
  const rawSymbols = placedSymbol(symbolSource ? { ...type, definition: { ...type.definition, symbol: symbolSource } } : type, part);
  const filteredSymbols = rawSymbols.filter((s) => symbolAtDetail(s, detail));
  const typeDisplay = solidProgram && !classSymbol && levelSymbol === null && directSymbol.length === 0 ? "model" : type.definition.model?.planDisplay;
  return { filteredSymbols, typeDisplay };
}

/** A dimension can collapse when instance parameters resolve. A blank label
 * or a path consisting of one repeated point contributes no visible symbol. */
function drawsPlanMark(s: ResolvedSymbol): boolean {
  switch (s.kind) {
    case "text": return s.text.trim().length > 0;
    case "line": return s.from.x !== s.to.x || s.from.y !== s.to.y;
    case "polyline": {
      const first = s.points[0];
      return !!first && s.points.some(p => p.x !== first.x || p.y !== first.y);
    }
    case "rect": return s.size.x !== 0 || s.size.y !== 0;
    case "circle": return s.radius > 0;
    case "arc": return s.radius > 0 && s.sweepDeg !== 0;
  }
}

/** Can a plan draw a symbol at any detail level, without projecting the body?
 * A view can request symbols even for a type that normally draws its model. */
export function hasPartPlanSymbol(model: ModelState, part: PartInstance): boolean {
  const type = model.elements[part.typeId];
  return part.planned === undefined && type?.kind === "part_type" &&
    DETAIL_LEVELS.some(detail => planLines(model, part, type, detail).filteredSymbols.some(drawsPlanMark));
}

/** A length that belongs only to this placement's plan rectangle, in model mm. */
export interface SymbolSizeAxis {
  readonly name: string;
  readonly mm: number;
  readonly min: number;
  readonly max: number;
}

/** Only offer independent symbol edits. Never infer an editable dimension from
 * a parameter label or the projected bounds of the physical body. */
export function planSymbolResize(model: ModelState, view: ViewElement, part: PartInstance, scale: number) {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type" || part.planned || part.mount) return null;
  if (view.deleted || (view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") || !Number.isFinite(scale) || scale <= 0) return null;
  const def = type.definition;
  const [rect] = def.symbol;
  if (def.symbol.length !== 1 || rect?.kind !== "rect" || rect.units === "paper" || rect.when || rect.upright) return null;
  if (rect.center[0] !== 0 || rect.center[1] !== 0) return null;
  const axis = (d: Dim): SymbolSizeAxis | null => {
    if (typeof d === "number" || !("param" in d) || (d.scale ?? 1) !== 1 || (d.add ?? 0) !== 0) return null;
    const p = def.instanceParams.find(candidate => candidate.name === d.param);
    if (p?.kind !== "length" || p.formula !== undefined) return null;
    const mm = paramValue(def, part.values, p.name);
    if (typeof mm !== "number" || !Number.isFinite(mm) || mm <= 0) return null;
    const min = Math.max(0.01, p.min ?? 0);
    const max = p.max ?? Infinity;
    if (min >= max || mm < min || mm > max) return null;
    return { name: p.name, mm, min, max };
  };
  const width = axis(rect.size[0]);
  const depth = axis(rect.size[1]);
  if (!width || !depth || width.name === depth.name) return null;
  // Exclude the plan rectangle and follow formula dependencies of the remaining
  // dimensions, including connectors, clearances, sketches and primitive solids.
  const roots = referencedParams({ ...def, symbol: [] });
  const physical = paramsOfDims(def, Array.from(roots, param => ({ param })));
  if (physical.has(width.name) || physical.has(depth.name)) return null;

  const plan = view === model.elements[view.id] ? resolveViewElement(model.elements, view) : view;
  const look = elementLook(model, plan, part);
  const detail = look.detailLevel ?? plan.props?.detailLevel ?? "medium";
  // A model's registry symbol may supply a different rectangle at this detail.
  if (!symbolAtDetail(rect, detail)) return null;
  const symbolScale = plan.props?.symbolScale ?? 1;
  const classId = elementSymbolId(model.elements, part);
  if (classId !== null && symbolById(classId)) return null;
  const drawn = resolvePartPlan(model, part, look.planSymbol, detail, scale, symbolScale);
  if (drawn?.symbols.length !== 1 || drawn.symbols[0]?.kind !== "rect") return null;
  return { width, depth, minSpan: (rect.minPaperMm ?? 0) * scale * symbolScale };
}

export function resolvePartPlan(
  model: Pick<ModelState, "elements">,
  part: PartInstance,
  planSymbol: boolean | null,
  detail: DetailLevel,
  viewScale: number,
  symbolScale = 1,
): { readonly symbols: readonly ResolvedSymbol[]; readonly planDisplay: "symbol" | "model" | "both"; readonly bodyOutline: PlanOutline[]; readonly bodyBounds: PartLabelBox | null } | null {
  if (part.planned !== undefined) return null;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const { filteredSymbols, typeDisplay } = planLines(model, part, type, detail);
  const ownSymbols = scaleLocalSymbols(filteredSymbols, viewScale, symbolScale);
  const planDisplay = planDisplayFor(planSymbol, { typeDisplay, hasSymbol: ownSymbols.length > 0, hasBody: type.definition.model !== undefined });
  const symbols = planDisplay === "model" ? [] : ownSymbols;
  const bodyOutline: PlanOutline[] = [];
  let bodyBounds: PartLabelBox | null = null;
  if (planDisplay === "model" || planDisplay === "both" || symbols.length === 0) {
    const geom = placedGeometry(type, part);
    if (geom.length > 0) {
      const w = (q: Vec2) => partToWorld(part, q);
      const bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const p of geom) {
        if (p.kind === "cylinder" && p.axis === "z") {
          const c = w({ x: p.center[0], y: p.center[1] });
          bodyOutline.push({ kind: "circle", c, r: p.radius });
          growBox(bb, { x: c.x - p.radius, y: c.y - p.radius });
          growBox(bb, { x: c.x + p.radius, y: c.y + p.radius });
        } else if (p.kind === "extrusion" && p.profile.length >= 3) {
          const pts = p.profile.map(w);
          const [first] = pts;
          let from: Vec2 | undefined;
          for (const to of pts) {
            if (from) bodyOutline.push({ kind: "seg", a: from, b: to });
            growBox(bb, to);
            from = to;
          }
          if (from && first) bodyOutline.push({ kind: "seg", a: from, b: first });
        } else {
          const b = localBounds([p]);
          if (Number.isFinite(b.min[0]) && Number.isFinite(b.max[0])) {
            const corners = [
              w({ x: b.min[0], y: b.min[1] }),
              w({ x: b.max[0], y: b.min[1] }),
              w({ x: b.max[0], y: b.max[1] }),
              w({ x: b.min[0], y: b.max[1] }),
            ];
            for (const [i, a] of corners.entries()) {
              const b = corners[(i + 1) % 4];
              if (!b) continue;
              bodyOutline.push({ kind: "seg", a, b });
              growBox(bb, a);
            }
          }
        }
      }
      if (Number.isFinite(bb.minX)) bodyBounds = { min: { x: bb.minX, y: bb.minY }, max: { x: bb.maxX, y: bb.maxY } };
    }
  }
  return { symbols, planDisplay, bodyOutline, bodyBounds };
}

/**
 * The exact plan boundary (world-mm segments and circles) and bounding box of
 * what a plan draws for `part` at `detail` and `scale`. Shared by symbol
 * drawing, view-graphics line trimming, and label/tag collision avoidance.
 */
export function partPlanOutline(
  model: Pick<ModelState, "elements">,
  part: PartInstance,
  opts: { readonly detail?: DetailLevel; readonly scale?: number; readonly symbolScale?: number; readonly planSymbol?: boolean | null; /** The page `bounds` is square to (default: a plan that isn't turned). */ readonly page?: PageAxes; readonly includeTextBounds?: boolean } = {},
): { readonly outline: PlanOutline[]; readonly bounds: PartLabelBox | null } {
  const viewScale = opts.scale ?? DEFAULT_SYMBOL_SCALE;
  const symScale = opts.symbolScale ?? 1;
  const resolved = resolvePartPlan(model, part, opts.planSymbol ?? null, opts.detail ?? "medium", viewScale, symScale);
  if (!resolved) return { outline: [], bounds: null };
  const w = (q: Vec2) => partToWorld(part, q);
  const outline: PlanOutline[] = [];
  const extent = new PageExtent(opts.page);
  const grow = (q: Vec2) => extent.grow(q);
  const addRect = (c: Vec2, hx: number, hy: number) => {
    const corners = [w({ x: c.x - hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y - hy }), w({ x: c.x + hx, y: c.y + hy }), w({ x: c.x - hx, y: c.y + hy })];
    for (let i = 0; i < 4; i++) {
      const a = corners[i] ?? c;
      const b = corners[(i + 1) % 4] ?? c;
      outline.push({ kind: "seg", a, b });
      grow(a);
    }
  };
  for (const s of resolved.symbols) {
    switch (s.kind) {
      case "rect":
        addRect(s.center, s.size.x / 2, s.size.y / 2);
        break;
      case "circle": {
        const c = w(s.center);
        outline.push({ kind: "circle", c, r: s.radius });
        extent.grow(c, s.radius);
        break;
      }
      case "arc": {
        const pts = arcPolyline(s.center, s.radius, s.startDeg, s.sweepDeg).map(w);
        let from: Vec2 | undefined;
        for (const to of pts) {
          if (from) {
            outline.push({ kind: "seg", a: from, b: to });
            grow(from);
            grow(to);
          }
          from = to;
        }
        break;
      }
      case "line": {
        const [a, b] = lineEndpoints(s, w);
        outline.push({ kind: "seg", a, b });
        grow(a);
        grow(b);
        break;
      }
      case "polyline": {
        const pts = s.points.map(w);
        const [first] = pts;
        let from: Vec2 | undefined;
        for (const to of pts) {
          if (from) {
            outline.push({ kind: "seg", a: from, b: to });
            grow(from);
            grow(to);
          }
          from = to;
        }
        if (s.closed && pts.length > 2 && from && first) outline.push({ kind: "seg", a: from, b: first });
        break;
      }
      case "text": {
        break;
      }
    }
  }
  if (resolved.bodyOutline.length > 0 && (resolved.planDisplay === "model" || resolved.planDisplay === "both" || outline.length === 0)) {
    outline.push(...resolved.bodyOutline);
    if (resolved.bodyBounds) extent.growAll(resolved.bodyOutline);
  }
  if (outline.length === 0 && opts.includeTextBounds !== false) {
    for (const s of resolved.symbols) {
      if (s.kind !== "text") continue;
      const half = 0.6 * (s.units === "paper" ? s.heightMm : 2) * viewScale;
      addRect(s.at, half, half);
    }
  }
  return { outline, bounds: extent.box() };
}

/** Leaders and attachment grips follow the same category overrides as the drawn part.
 * Text bounds can anchor an ordinary leader, but have no face to snap to. */
export function partTagOutline(model: Pick<ModelState, "elements">, view: ViewElement, part: PartInstance, mode: "attachment" | "face" = "attachment") {
  const plan = view === model.elements[view.id] ? resolveViewElement(model.elements, view) : view;
  const look = elementLook(model, plan, part);
  return partPlanOutline(model, part, {
    detail: look.detailLevel ?? plan.props?.detailLevel,
    planSymbol: look.planSymbol,
    scale: plan.props?.scale,
    symbolScale: plan.props?.symbolScale,
    includeTextBounds: mode === "attachment",
  });
}
