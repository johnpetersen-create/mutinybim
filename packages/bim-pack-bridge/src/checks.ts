import { geometryAt, lengthText, unitSystemOf } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { sweptDiskArcs, sweptDiskBends, type BimElement, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import {
  decodeBridgeBearing,
  decodeBridgeDeckSegment,
  decodeBridgePile,
  decodeBridgeSubstructure,
  decodeBridgeTendon,
  type BridgeAssetMetadata,
  type BridgeTendonSpec,
} from "./elements";
import { BRIDGE_KIND, BRIDGE_LINT, BRIDGE_PACK_ID } from "./ids";

/**
 * Seven deterministic, incremental bridge engineering & ISO 19650 Asset Data lint rules:
 * 1. `bridge.uniclass_asset_data` — ISO 19650 Asset Data Dictionary (Uniclass 2015 + Asset ID)
 * 2. `bridge.pile_rock_socket` — pile founding toe depth into rockhead & horizontal eccentricity limit
 * 3. `bridge.tendon_min_radius` — post-tensioning duct/tendon minimum bend radius check
 * 4. `bridge.bearing_seating_level` — bearing temperature preset vs. movement range check
 * 5. `bridge.deck_clearance` — deck soffit vertical clearance headroom check
 * 6. `bridge.precamber_soffit` — soffit tolerance check
 * 7. `bridge.tendon_curvature` — estimated curvature of an unfilleted tendon
 */

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");
const UNICLASS_PATTERN = /^(Ac|Co|En|EF|Pr|SL|Ss|Te|PM|FI|Ro|ZZ|Ci)_[0-9]{2}(_[0-9]{2}){0,3}$/;

function emitPoint(
  ctx: RuleContext,
  el: BimElement,
  rule: string,
  severity: "error" | "warning",
  xMm: number,
  yMm: number,
  zMm: number,
  message: string,
): void {
  ctx.emit({
    rule,
    severity,
    elementIds: [el.id],
    at: { level: ctx.levelNameOf(el), x_ft: ft(xMm), y_ft: ft(yMm), z_ft: ft(zMm) },
    message,
  });
}

function metaOf(el: BimElement): { readonly meta?: BridgeAssetMetadata; readonly x: number; readonly y: number; readonly z: number } | null {
  const deck = decodeBridgeDeckSegment(el);
  if (deck) {
    const b = deck.bridgeDeck.boundsMm;
    return { meta: deck.bridgeDeck.meta, x: b ? (b.minX + b.maxX) / 2 : 0, y: b ? (b.minY + b.maxY) / 2 : 0, z: b?.minZ ?? 0 };
  }
  const sub = decodeBridgeSubstructure(el);
  if (sub) {
    const p = sub.bridgeSubstructure.baseOutlineMm?.[0];
    return { meta: sub.bridgeSubstructure.meta, x: p?.x ?? 0, y: p?.y ?? 0, z: sub.bridgeSubstructure.baseZMm };
  }
  const pile = decodeBridgePile(el);
  if (pile) {
    return { meta: pile.bridgePile.meta, x: pile.bridgePile.xMm, y: pile.bridgePile.yMm, z: pile.bridgePile.cutOffElevationMm };
  }
  const bearing = decodeBridgeBearing(el);
  if (bearing) {
    return { meta: bearing.bridgeBearing.meta, x: bearing.bridgeBearing.xMm, y: bearing.bridgeBearing.yMm, z: bearing.bridgeBearing.seatingElevationMm };
  }
  const tendon = decodeBridgeTendon(el);
  if (tendon) {
    const p = tendon.bridgeTendon.paths[0]?.pointsMm[0];
    return { meta: tendon.bridgeTendon.meta, x: p?.x ?? 0, y: p?.y ?? 0, z: p?.z ?? 0 };
  }
  return null;
}

const uniclassAssetDataRule: RuleDef = {
  id: BRIDGE_LINT.uniclassAssetData,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "error",
  title: "Bridge ISO 19650 Uniclass 2015 & Asset ID completeness",
  scope: "element",
  kinds: [BRIDGE_KIND.deckSegment, BRIDGE_KIND.substructure, BRIDGE_KIND.pile, BRIDGE_KIND.bearing, BRIDGE_KIND.tendon],
  run(ctx, el) {
    const info = metaOf(el);
    if (!info?.meta?.requireAssetData) return;
    if (!info.meta.assetId || info.meta.assetId.trim().length === 0) {
      emitPoint(ctx, el, BRIDGE_LINT.uniclassAssetData, "error", info.x, info.y, info.z, `Bridge element ${el.id} is missing a required Asset ID (ISO 19650 / ADD).`);
    }
    if (!info.meta.uniclassCode || !UNICLASS_PATTERN.test(info.meta.uniclassCode)) {
      emitPoint(
        ctx,
        el,
        BRIDGE_LINT.uniclassAssetData,
        "error",
        info.x,
        info.y,
        info.z,
        `Bridge element ${el.id} has missing or invalid Uniclass 2015 code "${info.meta.uniclassCode ?? ""}".`,
      );
    }
  },
};

const pileRockSocketRule: RuleDef = {
  id: BRIDGE_LINT.pileRockSocket,
  version: 2,
  pack: BRIDGE_PACK_ID,
  severity: "error",
  title: "Pile founding toe rock socket & as-built eccentricity",
  scope: "element",
  kinds: [BRIDGE_KIND.pile],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgePile(el);
    if (!rec) return;
    const p = rec.bridgePile;
    const toe = p.actualToeElevationMm ?? p.designToeElevationMm;
    if (p.requiredRockSocketMm && p.rockheadElevationMm === undefined) {
      emitPoint(
        ctx, el, BRIDGE_LINT.pileRockSocket, "warning", p.xMm, p.yMm, toe,
        `Pile ${p.mark} rock socket cannot be verified without a rockhead elevation.`,
      );
    } else if (p.rockheadElevationMm !== undefined && p.requiredRockSocketMm !== undefined) {
      // Vertical embedment is the part of the retained shaft below rockhead.
      // Excavation can put the cut-off below the original rock surface.
      const providedSocket = Math.max(0, Math.min(p.cutOffElevationMm, p.rockheadElevationMm) - toe);
      if (providedSocket < p.requiredRockSocketMm - 1e-6) {
        emitPoint(
          ctx,
          el,
          BRIDGE_LINT.pileRockSocket,
          "error",
          p.xMm,
          p.yMm,
          toe,
          `Pile ${p.mark} rock socket ${lengthText(providedSocket, units)} is less than required ${lengthText(p.requiredRockSocketMm, units, { round: "up" })} (toe ${lengthText(toe, units)} vs rockhead ${lengthText(p.rockheadElevationMm, units)}).`,
        );
      }
    }
    if (p.asBuiltEccentricityMm !== undefined) {
      const limit = p.maxEccentricityMm ?? 75;
      if (p.asBuiltEccentricityMm > limit + 1e-6) {
        emitPoint(
          ctx,
          el,
          BRIDGE_LINT.pileRockSocket,
          "error",
          p.xMm,
          p.yMm,
          p.cutOffElevationMm,
          `Pile ${p.mark} as-built horizontal eccentricity ${lengthText(p.asBuiltEccentricityMm, units)} exceeds tolerance ±${lengthText(limit, units, { round: "down" })}.`,
        );
      }
    }
  },
};

function minimumTendonRadiusMm(t: BridgeTendonSpec): number {
  return t.minBendRadiusMm ?? Math.max(1500, (t.ductDiameterMm ?? t.nominalDiameterMm * 3) * 40);
}

const tendonMinRadiusRule: RuleDef = {
  id: BRIDGE_LINT.tendonMinRadius,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "error",
  title: "Prestressing tendon minimum bend radius",
  scope: "element",
  kinds: [BRIDGE_KIND.tendon],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgeTendon(el);
    if (!rec) return;
    const t = rec.bridgeTendon;
    const minReq = minimumTendonRadiusMm(t);
    for (const path of t.paths) {
      const tight = sweptDiskArcs(path).find(arc => arc.radiusMm < minReq - 1e-6);
      if (tight) {
        const p = geometryAt(path.pointsMm, tight.start);
        emitPoint(
          ctx, el, BRIDGE_LINT.tendonMinRadius, "error", p.x, p.y, p.z,
          `Tendon ${t.mark} arc radius ${lengthText(tight.radiusMm, units)} is below minimum bend radius ${lengthText(minReq, units, { round: "up" })}.`,
        );
        continue;
      }
      if (path.filletRadiusMm === undefined) continue;
      // A short leg can limit the actual bend even when the requested radius is large.
      const { verts, filletAt } = sweptDiskBends(path);
      for (let i = 0; i < verts.length; i++) {
        const bend = filletAt(i);
        if (!bend || bend.effRadius >= minReq - 1e-6) continue;
        const p = geometryAt(verts, i);
        emitPoint(
          ctx,
          el,
          BRIDGE_LINT.tendonMinRadius,
          "error",
          p.x,
          p.y,
          p.z,
          `Tendon ${t.mark} fillet radius ${lengthText(bend.effRadius, units)} is below minimum bend radius ${lengthText(minReq, units, { round: "up" })}.`,
        );
        break;
      }
    }
  },
};

// Accepting a curvature estimate must never hide an error on an actual fillet.
const tendonCurvatureRule: RuleDef = {
  id: BRIDGE_LINT.tendonCurvature,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "warning",
  title: "Estimated prestressing tendon curvature",
  scope: "element",
  kinds: [BRIDGE_KIND.tendon],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgeTendon(el);
    if (!rec) return;
    const t = rec.bridgeTendon;
    const minReq = minimumTendonRadiusMm(t);
    for (const path of t.paths) {
      if (path.filletRadiusMm !== undefined) continue;
      const pts = path.pointsMm;
      // Skip interior display stations of arcs already checked at their actual radius.
      const arcs = sweptDiskArcs(path);
      let next = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        while (next < arcs.length && geometryAt(arcs, next).end <= i) next++;
        if (next < arcs.length && geometryAt(arcs, next).start < i) continue;
        const a = geometryAt(pts, i - 1);
        const b = geometryAt(pts, i);
        const c = geometryAt(pts, i + 1);
        const ab = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        const bc = Math.hypot(c.x - b.x, c.y - b.y, c.z - b.z);
        const ac = Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z);
        const ux = b.x - a.x;
        const uy = b.y - a.y;
        const uz = b.z - a.z;
        const vx = c.x - a.x;
        const vy = c.y - a.y;
        const vz = c.z - a.z;
        const crossLen = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (crossLen > 1e-3 && ab > 50 && bc > 50) {
          const R = (ab * bc * ac) / (2 * crossLen);
          if (R < minReq - 1e-3) {
            emitPoint(
              ctx,
              el,
              BRIDGE_LINT.tendonCurvature,
              "warning",
              b.x,
              b.y,
              b.z,
              `Tendon ${t.mark} local curvature radius ${lengthText(R, units)} is tighter than minimum ${lengthText(minReq, units, { round: "up" })}.`,
            );
            break;
          }
        }
      }
    }
  },
};

const bearingSeatingRule: RuleDef = {
  id: BRIDGE_LINT.bearingSeatingLevel,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "error",
  title: "Bridge bearing preset vs. movement range",
  scope: "element",
  kinds: [BRIDGE_KIND.bearing],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgeBearing(el);
    if (!rec) return;
    const b = rec.bridgeBearing;
    if (b.dof === "fixed" && b.presetOffsetMm !== undefined && Math.abs(b.presetOffsetMm) > 1e-3) {
      emitPoint(
        ctx,
        el,
        BRIDGE_LINT.bearingSeatingLevel,
        "error",
        b.xMm,
        b.yMm,
        b.seatingElevationMm,
        `Fixed bearing ${b.mark} cannot have a non-zero temperature preset offset (${lengthText(b.presetOffsetMm, units)}).`,
      );
    }
    if (b.maxMovementMm !== undefined && b.presetOffsetMm !== undefined && Math.abs(b.presetOffsetMm) > b.maxMovementMm) {
      emitPoint(
        ctx,
        el,
        BRIDGE_LINT.bearingSeatingLevel,
        "error",
        b.xMm,
        b.yMm,
        b.seatingElevationMm,
        `Bearing ${b.mark} preset offset ${lengthText(b.presetOffsetMm, units)} exceeds maximum movement capacity ±${lengthText(b.maxMovementMm, units, { round: "down" })}.`,
      );
    }
  },
};

const deckClearanceRule: RuleDef = {
  id: BRIDGE_LINT.deckClearance,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "error",
  title: "Bridge deck soffit vertical clearance",
  scope: "element",
  kinds: [BRIDGE_KIND.deckSegment],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgeDeckSegment(el);
    if (!rec) return;
    const d = rec.bridgeDeck;
    if (d.minClearanceMm === undefined || d.soffitElevationMm === undefined || d.groundReferenceElevationMm === undefined) return;
    const provided = d.soffitElevationMm - d.groundReferenceElevationMm;
    if (provided < d.minClearanceMm - 1e-3) {
      const b = d.boundsMm;
      emitPoint(
        ctx,
        el,
        BRIDGE_LINT.deckClearance,
        "error",
        b ? (b.minX + b.maxX) / 2 : 0,
        b ? (b.minY + b.maxY) / 2 : 0,
        d.soffitElevationMm,
        `Deck "${d.name}" soffit headroom ${lengthText(provided, units)} is below required clearance ${lengthText(d.minClearanceMm, units, { round: "up" })}.`,
      );
    }
  },
};

const precamberSoffitRule: RuleDef = {
  id: BRIDGE_LINT.precamberSoffit,
  version: 1,
  pack: BRIDGE_PACK_ID,
  severity: "warning",
  title: "Bridge deck soffit deviation vs. design precamber",
  scope: "element",
  kinds: [BRIDGE_KIND.deckSegment],
  run(ctx, el) {
    const units = unitSystemOf(ctx.model);
    const rec = decodeBridgeDeckSegment(el);
    if (!rec) return;
    const d = rec.bridgeDeck;
    if (d.soffitElevationMm === undefined || d.designSoffitElevationMm === undefined) return;
    const delta = d.soffitElevationMm - d.designSoffitElevationMm;
    const limit = d.maxSoffitDeviationMm ?? 25;
    if (Math.abs(delta) > limit + 1e-3) {
      const b = d.boundsMm;
      emitPoint(
        ctx,
        el,
        BRIDGE_LINT.precamberSoffit,
        "warning",
        b ? (b.minX + b.maxX) / 2 : 0,
        b ? (b.minY + b.maxY) / 2 : 0,
        d.soffitElevationMm,
        `Deck "${d.name}" soffit elevation ${lengthText(d.soffitElevationMm, units)} deviates by ${lengthText(delta, units)} from design precamber ${lengthText(d.designSoffitElevationMm, units)} (limit ±${lengthText(limit, units, { round: "down" })}).`,
      );
    }
  },
};

export const BRIDGE_LINT_RULES: readonly RuleDef[] = [
  uniclassAssetDataRule,
  pileRockSocketRule,
  tendonMinRadiusRule,
  tendonCurvatureRule,
  bearingSeatingRule,
  deckClearanceRule,
  precamberSoffitRule,
];
