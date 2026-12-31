import { z } from "zod";
import { convert } from "@permitzip/bim-units";
import { readSurfacePonding } from "./ponding-model";
import { civilStationText } from "./stationing";
import { drawingCaps,
  categoryLook,
  clipSegmentToPolygon,
  displayContextOf,
  displayResolver,
  elementLook,
  isLiveElement,
  elementsOfKind,
  estimatedTextBox,
  PartLabelIndex,
  paperLengthText,
  flatSlabTopOffsetMm,
  modelLevels,
  resolveLevelRef,
  viewLevelNames,
  organizationOf,
  unitSystemOf,
  viewPhaseId,
  type Primitive,
  type Slab,
  type Vec2,
  type ViewElement,
  type ViewGraphicsContext,
  type ViewGraphicsRow,
  type Zone,
} from "@permitzip/bim-kernel";
import { buildingSlabs, isWholeOutline } from "./building-floors";
import { readFeatureLines, resolveFeatureLinePoints } from "./feature-lines";
import { CIVIL_CLASS } from "./ids";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, standardPlantCategory } from "./site-layout";
import { evaluateSiteStatistics, floorAreaIsPartial, isZoneOfCivilClass } from "./site-zoning";
import { evaluateZoningEnvelope, EDGE_ROLES, heightCapControlSchema, setbackControlSchema, type EdgeRole } from "./zoning-envelope";
import { evaluateSweptPath, evaluateTerrainLine } from "./swept-path";
import { evaluateEscPlan } from "./esc";
import { plantSizeText, siteAreaText, siteDistanceText, siteElevationText } from "./units-text";
import { CIVIL_ELEVATION_REFERENCES, civilViewElevationFrame, type CivilElevationFrame, type CivilElevationReference } from "./vertical-datum";

/**
 * 2D Civil Site Plan, E&SC, and Landscape Plan Graphics Overlay (`VIEW_GRAPHICS_POINT`).
 *
 * Driven by `view.props.civilSite`:
 * - `"site_plan"` (`C-100`): Parcel boundary with on-plan bearing/distance labels (`L1..Ln`),
 *   labeled setback envelope, hatched easements, drawn 9'×18' parking stall striping & ADA
 *   aisle hatching, bay stall-count callouts, fire-lane swept-path envelope, and a clean
 *   building footprint mask hiding interior room/MEP clutter.
 * - `"esc"` (`C-103`): Bold LOD boundary with inline `LOD` labels, labeled linear BMPs
 *   (`— SF —` with fence ticks, `— SSF —`, `— DD —`), hatched construction entrance & stockpile,
 *   seeding zone tags, clean building pad footprint, and a compact E&SC symbol/line legend.
 * - `"landscaping"` (`C-104`): Tinted & stippled landscape planting beds with role labels,
 *   clean parcel/building/paving context, and a compact landscape legend.
 */

export const CIVIL_SITE_OVERLAY_MODES = ["off", "site_plan", "grading", "esc", "landscaping", "utilities", "photometrics"] as const;
export type CivilSiteOverlayMode = (typeof CIVIL_SITE_OVERLAY_MODES)[number];

export interface CivilSiteViewProps {
  readonly mode?: CivilSiteOverlayMode;
  /** Mask the building interior with a crisp white fill + bold footprint outline (default true on site/esc/landscaping). */
  readonly maskBuildingInterior?: boolean;
  /** Draw 9'×18' parking stall striping and ADA striping inside `civil.parking_bay` zones (default true on site_plan). */
  readonly showParkingStriping?: boolean;
  /** Draw parcel boundary metes-and-bounds bearing/distance labels (`L1..Ln`) directly on the plan (default true on site_plan). */
  readonly showMetesAndBounds?: boolean;
  /** Show swept paths by default on site plans. On grading plans, opt in to saved terrain checks. */
  readonly showSweptPath?: boolean;
  /** On a grading plan, draw the live ponding result for this proposed surface (null clears it). */
  readonly pondingSurfaceId?: string | null;
  /** Filter E&SC overlay to a specific construction stage id. */
  readonly escStageId?: string;
  /** Draw compact on-sheet civil legend box inside top-right corner of the viewport (default true on esc & landscaping). */
  readonly showLegend?: boolean;
  /**
   * Which elevations grading contours, spot grades and FFE labels print: `"datum"` reads them in the
   * site's vertical datum (`site.crs.verticalDatum`, e.g. NAVD88) through the project base point's datum
   * elevation; `"project"` (default) prints project elevations (project zero = 0). A site with no vertical datum prints
   * project elevations either way.
   */
  readonly elevations?: CivilElevationReference;
  /** Explicitly identify a flat slab whose top is the finished floor. Omit or clear to hide FFE. */
  readonly finishedFloorSlabId?: string | null;
  /** Zone fills, outlines, hatching and the overlay's zone labels. Absent: drawn. */
  readonly showFills?: boolean;
  readonly showOutlines?: boolean;
  readonly showHatching?: boolean;
  readonly showZoneLabels?: boolean;
  /** One zone's own colour and outline pen, by element id; beats the class's `categoryOverrides`. */
  readonly zoneStyles?: Readonly<Record<string, { readonly colour?: string; readonly weight?: "thin" | "medium" | "wide" | "heavy" }>>;
  /** Live derived buildable envelope overlay drawn from `evaluateZoningEnvelope` on site plans. */
  readonly zoningEnvelope?: {
    readonly parcelId: string;
    readonly edges: readonly EdgeRole[];
    readonly setbacks: {
      readonly front?: { readonly valueMm: number; readonly source: string; readonly verified?: boolean } | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean };
      readonly side?: { readonly valueMm: number; readonly source: string; readonly verified?: boolean } | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean };
      readonly rear?: { readonly valueMm: number; readonly source: string; readonly verified?: boolean } | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean };
    };
    readonly heightCap?: { readonly valueMm: number; readonly basis: string; readonly source: string; readonly verified?: boolean } | { readonly fromParcel: true; readonly basis?: string; readonly source?: string; readonly verified?: boolean } | { readonly none: true; readonly source: string; readonly verified?: boolean };
    readonly showEdgeLabels?: boolean;
  };
}

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    /** Civil plan graphics: parcel bearings, setbacks, easements, parking striping, swept paths, E&SC linetypes, and planting beds. */
    readonly civilSite?: CivilSiteViewProps;
  }
}

export const civilSiteViewPropsSchema = z
  .object({
    mode: z.enum(CIVIL_SITE_OVERLAY_MODES).optional(),
    maskBuildingInterior: z.boolean().optional(),
    showParkingStriping: z.boolean().optional(),
    showMetesAndBounds: z.boolean().optional(),
    showSweptPath: z.boolean().optional(),
    pondingSurfaceId: z.string().trim().min(1).max(256).nullable().optional(),
    escStageId: z.string().max(120).optional(),
    showLegend: z.boolean().optional(),
    elevations: z.enum(CIVIL_ELEVATION_REFERENCES).optional(),
    finishedFloorSlabId: z.string().trim().min(1).max(256).nullable().optional(),
    showFills: z.boolean().optional(),
    showOutlines: z.boolean().optional(),
    showHatching: z.boolean().optional(),
    showZoneLabels: z.boolean().optional(),
    zoneStyles: z
      .record(z.string().min(1).max(256), z.object({ colour: z.string().regex(/^#[0-9a-f]{6}$/i, "a colour as #rrggbb"), weight: z.enum(["thin", "medium", "wide", "heavy"]) }).partial().strict())
      .refine((o) => Object.keys(o).length <= 500, "A view can style at most 500 zones.")
      .optional(),
    zoningEnvelope: z.strictObject({
      parcelId: z.string().trim().min(1).max(200),
      edges: z.array(z.enum(EDGE_ROLES)).max(500),
      setbacks: z.strictObject({
        front: setbackControlSchema.optional(),
        side: setbackControlSchema.optional(),
        rear: setbackControlSchema.optional(),
      }),
      heightCap: heightCapControlSchema.optional(),
      showEdgeLabels: z.boolean().optional(),
    }).optional(),
  })
  .strict();

export function civilSiteViewRefusal(_hints: object, viewType: ViewElement["viewType"]): string | null {
  if (viewType !== "floor_plan") {
    return "Civil site overlays draw on floor/site plans. Set them on a floor plan view.";
  }
  return null;
}

const FT_MM = 304.8;

function zoneOutlineOf(z: Zone): readonly Vec2[] | null {
  const b = z.bounds as { readonly kind?: string; readonly outline?: readonly Vec2[] } | undefined;
  return b?.kind === "outline" && Array.isArray(b.outline) && b.outline.length >= 3 ? b.outline : null;
}

function polyBounds(pts: readonly Vec2[]): { minX: number; minY: number; maxX: number; maxY: number; cx: number; cy: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, w: maxX - minX, h: maxY - minY };
}

/** What a part's label prints: its mark, or its type code while it has none. A part placed without a mark stores "". */
const markOr = (mark: unknown, code: string): string => String(mark ?? "").trim() || code;

function insideWindow(p: Vec2, w: { min: Vec2; max: Vec2 }, pad = 1): boolean {
  return p.x >= w.min.x + pad && p.x <= w.max.x - pad && p.y >= w.min.y + pad && p.y <= w.max.y - pad;
}

function clipPolyToRect(pts: readonly Vec2[], minX: number, minY: number, maxX: number, maxY: number): Vec2[] {
  const clipEdge = (
    poly: readonly Vec2[],
    inside: (p: Vec2) => boolean,
    intersect: (a: Vec2, b: Vec2) => Vec2,
  ): Vec2[] => {
    const out: Vec2[] = [];
    let prev = poly.at(-1);
    if (!prev) return out;
    for (const curr of poly) {
      const currIn = inside(curr);
      const prevIn = inside(prev);
      if (currIn) {
        if (!prevIn) out.push(intersect(prev, curr));
        out.push(curr);
      } else if (prevIn) {
        out.push(intersect(prev, curr));
      }
      prev = curr;
    }
    return out;
  };
  let p = [...pts];
  if (p.length < 3) return [];
  p = clipEdge(p, (v) => v.x >= minX, (a, b) => ({ x: minX, y: a.y + ((b.y - a.y) * (minX - a.x)) / (b.x - a.x || 1e-9) }));
  if (p.length < 3) return [];
  p = clipEdge(p, (v) => v.x <= maxX, (a, b) => ({ x: maxX, y: a.y + ((b.y - a.y) * (maxX - a.x)) / (b.x - a.x || 1e-9) }));
  if (p.length < 3) return [];
  p = clipEdge(p, (v) => v.y >= minY, (a, b) => ({ x: a.x + ((b.x - a.x) * (minY - a.y)) / (b.y - a.y || 1e-9), y: minY }));
  if (p.length < 3) return [];
  p = clipEdge(p, (v) => v.y <= maxY, (a, b) => ({ x: a.x + ((b.x - a.x) * (maxY - a.y)) / (b.y - a.y || 1e-9), y: maxY }));
  return p;
}

function drawClosedPoly(
  prims: Primitive[],
  ctx: ViewGraphicsContext,
  pts: readonly Vec2[],
  opts: { pen?: "thin" | "medium" | "wide" | "heavy"; color?: string; dash?: readonly number[]; fill?: string; grey?: number },
): void {
  if (pts.length < 3) return;
  const paperPts = clipPolyToRect(
    pts.map((p) => ctx.toPaper(p)),
    ctx.window.min.x,
    ctx.window.min.y,
    ctx.window.max.x,
    ctx.window.max.y,
  );
  if (paperPts.length < 3) return;
  if (opts.fill) {
    prims.push({ kind: "fill", points: paperPts, grey: opts.grey ?? 0.94, color: opts.fill });
  }
  for (const [i, a] of paperPts.entries()) {
    const b = paperPts[i + 1] ?? paperPts[0];
    if (!b) break;
    prims.push({
      kind: "line",
      a,
      b,
      pen: opts.pen ?? "thin",
      ...(opts.color ? { color: opts.color } : {}),
      ...(opts.dash ? { dash: opts.dash } : {}),
    });
  }
}

/** Lines `drawHatchInRect` drew, so a view can hide hatching without hiding outlines. */
const hatchLines = new WeakSet<Primitive>();

function drawHatchInRect(
  prims: Primitive[],
  ctx: ViewGraphicsContext,
  pts: readonly Vec2[],
  spacingMm: number,
  color: string,
  angle: "diag45" | "cross" = "diag45",
): void {
  const b = polyBounds(pts);
  if (b.w < 200 || b.h < 200) return;
  const step = Math.max(400, spacingMm);
  const drawDiag = (flip: boolean) => {
    const diag = b.w + b.h;
    for (let d = step; d < diag; d += step) {
      let x0: number;
      let y0: number;
      let x1: number;
      let y1: number;
      if (!flip) {
        x0 = b.minX + Math.max(0, d - b.h);
        y0 = b.minY + Math.min(b.h, d);
        x1 = b.minX + Math.min(b.w, d);
        y1 = b.minY + Math.max(0, d - b.w);
      } else {
        x0 = b.minX + Math.max(0, d - b.h);
        y0 = b.maxY - Math.min(b.h, d);
        x1 = b.minX + Math.min(b.w, d);
        y1 = b.maxY - Math.max(0, d - b.w);
      }
      const line: Primitive = {
        kind: "line",
        a: ctx.toPaper({ x: x0, y: y0 }),
        b: ctx.toPaper({ x: x1, y: y1 }),
        pen: "thin",
        color,
      };
      hatchLines.add(line);
      prims.push(line);
    }
  };
  drawDiag(false);
  if (angle === "cross") drawDiag(true);
}

type SiteTag = Extract<Primitive, { kind: "text" }>;

/** Reserve the actual printed labels, including those already drawn by the plan.
 * Paper coordinates become model millimetres only at the kernel index. */
function siteLabelSpace(ctx: ViewGraphicsContext) {
  const taken = new PartLabelIndex(ctx.scale);
  const box = (points: readonly Vec2[]) => {
    const b = polyBounds(points);
    return { min: { x: (b.minX - 0.4) * ctx.scale, y: (b.minY - 0.4) * ctx.scale }, max: { x: (b.maxX + 0.4) * ctx.scale, y: (b.maxY + 0.4) * ctx.scale } };
  };
  const reserve = (points: readonly Vec2[]) => taken.add(box(points));
  const clear = (points: readonly Vec2[]) => !taken.overlaps(box(points));
  const fits = (points: readonly Vec2[]) => points.every((p) => insideWindow(p, ctx.window, 1)) && clear(points);
  return { reserve, clear, fits };
}

type SiteLabelSpace = ReturnType<typeof siteLabelSpace>;

function drawLabeledPolyline(
  prims: Primitive[],
  ctx: ViewGraphicsContext,
  pts: readonly Vec2[],
  closed: boolean,
  opts: {
    pen: "thin" | "medium" | "wide" | "heavy";
    color: string;
    dash?: readonly number[];
    code?: string;
    ticks?: "fence" | "dike" | "double";
    placeTag?: (tag: SiteTag, alternatives: Vec2[]) => void;
  },
): void {
  if (pts.length < 2) return;
  for (const [i, aM] of pts.entries()) {
    const bM = pts[i + 1] ?? (closed ? pts[0] : undefined);
    if (!bM) break;
    const a = ctx.toPaper(aM);
    const b = ctx.toPaper(bM);
    prims.push({
      kind: "line",
      a,
      b,
      pen: opts.pen,
      color: opts.color,
      ...(opts.dash ? { dash: opts.dash } : {}),
    });

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 3) continue;
    const nx = -dy / len;
    const ny = dx / len;

    if (opts.ticks === "double") {
      const off = 0.7;
      prims.push({
        kind: "line",
        a: { x: a.x + nx * off, y: a.y + ny * off },
        b: { x: b.x + nx * off, y: b.y + ny * off },
        pen: "thin",
        color: opts.color,
      });
    } else if (opts.ticks === "fence") {
      const tickStep = 5.5;
      for (let d = tickStep * 0.5; d < len - 2; d += tickStep) {
        const px = a.x + (dx / len) * d;
        const py = a.y + (dy / len) * d;
        prims.push({
          kind: "line",
          a: { x: px - nx * 0.9, y: py - ny * 0.9 },
          b: { x: px + nx * 0.9, y: py + ny * 0.9 },
          pen: "thin",
          color: opts.color,
        });
      }
    } else if (opts.ticks === "dike") {
      const step = 7;
      for (let d = step * 0.5; d < len - 2; d += step) {
        const px = a.x + (dx / len) * d;
        const py = a.y + (dy / len) * d;
        const ux = dx / len;
        const uy = dy / len;
        prims.push({
          kind: "line",
          a: { x: px - ux * 1.1 + nx * 1.1, y: py - uy * 1.1 + ny * 1.1 },
          b: { x: px + ux * 1.1, y: py + uy * 1.1 },
          pen: "thin",
          color: opts.color,
        });
        prims.push({
          kind: "line",
          a: { x: px - ux * 1.1 - nx * 1.1, y: py - uy * 1.1 - ny * 1.1 },
          b: { x: px + ux * 1.1, y: py + uy * 1.1 },
          pen: "thin",
          color: opts.color,
        });
      }
    }

    if (opts.code && len >= 14) {
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (insideWindow(mid, ctx.window, 2)) {
        const tag: SiteTag = {
          kind: "text",
          at: { x: mid.x, y: mid.y + 0.55 },
          text: opts.code,
          size: 1.5,
          anchor: "middle",
          bold: true,
          color: opts.color,
          mask: true,
        };
        if (opts.placeTag) {
          // Slide along this segment only. Keep short runs clear of their endpoints.
          const step = Math.min(6, len / 2 - 2);
          opts.placeTag(tag, [step, -step].map((d) => ({ x: tag.at.x + d * dx / len, y: tag.at.y + d * dy / len })));
        } else prims.push(tag);
      }
    }
  }
}

function drawParkingBayStriping(prims: Primitive[], ctx: ViewGraphicsContext, zone: Zone, outline: readonly Vec2[]): void {
  const b = polyBounds(outline);
  const vals = (zone.values ?? {}) as Record<string, unknown>;
  const stallCount = typeof vals[SITE_LAYOUT_PARAM.stallCount] === "number" ? (vals[SITE_LAYOUT_PARAM.stallCount] as number) : 0;
  const adaCount = typeof vals[SITE_LAYOUT_PARAM.adaStallCount] === "number" ? (vals[SITE_LAYOUT_PARAM.adaStallCount] as number) : 0;

  // Soft cool asphalt tint under parking bay
  drawClosedPoly(prims, ctx, outline, { pen: "medium", color: "#334155", fill: "#e8ecf1", grey: 0.92 });

  const horizontal = b.w >= b.h;
  const count = Math.max(1, stallCount || Math.round((horizontal ? b.w : b.h) / (9 * FT_MM)));
  const span = horizontal ? b.w : b.h;
  const step = span / count;

  // Stall divider lines (crisp white/dark striping)
  for (let i = 1; i < count; i++) {
    const isAdaDivider = i <= adaCount;
    const p1 = horizontal ? { x: b.minX + i * step, y: b.minY } : { x: b.minX, y: b.minY + i * step };
    const p2 = horizontal ? { x: b.minX + i * step, y: b.maxY } : { x: b.maxX, y: b.minY + i * step };
    prims.push({
      kind: "line",
      a: ctx.toPaper(p1),
      b: ctx.toPaper(p2),
      pen: "thin",
      color: isAdaDivider ? "#1d4ed8" : "#475569",
    });
  }

  // Highlight ADA stalls in crisp blue + "ADA" label
  if (adaCount > 0) {
    const adaSpan = Math.min(span, adaCount * step);
    const adaPoly: Vec2[] = horizontal
      ? [
          { x: b.minX, y: b.minY },
          { x: b.minX + adaSpan, y: b.minY },
          { x: b.minX + adaSpan, y: b.maxY },
          { x: b.minX, y: b.maxY },
        ]
      : [
          { x: b.minX, y: b.minY },
          { x: b.maxX, y: b.minY },
          { x: b.maxX, y: b.minY + adaSpan },
          { x: b.minX, y: b.minY + adaSpan },
        ];
    drawClosedPoly(prims, ctx, adaPoly, { pen: "medium", color: CIVIL_INK.accessible, fill: "#dbeafe", grey: 0.88 });
    const ab = polyBounds(adaPoly);
    const ac = ctx.toPaper({ x: ab.cx, y: ab.cy });
    if (insideWindow(ac, ctx.window, 2)) {
      prims.push({
        kind: "text",
        at: { x: ac.x, y: ac.y + 0.55 },
        text: `${adaCount} ADA`,
        size: 1.5,
        anchor: "middle",
        bold: true,
        color: "#1d4ed8",
        mask: true,
      });
    }
  }

  // Overall bay count label
  const labelCenter = horizontal
    ? ctx.toPaper({ x: b.minX + (adaCount > 0 ? Math.min(b.w * 0.65, (adaCount * step + b.w) * 0.5) : b.w * 0.5), y: b.cy })
    : ctx.toPaper({ x: b.cx, y: b.cy });
  if (insideWindow(labelCenter, ctx.window, 2)) {
    const label = adaCount > 0 ? `${stallCount} STALLS (${adaCount} ADA)` : `${stallCount} STALLS`;
    prims.push({
      kind: "text",
      at: { x: labelCenter.x, y: labelCenter.y + 0.6 },
      text: label,
      size: 1.65,
      anchor: "middle",
      bold: true,
      color: "#0f172a",
      mask: true,
    });
  }
}

/** Only the explicitly identified floor may supply FFE. Its top must be
 * flat and its level unambiguous. Use the same face as the section and 3D view. */
function ffeText(ctx: ViewGraphicsContext, slab: Slab, frame: CivilElevationFrame): string | null {
  const p = slab.placement;
  if (p?.kind !== "area" || !Number.isFinite(p.offsetMm) || (p.slope && p.slope.rise !== 0)) return null;
  const level = resolveLevelRef(modelLevels(ctx.model), p.levelId);
  if (!level.ok) return null;
  const topMm = level.level.elevationMm + flatSlabTopOffsetMm(slab);
  if (!Number.isFinite(topMm)) return null;
  const elevation = siteElevationText((topMm + frame.offsetMm) / FT_MM, unitSystemOf(ctx.model));
  return `FFE ${elevation}${frame.datum ? ` ${frame.datum}` : ""}`;
}

/** The largest footprint can carry a general title, never an inferred finished floor. */
function drawBuildingFootprintMask(prims: Primitive[], ctx: ViewGraphicsContext, lead: string, ffe?: { readonly frame: CivilElevationFrame; readonly separator: string; readonly slabId?: string | null }, space?: SiteLabelSpace): void {
  const slabs = [...elementsOfKind(ctx.model.elements, "slab")] as Slab[];
  const display = displayResolver(ctx.model, displayContextOf(ctx.view));
  const levels = viewLevelNames(ctx.model, ctx.view.props?.level, ctx.view.props?.levelElevationMm);
  const floors = new Set(buildingSlabs(ctx.model).floors.map((s) => s.id));
  const bldgSlabs = slabs.filter((s) => {
    if (!isLiveElement(s) || !display(s).visible) return false;
    if (s.id !== ffe?.slabId && !floors.has(s.id)) return false;
    const lvl = s.partition?.level ?? "";
    if (levels ? !levels.has(lvl) : lvl && lvl !== "L1" && !lvl.toLowerCase().includes("level 1") && !lvl.toLowerCase().includes("ground")) return false;
    // One with a damaged corner has no true shape to draw. The label says the area is incomplete.
    return isWholeOutline(s.outline);
  });

  let largestSlab: Slab | null = null;
  let largestArea = -1;
  for (const s of bldgSlabs) {
    drawClosedPoly(prims, ctx, s.outline, { pen: "heavy", color: "#0f172a", fill: "#f8fafc", grey: 0.97 });
    const b = polyBounds(s.outline);
    const a = b.w * b.h;
    // An explicitly selected floor takes priority, even if a larger apron is also visible.
    if (!insideWindow(ctx.toPaper({ x: b.cx, y: b.cy }), ctx.window, 4)) continue;
    if (s.id === ffe?.slabId || a > largestArea) {
      largestArea = s.id === ffe?.slabId ? Infinity : a;
      largestSlab = s;
    }
  }
  if (largestSlab) {
    const ffeLabel = ffe && largestSlab.id === ffe.slabId ? ffeText(ctx, largestSlab, ffe.frame) : null;
    const titleLine = ffeLabel && ffe ? `${lead}${ffe.separator}${ffeLabel}` : lead;
    const b = polyBounds(largestSlab.outline);
    const c = ctx.toPaper({ x: b.cx, y: b.cy });
    if (insideWindow(c, ctx.window, 4)) {
      const title: SiteTag = {
        kind: "text",
        at: { x: c.x, y: c.y - 1.2 },
        text: "PROPOSED BUILDING",
        size: 2.1,
        anchor: "middle",
        bold: true,
        color: "#0f172a",
        mask: true,
      };
      const subtitle: SiteTag = {
        kind: "text",
        at: { x: c.x, y: c.y + 1.8 },
        text: titleLine,
        size: 1.45,
        anchor: "middle",
        color: "#334155",
        mask: true,
      };
      const pair = (dy: number) => [title, subtitle].map((tag) => ({ ...tag, at: { x: tag.at.x, y: tag.at.y + dy } }));
      // Move both lines together inside the footprint if the centre is occupied.
      const offset = space && [0, 4, -4, 8, -8, 12, -12].find((dy) =>
        Math.abs(dy) + 4 <= b.h / (2 * ctx.scale) && space.fits(pair(dy).flatMap(estimatedTextBox)));
      prims.push(...pair(offset ?? 0));
      space?.reserve(largestSlab.outline.map((p) => ctx.toPaper(p)));
    }
  }
}

/**
 * The grading plan's elevation note, bottom-left inside the viewport: which
 * elevations the contours and spot grades print, and where project zero sits
 * in the site's vertical datum when one is set.
 */
function drawElevationDatumNote(prims: Primitive[], ctx: ViewGraphicsContext, frame: CivilElevationFrame): void {
  const units = unitSystemOf(ctx.model);
  const lines: string[] = frame.datum
    ? [`ELEVATIONS: ${frame.datum}`]
    : [frame.site ? "ELEVATIONS: PROJECT" : "ELEVATIONS: PROJECT — NO VERIFIED VERTICAL TIE"];
  if (frame.site) lines.push(`PROJECT ZERO = ${siteElevationText(frame.site.projectZeroMm / FT_MM, units)} ${frame.site.datum}`);
  const lineH = 2.4;
  const x = ctx.window.min.x + 4;
  const yLast = ctx.window.max.y - 4;
  if (ctx.window.max.x - ctx.window.min.x < 70 || ctx.window.max.y - ctx.window.min.y < lines.length * lineH + 10) return;
  lines.forEach((text, i) => {
    prims.push({
      kind: "text",
      at: { x, y: yLast - (lines.length - 1 - i) * lineH },
      text,
      size: i === 0 ? 1.6 : 1.4,
      anchor: "start",
      bold: i === 0,
      color: "#0f172a",
      mask: true,
    });
  });
}

/** One ink per item, read by both the plan and its key, so a colour can't change in one and not the other. */
const CIVIL_INK = {
  parcel: "#0f172a",
  setback: "#0369a1",
  easement: "#7c3aed",
  accessible: "#1d4ed8",
  fireLane: "#dc2626",
  limitOfDisturbance: "#b91c1c",
  siltFence: "#c2410c",
  superSiltFence: "#9a3412",
  diversionDike: "#0369a1",
  constructionEntrance: "#334155",
  inletProtection: "#0f766e",
  stockpile: "#b45309",
  shadeTree: "#166534",
  evergreenTree: "#14532d",
  shrub: "#15803d",
  plantingBed: "#166534",
} as const;

/** What a view asks of one civil class or zone: `#rrggbb` ink and an outline pen. Absent fields keep the overlay's own. */
interface CivilInk {
  readonly colour?: string;
  readonly weight?: "thin" | "medium" | "wide" | "heavy";
}

/** The zone classes a view can restyle, with the name a legend row gives each. */
const ZONE_CLASSES: ReadonlyArray<readonly [string, string]> = [
  [SITE_LAYOUT_CLASS.parcel, "Property / Parcel Boundary"],
  [SITE_LAYOUT_CLASS.setback, "Building Setback Line"],
  [SITE_LAYOUT_CLASS.easement, "Public Utility Easement"],
  [SITE_LAYOUT_CLASS.pavementArea, "Paving"],
  [SITE_LAYOUT_CLASS.sidewalk, "Sidewalk"],
  [SITE_LAYOUT_CLASS.openSpace, "Open Space"],
  [SITE_LAYOUT_CLASS.parkingBay, "Parking"],
  [SITE_LAYOUT_CLASS.escLod, "Limit of Disturbance"],
  [SITE_LAYOUT_CLASS.escStockpile, "Topsoil Stockpile"],
  [SITE_LAYOUT_CLASS.escSeedingZone, "Seeding / Mulch"],
  [SITE_LAYOUT_CLASS.landscapeBed, "Mulched Planting Bed"],
];

/** The view's category override for a class (`categoryOverrides`, the class's parents included). */
function classInk(view: ViewElement, classId: string): CivilInk {
  const look = categoryLook(view, classId);
  const weight = look.lineWeights.projection ?? look.lineWeights.cut;
  return { ...(look.colour ? { colour: look.colour } : {}), ...(weight ? { weight } : {}) };
}

/** Overlay default, then the class override, then this zone's own (`civilSite.zoneStyles`). */
function zoneInk(view: ViewElement, zone: Zone, hints: CivilSiteViewProps): CivilInk {
  const found = ZONE_CLASSES.find(([id]) => isZoneOfCivilClass(zone, id));
  return { ...(found ? classInk(view, found[0]) : {}), ...hints.zoneStyles?.[zone.id] };
}

/** Apply a view's switches and ink to what was drawn for one zone (`prims` from `from` on). */
function restyleZone(prims: Primitive[], from: number, ink: CivilInk, hints: CivilSiteViewProps): void {
  const kept: Primitive[] = [];
  for (const p of prims.splice(from)) {
    if (p.kind === "fill") {
      if (hints.showFills !== false) kept.push(p);
    } else if (p.kind === "line") {
      const hatch = hatchLines.has(p);
      if ((hatch ? hints.showHatching : hints.showOutlines) === false) continue;
      // Accessible stalls keep their own blue, so a bay's colour can't hide them.
      const color = p.color === CIVIL_INK.accessible ? undefined : ink.colour;
      const pen = hatch ? undefined : ink.weight;
      kept.push(color || pen ? { ...p, ...(color ? { color } : {}), ...(pen ? { pen } : {}) } : p);
    } else if (p.kind === "text") {
      if (hints.showZoneLabels !== false) kept.push(ink.colour ? { ...p, color: ink.colour } : p);
    } else kept.push(p);
  }
  for (const p of kept) prims.push(p);
}

interface LegendRow {
  readonly code: string;
  readonly label: string;
  readonly color?: string;
  readonly tone?: "halftone";
  readonly dash?: readonly number[];
  readonly pen?: "thin" | "medium" | "wide" | "heavy";
  /** The zone class this row keys, so it follows the view's ink. */
  readonly classId?: string;
  /** Only these zones of the class are keyed by the row; absent means all of them. */
  readonly zoneIds?: ReadonlySet<string>;
}

/**
 * The legend as the view draws it. A class row takes the ink its zones share; zones that differ get a row each,
 * and the class row goes when none of them is left to key.
 */
function inkedRows(ctx: ViewGraphicsContext, hints: CivilSiteViewProps, zones: readonly Zone[], rows: readonly LegendRow[], extra: readonly string[]): LegendRow[] {
  const inked = (row: LegendRow, ink: CivilInk): LegendRow => ({ ...row, ...(ink.colour ? { color: ink.colour } : {}), ...(ink.weight ? { pen: ink.weight } : {}) });
  const own: LegendRow[] = [];
  const keyed = (classId: string, row: LegendRow): LegendRow[] => {
    const drawn = zones.filter((z) => isZoneOfCivilClass(z, classId) && zoneOutlineOf(z) && (row.zoneIds?.has(z.id) ?? true));
    const inks = drawn.map((z) => zoneInk(ctx.view, z, hints));
    const first = inks[0];
    if (first && inks.every((i) => i.colour === first.colour && i.weight === first.weight)) return [inked(row, first)];
    for (const [i, zone] of drawn.entries()) if (hints.zoneStyles?.[zone.id]) own.push(inked({ ...row, code: "", label: zone.name }, inks[i] ?? {}));
    return drawn.length > 0 && drawn.every((z) => hints.zoneStyles?.[z.id]) ? [] : [inked(row, classInk(ctx.view, classId))];
  };
  const out = rows.flatMap((row) => (row.classId ? keyed(row.classId, row) : [row]));
  // Classes the standard legend doesn't key get a row only once the view restyles them.
  for (const [classId, label] of ZONE_CLASSES) {
    if (!extra.includes(classId) || !zones.some((z) => isZoneOfCivilClass(z, classId) && Object.keys(zoneInk(ctx.view, z, hints)).length > 0)) continue;
    out.push(...keyed(classId, { code: "", label }));
  }
  return [...out, ...own];
}

function drawCompactLegend(
  prims: Primitive[],
  ctx: ViewGraphicsContext,
  title: string,
  items: readonly LegendRow[],
  space?: SiteLabelSpace,
): void {
  const rowH = 3.2;
  const boxW = 48;
  const boxH = 5.8 + items.length * rowH;
  if (ctx.window.max.x - ctx.window.min.x < boxW + 14 || ctx.window.max.y - ctx.window.min.y < boxH + 14) return;
  const x = ctx.window.max.x - boxW - 14;
  const top = ctx.window.min.y + 4;
  // Keep the legend on the right, clearing grid heads and plant canopies.
  const y = space ? Array.from({ length: 12 }, (_, i) => top + i * boxH / 2)
    .find((v) => space.fits([{ x, y: v }, { x: x + boxW, y: v + boxH }])) ?? top : top;

  prims.push({
    kind: "fill",
    points: [
      { x, y },
      { x: x + boxW, y },
      { x: x + boxW, y: y + boxH },
      { x, y: y + boxH },
    ],
    grey: 0.98,
    color: "#ffffff",
  });
  prims.push({ kind: "rect", at: { x, y }, size: { x: boxW, y: boxH }, pen: "medium", color: "#0f172a" });
  prims.push({ kind: "text", at: { x: x + 2, y: y + 3.4 }, text: title, size: 1.6, anchor: "start", bold: true, color: "#0f172a" });
  prims.push({ kind: "line", a: { x, y: y + 4.8 }, b: { x: x + boxW, y: y + 4.8 }, pen: "thin", color: "#94a3b8" });

  for (const [i, it] of items.entries()) {
    const ry = y + 7.4 + i * rowH;
    prims.push({
      kind: "line",
      a: { x: x + 2, y: ry - 0.5 },
      b: { x: x + 13, y: ry - 0.5 },
      pen: it.pen ?? "medium",
      ...(it.color ? { color: it.color } : {}),
      ...(it.tone ? { tone: it.tone } : {}),
      ...(it.dash ? { dash: it.dash } : {}),
    });
    if (it.code) {
      prims.push({
        kind: "text",
        at: { x: x + 7.5, y: ry },
        text: it.code,
        size: 1.2,
        anchor: "middle",
        bold: true,
        ...(it.color ? { color: it.color } : {}),
        ...(it.tone ? { tone: it.tone } : {}),
        mask: true,
      });
    }
    prims.push({
      kind: "text",
      at: { x: x + 15, y: ry + 0.1 },
      text: it.label,
      size: 1.35,
      anchor: "start",
      color: "#1e293b",
    });
  }
}

/** A selected proposal's live ponding receipt: the full model still decides overlaps and outlet evidence. */
function drawPonding(ctx: ViewGraphicsContext, surfaceId: string): void {
  const raw = ctx.model.elements[surfaceId];
  const display = displayResolver(ctx.model, displayContextOf(ctx.view));
  const selected = raw && isLiveElement(raw) && display(raw).visible && elementLook(ctx.model, ctx.view, raw).visible;
  const row = selected ? readSurfacePonding(ctx.model.elements).find(r => r.surfaceId === surfaceId) : undefined;
  const result = row?.result;
  const unknown = result?.pockets.find(p => p.classification === "not-proven");
  const labels: string[] = [];
  const metric = unitSystemOf(ctx.model) === "metric";
  const number = (n: number) => Number(n.toPrecision(5)).toString();
  const length = (mm: number) => metric ? number(mm / 1000) + " m" : number(convert(mm, "mm", "ft")) + " ft";
  const area = (mm2: number) => metric ? number(mm2 / 1e6) + " m²" : number(convert(mm2 / 1e6, "m2", "ft2")) + " ft²";
  const volume = (mm3: number) => metric ? number(mm3 / 1e9) + " m³" : number(convert(mm3 / 1e9, "m3", "yd3")) + " yd³";
  if (!row || !result || result.status !== "ok" || unknown) {
    labels.push("NOT PROVEN", result?.reason ?? unknown?.unknownReasons?.[0] ?? "Selected proposed surface unavailable.");
  } else {
    const pockets = result.pockets.filter(p => p.classification === "ponding");
    if (!pockets.length) {
      labels.push(result.pockets.length ? "NO UNINTENDED POCKET ABOVE LIMIT" : "NO MODELLED POCKET",
        "Drafting limit: " + length(result.thresholdMm), "Downstream drainage not checked.");
      const pocket = result.pockets.length === 1 ? result.pockets[0] : undefined;
      const ids = pocket?.coveringBasinIds;
      if (pocket?.classification === "intended-basin" && ids && ids.length > 1) {
        labels.push("One pocket: " + volume(pocket.volumeMm3));
        // A hidden basin still affects intent, but its id must not print through a view restriction.
        const visible = ids.every(id => {
          const basin = ctx.model.elements[id];
          return isLiveElement(basin) && display(basin).visible && elementLook(ctx.model, ctx.view, basin).visible;
        });
        labels.push(visible ? "Covering basins: " + ids.join(", ") : "See grading diagnostics.");
      }
    } else {
      const single = pockets.length === 1 ? pockets[0] : undefined;
      labels.push("PONDING  /  " + pockets.length + (pockets.length === 1 ? " pocket" : " pockets"),
        "Max depth: " + length(Math.max(...pockets.map(p => p.depthMm))),
        "Area: " + area(pockets.reduce((sum, p) => sum + p.areaMm2, 0)),
        "Volume: " + volume(pockets.reduce((sum, p) => sum + p.volumeMm3, 0)),
        single ? "Spill elevation (project): " + length(single.spillMm) : "Spill points marked where visible.");
      for (const pocket of pockets) {
        // Convex non-overlapping pieces are the native solver's footprint, not a second contour approximation.
        for (const poly of pocket.footprint) {
          const clipped = clipPolyToRect(poly.map(ctx.toPaper), ctx.window.min.x, ctx.window.min.y, ctx.window.max.x, ctx.window.max.y);
          if (clipped.length >= 3) ctx.prims.push({ kind: "fill", points: clipped, grey: 0.77, color: "#93cde6" });
        }
        const at = ctx.toPaper(pocket.spillPoint);
        if (insideWindow(at, ctx.window, 4)) {
          ctx.prims.push({ kind: "circle", at, r: 2.4, pen: "wide", color: "#174b71" },
            { kind: "line", a: { x: at.x - 3.6, y: at.y }, b: { x: at.x + 3.6, y: at.y }, pen: "wide", color: "#174b71" },
            { kind: "line", a: { x: at.x, y: at.y - 3.6 }, b: { x: at.x, y: at.y + 3.6 }, pen: "wide", color: "#174b71" });
        }
      }
    }
  }
  // Fit receipt text in the selected viewport. Long reasons remain in gradingDiagnostics.
  const size = 3;
  const x = ctx.window.min.x + 4;
  const y0 = Math.max(ctx.window.min.y + 5, ctx.window.max.y - 4 - 5 * (labels.length - 1));
  for (const [i, label] of labels.entries()) {
    const tag = { kind: "text" as const, at: { x, y: y0 + 5 * i }, text: label, size, anchor: "start" as const, bold: i === 0, mask: true };
    if (estimatedTextBox(tag).every(p => insideWindow(p, ctx.window, 0))) ctx.prims.push(tag);
    else if (i > 0) {
      const fallback = { ...tag, text: "See grading diagnostics." };
      if (estimatedTextBox(fallback).every(p => insideWindow(p, ctx.window, 0))) ctx.prims.push(fallback);
    }
  }
}

function drawCivilSiteOverlay(ctx: ViewGraphicsContext, rawHints: unknown): void {
  const hints = (rawHints ?? {}) as CivilSiteViewProps;
  const mode = hints.mode ?? "off";
  if (mode === "off") return;

  const prims = ctx.prims;
  const display = displayResolver(ctx.model, displayContextOf(ctx.view));
  // Phase and group visibility, then the view's own: hidden elements and category overrides.
  const zones = ([...elementsOfKind(ctx.model.elements, "zone")] as Zone[]).filter(
    (z) => display(z).visible && elementLook(ctx.model, ctx.view, z).visible,
  );
  const featureLines = readFeatureLines(ctx.model.elements).featureLines.filter((fl) => {
    const raw = ctx.model.elements[fl.id];
    return raw ? display(raw).visible : true;
  });

  // Each zone's linework is restyled once its loop body is done with it (`continue` included).
  function* styledZones(): Generator<Zone> {
    for (const zone of zones) {
      const from = prims.length;
      yield zone;
      if (prims.length > from) restyleZone(prims, from, zoneInk(ctx.view, zone, hints), hints);
    }
  }

  const maskBuilding = hints.maskBuildingInterior ?? true;
  const elevationFrame = civilViewElevationFrame(ctx.model.elements, hints);
  // Bearings come from one parcel, so take the first this view shows: a hidden parcel's must not print on another.
  const parcelId = zones.find((z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel))?.id;
  const stats = mode === "site_plan" ? evaluateSiteStatistics(ctx.model, parcelId ? { parcelId } : {}) : null;

  if (mode === "site_plan") {
    // 1. Paved drive aisles / fire lanes & sidewalks (subtle fills)
    for (const z of styledZones()) {
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#64748b", fill: "#f1f5f9", grey: 0.94 });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.sidewalk)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#475569", fill: "#f8fafc", grey: 0.96 });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.openSpace)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#15803d", dash: [1.5, 1.0], fill: "#ecfdf5", grey: 0.96 });
      }
    }

    // 2. Parking bays with drawn 9'×18' stalls & ADA striping
    if (hints.showParkingStriping !== false) {
      for (const z of styledZones()) {
        if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay)) continue;
        const outline = zoneOutlineOf(z);
        if (outline) drawParkingBayStriping(prims, ctx, z, outline);
      }
    }

    // 3. Easements with diagonal hatch & label
    for (const z of styledZones()) {
      if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.easement)) continue;
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      drawClosedPoly(prims, ctx, outline, { pen: "medium", color: CIVIL_INK.easement, dash: [2.4, 1.2] });
      drawHatchInRect(prims, ctx, outline, 2200, "#c4b5fd", "diag45");
      const b = polyBounds(outline);
      const c = ctx.toPaper({ x: b.cx, y: b.cy });
      if (insideWindow(c, ctx.window, 2)) {
        prims.push({
          kind: "text",
          at: { x: c.x, y: c.y + 0.5 },
          text: drawingCaps(z.name),
          size: 1.45,
          anchor: "middle",
          bold: true,
          color: "#6d28d9",
          mask: true,
        });
      }
    }

    // 4. Setback envelope (dashed blue-gray with explicit label)
    for (const z of styledZones()) {
      if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback)) continue;
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      drawClosedPoly(prims, ctx, outline, { pen: "medium", color: CIVIL_INK.setback, dash: [3.0, 1.6] });
      if (!hints.zoningEnvelope) {
        const b = polyBounds(outline);
        const topMid = ctx.toPaper({ x: b.cx, y: b.maxY });
        if (insideWindow(topMid, ctx.window, 2)) {
          prims.push({
            kind: "text",
            at: { x: topMid.x, y: topMid.y - 1.2 },
            text: "BUILDING SETBACK LINE",
            size: 1.4,
            anchor: "middle",
            bold: true,
            color: "#0369a1",
            mask: true,
          });
        }
      }
    }

    // 4b. Live derived buildable envelope overlay (derived directly via evaluateZoningEnvelope)
    if (hints.zoningEnvelope) {
      const units = unitSystemOf(ctx.model);
      const { showEdgeLabels, ...envInput } = hints.zoningEnvelope;
      const env = evaluateZoningEnvelope(
        ctx.model,
        { ...envInput, display: units },
        { complete: true, holdsAll: () => true },
      );
      if (!("refused" in env) && env.footprint && env.footprint.length >= 3) {
        const unverified = env.unverified.length > 0;
        const envColor = unverified ? "#b45309" : "#0f766e";
        // Draw the derived buildable envelope as a bold dashed boundary (no opaque fill)
        // so modeled buildings, easements, and site context inside remain fully legible.
        drawClosedPoly(prims, ctx, env.footprint, {
          pen: "heavy",
          color: envColor,
          dash: [3.2, 1.4],
        });
        const eb = polyBounds(env.footprint);
        const topCenter = ctx.toPaper({ x: eb.cx, y: eb.maxY });
        const areaText = siteAreaText((env.footprintAreaMm2 ?? 0) / (FT_MM * FT_MM), units);
        const htText = env.envelope3d
          ? `  |  MAX HT ${siteDistanceText(env.envelope3d.heightCapMm / FT_MM, units)} (${env.envelope3d.heightBasis.toUpperCase()})`
          : "";
        const statusTag = env.approximate ? " [APPROX]" : unverified ? " [UNVERIFIED]" : "";
        if (insideWindow(topCenter, ctx.window, 3)) {
          prims.push({
            kind: "text",
            at: { x: topCenter.x, y: topCenter.y - 1.4 },
            text: `DERIVED BUILDABLE ENVELOPE: ${areaText}${htText}${statusTag}`,
            size: 1.45,
            anchor: "middle",
            bold: true,
            color: envColor,
            mask: true,
          });
        }
        if (showEdgeLabels !== false) {
          for (const edge of env.edges) {
            if (!edge.role || edge.setbackMm === null) continue;
            const midM = { x: (edge.from.x + edge.to.x) * 0.5, y: (edge.from.y + edge.to.y) * 0.5 };
            const p = ctx.toPaper(midM);
            const dx = Math.abs(edge.to.x - edge.from.x);
            const dy = Math.abs(edge.to.y - edge.from.y);
            const isVert = dy > dx;
            const ox = midM.x - eb.cx;
            const oy = midM.y - eb.cy;
            const labelAt = {
              x: p.x + (isVert ? (ox >= 0 ? 3.2 : -3.2) : 0),
              y: p.y + (!isVert ? (oy >= 0 ? -2.2 : 3.0) : 0),
            };
            if (!insideWindow(labelAt, ctx.window, 2)) continue;
            const dist = siteDistanceText(edge.setbackMm / FT_MM, units);
            const label = `${edge.role.toUpperCase()} ${dist}${edge.verified ? "" : " (UNVERIFIED)"}`;
            prims.push({
              kind: "text",
              at: labelAt,
              text: label,
              size: 1.35,
              anchor: isVert ? (ox >= 0 ? "start" : "end") : "middle",
              bold: true,
              color: edge.verified ? "#0f766e" : "#b45309",
              mask: true,
            });
          }
        }
      }
    }

    // 5. Parcel boundary (heavy dash-dot-dot) + on-plan Metes & Bounds bearing/distance callouts (L1..Ln)
    for (const z of styledZones()) {
      if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) continue;
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      drawClosedPoly(prims, ctx, outline, { pen: "heavy", color: CIVIL_INK.parcel, dash: [5.0, 1.4, 1.0, 1.4] });
      if (hints.showMetesAndBounds !== false && stats) {
        const pb = polyBounds(outline);
        for (const [idx, a] of outline.entries()) {
          const leg = stats.metesAndBounds[idx];
          const b = outline[idx + 1] ?? outline[0];
          if (!leg || !b) break;
          const midM = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
          const p = ctx.toPaper(midM);
          const ox = midM.x - pb.cx;
          const oy = midM.y - pb.cy;
          const dx = Math.abs(b.x - a.x);
          const dy = Math.abs(b.y - a.y);
          const isVertical = dy > dx;
          const labelPos = {
            x: p.x + (isVertical ? (ox >= 0 ? 3.5 : -3.5) : 0),
            y: p.y + (!isVertical ? (oy >= 0 ? -2.4 : 3.2) : 0),
          };
          if (insideWindow(labelPos, ctx.window, 2)) {
            prims.push({
              kind: "text",
              at: labelPos,
              text: `${leg.course}: ${leg.bearing}  ${siteDistanceText(leg.distanceFt, unitSystemOf(ctx.model))}`,
              size: 1.55,
              anchor: isVertical ? (ox >= 0 ? "start" : "end") : "middle",
              bold: true,
              color: "#0f172a",
              mask: true,
            });
          }
        }
      }
    }

    // 6. Fire Apparatus Swept Path envelope, tire tracks & start/end vehicle footprints
    if (hints.showSweptPath !== false) {
      const spFl = featureLines.find((fl) => fl.role === "swept_path");
      if (spFl) {
        const sp = evaluateSweptPath(ctx.model, { vehicle: "fire_apparatus", featureLineId: spFl.id, checkModelObstacles: false });
        for (const ring of sp.clearanceRingsMm) {
          // Do not paint over a loop's unswept interior.
          drawClosedPoly(prims, ctx, ring, { pen: "thin", color: "#ef4444", dash: [1.6, 1.2], ...(sp.clearanceRingsMm.length === 1 ? { fill: "#fef2f2", grey: 0.96 } : {}) });
        }
        for (const ring of sp.bodyRingsMm) {
          drawClosedPoly(prims, ctx, ring, { pen: "medium", color: "#b91c1c" });
        }
        // Inner & outer wheel tracks
        for (const track of [sp.leftTireTrackMm, sp.rightTireTrackMm]) {
          if (track.length >= 2) {
            drawLabeledPolyline(prims, ctx, track, false, { pen: "thin", color: "#dc2626", dash: [1.2, 1.0] });
          }
        }
        // Start & end fire-apparatus body silhouettes
        const firstPose = sp.poses[0];
        const lastPose = sp.poses.at(-1);
        if (firstPose && lastPose) {
          drawClosedPoly(prims, ctx, firstPose.tractorCorners, { pen: "thin", color: "#991b1b", dash: [1.4, 0.9] });
          if (lastPose !== firstPose) {
            drawClosedPoly(prims, ctx, lastPose.tractorCorners, { pen: "thin", color: "#991b1b", dash: [1.4, 0.9] });
          }
        }
        const pts = resolveFeatureLinePoints(spFl, ctx.model.elements).map((p) => ({ x: p.xMm, y: p.yMm }));
        drawLabeledPolyline(prims, ctx, pts, false, {
          pen: "thin",
          color: CIVIL_INK.fireLane,
          dash: [3.2, 1.4],
        });
        const spBounds = polyBounds(sp.bodyRingsMm.flat());
        if (spBounds) {
          const mid = ctx.toPaper({ x: spBounds.cx, y: spBounds.cy });
          prims.push({
            kind: "text",
            at: mid,
            text: "FIRE LANE SWEPT PATH",
            size: 1.5,
            anchor: "middle",
            color: "#b91c1c",
            bold: true,
          });
        }
      }
    }

    // 7. Clean building footprint mask hiding interior walls/rooms/MEP
    if (maskBuilding) {
      const units = unitSystemOf(ctx.model);
      // A floor that can't be measured is missing from this area, so the sheet must not show it as the whole.
      const partial = stats && floorAreaIsPartial(stats) ? " (INCOMPLETE)" : "";
      const gfa = stats ? `${siteAreaText(stats.totalGfaSqFt, units)} GFA${partial}` : "COMMERCIAL BUILDING";
      drawBuildingFootprintMask(prims, ctx, gfa, { frame: elevationFrame, slabId: hints.finishedFloorSlabId, separator: "  |  " });
    }

    if (hints.elevations === "datum") drawElevationDatumNote(prims, ctx, elevationFrame);

    // 8. Compact Site Plan Legend
    if (hints.showLegend !== false) {
      drawCompactLegend(prims, ctx, "SITE PLAN LEGEND", inkedRows(ctx, hints, zones, [
        { code: "PL", label: "Property / Parcel Boundary", color: CIVIL_INK.parcel, dash: [4.0, 1.2, 0.8, 1.2], classId: SITE_LAYOUT_CLASS.parcel },
        { code: "SB", label: "Building Setback Line", color: CIVIL_INK.setback, dash: [2.6, 1.4], classId: SITE_LAYOUT_CLASS.setback },
        { code: "UE", label: "Public Utility Easement", color: CIVIL_INK.easement, dash: [2.0, 1.0], classId: SITE_LAYOUT_CLASS.easement },
        { code: "ADA", label: "Accessible Parking / Aisle", color: CIVIL_INK.accessible },
        { code: "FL", label: "Fire Apparatus Swept Path", color: CIVIL_INK.fireLane, dash: [2.8, 1.2] },
      ], [SITE_LAYOUT_CLASS.pavementArea, SITE_LAYOUT_CLASS.sidewalk, SITE_LAYOUT_CLASS.openSpace, SITE_LAYOUT_CLASS.parkingBay]));
    }
    return;
  }

  if (mode === "esc") {
    const esc = evaluateEscPlan(ctx.model, hints.escStageId ? { stageId: hints.escStageId } : {});

    // 1. Parcel boundary (subtle reference)
    for (const z of styledZones()) {
      if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) continue;
      const outline = zoneOutlineOf(z);
      if (outline) drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#64748b", dash: [4.5, 1.5, 1.0, 1.5] });
    }

    // 2. Seeding & stockpile zones
    const seeding = new Map<string, { readonly label: string; readonly zoneIds: Set<string> }>();
    for (const z of styledZones()) {
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escSeedingZone)) {
        const vals = (z.values ?? {}) as Record<string, unknown>;
        const kind = vals[SITE_LAYOUT_PARAM.seedingType];
        const [usual, label]: readonly [string, string] =
          kind === "permanent_seeding"
            ? ["PS", `Permanent Seeding (${esc.permanentSeedingAcres.toFixed(2)} ac)`]
            : kind === "mulching" || kind === "erosion_matting"
              ? ["MU", `Mulching / Matting (${esc.mulchingAcres.toFixed(2)} ac)`]
              : ["TS", `Temporary Seeding (${esc.temporarySeedingAcres.toFixed(2)} ac)`];
        const code = String(vals[SITE_LAYOUT_PARAM.escMeasureCode] ?? usual);
        seeding.set(code, { label, zoneIds: (seeding.get(code)?.zoneIds ?? new Set<string>()).add(z.id) });
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#15803d", dash: [1.5, 1.0], fill: "#dcfce7", grey: 0.94 });
        const b = polyBounds(outline);
        const c = ctx.toPaper({ x: b.cx, y: b.cy });
        if (insideWindow(c, ctx.window, 2)) {
          prims.push({ kind: "text", at: c, text: `${code} — ${z.name}`, size: 1.45, anchor: "middle", bold: true, color: "#166534", mask: true });
        }
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escStockpile)) {
        drawClosedPoly(prims, ctx, outline, { pen: "medium", color: CIVIL_INK.stockpile, fill: "#fef3c7", grey: 0.92 });
        drawHatchInRect(prims, ctx, outline, 1200, "#d97706", "cross");
        const b = polyBounds(outline);
        const c = ctx.toPaper({ x: b.cx, y: b.cy });
        if (insideWindow(c, ctx.window, 2)) {
          prims.push({ kind: "text", at: c, text: `TS-SP — TOPSOIL (${esc.stockpileVolumeCy.toFixed(1)} CY)`, size: 1.45, anchor: "middle", bold: true, color: "#92400e", mask: true });
        }
      }
    }

    // Reserve printed boxes in the kernel index (model units) and paint tags
    // after the linework, so a coincident fence cannot cross out a limit code.
    const space = siteLabelSpace(ctx);
    const tags: SiteTag[] = [];
    function placeTag(tag: SiteTag, alternatives: Vec2[]): void {
      const boxAt = (at: Vec2) => estimatedTextBox({ ...tag, at });
      const at = [tag.at, ...alternatives].find((q) => insideWindow(q, ctx.window, 2) && space.clear(boxAt(q))) ?? tag.at;
      space.reserve(boxAt(at));
      tags.push({ ...tag, at });
    }

    // 3. Limit of Disturbance (LOD) bold red-orange dashed border
    for (const z of styledZones()) {
      if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escLod)) continue;
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      drawLabeledPolyline(prims, ctx, outline, true, {
        pen: "heavy",
        color: CIVIL_INK.limitOfDisturbance,
        dash: [4.2, 1.8],
        code: "LOD",
        placeTag,
      });
    }

    // 4. E&SC Linear BMP feature lines (SF, SSF, DD)
    for (const fl of featureLines) {
      if (fl.role !== "silt_fence" && fl.role !== "super_silt_fence" && fl.role !== "diversion_dike") continue;
      const pts = resolveFeatureLinePoints(fl, ctx.model.elements).map((p) => ({ x: p.xMm, y: p.yMm }));
      if (fl.role === "silt_fence") {
        drawLabeledPolyline(prims, ctx, pts, fl.closed, { pen: "medium", color: CIVIL_INK.siltFence, code: "SF", placeTag, ticks: "fence" });
      } else if (fl.role === "super_silt_fence") {
        drawLabeledPolyline(prims, ctx, pts, fl.closed, { pen: "wide", color: CIVIL_INK.superSiltFence, code: "SSF", placeTag, ticks: "double" });
      } else {
        drawLabeledPolyline(prims, ctx, pts, fl.closed, { pen: "medium", color: CIVIL_INK.diversionDike, code: "DD", placeTag, ticks: "dike" });
      }
    }

    // 5. E&SC Point BMP & Storm Structure callout badges (CE-1, CI-1/IP-1, CI-2/IP-2, SMH-1, OF-1)
    const visibleParts = [...elementsOfKind(ctx.model.elements, "part")].filter((p) => display(p).visible && p.position);
    const ipParts = visibleParts.filter(
      (p) => p.classId === SITE_LAYOUT_CLASS.escInletProtection || p.typeId === "civil-esc-ip",
    );
    const pairedIpIds = new Set<string>();
    for (const p of visibleParts) {
      const isCe = p.classId === SITE_LAYOUT_CLASS.escConstructionEntrance || p.typeId === "civil-esc-ce";
      const isInlet = p.classId === CIVIL_CLASS.stormInlet;
      const isStormMh = p.classId === CIVIL_CLASS.manhole;
      const isOutfall = p.classId === CIVIL_CLASS.outfall;
      if (!isCe && !isInlet && !isStormMh && !isOutfall) continue;
      const pos = ctx.toPaper(p.position);
      if (!insideWindow(pos, ctx.window, 2)) continue;
      if (isCe) {
        prims.push({
          kind: "text",
          at: { x: pos.x, y: pos.y + 4.8 },
          text: `${markOr(p.mark, "CE")} — STABILIZED CONST. ENTRANCE`,
          size: 1.45,
          anchor: "middle",
          bold: true,
          color: CIVIL_INK.constructionEntrance,
          mask: true,
        });
      } else if (isInlet) {
        const nearbyIp = ipParts.find(
          (ip) => Math.hypot(ip.position.x - p.position.x, ip.position.y - p.position.y) <= 1800,
        );
        if (nearbyIp) pairedIpIds.add(nearbyIp.id);
        const label = nearbyIp
          ? `${markOr(p.mark, "CI")} INLET / ${markOr(nearbyIp.mark, "IP")} SILT SACK`
          : `${markOr(p.mark, "CI")} STORM INLET`;
        prims.push({
          kind: "text",
          at: { x: pos.x, y: pos.y - 3.6 },
          text: label,
          size: 1.45,
          anchor: "middle",
          bold: true,
          color: CIVIL_INK.inletProtection,
          mask: true,
        });
      } else if (isStormMh) {
        placeTag({
          kind: "text",
          at: { x: pos.x, y: pos.y + 3.8 },
          text: `${markOr(p.mark, "SMH")} STORM MH`,
          size: 1.35,
          anchor: "middle",
          bold: true,
          color: "#475569",
          mask: true,
        }, [{ x: pos.x, y: pos.y - 3.8 }]);
      } else if (isOutfall) {
        placeTag({
          kind: "text",
          at: { x: pos.x, y: pos.y + 3.8 },
          text: `${markOr(p.mark, "OF")} OUTFALL / RIPRAP`,
          size: 1.35,
          anchor: "middle",
          bold: true,
          color: "#0369a1",
          mask: true,
        }, [{ x: pos.x, y: pos.y - 3.8 }]);
      }
    }
    for (const ip of ipParts) {
      if (pairedIpIds.has(ip.id)) continue;
      const pos = ctx.toPaper(ip.position);
      if (!insideWindow(pos, ctx.window, 2)) continue;
      prims.push({
        kind: "text",
        at: { x: pos.x, y: pos.y - 3.4 },
        text: `${markOr(ip.mark, "IP")} INLET PROTECTION`,
        size: 1.4,
        anchor: "middle",
        bold: true,
        color: CIVIL_INK.inletProtection,
        mask: true,
      });
    }

    for (const tag of tags) prims.push(tag);

    // 6. Clean building pad outline (hiding interior architectural/MEP rooms)
    if (maskBuilding) {
      const org = organizationOf(ctx.model);
      const pid = viewPhaseId(org, displayContextOf(ctx.view));
      const pName = org.phases.find((ph) => ph.id === pid)?.entry.name ?? "E&SC";
      drawBuildingFootprintMask(prims, ctx, `BUILDING PAD — ${drawingCaps(pName)}`);
    }

    // 6. E&SC Symbol & Line Legend
    if (hints.showLegend !== false) {
      drawCompactLegend(prims, ctx, "E&SC BMP LEGEND", inkedRows(ctx, hints, zones, [
        { code: "LOD", label: `Limit of Disturbance (${esc.lodAreaAcres.toFixed(2)} ac)`, color: CIVIL_INK.limitOfDisturbance, dash: [3.6, 1.4], classId: SITE_LAYOUT_CLASS.escLod },
        { code: "SF", label: `Silt Fence (${Math.round(esc.siltFenceLf)} LF)`, color: CIVIL_INK.siltFence },
        { code: "SSF", label: `Super Silt Fence (${Math.round(esc.superSiltFenceLf)} LF)`, color: CIVIL_INK.superSiltFence },
        { code: "DD", label: `Diversion Dike (${Math.round(esc.diversionDikeLf)} LF)`, color: CIVIL_INK.diversionDike },
        { code: "CE", label: `Construction Entrance (${esc.constructionEntrancesEa} EA)`, color: CIVIL_INK.constructionEntrance },
        { code: "IP", label: `Inlet Protection (${esc.inletProtectionsEa} EA)`, color: CIVIL_INK.inletProtection },
        { code: "TS-SP", label: `Topsoil Stockpile (${esc.stockpileVolumeCy.toFixed(1)} CY)`, color: CIVIL_INK.stockpile, classId: SITE_LAYOUT_CLASS.escStockpile },
        ...[...seeding].map(([code, { label, zoneIds }]) => ({ code, label, zoneIds, color: "#15803d", dash: [1.5, 1.0], classId: SITE_LAYOUT_CLASS.escSeedingZone })),
      ], [SITE_LAYOUT_CLASS.parcel]));
    }
    return;
  }

  if (mode === "landscaping") {
    const space = siteLabelSpace(ctx);
    for (const p of prims) if (p.kind === "text") space.reserve(estimatedTextBox(p));
    const beds: { tag: SiteTag; outline: readonly Vec2[]; top: number; bottom: number }[] = [];
    // 1. Subtle parcel, paving & sidewalk context
    for (const z of styledZones()) {
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) {
        drawClosedPoly(prims, ctx, outline, { pen: "medium", color: "#475569", dash: [4.5, 1.5, 1.0, 1.5] });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay) || isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#94a3b8", fill: "#f1f5f9", grey: 0.95 });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.landscapeBed)) {
        drawClosedPoly(prims, ctx, outline, { pen: "medium", color: CIVIL_INK.plantingBed, fill: "#dcfce7", grey: 0.92 });
        drawHatchInRect(prims, ctx, outline, 1100, "#86efac", "diag45");
        const b = polyBounds(outline);
        const c = ctx.toPaper({ x: b.cx, y: b.cy });
        if (insideWindow(c, ctx.window, 2) && b.w > 2400 && hints.showZoneLabels !== false) {
          const paper = outline.map((p) => ctx.toPaper(p));
          const bounds = polyBounds(paper);
          const tag: SiteTag = {
            kind: "text", at: c, text: drawingCaps(z.name), size: 1.35, anchor: "middle",
            bold: true, color: zoneInk(ctx.view, z, hints).colour ?? "#14532d", mask: true,
          };
          beds.push({ tag, outline: paper, top: bounds.minY, bottom: bounds.maxY });
        }
      }
    }

    // 2. Crisp botanical canopy fills & plant key callout tags (QR-1, AR-1, TG-1, IG-1, etc.)
    for (const p of elementsOfKind(ctx.model.elements, "part")) {
      const typeCategory = standardPlantCategory(p.typeId);
      if (p.classId !== SITE_LAYOUT_CLASS.plant && typeCategory === null) continue;
      if (!p.position) continue;
      const vals = (p.values ?? {}) as Record<string, unknown>;
      const defaultCat = typeCategory ?? "shade_tree";
      const cat = String(vals[SITE_LAYOUT_PARAM.plantCategory] ?? defaultCat);
      const isEvergreen = cat === "evergreen_tree";
      const isShrub = cat === "shrub";
      const rMm = isShrub ? 650 : isEvergreen ? 1650 : 2150;
      const cx = p.position.x;
      const cy = p.position.y;
      const poly: Vec2[] = [];
      const n = isEvergreen ? 16 : isShrub ? 12 : 24;
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2;
        const rad = isEvergreen
          ? (i % 2 === 0 ? rMm : rMm * 0.62)
          : isShrub
            ? rMm * (0.86 + 0.14 * Math.sin(i * 3))
            : rMm * (0.88 + 0.12 * Math.sin(i * 4));
        poly.push({ x: cx + Math.cos(ang) * rad, y: cy + Math.sin(ang) * rad });
      }
      drawClosedPoly(prims, ctx, poly, {
        pen: isShrub ? "thin" : "medium",
        color: isEvergreen ? CIVIL_INK.evergreenTree : isShrub ? CIVIL_INK.shrub : CIVIL_INK.shadeTree,
        fill: isEvergreen ? "#bbf7d0" : isShrub ? "#dcfce7" : "#ecfdf5",
        grey: isEvergreen ? 0.88 : 0.93,
      });
      const cPaper = ctx.toPaper(p.position);
      const r = rMm / ctx.scale;
      if (insideWindow(cPaper, ctx.window, -r)) space.reserve([{ x: cPaper.x - r, y: cPaper.y - r }, { x: cPaper.x + r, y: cPaper.y + r }]);
      if (insideWindow(cPaper, ctx.window, 2) && p.mark) {
        const key: SiteTag = {
          kind: "text",
          at: { x: cPaper.x, y: cPaper.y + 0.55 },
          text: p.mark,
          size: isShrub ? 1.15 : 1.35,
          anchor: "middle",
          bold: true,
          color: "#14532d",
          mask: true,
        };
        space.reserve(estimatedTextBox(key));
        prims.push(key);
      }
    }

    if (maskBuilding) {
      drawBuildingFootprintMask(prims, ctx, "COMMERCIAL BUILDING", undefined, space);
    }

    // Keep plant marks on their hosts. Move a crowded bed name to a clear edge,
    // with a short leader back to the bed, after the canopies have been painted.
    for (const { tag, outline, top, bottom } of beds) {
      const x = tag.at.x;
      const candidates = [tag.at.y, ...[3, 7, 11, 15, 19, 23].flatMap((gap) => [top - gap, bottom + gap])];
      const y = candidates.find((v) => space.fits(estimatedTextBox({ ...tag, at: { x, y: v } }))) ?? tag.at.y;
      const placed = { ...tag, at: { x, y } };
      if (y !== tag.at.y) {
        // The near side of an angled or concave bed may be well inside its box.
        const b = { x, y: y < top ? y + 0.7 : y - 2 };
        const edge = clipSegmentToPolygon(b, { x, y: y < top ? bottom : top }, outline)[0]?.[0];
        if (edge) prims.push({ kind: "line", a: edge, b, pen: "thin", color: tag.color });
      }
      space.reserve(estimatedTextBox(placed));
      prims.push(placed);
    }

    if (hints.showLegend !== false) {
      const units = unitSystemOf(ctx.model);
      drawCompactLegend(prims, ctx, "LANDSCAPE LEGEND", inkedRows(ctx, hints, zones, [
        { code: "QR", label: `Deciduous Shade Tree (${plantSizeText(2.5, null, "", units)})`, color: CIVIL_INK.shadeTree },
        { code: "TO", label: `Evergreen Buffer Tree (${plantSizeText(null, 8, "", units)})`, color: CIVIL_INK.evergreenTree },
        { code: "IG", label: "Foundation / Island Shrubs (#3)", color: CIVIL_INK.shrub },
        { code: "BED", label: `Mulched Planting Bed (${paperLengthText(convert(3, "in", "mm"), units)} Bark)`, color: CIVIL_INK.plantingBed, classId: SITE_LAYOUT_CLASS.landscapeBed },
      ], [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.pavementArea, SITE_LAYOUT_CLASS.parkingBay]), space);
    }
    return;
  }

  if (mode === "grading") {
    if (hints.pondingSurfaceId) drawPonding(ctx, hints.pondingSurfaceId);
    if (hints.showSweptPath) {
      for (const line of featureLines) {
        if (!line.sweptPathTerrain) continue;
        const checked = evaluateTerrainLine(ctx.model, line);
        if (!checked) continue;
        const { plan, terrain } = checked;
        const [start] = plan.centerlineMm;
        if (!start) continue;
        const first = terrain.conflicts[0];
        const witness = first ? plan.poses.find(p => p.stationMm === first.stationMm) : plan.poses.at(-1);
        for (const ring of plan.bodyRingsMm) drawClosedPoly(prims, ctx, ring, { pen: "medium" });
        if (witness) {
          drawClosedPoly(prims, ctx, witness.tractorCorners, { pen: "wide" });
          const [left, right] = witness.tractorCorners;
          const dx = (left.x - right.x) / 2;
          const dy = (left.y - right.y) / 2;
          for (const axle of [witness.frontAxle, witness.rearAxle]) {
            const a = ctx.toPaper({ x: axle.x + dx, y: axle.y + dy });
            const b = ctx.toPaper({ x: axle.x - dx, y: axle.y - dy });
            if (insideWindow(a, ctx.window) && insideWindow(b, ctx.window)) {
              prims.push({ kind: "line", a, b, pen: "medium" });
            }
          }
          if (witness.trailerCorners) drawClosedPoly(prims, ctx, witness.trailerCorners, { pen: "wide" });
        }
        const label = ctx.toPaper(start);
        const grade = terrain.limits.maxGradePct === undefined || terrain.peakGradePct === null ? "" : `  /  ${terrain.peakGradePct.toFixed(1)}% peak`;
        const status = terrain.status === "NOT_EVALUATED" ? "NOT EVALUATED" : terrain.status;
        const offset = plan.vehicle.widthFt * FT_MM / (2 * ctx.scale) + 9;
        const above = { x: label.x, y: label.y - offset };
        if (insideWindow(above, ctx.window, 6)) prims.push({
          kind: "text", at: above, anchor: "middle", size: 3.6, bold: true, mask: true,
          text: `${line.name}  /  TERRAIN ${status}${grade}`,
        });
        if (first && witness) {
          const at = ctx.toPaper(witness.frontAxle);
          const below = { x: at.x, y: at.y + offset + 3 };
          if (!insideWindow(at, ctx.window) || !insideWindow(below, ctx.window, 6)) continue;
          prims.push({ kind: "line", a: at, b: { x: at.x, y: below.y - 5 }, pen: "wide" });
          const station = civilStationText(first.stationMm, unitSystemOf(ctx.model));
          prims.push({
            kind: "text", at: below, anchor: "middle", size: 3.6, bold: true, mask: true,
            text: `${station}  /  ${first.kind.replaceAll("_", " ").toUpperCase()}`,
          });
        }
      }
    }
    if (maskBuilding) {
      drawBuildingFootprintMask(prims, ctx, "PROPOSED BUILDING PAD", { frame: elevationFrame, slabId: hints.finishedFloorSlabId, separator: " — " });
    }
    if (hints.elevations === "datum" || hints.showLegend !== false) {
      drawElevationDatumNote(prims, ctx, elevationFrame);
    }
    return;
  }

  if (mode === "utilities") {
    // 1. Halftoned site context (parcel, paving, sidewalks) so Water, Fire & Sanitary utilities pop in dark black
    for (const z of styledZones()) {
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#94a3b8", dash: [4.5, 1.5, 1.0, 1.5] });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay) || isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#cbd5e1", fill: "#f8fafc", grey: 0.97 });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.sidewalk)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#cbd5e1" });
      }
    }

    // 2. Clean building footprint mask hiding interior MEP room clutter (leaves 5' exterior POCs crisp)
    if (maskBuilding) {
      drawBuildingFootprintMask(prims, ctx, "COMMERCIAL BUILDING — 5' UTILITY POCs");
    }

    // 3. Site utility key. The pipes print black (storm halftone) with their line codes, so the samples do too.
    if (hints.showLegend !== false) {
      drawCompactLegend(prims, ctx, "SITE UTILITY LEGEND", [
        { code: "W", label: "Domestic Water Main (DI, Cl. 52)" },
        { code: "FP", label: "Fire Protection Main (6\" DI, NFPA 24)" },
        { code: "SS", label: "Sanitary Sewer (PVC SDR-35)" },
        { code: "SD", label: "Storm Drainage (RCP, Halftone Ref.)", tone: "halftone" },
        { code: "WMV", label: "Water Meter Vault / 5' Bldg POC" },
        { code: "FH", label: "Fire Hydrant / PIV / FDC Assembly" },
        { code: "SAN", label: "Sanitary Manhole (48\" Precast) / CO" },
      ]);
    }
    return;
  }

  if (mode === "photometrics") {
    // Subtle halftoned civil background so exterior luminaires, footcandle grid & isolux contours read crisply
    for (const z of styledZones()) {
      const outline = zoneOutlineOf(z);
      if (!outline) continue;
      if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#94a3b8", dash: [4.5, 1.5, 1.0, 1.5] });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay) || isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#cbd5e1", fill: "#f8fafc", grey: 0.98 });
      } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.sidewalk)) {
        drawClosedPoly(prims, ctx, outline, { pen: "thin", color: "#cbd5e1" });
      }
    }

    if (maskBuilding) {
      drawBuildingFootprintMask(prims, ctx, "COMMERCIAL BUILDING (3D SHADOW OCCLUDER)");
    }
  }
}

export const CIVIL_SITE_GRAPHICS_ROW: ViewGraphicsRow = {
  id: "civil.site_graphics",
  label: "Civil site, E&SC & landscape graphics",
  hintsKey: "civilSite",
  layer: "over_parts",
  order: 42,
  draw: drawCivilSiteOverlay,
  spotElevationOffsetMm(elements, hints) {
    const mode = (hints as CivilSiteViewProps | undefined)?.mode;
    return mode === "grading" || mode === "site_plan" ? civilViewElevationFrame(elements, hints).offsetMm : undefined;
  },
  spotsReadGround: (hints) => ((hints as CivilSiteViewProps).mode ?? "off") !== "off",
  hintsSchema: civilSiteViewPropsSchema,
  hintsRefusal: civilSiteViewRefusal,
};
