// SPDX-License-Identifier: Apache-2.0
import {
  elementsOfKind,
  lengthText,
  organizationOf,
  PHASE_STATUSES,
  phaseCreatedOf,
  phaseDemolishedOf,
  phaseStatusAt,
  pointSegmentDistanceMm,
  recordsOfKinds,
  signedPolygonArea,
  unitSystemOf,
  type BimElement,
  type ModelState,
  type PhaseStatus,
} from "@permitzip/bim-kernel";
import { asRoof } from "@permitzip/bim-pack-architecture";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { DECK_PARAM } from "../decks/parameters";
import { ENERGY_UA_AUDIT_READ } from "./energy";
import {
  levelKeyOf,
  liveOpeningWorldPoint,
  readBooleanValue,
  readNumberValue,
  retained,
  segmentToSegmentDistMm,
  stands,
  wallLengthMm,
  type Elements,
} from "../geometry";
import { ARCH_ROOF_KIND, ARCH_SHARED_PARAM, RESIDENTIAL_PACK_ID } from "../ids";
import { type ScreeningRule, emitFinding, FT_MM, MM2_PER_FT2, round2 } from "../shared";
import {
  ENERGY_REMODEL_LINT,
  ENERGY_REMODEL_PARAM,
  ENERGY_REMODEL_READ_ID,
} from "./parameters";

const LOOSE_DEBRIS_BULKING_FACTOR = 1.3;
const MM3_TO_CY = 1 / (FT_MM * FT_MM * FT_MM * 27);

export interface DemolitionScopeSummary {
  readonly code: "02-100";
  readonly wallCount: number;
  readonly wallLf: number;
  readonly wallSf: number;
  readonly slabCount: number;
  readonly slabSf: number;
  readonly slabConcreteCy: number;
  readonly roofCount: number;
  readonly roofSf: number;
  readonly openingCount: number;
  readonly openingSf: number;
  readonly solidDebrisCy: number;
  readonly estimatedDebrisCy: number;
  readonly bulkingFactor: number;
}

export interface CutInTieIn {
  readonly openingId: string;
  readonly mark: string;
  readonly openingType: string;
  readonly hostWallId: string;
  readonly hostPhaseId: string;
  readonly openingPhaseId: string;
  readonly widthMm: number;
  readonly widthText: string;
  readonly heightMm: number;
  readonly heightText: string;
  readonly isLoadBearing: boolean;
  readonly shoringAndHeaderPlanned: boolean;
}

export interface WallAbutmentTieIn {
  readonly newWallId: string;
  readonly existingWallId: string;
  readonly contact: "start" | "end" | "crossing";
  readonly distanceMm: number;
  readonly distanceText: string;
  readonly existingPhaseId: string;
  readonly newPhaseId: string;
}

export interface RoofTieIn {
  readonly roofId: string;
  readonly existingWallId: string;
  readonly existingPhaseId: string;
  readonly roofPhaseId: string;
}

export interface TieInsScopeSummary {
  readonly code: "02-170";
  readonly cutIns: readonly CutInTieIn[];
  readonly wallAbutments: readonly WallAbutmentTieIn[];
  readonly roofTieIns: readonly RoofTieIn[];
}

export interface HazmatScreeningSummary {
  readonly code: "02-160";
  readonly existingYearBuilt: number | null;
  readonly hasDemolition: boolean;
  readonly hasWindowDisturbance: boolean;
  readonly leadRrpFlagged: boolean;
  readonly asbestosSurveyFlagged: boolean;
  readonly notices: readonly string[];
}

export interface RemodelScopeReport {
  readonly activePhaseId: string;
  readonly phases: readonly { readonly id: string; readonly name: string; readonly order: number }[];
  readonly phaseStatusCounts: Readonly<Record<PhaseStatus, number>>;
  readonly demolition: DemolitionScopeSummary;
  readonly tieIns: TieInsScopeSummary;
  readonly hazmat: HazmatScreeningSummary;
}

function resolveExistingYearBuilt(elements: Elements, overrideYear?: number): number | null {
  if (overrideYear !== undefined) return overrideYear;
  let earliest: number | null = null;
  const noteYear = (yr: number | undefined): void => {
    if (yr === undefined || yr < 1600 || yr > 2100) return;
    if (earliest === null || yr < earliest) earliest = yr;
  };
  for (const det of elementsOfKind(elements, "determination")) {
    if (det.determination?.key === ENERGY_REMODEL_PARAM.existingYearBuilt && det.determination.status === "recorded") {
      const v = det.determination.value;
      if (typeof v === "number" && Number.isFinite(v)) noteYear(v);
    }
  }
  const candidates = recordsOfKinds(elements, ["wall", "opening", "slab", "room", ARCH_ROOF_KIND]);
  for (const el of candidates) {
    noteYear(readNumberValue(elements, el, ENERGY_REMODEL_PARAM.existingYearBuilt));
  }
  return earliest;
}

function sameLevel(elements: Elements, a: BimElement, b: BimElement): boolean {
  return levelKeyOf(elements, a) === levelKeyOf(elements, b);
}

/**
 * Computes demolition (`02-100`), tie-in/cut-in (`02-170`), and hazmat
 * screening (`02-160`) summaries directly from Mutiny kernel's native phasing
 * (`el.phaseCreated`, `el.phaseDemolished`, `organizationOf(model)`).
 */
export function computeRemodelScope(
  model: Pick<ModelState, "elements" | "connections" | "settings">,
  options: { readonly existingYearBuilt?: number } = {},
): RemodelScopeReport {
  const elements = model.elements;
  const org = organizationOf(model);
  const units = unitSystemOf(model);
  const activePhaseIdx = org.phaseIndex.get(org.activePhaseId) ?? Math.max(0, org.phases.length - 1);
  const phaseIdx = (phaseId: string): number => org.phaseIndex.get(phaseId) ?? 0;

  const phaseStatusCounts: Record<PhaseStatus, number> = {
    new: 0,
    existing: 0,
    demolished: 0,
    temporary: 0,
  };
  const trackStatus = (el: BimElement): void => {
    const status = phaseStatusAt(org, el, activePhaseIdx);
    if ((PHASE_STATUSES as readonly string[]).includes(status)) {
      const key = status as PhaseStatus;
      phaseStatusCounts[key] += 1;
    }
  };

  const walls = elementsOfKind(elements, "wall");
  const openings = elementsOfKind(elements, "opening");
  const slabs = elementsOfKind(elements, "slab");
  const rooms = elementsOfKind(elements, "room");
  const roofs = recordsOfKinds(elements, [ARCH_ROOF_KIND]);

  for (const el of [...walls, ...openings, ...slabs, ...rooms, ...roofs]) trackStatus(el);

  let demoWallCount = 0;
  let demoWallLf = 0;
  let demoWallSf = 0;
  let demoWallMm3 = 0;
  for (const w of walls) {
    if (phaseDemolishedOf(org, w) === null) continue;
    const lenMm = wallLengthMm(w);
    const heightMm = Math.max(0, w.height);
    const thicknessMm = Math.max(0, w.thickness);
    demoWallCount += 1;
    demoWallLf += lenMm / FT_MM;
    demoWallSf += lenMm * heightMm / MM2_PER_FT2;
    demoWallMm3 += lenMm * heightMm * thicknessMm;
  }

  let demoSlabCount = 0;
  let demoSlabSf = 0;
  let demoSlabMm3 = 0;
  for (const s of slabs) {
    if (phaseDemolishedOf(org, s) === null) continue;
    const areaMm2 = Math.abs(signedPolygonArea(s.outline));
    const thickMm = Math.max(0, s.thickness);
    demoSlabCount += 1;
    demoSlabSf += areaMm2 / MM2_PER_FT2;
    if (readBooleanValue(elements, s, DECK_PARAM.isWoodDeck) !== true) demoSlabMm3 += areaMm2 * thickMm;
  }

  let demoRoofCount = 0;
  let demoRoofSf = 0;
  let demoRoofMm3 = 0;
  for (const r of roofs) {
    if (phaseDemolishedOf(org, r) === null) continue;
    const roof = asRoof(r);
    const areaMm2 = roof ? Math.abs(signedPolygonArea(roof.outline)) : 0;
    const thickMm = Math.max(0, roof?.thicknessMm ?? 0);
    demoRoofCount += 1;
    demoRoofSf += areaMm2 / MM2_PER_FT2;
    demoRoofMm3 += areaMm2 * thickMm;
  }

  let demoOpeningCount = 0;
  let demoOpeningSf = 0;
  let demoWindowDisturbed = false;
  for (const op of openings) {
    if (phaseDemolishedOf(org, op) === null) continue;
    demoOpeningCount += 1;
    demoOpeningSf += Math.max(0, op.width) * Math.max(0, op.height) / MM2_PER_FT2;
    if (op.openingType === "window") demoWindowDisturbed = true;
  }

  const solidDebrisCy = (demoWallMm3 + demoSlabMm3 + demoRoofMm3) * MM3_TO_CY;
  const estimatedDebrisCy = solidDebrisCy * LOOSE_DEBRIS_BULKING_FACTOR;

  const cutIns: CutInTieIn[] = [];
  for (const op of openings) {
    if (!retained(op)) continue;
    const host = elements[op.hostId];
    if (host?.kind !== "wall" || !retained(host)) continue;
    const hostPhaseId = phaseCreatedOf(org, host);
    const opPhaseId = phaseCreatedOf(org, op);
    const opIdx = phaseIdx(opPhaseId);
    if (opIdx <= phaseIdx(hostPhaseId)) continue;
    const isLoadBearing = readBooleanValue(elements, host, ARCH_SHARED_PARAM.loadBearing) === true;
    const shoringAndHeaderPlanned =
      readBooleanValue(elements, op, ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned) === true ||
      readBooleanValue(elements, host, ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned) === true;
    cutIns.push({
      openingId: op.id,
      mark: op.mark || op.id,
      openingType: op.openingType,
      hostWallId: host.id,
      hostPhaseId,
      openingPhaseId: opPhaseId,
      widthMm: op.width,
      widthText: lengthText(op.width, units),
      heightMm: op.height,
      heightText: lengthText(op.height, units),
      isLoadBearing,
      shoringAndHeaderPlanned,
    });
  }

  const wallAbutments: WallAbutmentTieIn[] = [];
  for (const nw of walls) {
    if (!retained(nw)) continue;
    const newPhaseId = phaseCreatedOf(org, nw);
    const newIdx = phaseIdx(newPhaseId);
    for (const ew of walls) {
      if (!retained(ew)) continue;
      if (ew.id === nw.id || !sameLevel(elements, nw, ew)) continue;
      const existingPhaseId = phaseCreatedOf(org, ew);
      if (newIdx <= phaseIdx(existingPhaseId)) continue;
      const tolMm = Math.max(nw.thickness, ew.thickness) / 2 + 150;
      const dStart = pointSegmentDistanceMm(nw.start, ew.start, ew.end);
      const dEnd = pointSegmentDistanceMm(nw.end, ew.start, ew.end);
      const dCross = segmentToSegmentDistMm(nw.start, nw.end, ew.start, ew.end);
      if (dStart <= tolMm) {
        wallAbutments.push({
          newWallId: nw.id,
          existingWallId: ew.id,
          contact: "start",
          distanceMm: round2(dStart),
          distanceText: lengthText(dStart, units),
          existingPhaseId,
          newPhaseId,
        });
      } else if (dEnd <= tolMm) {
        wallAbutments.push({
          newWallId: nw.id,
          existingWallId: ew.id,
          contact: "end",
          distanceMm: round2(dEnd),
          distanceText: lengthText(dEnd, units),
          existingPhaseId,
          newPhaseId,
        });
      } else if (dCross <= tolMm) {
        wallAbutments.push({
          newWallId: nw.id,
          existingWallId: ew.id,
          contact: "crossing",
          distanceMm: round2(dCross),
          distanceText: lengthText(dCross, units),
          existingPhaseId,
          newPhaseId,
        });
      }
    }
  }

  const roofTieIns: RoofTieIn[] = [];
  for (const r of roofs) {
    if (!retained(r)) continue;
    const outline = asRoof(r)?.outline;
    if (!outline) continue;
    const roofPhaseId = phaseCreatedOf(org, r);
    const roofIdx = phaseIdx(roofPhaseId);
    for (const ew of walls) {
      if (!retained(ew)) continue;
      const existingPhaseId = phaseCreatedOf(org, ew);
      if (roofIdx <= phaseIdx(existingPhaseId)) continue;
      let touches = false;
      for (let i = 0; i < outline.length; i++) {
        const a = outline[i];
        const b = outline[(i + 1) % outline.length];
        if (!a || !b) continue;
        if (segmentToSegmentDistMm(a, b, ew.start, ew.end) <= 300) {
          touches = true;
          break;
        }
      }
      if (touches) {
        roofTieIns.push({ roofId: r.id, existingWallId: ew.id, existingPhaseId, roofPhaseId });
      }
    }
  }

  const hasDemolition = demoWallCount > 0 || demoSlabCount > 0 || demoRoofCount > 0 || demoOpeningCount > 0;
  const hasWindowDisturbance = demoWindowDisturbed || cutIns.length > 0;
  const existingYearBuilt = resolveExistingYearBuilt(elements, options.existingYearBuilt);
  const leadRrpFlagged = existingYearBuilt !== null && existingYearBuilt < 1978 && (hasDemolition || hasWindowDisturbance);
  const asbestosSurveyFlagged = existingYearBuilt !== null && existingYearBuilt < 1990 && hasDemolition;
  const notices: string[] = [];
  if (leadRrpFlagged) {
    notices.push(
      `EPA Lead RRP screening: structure year built ${existingYearBuilt} (< 1978) with demolition or opening disturbance. Verify lead-safe work practices before disturbance.`,
    );
  }
  if (asbestosSurveyFlagged) {
    notices.push(
      `Asbestos survey screening: structure year built ${existingYearBuilt} (< 1990) with demolition scope. Complete a pre-demolition asbestos survey before removal.`,
    );
  }

  return {
    activePhaseId: org.activePhaseId,
    phases: org.phases.map((p) => ({ id: p.id, name: p.entry.name, order: p.entry.order })),
    phaseStatusCounts,
    demolition: {
      code: "02-100",
      wallCount: demoWallCount,
      wallLf: round2(demoWallLf),
      wallSf: round2(demoWallSf),
      slabCount: demoSlabCount,
      slabSf: round2(demoSlabSf),
      slabConcreteCy: round2(demoSlabMm3 * MM3_TO_CY),
      roofCount: demoRoofCount,
      roofSf: round2(demoRoofSf),
      openingCount: demoOpeningCount,
      openingSf: round2(demoOpeningSf),
      solidDebrisCy: round2(solidDebrisCy),
      estimatedDebrisCy: round2(estimatedDebrisCy),
      bulkingFactor: LOOSE_DEBRIS_BULKING_FACTOR,
    },
    tieIns: {
      code: "02-170",
      cutIns,
      wallAbutments,
      roofTieIns,
    },
    hazmat: {
      code: "02-160",
      existingYearBuilt,
      hasDemolition,
      hasWindowDisturbance,
      leadRrpFlagged,
      asbestosSurveyFlagged,
      notices,
    },
  };
}

const remodelScopeInputSchema = z
  .strictObject({
    existing_year_built: z.number().int().min(1600).max(2100).optional(),
  })
  .optional();

export const REMODEL_SCOPE_READ: PackReadDef = {
  id: ENERGY_REMODEL_READ_ID,
  label: "Kernel-phase-native remodel scope (02-100 demo, 02-170 tie-ins, 02-160 hazmat screening)",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = remodelScopeInputSchema.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    const existingYearBuilt = parsed.data?.existing_year_built;
    return computeRemodelScope(model, existingYearBuilt !== undefined ? { existingYearBuilt } : {});
  },
};

/**
 * Flags any opening created in a later kernel phase than its load-bearing host
 * wall unless `residential.shoring_and_header_planned` is confirmed true.
 */
export const REMODEL_BEARING_CUT_IN_RULE: ScreeningRule = {
  id: ENERGY_REMODEL_LINT.remodelBearingCutIn,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "New opening cut into existing load-bearing wall lacks shoring and header plan",
  scope: "element",
  kinds: ["opening"],
  reads: ["opening", "wall", "level", "organization", "element_type"],
  run(ctx, el, screened) {
    if (el.kind !== "opening") return;
    const elements = ctx.model.elements;
    if (!stands(elements, el)) return;
    const host = elements[el.hostId];
    if (host?.kind !== "wall") return;

    const org = organizationOf(ctx.model);
    const phaseIdx = (phaseId: string): number => org.phaseIndex.get(phaseId) ?? 0;
    const hostPhaseId = phaseCreatedOf(org, host);
    const opPhaseId = phaseCreatedOf(org, el);
    const opIdx = phaseIdx(opPhaseId);
    if (opIdx <= phaseIdx(hostPhaseId)) return;

    if (readBooleanValue(elements, host, ARCH_SHARED_PARAM.loadBearing) !== true) return;
    screened?.();
    const shoringPlanned =
      readBooleanValue(elements, el, ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned) === true ||
      readBooleanValue(elements, host, ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned) === true;
    if (shoringPlanned) return;

    const units = unitSystemOf(ctx.model);
    const pt = liveOpeningWorldPoint(host, el);
    const label = el.mark ? `${el.openingType} ${el.mark}` : `${el.openingType} ${el.id}`;
    emitFinding(ctx, el, {
      rule: ENERGY_REMODEL_LINT.remodelBearingCutIn,
      severity: "error",
      elementIds: [el.id, host.id],
      at: pt,
      message: `New ${label} (${lengthText(el.width, units)} wide, phase ${opPhaseId}) is cut into existing load-bearing wall ${host.id} (phase ${hostPhaseId}) without ${ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned}: true.`,
    });
  },
};

export const ENERGY_REMODEL_READS: readonly PackReadDef[] = [REMODEL_SCOPE_READ, ENERGY_UA_AUDIT_READ];
