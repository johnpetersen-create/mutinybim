// SPDX-License-Identifier: Apache-2.0
import {
  anchorOf, columnVerticalSpan, elementLevel, fineLengthText, hostedIds, isColumnHeadCut, isLiveElement, legacyFaceLevels, measureVerticalFaceContact,
  surfaceFaceKinds, unitSystemOf, type Beam, type Column, type FaceContactWitness, type ModelState, type Vec2, type VerticalFaceContact,
} from "@permitzip/bim-kernel";
import { activePackSet, HOST_VOID_POINT, type RuleDef } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import {
  acceptsLower, acceptsUnderside, COLUMN_HEAD_CONTACT, effectiveJointKind, effectiveLowerFace, readColumnHeadContact,
  type ColumnHeadContact, type MemberJointKind, type MemberLowerFace, type MemberUpperFace,
} from "./column-head-contact";
import { steelSectionOf } from "./frame";

type Model = Pick<ModelState, "elements">;

/** The same inputs drive partial reads, scoped previews and indirect edits. */
function inputs(model: Model, contact: ColumnHeadContact): Map<string, string> {
  const lowerKind = contact.lowerKind ?? "column";
  const ids = new Map([[contact.columnId, lowerKind], [contact.targetId, contact.targetKind]]);
  if (contact.connector?.partId && contact.connectorPartKind) {
    ids.set(contact.connector.partId, contact.connectorPartKind);
  }
  for (const id of [contact.columnId, contact.targetId]) {
    const member = model.elements[id];
    if (!isLiveElement(member)) continue;
    const placement = "placement" in member ? member.placement : undefined;
    const levelId = placement && "levelId" in placement ? placement.levelId :
      "levelId" in member ? member.levelId : elementLevel(model.elements, member)?.id;
    if (levelId) ids.set(levelId, "level");
    for (const level of legacyFaceLevels(model.elements, member) ?? []) ids.set(level.id, "level");
    if (placement && "topLevelId" in placement && placement.topLevelId) ids.set(placement.topLevelId, "level");
    if ("typeId" in member && member.typeId) ids.set(member.typeId, "element_type");
  }
  return ids;
}

function cutters(kind: string): string[] {
  return activePackSet().items(HOST_VOID_POINT).filter(row => row.hostKinds.includes(kind)).map(row => row.kind);
}

/** Drawing fallbacks can look flush even when the steel section is unknown. */
function hasKnownSection(model: Model, member: Beam | Column): boolean {
  if (member.kind === "beam") {
    if (member.classId === undefined || member.classId === "struct.beam") return true;
    if (member.classId !== "struct.beam_steel") return false;
  } else {
    if (member.classId === undefined || member.classId === "struct.column") {
      return member.material === "concrete" || member.material === "timber" || member.material === "wood";
    }
    if (member.classId !== "struct.column_steel") return false;
  }
  return steelSectionOf(model.elements, member) !== null;
}

function hasKnownHead(model: Model, column: Column): boolean {
  const p = column.placement;
  if (!p || (p.kind !== "point" && p.kind !== "line")) return false;
  const level = model.elements[p.levelId];
  if (level?.kind !== "level") return false;
  if (p.topLevelId) {
    const top = model.elements[p.topLevelId];
    const base = p.kind === "point" ? p.offsetMm : Math.min(p.startOffsetMm, p.endOffsetMm);
    return top?.kind === "level" && top.elevationMm + (p.topOffsetMm ?? 0) > level.elevationMm + base;
  }
  // An inferred next storey could be outside a partial model.
  return (column.height ?? 0) > 0 || (p.kind === "line" && p.endOffsetMm !== p.startOffsetMm);
}

export interface MemberJointFinding {
  readonly issue: string;
  readonly message: string;
  readonly elementIds: readonly string[];
  readonly point: Vec2;
  readonly zMm: number;
}

export interface MemberJointVerification {
  readonly ok: boolean;
  readonly status: "ok" | "mismatch" | "missing" | "phase" | "unverifiable";
  readonly jointId: string;
  readonly lowerId: string;
  readonly upperId: string;
  readonly jointKind: MemberJointKind;
  readonly lowerFace: MemberLowerFace;
  readonly upperFace: MemberUpperFace;
  readonly expectedClearanceMm: number;
  readonly toleranceMm: number;
  readonly connectorSpecification?: string;
  readonly connectorPartId?: string;
  readonly coverage: "full" | "partial" | "none" | null;
  readonly contactAreaMm2: number | null;
  readonly lowerAreaMm2: number | null;
  readonly coverageRatio: number | null;
  readonly minDistanceMm: number | null;
  readonly maxDistanceMm: number | null;
  readonly maxGapMm: number | null;
  readonly maxOverlapMm: number | null;
  readonly lowPoint: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly highPoint: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly uncoveredPoint: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly findings: readonly MemberJointFinding[];
}

/**
 * Shared verification engine used by both `COLUMN_HEAD_CONTACT_RULE` (Coordination)
 * and `building.verifyMemberJoint` (script kit) so the two surfaces never disagree.
 */
export function verifyMemberJointRecord(
  model: ModelState,
  c: ColumnHeadContact,
  defaultToleranceMm: number,
  options?: {
    readonly coexists?: (a: string, b: string) => boolean;
    readonly fallbackFloorMm?: number;
  },
): MemberJointVerification {
  const lowerKind = c.lowerKind ?? "column";
  const jointKind = effectiveJointKind(c);
  const lowerFace = effectiveLowerFace(c);
  const upperFace: MemberUpperFace = c.upperFace ?? "underside";
  const expected = c.clearanceMm ?? 0;
  const tolerance = c.toleranceMm ?? defaultToleranceMm;

  const rawLower = model.elements[c.columnId];
  const target = model.elements[c.targetId];
  const lower = isLiveElement(rawLower) && rawLower.kind === lowerKind && acceptsLower(rawLower.kind)
    ? (rawLower as Column | Beam)
    : null;

  const baseElIds = c.connector?.partId ? [c.id, c.columnId, c.targetId, c.connector.partId] : [c.id, c.columnId, c.targetId];
  const findings: MemberJointFinding[] = [];
  const fallbackEl = lower ?? target;
  const floor = options?.fallbackFloorMm ?? (fallbackEl ? elementLevel(model.elements, fallbackEl)?.elevationMm : undefined) ?? 0;

  const pushFinding = (issue: string, message: string, witness?: Pick<FaceContactWitness, "point" | "elevation"> | null, ids: readonly string[] = baseElIds) => {
    const fallbackPt = lower?.kind === "column" ? lower.position : lower ? anchorOf(lower) : target ? anchorOf(target) : { x: 0, y: 0 };
    const point = witness?.point ?? fallbackPt ?? { x: 0, y: 0 };
    const zMm = witness
      ? to(witness.elevation, "mm")
      : lower?.kind === "column" && hasKnownHead(model, lower)
        ? columnVerticalSpan(model.elements, lower, floor).topZMm
        : floor;
    findings.push({ issue, message, elementIds: ids, point, zMm });
  };

  const finish = (
    status: MemberJointVerification["status"],
    result: VerticalFaceContact | null = null,
  ): MemberJointVerification => {
    const minDist = result?.low ? to(result.low.distance, "mm") : null;
    const maxDist = result?.high ? to(result.high.distance, "mm") : null;
    return {
      ok: findings.length === 0,
      status,
      jointId: c.id,
      lowerId: c.columnId,
      upperId: c.targetId,
      jointKind,
      lowerFace,
      upperFace,
      expectedClearanceMm: expected,
      toleranceMm: tolerance,
      ...(c.connector?.specification ? { connectorSpecification: c.connector.specification } : {}),
      ...(c.connector?.partId ? { connectorPartId: c.connector.partId } : {}),
      coverage: result ? result.coverage : null,
      contactAreaMm2: result ? result.contactAreaMm2 : null,
      lowerAreaMm2: result ? result.lowerAreaMm2 : null,
      coverageRatio: result ? result.coverageRatio : null,
      minDistanceMm: minDist,
      maxDistanceMm: maxDist,
      maxGapMm: maxDist !== null ? Math.max(0, maxDist) : null,
      maxOverlapMm: minDist !== null ? Math.max(0, -minDist) : null,
      lowPoint: result?.low ? { x: result.low.point.x, y: result.low.point.y, z: to(result.low.elevation, "mm") } : null,
      highPoint: result?.high ? { x: result.high.point.x, y: result.high.point.y, z: to(result.high.elevation, "mm") } : null,
      uncoveredPoint: result?.uncoveredPoint ? { x: result.uncoveredPoint.point.x, y: result.uncoveredPoint.point.y, z: to(result.uncoveredPoint.elevation, "mm") } : null,
      findings,
    };
  };

  if (!lower || !isLiveElement(target) || target.kind !== c.targetKind) {
    const missingLabel = lower ? "upper member" : lowerKind === "beam" ? "lower beam" : "column";
    pushFinding("missing", `Cannot check this contact. Choose the missing ${missingLabel} again.`, null, [c.id, c.columnId, c.targetId]);
    return finish("missing");
  }

  if (c.connector?.partId) {
    const part = model.elements[c.connector.partId];
    if (!isLiveElement(part)) {
      pushFinding("missing", `Cannot verify connector joint. Referenced connector element "${c.connector.partId}" is missing.`);
      return finish("missing");
    }
    if (options?.coexists && (!options.coexists(lower.id, part.id) || !options.coexists(target.id, part.id))) {
      pushFinding("phase", `Cannot verify connector joint. Connector "${c.connector.partId}" does not stand together with both members in the modeled phases.`);
      return finish("phase");
    }
  }

  if (options?.coexists && !options.coexists(lower.id, target.id)) {
    const lowerLabel = lower.kind === "beam" ? "lower member" : "column";
    pushFinding("phase", `Cannot verify contact. The ${lowerLabel} and upper member never stand together in the modeled phases.`, null, [c.id, c.columnId, c.targetId]);
    return finish("phase");
  }

  const length = (mm: number) => fineLengthText(mm, unitSystemOf(model));

  // Verify explicit notch presence and dimensions before measuring seat contact.
  if (lowerFace === "notch_seat" && lower.kind === "column") {
    const cut = isColumnHeadCut(lower.headCut) ? lower.headCut : null;
    if (!cut || cut.kind !== "notch") {
      const specText = c.notch ? ` (${c.notch.side}, ${length(c.notch.widthMm)} wide × ${length(c.notch.depthMm)} deep)` : "";
      pushFinding("notch", `Column ${lower.id} head is not notched yet for the declared notch joint${specText}. Preview and apply the notch cut or update the joint definition.`);
      return finish("mismatch");
    }
    if (c.notch) {
      if (cut.side !== c.notch.side) {
        pushFinding("notch", `Column ${lower.id} is notched on side ${cut.side}, but the joint specifies side ${c.notch.side}.`);
      } else if (Math.abs(cut.widthMm - c.notch.widthMm) > tolerance + 1e-6 || Math.abs(cut.depthMm - c.notch.depthMm) > tolerance + 1e-6) {
        pushFinding(
          "notch",
          `Column ${lower.id} notch (${length(cut.widthMm)} × ${length(cut.depthMm)}) differs from the declared joint notch (${length(c.notch.widthMm)} × ${length(c.notch.depthMm)}, tolerance ${length(tolerance)}).`,
        );
      }
    }
  }

  const kinds = cutters(c.targetKind);
  const hasCut = kinds.length && hostedIds(model.elements, target.id).some(id => {
    const cut = model.elements[id];
    return isLiveElement(cut) && kinds.includes(cut.kind);
  });
  const lowerReady = lower.kind === "column" ? hasKnownHead(model, lower) && hasKnownSection(model, lower) : hasKnownSection(model, lower);
  const ready = acceptsUnderside(target.kind) && !hasCut && lowerReady &&
    (target.kind !== "beam" || hasKnownSection(model, target)) &&
    [...inputs(model, c)].every(([id, kind]) => isLiveElement(model.elements[id]) && model.elements[id]?.kind === kind);
  const result = ready ? measureVerticalFaceContact(model, lower, target, { lowerFace }) : null;
  if (!result) {
    pushFinding("unknown", lower.kind === "column"
      ? "Cannot verify the column head. Check the levels, section, placement, underside outline and cuts."
      : "Cannot verify the member joint. Check the levels, sections, placements, underside outline and cuts.");
    return finish("unverifiable");
  }

  const requireFull = lowerFace !== "top";
  if (requireFull && result.coverage !== "full") {
    const faceLabel = lowerFace === "notch_seat" ? "notch seat" : "column head";
    pushFinding("coverage", result.coverage === "none"
      ? `The named underside does not cover the ${faceLabel}. Check their positions.`
      : `The named underside covers only part of the ${faceLabel}. Check the uncovered area.`, result.uncoveredPoint);
  } else if (!requireFull && result.coverage === "none") {
    pushFinding("coverage", "The named upper underside does not overlap the lower member in plan. Check their positions.", result.uncoveredPoint);
  }

  const report = (w: FaceContactWitness, issue: string) => {
    const actual = to(w.distance, "mm");
    const faceSubject = lowerFace === "notch_seat" ? "Column notch seat" : lower.kind === "beam" ? "Lower member top" : "Column head";
    const measured = actual < 0 ? `${faceSubject} extends ${length(-actual)} above the underside (vertical overlap)`
      : `${faceSubject} has a vertical gap of ${length(actual)}`;
    pushFinding(issue, `${measured}. Check the intended clearance of ${length(expected)} (tolerance ${length(tolerance)}).`, w);
  };
  if (result.low && to(result.low.distance, "mm") < expected - tolerance - 1e-6) report(result.low, "low");
  if (result.high && to(result.high.distance, "mm") > expected + tolerance + 1e-6) report(result.high, "high");

  return finish(findings.length === 0 ? "ok" : "mismatch", result);
}

export const COLUMN_HEAD_CONTACT_RULE: RuleDef = {
  id: COLUMN_HEAD_CONTACT, version: 1, title: "A column head or member joint misses its intended underside",
  pack: "struct", coordinationGroup: "junctions", severity: "warning", scope: "element", kinds: [COLUMN_HEAD_CONTACT],
  get reads() {
    const set = activePackSet();
    return set.memo("struct.columnHead.reads", () => {
      const targets = ["beam", ...surfaceFaceKinds(set).filter(acceptsUnderside)];
      return ["column", "level", "element_type", ...targets, ...targets.flatMap(cutters)] as NonNullable<RuleDef["reads"]>;
    });
  },
  dependencyIds(model, el) {
    const c = isLiveElement(el) && readColumnHeadContact(el);
    if (!c) return [];
    const ids = inputs(model, c);
    const kinds = cutters(c.targetKind);
    if (kinds.length) for (const id of hostedIds(model.elements, c.targetId)) {
      const cut = model.elements[id];
      if (cut && kinds.includes(cut.kind)) ids.set(id, cut.kind);
    }
    return [...ids.keys()];
  },
  partialReadIssue(model, el, scope) {
    const c = isLiveElement(el) && readColumnHeadContact(el);
    if (!c) return null;
    const target = model.elements[c.targetId];
    if (target && !scope.holdsAll("level") && legacyFaceLevels(model.elements, target)) {
      return "Set reads.levels to true to verify the legacy underside's storey.";
    }
    for (const [id, kind] of inputs(model, c)) {
      if (!model.elements[id] && !scope.holdsAll(kind)) return `Include "${id}" in reads.ids or read all of kind "${kind}" to check the column head.`;
    }
    if (cutters(c.targetKind).some(kind => !scope.holdsAll(kind))) return "Include the underside's hosted openings with reads.all.";
    return null;
  },
  run(ctx, el) {
    const c = readColumnHeadContact(el);
    if (!c || !isLiveElement(el)) return;
    const model = ctx.model;
    const lower = model.elements[c.columnId];
    const liveLower = isLiveElement(lower) && acceptsLower(lower.kind) ? lower : null;
    // The contact retains the lower member's storey even after it is deleted.
    const level = ctx.levelNameOf(liveLower ?? el);
    const floor = ctx.elevationOfLevel(level) ?? 0;
    const defaultToleranceMm = to(qty("length", ctx.config.tolerance_in, "in"), "mm");
    const ft = (mm: number) => to(qty("length", mm, "mm"), "ft");
    const verification = verifyMemberJointRecord(model, c, defaultToleranceMm, {
      coexists: (a, b) => ctx.coexists(a, b),
      fallbackFloorMm: floor,
    });
    for (const f of verification.findings) {
      ctx.emit({
        rule: COLUMN_HEAD_CONTACT,
        severity: "warning",
        subject: `${c.id}/${f.issue}`,
        elementIds: [...f.elementIds],
        message: f.message,
        at: { level, x_ft: ft(f.point.x), y_ft: ft(f.point.y), z_ft: ft(f.zMm) },
      });
    }
  },
};
