// SPDX-License-Identifier: Apache-2.0
import {
  isLiveElement,
  planColumnHeadCutForTarget,
  type ColumnHeadCut,
  type ColumnNotchSide,
  type Command,
  type PlannedColumnCorner,
  type VerticalFaceContact,
} from "@permitzip/bim-kernel";
import {
  readColumnHeadContact,
  verifyMemberJointRecord,
  type MemberJointConnector,
  type MemberJointKind,
  type MemberJointVerification,
  type MemberLowerFace,
  type MemberUpperFace,
} from "@permitzip/bim-pack-structural";
import { measureIn, to, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/**
 * Explicit member bearing/joint workflow (`building.memberJoint`,
 * `building.verifyMemberJoint`, `building.previewMemberJoint`,
 * `building.applyMemberJoint`, `building.setColumnHeadCut`):
 * - Define: explicitly name the two members, participating faces and intended
 *   joint (flush bearing, notch, deliberate clearance or separately specified
 *   connector) without inferring joints from proximity.
 * - Verify: check the full contact footprint against the target underside,
 *   reporting exact gaps, overlaps, incomplete contact, element IDs, measured
 *   locations and configured tolerance.
 * - Model: preview explicit bevel or shoulder-notch geometry without mutating
 *   the model, then apply only through an explicit edit (approved before save).
 *   Never infers fasteners, structural performance or load capacity.
 */

export interface MemberJointNotchSpec {
  readonly side: ColumnNotchSide;
  readonly width: Measure;
  readonly depth: Measure;
  readonly slopeSeat?: boolean;
}

export interface MemberJointSpec {
  readonly lowerId: string;
  readonly upperId: string;
  readonly kind?: MemberJointKind;
  readonly lowerFace?: MemberLowerFace;
  readonly upperFace?: MemberUpperFace;
  readonly clearance?: Measure;
  readonly tolerance?: Measure;
  readonly notch?: MemberJointNotchSpec;
  readonly connector?: MemberJointConnector;
  readonly id?: string;
}

export interface VerifyMemberJointOptions {
  /** Fallback tolerance when the joint itself does not declare one. Defaults to 2 mm. */
  readonly tolerance?: Measure;
}

export interface MemberJointModelNotchSpec {
  readonly side: ColumnNotchSide;
  readonly width: Measure;
  /** Optional explicit notch depth; when omitted, derived from the target underside at the seat centre. */
  readonly depth?: Measure;
  /** When true, bevels the notch seat to match a sloped target underside. Defaults to false (level seat). */
  readonly slopeSeat?: boolean;
}

export interface MemberJointModelSpec {
  /** Saved joint ID created by `building.memberJoint` or `building.columnHeadContact`. */
  readonly jointId?: string;
  /** Direct lower column ID (when not referencing a saved jointId). */
  readonly columnId?: string;
  /** Direct upper target ID (when not referencing a saved jointId). */
  readonly targetId?: string;
  /** Desired vertical clearance between cut face and target underside. Defaults to the joint's clearance or 0. */
  readonly clearance?: Measure;
  /** Explicit geometry mode: `"bevel"` (default for flush/clearance) or `"notch"` (default for notch joints). */
  readonly mode?: "bevel" | "notch";
  /** Explicit notch dimensions when `mode === "notch"` (overrides or supplies the joint's notch). */
  readonly notch?: MemberJointModelNotchSpec;
}

export interface MemberJointContactSummary {
  readonly coverage: "full" | "partial" | "none";
  readonly contactAreaMm2: number;
  readonly lowerAreaMm2: number;
  readonly coverageRatio: number;
  readonly minDistanceMm: number | null;
  readonly maxDistanceMm: number | null;
  readonly maxGapMm: number | null;
  readonly maxOverlapMm: number | null;
}

export interface MemberJointPreview {
  readonly ok: boolean;
  readonly reason?: string;
  readonly jointId?: string;
  readonly columnId: string;
  readonly targetId: string;
  readonly headCut?: ColumnHeadCut;
  readonly before?: MemberJointContactSummary | null;
  readonly after?: MemberJointContactSummary | null;
  readonly cornerHeightsMm?: readonly PlannedColumnCorner[];
  /** Explicit engineering scope disclaimer: geometry only. */
  readonly note: string;
}

export type ColumnHeadCutSpec =
  | { readonly kind: "bevel"; readonly offset?: Measure; readonly riseX: number; readonly riseY: number }
  | { readonly kind: "notch"; readonly side: ColumnNotchSide; readonly width: Measure; readonly depth: Measure; readonly seatRiseX?: number; readonly seatRiseY?: number };

export interface SetColumnHeadCutSpec {
  readonly columnId: string;
  /** Explicit bevel or shoulder-notch cut, or `null` to restore a flat square head. */
  readonly cut: ColumnHeadCutSpec | null;
}

const MEMBER_JOINT_OPTIONS = knownOptionKeys<MemberJointSpec>({
  lowerId: true,
  upperId: true,
  kind: true,
  lowerFace: true,
  upperFace: true,
  clearance: true,
  tolerance: true,
  notch: true,
  connector: true,
  id: true,
});

const MEMBER_JOINT_NOTCH_OPTIONS = knownOptionKeys<MemberJointNotchSpec>({
  side: true,
  width: true,
  depth: true,
  slopeSeat: true,
});

const MEMBER_JOINT_CONNECTOR_OPTIONS = knownOptionKeys<MemberJointConnector>({
  specification: true,
  partId: true,
});

const VERIFY_JOINT_OPTIONS = knownOptionKeys<VerifyMemberJointOptions>({
  tolerance: true,
});

const MODEL_JOINT_OPTIONS = knownOptionKeys<MemberJointModelSpec>({
  jointId: true,
  columnId: true,
  targetId: true,
  clearance: true,
  mode: true,
  notch: true,
});

const MODEL_JOINT_NOTCH_OPTIONS = knownOptionKeys<MemberJointModelNotchSpec>({
  side: true,
  width: true,
  depth: true,
  slopeSeat: true,
});

const SET_COLUMN_HEAD_CUT_OPTIONS = knownOptionKeys<SetColumnHeadCutSpec>({
  columnId: true,
  cut: true,
});

const BEVEL_CUT_OPTIONS = knownOptionKeys<Extract<ColumnHeadCutSpec, { kind: "bevel" }>>({
  kind: true,
  offset: true,
  riseX: true,
  riseY: true,
});

const NOTCH_CUT_OPTIONS = knownOptionKeys<Extract<ColumnHeadCutSpec, { kind: "notch" }>>({
  kind: true,
  side: true,
  width: true,
  depth: true,
  seatRiseX: true,
  seatRiseY: true,
});

const GEOMETRY_ONLY_NOTE = "Geometry only; does not infer fasteners, structural performance, or load capacity.";

const mm = (v: Measure, what: string): number => {
  try {
    return measureIn(v, "mm");
  } catch {
    throw new ScriptRunError(`${what} has to be a length, such as units.mm(40) or units.in(2).`);
  }
};

function summarizeContact(result: VerticalFaceContact | null): MemberJointContactSummary | null {
  if (!result) return null;
  const minDist = result.low ? to(result.low.distance, "mm") : null;
  const maxDist = result.high ? to(result.high.distance, "mm") : null;
  return {
    coverage: result.coverage,
    contactAreaMm2: result.contactAreaMm2,
    lowerAreaMm2: result.lowerAreaMm2,
    coverageRatio: result.coverageRatio,
    minDistanceMm: minDist,
    maxDistanceMm: maxDist,
    maxGapMm: maxDist !== null ? Math.max(0, maxDist) : null,
    maxOverlapMm: minDist !== null ? Math.max(0, -minDist) : null,
  };
}

/** Explicitly define a bearing, notch, deliberate clearance or connector joint between two named members. Never infers a joint from proximity. */
export function memberJoint(ctx: ScriptContext, spec: MemberJointSpec): string {
  assertKnownOptions(spec, MEMBER_JOINT_OPTIONS, "memberJoint");
  if (spec.notch) assertKnownOptions(spec.notch, MEMBER_JOINT_NOTCH_OPTIONS, "memberJoint.notch");
  if (spec.connector) assertKnownOptions(spec.connector, MEMBER_JOINT_CONNECTOR_OPTIONS, "memberJoint.connector");
  const id = (spec.id ?? ctx.id("joint")).trim();
  ctx.edit({
    type: "struct.create_column_head_contact",
    id,
    columnId: spec.lowerId,
    targetId: spec.upperId,
    ...(spec.kind !== undefined && { jointKind: spec.kind }),
    ...(spec.lowerFace !== undefined && { lowerFace: spec.lowerFace }),
    ...(spec.upperFace !== undefined && { upperFace: spec.upperFace }),
    ...(spec.clearance !== undefined && { clearanceMm: mm(spec.clearance, "Joint clearance") }),
    ...(spec.tolerance !== undefined && { toleranceMm: mm(spec.tolerance, "Joint tolerance") }),
    ...(spec.notch !== undefined && {
      notch: {
        side: spec.notch.side,
        widthMm: mm(spec.notch.width, "Notch width"),
        depthMm: mm(spec.notch.depth, "Notch depth"),
        ...(spec.notch.slopeSeat !== undefined && { slopeSeat: spec.notch.slopeSeat }),
      },
    }),
    ...(spec.connector !== undefined && { connector: spec.connector }),
  } satisfies Command);
  return id;
}

/** Verify the full contact footprint of an explicitly defined member joint without mutating the model. */
export function verifyMemberJoint(ctx: ScriptContext, jointId: string, options?: VerifyMemberJointOptions): MemberJointVerification {
  if (options !== undefined) assertKnownOptions(options, VERIFY_JOINT_OPTIONS, "verifyMemberJoint");
  const defaultToleranceMm = options?.tolerance !== undefined ? mm(options.tolerance, "Joint tolerance") : 2;
  return onWorking(ctx, "building.verifyMemberJoint", (model) => {
    const raw = model.elements[jointId];
    if (!isLiveElement(raw)) throw new ScriptRunError(`building.verifyMemberJoint: joint "${jointId}" was not found in the read model.`);
    const contact = readColumnHeadContact(raw);
    if (!contact) throw new ScriptRunError(`building.verifyMemberJoint: element "${jointId}" is not a member joint (struct.column_head_contact).`);
    return verifyMemberJointRecord(model, contact, defaultToleranceMm);
  });
}

function planJoint(ctx: ScriptContext, spec: MemberJointModelSpec, helper: string): MemberJointPreview {
  if (spec.notch) assertKnownOptions(spec.notch, MODEL_JOINT_NOTCH_OPTIONS, `${helper}.notch`);
  return onWorking(ctx, `building.${helper}`, (model) => {
    let columnId = spec.columnId;
    let targetId = spec.targetId;
    let clearanceMm = spec.clearance !== undefined ? mm(spec.clearance, "Joint clearance") : undefined;
    let mode = spec.mode;
    let notchInput = spec.notch
      ? {
          side: spec.notch.side,
          widthMm: mm(spec.notch.width, "Notch width"),
          ...(spec.notch.depth !== undefined && { depthMm: mm(spec.notch.depth, "Notch depth") }),
          ...(spec.notch.slopeSeat !== undefined && { slopeSeat: spec.notch.slopeSeat }),
        }
      : undefined;

    if (spec.jointId) {
      const raw = model.elements[spec.jointId];
      if (!isLiveElement(raw)) {
        return { ok: false, reason: `Joint "${spec.jointId}" was not found in the read model.`, jointId: spec.jointId, columnId: columnId ?? "", targetId: targetId ?? "", note: GEOMETRY_ONLY_NOTE };
      }
      const contact = readColumnHeadContact(raw);
      if (!contact) {
        return { ok: false, reason: `Element "${spec.jointId}" is not a member joint.`, jointId: spec.jointId, columnId: columnId ?? "", targetId: targetId ?? "", note: GEOMETRY_ONLY_NOTE };
      }
      columnId ??= contact.columnId;
      targetId ??= contact.targetId;
      clearanceMm ??= contact.clearanceMm ?? 0;
      if (!mode && (contact.jointKind === "notch" || contact.notch)) mode = "notch";
      if (!notchInput && contact.notch) {
        notchInput = {
          side: contact.notch.side,
          widthMm: contact.notch.widthMm,
          depthMm: contact.notch.depthMm,
          ...(contact.notch.slopeSeat !== undefined && { slopeSeat: contact.notch.slopeSeat }),
        };
      }
    }

    if (!columnId || !targetId) {
      return {
        ok: false,
        reason: "Specify either jointId or both columnId and targetId.",
        ...(spec.jointId ? { jointId: spec.jointId } : {}),
        columnId: columnId ?? "",
        targetId: targetId ?? "",
        note: GEOMETRY_ONLY_NOTE,
      };
    }

    const col = model.elements[columnId];
    if (!isLiveElement(col) || col.kind !== "column") {
      return {
        ok: false,
        reason: `Lower member "${columnId}" must be a live vertical column or post to model a head bevel or notch.`,
        ...(spec.jointId ? { jointId: spec.jointId } : {}),
        columnId,
        targetId,
        note: GEOMETRY_ONLY_NOTE,
      };
    }
    const target = model.elements[targetId];
    if (!isLiveElement(target)) {
      return {
        ok: false,
        reason: `Upper target "${targetId}" was not found in the read model.`,
        ...(spec.jointId ? { jointId: spec.jointId } : {}),
        columnId,
        targetId,
        note: GEOMETRY_ONLY_NOTE,
      };
    }

    if (mode === "notch" && !notchInput) {
      return {
        ok: false,
        reason: "Specify explicit notch side and width for notch mode; notches are never inferred.",
        ...(spec.jointId ? { jointId: spec.jointId } : {}),
        columnId,
        targetId,
        note: GEOMETRY_ONLY_NOTE,
      };
    }

    const planned = planColumnHeadCutForTarget(model, col, target, {
      clearanceMm: clearanceMm ?? 0,
      ...(mode === "notch" || (!mode && notchInput) ? { notch: notchInput } : {}),
    });
    if (!planned.ok) {
      return {
        ok: false,
        reason: planned.reason,
        ...(spec.jointId ? { jointId: spec.jointId } : {}),
        columnId,
        targetId,
        note: GEOMETRY_ONLY_NOTE,
      };
    }

    return {
      ok: true,
      ...(spec.jointId ? { jointId: spec.jointId } : {}),
      columnId,
      targetId,
      headCut: planned.headCut,
      before: summarizeContact(planned.before),
      after: summarizeContact(planned.after),
      cornerHeightsMm: planned.cornerHeightsMm,
      note: GEOMETRY_ONLY_NOTE,
    };
  });
}

/** Preview the exact bevel or shoulder-notch geometry for an explicitly selected joint without modifying the model. */
export function previewMemberJoint(ctx: ScriptContext, spec: MemberJointModelSpec): MemberJointPreview {
  assertKnownOptions(spec, MODEL_JOINT_OPTIONS, "previewMemberJoint");
  return planJoint(ctx, spec, "previewMemberJoint");
}

/** Apply the explicitly selected joint geometry (`set_column_head_cut`) so Coordination, 3D views and IFC export share the exact cut solid. */
export function applyMemberJoint(ctx: ScriptContext, spec: MemberJointModelSpec): MemberJointPreview {
  assertKnownOptions(spec, MODEL_JOINT_OPTIONS, "applyMemberJoint");
  const preview = planJoint(ctx, spec, "applyMemberJoint");
  if (!preview.ok || !preview.headCut) {
    throw new ScriptRunError(`building.applyMemberJoint: ${preview.reason ?? "Cannot model the requested joint."}`);
  }
  ctx.edit({
    type: "set_column_head_cut",
    columnId: preview.columnId,
    headCut: preview.headCut,
  } satisfies Command);
  return preview;
}

/** Directly set or clear an explicit bevel or shoulder-notch cut on a rectangular vertical column head. */
export function setColumnHeadCut(ctx: ScriptContext, spec: SetColumnHeadCutSpec): void {
  assertKnownOptions(spec, SET_COLUMN_HEAD_CUT_OPTIONS, "setColumnHeadCut");
  if (spec.cut === null) {
    ctx.edit({ type: "set_column_head_cut", columnId: spec.columnId, headCut: null } satisfies Command);
    return;
  }
  if (spec.cut.kind === "bevel") {
    assertKnownOptions(spec.cut, BEVEL_CUT_OPTIONS, "setColumnHeadCut.cut");
    ctx.edit({
      type: "set_column_head_cut",
      columnId: spec.columnId,
      headCut: {
        kind: "bevel",
        ...(spec.cut.offset !== undefined && { offsetMm: mm(spec.cut.offset, "Bevel offset") }),
        riseX: spec.cut.riseX,
        riseY: spec.cut.riseY,
      },
    } satisfies Command);
    return;
  }
  assertKnownOptions(spec.cut, NOTCH_CUT_OPTIONS, "setColumnHeadCut.cut");
  ctx.edit({
    type: "set_column_head_cut",
    columnId: spec.columnId,
    headCut: {
      kind: "notch",
      side: spec.cut.side,
      widthMm: mm(spec.cut.width, "Notch width"),
      depthMm: mm(spec.cut.depth, "Notch depth"),
      ...(spec.cut.seatRiseX !== undefined && { seatRiseX: spec.cut.seatRiseX }),
      ...(spec.cut.seatRiseY !== undefined && { seatRiseY: spec.cut.seatRiseY }),
    },
  } satisfies Command);
}
