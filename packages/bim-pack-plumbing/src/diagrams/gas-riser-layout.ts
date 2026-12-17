import { highPressureCfh, lowPressureCfh, usesHighPressure } from "@permitzip/bim-calc";
import { nominalInOf, oneLineItemsExtent, oneLineTextHeight, pipeSegmentOf, pipeSpec, specOfSize } from "@permitzip/bim-kernel";
import type { DiagramEdge, DiagramNode, OneLineItem, OneLineTextLine, RiserLevel, Vec2 } from "@permitzip/bim-kernel";
import { edgeLengthText } from "./edge-text";
import { gasNetwork, IN_WC_PER_PSI } from "../routing/pipe/gas-zones";
import {
  applyRiserCrossingBreaks,
  filterRiserLevels,
  orthogonalLeaderPoints,
  orthogonalSegments,
  rectsOverlap,
  snapHeaderPin,
  tightTextWidth,
  type RectBox,
} from "./crossing-breaks";
import { classifyPlumbingDevice, getPlumbingNodeMeta, type GasRegulatorMeta, type PlumbingDeviceKind } from "./plumbing-topology";
import type { PipeRef, PipingLayout, PipingLayoutOptions } from "./piping-layout";

/**
 * Dedicated ASPE-standard Fuel Gas Riser Diagram layout (Natural Gas & Propane):
 * - Gas Meter / Service Entry assembly (`M` circle with flanges, fuel, inlet pressure, total MBH & CFH).
 * - Service / Line / Appliance Regulators (diaphragm bowtie + domed bonnet, inlet → outlet pressure,
 *   MBH load, and `VL` / `VTO` vent indicator) kept cleanly inline on their header elevation with
 *   collision-free callouts and pressure-zone banners well clear of floor datum lines.
 * - Shut-off Valves (`SOV` horizontal/vertical bowtie), Drip Legs / Sediment Traps (`DRIP` tee +
 *   compact downward capped pocket).
 * - Appliance boxes with bold mark + MBH cleanly inside (pipes always terminate strictly at the
 *   outer border — bottom border when rising from below, top border when dropping from above —
 *   never crossing interior text), deduplicated & collision-avoided SIZE / LF / CFH callouts with
 *   90° orthogonal leaders when offset, and end caps (`CAP`).
 * - Auto-omits unused ceiling datum lines, preserves multi-floor vertical risers, and maintains full
 *   interactive `pipes` / `nodes` / `ranges` / `entries` selection and dragging.
 */

const ROW = 82;
const LEFT = 46;
const COL = 28;
const DEVICE_W = 28;
const REG_W = 42;
const TIER = 14;
const STUB = 14;
const ROOT_LEAD = 34;
const BOX_W = 22;
const BOX_H = 10;
const METER_R = 3.8;
/** Small floor-slab tolerance (6 in.) for pressurized supply piping when levelId is unavailable. */
const SUPPLY_Z_TOLERANCE_MM = 150;

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });

export function isFuelGasKind(kind: string): boolean {
  return kind === "natural_gas" || kind === "propane";
}

function bandOf(levels: readonly RiserLevel[], z: number | undefined, levelId: string | null): number {
  // Pressurized gas mains & ceiling-mounted regulators on Level 1 belong to their assigned levelId first.
  if (levelId) {
    const byId = levels.findIndex((l) => l.id === levelId);
    if (byId >= 0) return byId;
  }
  if (z === undefined) return levels.length;
  for (let i = 0; i < levels.length; i++) {
    if ((levels[i] as RiserLevel).elevationMm <= z + SUPPLY_Z_TOLERANCE_MM) return i;
  }
  return Math.max(0, levels.length - 1);
}

function parseNumber(text: string | undefined): number {
  if (!text) return 0;
  const m = text.replace(/,/g, "").match(/[\d.]+/);
  return m ? Number(m[0]) : 0;
}

function formatCfh(mbh: number, heatingValueBtuPerCf: number): string {
  if (!(mbh > 0) || !(heatingValueBtuPerCf > 0)) return "";
  const cfh = Math.round(((mbh * 1000) / heatingValueBtuPerCf) * 10) / 10;
  return `${cfh.toLocaleString("en-US")} CFH`;
}

function formatMbh(mbh: number): string {
  const r = Math.round(mbh * 100) / 100;
  return `${r.toLocaleString("en-US")} MBH`;
}

function ventCodeOf(vent: string | undefined): string {
  if (!vent) return "";
  const v = vent.toLowerCase();
  if (v === "vent_limiter" || v === "limiter" || v === "vl" || v.includes("limiter")) return "VENT";
  if (v === "vent_to_outdoors" || v === "outdoors" || v === "outdoor" || v === "vto" || v.includes("outdoor")) return "VTO";
  return "";
}

function isOpenEnd(n: DiagramNode): boolean {
  return n.name.toUpperCase() === "OPEN END";
}

function isCapOrOpen(n: DiagramNode): boolean {
  const u = n.name.toUpperCase();
  return u === "CAP" || u === "OPEN END";
}

function circlePoints(c: Vec2, r: number, steps = 16): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push(round({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r }));
  }
  return pts;
}

function teeDot(items: OneLineItem[], at: Vec2, nodeId: string): void {
  const r = 0.7;
  items.push({
    shape: "polyline",
    points: [
      round({ x: at.x - r, y: at.y - r }),
      round({ x: at.x + r, y: at.y - r }),
      round({ x: at.x + r, y: at.y + r }),
      round({ x: at.x - r, y: at.y + r }),
    ],
    closed: true,
    weight: "heavy",
    nodeId,
  });
}

function deviceHalfSpan(dk: PlumbingDeviceKind): number {
  if (dk === "gas_meter" || dk === "water_meter") return METER_R;
  if (dk === "gas_regulator" || dk === "prv") return 3.6;
  if (dk === "drip_leg") return 2.2;
  return 2.6;
}

/** Resolve regulator details from semantic metadata or fallback node lines. */
function regulatorDetails(n: DiagramNode, currentZonePressure: string): {
  readonly mark: string;
  readonly pressureLine: string;
  readonly loadLine: string;
  readonly ventCode: string;
  readonly outletZoneLabel: string;
} {
  const meta: GasRegulatorMeta | undefined = getPlumbingNodeMeta(n)?.gasRegulator;
  if (meta) {
    const inlet = meta.inletLabel ? meta.inletLabel.toUpperCase() : currentZonePressure;
    const outlet = meta.outletLabel.toUpperCase();
    const pressureLine = inlet && inlet !== outlet ? `${inlet} → ${outlet}` : outlet;
    const ventCode = ventCodeOf(meta.vent);
    const loadParts = [meta.loadMbh > 0 ? formatMbh(meta.loadMbh) : "", ventCode].filter(Boolean);
    return {
      mark: (n.lines[0]?.text ?? n.name).toUpperCase(),
      pressureLine,
      loadLine: loadParts.join(" · "),
      ventCode,
      outletZoneLabel: outlet,
    };
  }
  const line1 = (n.lines[0]?.text ?? n.name).toUpperCase();
  const line2 = (n.lines[1]?.text ?? "").toUpperCase();
  const outletMatch = line2.match(/([\d.]+\s*(?:PSI|IN\.\s*W\.C\.))/i);
  const outlet = outletMatch ? outletMatch[1]!.toUpperCase() : "";
  const ventCode = /\bVTO\b/i.test(line2) ? "VTO" : /\b(VL|VENT)\b/i.test(line2) ? "VENT" : "";
  const pressureLine = outlet && currentZonePressure && currentZonePressure !== outlet ? `${currentZonePressure} → ${outlet}` : (outlet || line2);
  const mbhMatch = line2.match(/([\d,.]+\s*MBH)/i);
  const loadLine = [mbhMatch ? mbhMatch[1]!.toUpperCase() : "", ventCode].filter(Boolean).join(" · ");
  return {
    mark: line1,
    pressureLine,
    loadLine,
    ventCode,
    outletZoneLabel: outlet || currentZonePressure,
  };
}

/** Draws an ASPE Gas Meter circle (`M`) with inlet/outlet flanges. */
function drawGasMeterSymbol(items: OneLineItem[], c: Vec2, nodeId: string, placedBoxes: RectBox[]): void {
  items.push(
    { shape: "polyline", points: circlePoints(c, METER_R), closed: true, weight: "medium", nodeId },
    { shape: "line", points: [round({ x: c.x - METER_R, y: c.y - 1.8 }), round({ x: c.x - METER_R, y: c.y + 1.8 })], weight: "heavy", nodeId },
    { shape: "line", points: [round({ x: c.x + METER_R, y: c.y - 1.8 }), round({ x: c.x + METER_R, y: c.y + 1.8 })], weight: "heavy", nodeId },
    { shape: "text", at: round({ x: c.x - 2.8, y: c.y + 1.6 }), widthMm: 5.6, lines: [{ text: "M", bold: true }], nodeId, role: "note", align: "center" },
  );
  placedBoxes.push({ minX: c.x - METER_R - 1, maxX: c.x + METER_R + 1, minY: c.y - METER_R - 1, maxY: c.y + METER_R + 1 });
}

/** Draws an ASPE Gas Pressure Regulator (bowtie + domed diaphragm bonnet + VL/VTO vent indicator) with collision-free text & zone divider. */
function drawGasRegulatorSymbol(
  items: OneLineItem[],
  s: DiagramNode,
  c: Vec2,
  vertical: boolean,
  currentZonePressure: string,
  drawZoneDivider: boolean,
  placedBoxes: RectBox[],
): string {
  const info = regulatorDetails(s, currentZonePressure);
  if (!vertical) {
    const hw = 3.6;
    const hh = 2.0;
    items.push({
      shape: "polyline",
      points: [
        round({ x: c.x - hw, y: c.y + hh }),
        round({ x: c.x - hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y + hh }),
        round({ x: c.x + hw, y: c.y - hh }),
      ],
      closed: true,
      weight: "medium",
      nodeId: s.id,
    });
    const stemTop = c.y + 3.6;
    const domeR = 2.4;
    items.push(
      { shape: "line", points: [round({ x: c.x, y: c.y }), round({ x: c.x, y: stemTop })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x - domeR, y: stemTop }), round({ x: c.x + domeR, y: stemTop })], weight: "medium", nodeId: s.id },
      {
        shape: "polyline",
        points: [
          round({ x: c.x - domeR, y: stemTop }),
          round({ x: c.x - domeR * 0.7, y: stemTop + domeR * 0.75 }),
          round({ x: c.x, y: stemTop + domeR }),
          round({ x: c.x + domeR * 0.7, y: stemTop + domeR * 0.75 }),
          round({ x: c.x + domeR, y: stemTop }),
        ],
        weight: "medium",
        nodeId: s.id,
      },
    );
    if (info.ventCode === "VTO") {
      items.push(
        { shape: "line", points: [round({ x: c.x, y: stemTop + domeR }), round({ x: c.x, y: stemTop + domeR + 4.8 })], weight: "thin", dashed: true, nodeId: s.id },
        { shape: "text", at: round({ x: c.x + 1.2, y: stemTop + domeR + 4.6 }), widthMm: 10, lines: [{ text: "VTO", bold: true }], nodeId: s.id, role: "note" },
      );
    } else if (info.ventCode === "VENT") {
      items.push(
        { shape: "line", points: [round({ x: c.x - 1.1, y: stemTop + domeR + 0.8 }), round({ x: c.x + 1.1, y: stemTop + domeR + 0.8 })], weight: "medium", nodeId: s.id },
        { shape: "text", at: round({ x: c.x + 2.0, y: stemTop + domeR + 3.2 }), widthMm: 14, lines: [{ text: "VENT", bold: true }], nodeId: s.id, role: "note" },
      );
    }
    // Label cleanly below the horizontal regulator (tight width, NEVER crossed by pipes or zone divider!)
    const lblLines: OneLineTextLine[] = [
      { text: info.mark, bold: true },
      ...(info.pressureLine ? [{ text: info.pressureLine }] : []),
      ...(info.loadLine ? [{ text: info.loadLine }] : []),
    ];
    const lblW = tightTextWidth(
      lblLines.map((l) => l.text),
      18,
      36,
    );
    const lblH = oneLineTextHeight(lblLines, lblW);
    const lblTopY = c.y - hh - 2.4;
    items.push({
      shape: "text",
      at: round({ x: c.x - lblW / 2, y: lblTopY }),
      widthMm: lblW,
      lines: lblLines,
      nodeId: s.id,
      role: "equipment",
      align: "center",
    });
    void drawZoneDivider;
    placedBoxes.push(
      { minX: c.x - hw - 1, maxX: c.x + hw + 4, minY: c.y - hh - 1, maxY: stemTop + domeR + (info.ventCode === "VTO" ? 5.5 : 3.0) },
      { minX: c.x - lblW / 2 - 1, maxX: c.x + lblW / 2 + 1, minY: lblTopY - lblH - 1, maxY: lblTopY + 1 },
    );
  } else {
    // Vertical appliance regulator on a drop
    const hw = 2.0;
    const hh = 3.2;
    items.push({
      shape: "polyline",
      points: [
        round({ x: c.x - hw, y: c.y + hh }),
        round({ x: c.x + hw, y: c.y + hh }),
        round({ x: c.x - hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y - hh }),
      ],
      closed: true,
      weight: "medium",
      nodeId: s.id,
    });
    const stemX = c.x - 3.6;
    const domeR = 2.0;
    items.push(
      { shape: "line", points: [round({ x: c.x, y: c.y }), round({ x: stemX, y: c.y })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: stemX, y: c.y - domeR }), round({ x: stemX, y: c.y + domeR })], weight: "medium", nodeId: s.id },
      {
        shape: "polyline",
        points: [
          round({ x: stemX, y: c.y - domeR }),
          round({ x: stemX - domeR * 0.75, y: c.y - domeR * 0.65 }),
          round({ x: stemX - domeR, y: c.y }),
          round({ x: stemX - domeR * 0.75, y: c.y + domeR * 0.65 }),
          round({ x: stemX, y: c.y + domeR }),
        ],
        weight: "medium",
        nodeId: s.id,
      },
    );
    if (info.ventCode === "VTO") {
      items.push({ shape: "line", points: [round({ x: stemX - domeR, y: c.y }), round({ x: stemX - domeR - 3.5, y: c.y + 3.5 })], weight: "thin", dashed: true, nodeId: s.id });
    }
    const lblLines: OneLineTextLine[] = [
      { text: info.mark, bold: true },
      ...(info.pressureLine ? [{ text: info.pressureLine }] : []),
      ...(info.loadLine ? [{ text: info.loadLine }] : []),
    ];
    const lblW = tightTextWidth(
      lblLines.map((l) => l.text),
      18,
      38,
    );
    const h = oneLineTextHeight(lblLines, lblW);
    const estLines = lblLines.reduce((acc, l) => acc + Math.max(1, Math.ceil(l.text.length / Math.max(6, Math.floor(lblW / 2.2)))), 0);
    const renderedH = Math.max(h, estLines * 4.35 + 4.0);
    const lblX = c.x + hw + 2.0;
    const lblTopY = c.y + renderedH * 0.65;
    items.push({
      shape: "text",
      at: round({ x: lblX, y: lblTopY }),
      widthMm: lblW,
      lines: lblLines,
      nodeId: s.id,
      role: "equipment",
    });
    placedBoxes.push(
      { minX: stemX - domeR - 2, maxX: c.x + hw + 1, minY: c.y - hh - 1, maxY: c.y + hh + 1 },
      { minX: lblX - 0.8, maxX: lblX + lblW + 1.0, minY: lblTopY - renderedH - 1.2, maxY: lblTopY + 1.0 },
    );
  }
  return info.outletZoneLabel;
}

/** Draws an ASPE Shut-off Valve bowtie (`SOV`). */
function drawGasShutoffSymbol(items: OneLineItem[], s: DiagramNode, c: Vec2, vertical: boolean, placedBoxes: RectBox[]): void {
  if (!vertical) {
    const hw = 2.6;
    const hh = 1.8;
    items.push({
      shape: "polyline",
      points: [
        round({ x: c.x - hw, y: c.y + hh }),
        round({ x: c.x - hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y + hh }),
        round({ x: c.x + hw, y: c.y - hh }),
      ],
      closed: true,
      weight: "medium",
      nodeId: s.id,
    });
    items.push({
      shape: "text",
      at: round({ x: c.x - 5.5, y: c.y - hh - 1.4 }),
      widthMm: 11,
      lines: [{ text: "SOV", bold: true }],
      nodeId: s.id,
      role: "note",
      align: "center",
    });
    placedBoxes.push({ minX: c.x - 5.5, maxX: c.x + 5.5, minY: c.y - hh - 4.8, maxY: c.y + hh + 1 });
  } else {
    const hw = 1.8;
    const hh = 2.6;
    items.push({
      shape: "polyline",
      points: [
        round({ x: c.x - hw, y: c.y + hh }),
        round({ x: c.x + hw, y: c.y + hh }),
        round({ x: c.x - hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y - hh }),
      ],
      closed: true,
      weight: "medium",
      nodeId: s.id,
    });
    items.push({
      shape: "text",
      at: round({ x: c.x - hw - 10.5, y: c.y + 1.5 }),
      widthMm: 9.5,
      lines: [{ text: "SOV", bold: true }],
      nodeId: s.id,
      role: "note",
      align: "center",
    });
    placedBoxes.push({ minX: c.x - hw - 11, maxX: c.x + hw + 1, minY: c.y - hh - 1, maxY: c.y + hh + 1 });
  }
}

/** Draws an ASPE Drip Leg / Sediment Trap (`DRIP`) tee + compact DOWNWARD capped pocket (never pointing upward!). */
function drawGasDripLegSymbol(items: OneLineItem[], s: DiagramNode, c: Vec2, vertical: boolean, placedBoxes: RectBox[], endOfRun = false): void {
  if (!vertical) {
    items.push(
      { shape: "line", points: [round({ x: c.x - 2.2, y: c.y }), round({ x: endOfRun ? c.x : c.x + 2.2, y: c.y })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x, y: c.y }), round({ x: c.x, y: c.y - 4.4 })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x - 1.8, y: c.y - 4.4 }), round({ x: c.x + 1.8, y: c.y - 4.4 })], weight: "heavy", nodeId: s.id },
      { shape: "text", at: round({ x: c.x - 6, y: c.y - 6.0 }), widthMm: 12, lines: [{ text: "DRIP", bold: true }], nodeId: s.id, role: "note", align: "center" },
    );
    placedBoxes.push({ minX: c.x - 6, maxX: c.x + 6, minY: c.y - 9.8, maxY: c.y + 1.5 });
  } else {
    // Compact downward sediment pocket teeing cleanly off the left of a vertical drop (capped at bottom)
    items.push(
      { shape: "line", points: [round({ x: c.x, y: c.y + 2.2 }), round({ x: c.x, y: c.y - 2.2 })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x, y: c.y }), round({ x: c.x - 2.6, y: c.y })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x - 2.6, y: c.y }), round({ x: c.x - 2.6, y: c.y - 3.4 })], weight: "medium", nodeId: s.id },
      { shape: "line", points: [round({ x: c.x - 4.2, y: c.y - 3.4 }), round({ x: c.x - 1.0, y: c.y - 3.4 })], weight: "heavy", nodeId: s.id },
      { shape: "text", at: round({ x: c.x - 16.5, y: c.y + 0.4 }), widthMm: 11.5, lines: [{ text: "DRIP", bold: true }], nodeId: s.id, role: "note", align: "center" },
    );
    placedBoxes.push({ minX: c.x - 17.0, maxX: c.x + 1.5, minY: c.y - 4.2, maxY: c.y + 2.6 });
  }
}

export function layoutGasRiser(roots: readonly DiagramNode[], levels: readonly RiserLevel[], opts: PipingLayoutOptions = {}): PipingLayout {
  const effectiveLevels = filterRiserLevels(levels, roots);
  const items: OneLineItem[] = [];
  const pipes: Record<string, PipeRef> = {};
  const ranges: Record<string, readonly [number, number]> = {};
  const entries: Record<string, Vec2> = {};
  const nodes: Array<{ id: string; kind: DiagramNode["kind"]; name: string; center: Vec2; depth: number }> = [];
  const placedBoxes: RectBox[] = [];
  let usedUnknown = false;
  let pieceNo = 0;

  const band = (n: DiagramNode): number => {
    const b = bandOf(effectiveLevels, n.at?.z, n.levelId);
    if (b >= effectiveLevels.length) usedUnknown = true;
    return b;
  };
  const floorY = (b: number) => -(b + 1) * ROW;
  const topY = (b: number) => -b * ROW;
  const tierY = (b: number, depth: number) => Math.max(floorY(b) + 34, floorY(b) + 52 - depth * TIER);
  const fixtureY = (b: number) => floorY(b) + 8;

  const datumYs = effectiveLevels.map((_, i) => floorY(i));
  const hitsDatumLine = (box: RectBox, margin = 3.5): boolean => datumYs.some((dy) => box.minY < dy + margin && box.maxY > dy - margin);

  // Measure subtree widths bottom-up (preserving tree order strictly left-to-right).
  const widthOf = new Map<DiagramNode, number>();
  const upStack = new Map<DiagramNode, boolean>();

  const isDrop = (kids: readonly DiagramNode[], b: number): boolean => {
    const visible = kids.filter((k) => !(k.role === "device" && k.lines.length === 0));
    const last = visible[visible.length - 1];
    return (
      visible.length >= 2 &&
      last?.role === "terminal" &&
      last.children.length === 0 &&
      !isCapOrOpen(last) &&
      visible.slice(0, -1).every((k) => k.role === "device") &&
      visible.every((k) => band(k) === b)
    );
  };

  const col = opts.compact ? 20 : COL;
  const deviceW = opts.compact ? 20 : DEVICE_W;
  const regW = opts.compact ? 30 : REG_W;
  const rootLead = opts.compact ? 24 : ROOT_LEAD;

  const measure = (stations: readonly DiagramNode[], startBand: number, lead = 0): number => {
    let x = 0;
    let max = 0;
    let prev: DiagramNode | null = null;
    let prevBand = startBand;
    for (const s of stations) {
      if ((s.role === "device" && s.lines.length === 0) || (s.role === "terminal" && isOpenEnd(s))) {
        widthOf.set(s, 0);
        upStack.set(s, false);
        continue;
      }
      const b = band(s);
      const stacked = b !== prevBand;
      if (!stacked) x += prev ? (widthOf.get(prev) ?? col) : lead;
      else if (s.role === "terminal" && !isCapOrOpen(s)) x += prev ? Math.max(STUB + 8, widthOf.get(prev) ?? col) : lead;
      let base: number;
      if (s.role === "branch") {
        if (isDrop(s.children, b)) {
          const hasReg = s.children.some((k) => k.role === "device" && classifyPlumbingDevice(k) === "gas_regulator");
          base = hasReg ? (opts.compact ? 46 : 62) : col;
        } else {
          base = Math.max(col, measure(s.children, b));
        }
      } else if (s.role === "device") {
        const dk = classifyPlumbingDevice(s);
        base = dk === "gas_regulator" || dk === "prv" ? regW : deviceW;
      } else if (isCapOrOpen(s)) {
        base = opts.compact ? 10 : 14;
      } else {
        base = s.children.length > 0 ? Math.max(col, measure(s.children, b, opts.compact ? 12 : 16)) : col;
      }
      const w = base + (stacked && s.role !== "device" && s.role !== "terminal" ? STUB : 0);
      widthOf.set(s, w);
      upStack.set(s, stacked);
      max = Math.max(max, x + w);
      prev = s;
      prevBand = b;
    }
    return max;
  };

  let originX = LEFT + 8;
  const legendFuels = new Set<string>();
  let anyRegulator = false;

  const pins = opts.pins;
  const pinOf = (n: DiagramNode, snapToHeader = false): Vec2 => {
    const p = pins?.[n.id] ?? (n.elementId ? pins?.[n.elementId] : undefined);
    if (!p) return { x: 0, y: 0 };
    const raw = { x: p.dx, y: p.dy };
    return snapToHeader ? snapHeaderPin(raw, 3.0) : raw;
  };
  const isPinned = (n: DiagramNode): boolean => {
    const p = pinOf(n);
    return Math.abs(p.x) > 0.01 || Math.abs(p.y) > 0.01;
  };

  for (const root of roots) {
    const kind = root.service;
    const labels = opts.labels ?? ["size", "load", "length"];
    const showSize = labels.includes("size");
    const showLoad = labels.includes("load");
    const showLength = labels.includes("length");
    const showCapacity = opts.showCapacity === true;

    const sourceMeta = getPlumbingNodeMeta(root)?.gasSource;
    const rootText = root.lines.map((l) => l.text).join(" ");
    const isPropane = sourceMeta ? sourceMeta.fuel === "propane" : kind === "propane" || /\bpropane\b|\blp\b/i.test(rootText);
    const heatingValue = sourceMeta?.heatingValueBtuPerCf ?? (isPropane ? 2516 : 1000);
    legendFuels.add(isPropane ? "PROPANE (LP)" : "NATURAL GAS (NG)");

    // Build per-segment IFGC capacity map (CFH) when showCapacity is enabled
    const segCapacityCfh = new Map<string, number>();
    if (showCapacity && opts.elements) {
      const els = opts.elements;
      for (const el of Object.values(els)) {
        if (el.kind !== "mep_system" || (el.systemKind !== "natural_gas" && el.systemKind !== "propane")) continue;
        const net = gasNetwork({ elements: els }, el.id);
        if (!net) continue;
        for (const z of net.zones) {
          const inletPsi = z.inletInWc / IN_WC_PER_PSI;
          const dropPsi = z.allowableDropInWc / IN_WC_PER_PSI;
          const highP = usesHighPressure({ value: inletPsi, unit: "psi", lessThan: false });
          const lenFt = Math.max(10, Math.ceil(z.longestFt / 10) * 10);
          for (const zs of z.segments) {
            if (!zs.elementId) continue;
            const segEl = pipeSegmentOf(els, zs.elementId);
            if (!segEl || segEl.size.shape !== "pipe") continue;
            const spec = specOfSize(segEl.size) ?? pipeSpec("black_steel", "sch40");
            const nom = nominalInOf(segEl.size);
            const sz = spec?.sizes.find((row) => Math.abs(row.nominalIn - nom) < 0.02);
            if (!sz) continue;
            const idIn = sz.idMm / 25.4;
            const cap = Math.max(
              0,
              Math.floor(
                highP
                  ? highPressureCfh(idIn, lenFt, inletPsi, Math.max(0, inletPsi - dropPsi), net.gas)
                  : lowPressureCfh(idIn, lenFt, z.allowableDropInWc, net.gas),
              ),
            );
            if (cap > 0) segCapacityCfh.set(zs.elementId, cap);
          }
        }
      }
    }

    const fallbackCapCfh = (edge: DiagramEdge, zonePressure: string): number | null => {
      for (const id of edge.elementIds ?? (edge.linkId ? [edge.linkId] : [])) {
        const cap = segCapacityCfh.get(id);
        if (cap && cap > 0) return cap;
      }
      if (!edge.label) return null;
      const clean = edge.label.replace(/½/g, ".5").replace(/¼/g, ".25").replace(/¾/g, ".75").replace(/["″]/g, "").trim();
      const nom = Number.parseFloat(clean);
      if (!(nom > 0)) return null;
      const spec = pipeSpec("black_steel", "sch40");
      const sz = spec?.sizes.find((row) => Math.abs(row.nominalIn - nom) < 0.05);
      if (!sz) return null;
      const lenFt = Math.max(10, edge.lengthFt ?? 50);
      const isPsi = /PSI/i.test(zonePressure);
      const pVal = parseNumber(zonePressure) || (isPsi ? 2 : 7);
      const gasType = isPropane ? "propane" : "natural";
      const cap = isPsi
        ? highPressureCfh(sz.idMm / 25.4, lenFt, pVal, Math.max(0.5, pVal / 2), gasType)
        : lowPressureCfh(sz.idMm / 25.4, lenFt, 0.5, gasType);
      return cap > 0 ? Math.floor(cap) : null;
    };

    const parsedInletMatch = rootText.match(/([\d.]+\s*(?:PSI|IN\.\s*W\.C\.))/i);
    const initialZonePressure = (sourceMeta?.inletLabel ?? parsedInletMatch?.[1] ?? "7 in. w.c.").toUpperCase();

    const rb = band(root);
    const width = Math.max(col, measure(root.children, rb, rootLead)) + col;

    const placedCalloutKeys = new Map<string, Vec2[]>();

    const pipeLine = (ownerId: string, ownerName: string, edge: DiagramEdge | undefined, a: Vec2, b: Vec2): { pa: Vec2; pb: Vec2; nodeId: string } | null => {
      const pa = round(a);
      const pb = round(b);
      if (Math.abs(pa.x - pb.x) < 0.01 && Math.abs(pa.y - pb.y) < 0.01) return null;
      const id = `pipe:${ownerId}:${pieceNo++}`;
      const ids = edge?.elementIds ?? (edge?.linkId ? [edge.linkId] : []);
      if (ids[0]) {
        pipes[id] = {
          elementId: ids[0],
          elementIds: ids,
          name: `${edge?.label ? `${edge.label} ` : ""}gas pipe${ownerName && ownerName !== "OPEN END" ? ` to ${ownerName}` : ""}`,
        };
      }
      items.push({ shape: "line", points: [pa, pb], weight: "medium", nodeId: id });
      return { pa, pb, nodeId: id };
    };

    const pipeOrtho = (
      ownerId: string,
      ownerName: string,
      edge: DiagramEdge | undefined,
      a: Vec2,
      b: Vec2,
      mode: "z_horiz" | "z_vert" | "l_hv" | "l_vh" = "z_horiz",
    ): { pa: Vec2; pb: Vec2; nodeId: string } | null => {
      const segs = orthogonalSegments(a, b, mode);
      let longest: { pa: Vec2; pb: Vec2; nodeId: string } | null = null;
      let bestLen = -1;
      for (const [sa, sb] of segs) {
        const drawn = pipeLine(ownerId, ownerName, edge, sa, sb);
        if (!drawn) continue;
        const len = Math.hypot(drawn.pb.x - drawn.pa.x, drawn.pb.y - drawn.pa.y);
        if (len > bestLen) {
          bestLen = len;
          longest = drawn;
        }
      }
      return longest;
    };

    const callout = (ownerId: string, edge: DiagramEdge | undefined, seg: { pa: Vec2; pb: Vec2; nodeId?: string } | null, extraMbh?: number, zonePressureForCap?: string) => {
      if (!seg || !edge) return;
      const out: string[] = [];
      if (showSize && edge.label) out.push(edge.label);
      if (showLength && edge.lengthFt) out.push(edgeLengthText(edge, opts.units));
      if (showLoad || showCapacity) {
        const mbh = parseNumber(edge.load) || (extraMbh ?? 0);
        const cfhNum = mbh > 0 && heatingValue > 0 ? Math.round(((mbh * 1000) / heatingValue) * 10) / 10 : 0;
        const cap = showCapacity ? fallbackCapCfh(edge, zonePressureForCap ?? initialZonePressure) : null;
        if (showCapacity && cfhNum > 0 && cap !== null) {
          out.push(`${cfhNum.toLocaleString("en-US")} / ${cap.toLocaleString("en-US")} CFH`);
        } else if (showLoad) {
          const cfh = formatCfh(mbh, heatingValue);
          if (cfh) out.push(cfh);
        }
      }
      if (out.length === 0) return;

      const mid: Vec2 = { x: (seg.pa.x + seg.pb.x) / 2, y: (seg.pa.y + seg.pb.y) / 2 };
      const key = out.join("|");
      const prevPts = placedCalloutKeys.get(key) ?? [];
      // Deduplicate identical callouts stacked closely on adjacent pieces of the same run
      if (prevPts.some((p) => Math.hypot(p.x - mid.x, p.y - mid.y) < 12)) return;

      const lines: OneLineTextLine[] = out.map((text) => ({ text }));
      const vertical = Math.abs(seg.pa.x - seg.pb.x) < 0.05;
      const w = tightTextWidth(out, 11, 26);
      const h = oneLineTextHeight(lines, w);
      const baseId = seg.nodeId ?? `pipe:${ownerId}`;
      const id = `${baseId}:lbl:${pieceNo++}`;

      const candidates: Array<{ readonly at: Vec2; readonly needsLeader: boolean }> = [];
      if (vertical) {
        const yMid = mid.y + h / 2;
        const yHi = Math.max(seg.pa.y, seg.pb.y) - 3;
        const yLo = Math.min(seg.pa.y, seg.pb.y) + h + 3;
        candidates.push(
          { at: { x: seg.pa.x + 1.8, y: yMid }, needsLeader: false },
          { at: { x: seg.pa.x - w - 1.8, y: yMid }, needsLeader: false },
          { at: { x: seg.pa.x - w - 2.2, y: yLo }, needsLeader: false },
          { at: { x: seg.pa.x - w - 8.2, y: yMid }, needsLeader: false },
          { at: { x: seg.pa.x + 1.8, y: yLo }, needsLeader: false },
          { at: { x: seg.pa.x + 1.8, y: yHi }, needsLeader: false },
          { at: { x: seg.pa.x - w - 2.2, y: yHi }, needsLeader: false },
          { at: { x: seg.pa.x + 6.0, y: yMid + 5 }, needsLeader: true },
          { at: { x: seg.pa.x - w - 6.0, y: yMid + 5 }, needsLeader: true },
        );
      } else {
        const xCentered = mid.x - w / 2;
        const xLeft = Math.min(seg.pa.x, seg.pb.x) + 1.0;
        const xRight = Math.max(seg.pa.x, seg.pb.x) - w - 1.0;
        candidates.push(
          { at: { x: xCentered, y: seg.pa.y + h + 1.4 }, needsLeader: false },
          { at: { x: xLeft, y: seg.pa.y + h + 1.4 }, needsLeader: false },
          { at: { x: xRight, y: seg.pa.y + h + 1.4 }, needsLeader: false },
          { at: { x: xCentered - 5, y: seg.pa.y + h + 1.4 }, needsLeader: false },
          { at: { x: xCentered + 5, y: seg.pa.y + h + 1.4 }, needsLeader: false },
          { at: { x: xCentered, y: seg.pa.y - 2.0 }, needsLeader: false },
          { at: { x: xLeft, y: seg.pa.y - 2.0 }, needsLeader: false },
          { at: { x: xCentered, y: seg.pa.y + h + 6.0 }, needsLeader: true },
        );
      }

      let chosen = candidates[0]!;
      let chosenBox: RectBox = {
        minX: chosen.at.x,
        maxX: chosen.at.x + w,
        minY: chosen.at.y - h,
        maxY: chosen.at.y,
      };
      for (const cand of candidates) {
        const box: RectBox = { minX: cand.at.x, maxX: cand.at.x + w, minY: cand.at.y - h, maxY: cand.at.y };
        const bad = hitsDatumLine(box, 2.5) || placedBoxes.some((b) => rectsOverlap(box, b, 0.8));
        if (!bad) {
          chosen = cand;
          chosenBox = box;
          break;
        }
      }

      items.push({ shape: "text", at: round(chosen.at), widthMm: w, lines, nodeId: id, role: "device" });
      if (chosen.needsLeader) {
        const lPts = orthogonalLeaderPoints(
          { minX: chosenBox.minX, maxX: chosenBox.maxX, midY: (chosenBox.minY + chosenBox.maxY) / 2 },
          mid,
          placedBoxes,
        );
        if (lPts.length >= 2) {
          items.push({ shape: "polyline", points: lPts, weight: "thin", endDot: true, nodeId: `${baseId}:ldr:${pieceNo++}` });
        }
      }
      placedBoxes.push(chosenBox);
      prevPts.push(mid);
      placedCalloutKeys.set(key, prevPts);
    };

    const zoneBanner = (zonePressure: string, x: number, bandIdx: number, nodeId: string) => {
      if (!zonePressure) return;
      const text = `${zonePressure} ZONE`;
      const w = tightTextWidth([text], 20, 36);
      const h = oneLineTextHeight([{ text, bold: true }], w);
      // Place cleanly in the upper open margin of the floor band: >= 8 mm below the datum line above and well above the gas header!
      const yTop = topY(bandIdx) - 8.0;
      let bx = x;
      let box: RectBox = { minX: bx, maxX: bx + w, minY: yTop - h, maxY: yTop };
      for (let shiftAttempt = 0; shiftAttempt < 4; shiftAttempt++) {
        if (!placedBoxes.some((b) => rectsOverlap(box, b, 1.0)) && !hitsDatumLine(box, 6.0)) break;
        bx += w + 4;
        box = { minX: bx, maxX: bx + w, minY: yTop - h, maxY: yTop };
      }
      items.push({
        shape: "text",
        at: round({ x: bx, y: yTop }),
        widthMm: w,
        lines: [{ text, bold: true }],
        nodeId: `zone:${nodeId}:${pieceNo++}`,
        role: "note",
      });
      placedBoxes.push(box);
    };

    const drawAppliance = (s: DiagramNode, from: Vec2, b: number, edge: DiagramEdge | null, depth: number, zonePressure: string) => {
      if (isCapOrOpen(s)) {
        if (s.name.toUpperCase() === "CAP") {
          items.push(
            { shape: "line", points: [round({ x: from.x, y: from.y - 2.2 }), round({ x: from.x, y: from.y + 2.2 })], weight: "heavy", nodeId: s.id },
            { shape: "text", at: round({ x: from.x + 2.2, y: from.y + 1.6 }), widthMm: 12, lines: [{ text: "CAP", bold: true }], nodeId: s.id, role: "note" },
          );
          nodes.push({ id: s.id, kind: s.kind, name: s.name, center: round(from), depth: 0 });
        }
        return;
      }
      const p = pinOf(s);
      const fy0 = fixtureY(b);
      const ax = from.x + p.x;
      const fy = fy0 + p.y;
      const topBoxY = fy + BOX_H;

      // Register appliance box FIRST so pipe callout collision avoidance keeps text cleanly outside the box!
      placedBoxes.push({ minX: ax - BOX_W / 2 - 1, maxX: ax + BOX_W / 2 + 1, minY: fy - 1, maxY: topBoxY + 1 });

      // Terminate strictly at the outer border facing the incoming pipe — NEVER enter or cross the appliance box interior!
      let entryPt: Vec2;
      if (from.y < fy - 0.1) {
        // Pipe rising from a lower floor (e.g. RTU-1 on Level 2 / Roof): terminate cleanly at the BOTTOM border!
        entryPt = { x: ax, y: fy };
      } else if (from.y > topBoxY + 0.1) {
        // Pipe dropping from an overhead header (e.g. WH-2 on Level 1): terminate cleanly at the TOP border!
        entryPt = { x: ax, y: topBoxY };
      } else {
        entryPt = { x: from.x <= ax ? ax - BOX_W / 2 : ax + BOX_W / 2, y: fy + BOX_H / 2 };
      }
      const seg = pipeOrtho(s.id, s.name, s.feed, from, entryPt, "l_hv");
      const appMbh = parseNumber(s.lines[1]?.text);
      if (edge) callout(s.id, edge, seg, appMbh, zonePressure);

      // Appliance box with bold mark + MBH cleanly inside
      items.push({
        shape: "polyline",
        points: [
          round({ x: ax - BOX_W / 2, y: fy }),
          round({ x: ax + BOX_W / 2, y: fy }),
          round({ x: ax + BOX_W / 2, y: topBoxY }),
          round({ x: ax - BOX_W / 2, y: topBoxY }),
        ],
        closed: true,
        weight: "medium",
        nodeId: s.id,
      });
      const boxLines = s.lines.slice(0, 2);
      const textH = oneLineTextHeight(boxLines, BOX_W - 1.2);
      items.push({
        shape: "text",
        at: round({ x: ax - (BOX_W - 1.2) / 2, y: fy + (BOX_H + textH) / 2 - 0.5 }),
        widthMm: BOX_W - 1.2,
        lines: boxLines,
        nodeId: s.id,
        role: "equipment",
        align: "center",
      });
      nodes.push({ id: s.id, kind: s.kind, name: s.name, center: round({ x: from.x, y: fy0 + BOX_H / 2 }), depth: 0 });

      if (s.children.length > 0) {
        drawLine(s.children, { x: ax + BOX_W / 2, y: fy + BOX_H / 2 }, b, depth + 1, 14, zonePressure, false);
      }
    };

    const drawDevice = (s: DiagramNode, c: Vec2, baseCenter: Vec2, vertical: boolean, zonePressure: string, isMainLine: boolean): string => {
      const dk = classifyPlumbingDevice(s);
      let nextZone = zonePressure;
      if (dk === "gas_meter" || dk === "water_meter") {
        drawGasMeterSymbol(items, c, s.id, placedBoxes);
        if (s.lines.length > 0) {
          const w = tightTextWidth(
            s.lines.slice(0, 2).map((l) => l.text),
            12,
            24,
          );
          items.push({
            shape: "text",
            at: round({ x: c.x - w / 2, y: c.y - METER_R - 1.4 }),
            widthMm: w,
            lines: s.lines.slice(0, 2),
            nodeId: s.id,
            role: "note",
            align: "center",
          });
        }
      } else if (dk === "gas_regulator" || dk === "prv") {
        anyRegulator = true;
        nextZone = drawGasRegulatorSymbol(items, s, c, vertical, zonePressure, isMainLine && !vertical, placedBoxes);
      } else if (dk === "drip_leg") {
        drawGasDripLegSymbol(items, s, c, vertical, placedBoxes);
      } else {
        drawGasShutoffSymbol(items, s, c, vertical, placedBoxes);
      }
      nodes.push({ id: s.id, kind: s.kind, name: s.name, center: round(baseCenter), depth: 0 });
      return nextZone;
    };

    const drawDrop = (kids: readonly DiagramNode[], from: Vec2, b: number, zonePressure: string) => {
      const visible = kids.filter((k) => !(k.role === "device" && k.lines.length === 0));
      const end = visible[visible.length - 1] as DiagramNode;
      const fy = fixtureY(b);
      const bottom = fy + BOX_H;
      const devices = visible.slice(0, -1);
      const totalFt = kids.reduce((sum, k) => sum + (k.feed?.lengthFt ?? 0), 0);
      const firstEdge = kids.find((k) => k.feed?.label)?.feed ?? end.feed;
      const combinedIds = kids.flatMap((k) => k.feed?.elementIds ?? (k.feed?.linkId ? [k.feed.linkId] : []));
      const dropEdge: DiagramEdge | undefined = firstEdge
        ? { ...firstEdge, lengthFt: totalFt > 0 ? totalFt : firstEdge.lengthFt, elementIds: combinedIds.length > 0 ? combinedIds : firstEdge.elementIds }
        : undefined;
      const appMbh = parseNumber(end.lines[1]?.text);

      // Position devices neatly down the drop (single DRIP sits compactly near bottom right above appliance!)
      const deviceYs: number[] = [];
      if (devices.length === 1 && classifyPlumbingDevice(devices[0]!) === "drip_leg") {
        deviceYs.push(Math.min(from.y - 10, bottom + 7.5));
      } else {
        const step = (bottom - from.y) / (devices.length + 1);
        for (let i = 0; i < devices.length; i++) deviceYs.push(from.y + step * (i + 1));
      }

      let curPt: Vec2 = { x: from.x, y: from.y };
      let curZone = zonePressure;
      let labelledDrop = false;
      devices.forEach((d, i) => {
        const dy0 = deviceYs[i]!;
        const dPin = pinOf(d);
        const dx = from.x + dPin.x;
        const dy = dy0 + dPin.y;
        const dk = classifyPlumbingDevice(d);
        const span = dk === "gas_regulator" || dk === "prv" ? 3.2 : dk === "drip_leg" ? 2.2 : 2.6;
        const t0 = items.length;
        entries[d.id] = round(curPt);
        const seg = pipeOrtho(d.id, d.name, d.feed ?? dropEdge, curPt, { x: dx, y: dy + span }, "z_vert");
        if (!labelledDrop && dk !== "gas_regulator") {
          callout(d.id, dropEdge, seg, appMbh);
          labelledDrop = true;
        }
        curZone = drawDevice(d, { x: dx, y: dy }, { x: from.x, y: dy0 }, true, curZone, false);
        if (!isPinned(d)) ranges[d.id] = [t0, items.length];
        curPt = { x: dx, y: dy - span };
      });

      const t0 = items.length;
      entries[end.id] = round(curPt);
      drawAppliance(end, curPt, b, labelledDrop ? null : (dropEdge ?? null), 0, curZone);
      if (!isPinned(end)) ranges[end.id] = [t0, items.length];
    };

    const drawLine = (stations: readonly DiagramNode[], start: Vec2, startBand: number, depth: number, lead = 0, startZone: string, showInitialBanner = false) => {
      let cur = start;
      let baseCurX = start.x;
      let curTierY = start.y;
      let prev: DiagramNode | null = null;
      let zonePressure = startZone;
      let absorbedIds: DiagramEdge["elementIds"] = undefined;
      let absorbedLenFt = 0;
      let absorbedEdge: DiagramEdge | undefined = undefined;
      let pendingRiserDrip: { readonly node: DiagramNode; readonly edge: DiagramEdge | undefined } | null = null;

      if (showInitialBanner && depth === 0 && stations.length > 0) {
        zoneBanner(zonePressure, start.x + 2, startBand, root.id);
      }

      const nextVisibleAfter = (idx: number): DiagramNode | undefined => {
        for (let j = idx + 1; j < stations.length; j++) {
          const cand = stations[j]!;
          if (cand.role === "terminal" && isOpenEnd(cand)) continue;
          if (cand.role === "device" && cand.lines.length === 0) continue;
          return cand;
        }
        return undefined;
      };

      const subtreeMbh = (node: DiagramNode): number => {
        if (node.role === "terminal" && !isCapOrOpen(node)) {
          return parseNumber(node.lines[1]?.text ?? node.lines.find((l) => /MBH/i.test(l.text))?.text);
        }
        return node.children.reduce((sum, c) => sum + subtreeMbh(c), 0);
      };

      for (let si = 0; si < stations.length; si++) {
        const s = stations[si]!;
        // Skip upstream street OPEN END stubs under a meter root (never draw phantom forward dead-end pipes!)
        if (s.role === "terminal" && isOpenEnd(s)) {
          continue;
        }
        // Absorb anonymous reducer/transition nodes seamlessly without drawing mystery diamonds
        if (s.role === "device" && s.lines.length === 0) {
          const ids = s.feed?.elementIds ?? (s.feed?.linkId ? [s.feed.linkId] : []);
          absorbedIds = [...(absorbedIds ?? []), ...ids];
          absorbedLenFt += s.feed?.lengthFt ?? 0;
          if (s.feed?.label) absorbedEdge = s.feed;
          continue;
        }
        const baseFeed = s.feed?.label ? s.feed : (absorbedEdge ?? s.feed);
        const effectiveEdge: DiagramEdge | undefined = baseFeed
          ? {
              ...baseFeed,
              elementIds: [...(absorbedIds ?? []), ...(baseFeed.elementIds ?? [])],
              lengthFt: (s.feed?.lengthFt ?? 0) + absorbedLenFt || baseFeed.lengthFt,
            }
          : undefined;
        absorbedIds = undefined;
        absorbedLenFt = 0;
        absorbedEdge = undefined;

        // If a horizontal drip leg sits immediately upstream of a stacked upper-floor riser (e.g. drip-rtu1 -> RTU-1),
        // defer it so it draws coaxially directly underneath the vertical riser per NFPA 54 / IFGC!
        if (s.role === "device" && classifyPlumbingDevice(s) === "drip_leg" && upStack.get(s) !== true) {
          const nxt = nextVisibleAfter(si);
          if (nxt && nxt.role === "terminal" && upStack.get(nxt) === true && !isCapOrOpen(nxt)) {
            pendingRiserDrip = { node: s, edge: effectiveEdge };
            continue;
          }
        }

        const remainingMbh = stations.slice(si).reduce((sum, st) => sum + subtreeMbh(st), 0);
        const b = band(s);
        const stacked = upStack.get(s) === true;
        const t0 = items.length;
        entries[s.id] = round(cur);

        if (s.role === "terminal" && stacked && !isCapOrOpen(s)) {
          // Stacked upper-floor appliance (e.g. RTU-1 on Level 2): advance horizontally clear of previous station,
          // place any deferred riser drip leg coaxially under the vertical riser, then rise straight UP to bottom border!
          const riseX0 = baseCurX + (prev ? Math.max(col + (opts.compact ? 6 : 10), widthOf.get(prev) ?? col) : lead);
          const p = pinOf(s);
          const riseX = riseX0 + p.x;
          const fy0 = fixtureY(b);
          const fy = fy0 + p.y;
          const topBoxY = fy + BOX_H;
          placedBoxes.push({ minX: riseX - BOX_W / 2 - 1, maxX: riseX + BOX_W / 2 + 1, minY: fy - 1, maxY: topBoxY + 1 });
          const appMbh = parseNumber(s.lines[1]?.text);

          if (Math.abs(riseX - cur.x) > 0.1) {
            const hEdge = pendingRiserDrip?.edge ?? effectiveEdge;
            const hSeg = pipeLine(pendingRiserDrip?.node.id ?? s.id, pendingRiserDrip?.node.name ?? s.name, hEdge, cur, { x: riseX, y: cur.y });
            if (pendingRiserDrip && hEdge) {
              const adjustedEdge = appMbh > 0 ? { ...hEdge, load: `${appMbh} MBH` } : hEdge;
              callout(pendingRiserDrip.node.id, adjustedEdge, hSeg, appMbh || undefined);
            }
          }
          if (pendingRiserDrip) {
            const dn = pendingRiserDrip.node;
            const dt0 = items.length;
            entries[dn.id] = round({ x: riseX, y: cur.y });
            drawGasDripLegSymbol(items, dn, { x: riseX, y: cur.y }, false, placedBoxes, true);
            nodes.push({ id: dn.id, kind: dn.kind, name: dn.name, center: round({ x: riseX0, y: cur.y }), depth });
            if (!isPinned(dn)) ranges[dn.id] = [dt0, items.length];
            pendingRiserDrip = null;
          }
          const entryY = cur.y < fy ? fy : topBoxY;
          const riseSeg = pipeLine(s.id, s.name, effectiveEdge, { x: riseX, y: cur.y }, { x: riseX, y: entryY });
          callout(s.id, effectiveEdge, riseSeg, appMbh);

          // Draw appliance box directly (pipe already terminated cleanly at outer border!)
          items.push({
            shape: "polyline",
            points: [
              round({ x: riseX - BOX_W / 2, y: fy }),
              round({ x: riseX + BOX_W / 2, y: fy }),
              round({ x: riseX + BOX_W / 2, y: topBoxY }),
              round({ x: riseX - BOX_W / 2, y: topBoxY }),
            ],
            closed: true,
            weight: "medium",
            nodeId: s.id,
          });
          const boxLines = s.lines.slice(0, 2);
          const textH = oneLineTextHeight(boxLines, BOX_W - 1.2);
          items.push({
            shape: "text",
            at: round({ x: riseX - (BOX_W - 1.2) / 2, y: fy + (BOX_H + textH) / 2 - 0.5 }),
            widthMm: BOX_W - 1.2,
            lines: boxLines,
            nodeId: s.id,
            role: "equipment",
            align: "center",
          });
          nodes.push({ id: s.id, kind: s.kind, name: s.name, center: round({ x: riseX0, y: fy0 + BOX_H / 2 }), depth: 0 });
          if (!isPinned(s)) ranges[s.id] = [t0, items.length];
          cur = { x: riseX, y: cur.y };
          baseCurX = riseX0;
          prev = s;
          continue;
        }
        void remainingMbh;

        const at: Vec2 = stacked
          ? { x: baseCurX, y: tierY(b, depth) }
          : { x: baseCurX + (prev ? (widthOf.get(prev) ?? col) : lead), y: curTierY };
        if (stacked) curTierY = at.y;

        if (s.role === "terminal" && !stacked) {
          const seg = pipeOrtho(s.id, s.name, effectiveEdge, cur, at, "z_horiz");
          if (isCapOrOpen(s)) {
            callout(s.id, effectiveEdge, seg, undefined, zonePressure);
            drawAppliance(s, at, b, null, depth, zonePressure);
          } else {
            teeDot(items, at, s.id);
            callout(s.id, effectiveEdge, seg, undefined, zonePressure);
            drawAppliance(s, at, b, effectiveEdge ?? null, depth, zonePressure);
          }
          cur = at;
          baseCurX = at.x;
        } else if (s.role === "device") {
          const dk = classifyPlumbingDevice(s);
          const span = deviceHalfSpan(dk);
          const dPin = pinOf(s, !stacked);
          const liveAt: Vec2 = { x: at.x + dPin.x, y: at.y + dPin.y };
          const segEnd: Vec2 = stacked
            ? { x: liveAt.x, y: liveAt.y + (cur.y > liveAt.y ? span : -span) }
            : { x: liveAt.x - span, y: liveAt.y };
          const seg = pipeOrtho(s.id, s.name, effectiveEdge, cur, segEnd, stacked ? "z_vert" : "z_horiz");
          callout(s.id, effectiveEdge, seg, undefined, zonePressure);
          const prevZone = zonePressure;
          zonePressure = drawDevice(s, liveAt, at, stacked, zonePressure, depth === 0);
          if (!stacked && zonePressure && zonePressure !== prevZone) {
            zoneBanner(zonePressure, liveAt.x + span + 4, b, s.id);
          }
          cur = stacked ? { x: liveAt.x, y: liveAt.y - (cur.y > liveAt.y ? span : -span) } : { x: liveAt.x + span, y: liveAt.y };
          baseCurX = at.x + (stacked ? 0 : span);
        } else {
          // Branch node
          const seg = pipeOrtho(s.id, s.name, effectiveEdge, cur, at, stacked ? "z_vert" : "z_horiz");
          callout(s.id, effectiveEdge, seg, undefined, zonePressure);
          const off = stacked ? { x: at.x + STUB, y: at.y } : at;
          teeDot(items, at, s.id);
          nodes.push({ id: s.id, kind: s.kind, name: s.name, center: round(at), depth });
          const kids = s.children;
          const visibleKids = kids.filter((k) => !(k.role === "device" && k.lines.length === 0));
          const first = visibleKids[0] ?? kids[0];
          if (stacked && first) pipeLine(first.id, first.name, first.feed, at, off);
          if (visibleKids.length === 1 && first?.role === "terminal") {
            const totalFt = kids.reduce((sum, k) => sum + (k.feed?.lengthFt ?? 0), 0);
            const mergedEdge = first.feed ? { ...first.feed, lengthFt: totalFt || first.feed.lengthFt } : kids.find((k) => k.feed)?.feed ?? null;
            drawAppliance(first, off, b, mergedEdge, depth + 1, zonePressure);
          } else if (isDrop(kids, b)) {
            drawDrop(kids, off, b, zonePressure);
          } else if (first) {
            const tier = { x: off.x, y: tierY(b, depth + 1) };
            const dropSeg = pipeLine(first.id, first.name, first.feed, off, tier);
            callout(first.id, first.feed, dropSeg);
            drawLine(kids, tier, b, depth + 1, 0, zonePressure, false);
          }
          cur = at;
          baseCurX = at.x;
        }
        if (!isPinned(s)) ranges[s.id] = [t0, items.length];
        prev = s;
      }
    };

    // Draw Gas Meter / Service Entry at head of main
    const t0 = items.length;
    const baseStart = { x: originX, y: tierY(rb, 0) };
    const rootPin = pinOf(root, true);
    const start = { x: baseStart.x + rootPin.x, y: baseStart.y + rootPin.y };
    drawGasMeterSymbol(items, start, root.id, placedBoxes);

    const totalMbh = sourceMeta?.totalMbh ?? parseNumber(root.lines.find((l) => /MBH/i.test(l.text))?.text);
    const totalCfh = sourceMeta?.totalCfh ?? (totalMbh > 0 ? Math.round(((totalMbh * 1000) / heatingValue) * 10) / 10 : 0);
    const cfhSummary = totalCfh > 0 ? `${totalCfh.toLocaleString("en-US")} CFH TOTAL` : "";
    // Deduplicate redundant service line when a summary line already begins with it (e.g. "NATURAL GAS" + "NATURAL GAS, 2 PSI, 271 MBH TOTAL")
    const rawRootLines = root.lines.slice(0, 3);
    const dedupRootLines = rawRootLines.filter((l, idx) => {
      if (idx === 0) return true;
      const u = l.text.trim().toUpperCase();
      return !rawRootLines.some((other, oi) => oi > idx && other.text.trim().toUpperCase().startsWith(u));
    });
    const rootLines: OneLineTextLine[] = [
      ...dedupRootLines,
      ...(cfhSummary && !dedupRootLines.some((l) => /CFH/i.test(l.text)) ? [{ text: cfhSummary }] : []),
    ];
    const rootW = tightTextWidth(rootLines.map((l) => l.text), 24, LEFT - 4);
    const rootH = oneLineTextHeight(rootLines, rootW);
    items.push({
      shape: "text",
      at: round({ x: Math.max(0, start.x - METER_R - rootW - 3.5), y: start.y + rootH / 2 }),
      widthMm: rootW,
      lines: rootLines,
      nodeId: root.id,
      role: "equipment",
    });
    placedBoxes.push({
      minX: Math.max(0, start.x - METER_R - rootW - 4),
      maxX: start.x - METER_R - 2,
      minY: start.y - rootH / 2,
      maxY: start.y + rootH / 2,
    });
    nodes.push({ id: root.id, kind: root.kind, name: root.name, center: round(baseStart), depth: 0 });

    drawLine(root.children, { x: start.x + METER_R, y: start.y }, rb, 0, rootLead - METER_R, initialZonePressure, true);
    if (!isPinned(root)) ranges[root.id] = [t0, items.length];
    originX += width + col * 2;
  }

  const extentX = Math.max(originX, LEFT + 110);

  // ASPE Gas Riser Legend cleanly in top-right open margin (>= 7 mm clear above the top datum line!)
  const fuelLabel = Array.from(legendFuels).join(" / ") || "FUEL GAS";
  const ventLegendLines = [{ text: "VENT = INTEGRAL VENT LIMITER" }, { text: "VTO = VENT TO OUTDOORS" }];
  const legW = 47;
  const legX = extentX - (legW + 18);
  const legY = floorY(0) + (anyRegulator ? 22 : 16);
  items.push(
    { shape: "line", points: [round({ x: legX, y: legY }), round({ x: legX + 12, y: legY })], weight: "medium", nodeId: "legend:gas" },
    { shape: "text", at: round({ x: legX + 14, y: legY + 1.5 }), widthMm: legW, lines: [{ text: fuelLabel }], nodeId: "legend:gas", role: "note" },
    ...(anyRegulator
      ? [
          {
            shape: "text" as const,
            at: round({ x: legX + 14, y: legY - 4.5 }),
            widthMm: legW,
            lines: ventLegendLines,
            nodeId: "legend:gas-vent",
            role: "note" as const,
          },
        ]
      : []),
  );

  const rows = [...effectiveLevels.map((l) => l.name), ...(usedUnknown ? ["No level"] : [])];
  rows.forEach((name, i) => {
    const y = floorY(i);
    items.push({ shape: "line", points: [round({ x: 0, y }), round({ x: extentX, y })], weight: "thin", nodeId: "levels" });
    items.push({
      shape: "text",
      at: round({ x: 0, y: y + oneLineTextHeight([{ text: name }], LEFT - 4) + 1 }),
      widthMm: LEFT - 4,
      lines: [{ text: name.toUpperCase(), bold: true }],
      nodeId: "levels",
      role: "note",
    });
  });

  const brokenItems = applyRiserCrossingBreaks(items, 2.6, ranges, 4.2);
  return { items: brokenItems, extent: oneLineItemsExtent(brokenItems), nodes, ranges, entries, pipes };
}
