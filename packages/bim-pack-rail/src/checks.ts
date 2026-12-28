import { elementsAabb, evaluateAlignmentFrame, evaluateHorizontal2d, lengthText, stockSizeText, unitSystemOf } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { wireMatchesAlignment } from "./wire-geometry";
import { cantBalance } from "./cant";
import { alignment3dLengthMm, alignmentSampleDistances, evaluateCant, kindRowOf, type BimElement, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import {
  kinematicGaugeSection,
  decodeRailClearanceEnvelope,
  decodeRailOleStructure,
  decodeRailOleWire,
  decodeRailSignalingAsset,
  decodeRailTrackCorridor,
  decodeRailTurnout,
  findAlignmentSpec,
  type RailAssetMetadata,
} from "./elements";
import { RAIL_CLASS, RAIL_KIND, RAIL_LINT, RAIL_PACK_ID } from "./ids";

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");
const UNICLASS_RE = /^(Ac|Co|En|EF|Pr|SL|Ss|Te|PM|FI|Ro|ZZ|Ci)_[0-9]{2}(_[0-9]{2}){0,3}$/;

function emitPoint(
  ctx: RuleContext,
  el: BimElement,
  rule: string,
  severity: "error" | "warning",
  xMm: number,
  yMm: number,
  zMm: number,
  message: string,
  subject?: string,
): void {
  ctx.emit({
    ...(subject ? { subject } : {}),
    rule,
    severity,
    elementIds: [el.id],
    at: { level: ctx.levelNameOf(el), x_ft: ft(xMm), y_ft: ft(yMm), z_ft: ft(zMm) },
    message,
  });
}

interface ObstacleBox {
  readonly id: string;
  readonly label: string;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

// Only the supported structure kinds are in scope. Ask the kernel for
// their actual solid extents, including battered tops and imported meshes.
const STRUCTURE_KINDS = new Set<string>(["bridge.deck_segment", "bridge.substructure"]);

function extractObstacleBox(ctx: RuleContext, el: BimElement): ObstacleBox | null {
  if (STRUCTURE_KINDS.has(el.kind)) {
    const box = elementsAabb(ctx.model, [el.id], { solidOnly: true });
    return box ? {
      id: el.id, label: kindRowOf(el.kind)?.tagText?.(el, ctx.model.elements, unitSystemOf(ctx.model)) ?? ctx.name(el.id),
      minX: box.min.x, minY: box.min.y, minZ: box.min.z,
      maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z,
    } : null;
  }

  const signal = decodeRailSignalingAsset(el)?.railSignal;
  if (signal && (signal.category === "signal" || signal.category === "lineside_cabinet" || signal.category === "telecom_mast")) {
    // Balises, axle counters and train protection equipment are deliberately track-mounted.
    const hw = signal.widthMm / 2;
    const hd = signal.depthMm / 2;
    return {
      id: el.id, label: signal.mark,
      minX: signal.xMm - hw, maxX: signal.xMm + hw, minY: signal.yMm - hd, maxY: signal.yMm + hd,
      minZ: signal.zMm, maxZ: signal.zMm + signal.heightMm,
    };
  }
  const ole = decodeRailOleStructure(el);
  if (ole) {
    const o = ole.railOle;
    const hw = (o.mastWidthMm ?? 320) / 2;
    return {
      id: el.id,
      label: o.mark,
      minX: o.xMm - hw,
      maxX: o.xMm + hw,
      minY: o.yMm - hw,
      maxY: o.yMm + hw,
      minZ: o.baseZMm,
      maxZ: o.baseZMm + o.mastHeightMm,
    };
  }

  return null;
}

// A stored corridor can outlive its axis or extend beyond a shortened one.
// Sampling a clipped interval must not clear the unsampled part.
function checkedAlignment(
  ctx: RuleContext, el: BimElement, rule: string,
  span: { readonly alignmentId?: string; readonly startDistanceMm: number; readonly endDistanceMm: number; readonly name: string },
) {
  const alignment = findAlignmentSpec(ctx.model.elements, span.alignmentId);
  if (alignment && span.startDistanceMm >= 0 && span.endDistanceMm > span.startDistanceMm &&
      span.endDistanceMm <= alignment3dLengthMm(alignment) + 0.001) return alignment;
  const check = rule === RAIL_LINT.cantDeficiency ? "track cant" : "kinematic clearance";
  emitPoint(ctx, el, rule, "warning", 0, 0, 0,
    `Cannot verify ${check} for "${span.name}". Check the alignment and full station range.`, "alignment");
  return null;
}

const kinematicClearanceRule: RuleDef = {
  id: RAIL_LINT.kinematicClearance,
  version: 3,
  pack: RAIL_PACK_ID,
  severity: "error",
  title: "Kinematic structure-gauge clearance clash",
  scope: "element",
  kinds: [RAIL_KIND.clearanceEnvelope],
  run(ctx, el): void {
    const units = unitSystemOf(ctx.model);
    const rec = decodeRailClearanceEnvelope(el);
    if (!rec) return;
    const env = rec.railEnvelope;
    const alignment = checkedAlignment(ctx, el, RAIL_LINT.kinematicClearance, env);
    if (!alignment) return;

    const obstacles = ctx.once("rail.kinematic_clearance.obstacles", () => {
      const boxes: ObstacleBox[] = [];
      for (const cand of Object.values(ctx.model.elements)) {
        const box = extractObstacleBox(ctx, cand);
        if (box) boxes.push(box);
      }
      return boxes;
    });
    if (obstacles.length === 0) return;

    const stepMm = Math.max(1000, env.stepMm ?? 5000);
    const count = Math.max(2, Math.ceil((env.endDistanceMm - env.startDistanceMm) / stepMm) + 1);
    if (!Number.isFinite(count) || count > 100_000) {
      emitPoint(ctx, el, RAIL_LINT.kinematicClearance, "warning", 0, 0, 0, "Cannot verify clearance with invalid or excessive station count.");
      return;
    }
    const reportedObstacles = new Set<string>();

    // Spatial XY grid over obstacle AABBs (50 m cells) so clearance checks scale O(stations) on 20 km corridors.
    const CELL_MM = 50_000;
    const grid = new Map<string, ObstacleBox[]>();
    const oversized: ObstacleBox[] = [];
    const tooWide = (x0: number, x1: number, y0: number, y1: number) =>
      ![x0,x1,y0,y1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (y1 - y0 + 1) > 4096;
    for (const ob of obstacles) {
      if (!ctx.coexists(el.id, ob.id)) continue;
      const x0 = Math.floor(ob.minX / CELL_MM);
      const x1 = Math.floor(ob.maxX / CELL_MM);
      const y0 = Math.floor(ob.minY / CELL_MM);
      const y1 = Math.floor(ob.maxY / CELL_MM);
      if (tooWide(x0,x1,y0,y1)) {
        oversized.push(ob);
        continue;
      }
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          let cell = grid.get(key);
          if (!cell) {
            cell = [];
            grid.set(key, cell);
          }
          cell.push(ob);
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const s = env.startDistanceMm + ((env.endDistanceMm - env.startDistanceMm) * i) / (count - 1);
      const frame = evaluateAlignmentFrame(alignment, s, { cantMode: "follow" });
      const { hw, topZ, versineMm, baseZ, shoulderZ, roofChamferW } = kinematicGaugeSection(env, alignment, s);
      // Stations are horizontal distances. Project the actual interval onto the
      // graded tangent and stop at both end planes, even on sub-step spans.
      const planScale = Math.hypot(frame.tangent.x, frame.tangent.y);
      const halfStep = (env.endDistanceMm - env.startDistanceMm) / (2 * (count - 1) * planScale);
      const startLon = i === 0 ? 0 : -halfStep;
      const endLon = i === count - 1 ? 0 : halfStep;
      const ox = frame.origin.x;
      const oy = frame.origin.y;
      const oz = frame.origin.z;

      const pad = Math.max(hw, topZ) + halfStep + 1000;
      const gx0 = Math.floor((ox - pad) / CELL_MM);
      const gx1 = Math.floor((ox + pad) / CELL_MM);
      const gy0 = Math.floor((oy - pad) / CELL_MM);
      const gy1 = Math.floor((oy + pad) / CELL_MM);
      if (tooWide(gx0,gx1,gy0,gy1)) {
        emitPoint(ctx, el, RAIL_LINT.kinematicClearance, "warning", ox, oy, oz, "Cannot verify clearance outside the supported station grid.");
        return;
      }
      const visitedStation = new Set<string>();

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const local = grid.get(`${gx},${gy}`);
          const cell = oversized.length && gx === gx0 && gy === gy0 ? oversized.concat(local ?? []) : local;
          if (!cell) continue;
          for (const ob of cell) {
            if (reportedObstacles.has(ob.id) || visitedStation.has(ob.id)) continue;
            visitedStation.add(ob.id);
            if (ob.maxX < ox - pad || ob.minX > ox + pad || ob.maxY < oy - pad || ob.minY > oy + pad || ob.maxZ < oz - 500 || ob.minZ > oz + topZ + 1000) {
              continue;
            }
            let minLon = Infinity;
            let maxLon = -Infinity;
            let minLat = Infinity;
            let maxLat = -Infinity;
            let minVert = Infinity;
            let maxVert = -Infinity;
            for (const x of [ob.minX, ob.maxX]) {
              for (const y of [ob.minY, ob.maxY]) {
                for (const z of [ob.minZ, ob.maxZ]) {
                  const dx = x - ox;
                  const dy = y - oy;
                  const dz = z - oz;
                  const lon = dx * frame.tangent.x + dy * frame.tangent.y + dz * frame.tangent.z;
                  const lat = dx * frame.lateral.x + dy * frame.lateral.y + dz * frame.lateral.z;
                  const vert = dx * frame.up.x + dy * frame.up.y + dz * frame.up.z;
                  if (lon < minLon) minLon = lon;
                  if (lon > maxLon) maxLon = lon;
                  if (lat < minLat) minLat = lat;
                  if (lat > maxLat) maxLat = lat;
                  if (vert < minVert) minVert = vert;
                  if (vert > maxVert) maxVert = vert;
                }
              }
            }
            if (maxLon < startLon || minLon > endLon || maxVert < baseZ || minVert > topZ) continue;
            // The profile narrows monotonically above the shoulder. The lowest
            // point of the projected box sees the widest intersecting section.
            const fraction = Math.max(0, minVert - shoulderZ) / (topZ - shoulderZ);
            const limit = hw - fraction * (hw - roofChamferW);
            if (maxLat >= -limit && minLat <= limit) {
              reportedObstacles.add(ob.id);
              const latIntrusion = Math.round(Math.min(limit, maxLat) - Math.max(-limit, minLat));
              const vertIntrusion = Math.round(Math.min(topZ, maxVert) - Math.max(baseZ, minVert));
              emitPoint(
                ctx,
                el,
                RAIL_LINT.kinematicClearance,
                "error",
                ox,
                oy,
                oz,
                `Check clearance. Bounds of "${ob.label}" (${ob.id}) overlap ${env.gaugeStandard} kinematic envelope "${env.name}" at s=${(s / 1000).toFixed(1)} m (half-width ${lengthText(hw, units)} incl. ${lengthText(versineMm, units)} curve throw, height ${lengthText(topZ, units)}; lat overlap ${lengthText(latIntrusion, units)}, vert overlap ${lengthText(vertIntrusion, units)}).`,
              );
            }
          }
        }
      }
    }
  },
};

const cantDeficiencyRule: RuleDef = {
  id: RAIL_LINT.cantDeficiency,
  version: 3,
  pack: RAIL_PACK_ID,
  severity: "error",
  title: "Track cant deficiency / applied cant limit",
  scope: "element",
  kinds: [RAIL_KIND.trackCorridor],
  run(ctx, el): void {
    const units = unitSystemOf(ctx.model);
    const rec = decodeRailTrackCorridor(el);
    if (!rec) return;
    const t = rec.railTrack;
    const alignment = checkedAlignment(ctx, el, RAIL_LINT.cantDeficiency, t);
    if (!alignment) return;

    const maxDefMm = t.maxCantDeficiencyMm ?? 110;
    const maxAppliedCantMm = 180;
    const railHeadDistMm = alignment.railHeadDistanceMm ?? t.gaugeMm + 65;
    const vKmh = t.designSpeedKmh;
    const samples = Math.max(5, Math.min(80, Math.ceil((t.endDistanceMm - t.startDistanceMm) / 5000)));
    // The uniform budget controls intermediate stations. Preserve all curve
    // and transition boundaries, where even a brief cant peak can govern.
    const stations = alignmentSampleDistances(alignment, (t.endDistanceMm - t.startDistanceMm) / samples, {
      startDistMm: t.startDistanceMm, endDistMm: t.endDistanceMm,
    });
    let worstDef = 0;
    let worstDefStationMm = t.startDistanceMm;
    let worstDefRadiusM = 0;
    let worstCant = 0;

    let worstCantStationMm = t.startDistanceMm;
    for (const s of stations) {
      const h = evaluateHorizontal2d(alignment.horizontal, s);
      const { cantMm } = evaluateCant(alignment.cant, railHeadDistMm, s);
      if (Math.abs(cantMm) > worstCant) {
        worstCant = Math.abs(cantMm);
        worstCantStationMm = s;
      }

      const absK = Math.abs(h.curvaturePerMm);
      if (absK > 1e-11) {
        const radiusM = 1 / absK / 1000;
        // Alignment cant is left minus right. A positive curvature turns
        // left, so only a higher right rail reduces the deficiency.
        const outsideRiseMm = -Math.sign(h.curvaturePerMm) * cantMm;
        const defMm = cantBalance(vKmh, radiusM, outsideRiseMm, railHeadDistMm).deficiencyMm;
        if (defMm > worstDef) {
          worstDef = defMm;
          worstDefStationMm = s;
          worstDefRadiusM = radiusM;
        }
      }
    }

    if (worstCant > maxAppliedCantMm + 1e-6) {
      const pt = evaluateAlignmentFrame(alignment, worstCantStationMm).origin;
      emitPoint(
        ctx,
        el,
        RAIL_LINT.cantDeficiency,
        "error",
        pt.x,
        pt.y,
        pt.z,
        `Track "${t.name}" applied cant ${stockSizeText(worstCant, units)} exceeds maximum ${stockSizeText(maxAppliedCantMm, units)}.`,
      );
    }
    if (worstDef > maxDefMm + 1e-6) {
      const pt = evaluateAlignmentFrame(alignment, worstDefStationMm).origin;
      emitPoint(
        ctx,
        el,
        RAIL_LINT.cantDeficiency,
        "error",
        pt.x,
        pt.y,
        pt.z,
        `Track "${t.name}" cant deficiency ${stockSizeText(worstDef, units)} at s=${(worstDefStationMm / 1000).toFixed(1)} m (V=${vKmh} km/h, R=${Math.round(worstDefRadiusM)} m) exceeds limit ${stockSizeText(maxDefMm, units)}.`,
      );
    }
  },
};

const oleStaggerHeightRule: RuleDef = {
  id: RAIL_LINT.oleStaggerHeight,
  version: 3,
  pack: RAIL_PACK_ID,
  severity: "error",
  title: "OLE contact wire height and stagger envelope",
  scope: "element",
  kinds: [RAIL_KIND.oleWire],
  run(ctx, el): void {
    const units = unitSystemOf(ctx.model);
    const rec = decodeRailOleWire(el);
    if (!rec || rec.classId === RAIL_CLASS.oleCatenaryWire) return;
    const w = rec.railWire;
    const p0 = w.paths[0]?.pointsMm[0] ?? { x: 0, y: 0, z: w.contactHeightMm ?? 0 };
    if (w.contactHeightMm === undefined || w.staggerMm === undefined) {
      emitPoint(ctx, el, RAIL_LINT.oleStaggerHeight, "warning", p0.x, p0.y, p0.z,
        `Cannot verify contact height and stagger for OLE span "${w.name}" without track-relative measurements.`);
      return;
    }
    const maxStagger = w.maxStaggerMm ?? 300;
    const minH = w.minContactHeightMm ?? 4700;
    const maxH = w.maxContactHeightMm ?? 5800;
    // Keep an explicit violation visible even if the source cannot be verified.
    // In-range claims require an independent match to the positioning axis.
    if (Math.abs(w.staggerMm) <= maxStagger && w.contactHeightMm >= minH && w.contactHeightMm <= maxH &&
        !wireMatchesAlignment(w, findAlignmentSpec(ctx.model.elements, w.alignmentId))) {
      emitPoint(ctx, el, RAIL_LINT.oleStaggerHeight, "warning", p0.x, p0.y, p0.z,
        `Cannot verify contact height and stagger for OLE span "${w.name}". Check the wire geometry, positioning alignment and stated offsets.`);
      return;
    }
    // The lint engine deduplicates by rule, element and subject. Reviewing
    // one limit must never hide or acknowledge a violation of the other.
    if (Math.abs(w.staggerMm) > maxStagger) {
      emitPoint(
        ctx,
        el,
        RAIL_LINT.oleStaggerHeight,
        "error",
        p0.x,
        p0.y,
        p0.z,
        `OLE span "${w.name}" stagger ±${lengthText(w.staggerMm, units)} exceeds pantograph dewirement limit ±${lengthText(maxStagger, units, { round: "down" })}.`,
        "stagger",
      );
    }
    if (w.contactHeightMm < minH || w.contactHeightMm > maxH) {
      emitPoint(
        ctx,
        el,
        RAIL_LINT.oleStaggerHeight,
        "error",
        p0.x,
        p0.y,
        p0.z,
        `OLE span "${w.name}" contact wire height ${lengthText(w.contactHeightMm, units)} is outside [${lengthText(minH, units, { round: "up" })}, ${lengthText(maxH, units, { round: "down" })}].`,
        "contact_height",
      );
    }
  },
};

function metaOf(el: BimElement): { readonly meta?: RailAssetMetadata; readonly x: number; readonly y: number; readonly z: number } | null {
  const tr = decodeRailTrackCorridor(el);
  if (tr) return { meta: tr.railTrack.meta, x: 0, y: 0, z: 0 };
  const to = decodeRailTurnout(el);
  if (to) return { meta: to.railTurnout.meta, x: to.railTurnout.xMm, y: to.railTurnout.yMm, z: to.railTurnout.zMm };
  const ole = decodeRailOleStructure(el);
  if (ole) return { meta: ole.railOle.meta, x: ole.railOle.xMm, y: ole.railOle.yMm, z: ole.railOle.baseZMm };
  const wire = decodeRailOleWire(el);
  if (wire) {
    const p = wire.railWire.paths[0]?.pointsMm[0];
    return { meta: wire.railWire.meta, x: p?.x ?? 0, y: p?.y ?? 0, z: p?.z ?? 0 };
  }
  const sig = decodeRailSignalingAsset(el);
  if (sig) return { meta: sig.railSignal.meta, x: sig.railSignal.xMm, y: sig.railSignal.yMm, z: sig.railSignal.zMm };
  const env = decodeRailClearanceEnvelope(el);
  if (env) return { meta: env.railEnvelope.meta, x: 0, y: 0, z: 0 };
  return null;
}

const uniclassAssetDataRule: RuleDef = {
  id: RAIL_LINT.uniclassAssetData,
  version: 1,
  pack: RAIL_PACK_ID,
  severity: "error",
  title: "Railway ISO 19650 / Uniclass asset metadata",
  scope: "element",
  kinds: [
    RAIL_KIND.trackCorridor,
    RAIL_KIND.turnout,
    RAIL_KIND.oleStructure,
    RAIL_KIND.oleWire,
    RAIL_KIND.signalingAsset,
    RAIL_KIND.clearanceEnvelope,
  ],
  run(ctx, el): void {
    const info = metaOf(el);
    if (!info?.meta?.requireAssetData) return;
    if (!info.meta.assetId || info.meta.assetId.trim().length < 3) {
      emitPoint(ctx, el, RAIL_LINT.uniclassAssetData, "error", info.x, info.y, info.z, `Railway asset ${el.id} is missing a required ISO 19650 Asset ID.`);
    }
    if (!info.meta.uniclassCode || !UNICLASS_RE.test(info.meta.uniclassCode.trim())) {
      emitPoint(
        ctx,
        el,
        RAIL_LINT.uniclassAssetData,
        "error",
        info.x,
        info.y,
        info.z,
        `Railway asset ${el.id} has missing or malformed Uniclass 2015 code "${info.meta.uniclassCode ?? ""}".`,
      );
    }
  },
};

export const RAIL_LINT_RULES: readonly RuleDef[] = [
  kinematicClearanceRule,
  cantDeficiencyRule,
  oleStaggerHeightRule,
  uniclassAssetDataRule,
];
