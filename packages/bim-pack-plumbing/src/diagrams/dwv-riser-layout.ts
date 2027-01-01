import { fixtureLines } from "./fixture-lines";
import { riserBandOf, trimRiserLevelsBelow } from "./riser-bands";
import { diagramNodes, drainSystemKinds, inchesOfDn, nominalDnText, oneLineItemsExtent, oneLineTextHeight } from "@permitzip/bim-kernel";
import type { DiagramEdge, DiagramNode, ElementId, OneLineItem, OneLineTextLine, Pen, RiserLevel, Vec2 } from "@permitzip/bim-kernel";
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
import { branchIntervals, drainCapacityDfu, type DrainRole } from "../calc/plumbing/drain-capacity";
import { classifyPlumbingDevice, classifyPlumbingFixture, getPlumbingNodeMeta, type PlumbingDeviceKind, type PlumbingFixtureClass } from "./plumbing-topology";
import { stackLines, stackNumbers } from "./riser-stacks";
import type { PipeRef, PipingLayout, PipingLayoutOptions } from "./piping-layout";

/**
 * ASPE / NCS-standard Drainage & Vent (DWV) Riser Diagram layout:
 * - Renders ALL drainage roots together (Sanitary, Grease Waste with baffled GI symbol & heavy line,
 *   Storm with roof drain funnels, Indirect Waste) instead of dropping secondary drainage systems.
 * - Supports multi-stack / multi-wing shafts (multiple vertical soil stacks & vent stacks across
 *   disjoint horizontal zones along the building drain) in addition to single-stack risers.
 * - Uses semantic fixture & device classification from `plumbing-topology.ts` (part family,
 *   connection type, drainage role) with name/mark fallbacks for legacy fixtures.
 * - Draws every physical fixture ONCE on its floor with SOLID gravity drains dropping through
 *   floor slabs (45° wye sweeps) and DASHED vents rising above flood-level rim to VTR cap(s).
 * - Preserves full two-way selection (`pipes`) and DiagramLayer dragging (`ranges`, `entries`).
 */

const ROW = 78;
const LEFT = 34;
const COL = 24;
const STACK_LANE = 22;
const BOX_W = 16;
const BOX_H = 9.5;
const WYE_MM = 2.8;

const round = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });

function parseNum(s: string | undefined): number {
  if (!s) return 0;
  const m = s.replace(/,/g, "").match(/[\d.]+/);
  return m ? Number(m[0]) : 0;
}

function parseNominalIn(sizeLabel: string | undefined): number {
  if (!sizeLabel) return 0;
  const dn = /^\s*DN\s*(\d+)\s*$/i.exec(sizeLabel);
  if (dn) return inchesOfDn(Number(dn[1])) ?? 0;
  const s = sizeLabel
    .replace(/½/g, ".5")
    .replace(/¼/g, ".25")
    .replace(/¾/g, ".75")
    .replace(/["″]\s*$/, "")
    .trim();
  const mixed = /^(\d+)[-\s]+(\d+)\/(\d+)$/.exec(s);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = /^(\d+)\/(\d+)$/.exec(s);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  const num = /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : 0;
  return Number.isFinite(num) ? num : 0;
}

/**
 * A drawn pipe's nominal size in inches: the number its edge carries, else (an edge built
 * without one, by an older add-on) read from the printed label.
 */
function nominalInOfEdge(edge: DiagramEdge | undefined, label?: string): number {
  if (edge?.nominalMm !== undefined && (label === undefined || label === edge.label)) return inchesOfDn(edge.nominalMm) ?? edge.nominalMm / 25.4;
  return parseNominalIn(label ?? edge?.label);
}

/** A drain's slope, in/ft: the number its edge carries, else read from the printed label. Null when it isn't known. */
function slopeInPerFtOfEdge(edge: DiagramEdge | undefined, slopeLabel?: string): number | null {
  if (edge?.slopeInPerFt !== undefined && (slopeLabel === undefined || slopeLabel === edge.slope)) return edge.slopeInPerFt;
  const m = /^\s*(\d+(?:\.\d+)?|\.\d+)(?:\/(\d+))?\s*(["″%])(?:\s*\/\s*(?:FT|'|′))?\s*$/i.exec(slopeLabel ?? edge?.slope ?? "");
  if (!m) return null;
  const v = Number(m[1]) / Number(m[2] ?? 1);
  return m[3] === "%" ? (v / 100) * 12 : v;
}

function formatLoadOrCapacity(n: number, service: string, showCapacity: boolean, edge: DiagramEdge | undefined, sizeLabel: string | undefined, slopeLabel: string | undefined, role: DrainRole): string {
  const r = Math.round(n * 100) / 100;
  if (service === "storm") return `${r.toLocaleString("en-US")} GPM`;
  if (showCapacity) {
    const cap = drainCapacityDfu(nominalInOfEdge(edge, sizeLabel), slopeInPerFtOfEdge(edge, slopeLabel), role);
    if (cap === "too_flat") return `${r.toLocaleString("en-US")} DFU (TOO FLAT)`;
    if (cap !== null) return `${r.toLocaleString("en-US")} / ${cap.toLocaleString("en-US")} DFU`;
  }
  return `${r.toLocaleString("en-US")} DFU`;
}

function isCapOrOpen(n: DiagramNode): boolean {
  const u = n.name.toUpperCase();
  return u === "CAP" || u === "OPEN END";
}

function collectTermIds(n: DiagramNode, out: Set<string>): void {
  if (n.role === "terminal" && n.elementId && !isCapOrOpen(n)) out.add(n.elementId);
  for (const c of n.children) collectTermIds(c, out);
}

function hasGraftedVent(n: DiagramNode): boolean {
  for (const c of n.children) {
    if (c.service === "vent" || hasGraftedVent(c)) return true;
  }
  return false;
}

/** True when `roots` has merged DWV systems (drain+vent sharing fixtures, grafted vent, or multiple drainage systems). */
export function hasMergedDwvRoots(roots: readonly DiagramNode[]): boolean {
  const drains = roots.filter((r) => drainSystemKinds().has(r.service));
  if (drains.length === 0) return false;
  if (drains.length > 1) return true;
  if (drains.some((d) => hasGraftedVent(d))) return true;
  const vents = roots.filter((r) => r.service === "vent");
  if (vents.length === 0) return false;
  const drainIds = new Set<string>();
  for (const d of drains) collectTermIds(d, drainIds);
  for (const v of vents) {
    const vIds = new Set<string>();
    collectTermIds(v, vIds);
    for (const id of Array.from(vIds)) {
      if (drainIds.has(id)) return true;
    }
  }
  return false;
}

function drainMetaOf(service: string): {
  readonly code: string;
  readonly weight: Pen;
  readonly dashed: boolean;
  readonly legendLabel: string;
  readonly defaultOutfall: string;
} {
  if (service === "grease_waste") {
    return { code: "GW", weight: "heavy", dashed: false, legendLabel: "GREASE WASTE (GW)", defaultOutfall: "TO GREASE INTERCEPTOR" };
  }
  if (service === "storm") {
    return { code: "ST", weight: "medium", dashed: false, legendLabel: "STORM DRAIN (ST)", defaultOutfall: "TO STORM" };
  }
  if (service === "indirect_waste") {
    return { code: "IW", weight: "medium", dashed: true, legendLabel: "INDIRECT WASTE (IW)", defaultOutfall: "TO INDIRECT RECEPTOR" };
  }
  if (service === "condensate") {
    return { code: "CD", weight: "medium", dashed: false, legendLabel: "CONDENSATE DRAIN (CD)", defaultOutfall: "TO APPROVED RECEPTOR" };
  }
  return { code: "SAN", weight: "medium", dashed: false, legendLabel: "SANITARY DRAIN (SAN)", defaultOutfall: "TO SEWER" };
}

function fixtureSortRank(fc: PlumbingFixtureClass): number {
  switch (fc) {
    case "water_closet":
      return 0;
    case "urinal":
      return 1;
    case "lavatory":
      return 2;
    case "sink":
      return 3;
    case "shower_tub":
      return 4;
    case "floor_drain":
      return 5;
    case "roof_drain":
      return 6;
    default:
      return 7;
  }
}

interface DwvFixture {
  readonly key: string;
  readonly elementId: ElementId | null;
  readonly band: number;
  readonly node: DiagramNode;
  readonly sanEdge: DiagramEdge | undefined;
  readonly fixtureClass: PlumbingFixtureClass;
  ventNode?: DiagramNode;
  ventEdge?: DiagramEdge;
  stackIndex: number;
  readonly order: number;
}

interface FloorSanInfo {
  size?: string;
  slope?: string;
  loadNum: number;
  edge?: DiagramEdge;
  hasCap: boolean;
}

interface FloorVentInfo {
  size?: string;
  edge?: DiagramEdge;
}

interface WingData {
  readonly stackIndex: number;
  /** Numbers of the wing's soil and vent stacks, empty for an unnamed stack. */
  readonly soilNumbers: readonly string[];
  readonly ventNumbers: readonly string[];
  readonly fixturesByBand: Map<number, DwvFixture[]>;
  readonly sanFloorInfo: Map<number, FloorSanInfo>;
  readonly ventFloorInfo: Map<number, FloorVentInfo>;
  readonly upperBands: number[];
  readonly maxFixtures: number;
  readonly hasVent: boolean;
  readonly ventedBands: number[];
  readonly ventRoot?: DiagramNode;
  readonly ventStackSize?: string;
  readonly ventStackEdge?: DiagramEdge;
}

function drawWyeSweep(items: OneLineItem[], x: number, y: number, dirX: 1 | -1, nodeId: string): void {
  items.push({
    shape: "line",
    points: [round({ x, y: y + WYE_MM }), round({ x: x + dirX * WYE_MM, y })],
    weight: "thin",
    nodeId,
  });
}

function drawCleanout(items: OneLineItem[], c: Vec2, nodeId: string, label = "CO"): void {
  items.push(
    { shape: "line", points: [round({ x: c.x, y: c.y }), round({ x: c.x, y: c.y + 3.2 })], weight: "medium", nodeId },
    { shape: "line", points: [round({ x: c.x - 1.8, y: c.y + 3.2 }), round({ x: c.x + 1.8, y: c.y + 3.2 })], weight: "heavy", nodeId },
    { shape: "text", at: round({ x: c.x - 5, y: c.y + 8.6 }), widthMm: 10, lines: [{ text: label, bold: true }], nodeId, role: "note", align: "center" },
  );
}

function drawBackwaterValve(items: OneLineItem[], c: Vec2, nodeId: string, label = "BWV"): void {
  const hw = 2.6;
  const hh = 2.0;
  items.push(
    { shape: "polyline", points: [round({ x: c.x - hw, y: c.y - hh }), round({ x: c.x + hw, y: c.y - hh }), round({ x: c.x + hw, y: c.y + hh }), round({ x: c.x - hw, y: c.y + hh })], closed: true, weight: "medium", nodeId },
    { shape: "line", points: [round({ x: c.x - hw * 0.6, y: c.y + hh }), round({ x: c.x + hw * 0.6, y: c.y - hh })], weight: "medium", nodeId },
    { shape: "text", at: round({ x: c.x - 6, y: c.y + hh + 3.4 }), widthMm: 12, lines: [{ text: label, bold: true }], nodeId, role: "note", align: "center" },
  );
}

/** ASPE Baffled Grease Interceptor tank symbol (`GI-1`). */
function drawGreaseInterceptor(items: OneLineItem[], c: Vec2, giNode: DiagramNode): void {
  const hw = 9;
  const hh = 5.5;
  items.push(
    {
      shape: "polyline",
      points: [
        round({ x: c.x - hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y - hh }),
        round({ x: c.x + hw, y: c.y + hh }),
        round({ x: c.x - hw, y: c.y + hh }),
      ],
      closed: true,
      weight: "heavy",
      nodeId: giNode.id,
    },
    // Internal inlet & outlet grease-separation baffles
    { shape: "line", points: [round({ x: c.x - hw * 0.45, y: c.y + hh }), round({ x: c.x - hw * 0.45, y: c.y - hh * 0.35 })], weight: "thin", nodeId: giNode.id },
    { shape: "line", points: [round({ x: c.x + hw * 0.45, y: c.y - hh }), round({ x: c.x + hw * 0.45, y: c.y + hh * 0.35 })], weight: "thin", nodeId: giNode.id },
  );
  const firstLine = (giNode.lines[0]?.text ?? "").trim().toUpperCase();
  const mark = !firstLine || firstLine === "GREASE WASTE" || firstLine === "GREASE"
    ? (giNode.name || giNode.lines[1]?.text || "GI").toUpperCase()
    : firstLine;
  items.push({
    shape: "text",
    at: round({ x: c.x - hw + 1, y: c.y + 1.8 }),
    widthMm: hw * 2 - 2,
    lines: [{ text: mark, bold: true }],
    nodeId: giNode.id,
    role: "equipment",
    align: "center",
  });
}

/** ASPE Roof Drain / Overflow Drain funnel collector symbol for Storm risers. */
function drawRoofDrainSymbol(items: OneLineItem[], cx: number, botY: number, node: DiagramNode, boxLines: DiagramNode["lines"]): void {
  const hw = 6.5;
  const topY = botY + 6.5;
  items.push(
    // Funneled roof drain bowl
    {
      shape: "polyline",
      points: [round({ x: cx - hw, y: topY }), round({ x: cx - 2.2, y: botY }), round({ x: cx + 2.2, y: botY }), round({ x: cx + hw, y: topY })],
      closed: true,
      weight: "medium",
      nodeId: node.id,
    },
    // Strainer dome arch above bowl
    {
      shape: "polyline",
      points: [round({ x: cx - hw * 0.7, y: topY }), round({ x: cx - hw * 0.4, y: topY + 2.2 }), round({ x: cx + hw * 0.4, y: topY + 2.2 }), round({ x: cx + hw * 0.7, y: topY })],
      weight: "thin",
      nodeId: node.id,
    },
  );
  const textH = oneLineTextHeight(boxLines, BOX_W);
  items.push({
    shape: "text",
    at: round({ x: cx - BOX_W / 2, y: topY + 3.2 + textH }),
    widthMm: BOX_W,
    lines: boxLines,
    nodeId: node.id,
    role: "equipment",
    align: "center",
  });
}

function drawFlowArrow(items: OneLineItem[], tip: Vec2, dir: 1 | -1, nodeId: string): void {
  const len = 3.0;
  const half = 1.4;
  items.push({
    shape: "polyline",
    points: [round({ x: tip.x - dir * len, y: tip.y + half }), round(tip), round({ x: tip.x - dir * len, y: tip.y - half })],
    weight: "medium",
    nodeId,
  });
}

function drawVtrCap(
  items: OneLineItem[],
  at: Vec2,
  vtrNode: DiagramNode,
  sizeText: string,
  labelRight = false,
  placedBoxes?: RectBox[],
): void {
  items.push(
    {
      shape: "polyline",
      points: [round({ x: at.x - 5.5, y: at.y - 1.2 }), round({ x: at.x, y: at.y + 2.8 }), round({ x: at.x + 5.5, y: at.y - 1.2 })],
      weight: "medium",
      nodeId: vtrNode.id,
    },
    { shape: "line", points: [round({ x: at.x, y: at.y - 1.2 }), round({ x: at.x, y: at.y + 5.2 })], weight: "medium", dashed: true, nodeId: vtrNode.id },
  );
  const title = `${sizeText ? `${sizeText} ` : ""}${vtrNode.name.toUpperCase()}`;
  const sub = vtrNode.name.toUpperCase().includes("ROOF") ? "" : "THRU ROOF (VTR)";
  const lines: OneLineTextLine[] = [{ text: title, bold: true }, ...(sub ? [{ text: sub }] : [])];
  const w = tightTextWidth(
    lines.map((l) => l.text),
    18,
    36,
  );
  const h = oneLineTextHeight(lines, w);
  const lblX = labelRight ? at.x + 8.5 : at.x - w - 8.5;
  // Lift VTR label cleanly ABOVE the roof flashing & ROOF datum line so ROOF never slices through "(VTR)"!
  const lblY = at.y + h + 3.6;
  items.push({
    shape: "text",
    at: round({ x: lblX, y: lblY }),
    widthMm: w,
    lines,
    nodeId: vtrNode.id,
    role: "equipment",
    align: "center",
  });
  const lPts = orthogonalLeaderPoints(
    { minX: lblX, maxX: lblX + w, midY: lblY - h / 2 },
    { x: at.x, y: at.y + 3.6 },
    placedBoxes ?? [],
  );
  if (lPts.length >= 2) {
    items.push({ shape: "polyline", points: lPts, weight: "thin", endDot: true, nodeId: vtrNode.id });
  }
  placedBoxes?.push({ minX: lblX - 0.5, maxX: lblX + w + 0.5, minY: lblY - h - 0.5, maxY: lblY + 0.5 });
}

export function layoutDwvRiser(roots: readonly DiagramNode[], levels: readonly RiserLevel[], opts: PipingLayoutOptions = {}): PipingLayout {
  const effectiveLevels = trimRiserLevelsBelow(filterRiserLevels(levels, roots), roots);
  const items: OneLineItem[] = [];
  const pipes: Record<string, PipeRef> = {};
  const ranges: Record<string, readonly [number, number]> = {};
  const entries: Record<string, Vec2> = {};
  const nodes: Array<{ id: string; kind: DiagramNode["kind"]; name: string; center: Vec2; depth: number }> = [];
  const placedBoxes: RectBox[] = [];
  let usedUnknown = false;
  let pieceNo = 0;

  const band = (n: DiagramNode): number => {
    const b = riserBandOf(effectiveLevels, n.at?.z, n.levelId);
    if (b >= effectiveLevels.length) usedUnknown = true;
    return b;
  };

  const floorY = (b: number) => -(b + 1) * ROW;
  const fixtureBotY = (b: number) => floorY(b) + 12;
  const sanBranchY = (b: number) => floorY(b) - 14; // cleanly below floor slab
  const ventHeaderY = (b: number) => floorY(b) + 46; // >= 6" above flood-level rim, well below next floor's drain!
  const datumYs = effectiveLevels.map((_, i) => floorY(i));
  const hitsDatumLine = (box: RectBox, margin = 2.0): boolean => datumYs.some((dy) => box.minY < dy + margin && box.maxY > dy - margin);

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

  const pipeSeg = (
    ownerId: string,
    ownerName: string,
    edge: DiagramEdge | undefined,
    a: Vec2,
    b: Vec2,
    dashed: boolean,
    weight: Pen = "medium",
    sysLabel?: string,
  ): { pa: Vec2; pb: Vec2; nodeId: string } | null => {
    const pa = round(a);
    const pb = round(b);
    if (Math.abs(pa.x - pb.x) < 0.01 && Math.abs(pa.y - pb.y) < 0.01) return null;
    const id = `pipe:${ownerId}:${pieceNo++}`;
    const ids = edge?.elementIds ?? (edge?.linkId ? [edge.linkId] : []);
    const kindWord = sysLabel ?? (dashed ? "Vent" : "Sanitary");
    if (ids[0]) pipes[id] = { elementId: ids[0], elementIds: ids, name: `${edge?.label ? `${edge.label} ` : ""}${kindWord} pipe${ownerName ? ` to ${ownerName}` : ""}` };
    items.push({ shape: "line", points: [pa, pb], weight, nodeId: id, ...(dashed ? { dashed: true } : {}) });
    return { pa, pb, nodeId: id };
  };

  const pipeOrtho = (
    ownerId: string,
    ownerName: string,
    edge: DiagramEdge | undefined,
    a: Vec2,
    b: Vec2,
    dashed: boolean,
    weight: Pen = "medium",
    sysLabel?: string,
    mode: "z_horiz" | "z_vert" | "l_hv" | "l_vh" = "z_horiz",
  ): { pa: Vec2; pb: Vec2; nodeId: string } | null => {
    const segs = orthogonalSegments(a, b, mode);
    let longest: { pa: Vec2; pb: Vec2; nodeId: string } | null = null;
    let bestLen = -1;
    for (const [sa, sb] of segs) {
      const drawn = pipeSeg(ownerId, ownerName, edge, sa, sb, dashed, weight, sysLabel);
      if (!drawn) continue;
      const len = Math.hypot(drawn.pb.x - drawn.pa.x, drawn.pb.y - drawn.pa.y);
      if (len > bestLen) {
        bestLen = len;
        longest = drawn;
      }
    }
    return longest;
  };

  const labelText = (
    anchorNodeId: string,
    lines: readonly string[],
    at: Vec2,
    maxW = 42,
    align?: "center",
    leaderTarget?: Vec2,
  ) => {
    const clean = lines.filter(Boolean);
    if (clean.length === 0) return;
    const w = tightTextWidth(clean, 9, Math.min(maxW, 44));
    const textLines: OneLineTextLine[] = clean.map((text) => ({ text }));
    const h = oneLineTextHeight(textLines, w);
    const baseId = anchorNodeId.startsWith("pipe:") ? anchorNodeId : `pipe:${anchorNodeId}`;

    type Spot = { readonly x: number; readonly y: number; readonly displaced: boolean };
    const candidates: readonly [Spot, ...Spot[]] = [
      { x: at.x, y: at.y, displaced: false },
      { x: at.x, y: at.y - 4.5, displaced: true },
      { x: at.x, y: at.y + 4.5, displaced: true },
      { x: at.x + 8, y: at.y - 4.5, displaced: true },
      { x: at.x - 8, y: at.y - 4.5, displaced: true },
    ];
    let chosen = candidates[0];
    let chosenBox: RectBox = { minX: chosen.x, maxX: chosen.x + w, minY: chosen.y - h, maxY: chosen.y };
    for (const c of candidates) {
      const box: RectBox = { minX: c.x, maxX: c.x + w, minY: c.y - h, maxY: c.y };
      if (!hitsDatumLine(box, 1.5) && !placedBoxes.some((b) => rectsOverlap(box, b, 0.5))) {
        chosen = c;
        chosenBox = box;
        break;
      }
    }
    items.push({
      shape: "text",
      at: round({ x: chosen.x, y: chosen.y }),
      widthMm: w,
      lines: textLines,
      nodeId: `${baseId}:lbl:${pieceNo++}`,
      role: "device",
      ...(align ? { align } : {}),
    });
    if (leaderTarget && chosen.displaced) {
      const pts = orthogonalLeaderPoints(
        { minX: chosenBox.minX, maxX: chosenBox.maxX, midY: (chosenBox.minY + chosenBox.maxY) / 2 },
        leaderTarget,
        placedBoxes,
      );
      if (pts.length >= 2) {
        items.push({ shape: "polyline", points: pts, weight: "thin", endDot: true, nodeId: `${baseId}:ldr:${pieceNo++}` });
      }
    }
    placedBoxes.push(chosenBox);
  };

  const labels = opts.labels ?? ["size", "load", "slope"];
  const showSize = labels.includes("size");
  const showLoad = labels.includes("load");
  const showSlope = labels.includes("slope");
  const showCapacity = opts.showCapacity === true;

  // Collect ALL drainage roots (Sanitary, Grease Waste, Storm, Indirect Waste) and ALL sibling vent roots!
  const drainRoots = roots.filter((r) => drainSystemKinds().has(r.service));
  const siblingVentRoots = roots.filter((r) => r.service === "vent");
  if (drainRoots.length === 0) {
    return { items, extent: { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } }, nodes, ranges, entries, pipes };
  }

  // Match each sibling vent root to the drainage root(s) whose physical fixtures it shares
  const drainTerms = drainRoots.map((root) => {
    const termIds = new Set<string>();
    collectTermIds(root, termIds);
    return { root, termIds };
  });
  const ventsForDrain = new Map<number, DiagramNode[]>();
  const matchedVents = new Set<DiagramNode>();
  for (const vr of siblingVentRoots) {
    const vIds = new Set<string>();
    collectTermIds(vr, vIds);
    let assigned = false;
    for (const [di, { root, termIds }] of drainTerms.entries()) {
      if (root.service === "storm") continue;
      if (Array.from(vIds).some((id) => termIds.has(id))) {
        const arr = ventsForDrain.get(di) ?? [];
        arr.push(vr);
        ventsForDrain.set(di, arr);
        matchedVents.add(vr);
        assigned = true;
      }
    }
    if (!assigned) {
      const fallbackIdx = drainRoots.findIndex((d) => d.service !== "storm");
      if (fallbackIdx >= 0) {
        const arr = ventsForDrain.get(fallbackIdx) ?? [];
        arr.push(vr);
        ventsForDrain.set(fallbackIdx, arr);
        matchedVents.add(vr);
      }
    }
  }

  // Once a stack here carries its own number, a made-up S-1 or V-1 beside it would read as another stack's.
  const anyNumbered = diagramNodes({ roots }).some((n) => getPlumbingNodeMeta(n)?.stackNumbers !== undefined);

  let originX = LEFT + 14;
  const drawnServices = new Set<string>();
  let anyVentDrawn = false;

  for (const [drainIdx, drainRoot] of drainRoots.entries()) {
    const dm = drainMetaOf(drainRoot.service);
    drawnServices.add(drainRoot.service);
    const condensate = drainRoot.service === "condensate";
    const attachedVentRoots: DiagramNode[] = [...(ventsForDrain.get(drainIdx) ?? [])];

    const fixturesByKey = new Map<string, DwvFixture>();
    const cleanouts: DiagramNode[] = [];
    const backwaterValves: DiagramNode[] = [];
    const isOutfallKind = (dk: PlumbingDeviceKind) => dk === "sewer_connection" || dk === "drain_outfall";
    let greaseInterceptorNode: DiagramNode | null = null;
    let outfallNode: DiagramNode | null = isOutfallKind(classifyPlumbingDevice(drainRoot)) ? drainRoot : null;
    let mainDrainEdge: DiagramEdge | undefined;
    let mainDrainSize: string | undefined;
    let mainDrainSlope: string | undefined;
    let totalDfuNum = 0;
    let orderSeq = 0;

    // Collect any grafted vent subtrees embedded inside the drain tree
    const graftedVentSubtrees: Array<{ readonly hostFixtureId: string; readonly ventNodes: readonly DiagramNode[] }> = [];

    // First pass: find all active bands in this drainage root so we know bottomBand before assigning stack wings
    const allDrainBands = new Set<number>([band(drainRoot)]);
    const scanBands = (list: readonly DiagramNode[]) => {
      for (const s of list) {
        if (s.service === "vent") continue;
        allDrainBands.add(band(s));
        if (s.children.length > 0) scanBands(s.children);
      }
    };
    scanBands(drainRoot.children);
    const drainBottomBand = Math.max(...Array.from(allDrainBands));

    const subtreeHasUpperFixture = (n: DiagramNode): boolean => {
      if (n.service === "vent") return false;
      const b = band(n);
      if (n.role === "terminal" && !isCapOrOpen(n)) {
        const dk = classifyPlumbingDevice(n);
        if (!isOutfallKind(dk) && dk !== "cleanout" && dk !== "grease_interceptor" && b < drainBottomBand) {
          return true;
        }
      }
      return n.children.some((c) => subtreeHasUpperFixture(c));
    };

    // The base segment carries the combined load. An outlet on the same floor
    // describes the horizontal branch, regardless of the order of the tees.
    const stackBase = new Map<number, DiagramEdge>();
    const rawFloorInfoByStack = new Map<number, Map<number, FloorSanInfo>>();
    const ensureStackFloor = (stackIdx: number, b: number): FloorSanInfo => {
      let map = rawFloorInfoByStack.get(stackIdx);
      if (!map) {
        map = new Map();
        rawFloorInfoByStack.set(stackIdx, map);
      }
      let info = map.get(b);
      if (!info) {
        info = { loadNum: 0, hasCap: false };
        map.set(b, info);
      }
      return info;
    };

    let nextStackId = 0;
    const stackOrderMap = new Map<number, number>();

    const walkDrain = (list: readonly DiagramNode[], topLevel: boolean, activeStack: number) => {
      let lastEdge: DiagramEdge | undefined;
      for (const s of list) {
        if (s.service === "vent") continue;
        const b = band(s);
        if (s.feed) {
          const dfu = parseNum(s.feed.load);
          if (topLevel) {
            if (!mainDrainEdge) mainDrainEdge = s.feed;
            if (!mainDrainSize && s.feed.label) mainDrainSize = s.feed.label;
            if (!mainDrainSlope && s.feed.slope) mainDrainSlope = s.feed.slope;
            if (dfu > totalDfuNum) {
              totalDfuNum = dfu;
              mainDrainEdge = s.feed;
              if (s.feed.label) mainDrainSize = s.feed.label;
              if (s.feed.slope) mainDrainSlope = s.feed.slope;
            }
          }
        }
        if (s.role === "device") {
          if (s.lines.length === 0) {
            if (s.feed?.label) lastEdge = s.feed;
            continue;
          }
          const dk = classifyPlumbingDevice(s);
          if (dk === "cleanout") cleanouts.push(s);
          else if (dk === "grease_interceptor") greaseInterceptorNode = s;
          else if (dk === "backwater_valve") backwaterValves.push(s);
          else if (isOutfallKind(dk)) outfallNode = s;
          continue;
        }
        const eff = s.feed?.label ? s.feed : (lastEdge ?? s.feed);
        lastEdge = undefined;
        if (s.role === "terminal") {
          if (isCapOrOpen(s)) {
            if (s.name.toUpperCase() === "CAP") ensureStackFloor(Math.max(0, activeStack), b).hasCap = true;
            continue;
          }
          const dk = classifyPlumbingDevice(s);
          if (isOutfallKind(dk)) {
            outfallNode = s;
            continue;
          }
          if (dk === "grease_interceptor") {
            greaseInterceptorNode = s;
            continue;
          }
          if (dk === "cleanout") {
            cleanouts.push(s);
            continue;
          }
          if (dk === "backwater_valve") {
            backwaterValves.push(s);
            continue;
          }
          const key = `${b}:${s.elementId ?? s.id}`;
          const fc = classifyPlumbingFixture(s);
          if (!fixturesByKey.has(key)) {
            const assignedStack = activeStack >= 0 ? activeStack : (b < drainBottomBand ? nextStackId++ : -1);
            if (assignedStack >= 0 && !stackOrderMap.has(assignedStack)) stackOrderMap.set(assignedStack, stackOrderMap.size);
            fixturesByKey.set(key, {
              key,
              elementId: s.elementId,
              band: b,
              node: s,
              sanEdge: eff,
              fixtureClass: fc,
              stackIndex: assignedStack,
              order: orderSeq++,
            });
          }
          // Check for grafted vent subtrees hanging off this terminal fixture
          const graftedVents = s.children.filter((c) => c.service === "vent");
          if (graftedVents.length > 0 && s.elementId) {
            graftedVentSubtrees.push({ hostFixtureId: s.elementId, ventNodes: graftedVents });
          }
          continue;
        }

        // Branch node: determine whether this branch initiates a new vertical soil stack wing!
        if (s.children.length > 0) {
          let branchStack = activeStack;
          // Only split into separate vertical soil stack wings when 2+ child branches leave the building drain itself (at drainBottomBand),
          // NOT when a single vertical soil stack branches into individual fixture tees up on an upper floor!
          const upperChildBranches = s.children.filter((c) => c.role === "branch" && band(c) === drainBottomBand && subtreeHasUpperFixture(c));
          if (activeStack < 0 && b === drainBottomBand && upperChildBranches.length >= 2) {
            branchStack = -1;
          } else if (activeStack < 0 && subtreeHasUpperFixture(s)) {
            branchStack = nextStackId++;
            stackOrderMap.set(branchStack, stackOrderMap.size);
          }

          if (branchStack >= 0 && !stackBase.has(branchStack)) {
            const up = s.children.find((c) => c.service !== "vent" && band(c) < b && c.role === "branch");
            if (up?.feed) stackBase.set(branchStack, up.feed);
          }
          const firstKid = s.children.find((c) => c.service !== "vent" && band(c) === b && c.feed);
          if (firstKid?.feed) {
            const info = ensureStackFloor(Math.max(0, branchStack), b);
            if (!info.edge) info.edge = firstKid.feed;
            if (!info.size && firstKid.feed.label) info.size = firstKid.feed.label;
            if (!info.slope && firstKid.feed.slope) info.slope = firstKid.feed.slope;
          }
          walkDrain(s.children, false, branchStack);
        }
      }
    };
    // Check if the drainRoot ITSELF is a grease interceptor (common when `grease_waste` is rooted at GI-1!)
    if (classifyPlumbingDevice(drainRoot) === "grease_interceptor") {
      greaseInterceptorNode = drainRoot;
    }
    walkDrain(drainRoot.children, true, -1);

    // Normalize stack indices:
    // - If 0 or 1 upper-floor stacks exist, every fixture belongs to stack 0 (single-stack / single-story mode).
    // - If 2+ upper-floor stacks exist, match ungrouped bottom-floor fixtures to the nearest stack by X coordinate (or stack 0).
    const distinctUpperStacks = new Set<number>();
    Array.from(fixturesByKey.values()).forEach((f) => {
      if (f.stackIndex >= 0 && f.band < drainBottomBand) distinctUpperStacks.add(f.stackIndex);
    });
    const isMultiStack = distinctUpperStacks.size >= 2;
    const stackList = isMultiStack
      ? Array.from(distinctUpperStacks).sort((a, b) => (stackOrderMap.get(a) ?? a) - (stackOrderMap.get(b) ?? b))
      : [0];
    const [firstStack] = stackList;
    if (firstStack === undefined) throw new Error("A drainage riser needs a stack to draw its fixtures on.");

    if (!isMultiStack) {
      Array.from(fixturesByKey.values()).forEach((f) => {
        f.stackIndex = 0;
      });
    } else {
      // Compute representative plan X per stack wing to group ungrouped bottom-floor fixtures cleanly under their stack
      const stackMeanX = new Map<number, number>();
      for (const sIdx of stackList) {
        const xs = Array.from(fixturesByKey.values())
          .flatMap((f) => (f.stackIndex === sIdx && f.node.at !== undefined ? [f.node.at.x] : []));
        if (xs.length > 0) stackMeanX.set(sIdx, xs.reduce((a, c) => a + c, 0) / xs.length);
      }
      Array.from(fixturesByKey.values()).forEach((f) => {
        if (f.stackIndex >= 0 && distinctUpperStacks.has(f.stackIndex)) return;
        if (f.node.at !== undefined && stackMeanX.size > 0) {
          let bestIdx = firstStack;
          let bestDist = Infinity;
          for (const [sIdx, mx] of Array.from(stackMeanX.entries())) {
            const d = Math.abs(f.node.at.x - mx);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = sIdx;
            }
          }
          f.stackIndex = bestIdx;
        } else {
          f.stackIndex = firstStack;
        }
      });
    }

    // Attach vent branches (from both sibling vent roots AND grafted vent subtrees) onto existing physical fixtures!
    const ventFloorByStack = new Map<number, Map<number, FloorVentInfo>>();
    const ventRootByStack = new Map<number, DiagramNode>();
    const ventStackSizeByStack = new Map<number, string>();
    const ventStackEdgeByStack = new Map<number, DiagramEdge>();
    const ensureVentFloor = (sIdx: number, b: number): FloorVentInfo => {
      let map = ventFloorByStack.get(sIdx);
      if (!map) {
        map = new Map();
        ventFloorByStack.set(sIdx, map);
      }
      let info = map.get(b);
      if (!info) {
        info = {};
        map.set(b, info);
      }
      return info;
    };

    const matchFixture = (s: DiagramNode): DwvFixture | undefined => {
      const b = band(s);
      const byId = `${b}:${s.elementId ?? s.id}`;
      return (
        fixturesByKey.get(byId) ??
        Array.from(fixturesByKey.values()).find((f) => f.elementId !== null && f.elementId === s.elementId) ??
        Array.from(fixturesByKey.values()).find((f) => f.band === b && f.node.name.trim().toUpperCase() === s.name.trim().toUpperCase())
      );
    };

    const pickLargerVentSize = (sIdx: number, edge: DiagramEdge | undefined) => {
      if (!edge?.label) return;
      const cur = ventStackSizeByStack.get(sIdx);
      if (!cur || nominalInOfEdge(edge) > nominalInOfEdge(ventStackEdgeByStack.get(sIdx), cur)) {
        ventStackSizeByStack.set(sIdx, edge.label);
        ventStackEdgeByStack.set(sIdx, edge);
      }
    };

    const walkVentNodes = (list: readonly DiagramNode[], ownerVentRoot: DiagramNode | null) => {
      let lastEdge: DiagramEdge | undefined;
      for (const s of list) {
        if (s.role === "device") {
          if (s.lines.length === 0 && s.feed?.label) lastEdge = s.feed;
          if (s.children.length > 0) walkVentNodes(s.children, ownerVentRoot);
          continue;
        }
        const eff = s.feed?.label ? s.feed : (lastEdge ?? s.feed);
        lastEdge = undefined;
        if (s.role === "terminal") {
          if (isCapOrOpen(s)) {
            if (s.children.length > 0) walkVentNodes(s.children, ownerVentRoot);
            continue;
          }
          const match = matchFixture(s);
          if (match) {
            match.ventNode = s;
            match.ventEdge = eff;
            const sIdx = match.stackIndex;
            const vInfo = ensureVentFloor(sIdx, match.band);
            if (!vInfo.edge && eff) vInfo.edge = eff;
            if (!vInfo.size && eff?.label) vInfo.size = eff.label;
            if (ownerVentRoot && !ventRootByStack.has(sIdx)) ventRootByStack.set(sIdx, ownerVentRoot);
            pickLargerVentSize(sIdx, eff);
          } else if (eff?.label && /vtr|thru roof/i.test(s.name)) {
            for (const sIdx of stackList) pickLargerVentSize(sIdx, eff);
          }
          // CRITICAL: grafted vent stack nodes (e.g. THRU ROOF / vent-stack) carry upper-floor vent
          // branches (L-3, L-4) and VTR-1 inside `s.children` — ALWAYS recurse into children!
          if (s.children.length > 0) {
            walkVentNodes(s.children, ownerVentRoot);
          }
          continue;
        }
        if (eff?.label && s.service === "vent") {
          for (const sIdx of stackList) pickLargerVentSize(sIdx, eff);
        }
        if (s.children.length > 0) {
          walkVentNodes(s.children, ownerVentRoot);
        }
      }
    };

    for (const vr of attachedVentRoots) {
      const topSize = vr.children[0]?.feed?.label;
      const topEdge = vr.children[0]?.feed;
      walkVentNodes(vr.children, vr);
      for (const sIdx of stackList) {
        if (ventRootByStack.get(sIdx) === vr && topSize) {
          ventStackSizeByStack.set(sIdx, topSize);
          if (topEdge) ventStackEdgeByStack.set(sIdx, topEdge);
        }
      }
    }

    // Handle grafted vent subtrees (from `plumbing-graph.ts` rerootAt): prefer explicit VTR part (`VTR-1`) over generic `THRU ROOF`!
    for (const gv of graftedVentSubtrees) {
      let foundExplicitVtr: DiagramNode | null = null;
      let foundGenericVtr: DiagramNode | null = null;
      const findVtr = (nodesList: readonly DiagramNode[]) => {
        for (const n of nodesList) {
          const u = n.name.toUpperCase();
          if (n.role === "terminal" && !fixturesByKey.has(`${band(n)}:${n.elementId ?? n.id}`)) {
            if (u.includes("VTR") && !foundExplicitVtr) {
              foundExplicitVtr = n;
            } else if ((u.includes("THRU ROOF") || u.includes("VENT")) && !foundGenericVtr) {
              foundGenericVtr = n;
            }
          }
          if (n.children.length > 0) findVtr(n.children);
        }
      };
      findVtr(gv.ventNodes);
      const foundVtr = foundExplicitVtr ?? foundGenericVtr;
      const syntheticRoot: DiagramNode =
        foundVtr ??
        ({
          id: `vtr:${drainRoot.id}:${gv.hostFixtureId}`,
          elementId: null,
          kind: "equipment",
          labelKind: "equipment",
          name: "THRU ROOF",
          lines: [{ text: "VENT", bold: true }, { text: "THRU ROOF" }],
          levelId: effectiveLevels[0]?.id ?? null,
          service: "vent",
          role: "source",
          children: [],
        } as DiagramNode);

      // Attach host fixture itself as vented
      const hostFix = Array.from(fixturesByKey.values()).find((f) => f.elementId === gv.hostFixtureId);
      if (hostFix && !hostFix.ventNode) {
        const firstEdge = gv.ventNodes[0]?.feed;
        hostFix.ventNode = gv.ventNodes[0];
        hostFix.ventEdge = firstEdge;
        const vInfo = ensureVentFloor(hostFix.stackIndex, hostFix.band);
        if (!vInfo.edge && firstEdge) vInfo.edge = firstEdge;
        if (!vInfo.size && firstEdge?.label) vInfo.size = firstEdge.label;
        if (!ventRootByStack.has(hostFix.stackIndex)) ventRootByStack.set(hostFix.stackIndex, syntheticRoot);
        if (firstEdge?.label && !ventStackSizeByStack.has(hostFix.stackIndex)) {
          ventStackSizeByStack.set(hostFix.stackIndex, firstEdge.label);
          ventStackEdgeByStack.set(hostFix.stackIndex, firstEdge);
        }
      }
      walkVentNodes(gv.ventNodes, syntheticRoot);
    }

    // Build per-wing data structures
    const drainBand = band(drainRoot);
    const activeBands = new Set<number>([drainBand]);
    Array.from(fixturesByKey.values()).forEach((f) => activeBands.add(f.band));
    const sortedBands = Array.from(activeBands).sort((a, b) => b - a);
    const bottomBand = sortedBands[0] ?? drainBand;

    const wings: WingData[] = stackList.map((sIdx, wPos) => {
      const wingFixtures = Array.from(fixturesByKey.values()).filter((f) => f.stackIndex === sIdx);
      const fixturesByBand = new Map<number, DwvFixture[]>();
      for (const f of wingFixtures) {
        const arr = fixturesByBand.get(f.band) ?? [];
        arr.push(f);
        fixturesByBand.set(f.band, arr);
      }
      const sanFloorInfo = rawFloorInfoByStack.get(sIdx) ?? new Map<number, FloorSanInfo>();
      let maxFixtures = 1;
      Array.from(fixturesByBand.entries()).forEach(([b, list]) => {
        list.sort((a, bFix) => {
          return fixtureSortRank(a.fixtureClass) - fixtureSortRank(bFix.fixtureClass) || a.node.name.localeCompare(bFix.node.name, "en-US", { numeric: true });
        });
        maxFixtures = Math.max(maxFixtures, list.length);
        const sum = list.reduce((acc, f) => acc + parseNum(f.node.lines[1]?.text), 0);
        const info = sanFloorInfo.get(b) ?? { loadNum: 0, hasCap: false };
        info.loadNum = sum;
        sanFloorInfo.set(b, info);
      });
      const wingUpperBands = Array.from(fixturesByBand.keys())
        .filter((b) => b !== bottomBand)
        .sort((a, b) => b - a);
      const ventedBands = Array.from(fixturesByBand.entries())
        .filter(([, list]) => list.some((f) => f.ventNode !== undefined))
        .map(([b]) => b)
        .sort((a, b) => b - a);
      const ventRoot = ventRootByStack.get(sIdx) ?? (ventedBands.length > 0 ? attachedVentRoots[0] : undefined);
      return {
        stackIndex: sIdx,
        soilNumbers: isMultiStack && !anyNumbered ? [`${condensate ? dm.code : "S"}-${wPos + 1}`] : stackNumbers(wingFixtures.flatMap((f) => (f.band === bottomBand ? [] : [f.node]))),
        ventNumbers: isMultiStack && !anyNumbered ? [`V-${wPos + 1}`] : stackNumbers(wingFixtures.map((f) => f.ventNode)),
        fixturesByBand,
        sanFloorInfo,
        ventFloorInfo: ventFloorByStack.get(sIdx) ?? new Map<number, FloorVentInfo>(),
        upperBands: wingUpperBands,
        maxFixtures,
        hasVent: ventedBands.length > 0 && ventRoot !== undefined,
        ventedBands,
        ventRoot,
        ventStackSize: ventStackSizeByStack.get(sIdx),
        ventStackEdge: ventStackEdgeByStack.get(sIdx),
      };
    });

    // Compute clean horizontal column grid for this drainage system across all wings!
    let cursorX = originX;
    const coHeadX = cursorX;
    cursorX += 14;

    interface WingCoords {
      readonly wing: WingData;
      readonly firstFixX: number;
      readonly sanStackX: number | null;
      readonly ventStackX: number | null;
    }
    const col = opts.compact ? 16 : COL;
    const stackLane = opts.compact ? 14 : STACK_LANE;
    const wingGap = opts.compact ? 6 : 10;
    const wingCoords: WingCoords[] = [];

    for (const [wi, wing] of wings.entries()) {
      const firstFixX = cursorX + col / 2;
      cursorX += wing.maxFixtures * col;

      const sanStackX = wing.upperBands.length > 0 ? cursorX + (opts.compact ? 6 : 8) : null;
      if (sanStackX !== null) cursorX += stackLane;

      const ventStackX = wing.hasVent ? cursorX + (opts.compact ? 6 : 8) : null;
      if (ventStackX !== null) cursorX += stackLane + (opts.compact ? 2 : 4);

      wingCoords.push({ wing, firstFixX, sanStackX, ventStackX });
      if (wi < wings.length - 1) cursorX += wingGap;
    }

    const bwvX = backwaterValves.length > 0 ? cursorX + 6 : null;
    if (bwvX !== null) cursorX += 14;

    const giX = greaseInterceptorNode !== null ? cursorX + 12 : null;
    if (giX !== null) cursorX += 26;

    const coExitX = cursorX + 4;
    const sewerExitX = coExitX + 18;

    // Pre-compute live pinned positions for every fixture so building drain, upper branches, and branch vents stay seamlessly aligned on drag!
    // `cx0` is a fixture's column before its pin moves it.
    const liveFixPos = new Map<DwvFixture, { readonly cx0: number; readonly cx: number; readonly fBotY: number; readonly fTopY: number; readonly pinned: boolean }>();
    for (const wc of wingCoords) {
      for (const [b, list] of Array.from(wc.wing.fixturesByBand.entries())) {
        const baseBotY = fixtureBotY(b);
        for (const [i, f] of list.entries()) {
          const cx0 = wc.firstFixX + i * col;
          const p = pinOf(f.node);
          const cx = cx0 + p.x;
          const fBotY = baseBotY + p.y;
          liveFixPos.set(f, { cx0, cx, fBotY, fTopY: fBotY + BOX_H, pinned: isPinned(f.node) });
        }
      }
    }

    const livePosOf = (f: DwvFixture) => {
      const at = liveFixPos.get(f);
      if (!at) throw new Error(`The drainage riser has no place for ${f.node.name}.`);
      return at;
    };

    // 1. Draw Building Drain under bottomBand (solid horizontal line flowing RIGHT to outfall!)
    const mainY = sanBranchY(bottomBand);
    const bottomFixXs: number[] = [];
    for (const wc of wingCoords) {
      for (const f of wc.wing.fixturesByBand.get(bottomBand) ?? []) {
        bottomFixXs.push(livePosOf(f).cx);
      }
    }
    const outPin = pinOf(drainRoot);
    // A building drain has a cleanout at its head. A condensate main has one only where it is modeled, and otherwise starts at what first drains into it.
    const headCleanout = cleanouts.length > 0 || !condensate;
    const joinXs = [...bottomFixXs, ...wingCoords.flatMap((wc) => wc.sanStackX ?? [])];
    const mainStartX = headCleanout || joinXs.length === 0 ? Math.min(coHeadX, ...bottomFixXs) : Math.min(...joinXs);
    const baseMainEndX = bottomFixXs.length > 0 ? Math.max(sewerExitX, ...bottomFixXs) : sewerExitX;
    const outX = sewerExitX + outPin.x;
    const outY = mainY + outPin.y;
    const mainEndX = Math.max(baseMainEndX, outX);
    const sumDfu = wings.reduce(
      (acc, w) => acc + Array.from(w.sanFloorInfo.values()).reduce((s, info) => s + info.loadNum, 0),
      0,
    );
    const totalLoad = totalDfuNum > 0 ? totalDfuNum : sumDfu;

    // Draw building drain cleanly around inline GI / BWV symbols with zero pipe gaps
    let mainAnchorId = `${drainRoot.id}:main`;
    if (giX !== null && greaseInterceptorNode) {
      const giPin = pinOf(greaseInterceptorNode);
      const giLiveX = giX + giPin.x;
      const giLiveY = mainY + giPin.y;
      const preSeg = pipeOrtho(`${drainRoot.id}:main-pre`, "Building Drain", mainDrainEdge, { x: mainStartX, y: mainY }, { x: giLiveX - 9, y: giLiveY }, dm.dashed, dm.weight, dm.code);
      if (preSeg) mainAnchorId = preSeg.nodeId;
      const giStart = items.length;
      drawGreaseInterceptor(items, { x: giLiveX, y: giLiveY }, greaseInterceptorNode);
      nodes.push({ id: greaseInterceptorNode.id, kind: greaseInterceptorNode.kind, name: greaseInterceptorNode.name, center: round({ x: giX, y: mainY }), depth: 0 });
      if (!isPinned(greaseInterceptorNode)) ranges[greaseInterceptorNode.id] = [giStart, items.length];
      pipeOrtho(`${drainRoot.id}:main-post`, "Building Drain", mainDrainEdge, { x: giLiveX + 9, y: giLiveY }, { x: outX, y: outY }, dm.dashed, dm.weight, dm.code);
    } else {
      const mainSeg = pipeOrtho(`${drainRoot.id}:main`, "Building Drain", mainDrainEdge, { x: mainStartX, y: mainY }, { x: outX, y: outY }, dm.dashed, dm.weight, dm.code);
      if (mainSeg) mainAnchorId = mainSeg.nodeId;
      if (mainEndX > outX) {
        pipeSeg(`${drainRoot.id}:main-ext`, "Building Drain", mainDrainEdge, { x: outX, y: mainY }, { x: mainEndX, y: mainY }, dm.dashed, dm.weight, dm.code);
      }
    }

    if (bwvX !== null && backwaterValves[0]) {
      const bwv = backwaterValves[0];
      const bPin = pinOf(bwv);
      const bx = bwvX + bPin.x;
      const by = mainY + bPin.y;
      drawBackwaterValve(items, { x: bx, y: by }, bwv.id, bwv.name.toUpperCase().slice(0, 6));
      nodes.push({ id: bwv.id, kind: bwv.kind, name: bwv.name, center: round({ x: bwvX, y: mainY }), depth: 0 });
    }

    // Head & Exit Cleanouts (CO)
    const co1 = cleanouts[0];
    const co2 = cleanouts[1];
    if (headCleanout) drawCleanout(items, { x: mainStartX, y: mainY }, co1?.id ?? `co:${drainRoot.id}:head`, "CO");
    if (cleanouts.length > 1) {
      drawCleanout(items, { x: coExitX, y: mainY }, co2?.id ?? `co:${drainRoot.id}:exit`, "CO");
    }
    drawFlowArrow(items, { x: outX - 2, y: outY }, 1, drainRoot.id);

    // Main building drain size + DFU/GPM + slope cleanly BELOW the drain line (2 crisp lines when slope present, no dangling middot!)
    const mainLine1 = [
      showSize && mainDrainSize ? `${mainDrainSize} ${dm.code}` : "",
      (showLoad || showCapacity) && totalLoad > 0 ? formatLoadOrCapacity(totalLoad, drainRoot.service, showCapacity, mainDrainEdge, mainDrainSize, mainDrainSlope, { kind: "building_drain" }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const mainSlope = showSlope && mainDrainSlope ? mainDrainSlope : "";
    const mainLines = [mainLine1, mainSlope].filter(Boolean);
    if (mainLines.length > 0) {
      const firstFixX = wingCoords[0]?.firstFixX ?? mainStartX + 10;
      labelText(mainAnchorId, mainLines, { x: firstFixX, y: mainY - 2.2 }, 46, undefined, { x: firstFixX + 12, y: mainY });
    }

    // Outfall box & label at right end
    const outStart = items.length;
    items.push({
      shape: "polyline",
      points: [
        round({ x: outX - 1.5, y: outY - 1.5 }),
        round({ x: outX + 1.5, y: outY - 1.5 }),
        round({ x: outX + 1.5, y: outY + 1.5 }),
        round({ x: outX - 1.5, y: outY + 1.5 }),
      ],
      closed: true,
      weight: dm.weight,
      nodeId: drainRoot.id,
    });
    const outTitle = drainRoot.lines[0]?.text ?? drainRoot.service.replace(/_/g, " ").toUpperCase();
    const outfallMeta = outfallNode ? getPlumbingNodeMeta(outfallNode) : undefined;
    const outSub = outfallNode
      ? (() => {
          const base = outfallMeta?.outfallText ?? "TO SEWER";
          const tag = (outfallNode as DiagramNode).name.trim().toUpperCase();
          return !tag || tag === base ? base : `${base} (${tag})`;
        })()
      : greaseInterceptorNode && drainRoot.service === "grease_waste"
        ? `TO SEWER VIA ${(greaseInterceptorNode as DiagramNode).name.toUpperCase()}`
        : (drainRoot.lines[1]?.text ?? dm.defaultOutfall);
    items.push({
      shape: "text",
      at: round({ x: outX + 3.5, y: outY + 3.2 }),
      widthMm: 38,
      lines: [{ text: outTitle, bold: true }, { text: outSub }],
      nodeId: drainRoot.id,
      role: "equipment",
    });
    nodes.push({ id: drainRoot.id, kind: drainRoot.kind, name: drainRoot.name, center: round({ x: sewerExitX, y: mainY }), depth: 0 });
    if (!isPinned(drainRoot)) ranges[drainRoot.id] = [outStart, items.length];

    // 2. Draw each wing's floor branches, fixtures, vertical soil stack, and vertical vent stack!
    const roofBand = Math.max(0, effectiveLevels.length > 0 ? 0 : Math.min(...sortedBands));
    const roofY = floorY(roofBand);
    const vtrY = roofY + 2;

    for (const [wi, { wing, sanStackX, ventStackX }] of wingCoords.entries()) {

      // Compute live pinned VTR position BEFORE drawing floor branch vent headers so every floor's
      // horizontal dashed branch vent stays seamlessly attached when the VTR node is dragged!
      const vtrPin = wing.ventRoot ? pinOf(wing.ventRoot, true) : { x: 0, y: 0 };
      const vtrIsPinned = wing.ventRoot ? isPinned(wing.ventRoot) : false;
      const liveVentStackX = ventStackX !== null ? ventStackX + vtrPin.x : null;
      const liveVtrY = vtrY + vtrPin.y;

      for (const b of sortedBands) {
        const list = wing.fixturesByBand.get(b) ?? [];
        if (list.length === 0) continue;
        const fBotY0 = fixtureBotY(b);
        const sY = sanBranchY(b);
        const vY = ventHeaderY(b);
        const sInfo = wing.sanFloorInfo.get(b);
        const vInfo = wing.ventFloorInfo.get(b);

        // Upper floor horizontal drainage branch flowing cleanly into this wing's vertical soil stack — dynamically spans moved fixtures!
        if (b !== bottomBand && sanStackX !== null) {
          const liveXs = list.map((f) => livePosOf(f).cx);
          const leftX = Math.min(...liveXs, sanStackX);
          const rightX = Math.max(...liveXs, sanStackX);
          const brSeg = pipeSeg(`${drainRoot.id}:br:${wi}:${b}`, `L${b} ${dm.code} Branch`, sInfo?.edge, { x: leftX, y: sY }, { x: rightX, y: sY }, dm.dashed, dm.weight, dm.code);
          const brLine1 = [
            showSize && sInfo?.size ? `${sInfo.size} ${dm.code}` : "",
            (showLoad || showCapacity) && sInfo && sInfo.loadNum > 0
              ? formatLoadOrCapacity(sInfo.loadNum, drainRoot.service, showCapacity, sInfo.edge, sInfo.size, sInfo.slope, { kind: "branch" })
              : "",
          ]
            .filter(Boolean)
            .join(" · ");
          const brLines = [brLine1, showSlope && sInfo?.slope ? sInfo.slope : ""].filter(Boolean);
          if (brLines.length > 0) {
            labelText(brSeg?.nodeId ?? `${drainRoot.id}:br:${wi}:${b}`, brLines, { x: leftX + 2, y: sY - 2.2 }, 46, undefined, { x: (leftX + rightX) / 2, y: sY });
          }
          if (sInfo?.hasCap) {
            items.push({ shape: "line", points: [round({ x: leftX - 3, y: sY }), round({ x: leftX, y: sY })], weight: dm.weight, nodeId: `${drainRoot.id}:br:${wi}:${b}` });
            items.push({ shape: "line", points: [round({ x: leftX - 3, y: sY - 1.8 }), round({ x: leftX - 3, y: sY + 1.8 })], weight: "heavy", nodeId: `${drainRoot.id}:br:${wi}:${b}` });
          }
        }

        // Horizontal dashed branch vent header (>= 6" above flood rim) running right into this wing's LIVE vertical Vent Stack!
        const ventedOnFloor = list.filter((f) => f.ventNode !== undefined);
        if (ventedOnFloor.length > 0 && liveVentStackX !== null) {
          const vLiveXs = ventedOnFloor.map((f) => livePosOf(f).cx);
          const vLeftX = Math.min(...vLiveXs, liveVentStackX);
          const vRightX = Math.max(...vLiveXs, liveVentStackX);
          const vHdrSeg = pipeSeg(`${drainRoot.id}:vhdr:${wi}:${b}`, `L${b} Branch Vent`, vInfo?.edge, { x: vLeftX, y: vY }, { x: vRightX, y: vY }, true, "medium", "Vent");
          const vSize = vInfo?.size ?? (opts.units === "metric" ? nominalDnText(2 * 25.4) : '2"');
          labelText(vHdrSeg?.nodeId ?? `${drainRoot.id}:vhdr:${wi}:${b}`, [`${vSize} V`], { x: vLeftX + 2, y: vY + 4.4 }, 20, undefined, { x: (vLeftX + vRightX) / 2, y: vY });
        }

        // Draw each unique physical fixture on floor `b` ONCE
        for (const f of list) {
          const { cx0, cx, fBotY, fTopY, pinned } = livePosOf(f);
          const t0 = items.length;
          entries[f.node.id] = round({ x: cx, y: sY });

          // SOLID gravity drop DOWN from fixture bottom through floor slab into horizontal drain with 45° wye sweep glued cleanly onto the header!
          const dropSeg = pipeSeg(f.node.id, f.node.name, f.sanEdge, { x: cx, y: fBotY }, { x: cx, y: sY }, dm.dashed, dm.weight, dm.code);
          const wyeDir: 1 | -1 = b !== bottomBand && sanStackX !== null && cx > sanStackX ? -1 : 1;
          if (!dm.dashed) drawWyeSweep(items, cx, sY, wyeDir, f.node.id);
          if (showSize && f.sanEdge?.label) {
            labelText(dropSeg?.nodeId ?? f.node.id, [f.sanEdge.label], { x: cx + 1.6, y: (Math.min(fBotY, floorY(b)) + sY) / 2 + 1.4 }, 12);
          }

          // DASHED vertical vent rising UP from fixture top to horizontal branch vent header!
          if (f.ventNode) {
            const ventSeg = pipeSeg(f.ventNode.id, `${f.node.name} vent`, f.ventEdge, { x: cx, y: fTopY }, { x: cx, y: vY }, true, "medium", "Vent");
            if (showSize && f.ventEdge?.label) {
              labelText(ventSeg?.nodeId ?? f.ventNode.id, [f.ventEdge.label], { x: cx + 1.6, y: (fTopY + vY) / 2 + 1.4 }, 12);
            }
          }

          const boxLines = fixtureLines(f.node, opts.showFixtureLoads);
          // Storm Roof Drain funnel symbol vs standard crisp fixture box
          if (drainRoot.service === "storm" && f.fixtureClass === "roof_drain") {
            drawRoofDrainSymbol(items, cx, fBotY, f.node, boxLines);
            placedBoxes.push({ minX: cx - 8, maxX: cx + 8, minY: fBotY - 1, maxY: fBotY + 14 });
            nodes.push({ id: f.node.id, kind: f.node.kind, name: f.node.name, center: round({ x: cx0, y: fBotY0 + 3.5 }), depth: 0 });
          } else {
            items.push({
              shape: "polyline",
              points: [
                round({ x: cx - BOX_W / 2, y: fBotY }),
                round({ x: cx + BOX_W / 2, y: fBotY }),
                round({ x: cx + BOX_W / 2, y: fTopY }),
                round({ x: cx - BOX_W / 2, y: fTopY }),
              ],
              closed: true,
              weight: "medium",
              nodeId: f.node.id,
            });
            const textH = oneLineTextHeight(boxLines, BOX_W - 1.2);
            items.push({
              shape: "text",
              at: round({ x: cx - (BOX_W - 1.2) / 2, y: fBotY + (BOX_H + textH) / 2 - 0.5 }),
              widthMm: BOX_W - 1.2,
              lines: boxLines,
              nodeId: f.node.id,
              role: "equipment",
              align: "center",
            });
            placedBoxes.push({ minX: cx - BOX_W / 2 - 1, maxX: cx + BOX_W / 2 + 1, minY: fBotY - 1, maxY: fTopY + 1 });
            nodes.push({ id: f.node.id, kind: f.node.kind, name: f.node.name, center: round({ x: cx0, y: fBotY0 + BOX_H / 2 }), depth: 0 });
          }
          if (!pinned) ranges[f.node.id] = [t0, items.length];
        }
      }

      // 3. Wing's vertical Soil / Drain Stack connecting upper floor(s) down into Building Drain!
      const topSanBand = wing.upperBands.at(-1);
      if (sanStackX !== null && topSanBand !== undefined) {
        const yTop = sanBranchY(topSanBand);
        const stackEdge = stackBase.get(wing.stackIndex);
        const stackLoad = wing.upperBands.reduce((acc, b) => acc + (wing.sanFloorInfo.get(b)?.loadNum ?? 0), 0);
        const intervals = branchIntervals(wing.upperBands.flatMap((b) => effectiveLevels[b]?.elevationMm ?? []));
        const stackId = isMultiStack ? `${drainRoot.id}:stack:${wi + 1}` : `${drainRoot.id}:stack`;
        const stackSeg = pipeSeg(stackId, [condensate ? "Condensate Stack" : "Soil Stack", ...(wing.soilNumbers.length ? [wing.soilNumbers.join(", ")] : [])].join(" "), stackEdge, { x: sanStackX, y: yTop }, { x: sanStackX, y: mainY }, dm.dashed, dm.weight, dm.code);
        if (!dm.dashed) drawWyeSweep(items, sanStackX, mainY, 1, stackId);
        const stackLbl = [
          ...stackLines(wing.soilNumbers, showSize && stackEdge?.label ? `${stackEdge.label} ${dm.code}` : ""),
          (showLoad || showCapacity) && stackLoad > 0
            ? formatLoadOrCapacity(stackLoad, drainRoot.service, showCapacity, stackEdge, stackEdge?.label, stackEdge?.slope, { kind: "stack", intervals })
            : "",
        ].filter(Boolean);
        if (stackLbl.length > 0) {
          labelText(stackSeg?.nodeId ?? stackId, stackLbl, { x: sanStackX + 1.8, y: floorY(bottomBand) + 28 }, 34, undefined, { x: sanStackX, y: floorY(bottomBand) + 26 });
        }
      }

      // 4. Wing's vertical Dashed Vent Stack rising cleanly from lowest branch vent straight UP through ROOF to live pinned VTR!
      if (ventStackX !== null && liveVentStackX !== null && wing.ventRoot && wing.ventedBands.length > 0) {
        anyVentDrawn = true;
        const lowVentBand = Math.max(...wing.ventedBands);
        const yLow = ventHeaderY(lowVentBand);
        const vStart = items.length;
        const vStackId = isMultiStack ? `${drainRoot.id}:vstack:${wi + 1}` : `${drainRoot.id}:vstack`;
        entries[wing.ventRoot.id] = round({ x: liveVentStackX, y: yLow });
        const vStackSeg = pipeSeg(vStackId, wing.ventNumbers.length ? `Vent Stack ${wing.ventNumbers.join(", ")}` : isMultiStack ? "Vent Stack" : "Main Vent Stack", wing.ventStackEdge, { x: liveVentStackX, y: yLow }, { x: liveVentStackX, y: liveVtrY }, true, "medium", "Vent");
        drawVtrCap(items, { x: liveVentStackX, y: liveVtrY }, wing.ventRoot, wing.ventStackSize ?? '3"', false, placedBoxes);
        const vStackLbl = stackLines(wing.ventNumbers, wing.ventStackSize ? `${wing.ventStackSize} V` : '3" V');
        labelText(vStackSeg?.nodeId ?? vStackId, vStackLbl, { x: liveVentStackX + 2.0, y: (yLow + liveVtrY) / 2 + 2 }, 34, undefined, { x: liveVentStackX, y: (yLow + liveVtrY) / 2 });
        const ventRootId = wing.ventRoot.id;
        if (!nodes.some((n) => n.id === ventRootId)) {
          nodes.push({ id: wing.ventRoot.id, kind: wing.ventRoot.kind, name: wing.ventRoot.name, center: round({ x: ventStackX, y: vtrY }), depth: 0 });
          // Omit range when pinned so evaluate.ts does not double-shift or detach the VTR from its live vertical vent stack!
          if (!vtrIsPinned) ranges[wing.ventRoot.id] = [vStart, items.length];
        }
      }
    }

    // 4b. IPC 912 horizontal wet-vent engineering note using semantic fixture classification!
    if (drainRoot.service === "sanitary") {
      const wetVentedFixtures: string[] = [];
      for (const wc of wingCoords) {
        for (const b of sortedBands) {
          const list = wc.wing.fixturesByBand.get(b) ?? [];
          const hasDryVentedLav = list.some((f) => f.ventNode !== undefined && f.fixtureClass === "lavatory");
          if (!hasDryVentedLav) continue;
          for (const f of list) {
            if (!f.ventNode && f.fixtureClass === "water_closet") wetVentedFixtures.push(f.node.name.toUpperCase());
          }
        }
      }
      if (wetVentedFixtures.length > 0) {
        const noteText = `NOTE: ${wetVentedFixtures.join(", ")} HORIZONTALLY WET-VENTED VIA LAVATORY DRAINS PER IPC 912.`;
        items.push({
          shape: "text",
          at: round({ x: originX, y: mainY - 12.0 }),
          widthMm: Math.min(130, Math.max(90, noteText.length * 1.4)),
          lines: [{ text: noteText }],
          nodeId: `note:wet-vent:${drainRoot.id}`,
          role: "note",
        });
      }
    }

    originX = sewerExitX + 48;
  }

  const extentX = Math.max(originX, LEFT + 110);

  // 5. Dynamic ASPE Line-Type Legend cleanly in top-right open margin (>= 8 mm above ROOF datum line!)
  const legW = tightTextWidth(["SANITARY DRAIN (SAN)"], 22, 48);
  const legX = extentX - (legW + 18);
  const legendCount = drawnServices.size + (anyVentDrawn ? 1 : 0);
  let legY = floorY(0) + 10 + Math.max(0, legendCount - 1) * 6;
  for (const svc of Array.from(drawnServices)) {
    const dm = drainMetaOf(svc);
    items.push(
      { shape: "line", points: [round({ x: legX, y: legY }), round({ x: legX + 12, y: legY })], weight: dm.weight, ...(dm.dashed ? { dashed: true } : {}), nodeId: `legend:${svc}` },
      { shape: "text", at: round({ x: legX + 14, y: legY + 1.5 }), widthMm: legW, lines: [{ text: dm.legendLabel }], nodeId: `legend:${svc}`, role: "note" },
    );
    legY -= 6;
  }
  if (anyVentDrawn) {
    items.push(
      { shape: "line", points: [round({ x: legX, y: legY }), round({ x: legX + 12, y: legY })], weight: "medium", dashed: true, nodeId: "legend:vent" },
      { shape: "text", at: round({ x: legX + 14, y: legY + 1.5 }), widthMm: legW, lines: [{ text: "SANITARY VENT (V)" }], nodeId: "legend:vent", role: "note" },
    );
  }

  // 6. Floor datum lines & bold level names
  const rows = [...effectiveLevels.map((l) => l.name), ...(usedUnknown ? ["No level"] : [])];
  rows.forEach((name, i) => {
    const y = floorY(i);
    items.push({ shape: "line", points: [round({ x: 0, y }), round({ x: extentX, y })], weight: "thin", nodeId: "levels" });
    items.push({ shape: "text", at: round({ x: 0, y: y + oneLineTextHeight([{ text: name }], LEFT - 4) + 1 }), widthMm: LEFT - 4, lines: [{ text: name.toUpperCase(), bold: true }], nodeId: "levels", role: "note" });
  });

  const brokenItems = applyRiserCrossingBreaks(items, 2.6, ranges, 4.2);
  return { items: brokenItems, extent: oneLineItemsExtent(brokenItems), nodes, ranges, entries, pipes };
}
