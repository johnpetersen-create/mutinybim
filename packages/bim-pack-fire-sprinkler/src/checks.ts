// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type BimElement, type RunPoint } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { FIRE_SPRINKLER_LINT, FIRE_SPRINKLER_PACK_ID } from "./ids";
import { readSprinklerHead } from "./heads";
import {
  MAX_WALL_DISTANCE_CLAUSE,
  MIN_BRANCH_PIPE_CLAUSE,
  MIN_BRANCH_PIPE_MM,
  MIN_HEAD_SPACING_CLAUSE,
  ftToMm,
  MIN_WALL_DISTANCE_CLAUSE,
} from "./nfpa13";
import { analyzeFireSprinklerNetwork, isDryOrPreactionService, isFireSprinklerService } from "./services";
import { sprinklerSpatialIndexOf } from "./spaces";

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");

function clipMessage(text: string): string {
  return text.length <= 160 ? text : `${text.slice(0, 157)}...`;
}

function emitAt(
  ctx: RuleContext,
  el: BimElement,
  rule: string,
  severity: "error" | "warning",
  elementIds: readonly string[],
  at: RunPoint,
  message: string,
): void {
  ctx.emit({
    rule,
    severity,
    elementIds,
    at: { level: ctx.levelNameOf(el), x_ft: ft(at.x), y_ft: ft(at.y), z_ft: ft(at.z), hasPoint: true },
    message: clipMessage(message),
  });
}

function spaceCentroid(outline: readonly { readonly x: number; readonly y: number }[]): { readonly x: number; readonly y: number } {
  if (outline.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of outline) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / outline.length, y: sy / outline.length };
}

function fmtArea(areaFt2: number, unitSystem: "imperial" | "metric"): string {
  if (unitSystem === "metric") {
    const m2 = to(qty("area", areaFt2, "ft2"), "m2");
    return `${m2.toFixed(1)} m²`;
  }
  return `${areaFt2.toFixed(1)} ft²`;
}

/**
 * 1. NFPA 13 Table 10.2.4.2.1(a)/(b)/(c) & §10.2.4.2 — Maximum spacing between adjacent sprinklers.
 */
export const FIRE_SPRINKLER_MAX_SPACING_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.maxHeadSpacing,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Sprinkler head spacing exceeds NFPA 13 maximum (Table 10.2.4.2.1)",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.effectiveLimits || evalRes.overSpacedPairs.length === 0) return;

    const unitSys = unitSystemOf(ctx.model);
    const lim = evalRes.effectiveLimits;
    for (const pair of evalRes.overSpacedPairs) {
      const mid: RunPoint = {
        x: (pair.a.position.x + pair.b.position.x) / 2,
        y: (pair.a.position.y + pair.b.position.y) / 2,
        z: (pair.a.offsetMm + pair.b.offsetMm) / 2,
      };
      emitAt(
        ctx,
        el,
        FIRE_SPRINKLER_LINT.maxHeadSpacing,
        "error",
        [el.id, pair.a.id, pair.b.id],
        mid,
        `${pair.a.mark}–${pair.b.mark} spacing ${lengthText(pair.distanceMm, unitSys)} exceeds ${lengthText((pair.limits ?? lim).maxSpacingMm, unitSys)} max (${(pair.limits ?? lim).spacingClause}).`,
      );
    }
  },
};

/**
 * 2. NFPA 13 §10.2.5.4 — Minimum 6 ft (1.8 m) spacing between sprinklers to prevent cold soldering.
 */
export const FIRE_SPRINKLER_MIN_SPACING_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.minHeadSpacing,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "warning",
  title: "Sprinkler heads closer than their cold-soldering spacing",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.effectiveLimits || evalRes.coldSolderPairs.length === 0) return;

    const unitSys = unitSystemOf(ctx.model);
    const lim = evalRes.effectiveLimits;
    for (const pair of evalRes.coldSolderPairs) {
      const mid: RunPoint = {
        x: (pair.a.position.x + pair.b.position.x) / 2,
        y: (pair.a.position.y + pair.b.position.y) / 2,
        z: (pair.a.offsetMm + pair.b.offsetMm) / 2,
      };
      emitAt(
        ctx,
        el,
        FIRE_SPRINKLER_LINT.minHeadSpacing,
        "warning",
        [el.id, pair.a.id, pair.b.id],
        mid,
        `${pair.a.mark}–${pair.b.mark} spacing ${lengthText(pair.distanceMm, unitSys)} is under ${lengthText(ftToMm(pair.minimumFt ?? lim.minSpacingFt), unitSys)} min (${pair.minimumFt === 8 ? "NFPA 13 extended coverage, verify listing and baffle exceptions" : MIN_HEAD_SPACING_CLAUSE}, cold soldering).`,
      );
    }
  },
};

/**
 * 3. NFPA 13 §10.2.5.2.1 (max S/2 from wall) & §10.2.5.3.1 (min 4 in. / 102 mm from wall).
 */
export const FIRE_SPRINKLER_WALL_DISTANCE_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.wallDistance,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Sprinkler distance to wall outside NFPA 13 limits (§10.2.5.2.1 / §10.2.5.3.1)",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.effectiveLimits || evalRes.wallFindings.length === 0) return;

    const unitSys = unitSystemOf(ctx.model);
    const z = evalRes.heads[0]?.offsetMm ?? 2700;
    for (const wf of evalRes.wallFindings) {
      if (wf.kind === "too_close") {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.wallDistance,
          "error",
          wf.headId ? [el.id, wf.headId] : [el.id],
          { x: wf.point.x, y: wf.point.y, z },
          `${wf.headMark ?? "Head"} is ${lengthText(wf.distanceMm, unitSys)} from wall, under ${lengthText(wf.limitMm, unitSys)} min (${MIN_WALL_DISTANCE_CLAUSE}).`,
        );
      } else {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.wallDistance,
          "error",
          [el.id],
          { x: wf.point.x, y: wf.point.y, z },
          `Room ${evalRes.space.number} wall distance ${lengthText(wf.distanceMm, unitSys)} exceeds ${lengthText(wf.limitMm, unitSys)} max (${MAX_WALL_DISTANCE_CLAUSE}).`,
        );
      }
    }
  },
};

/**
 * 4. NFPA 13 Table 10.2.4.2.1(a)/(b)/(c) — Maximum protection area per sprinkler head.
 */
export const FIRE_SPRINKLER_MAX_AREA_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.maxCoverageArea,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Protection area per sprinkler exceeds NFPA 13 maximum (Table 10.2.4.2.1)",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.effectiveLimits || !evalRes.maxAreaExceeded || evalRes.governingAreaFt2 === null) return;

    const unitSys = unitSystemOf(ctx.model);
    const lim = evalRes.effectiveLimits;
    const c = spaceCentroid(evalRes.space.outline);
    emitAt(
      ctx,
      el,
      FIRE_SPRINKLER_LINT.maxCoverageArea,
      "error",
      [el.id, ...evalRes.heads.map((h) => h.id)],
      { x: c.x, y: c.y, z: evalRes.heads[0]?.offsetMm ?? 2700 },
      `Room ${evalRes.space.number} has ${fmtArea(evalRes.governingAreaFt2, unitSys)}/head (${evalRes.gridAreas.length ? "largest S × L" : "room average"}), above ${fmtArea(lim.maxAreaFt2, unitSys)} max (${lim.spacingClause}).`,
    );
  },
};

/**
 * 5. NFPA 13 §9.1.1 — Classified space requiring sprinkler protection has zero sprinkler heads.
 */
export const FIRE_SPRINKLER_UNPROTECTED_SPACE_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.unprotectedSpace,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Classified room or space has no sprinkler coverage (NFPA 13 §9.1.1)",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.unprotected || !evalRes.effectiveLimits) return;

    const c = spaceCentroid(evalRes.space.outline);
    emitAt(
      ctx,
      el,
      FIRE_SPRINKLER_LINT.unprotectedSpace,
      "error",
      [el.id],
      { x: c.x, y: c.y, z: 2700 },
      evalRes.heads.length
        ? `Space ${evalRes.space.number} has ${evalRes.unprotectedOutlines} room(s) without a sprinkler head. Verify required coverage.`
        : `Room ${evalRes.space.number} (${evalRes.effectiveLimits.label}) has 0 sprinkler heads; protection required (NFPA 13 §9.1.1).`,
    );
  },
};

/**
 * 6. NFPA 13 §4.3.1 — Sprinklered or required room/space missing hazard classification.
 * Explicitly refuses to silently pass when hazard class is omitted.
 */
export const FIRE_SPRINKLER_MISSING_HAZARD_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.missingHazardClass,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Room or space missing NFPA 13 occupancy hazard classification (§4.3.1)",
  scope: "element",
  kinds: ["room", "space"],
  reads: ["level", "room", "space", "part", "part_type"],
  run(ctx, el) {
    if (el.kind !== "room" && el.kind !== "space") return;
    const idx = sprinklerSpatialIndexOf(ctx.model);
    const evalRes = idx.evaluationsBySpaceId.get(el.id);
    if (!evalRes || !evalRes.missingHazardClass) return;

    const c = spaceCentroid(evalRes.space.outline);
    emitAt(
      ctx,
      el,
      FIRE_SPRINKLER_LINT.missingHazardClass,
      "error",
      [el.id, ...evalRes.heads.map((h) => h.id)],
      { x: c.x, y: c.y, z: 2700 },
      `Room ${evalRes.space.number} lacks fire_sprinkler.hazard_class; cannot verify spacing or area limits (NFPA 13 §4.3.1).`,
    );
  },
};

/**
 * 7. NFPA 13 §7.2.2, §7.2.5 & §8.2.2 — Unrated sprinkler head or non-dry pendent head on dry/pre-action system.
 */
export const FIRE_SPRINKLER_UNRATED_HEAD_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.unratedHead,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "error",
  title: "Sprinkler head missing required rating or incompatible with dry system (NFPA 13 §7.2 / §8.2.2)",
  scope: "element",
  kinds: ["part"],
  reads: ["part_type", "run_segment", "run_fitting", "mep_system"],
  run(ctx, el) {
    if (el.kind !== "part") return;
    const head = readSprinklerHead(ctx.model.elements, el);
    if (!head) return;

    const at: RunPoint = { x: head.position.x, y: head.position.y, z: head.offsetMm };

    if (head.missing.length > 0) {
      emitAt(
        ctx,
        el,
        FIRE_SPRINKLER_LINT.unratedHead,
        "error",
        [el.id],
        at,
        `Sprinkler ${head.mark} is missing ${head.missing.join(", ")} (NFPA 13 §7.2.2 / §7.2.5).`,
      );
      return;
    }

    if (
      head.connectedSystemKind &&
      isDryOrPreactionService(head.connectedSystemKind) &&
      head.headType !== "upright" &&
      head.dryListed !== true
    ) {
      emitAt(
        ctx,
        el,
        FIRE_SPRINKLER_LINT.unratedHead,
        "error",
        head.connectedRunId ? [el.id, head.connectedRunId] : [el.id],
        at,
        `${head.mark} (${head.headType}) on dry/pre-action system requires upright or listed dry sprinkler (NFPA 13 §8.2.2).`,
      );
    }
  },
};

/**
 * 8. NFPA 13 §16.3.9.2, Table 23.7.2.2.1 / Table 23.7.3.2.1 — Pipe network sizing & sprinkler inlet connectivity.
 */
export const FIRE_SPRINKLER_PIPE_NETWORK_RULE: RuleDef = {
  id: FIRE_SPRINKLER_LINT.pipeNetworkSizing,
  version: 1,
  pack: FIRE_SPRINKLER_PACK_ID,
  severity: "warning",
  title: "Fire sprinkler pipe sizing or head connectivity issue (NFPA 13 §16.3.9.2 / Table 23.7.3.2.1)",
  scope: "element",
  kinds: ["run_segment", "part"],
  reads: ["level", "room", "space", "part", "part_type", "run_segment", "run_fitting", "mep_system"],
  run(ctx, el) {
    const unitSys = unitSystemOf(ctx.model);
    if (el.kind === "part") {
      const head = readSprinklerHead(ctx.model.elements, el);
      if (!head) return;
      const at: RunPoint = { x: head.position.x, y: head.position.y, z: head.offsetMm };
      if (!head.connectedRunId) {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.pipeNetworkSizing,
          "warning",
          [el.id],
          at,
          `Sprinkler ${head.mark} inlet is not connected to a fire sprinkler branch line (NFPA 13 §16.3).`,
        );
      } else if (!isFireSprinklerService(head.connectedSystemKind)) {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.pipeNetworkSizing,
          "error",
          [el.id, head.connectedRunId],
          at,
          `Sprinkler ${head.mark} is connected to non-fire-protection system "${head.connectedSystemKind ?? "unknown"}" (NFPA 13 §16.3).`,
        );
      }
      return;
    }

    if (el.kind === "run_segment" && el.domain === "pipe") {
      const analysis = analyzeFireSprinklerNetwork(ctx.model);
      const seg = analysis.segmentById.get(el.id);
      if (!seg) return;
      const mid: RunPoint = {
        x: (el.start.x + el.end.x) / 2,
        y: (el.start.y + el.end.y) / 2,
        z: (el.start.z + el.end.z) / 2,
      };
      if (seg.undersizedBranch && seg.nominalMm !== null) {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.pipeNetworkSizing,
          "error",
          [el.id],
          mid,
          `Sprinkler pipe ${el.id} is ${lengthText(seg.nominalMm, unitSys)}, below ${lengthText(MIN_BRANCH_PIPE_MM, unitSys)} min (${MIN_BRANCH_PIPE_CLAUSE}).`,
        );
      } else if (seg.pipeScheduleExceeded && seg.pipeScheduleMaxHeads !== null && seg.pipeScheduleClause) {
        emitAt(
          ctx,
          el,
          FIRE_SPRINKLER_LINT.pipeNetworkSizing,
          "warning",
          [el.id],
          mid,
          `Pipe ${el.id} serves ${seg.downstreamHeadCount} heads, above ${seg.pipeScheduleMaxHeads} pipe-schedule screening limit (${seg.pipeScheduleClause}).`,
        );
      }
    }
  },
};

export const FIRE_SPRINKLER_LINT_RULES: readonly RuleDef[] = [
  FIRE_SPRINKLER_MAX_SPACING_RULE,
  FIRE_SPRINKLER_MIN_SPACING_RULE,
  FIRE_SPRINKLER_WALL_DISTANCE_RULE,
  FIRE_SPRINKLER_MAX_AREA_RULE,
  FIRE_SPRINKLER_UNPROTECTED_SPACE_RULE,
  FIRE_SPRINKLER_MISSING_HAZARD_RULE,
  FIRE_SPRINKLER_UNRATED_HEAD_RULE,
  FIRE_SPRINKLER_PIPE_NETWORK_RULE,
];
