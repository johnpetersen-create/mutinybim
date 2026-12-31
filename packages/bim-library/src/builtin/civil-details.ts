// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_UNIT_SYSTEM,
  type DetailAssemblyDef,
  type DetailAssemblyItemSpec,
  type UnitSystem,
  type Vec2,
} from "@permitzip/bim-kernel";
import { buildDetailAssemblyItem } from "../detail-assembly-library";
import type { DetailAssemblyItem } from "../items/sheet-items";

/**
 * Reusable, versioned, vector-clean parametric Civil Standard Detail Library
 * (Issue #319 Scope Item 2).
 *
 * Every detail produces pure deterministic 2D vector geometry (`line`,
 * `polyline`, `rect`, `circle`, `arc`, `region`, `dimension`, `text_note`)
 * authored in local model millimetres (Y up) with crisp black-on-white CAD
 * line weights and legacy-compatible hatch patterns (`concrete`, `earth`,
 * `dots`, `diagonal`, `diagonal_reverse`, `crosshatch`, `solid`).
 *
 * Zero raster images, zero external file links, zero copyrighted DOT/municipal
 * verbatim text — 100% original Apache-2.0 engineering content.
 */

export type CivilDetailCategory = "pavement" | "site_work" | "accessibility" | "utilities" | "esc";
export type CivilDetailParamUnit = "mm" | "pct" | "count";

export interface CivilDetailParameterSpec {
  readonly key: string;
  readonly label: string;
  readonly unit: CivilDetailParamUnit;
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
  readonly integer?: boolean;
  readonly description: string;
}

export interface CivilStandardDetailDescriptor {
  readonly id: CivilStandardDetailId;
  readonly revision: number;
  readonly discipline: "civil";
  readonly category: CivilDetailCategory;
  readonly name: string;
  readonly description: string;
  readonly defaultScale: number;
  readonly parameters: readonly CivilDetailParameterSpec[];
}

export const CIVIL_DETAIL_IDS = {
  pavementSection: "builtin:detail_assembly:civil_pavement_section",
  curbAndGutter: "builtin:detail_assembly:civil_curb_and_gutter",
  sidewalkSection: "builtin:detail_assembly:civil_sidewalk_section",
  dumpsterPad: "builtin:detail_assembly:civil_dumpster_pad",
  bollard: "builtin:detail_assembly:civil_bollard",
  adaSign: "builtin:detail_assembly:civil_ada_sign",
  hydrantValveBox: "builtin:detail_assembly:civil_hydrant_valve_box",
  utilityTrenchBedding: "builtin:detail_assembly:civil_utility_trench_bedding",
  sanitaryCleanout: "builtin:detail_assembly:civil_sanitary_cleanout",
  escSiltFence: "builtin:detail_assembly:civil_esc_silt_fence",
  escConstructionEntrance: "builtin:detail_assembly:civil_esc_construction_entrance",
  escInletProtection: "builtin:detail_assembly:civil_esc_inlet_protection",
} as const;

export type CivilStandardDetailId = (typeof CIVIL_DETAIL_IDS)[keyof typeof CIVIL_DETAIL_IDS];

export const ALL_CIVIL_DETAIL_IDS: readonly CivilStandardDetailId[] = Object.values(CIVIL_DETAIL_IDS);

export interface BuildCivilDetailOptions {
  readonly parameters?: Readonly<Record<string, number>>;
  readonly unitSystem?: UnitSystem;
}

export interface BuiltCivilDetail {
  readonly id: CivilStandardDetailId;
  readonly revision: number;
  readonly parameters: Readonly<Record<string, number>>;
  readonly definition: DetailAssemblyDef;
  readonly item: DetailAssemblyItem;
}

interface CivilDetailTemplate extends CivilStandardDetailDescriptor {
  readonly validateCross?: (params: Readonly<Record<string, number>>) => string | null;
  readonly build: (params: Readonly<Record<string, number>>, unitSystem: UnitSystem) => DetailAssemblyDef;
}

const r = (n: number): number => Math.round(n * 100) / 100;
const pt = (x: number, y: number): Vec2 => ({ x: r(x), y: r(y) });
const box = (x0: number, y0: number, x1: number, y1: number): readonly Vec2[] => [
  pt(x0, y0),
  pt(x1, y0),
  pt(x1, y1),
  pt(x0, y1),
];

function reqNum(params: Readonly<Record<string, number>>, key: string): number {
  const value = params[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Missing validated numeric parameter "${key}".`);
  }
  return value;
}

/** Formats a millimetre length cleanly in the model's display unit system. */
export function formatCivilDetailLength(mm: number, unitSystem: UnitSystem): string {
  if (unitSystem === "metric") {
    if (mm >= 1000) {
      const m = mm / 1000;
      return `${Number.isInteger(Math.round(m * 100) / 100) ? m.toFixed(1) : m.toFixed(2)} m`;
    }
    return `${Math.round(mm)} mm`;
  }
  const totalIn = mm / 25.4;
  if (totalIn >= 12) {
    let feet = Math.floor(totalIn / 12);
    let inches = Math.round((totalIn - feet * 12) * 2) / 2;
    if (inches >= 12) {
      feet += 1;
      inches = 0;
    }
    const inStr = Number.isInteger(inches) ? String(inches) : inches.toFixed(1);
    return `${feet}'-${inStr}"`;
  }
  const rounded = Math.round(totalIn * 4) / 4;
  if (Number.isInteger(rounded)) return `${rounded}"`;
  return `${Number(rounded.toFixed(2))}"`;
}

function fmtPct(pct: number): string {
  return `${Number(pct.toFixed(2))}%`;
}

interface CalloutEntry {
  readonly id: string;
  readonly text: string;
  readonly target: Vec2;
}

/** Estimates conservative wrapped height (paper mm) of a callout text box so consecutive notes never collide. */
function estimatedCalloutHeightPaperMm(text: string, widthPaperMm: number, textSizePaperMm: number): number {
  const charWidthMm = textSizePaperMm * 0.72;
  const maxChars = Math.max(14, Math.floor((widthPaperMm - 2) / charWidthMm));
  const words = text.trim().split(/\s+/).filter(Boolean);
  let lines = 1;
  let col = 0;
  for (const w of words) {
    const need = col === 0 ? w.length : w.length + 1;
    if (col + need <= maxChars) {
      col += need;
    } else {
      lines += 1;
      col = w.length;
    }
  }
  // Add 1 safety line + vertical margin so proportional-font variance never causes Print Proof collisions.
  return (lines + 1) * textSizePaperMm * 1.65 + 4.5;
}

/**
 * Places a clean, non-overlapping vertical stack of callout text notes to the
 * right of the geometry column, ordered top-to-bottom so leaders stay crisp
 * and Print Proof finds zero note collisions.
 */
function buildCalloutStack(
  callouts: readonly CalloutEntry[],
  opts: {
    readonly noteX: number;
    readonly topY: number;
    readonly scale: number;
    readonly noteWidthPaperMm?: number;
    readonly textSizePaperMm?: number;
  },
): { readonly items: DetailAssemblyItemSpec[]; readonly maxX: number; readonly minY: number; readonly maxY: number } {
  const noteWidthPaper = opts.noteWidthPaperMm ?? 54;
  const textSize = opts.textSizePaperMm ?? 2.0;
  const ordered = [...callouts].sort((a, b) => b.target.y - a.target.y);
  const items: DetailAssemblyItemSpec[] = [];
  let currentY = opts.topY;
  let minY = opts.topY;
  const maxY = opts.topY;
  for (const entry of ordered) {
    const boxHModel = estimatedCalloutHeightPaperMm(entry.text, noteWidthPaper, textSize) * opts.scale;
    const y = r(currentY);
    minY = Math.min(minY, y - boxHModel);
    items.push({
      id: entry.id,
      kind: "text_note",
      at: pt(opts.noteX, y),
      width: noteWidthPaper,
      textSize,
      text: entry.text,
      leader: entry.target,
    });
    currentY -= boxHModel;
  }
  return {
    items,
    maxX: r(opts.noteX + noteWidthPaper * opts.scale),
    minY: r(minY),
    maxY: r(maxY),
  };
}

function finalizeDef(
  meta: CivilStandardDetailDescriptor,
  drawWidth: number,
  drawMinY: number,
  drawMaxY: number,
  geomItems: readonly DetailAssemblyItemSpec[],
  callouts: readonly CalloutEntry[],
  noteWidthPaperMm = 54,
): DetailAssemblyDef {
  const scale = meta.defaultScale;
  const gapModel = 10 * scale;
  const totalStackHeightModel = callouts.reduce(
    (acc, c) => acc + estimatedCalloutHeightPaperMm(c.text, noteWidthPaperMm, 2.0) * scale,
    0,
  );
  const topY = Math.max(drawMaxY, drawMinY + totalStackHeightModel);
  const stack = buildCalloutStack(callouts, {
    noteX: drawWidth + gapModel,
    topY,
    scale,
    noteWidthPaperMm,
  });

  // Shift everything so local coordinates start cleanly at >= (0, 0).
  const shiftY = stack.minY < 0 || drawMinY < 0 ? Math.abs(Math.min(0, stack.minY, drawMinY)) + 4 * scale : 0;
  const shiftPoint = (p: Vec2): Vec2 => pt(p.x, p.y + shiftY);
  const shiftItem = (item: DetailAssemblyItemSpec): DetailAssemblyItemSpec => {
    if (shiftY === 0) return item;
    switch (item.kind) {
      case "line":
        return { ...item, points: [shiftPoint(item.points[0]), shiftPoint(item.points[1])] };
      case "rect":
        return { ...item, points: [shiftPoint(item.points[0]), shiftPoint(item.points[1])] };
      case "circle":
        return { ...item, points: [shiftPoint(item.points[0]), shiftPoint(item.points[1])] };
      case "arc":
        return { ...item, points: [shiftPoint(item.points[0]), shiftPoint(item.points[1]), shiftPoint(item.points[2])] };
      case "polyline":
      case "spline":
      case "region":
      case "dimension":
        return { ...item, points: item.points.map(shiftPoint) };
      case "batt":
      case "repeat":
        return { ...item, points: [shiftPoint(item.points[0]), shiftPoint(item.points[1])] };
      case "component":
        return { ...item, at: shiftPoint(item.at) };
      case "text_note":
        return {
          ...item,
          at: shiftPoint(item.at),
          ...(item.leader ? { leader: shiftPoint(item.leader) } : {}),
          ...(item.leaders
            ? {
                leaders: item.leaders.map((l) => ({
                  ...l,
                  to: shiftPoint(l.to),
                  ...(l.elbow ? { elbow: shiftPoint(l.elbow) } : {}),
                })),
              }
            : {}),
        };
    }
  };

  const allItems = [...geomItems, ...stack.items].map(shiftItem);
  const heightMm = r(Math.max(drawMaxY, stack.maxY) + shiftY + 4 * scale);
  const widthMm = r(Math.max(drawWidth, stack.maxX) + 4 * scale);

  return {
    id: meta.id,
    name: meta.name,
    discipline: meta.discipline,
    category: meta.category,
    description: meta.description,
    defaultScale: meta.defaultScale,
    widthMm,
    heightMm,
    items: allItems,
  };
}

/** 1. Asphalt Pavement Section */
const PAVEMENT_SECTION: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.pavementSection,
  revision: 1,
  discipline: "civil",
  category: "pavement",
  name: "Asphalt Pavement Section",
  description: "Parametric flexible pavement cross-section with surface course, binder/base course, aggregate subbase, and compacted subgrade.",
  defaultScale: 10,
  parameters: [
    { key: "surfaceThicknessMm", label: "Surface course thickness", unit: "mm", defaultValue: 50, min: 25, max: 150, description: "Asphalt wearing course thickness." },
    { key: "baseThicknessMm", label: "Asphalt base thickness", unit: "mm", defaultValue: 75, min: 35, max: 250, description: "Asphalt binder/base course thickness." },
    { key: "subbaseThicknessMm", label: "Aggregate subbase thickness", unit: "mm", defaultValue: 200, min: 100, max: 600, description: "Compacted crushed stone subbase thickness." },
    { key: "sectionWidthMm", label: "Drawn section width", unit: "mm", defaultValue: 800, min: 400, max: 1800, description: "Horizontal width of the schematic section." },
    { key: "crossSlopePct", label: "Surface cross slope", unit: "pct", defaultValue: 2.0, min: 0.5, max: 6.0, description: "Finished pavement cross slope (%)." },
  ],
  build(p, unitSystem) {
    const w = reqNum(p, "sectionWidthMm");
    const tSurf = reqNum(p, "surfaceThicknessMm");
    const tBase = reqNum(p, "baseThicknessMm");
    const tSub = reqNum(p, "subbaseThicknessMm");
    const slope = reqNum(p, "crossSlopePct");
    const subDepth = 150;
    const drop = r(w * (slope / 100));

    const ySubBot = 0;
    const ySubTop = subDepth;
    const yAggTop = ySubTop + tSub;
    const yBaseTop = yAggTop + tBase;
    const ySurfTop = yBaseTop + tSurf;

    const geom: DetailAssemblyItemSpec[] = [
      // Subgrade earth band
      { id: "subgrade-fill", kind: "region", points: box(0, ySubBot, w, ySubTop), fill: { pattern: "earth", spacingMm: 2.8, boundary: false } },
      // Aggregate subbase
      { id: "subbase-fill", kind: "region", points: [pt(0, ySubTop), pt(w, ySubTop - drop), pt(w, yAggTop - drop), pt(0, yAggTop)], fill: { pattern: "dots", spacingMm: 2.4 }, lineStyle: { weight: "medium" } },
      // Asphalt base course
      { id: "base-fill", kind: "region", points: [pt(0, yAggTop), pt(w, yAggTop - drop), pt(w, yBaseTop - drop), pt(0, yBaseTop)], fill: { pattern: "diagonal_reverse", spacingMm: 2.2 }, lineStyle: { weight: "medium" } },
      // Asphalt wearing surface
      { id: "surface-fill", kind: "region", points: [pt(0, yBaseTop), pt(w, yBaseTop - drop), pt(w, ySurfTop - drop), pt(0, ySurfTop)], fill: { pattern: "diagonal", spacingMm: 1.8 }, lineStyle: { weight: "wide" } },
      // Finished surface bold line
      { id: "finish-line", kind: "line", points: [pt(0, ySurfTop), pt(w, ySurfTop - drop)], lineStyle: { weight: "heavy" } },
      // Subgrade compaction line
      { id: "subgrade-line", kind: "line", points: [pt(0, ySubTop), pt(w, ySubTop - drop)], lineStyle: { weight: "medium", pattern: "dashed" } },
      // Left & right section break lines
      { id: "left-cut", kind: "line", points: [pt(0, ySubBot), pt(0, ySurfTop + 30)], lineStyle: { weight: "thin", pattern: "phantom" } },
      { id: "right-cut", kind: "line", points: [pt(w, ySubBot), pt(w, ySurfTop - drop + 30)], lineStyle: { weight: "thin", pattern: "phantom" } },
      // Total structural depth dimension on left
      {
        id: "dim-total",
        kind: "dimension",
        points: [pt(0, ySubTop), pt(0, ySurfTop)],
        dim: { kind: "aligned", offsetMm: -10 },
      },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-surface", text: `${formatCivilDetailLength(tSurf, unitSystem)} ASPHALT SURFACE COURSE (${fmtPct(slope)} SLOPE)`, target: pt(w * 0.82, yBaseTop + tSurf * 0.5 - drop * 0.82) },
      { id: "note-base", text: `${formatCivilDetailLength(tBase, unitSystem)} ASPHALT BASE COURSE W/ TACK COAT`, target: pt(w * 0.82, yAggTop + tBase * 0.5 - drop * 0.82) },
      { id: "note-subbase", text: `${formatCivilDetailLength(tSub, unitSystem)} COMPACTED AGGREGATE BASE (95% STD. PROCTOR)`, target: pt(w * 0.82, ySubTop + tSub * 0.5 - drop * 0.82) },
      { id: "note-subgrade", text: "PROOF-ROLLED & COMPACTED SUBGRADE (MIN. 95% COMPACTION)", target: pt(w * 0.82, ySubTop * 0.55) },
    ];

    return finalizeDef(this, w, ySubBot, ySurfTop + 30, geom, callouts);
  },
};

/** 2. Concrete Curb & Gutter */
const CURB_AND_GUTTER: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.curbAndGutter,
  revision: 1,
  discipline: "civil",
  category: "pavement",
  name: "Concrete Curb & Gutter Section",
  description: "Parametric cast-in-place barrier curb and gutter section with battered curb face, pan cross-slope, aggregate base, and backfill.",
  defaultScale: 10,
  parameters: [
    { key: "curbHeightMm", label: "Curb reveal height", unit: "mm", defaultValue: 150, min: 75, max: 300, description: "Vertical curb reveal above gutter flowline." },
    { key: "curbWidthMm", label: "Curb top width", unit: "mm", defaultValue: 150, min: 100, max: 300, description: "Horizontal width of curb top." },
    { key: "gutterWidthMm", label: "Gutter pan width", unit: "mm", defaultValue: 450, min: 250, max: 900, description: "Horizontal width of concrete gutter pan." },
    { key: "panThicknessMm", label: "Gutter pan thickness", unit: "mm", defaultValue: 150, min: 100, max: 300, description: "Concrete thickness under gutter flowline." },
    { key: "baseThicknessMm", label: "Aggregate base thickness", unit: "mm", defaultValue: 150, min: 75, max: 350, description: "Compacted granular leveling base beneath curb." },
  ],
  build(p, unitSystem) {
    const hCurb = reqNum(p, "curbHeightMm");
    const wCurb = reqNum(p, "curbWidthMm");
    const wGutter = reqNum(p, "gutterWidthMm");
    const tPan = reqNum(p, "panThicknessMm");
    const tBase = reqNum(p, "baseThicknessMm");
    const batter = Math.min(38, wCurb * 0.25);
    const panRise = r(wGutter * 0.06);
    const padL = 120;
    const padR = 120;

    const yBaseBot = 0;
    const yBaseTop = tBase;
    const yFlowline = yBaseTop + tPan;
    const yCurbTop = yFlowline + hCurb;
    const xCurbBack = padL;
    const xCurbFaceTop = xCurbBack + wCurb;
    const xFlowline = xCurbFaceTop + batter;
    const xGutterEdge = xFlowline + wGutter;
    const drawW = xGutterEdge + padR;

    const curbPoly: readonly Vec2[] = [
      pt(xCurbBack, yBaseTop),
      pt(xGutterEdge, yBaseTop),
      pt(xGutterEdge, yFlowline + panRise),
      pt(xFlowline, yFlowline),
      pt(xCurbFaceTop, yCurbTop),
      pt(xCurbBack, yCurbTop),
    ];

    const geom: DetailAssemblyItemSpec[] = [
      // Granular base
      { id: "base-fill", kind: "region", points: box(xCurbBack - 60, yBaseBot, xGutterEdge + 60, yBaseTop), fill: { pattern: "dots", spacingMm: 2.3 }, lineStyle: { weight: "medium" } },
      // Backfill earth behind curb
      { id: "backfill-fill", kind: "region", points: box(0, yBaseBot, xCurbBack, yCurbTop - 20), fill: { pattern: "earth", spacingMm: 2.8, boundary: false } },
      { id: "backfill-grade", kind: "line", points: [pt(0, yCurbTop - 20), pt(xCurbBack, yCurbTop - 20)], lineStyle: { weight: "medium" } },
      // Adjacent pavement edge on right
      { id: "pave-fill", kind: "region", points: box(xGutterEdge, yBaseTop, drawW, yFlowline + panRise), fill: { pattern: "diagonal", spacingMm: 2.2 }, lineStyle: { weight: "thin" } },
      // Concrete curb & gutter monolithic section
      { id: "curb-concrete", kind: "region", points: curbPoly, fill: { pattern: "concrete", spacingMm: 2.6 }, lineStyle: { weight: "heavy" } },
      // Flowline reference tick
      { id: "flowline-ref", kind: "line", points: [pt(xFlowline, yFlowline), pt(xFlowline, yCurbTop + 30)], lineStyle: { weight: "thin", pattern: "center" } },
      // Curb height dimension
      { id: "dim-curb-h", kind: "dimension", points: [pt(xCurbBack, yFlowline), pt(xCurbBack, yCurbTop)], dim: { kind: "aligned", offsetMm: -10 } },
      // Gutter width dimension (below aggregate base)
      { id: "dim-gutter-w", kind: "dimension", points: [pt(xFlowline, yBaseBot), pt(xGutterEdge, yBaseBot)], dim: { kind: "aligned", offsetMm: 10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-curb", text: `${formatCivilDetailLength(hCurb, unitSystem)} CURB REVEAL X ${formatCivilDetailLength(wCurb, unitSystem)} TOP (4,000 PSI AIR-ENTRAINED CONC.)`, target: pt(xCurbBack + wCurb * 0.6, yCurbTop) },
      { id: "note-gutter", text: `${formatCivilDetailLength(wGutter, unitSystem)} GUTTER PAN X ${formatCivilDetailLength(tPan, unitSystem)} THICK; CONTRACTION JOINTS @ 10' O.C.`, target: pt((xFlowline + xGutterEdge) * 0.5, yFlowline + panRise * 0.5) },
      { id: "note-pave", text: "SEAL PAVEMENT-TO-GUTTER JOINT W/ HOT-POURED JOINT SEALANT", target: pt(xGutterEdge, yFlowline + panRise) },
      { id: "note-base", text: `${formatCivilDetailLength(tBase, unitSystem)} COMPACTED AGGREGATE BASE EXTENDING 6" PAST CURB`, target: pt(xGutterEdge, yBaseTop * 0.5) },
    ];

    return finalizeDef(this, drawW, yBaseBot - 60, yCurbTop + 40, geom, callouts);
  },
};

/** 3. Concrete Sidewalk Section */
const SIDEWALK_SECTION: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.sidewalkSection,
  revision: 1,
  discipline: "civil",
  category: "pavement",
  name: "Concrete Sidewalk Section",
  description: "Parametric pedestrian concrete sidewalk cross-section with accessible cross-slope, granular bedding, and turf shoulder tie-in.",
  defaultScale: 16,
  parameters: [
    { key: "widthMm", label: "Sidewalk clear width", unit: "mm", defaultValue: 1525, min: 915, max: 3600, description: "Finished concrete walk width." },
    { key: "slabThicknessMm", label: "Concrete slab thickness", unit: "mm", defaultValue: 100, min: 100, max: 250, description: "Concrete slab thickness (typ. 4 in.; 6 in. across drives)." },
    { key: "baseThicknessMm", label: "Aggregate base thickness", unit: "mm", defaultValue: 100, min: 50, max: 300, description: "Compacted granular leveling course beneath walk." },
    { key: "crossSlopePct", label: "Cross slope", unit: "pct", defaultValue: 1.5, min: 0.5, max: 2.0, description: "Maximum 2.0% accessible cross-slope (1.5% design target)." },
  ],
  build(p, unitSystem) {
    const w = reqNum(p, "widthMm");
    const tSlab = reqNum(p, "slabThicknessMm");
    const tBase = reqNum(p, "baseThicknessMm");
    const slope = reqNum(p, "crossSlopePct");
    const drop = r(w * (slope / 100));
    const margin = 220;
    const subDepth = 160;

    const ySubBot = 0;
    const yBaseBot = subDepth;
    const yBaseTop = yBaseBot + tBase;
    const ySlabTop = yBaseTop + tSlab;
    const xL = margin;
    const xR = margin + w;
    const drawW = xR + margin;

    const geom: DetailAssemblyItemSpec[] = [
      // Earth subgrade + shoulders
      { id: "subgrade-fill", kind: "region", points: box(0, ySubBot, drawW, yBaseBot), fill: { pattern: "earth", spacingMm: 3.0, boundary: false } },
      // Left & right turf shoulder lines
      { id: "shoulder-l", kind: "line", points: [pt(0, ySlabTop), pt(xL, ySlabTop)], lineStyle: { weight: "medium" } },
      { id: "shoulder-r", kind: "line", points: [pt(xR, ySlabTop - drop), pt(drawW, ySlabTop - drop)], lineStyle: { weight: "medium" } },
      // Granular bedding
      { id: "base-fill", kind: "region", points: box(xL - 75, yBaseBot, xR + 75, yBaseTop), fill: { pattern: "dots", spacingMm: 2.4 }, lineStyle: { weight: "medium" } },
      // Concrete walk slab
      {
        id: "slab-fill",
        kind: "region",
        points: [pt(xL, yBaseTop), pt(xR, yBaseTop - drop), pt(xR, ySlabTop - drop), pt(xL, ySlabTop)],
        fill: { pattern: "concrete", spacingMm: 2.6 },
        lineStyle: { weight: "heavy" },
      },
      // Control joint score mark at center
      { id: "joint-line", kind: "line", points: [pt((xL + xR) * 0.5, ySlabTop - drop * 0.5), pt((xL + xR) * 0.5, ySlabTop - drop * 0.5 - tSlab * 0.25)], lineStyle: { weight: "thin" } },
      // Sidewalk width dimension
      { id: "dim-width", kind: "dimension", points: [pt(xL, ySlabTop + 30), pt(xR, ySlabTop + 30)], dim: { kind: "aligned", offsetMm: 10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-slab", text: `${formatCivilDetailLength(tSlab, unitSystem)} CONCRETE WALK (${formatCivilDetailLength(w, unitSystem)} WIDE), BROOM FINISH, ${fmtPct(slope)} MAX CROSS SLOPE`, target: pt(xR - w * 0.2, ySlabTop - drop * 0.8) },
      { id: "note-joints", text: "1/2\" PREMOLDED EXPANSION JOINTS @ 20' MAX. & STRUCTURES; TOOLED JOINTS @ 5' O.C.", target: pt((xL + xR) * 0.5, ySlabTop - drop * 0.5) },
      { id: "note-base", text: `${formatCivilDetailLength(tBase, unitSystem)} COMPACTED AGGREGATE BEDDING COURSE`, target: pt(xR + 30, yBaseBot + tBase * 0.5) },
      { id: "note-subgrade", text: "COMPACTED SUBGRADE (95% STD. PROCTOR); MATCH ADJACENT TOPSOIL FLUSH", target: pt(xR + 120, yBaseBot * 0.6) },
    ];

    return finalizeDef(this, drawW, ySubBot, ySlabTop + 260, geom, callouts);
  },
};

/** 4. Dumpster Pad & Enclosure */
const DUMPSTER_PAD: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.dumpsterPad,
  revision: 1,
  discipline: "civil",
  category: "site_work",
  name: "Dumpster Pad & Enclosure Plan",
  description: "Parametric reinforced concrete dumpster pad, heavy-duty service apron, three-sided screening enclosure walls, swing gate, and protective bollards.",
  defaultScale: 48,
  parameters: [
    { key: "padWidthMm", label: "Enclosure interior width", unit: "mm", defaultValue: 3660, min: 2400, max: 7500, description: "Clear interior width of dumpster enclosure." },
    { key: "padLengthMm", label: "Enclosure interior depth", unit: "mm", defaultValue: 3660, min: 2400, max: 6000, description: "Clear interior depth of dumpster enclosure." },
    { key: "slabThicknessMm", label: "Concrete pad thickness", unit: "mm", defaultValue: 200, min: 150, max: 350, description: "Reinforced concrete pad and apron slab thickness." },
    { key: "apronLengthMm", label: "Concrete service apron length", unit: "mm", defaultValue: 3050, min: 1500, max: 6000, description: "Front truck-wheel concrete apron length." },
    { key: "bollardCount", label: "Rear protective bollard count", unit: "count", defaultValue: 3, min: 2, max: 6, integer: true, description: "Number of rear wall protection bollards." },
  ],
  build(p, unitSystem) {
    const w = reqNum(p, "padWidthMm");
    const d = reqNum(p, "padLengthMm");
    const tSlab = reqNum(p, "slabThicknessMm");
    const apron = reqNum(p, "apronLengthMm");
    const bollardCount = reqNum(p, "bollardCount");
    const wallT = 200;

    const totalW = w + wallT * 2;
    const totalH = d + wallT + apron;

    const geom: DetailAssemblyItemSpec[] = [
      // Concrete apron slab
      { id: "apron-slab", kind: "region", points: box(0, 0, totalW, apron), fill: { pattern: "concrete", spacingMm: 3.0 }, lineStyle: { weight: "wide" } },
      // Enclosure interior concrete pad
      { id: "pad-slab", kind: "region", points: box(wallT, apron, wallT + w, apron + d), fill: { pattern: "concrete", spacingMm: 3.0 }, lineStyle: { weight: "medium" } },
      // Enclosure U-shaped screen wall (left, rear, right)
      { id: "wall-left", kind: "region", points: box(0, apron, wallT, totalH), fill: { pattern: "masonry", spacingMm: 2.4 }, lineStyle: { weight: "heavy" } },
      { id: "wall-rear", kind: "region", points: box(wallT, apron + d, wallT + w, totalH), fill: { pattern: "masonry", spacingMm: 2.4 }, lineStyle: { weight: "heavy" } },
      { id: "wall-right", kind: "region", points: box(wallT + w, apron, totalW, totalH), fill: { pattern: "masonry", spacingMm: 2.4 }, lineStyle: { weight: "heavy" } },
      // Double swing gates (dashed open arcs + closed gate leaves)
      { id: "gate-leaf-l", kind: "line", points: [pt(wallT, apron), pt(wallT + w * 0.48, apron)], lineStyle: { weight: "wide" } },
      { id: "gate-leaf-r", kind: "line", points: [pt(wallT + w, apron), pt(wallT + w * 0.52, apron)], lineStyle: { weight: "wide" } },
      { id: "gate-swing-l", kind: "arc", points: [pt(wallT, apron), pt(wallT + w * 0.48, apron), pt(wallT, apron - w * 0.48)], ccw: false, lineStyle: { weight: "thin", pattern: "dashed" } },
      { id: "gate-swing-r", kind: "arc", points: [pt(wallT + w, apron), pt(wallT + w, apron - w * 0.48), pt(wallT + w * 0.52, apron)], ccw: false, lineStyle: { weight: "thin", pattern: "dashed" } },
      // Width & length dimensions
      { id: "dim-width", kind: "dimension", points: [pt(wallT, totalH), pt(wallT + w, totalH)], dim: { kind: "aligned", offsetMm: 12 } },
      { id: "dim-apron", kind: "dimension", points: [pt(0, 0), pt(0, apron)], dim: { kind: "aligned", offsetMm: -12 } },
    ];

    // Rear protective bollards + 2 front gate-post bollards
    const bollardR = 90;
    const bollardY = apron + d - 350;
    for (let i = 0; i < bollardCount; i++) {
      const bx = r(wallT + (w * (i + 1)) / (bollardCount + 1));
      geom.push({ id: `bollard-rear-${i + 1}`, kind: "circle", points: [pt(bx, bollardY), pt(bx + bollardR, bollardY)], lineStyle: { weight: "wide" } });
    }
    geom.push(
      { id: "bollard-gate-l", kind: "circle", points: [pt(wallT - 60, apron - 260), pt(wallT - 60 + bollardR, apron - 260)], lineStyle: { weight: "wide" } },
      { id: "bollard-gate-r", kind: "circle", points: [pt(wallT + w + 60, apron - 260), pt(wallT + w + 60 + bollardR, apron - 260)], lineStyle: { weight: "wide" } },
    );

    const callouts: CalloutEntry[] = [
      { id: "note-wall", text: "THREE-SIDED SCREENING ENCLOSURE WALL ON CONTINUOUS FOOTING", target: pt(totalW, apron + d + wallT * 0.5) },
      { id: "note-bollards", text: `(${bollardCount}) REAR & (2) GATE PROTECTIVE STEEL PIPE BOLLARDS (SEE DETAIL)`, target: pt(wallT + (w * bollardCount) / (bollardCount + 1), bollardY) },
      { id: "note-pad", text: `${formatCivilDetailLength(tSlab, unitSystem)} REINFORCED CONC. PAD (${formatCivilDetailLength(w, unitSystem)} X ${formatCivilDetailLength(d, unitSystem)} CLEAR) OVER 6" AGG. BASE`, target: pt(wallT + w * 0.75, apron + d * 0.45) },
      { id: "note-gates", text: "HEAVY-DUTY OPAQUE DOUBLE SWING GATES W/ CANE BOLTS & HOLD-OPEN STOPS", target: pt(wallT + w * 0.75, apron) },
      { id: "note-apron", text: `${formatCivilDetailLength(apron, unitSystem)} LONG X ${formatCivilDetailLength(tSlab, unitSystem)} THICK REINFORCED CONC. TRUCK APRON`, target: pt(totalW * 0.75, apron * 0.4) },
    ];

    return finalizeDef(this, totalW, -w * 0.5, totalH + 500, geom, callouts, 52);
  },
};

/** 5. Concrete-Filled Steel Pipe Bollard */
const BOLLARD: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.bollard,
  revision: 1,
  discipline: "civil",
  category: "site_work",
  name: "Concrete-Filled Steel Pipe Bollard",
  description: "Parametric Schedule 40 steel pipe protective bollard with domed concrete cap, finished grade collar, and cast-in-place concrete footing.",
  defaultScale: 16,
  parameters: [
    { key: "pipeDiameterMm", label: "Steel pipe outside diameter", unit: "mm", defaultValue: 168, min: 100, max: 325, description: "Nominal steel pipe bollard diameter (e.g. 6 in. = 168 mm OD)." },
    { key: "heightAboveGradeMm", label: "Height above grade", unit: "mm", defaultValue: 1070, min: 750, max: 1500, description: "Exposed bollard height above finished grade." },
    { key: "footingDepthMm", label: "Concrete footing embedment depth", unit: "mm", defaultValue: 1070, min: 600, max: 1800, description: "Footing depth below finished grade (below frost line)." },
    { key: "footingDiameterMm", label: "Concrete footing diameter", unit: "mm", defaultValue: 450, min: 300, max: 900, description: "Cast-in-place cylindrical concrete footing diameter." },
  ],
  validateCross(p) {
    if (reqNum(p, "footingDiameterMm") < reqNum(p, "pipeDiameterMm") + 120) {
      return "footingDiameterMm must exceed pipeDiameterMm by at least 120 mm for concrete cover.";
    }
    return null;
  },
  build(p, unitSystem) {
    const dPipe = reqNum(p, "pipeDiameterMm");
    const hAbove = reqNum(p, "heightAboveGradeMm");
    const dFoot = reqNum(p, "footingDepthMm");
    const wFoot = reqNum(p, "footingDiameterMm");
    const cx = r(wFoot * 0.5 + 220);
    const drawW = r(cx * 2);
    const yBot = 0;
    const yGrade = dFoot;
    const yTop = yGrade + hAbove;
    const rPipe = dPipe * 0.5;
    const rFoot = wFoot * 0.5;

    const geom: DetailAssemblyItemSpec[] = [
      // Surrounding soil below grade
      { id: "soil-l", kind: "region", points: box(0, yBot, cx - rFoot, yGrade), fill: { pattern: "earth", spacingMm: 3.0, boundary: false } },
      { id: "soil-r", kind: "region", points: box(cx + rFoot, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.0, boundary: false } },
      // Finished grade line
      { id: "grade-line", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Concrete footing
      { id: "footing", kind: "region", points: box(cx - rFoot, yBot, cx + rFoot, yGrade), fill: { pattern: "concrete", spacingMm: 2.6 }, lineStyle: { weight: "wide" } },
      // Steel pipe sleeve (embedded to 150 mm above footing bottom)
      { id: "pipe-body", kind: "region", points: box(cx - rPipe, yBot + 150, cx + rPipe, yTop), fill: { pattern: "concrete", spacingMm: 3.2 }, lineStyle: { weight: "heavy" } },
      // Domed concrete cap arc
      { id: "dome-cap", kind: "arc", points: [pt(cx, yTop), pt(cx + rPipe, yTop), pt(cx - rPipe, yTop)], ccw: true, lineStyle: { weight: "wide" } },
      // Cross-bar anchor near base
      { id: "anchor-bar", kind: "line", points: [pt(cx - rPipe - 75, yBot + 240), pt(cx + rPipe + 75, yBot + 240)], lineStyle: { weight: "wide" } },
      // Centerline
      { id: "cl", kind: "line", points: [pt(cx, yBot - 60), pt(cx, yTop + rPipe + 80)], lineStyle: { weight: "thin", pattern: "center" } },
      // Dimensions
      { id: "dim-above", kind: "dimension", points: [pt(cx - rFoot, yGrade), pt(cx - rFoot, yTop)], dim: { kind: "aligned", offsetMm: -10 } },
      { id: "dim-below", kind: "dimension", points: [pt(cx - rFoot, yBot), pt(cx - rFoot, yGrade)], dim: { kind: "aligned", offsetMm: -10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-cap", text: "DOMED CONCRETE CAP; PAINT SAFETY YELLOW OVER PRIMER (OR HDPE SLEEVE)", target: pt(cx + rPipe * 0.7, yTop + rPipe * 0.7) },
      { id: "note-pipe", text: `${formatCivilDetailLength(dPipe, unitSystem)} OD SCH. 40 STEEL PIPE, ${formatCivilDetailLength(hAbove, unitSystem)} ABOVE GRADE, CONCRETE FILLED`, target: pt(cx + rPipe, yGrade + hAbove * 0.55) },
      { id: "note-grade", text: "FINISHED GRADE / PAVEMENT SURFACE; SEAL JOINT AROUND PIPE", target: pt(cx + rFoot + 40, yGrade) },
      { id: "note-footing", text: `${formatCivilDetailLength(wFoot, unitSystem)} DIA. X ${formatCivilDetailLength(dFoot, unitSystem)} DEEP 3,000 PSI CONCRETE FOOTING`, target: pt(cx + rFoot, yGrade * 0.55) },
      { id: "note-anchor", text: "#5 REBAR CROSS-ANCHOR THROUGH PIPE WALL NEAR FOOTING BASE", target: pt(cx + rPipe + 50, yBot + 240) },
    ];

    return finalizeDef(this, drawW, yBot - 60, yTop + rPipe + 80, geom, callouts);
  },
};

/** 6. Accessible Parking Sign & Post */
const ADA_SIGN: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.adaSign,
  revision: 1,
  discipline: "civil",
  category: "accessibility",
  name: "Accessible Parking Sign & Post",
  description: "Parametric accessible parking post-mounted sign assembly with ISA plate, van-accessible supplemental plaque, mounting clearance, and concrete footing.",
  defaultScale: 24,
  parameters: [
    { key: "postHeightMm", label: "Post height above grade", unit: "mm", defaultValue: 2290, min: 1850, max: 3050, description: "Total sign post height above finished grade." },
    { key: "signBottomHeightMm", label: "Sign bottom mounting height", unit: "mm", defaultValue: 1525, min: 1525, max: 2150, description: "Minimum clear height from grade to bottom of lowest sign (min. 60 in.)." },
    { key: "signWidthMm", label: "Sign plate width", unit: "mm", defaultValue: 305, min: 250, max: 600, description: "Horizontal width of sign plate." },
    { key: "signHeightMm", label: "Main sign plate height", unit: "mm", defaultValue: 457, min: 300, max: 750, description: "Vertical height of primary accessible sign plate." },
    { key: "footingDepthMm", label: "Post footing depth", unit: "mm", defaultValue: 915, min: 600, max: 1500, description: "Concrete post foundation depth below grade." },
  ],
  validateCross(p) {
    const plaqueH = 152;
    if (reqNum(p, "signBottomHeightMm") + plaqueH + reqNum(p, "signHeightMm") > reqNum(p, "postHeightMm") + 150) {
      return "postHeightMm is too short for signBottomHeightMm plus signHeightMm and van plaque.";
    }
    return null;
  },
  build(p, unitSystem) {
    const hPost = reqNum(p, "postHeightMm");
    const hClear = reqNum(p, "signBottomHeightMm");
    const wSign = reqNum(p, "signWidthMm");
    const hSign = reqNum(p, "signHeightMm");
    const dFoot = reqNum(p, "footingDepthMm");
    const plaqueH = 152;
    const footW = 305;
    const postW = 64;
    const cx = 500;
    const drawW = 1000;

    const yBot = 0;
    const yGrade = dFoot;
    const yPlaqueBot = yGrade + hClear;
    const yPlaqueTop = yPlaqueBot + plaqueH;
    const ySignBot = yPlaqueTop + 25;
    const ySignTop = ySignBot + hSign;
    const yPostTop = Math.max(yGrade + hPost, ySignTop + 30);

    const geom: DetailAssemblyItemSpec[] = [
      // Ground below grade
      { id: "soil-l", kind: "region", points: box(0, yBot, cx - footW * 0.5, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "soil-r", kind: "region", points: box(cx + footW * 0.5, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "grade", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Concrete footing
      { id: "footing", kind: "region", points: box(cx - footW * 0.5, yBot, cx + footW * 0.5, yGrade), fill: { pattern: "concrete", spacingMm: 2.6 }, lineStyle: { weight: "wide" } },
      // Galvanized U-channel / square tube post
      { id: "post", kind: "rect", points: [pt(cx - postW * 0.5, yBot + 150), pt(cx + postW * 0.5, yPostTop)], lineStyle: { weight: "wide" } },
      // Main sign plate + inner border
      { id: "sign-main", kind: "rect", points: [pt(cx - wSign * 0.5, ySignBot), pt(cx + wSign * 0.5, ySignTop)], lineStyle: { weight: "heavy" } },
      { id: "sign-inner", kind: "rect", points: [pt(cx - wSign * 0.5 + 22, ySignBot + 22), pt(cx + wSign * 0.5 - 22, ySignTop - 22)], lineStyle: { weight: "thin" } },
      // Van-accessible supplemental plaque
      { id: "sign-plaque", kind: "rect", points: [pt(cx - wSign * 0.5, yPlaqueBot), pt(cx + wSign * 0.5, yPlaqueTop)], lineStyle: { weight: "wide" } },
      // Clearance dimension (grade to bottom of lowest sign)
      { id: "dim-clear", kind: "dimension", points: [pt(cx - wSign * 0.5, yGrade), pt(cx - wSign * 0.5, yPlaqueBot)], dim: { kind: "aligned", offsetMm: -12 } },
      // Footing depth dimension
      { id: "dim-foot", kind: "dimension", points: [pt(cx - footW * 0.5, yBot), pt(cx - footW * 0.5, yGrade)], dim: { kind: "aligned", offsetMm: -12 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-main", text: `${formatCivilDetailLength(wSign, unitSystem)} X ${formatCivilDetailLength(hSign, unitSystem)} REFLECTORIZED ALUMINUM ACCESSIBLE PARKING SIGN (ISA)`, target: pt(cx + wSign * 0.5, (ySignBot + ySignTop) * 0.5) },
      { id: "note-plaque", text: "SUPPLEMENTAL VAN-ACCESSIBLE PLAQUE AT VAN STALLS (MIN. 60\" CLEAR TO BOTTOM)", target: pt(cx + wSign * 0.5, (yPlaqueBot + yPlaqueTop) * 0.5) },
      { id: "note-post", text: `GALVANIZED STEEL POST (${formatCivilDetailLength(hPost, unitSystem)} ABOVE GRADE) W/ TAMPER-PROOF FASTENERS`, target: pt(cx + postW * 0.5, yGrade + hClear * 0.5) },
      { id: "note-clear", text: `${formatCivilDetailLength(hClear, unitSystem)} MIN. CLEAR MOUNTING HEIGHT ABOVE FINISHED GRADE`, target: pt(cx - wSign * 0.5, yGrade + hClear * 0.35) },
      { id: "note-footing", text: `12" DIA. X ${formatCivilDetailLength(dFoot, unitSystem)} DEEP 3,000 PSI CONCRETE FOOTING`, target: pt(cx + footW * 0.5, yGrade * 0.5) },
    ];

    return finalizeDef(this, drawW, yBot, yPostTop + 60, geom, callouts);
  },
};

/** 7. Fire Hydrant Assembly & Gate Valve Box */
const HYDRANT_VALVE_BOX: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.hydrantValveBox,
  revision: 1,
  discipline: "civil",
  category: "utilities",
  name: "Fire Hydrant & Gate Valve Box Assembly",
  description: "Parametric dry-barrel fire hydrant installation with lateral tee, restrained gate valve and cast-iron valve box, crushed stone drainage pocket, and concrete thrust block.",
  defaultScale: 24,
  parameters: [
    { key: "buryDepthMm", label: "Water main bury depth", unit: "mm", defaultValue: 1370, min: 900, max: 2400, description: "Cover depth from finished grade to hydrant lateral centerline." },
    { key: "mainDiameterMm", label: "Hydrant lateral diameter", unit: "mm", defaultValue: 150, min: 150, max: 300, description: "Ductile iron hydrant branch diameter (typ. 6 in.)." },
    { key: "valveOffsetMm", label: "Gate valve horizontal offset", unit: "mm", defaultValue: 915, min: 600, max: 2400, description: "Horizontal distance from hydrant barrel to auxiliary gate valve." },
    { key: "thrustBlockWidthMm", label: "Concrete thrust block thickness", unit: "mm", defaultValue: 450, min: 300, max: 900, description: "Concrete thrust backing width behind hydrant shoe." },
    { key: "gravelPocketDepthMm", label: "Crushed stone drainage pocket depth", unit: "mm", defaultValue: 450, min: 300, max: 750, description: "Washed crushed stone depth surrounding hydrant weep holes." },
  ],
  build(p, unitSystem) {
    const bury = reqNum(p, "buryDepthMm");
    const dPipe = reqNum(p, "mainDiameterMm");
    const offset = reqNum(p, "valveOffsetMm");
    const wThrust = reqNum(p, "thrustBlockWidthMm");
    const dGravel = reqNum(p, "gravelPocketDepthMm");

    const yBot = 0;
    const yPipeCl = dGravel + dPipe * 0.5;
    const yGrade = yPipeCl + bury;
    const hHydrant = 660;
    const yHydTop = yGrade + hHydrant;

    const xMain = 260;
    const xValve = xMain + 520;
    const xHyd = xValve + offset;
    const drawW = xHyd + wThrust + 260;
    const barrelW = 190;
    const boxW = 170;

    const geom: DetailAssemblyItemSpec[] = [
      // Backfill earth region
      { id: "earth-bg", kind: "region", points: box(0, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.5, boundary: false } },
      // Finished grade line
      { id: "grade-line", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Crushed stone weep pocket around hydrant base
      { id: "gravel-pocket", kind: "region", points: box(xHyd - 320, yBot, xHyd + 280, yPipeCl + 240), fill: { pattern: "dots", spacingMm: 2.2 }, lineStyle: { weight: "medium", pattern: "dashed" } },
      // Concrete thrust block behind hydrant shoe (against undisturbed earth)
      { id: "thrust-block", kind: "region", points: box(xHyd + barrelW * 0.5 + 20, yPipeCl - 240, xHyd + barrelW * 0.5 + 20 + wThrust, yPipeCl + 240), fill: { pattern: "concrete", spacingMm: 2.4 }, lineStyle: { weight: "wide" } },
      // Concrete support pad under shoe
      { id: "shoe-pad", kind: "region", points: box(xHyd - 180, yBot + 60, xHyd + 180, yPipeCl - dPipe * 0.5 - 20), fill: { pattern: "concrete", spacingMm: 2.4 }, lineStyle: { weight: "medium" } },
      // Water main cross-section circle
      { id: "water-main", kind: "circle", points: [pt(xMain, yPipeCl), pt(xMain + dPipe * 0.65, yPipeCl)], lineStyle: { weight: "heavy" } },
      // Hydrant lateral pipe (top & bottom)
      { id: "lat-top", kind: "line", points: [pt(xMain + dPipe * 0.65, yPipeCl + dPipe * 0.5), pt(xHyd - barrelW * 0.5, yPipeCl + dPipe * 0.5)], lineStyle: { weight: "heavy" } },
      { id: "lat-bot", kind: "line", points: [pt(xMain + dPipe * 0.65, yPipeCl - dPipe * 0.5), pt(xHyd - barrelW * 0.5, yPipeCl - dPipe * 0.5)], lineStyle: { weight: "heavy" } },
      { id: "lat-cl", kind: "line", points: [pt(xMain, yPipeCl), pt(xHyd, yPipeCl)], lineStyle: { weight: "thin", pattern: "center" } },
      // Auxiliary gate valve bowtie symbol + cast-iron adjustable valve box
      {
        id: "valve-body",
        kind: "polyline",
        points: [
          pt(xValve - 110, yPipeCl - dPipe * 0.7),
          pt(xValve + 110, yPipeCl + dPipe * 0.7),
          pt(xValve + 110, yPipeCl - dPipe * 0.7),
          pt(xValve - 110, yPipeCl + dPipe * 0.7),
        ],
        closed: true,
        lineStyle: { weight: "wide" },
      },
      { id: "valve-box", kind: "rect", points: [pt(xValve - boxW * 0.5, yPipeCl + dPipe * 0.6), pt(xValve + boxW * 0.5, yGrade)], lineStyle: { weight: "wide" } },
      { id: "valve-collar", kind: "region", points: box(xValve - 180, yGrade - 100, xValve + 180, yGrade), fill: { pattern: "concrete", spacingMm: 2.5 }, lineStyle: { weight: "medium" } },
      // Hydrant lower barrel & upper body
      { id: "hyd-barrel", kind: "rect", points: [pt(xHyd - barrelW * 0.5, yPipeCl - dPipe * 0.5), pt(xHyd + barrelW * 0.5, yHydTop - 90)], lineStyle: { weight: "heavy" } },
      { id: "hyd-bonnet", kind: "arc", points: [pt(xHyd, yHydTop - 90), pt(xHyd + barrelW * 0.55, yHydTop - 90), pt(xHyd - barrelW * 0.55, yHydTop - 90)], ccw: true, lineStyle: { weight: "heavy" } },
      // Side hose nozzles
      { id: "nozzle-l", kind: "rect", points: [pt(xHyd - barrelW * 0.5 - 75, yGrade + 360), pt(xHyd - barrelW * 0.5, yGrade + 470)], lineStyle: { weight: "medium" } },
      { id: "nozzle-r", kind: "rect", points: [pt(xHyd + barrelW * 0.5, yGrade + 360), pt(xHyd + barrelW * 0.5 + 75, yGrade + 470)], lineStyle: { weight: "medium" } },
      // Bury depth dimension
      { id: "dim-bury", kind: "dimension", points: [pt(xMain, yPipeCl), pt(xMain, yGrade)], dim: { kind: "aligned", offsetMm: -12 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-hyd", text: "DRY-BARREL FIRE HYDRANT; TRAFFIC FLANGE 2\"–6\" ABOVE FINISHED GRADE", target: pt(xHyd + barrelW * 0.5 + 75, yGrade + 420) },
      { id: "note-vbox", text: `CAST-IRON ADJUSTABLE VALVE BOX W/ CONCRETE COLLAR OVER ${formatCivilDetailLength(dPipe, unitSystem)} GATE VALVE`, target: pt(xValve + boxW * 0.5, yGrade - 40) },
      { id: "note-lat", text: `${formatCivilDetailLength(dPipe, unitSystem)} RESTRAINED DUCTILE IRON LATERAL (${formatCivilDetailLength(bury, unitSystem)} BURY DEPTH)`, target: pt(xValve + offset * 0.5, yPipeCl + dPipe * 0.5) },
      { id: "note-thrust", text: `${formatCivilDetailLength(wThrust, unitSystem)} CONCRETE THRUST BLOCK AGAINST UNDISTURBED EARTH (KEEP WEEP HOLES CLEAR)`, target: pt(xHyd + barrelW * 0.5 + 20 + wThrust, yPipeCl + 80) },
      { id: "note-gravel", text: `${formatCivilDetailLength(dGravel, unitSystem)} WASHED CRUSHED STONE DRAINAGE POCKET WRAPPED IN FILTER FABRIC`, target: pt(xHyd + 250, yBot + dGravel * 0.45) },
    ];

    return finalizeDef(this, drawW, yBot, yHydTop + 80, geom, callouts, 54);
  },
};

/** 8. Utility Trench Bedding & Backfill Section */
const UTILITY_TRENCH_BEDDING: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.utilityTrenchBedding,
  revision: 1,
  discipline: "civil",
  category: "utilities",
  name: "Utility Trench Bedding & Backfill Section",
  description: "Parametric underground utility pipe trench cross-section with granular bedding, haunching, initial backfill envelope, warning tape, and final compacted backfill.",
  defaultScale: 20,
  parameters: [
    { key: "pipeDiameterMm", label: "Pipe outside diameter", unit: "mm", defaultValue: 300, min: 100, max: 1200, description: "Nominal utility pipe diameter." },
    { key: "beddingDepthMm", label: "Bedding depth below pipe", unit: "mm", defaultValue: 150, min: 100, max: 350, description: "Compacted granular bedding beneath pipe barrel." },
    { key: "coverDepthMm", label: "Cover depth above pipe crown", unit: "mm", defaultValue: 1220, min: 600, max: 3000, description: "Minimum earth/pavement cover above top of pipe." },
    { key: "trenchWidthMm", label: "Trench bottom width", unit: "mm", defaultValue: 900, min: 450, max: 2400, description: "Clear trench width at pipe springline (typ. OD + 24 in.)." },
    { key: "haunchHeightMm", label: "Initial backfill above crown", unit: "mm", defaultValue: 305, min: 150, max: 600, description: "Selected granular initial backfill depth above pipe crown." },
  ],
  validateCross(p) {
    if (reqNum(p, "trenchWidthMm") < reqNum(p, "pipeDiameterMm") + 200) {
      return "trenchWidthMm must exceed pipeDiameterMm by at least 200 mm for haunch compaction clearance.";
    }
    if (reqNum(p, "haunchHeightMm") >= reqNum(p, "coverDepthMm") - 150) {
      return "coverDepthMm must exceed haunchHeightMm by at least 150 mm for final backfill.";
    }
    return null;
  },
  build(p, unitSystem) {
    const od = reqNum(p, "pipeDiameterMm");
    const bed = reqNum(p, "beddingDepthMm");
    const cover = reqNum(p, "coverDepthMm");
    const tw = reqNum(p, "trenchWidthMm");
    const initAbove = reqNum(p, "haunchHeightMm");
    const side = 350;

    const xTL = side;
    const xTR = side + tw;
    const cx = r((xTL + xTR) * 0.5);
    const drawW = xTR + side;

    const yBot = 0;
    const yPipeBot = bed;
    const yPipeCl = yPipeBot + od * 0.5;
    const yPipeTop = yPipeBot + od;
    const yInitTop = yPipeTop + initAbove;
    const yGrade = yPipeTop + cover;
    const yTape = r(yGrade - Math.min(450, (yGrade - yInitTop) * 0.5));

    const geom: DetailAssemblyItemSpec[] = [
      // Undisturbed earth on left and right of trench
      { id: "earth-l", kind: "region", points: box(0, yBot, xTL, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "earth-r", kind: "region", points: box(xTR, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      // Granular bedding & initial backfill envelope
      { id: "bedding-zone", kind: "region", points: box(xTL, yBot, xTR, yInitTop), fill: { pattern: "dots", spacingMm: 2.3 }, lineStyle: { weight: "medium" } },
      // Final compacted backfill zone
      { id: "final-backfill", kind: "region", points: box(xTL, yInitTop, xTR, yGrade), fill: { pattern: "diagonal", spacingMm: 3.6 }, lineStyle: { weight: "medium" } },
      // Trench walls & bottom
      { id: "trench-outline", kind: "polyline", points: [pt(xTL, yGrade), pt(xTL, yBot), pt(xTR, yBot), pt(xTR, yGrade)], lineStyle: { weight: "heavy" } },
      // Finished surface line
      { id: "grade", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Utility pipe outer & inner wall circles
      { id: "pipe-od", kind: "circle", points: [pt(cx, yPipeCl), pt(cx + od * 0.5, yPipeCl)], lineStyle: { weight: "heavy" } },
      { id: "pipe-id", kind: "circle", points: [pt(cx, yPipeCl), pt(cx + od * 0.41, yPipeCl)], lineStyle: { weight: "medium" } },
      // Detectable underground warning tape
      { id: "warning-tape", kind: "line", points: [pt(xTL + 80, yTape), pt(xTR - 80, yTape)], lineStyle: { weight: "wide", pattern: "dashed" } },
      // Springline dashed reference
      { id: "springline", kind: "line", points: [pt(xTL, yPipeCl), pt(xTR, yPipeCl)], lineStyle: { weight: "thin", pattern: "center" } },
      // Dimensions (left of trench + below trench bottom)
      { id: "dim-cover", kind: "dimension", points: [pt(xTL, yPipeTop), pt(xTL, yGrade)], dim: { kind: "aligned", offsetMm: -12 } },
      { id: "dim-width", kind: "dimension", points: [pt(xTL, yBot), pt(xTR, yBot)], dim: { kind: "aligned", offsetMm: 10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-surface", text: "RESTORE PAVEMENT OR TOPSOIL/SEED TO MATCH ADJACENT SURFACE", target: pt(xTR, yGrade) },
      { id: "note-tape", text: "DETECTABLE UNDERGROUND UTILITY WARNING TAPE (12\"–18\" BELOW GRADE)", target: pt(xTR - 80, yTape) },
      { id: "note-final", text: `COMPACTED SELECT BACKFILL IN 8\" LIFTS (95% UNDER PAVEMENT / 90% TURF); ${formatCivilDetailLength(cover, unitSystem)} MIN. COVER`, target: pt(xTR, (yInitTop + yGrade) * 0.45) },
      { id: "note-init", text: `${formatCivilDetailLength(initAbove, unitSystem)} GRANULAR INITIAL BACKFILL ABOVE CROWN; HAND-TAMP HAUNCHES`, target: pt(xTR, yPipeTop + initAbove * 0.5) },
      { id: "note-pipe", text: `${formatCivilDetailLength(od, unitSystem)} UTILITY PIPE IN ${formatCivilDetailLength(tw, unitSystem)} WIDE TRENCH`, target: pt(cx + od * 0.5, yPipeCl) },
      { id: "note-bed", text: `${formatCivilDetailLength(bed, unitSystem)} MIN. CRUSHED STONE PIPE BEDDING OVER FIRM TRENCH BOTTOM`, target: pt(xTR, bed * 0.5) },
    ];

    return finalizeDef(this, drawW, yBot - 160, yGrade + 80, geom, callouts, 54);
  },
};

/** 9. Sanitary Sewer Cleanout & Concrete Collar */
const SANITARY_CLEANOUT: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.sanitaryCleanout,
  revision: 1,
  discipline: "civil",
  category: "utilities",
  name: "Sanitary Sewer Cleanout & Collar",
  description: "Parametric exterior sanitary sewer cleanout with 45° wye, vertical riser, threaded brass plug, cast-iron frame and cover, and reinforced concrete collar.",
  defaultScale: 16,
  parameters: [
    { key: "riserDiameterMm", label: "Cleanout riser diameter", unit: "mm", defaultValue: 150, min: 100, max: 250, description: "Nominal diameter of sanitary cleanout riser and wye." },
    { key: "collarWidthMm", label: "Concrete collar width", unit: "mm", defaultValue: 610, min: 450, max: 1000, description: "Exterior width/diameter of flush concrete collar." },
    { key: "collarThicknessMm", label: "Concrete collar thickness", unit: "mm", defaultValue: 150, min: 100, max: 300, description: "Concrete collar slab thickness around cast-iron frame." },
    { key: "buryDepthMm", label: "Sewer lateral bury depth", unit: "mm", defaultValue: 1220, min: 750, max: 2400, description: "Depth from finished grade to lateral pipe centerline." },
  ],
  validateCross(p) {
    if (reqNum(p, "collarWidthMm") < reqNum(p, "riserDiameterMm") + 220) {
      return "collarWidthMm must exceed riserDiameterMm by at least 220 mm.";
    }
    return null;
  },
  build(p, unitSystem) {
    const dPipe = reqNum(p, "riserDiameterMm");
    const wCollar = reqNum(p, "collarWidthMm");
    const tCollar = reqNum(p, "collarThicknessMm");
    const bury = reqNum(p, "buryDepthMm");
    const bed = 150;

    const yBot = 0;
    const yPipeCl = bed + dPipe * 0.5;
    const yGrade = yPipeCl + bury;
    const cx = 620;
    const drawW = 1240;
    const rPipe = dPipe * 0.5;
    const rCollar = wCollar * 0.5;
    const boxW = dPipe + 90;

    const geom: DetailAssemblyItemSpec[] = [
      // Earth backfill
      { id: "earth", kind: "region", points: box(0, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      // Granular pipe bedding
      { id: "bedding", kind: "region", points: box(80, yBot, drawW - 80, yPipeCl + rPipe + 120), fill: { pattern: "dots", spacingMm: 2.3 }, lineStyle: { weight: "thin", pattern: "dashed" } },
      // Finished grade line
      { id: "grade", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Concrete collar at grade
      { id: "collar", kind: "region", points: box(cx - rCollar, yGrade - tCollar, cx + rCollar, yGrade), fill: { pattern: "concrete", spacingMm: 2.4 }, lineStyle: { weight: "wide" } },
      // Cast-iron frame & cover set flush in collar
      { id: "frame", kind: "rect", points: [pt(cx - boxW * 0.5, yGrade - tCollar + 20), pt(cx + boxW * 0.5, yGrade)], lineStyle: { weight: "heavy" } },
      // Horizontal sanitary sewer lateral
      { id: "lat-top", kind: "line", points: [pt(40, yPipeCl + rPipe), pt(drawW - 40, yPipeCl + rPipe)], lineStyle: { weight: "heavy" } },
      { id: "lat-bot", kind: "line", points: [pt(40, yPipeCl - rPipe), pt(drawW - 40, yPipeCl - rPipe)], lineStyle: { weight: "heavy" } },
      // 45° wye + vertical riser stack up to cleanout plug
      { id: "wye-l", kind: "polyline", points: [pt(cx - 240, yPipeCl + rPipe), pt(cx - rPipe, yPipeCl + rPipe + 240), pt(cx - rPipe, yGrade - tCollar - 30)], lineStyle: { weight: "heavy" } },
      { id: "wye-r", kind: "polyline", points: [pt(cx - 240 + dPipe * 1.4, yPipeCl + rPipe), pt(cx + rPipe, yPipeCl + rPipe + 240), pt(cx + rPipe, yGrade - tCollar - 30)], lineStyle: { weight: "heavy" } },
      // Threaded brass cleanout plug cap
      { id: "plug", kind: "rect", points: [pt(cx - rPipe - 12, yGrade - tCollar - 30), pt(cx + rPipe + 12, yGrade - tCollar + 15)], lineStyle: { weight: "wide" } },
      // Centerline
      { id: "cl", kind: "line", points: [pt(cx, yPipeCl), pt(cx, yGrade + 60)], lineStyle: { weight: "thin", pattern: "center" } },
      // Bury depth dimension
      { id: "dim-bury", kind: "dimension", points: [pt(180, yPipeCl), pt(180, yGrade)], dim: { kind: "aligned", offsetMm: -10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-cover", text: "HEAVY-DUTY CAST-IRON CLEANOUT FRAME & BOLTED COVER FLUSH W/ GRADE (MARKED 'SEWER')", target: pt(cx + boxW * 0.5, yGrade) },
      { id: "note-collar", text: `${formatCivilDetailLength(wCollar, unitSystem)} SQ. X ${formatCivilDetailLength(tCollar, unitSystem)} THICK 4,000 PSI CONCRETE COLLAR`, target: pt(cx + rCollar, yGrade - tCollar * 0.5) },
      { id: "note-plug", text: `RECESSED THREADED BRASS CLEANOUT PLUG ON ${formatCivilDetailLength(dPipe, unitSystem)} VERTICAL RISER`, target: pt(cx + rPipe + 12, yGrade - tCollar - 15) },
      { id: "note-wye", text: `${formatCivilDetailLength(dPipe, unitSystem)} 45° WYE & 1/8 BEND (${formatCivilDetailLength(bury, unitSystem)} BURY DEPTH TO LATERAL CL)`, target: pt(cx + rPipe, yPipeCl + rPipe + 180) },
      { id: "note-bed", text: "6\" MIN. CRUSHED STONE PIPE BEDDING & HAUNCH SUPPORT", target: pt(drawW - 140, bed * 0.5) },
    ];

    return finalizeDef(this, drawW, yBot, yGrade + 80, geom, callouts, 54);
  },
};

/** 10. Erosion Control Silt Fence */
const ESC_SILT_FENCE: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.escSiltFence,
  revision: 1,
  discipline: "civil",
  category: "esc",
  name: "Erosion Control Silt Fence Section",
  description: "Parametric perimeter sediment barrier silt fence with woven geotextile fabric, wooden or steel posts, and compacted anchor trench embedment.",
  defaultScale: 16,
  parameters: [
    { key: "fabricHeightMm", label: "Exposed geotextile height", unit: "mm", defaultValue: 760, min: 450, max: 1200, description: "Exposed height of silt fence fabric above grade." },
    { key: "postSpacingMm", label: "Maximum post spacing", unit: "mm", defaultValue: 1830, min: 1000, max: 3050, description: "Maximum horizontal spacing between support posts." },
    { key: "trenchDepthMm", label: "Anchor trench depth", unit: "mm", defaultValue: 150, min: 150, max: 350, description: "Depth of compacted fabric anchor trench." },
    { key: "postEmbedmentMm", label: "Post embedment depth", unit: "mm", defaultValue: 450, min: 300, max: 900, description: "Post embedment depth below existing ground." },
  ],
  build(p, unitSystem) {
    const hFab = reqNum(p, "fabricHeightMm");
    const spacing = reqNum(p, "postSpacingMm");
    const dTrench = reqNum(p, "trenchDepthMm");
    const dPost = reqNum(p, "postEmbedmentMm");

    const yBot = 0;
    const yGrade = dPost + 120;
    const yTop = yGrade + hFab;
    const xPost = 520;
    const postW = 50;
    const drawW = 1040;
    const trenchW = 150;

    const geom: DetailAssemblyItemSpec[] = [
      // Ground profile below grade
      { id: "earth", kind: "region", points: box(0, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "grade", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Compacted anchor trench on upslope (left) side
      { id: "trench-fill", kind: "region", points: box(xPost - trenchW - 20, yGrade - dTrench, xPost - 20, yGrade), fill: { pattern: "dots", spacingMm: 2.2 }, lineStyle: { weight: "medium" } },
      // Support post (hardwood or steel T-post) on downslope side
      { id: "post", kind: "region", points: box(xPost, yGrade - dPost, xPost + postW, yTop + 60), fill: { pattern: "diagonal", spacingMm: 2.0 }, lineStyle: { weight: "heavy" } },
      // Geotextile fabric on upslope face + tucked into anchor trench
      {
        id: "fabric",
        kind: "polyline",
        points: [
          pt(xPost - 6, yTop),
          pt(xPost - 6, yGrade),
          pt(xPost - 20, yGrade - dTrench),
          pt(xPost - trenchW - 20, yGrade - dTrench),
        ],
        lineStyle: { weight: "heavy" },
      },
      // Flow direction arrow on upslope (left) side
      { id: "flow-shaft", kind: "line", points: [pt(110, yGrade + 160), pt(340, yGrade + 160)], lineStyle: { weight: "medium" } },
      { id: "flow-head", kind: "polyline", points: [pt(290, yGrade + 195), pt(340, yGrade + 160), pt(290, yGrade + 125)], lineStyle: { weight: "medium" } },
      // Dimensions (cleanly left of post & runoff arrow)
      { id: "dim-h", kind: "dimension", points: [pt(0, yGrade), pt(0, yTop)], dim: { kind: "aligned", offsetMm: -10 } },
      { id: "dim-embed", kind: "dimension", points: [pt(0, yGrade - dPost), pt(0, yGrade)], dim: { kind: "aligned", offsetMm: -10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-fab", text: `${formatCivilDetailLength(hFab, unitSystem)} HIGH WOVEN GEOTEXTILE SILT FENCE ON UPSLOPE SIDE OF POSTS`, target: pt(xPost - 6, yGrade + hFab * 0.72) },
      { id: "note-post", text: `2" X 2" HARDWOOD OR STEEL POSTS @ ${formatCivilDetailLength(spacing, unitSystem)} MAX. O.C., EMBEDDED ${formatCivilDetailLength(dPost, unitSystem)}`, target: pt(xPost + postW, yTop + 40) },
      { id: "note-flow", text: "DIRECTION OF RUNOFF (INSTALL ALONG CONTOUR; TURN ENDS UPSLOPE)", target: pt(240, yGrade + 160) },
      { id: "note-trench", text: `${formatCivilDetailLength(dTrench, unitSystem)} X 6" COMPACTED ANCHOR TRENCH W/ FABRIC TUCKED TO BOTTOM`, target: pt(xPost - trenchW * 0.5, yGrade - dTrench * 0.6) },
      { id: "note-maint", text: "REMOVE ACCUMULATED SEDIMENT WHEN DEPTH REACHES 1/2 FENCE HEIGHT", target: pt(xPost + postW, yGrade - dPost * 0.5) },
    ];

    return finalizeDef(this, drawW, yBot, yTop + 100, geom, callouts, 52);
  },
};

/** 11. Stabilized Construction Entrance */
const ESC_CONSTRUCTION_ENTRANCE: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.escConstructionEntrance,
  revision: 1,
  discipline: "civil",
  category: "esc",
  name: "Stabilized Construction Entrance Section",
  description: "Parametric stabilized crushed-stone construction exit pad with non-woven geotextile separation fabric, crown drainage, and paved street tie-in.",
  defaultScale: 48,
  parameters: [
    { key: "aggregateThicknessMm", label: "Aggregate pad thickness", unit: "mm", defaultValue: 150, min: 150, max: 300, description: "Minimum thickness of 2 in.–3 in. coarse washed stone." },
    { key: "entranceLengthMm", label: "Stabilized pad length", unit: "mm", defaultValue: 15240, min: 9000, max: 30500, description: "Length of stabilized stone pad from public pavement (typ. 50 ft)." },
    { key: "entranceWidthMm", label: "Stabilized pad width", unit: "mm", defaultValue: 4270, min: 3650, max: 9150, description: "Minimum travel width of construction entrance (typ. 14 ft)." },
    { key: "geotextileOverlapMm", label: "Geotextile fabric overlap", unit: "mm", defaultValue: 305, min: 200, max: 600, description: "Minimum seam overlap between adjacent geotextile rolls." },
  ],
  build(p, unitSystem) {
    const tAgg = reqNum(p, "aggregateThicknessMm");
    const len = reqNum(p, "entranceLengthMm");
    const width = reqNum(p, "entranceWidthMm");
    const overlap = reqNum(p, "geotextileOverlapMm");

    // Schematic longitudinal profile (compressed horizontal scale visual representation in mm)
    const drawLen = 5400;
    const roadW = 1100;
    const subH = 420;
    const aggVisualH = Math.max(260, tAgg * 1.6);
    const yBot = 0;
    const ySubTop = subH;
    const yPadTop = ySubTop + aggVisualH;
    const xPadStart = roadW;
    const xPadEnd = roadW + drawLen;
    const drawW = xPadEnd + 500;

    const geom: DetailAssemblyItemSpec[] = [
      // Subgrade earth
      { id: "subgrade", kind: "region", points: box(0, yBot, drawW, ySubTop), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      // Existing public paved roadway on left
      { id: "road-pave", kind: "region", points: box(0, ySubTop, xPadStart, yPadTop), fill: { pattern: "diagonal", spacingMm: 2.2 }, lineStyle: { weight: "heavy" } },
      // Coarse aggregate pad
      {
        id: "stone-pad",
        kind: "region",
        points: [pt(xPadStart, ySubTop), pt(xPadEnd, ySubTop), pt(xPadEnd - 180, yPadTop), pt(xPadStart, yPadTop)],
        fill: { pattern: "crosshatch", spacingMm: 2.5 },
        lineStyle: { weight: "heavy" },
      },
      // Non-woven separation geotextile beneath stone pad
      { id: "geotextile", kind: "line", points: [pt(xPadStart, ySubTop + 20), pt(xPadEnd, ySubTop + 20)], lineStyle: { weight: "wide", pattern: "dashed" } },
      // Site haul road continuation on right
      { id: "haul-grade", kind: "line", points: [pt(xPadEnd, ySubTop), pt(drawW, ySubTop)], lineStyle: { weight: "medium" } },
      // Mountable diversion ridge / swale indicator
      { id: "ridge", kind: "polyline", points: [pt(xPadStart + 1400, yPadTop), pt(xPadStart + 1700, yPadTop + 120), pt(xPadStart + 2000, yPadTop)], lineStyle: { weight: "medium" } },
      // Dimension showing full specified length (override text with exact parametric length)
      {
        id: "dim-len",
        kind: "dimension",
        points: [pt(xPadStart, yPadTop + 180), pt(xPadEnd, yPadTop + 180)],
        dim: { kind: "aligned", offsetMm: 10, textOverride: `${formatCivilDetailLength(len, unitSystem)} MIN. LENGTH (${formatCivilDetailLength(width, unitSystem)} MIN. WIDTH)` },
      },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-stone", text: `${formatCivilDetailLength(tAgg, unitSystem)} MIN. THICK WASHED COARSE AGGREGATE (2\"–3\" STONE); TOP-DRESS AS NEEDED`, target: pt(xPadStart + drawLen * 0.65, ySubTop + aggVisualH * 0.65) },
      { id: "note-ridge", text: "MOUNTABLE DIVERSION BERM OR PIPE CULVERT WHERE RUNOFF CROSSES EXIT", target: pt(xPadStart + 1700, yPadTop + 120) },
      { id: "note-fabric", text: `NON-WOVEN GEOTEXTILE SEPARATION FABRIC (${formatCivilDetailLength(overlap, unitSystem)} MIN. SEAM OVERLAP)`, target: pt(xPadStart + drawLen * 0.78, ySubTop + 20) },
      { id: "note-road", text: "EXISTING PAVED ROADWAY; SWEEP TRACKED SEDIMENT IMMEDIATELY (NO WASHING INTO INLETS)", target: pt(roadW * 0.6, yPadTop) },
    ];

    return finalizeDef(this, drawW, yBot, yPadTop + 650, geom, callouts, 56);
  },
};

/** 12. Storm Inlet Sediment Protection */
const ESC_INLET_PROTECTION: CivilDetailTemplate = {
  id: CIVIL_DETAIL_IDS.escInletProtection,
  revision: 1,
  discipline: "civil",
  category: "esc",
  name: "Storm Inlet Sediment Protection",
  description: "Parametric drop/curb storm inlet perimeter stone and filter-fabric sediment barrier with wire-mesh backing and overflow relief.",
  defaultScale: 24,
  parameters: [
    { key: "inletWidthMm", label: "Inlet grate width", unit: "mm", defaultValue: 610, min: 450, max: 1200, description: "Storm inlet grate/throat width." },
    { key: "inletLengthMm", label: "Inlet grate length", unit: "mm", defaultValue: 915, min: 600, max: 1800, description: "Storm inlet grate/throat length." },
    { key: "stoneHeightMm", label: "Stone filter barrier height", unit: "mm", defaultValue: 450, min: 300, max: 610, description: "Height of coarse stone sediment berm around inlet." },
    { key: "stoneBaseWidthMm", label: "Stone berm base width", unit: "mm", defaultValue: 610, min: 450, max: 1000, description: "Base width of stone filter berm around grate perimeter." },
  ],
  build(p, unitSystem) {
    const wInlet = reqNum(p, "inletWidthMm");
    const lInlet = reqNum(p, "inletLengthMm");
    const hStone = reqNum(p, "stoneHeightMm");
    const wStone = reqNum(p, "stoneBaseWidthMm");
    const wallT = 200;
    const depth = 760;

    const xInL = wStone + 240;
    const xInR = xInL + wInlet;
    const drawW = xInR + wStone + 240;
    const yBot = 0;
    const yGrade = depth;
    const yBermTop = yGrade + hStone;

    const geom: DetailAssemblyItemSpec[] = [
      // Surrounding soil
      { id: "soil-l", kind: "region", points: box(0, yBot, xInL - wallT, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "soil-r", kind: "region", points: box(xInR + wallT, yBot, drawW, yGrade), fill: { pattern: "earth", spacingMm: 3.2, boundary: false } },
      { id: "grade", kind: "line", points: [pt(0, yGrade), pt(drawW, yGrade)], lineStyle: { weight: "heavy" } },
      // Precast concrete inlet box walls
      { id: "inlet-wall-l", kind: "region", points: box(xInL - wallT, yBot, xInL, yGrade), fill: { pattern: "concrete", spacingMm: 2.5 }, lineStyle: { weight: "wide" } },
      { id: "inlet-wall-r", kind: "region", points: box(xInR, yBot, xInR + wallT, yGrade), fill: { pattern: "concrete", spacingMm: 2.5 }, lineStyle: { weight: "wide" } },
      // Cast-iron inlet grate bars
      { id: "grate-frame", kind: "rect", points: [pt(xInL, yGrade - 60), pt(xInR, yGrade)], lineStyle: { weight: "heavy" } },
      { id: "grate-bar-1", kind: "line", points: [pt(xInL + wInlet * 0.25, yGrade - 60), pt(xInL + wInlet * 0.25, yGrade)], lineStyle: { weight: "medium" } },
      { id: "grate-bar-2", kind: "line", points: [pt(xInL + wInlet * 0.5, yGrade - 60), pt(xInL + wInlet * 0.5, yGrade)], lineStyle: { weight: "medium" } },
      { id: "grate-bar-3", kind: "line", points: [pt(xInL + wInlet * 0.75, yGrade - 60), pt(xInL + wInlet * 0.75, yGrade)], lineStyle: { weight: "medium" } },
      // Stone sediment filter berms left & right of grate
      {
        id: "stone-l",
        kind: "region",
        points: [pt(xInL - wStone, yGrade), pt(xInL, yGrade), pt(xInL, yBermTop), pt(xInL - wStone * 0.35, yBermTop)],
        fill: { pattern: "crosshatch", spacingMm: 2.4 },
        lineStyle: { weight: "wide" },
      },
      {
        id: "stone-r",
        kind: "region",
        points: [pt(xInR, yGrade), pt(xInR + wStone, yGrade), pt(xInR + wStone * 0.35, yBermTop), pt(xInR, yBermTop)],
        fill: { pattern: "crosshatch", spacingMm: 2.4 },
        lineStyle: { weight: "wide" },
      },
      // Wire mesh & filter fabric collar along inner face of stone
      { id: "mesh-l", kind: "line", points: [pt(xInL + 8, yGrade), pt(xInL + 8, yBermTop + 30)], lineStyle: { weight: "wide", pattern: "dashed" } },
      { id: "mesh-r", kind: "line", points: [pt(xInR - 8, yGrade), pt(xInR - 8, yBermTop + 30)], lineStyle: { weight: "wide", pattern: "dashed" } },
      // Dimensions (cleanly left of berm + below inlet box)
      { id: "dim-inlet", kind: "dimension", points: [pt(xInL, yBot), pt(xInR, yBot)], dim: { kind: "aligned", offsetMm: 10 } },
      { id: "dim-berm-h", kind: "dimension", points: [pt(xInL - wStone, yGrade), pt(xInL - wStone, yBermTop)], dim: { kind: "aligned", offsetMm: -10 } },
    ];

    const callouts: CalloutEntry[] = [
      { id: "note-stone", text: `${formatCivilDetailLength(hStone, unitSystem)} HIGH X ${formatCivilDetailLength(wStone, unitSystem)} BASE WASHED COARSE STONE FILTER BERM AROUND INLET`, target: pt(xInR + wStone * 0.65, yGrade + hStone * 0.55) },
      { id: "note-mesh", text: "HARDWARE CLOTH / WIRE MESH BACKING W/ NON-WOVEN FILTER FABRIC FACING", target: pt(xInR - 8, yBermTop) },
      { id: "note-grate", text: `STORM INLET GRATE (${formatCivilDetailLength(wInlet, unitSystem)} X ${formatCivilDetailLength(lInlet, unitSystem)}); KEEP OVERFLOW RELIEF CLEAR`, target: pt(xInL + wInlet * 0.5, yGrade) },
      { id: "note-maint", text: "INSPECT AFTER RAIN EVENTS; CLEAN SEDIMENT AT 1/2 BARRIER HEIGHT; REMOVE AFTER FINAL STABILIZATION", target: pt(xInR + wallT, yGrade * 0.55) },
    ];

    return finalizeDef(this, drawW, yBot, yBermTop + 120, geom, callouts, 54);
  },
};

const CIVIL_DETAIL_TEMPLATES: readonly CivilDetailTemplate[] = [
  PAVEMENT_SECTION,
  CURB_AND_GUTTER,
  SIDEWALK_SECTION,
  DUMPSTER_PAD,
  BOLLARD,
  ADA_SIGN,
  HYDRANT_VALVE_BOX,
  UTILITY_TRENCH_BEDDING,
  SANITARY_CLEANOUT,
  ESC_SILT_FENCE,
  ESC_CONSTRUCTION_ENTRANCE,
  ESC_INLET_PROTECTION,
];

const BY_ID = new Map<string, CivilDetailTemplate>(CIVIL_DETAIL_TEMPLATES.map((t) => [t.id, t]));

/** Resolves a full `builtin:detail_assembly:civil_*` id or short `civil_*` / slug alias. */
function resolveTemplate(detailId: string): CivilDetailTemplate {
  const raw = detailId.trim();
  const direct = BY_ID.get(raw);
  if (direct) return direct;
  const prefixed = raw.startsWith("civil_")
    ? BY_ID.get(`builtin:detail_assembly:${raw}`)
    : BY_ID.get(`builtin:detail_assembly:civil_${raw}`);
  if (prefixed) return prefixed;
  const valid = CIVIL_DETAIL_TEMPLATES.map((t) => t.id).join(", ");
  throw new Error(`Unknown civil standard detail "${detailId}". Available civil details: ${valid}`);
}

/** Validates and resolves all parameters for a civil standard detail template (fail-closed). */
export function validateCivilDetailParams(
  detailId: string,
  overrides?: Readonly<Record<string, number>>,
): Record<string, number> {
  const template = resolveTemplate(detailId);
  const specByKey = new Map(template.parameters.map((s) => [s.key, s]));
  const resolved: Record<string, number> = {};
  for (const spec of template.parameters) resolved[spec.key] = spec.defaultValue;

  if (overrides !== undefined) {
    if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) {
      throw new Error(`Civil standard detail "${template.id}": parameters must be a plain object.`);
    }
    for (const [key, value] of Object.entries(overrides)) {
      const spec = specByKey.get(key);
      if (!spec) {
        const known = template.parameters.map((s) => s.key).join(", ");
        throw new Error(`Civil standard detail "${template.id}": unknown parameter "${key}". Valid parameters: ${known}`);
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Civil standard detail "${template.id}": parameter "${key}" must be a finite number (got ${String(value)}).`);
      }
      if (value <= 0) {
        throw new Error(`Civil standard detail "${template.id}": parameter "${key}" must be positive (got ${value}).`);
      }
      if (spec.integer && !Number.isInteger(value)) {
        throw new Error(`Civil standard detail "${template.id}": parameter "${key}" must be a whole number (got ${value}).`);
      }
      if (value < spec.min || value > spec.max) {
        throw new Error(
          `Civil standard detail "${template.id}": parameter "${key}" (${value} ${spec.unit}) is outside allowed range [${spec.min}, ${spec.max}].`,
        );
      }
      resolved[key] = value;
    }
  }

  const crossProblem = template.validateCross?.(resolved);
  if (crossProblem) {
    throw new Error(`Civil standard detail "${template.id}": ${crossProblem}`);
  }
  return resolved;
}

export interface CivilStandardDetailFilter {
  readonly category?: CivilDetailCategory;
  readonly search?: string;
}

/** Lists descriptors for all 12 built-in parametric civil standard detail templates. */
export function listCivilStandardDetails(filter?: CivilStandardDetailFilter): readonly CivilStandardDetailDescriptor[] {
  const wantCategory = filter?.category?.trim().toLowerCase();
  const needle = filter?.search?.trim().toLowerCase();
  return CIVIL_DETAIL_TEMPLATES.filter((t) => {
    if (wantCategory && t.category !== wantCategory) return false;
    if (needle) {
      const hay = `${t.id} ${t.name} ${t.category} ${t.description} ${t.parameters.map((p) => `${p.key} ${p.label}`).join(" ")}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  }).map(({ build: _build, validateCross: _vc, ...descriptor }) => descriptor);
}

/** Returns one civil standard detail descriptor by id, or undefined if absent. */
export function getCivilStandardDetail(detailId: string): CivilStandardDetailDescriptor | undefined {
  try {
    const { build: _build, validateCross: _vc, ...descriptor } = resolveTemplate(detailId);
    return descriptor;
  } catch {
    return undefined;
  }
}

/**
 * Generates a validated, deterministic `DetailAssemblyDef` + `DetailAssemblyItem`
 * for one parametric civil standard detail template.
 */
export function buildCivilStandardDetail(detailId: string, options: BuildCivilDetailOptions = {}): BuiltCivilDetail {
  const template = resolveTemplate(detailId);
  const unitSystem = options.unitSystem ?? DEFAULT_UNIT_SYSTEM;
  const parameters = validateCivilDetailParams(template.id, options.parameters);
  const definition = template.build(parameters, unitSystem);
  const item = buildDetailAssemblyItem({
    id: template.id,
    name: template.name,
    discipline: template.discipline,
    category: template.category,
    description: template.description,
    defaultScale: template.defaultScale,
    definition,
  });
  return {
    id: template.id,
    revision: template.revision,
    parameters,
    definition,
    item,
  };
}

/** Default-parameter `DetailAssemblyItem`s shipped in `AEC_LIBRARY.detailAssemblies`. */
export function builtinCivilDetailAssemblyItems(unitSystem: UnitSystem = DEFAULT_UNIT_SYSTEM): DetailAssemblyItem[] {
  return CIVIL_DETAIL_TEMPLATES.map((t) => buildCivilStandardDetail(t.id, { unitSystem }).item);
}
