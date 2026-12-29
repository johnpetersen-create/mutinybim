import {
  SPOOL_CUT_RULES,
  SPOOL_VALUE_KEY,
  proposeSpools as kernelProposeSpools,
  spoolAssignmentRefusal,
  spoolMembers,
  spoolNumberProblem,
  spoolNumbers as kernelSpoolNumbers,
  sheetDrawingArea,
  spoolIsoCell,
  spoolIsoPictures,
  spoolSheetFieldPath,
  spoolTakeoff as kernelSpoolTakeoff,
  spoolScheduleFieldPath,
  trailingNumberSequence,
  unitSystemOf,
  type SpoolCutRule,
  type SpoolProposal,
  type SpoolTakeoff,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * Prefab pipe spools and their shop sheets (#2293, first slice). A spool is
 * the pipe segments carrying the same `fab.spool` number and the fittings
 * that go with them; its cut list, fittings and joints are read from the
 * model each time, and a spool sheet prints them live. Propose spools with
 * `routes.proposeSpools`, store them with `routes.makeSpools` (never
 * overwriting another spool), read one with `routes.spoolTakeoff` and draw
 * one sheet per spool with `documents.spoolSheets`.
 */

export type { SpoolCutRule, SpoolFitting, SpoolJoint, SpoolPiece, SpoolProblem, SpoolProposal, SpoolTakeoff, ProposedSpool } from "@permitzip/bim-kernel";

export interface ProposeSpoolsOptions {
  /** Start a new spool before its segments' centreline length would pass this, such as units.ft(32). Absent: no limit. */
  readonly maxLength?: Measure;
  /** A branch off a tee starts its own spool. Absent: true. */
  readonly splitAtBranches?: boolean;
  /** The first number; later ones count up from its trailing digits. Absent: "SP-101". */
  readonly startNumber?: string;
}

export interface SpoolTakeoffOptions {
  /** "takeout" (default): centre to centre less each fitting's take-out. "centre": centre to centre. */
  readonly cutRule?: SpoolCutRule;
}

export interface SpoolSheetsSpec {
  /** The spools to draw, one sheet each, in this order. An empty list draws none. */
  readonly spools: readonly string[];
  /** The first sheet's number, such as "M-601"; later sheets count up from its trailing digits. */
  readonly firstSheet: string;
  /** Also draw a spool schedule sheet with this number, listing every spool on the first spool's system. Absent: none. */
  readonly scheduleSheet?: string;
  readonly cutRule?: SpoolCutRule;
  /** Cap height of the sheet text, such as units.mm(2.5). Absent: the note default. */
  readonly textSize?: Measure;
  /**
   * An isometric of the spool alone beside each sheet's block: a 3D view cropped round the spool's pipe and fittings,
   * with everything else in that box hidden in the view. It needs the whole model (reads: { all: true }) to know what
   * else is in the box. Absent: true. False: the live block alone.
   */
  readonly isometric?: boolean;
}

export interface SpoolSheets {
  /** Sheet id by spool number. */
  readonly sheets: Readonly<Record<string, string>>;
  readonly scheduleSheetId: string | null;
  /** The isometric's 3D view id by spool number; empty when `isometric` is false. */
  readonly isometricViews: Readonly<Record<string, string>>;
}

const PROPOSE_OPTIONS = knownOptionKeys<ProposeSpoolsOptions>({ maxLength: true, splitAtBranches: true, startNumber: true });
const TAKEOFF_OPTIONS = knownOptionKeys<SpoolTakeoffOptions>({ cutRule: true });
const SHEETS_OPTIONS = knownOptionKeys<SpoolSheetsSpec>({ spools: true, firstSheet: true, scheduleSheet: true, cutRule: true, textSize: true, isometric: true });
/** The title block `create_sheet` gives a sheet when none is named. */
const SHEET_TITLE_BLOCK = "arch_d_mutinybim";

const KINDS = ["run_segment", "run_fitting", "mep_system"] as const;

/** Spools read every pipe segment (a number in use elsewhere matters), their fittings and systems: refuse a partial or area-only slice. */
function requireRuns(ctx: ScriptContext, helper: string): void {
  const slice = sliceOf(ctx);
  if (!slice) return;
  if (slice.areaOnly) throw new ScriptReadError(`${helper} reads every spool in the model. Run without a level or zone filter.`);
  const missing = KINDS.filter((k) => !sliceHoldsAll(slice, k));
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads every pipe segment, its fittings and systems: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
}

function cutRuleOf(helper: string, rule: unknown): SpoolCutRule | undefined {
  if (rule === undefined) return undefined;
  if (typeof rule !== "string" || !(SPOOL_CUT_RULES as readonly string[]).includes(rule)) {
    throw new ScriptRunError(`${helper}: cutRule is "takeout" or "centre", not ${JSON.stringify(rule)}.`);
  }
  return rule as SpoolCutRule;
}

function isIdList(ids: unknown): ids is readonly string[] {
  if (!Array.isArray(ids)) return false;
  for (const id of ids) if (typeof id !== "string") return false;
  return true;
}

function idList(helper: string, name: string, ids: unknown): readonly string[] {
  if (!isIdList(ids)) throw new ScriptRunError(`${helper}: ${name} is a list of ids.`);
  return ids;
}

/** `routes.proposeSpools`: divide pipe segments into spools for review. Writes nothing. */
export function proposeSpools(ctx: ScriptContext, segmentIds: readonly string[], options: ProposeSpoolsOptions = {}): SpoolProposal {
  const helper = "routes.proposeSpools";
  assertKnownOptions(options, PROPOSE_OPTIONS, helper);
  requireRuns(ctx, helper);
  const ids = idList(helper, "segmentIds", segmentIds);
  const maxLengthMm = options.maxLength === undefined ? undefined : measureIn(options.maxLength, "mm");
  if (maxLengthMm !== undefined && !(Number.isFinite(maxLengthMm) && maxLengthMm > 0)) throw new ScriptRunError(`${helper}: maxLength is a length more than 0, such as units.ft(32).`);
  if (options.splitAtBranches !== undefined && typeof options.splitAtBranches !== "boolean") throw new ScriptRunError(`${helper}: splitAtBranches is true or false.`);
  return onWorking(ctx, helper, (model) => {
    try {
      return kernelProposeSpools(model.elements, {
        units: unitSystemOf(model),
        segmentIds: ids,
        ...(maxLengthMm !== undefined ? { maxLengthMm } : {}),
        ...(options.splitAtBranches !== undefined ? { splitAtBranches: options.splitAtBranches } : {}),
        ...(options.startNumber !== undefined ? { startNumber: options.startNumber } : {}),
      });
    } catch (e) {
      if (e instanceof RangeError) throw new ScriptRunError(`${helper}: ${e.message}`);
      throw e;
    }
  });
}

/**
 * `routes.makeSpools`: store spool numbers on their segments (`fab.spool`).
 * Refuses, writing nothing, if a segment is already in another spool or a
 * number is already on segments not listed. Every other value is kept.
 */
export function makeSpools(ctx: ScriptContext, spools: readonly { readonly number: string; readonly segmentIds: readonly string[] }[]): readonly string[] {
  const helper = "routes.makeSpools";
  requireRuns(ctx, helper);
  const rows = spools;
  if (!Array.isArray(spools)) throw new ScriptRunError(`${helper}: pass a list of { number, segmentIds }, such as routes.proposeSpools(...).spools.`);
  const clean = Array.from(rows, (s) => {
    if (!s || typeof s !== "object") throw new ScriptRunError(`${helper}: each spool needs a number and segmentIds.`);
    assertKnownOptions(s, knownOptionKeys<{ number: string; segmentIds: readonly string[]; fittingIds?: readonly string[]; centrelineMm?: number }>({ number: true, segmentIds: true, fittingIds: true, centrelineMm: true }), helper);
    if (typeof s.number !== "string") throw new ScriptRunError(`${helper}: each spool needs a number.`);
    return { number: s.number, segmentIds: [...new Set(idList(helper, "segmentIds", s.segmentIds))] };
  });
  const refusal = onWorking(ctx, helper, (model) => spoolAssignmentRefusal(model.elements, clean));
  if (refusal) throw new ScriptRunError(`${helper}: ${refusal.message}`);
  for (const s of clean) ctx.edit({ type: "set_element_values", elementIds: s.segmentIds, values: { [SPOOL_VALUE_KEY]: s.number } });
  return clean.map((s) => s.number);
}

/** `routes.clearSpools`: take these spool numbers off every segment that carries them. A number nothing carries is refused. */
export function clearSpools(ctx: ScriptContext, numbers: readonly string[]): readonly string[] {
  const helper = "routes.clearSpools";
  requireRuns(ctx, helper);
  const list = [...new Set(idList(helper, "numbers", numbers))];
  const cleared = onWorking(ctx, helper, (model) =>
    list.map((n) => {
      const ids = spoolMembers(model.elements, n).segments.map((s) => s.id);
      if (ids.length === 0) throw new ScriptRunError(`${helper}: no segment carries spool number ${n}.`);
      return ids;
    }),
  );
  for (const ids of cleared) ctx.edit({ type: "set_element_values", elementIds: ids, values: { [SPOOL_VALUE_KEY]: null } });
  return cleared.flat();
}

/** `routes.spoolNumbers`: the spool numbers in the model, in natural order (SP-2 before SP-10). */
export function spoolNumbers(ctx: ScriptContext, options: { readonly system?: string } = {}): readonly string[] {
  const helper = "routes.spoolNumbers";
  assertKnownOptions(options, knownOptionKeys<{ system?: string }>({ system: true }), helper);
  requireRuns(ctx, helper);
  return onWorking(ctx, helper, (model) => kernelSpoolNumbers(model.elements, options.system !== undefined ? { systemId: options.system } : {}));
}

/** `routes.spoolTakeoff`: one spool's cut list, fittings, joints and problems, read now. */
export function spoolTakeoff(ctx: ScriptContext, number: string, options: SpoolTakeoffOptions = {}): SpoolTakeoff {
  const helper = "routes.spoolTakeoff";
  assertKnownOptions(options, TAKEOFF_OPTIONS, helper);
  requireRuns(ctx, helper);
  if (typeof number !== "string") throw new ScriptRunError(`${helper}: pass a spool number, such as "SP-101".`);
  const cutRule = cutRuleOf(helper, options.cutRule);
  return onWorking(ctx, helper, (model) => kernelSpoolTakeoff(model.elements, number, { units: unitSystemOf(model), ...(cutRule ? { cutRule } : {}) }));
}

function sheetSequence(helper: string, first: string): (i: number) => string {
  const next = trailingNumberSequence(first.trim());
  if (!next) throw new ScriptRunError(`${helper}: firstSheet must end in digits to count up from, such as "M-601".`);
  return next;
}

/**
 * `documents.spoolSheets`: one sheet per spool, each with a live block that
 * prints the spool's cut list, fittings, joints and checks from the model at
 * every print, and beside it an isometric of the spool alone (unless
 * `isometric` is false); optionally a spool schedule sheet. Refuses a spool no
 * segment carries.
 */
export function spoolSheets(ctx: ScriptContext, spec: SpoolSheetsSpec): SpoolSheets {
  const helper = "documents.spoolSheets";
  assertKnownOptions(spec, SHEETS_OPTIONS, helper);
  requireRuns(ctx, helper);
  const numbers = idList(helper, "spools", spec.spools);
  if (typeof spec.firstSheet !== "string") throw new ScriptRunError(`${helper}: firstSheet is a sheet number, such as "M-601".`);
  const cutRule = cutRuleOf(helper, spec.cutRule) ?? "takeout";
  const { isometric = true } = spec;
  if (typeof isometric !== "boolean") throw new ScriptRunError(`${helper}: isometric is true or false.`);
  for (const n of numbers) {
    const why = spoolNumberProblem(n);
    if (why) throw new ScriptRunError(`${helper}: ${why}`);
  }
  if (new Set(numbers).size !== numbers.length) throw new ScriptRunError(`${helper}: a spool is listed twice.`);
  const systems = onWorking(ctx, helper, (model) =>
    numbers.map((n) => {
      const seg = spoolMembers(model.elements, n).segments[0];
      if (!seg) throw new ScriptRunError(`${helper}: no segment carries spool number ${n}. Store it first with routes.makeSpools.`);
      return seg.systemId;
    }),
  );
  const nextSheet = sheetSequence(helper, spec.firstSheet);
  const cell = spoolIsoCell(sheetDrawingArea({ props: { titleBlock: SHEET_TITLE_BLOCK } }));
  const pictures = isometric && numbers.length > 0
    ? onCompleteWorking(ctx, helper, (model) => spoolIsoPictures(model, numbers.map((spool, i) => ({ spool, sheetNumber: nextSheet(i) })), cell).map((picture, i) => {
      if (!picture) throw new ScriptRunError(`${helper}: nothing in spool ${numbers[i]} has a body to draw, so no isometric can be cropped. Pass isometric: false for the live block alone.`);
      return picture;
    }), `${helper}: the isometric hides what else is in the spool's box, so it needs the whole model. Set reads: { all: true }, or pass isometric: false for the live block alone.`)
    : [];
  const textSize = spec.textSize === undefined ? undefined : measureIn(spec.textSize, "mm");
  const sheets: Record<string, string> = {};
  const isometricViews: Record<string, string> = {};
  numbers.forEach((n, i) => {
    const sheetId = ctx.id(`spool-sheet-${n.toLowerCase()}`);
    ctx.edit({ type: "create_sheet", sheetId, number: nextSheet(i), name: `SPOOL ${n}`, discipline: "mechanical", group: "Spool sheets" });
    ctx.edit({
      type: "add_field_block", itemId: ctx.id(`spool-block-${n.toLowerCase()}`), sheetId, at: { x: 30, y: 30 },
      ...(textSize !== undefined ? { textSize } : {}),
      block: { template: `{${spoolSheetFieldPath(n, cutRule)}}`, title: `SPOOL ${n}`, subjectId: systems[i] ?? "" },
    });
    sheets[n] = sheetId;
    const picture = pictures[i];
    if (picture) {
      const viewId = ctx.id(`spool-iso-${n.toLowerCase()}`);
      ctx.edit({ type: "create_3d_view", viewId, name: picture.name, cropBox: picture.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false });
      ctx.edit({
        type: "set_view_properties", viewId,
        props: {
          detailLevel: "fine", scale: picture.scale,
          ...(picture.phaseId !== undefined ? { phaseId: picture.phaseId } : {}),
          ...(picture.hiddenElementIds.length > 0 ? { hiddenElementIds: [...picture.hiddenElementIds] } : {}),
        },
      });
      ctx.edit({ type: "place_viewport", viewportId: ctx.id(`vp-spool-iso-${n.toLowerCase()}`), sheetId, viewId, center: picture.center, scale: picture.scale });
      isometricViews[n] = viewId;
    }
  });
  let scheduleSheetId: string | null = null;
  if (spec.scheduleSheet !== undefined) {
    const system = systems[0];
    if (!system) throw new ScriptRunError(`${helper}: a spool schedule lists the first spool's system; list at least one spool.`);
    scheduleSheetId = ctx.id("spool-schedule-sheet");
    ctx.edit({ type: "create_sheet", sheetId: scheduleSheetId, number: spec.scheduleSheet, name: "SPOOL SCHEDULE", discipline: "mechanical", group: "Spool sheets" });
    ctx.edit({
      type: "add_field_block", itemId: ctx.id("spool-schedule-block"), sheetId: scheduleSheetId, at: { x: 30, y: 30 },
      ...(textSize !== undefined ? { textSize } : {}),
      block: { template: `{${spoolScheduleFieldPath(cutRule)}}`, title: "SPOOL SCHEDULE", subjectId: system },
    });
  }
  return { sheets, scheduleSheetId, isometricViews };
}
