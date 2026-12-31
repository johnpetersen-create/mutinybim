import {
  SPOOL_CUT_RULES,
  SPOOL_VALUE_KEY,
  encodeSpoolTakeoutTableValues,
  proposeSpools as kernelProposeSpools,
  spoolAssignmentRefusal,
  spoolInstallSequence as kernelSpoolInstallSequence,
  spoolIsoAnnotations,
  spoolIsoCell,
  spoolIsoPictures,
  spoolMembers,
  spoolNumberProblem,
  spoolNumbers as kernelSpoolNumbers,
  sheetDrawingArea,
  spoolScheduleFieldPath,
  spoolSheetFieldPath,
  spoolSplitCommands,
  spoolTakeoff as kernelSpoolTakeoff,
  stagedIsoViewCommands,
  trailingNumberSequence,
  unitSystemOf,
  type ProposedSplit,
  type SpoolCutRule,
  type SpoolDomain,
  type SpoolInstallSequenceInput,
  type SpoolProposal,
  type SpoolTakeoff,
  type SpoolTakeoutEntry,
  type SpoolTakeoutTable,
} from "@permitzip/bim-kernel";
import type { InstallSequenceInput } from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * Prefab pipe and duct spools and their shop sheets (#2293). A spool is the
 * pipe or sheet-metal duct segments carrying the same `fab.spool` number and
 * the fittings that go with them; its cut list, fittings and joints are read
 * from the model each time, and a spool sheet prints them live. Propose spools
 * with `routes.proposeSpools`, store them with `routes.makeSpools` (never
 * overwriting another spool or mixing pipe and duct in one spool), read one
 * with `routes.spoolTakeoff` and draw one sheet per spool with
 * `documents.spoolSheets`.
 */

export type {
  ProposedSplit,
  ProposedSpool,
  SpoolCutRule,
  SpoolDomain,
  SpoolFitting,
  SpoolInstallSequenceInput,
  SpoolJoint,
  SpoolPiece,
  SpoolProblem,
  SpoolProposal,
  SpoolTakeoff,
  SpoolTakeoutEntry,
  SpoolTakeoutTable,
} from "@permitzip/bim-kernel";

/** One row of a fabricator's fitting take-out table, with typed lengths (`units.in(...)`, `units.mm(...)`). */
export interface SpoolTakeoutEntryInput {
  /** Fitting family id (e.g. "pipe.water.elbow_90", "duct.elbow.radius") or part type id. At least one of `family` or `fittingType` is required. */
  readonly family?: string;
  /** Fitting kind (e.g. "elbow", "tee", "wye", "transition", "tap", "cap", "offset", "accessory"). */
  readonly fittingType?: SpoolTakeoutEntry["fittingType"];
  /** Nominal pipe size (e.g. `units.in(4)`). Omit to match any size. */
  readonly nominal?: Measure;
  /** Branch nominal pipe size (e.g. `units.in(2)`) for hosted tees/wyes. Omit to match any branch size. */
  readonly branchNominal?: Measure;
  /** Rectangular or oval duct width (e.g. `units.in(24)` or `units.mm(600)`). Omit to match any width. */
  readonly width?: Measure;
  /** Rectangular or oval duct height (e.g. `units.in(12)` or `units.mm(300)`). Omit to match any height. */
  readonly height?: Measure;
  /** Round duct diameter (e.g. `units.in(12)` or `units.mm(300)`). Omit to match any diameter. */
  readonly diameter?: Measure;
  /** Take-out at each port (or branch outlet take-out on a hosted tee/wye/tap). */
  readonly takeout: Measure;
  /** Hosted tee/wye/accessory: distance from centre to each run cut end. Defaults to `takeout`. */
  readonly runHalf?: Measure;
  /** Hosted tee/wye/tap: branch outlet take-out. Defaults to `takeout`. */
  readonly branchTakeout?: Measure;
  /** Per-port take-outs for asymmetric fittings, keyed by port id (e.g. `{ a: units.in(4.5), b: units.in(3) }`). */
  readonly portTakeouts?: Readonly<Record<string, Measure>>;
}

/** Explicit fabricator take-out override table for spool cut lengths. */
export interface SpoolTakeoutTableInput {
  /** Optional name printed in the cut-list heading (e.g. "Shop Standard A"). */
  readonly name?: string;
  /** Optional root/weld gap deducted per fitting end (split half/half at plain butt joints). Default: 0. */
  readonly weldGap?: Measure;
  readonly entries: readonly SpoolTakeoutEntryInput[];
}

export interface ProposeSpoolsOptions {
  /** Start a new spool before its segments' centreline length would pass this, such as units.ft(32). Absent: no limit. */
  readonly maxLength?: Measure;
  /** A branch off a tee starts its own spool. Absent: true. */
  readonly splitAtBranches?: boolean;
  /**
   * When true and `maxLength` is set, plan legal field-joint splits along any over-long segment and group the
   * post-split pieces into spools. Writes nothing; pass `{ splits: proposal.splits }` to `routes.makeSpools` to apply them.
   * Absent: false.
   */
  readonly splitLongSegments?: boolean;
  /** The first number; later ones count up from its trailing digits. Absent: "SP-101". */
  readonly startNumber?: string;
}

export interface MakeSpoolsOptions {
  /** Planned field-joint splits from `routes.proposeSpools(..., { splitLongSegments: true }).splits`, applied before tagging spools. */
  readonly splits?: readonly ProposedSplit[];
}

export interface SplitRunOptions {
  /** Optional id prefix for the new tail segment (`${idPrefix}-s1`). */
  readonly idPrefix?: string;
}

export interface SpoolTakeoffOptions {
  /** "takeout" (default): centre to centre less each fitting's take-out. "centre": centre to centre. "fabricator": only `takeoutTable` (or stored on the system). */
  readonly cutRule?: SpoolCutRule;
  /** Explicit fabricator take-out table (overrides matching fittings under "takeout", required source under "fabricator"). */
  readonly takeoutTable?: SpoolTakeoutTableInput;
}

export interface SpoolSheetsSpec {
  /** The spools to draw, one sheet each, in this order. An empty list draws none. */
  readonly spools: readonly string[];
  /** The first sheet's number, such as "M-601"; later sheets count up from its trailing digits. */
  readonly firstSheet: string;
  /** Also draw a spool schedule sheet with this number, listing every spool on the first spool's system. Absent: none. */
  readonly scheduleSheet?: string;
  readonly cutRule?: SpoolCutRule;
  /** Explicit fabricator take-out table; stored on each spool's system when `cutRule` is `"fabricator"` so live blocks read it at every print. */
  readonly takeoutTable?: SpoolTakeoutTableInput;
  /** Cap height of the sheet text, such as units.mm(2.5). Absent: the note default. */
  readonly textSize?: Measure;
  /**
   * An isometric of the spool alone beside each sheet's block: a 3D view cropped round the spool's pipe and fittings,
   * with everything else in that box hidden in the view. It needs the whole model (reads: { all: true }) to know what
   * else is in the box. Absent: true. False: the live block alone.
   */
  readonly isometric?: boolean;
  /**
   * Annotate each spool isometric with piece marks (`P1`, `P2`, ...), fitting marks (`F1`, `F2`, ...), and
   * cut-length 3D dimensions (locking the 3D view). Absent: true when `isometric` is true.
   */
  readonly annotateIsometric?: boolean;
  /**
   * Reuse install-sheet staged graphics (#2288) on each spool isometric: earlier spools in `spools` stay visible
   * and greyed (`halftoneElementIds`) when inside the crop box, and the current spool's pipe and fittings are
   * hatched (`hatchedElementIds`) for black-and-white print clarity. Absent: false (each spool isolated alone).
   */
  readonly stagedContext?: boolean;
}

/** Input for `documents.spoolInstallSequence`: build an `#2288` install sequence from ordered prefab spools. */
export type SpoolInstallSequenceSpec = SpoolInstallSequenceInput;

export interface SpoolSheets {
  /** Sheet id by spool number. */
  readonly sheets: Readonly<Record<string, string>>;
  readonly scheduleSheetId: string | null;
  /** The isometric's 3D view id by spool number; empty when `isometric` is false. */
  readonly isometricViews: Readonly<Record<string, string>>;
}

const PROPOSE_OPTIONS = knownOptionKeys<ProposeSpoolsOptions>({ maxLength: true, splitAtBranches: true, splitLongSegments: true, startNumber: true });
const MAKE_OPTIONS = knownOptionKeys<MakeSpoolsOptions>({ splits: true });
const SPLIT_OPTIONS = knownOptionKeys<SplitRunOptions>({ idPrefix: true });
const TAKEOFF_OPTIONS = knownOptionKeys<SpoolTakeoffOptions>({ cutRule: true, takeoutTable: true });
const SHEETS_OPTIONS = knownOptionKeys<SpoolSheetsSpec>({ spools: true, firstSheet: true, scheduleSheet: true, cutRule: true, takeoutTable: true, textSize: true, isometric: true, annotateIsometric: true, stagedContext: true });
const SPOOL_SEQ_OPTIONS = knownOptionKeys<SpoolInstallSequenceSpec>({ assembly: true, spools: true, checkpoints: true, on: true });
const TABLE_OPTIONS = knownOptionKeys<SpoolTakeoutTableInput>({ name: true, weldGap: true, entries: true });
const ENTRY_OPTIONS = knownOptionKeys<SpoolTakeoutEntryInput>({ family: true, fittingType: true, nominal: true, branchNominal: true, width: true, height: true, diameter: true, takeout: true, runHalf: true, branchTakeout: true, portTakeouts: true });
/** The title block `create_sheet` gives a sheet when none is named. */
const SHEET_TITLE_BLOCK = "arch_d_mutinybim";

const KINDS = ["run_segment", "run_fitting", "mep_system"] as const;

/** Spools read every pipe and duct segment (a number in use elsewhere matters), their fittings and systems: refuse a partial or area-only slice. */
function requireRuns(ctx: ScriptContext, helper: string): void {
  const slice = sliceOf(ctx);
  if (!slice) return;
  if (slice.areaOnly) throw new ScriptReadError(`${helper} reads every spool in the model. Run without a level or zone filter.`);
  const missing = KINDS.filter((k) => !sliceHoldsAll(slice, k));
  if (missing.length > 0) {
    throw new ScriptReadError(`${helper} reads every pipe and duct segment, its fittings and systems: add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or set reads: { all: true }).`);
  }
}

function cutRuleOf(helper: string, rule: unknown): SpoolCutRule | undefined {
  if (rule === undefined) return undefined;
  if (typeof rule !== "string" || !(SPOOL_CUT_RULES as readonly string[]).includes(rule)) {
    throw new ScriptRunError(`${helper}: cutRule is "takeout", "centre", or "fabricator", not ${JSON.stringify(rule)}.`);
  }
  return rule as SpoolCutRule;
}

function lengthMmValue(helper: string, field: string, value: Measure, allowZero: boolean): number {
  let mm: number;
  try {
    mm = measureIn(value, "mm");
  } catch {
    throw new ScriptRunError(`${helper}: ${field} must be a length (units.in(...), units.mm(...)).`);
  }
  if (!Number.isFinite(mm) || (allowZero ? mm < 0 : mm <= 0)) {
    throw new ScriptRunError(`${helper}: ${field} must be ${allowZero ? "0 or more" : "more than 0"}.`);
  }
  return mm;
}

function toKernelTakeoutTable(helper: string, input: SpoolTakeoutTableInput | undefined): SpoolTakeoutTable | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ScriptRunError(`${helper}: takeoutTable must be an object with entries.`);
  }
  assertKnownOptions(input, TABLE_OPTIONS, `${helper}.takeoutTable`);
  const rawEntries: readonly SpoolTakeoutEntryInput[] = input.entries;
  if (!Array.isArray(rawEntries)) throw new ScriptRunError(`${helper}: takeoutTable.entries must be a list.`);
  const weldGapMm = input.weldGap === undefined ? undefined : lengthMmValue(helper, "takeoutTable.weldGap", input.weldGap, true);
  const entries: SpoolTakeoutEntry[] = input.entries.map((raw, i) => {
    const label = `${helper}.takeoutTable.entries[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ScriptRunError(`${label} must be an object.`);
    assertKnownOptions(raw, ENTRY_OPTIONS, label);
    let portTakeoutsMm: Record<string, number> | undefined;
    if (raw.portTakeouts !== undefined) {
      if (!raw.portTakeouts || typeof raw.portTakeouts !== "object" || Array.isArray(raw.portTakeouts)) {
        throw new ScriptRunError(`${label}.portTakeouts must be an object of port id to length.`);
      }
      portTakeoutsMm = {};
      for (const [port, m] of Object.entries(raw.portTakeouts)) {
        portTakeoutsMm[port] = lengthMmValue(helper, `${label}.portTakeouts.${port}`, m as Measure, true);
      }
    }
    return {
      ...(raw.family !== undefined ? { family: raw.family } : {}),
      ...(raw.fittingType !== undefined ? { fittingType: raw.fittingType } : {}),
      ...(raw.nominal !== undefined ? { nominalMm: lengthMmValue(helper, `${label}.nominal`, raw.nominal, false) } : {}),
      ...(raw.branchNominal !== undefined ? { branchNominalMm: lengthMmValue(helper, `${label}.branchNominal`, raw.branchNominal, false) } : {}),
      ...(raw.width !== undefined ? { widthMm: lengthMmValue(helper, `${label}.width`, raw.width, false) } : {}),
      ...(raw.height !== undefined ? { heightMm: lengthMmValue(helper, `${label}.height`, raw.height, false) } : {}),
      ...(raw.diameter !== undefined ? { diameterMm: lengthMmValue(helper, `${label}.diameter`, raw.diameter, false) } : {}),
      takeoutMm: lengthMmValue(helper, `${label}.takeout`, raw.takeout, true),
      ...(raw.runHalf !== undefined ? { runHalfMm: lengthMmValue(helper, `${label}.runHalf`, raw.runHalf, true) } : {}),
      ...(raw.branchTakeout !== undefined ? { branchTakeoutMm: lengthMmValue(helper, `${label}.branchTakeout`, raw.branchTakeout, true) } : {}),
      ...(portTakeoutsMm !== undefined ? { portTakeoutsMm } : {}),
    };
  });
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(weldGapMm !== undefined ? { weldGapMm } : {}),
    entries,
  };
}

/** `routes.split`: split a straight duct or pipe segment into two joined pieces at distance `at` from its start. */
export function split(ctx: ScriptContext, segmentId: string, at: Measure, options: SplitRunOptions = {}): { readonly headId: string; readonly tailId: string } {
  const helper = "routes.split";
  assertKnownOptions(options, SPLIT_OPTIONS, helper);
  if (typeof segmentId !== "string" || segmentId.trim() === "") throw new ScriptRunError(`${helper}: pass a run segment id.`);
  const atMm = Math.round(lengthMmValue(helper, "at", at, false) * 1000) / 1000;
  const idPrefix = options.idPrefix ?? ctx.id(`${segmentId}-split`);
  ctx.edit({ type: "split_run", idPrefix, segmentId, atMm });
  return { headId: segmentId, tailId: `${idPrefix}-s1` };
}

/** `routes.setSpoolTakeouts`: store (or clear with `null`) a fabricator take-out table on a system (`fab.spool_takeouts`). */
export function setSpoolTakeouts(ctx: ScriptContext, systemId: string, table: SpoolTakeoutTableInput | null): { readonly systemId: string } {
  const helper = "routes.setSpoolTakeouts";
  if (typeof systemId !== "string" || systemId.trim() === "") throw new ScriptRunError(`${helper}: pass a system id.`);
  const kernelTable = table === null ? null : toKernelTakeoutTable(helper, table) ?? null;
  const values = onWorking(ctx, helper, (model) => {
    const sys = model.elements[systemId];
    if (sys?.kind !== "mep_system") throw new ScriptRunError(`${helper}: ${systemId} is not a system in the model (add "mep_system" to reads.kinds).`);
    try {
      return encodeSpoolTakeoutTableValues(kernelTable, sys.values);
    } catch (e) {
      if (e instanceof RangeError) throw new ScriptRunError(`${helper}: ${e.message}`);
      throw e;
    }
  });
  ctx.edit({ type: "set_element_values", elementIds: [systemId], values });
  return { systemId };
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

/** `routes.proposeSpools`: divide pipe or duct segments into spools for review. Writes nothing. */
export function proposeSpools(ctx: ScriptContext, segmentIds: readonly string[], options: ProposeSpoolsOptions = {}): SpoolProposal {
  const helper = "routes.proposeSpools";
  assertKnownOptions(options, PROPOSE_OPTIONS, helper);
  requireRuns(ctx, helper);
  const ids = idList(helper, "segmentIds", segmentIds);
  const maxLengthMm = options.maxLength === undefined ? undefined : measureIn(options.maxLength, "mm");
  if (maxLengthMm !== undefined && !(Number.isFinite(maxLengthMm) && maxLengthMm > 0)) throw new ScriptRunError(`${helper}: maxLength is a length more than 0, such as units.ft(32).`);
  if (options.splitAtBranches !== undefined && typeof options.splitAtBranches !== "boolean") throw new ScriptRunError(`${helper}: splitAtBranches is true or false.`);
  if (options.splitLongSegments !== undefined && typeof options.splitLongSegments !== "boolean") throw new ScriptRunError(`${helper}: splitLongSegments is true or false.`);
  return onWorking(ctx, helper, (model) => {
    try {
      return kernelProposeSpools(model.elements, {
        units: unitSystemOf(model),
        segmentIds: ids,
        settings: model.settings,
        ...(maxLengthMm !== undefined ? { maxLengthMm } : {}),
        ...(options.splitAtBranches !== undefined ? { splitAtBranches: options.splitAtBranches } : {}),
        ...(options.splitLongSegments !== undefined ? { splitLongSegments: options.splitLongSegments } : {}),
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
 * When `options.splits` is given (from `routes.proposeSpools(..., { splitLongSegments: true }).splits`),
 * applies those field-joint splits first so the resulting pieces match `spools`.
 * Refuses, writing nothing, if a segment is already in another spool or a
 * number is already on segments not listed. Every other value is kept.
 */
export function makeSpools(
  ctx: ScriptContext,
  spools: readonly { readonly number: string; readonly segmentIds: readonly string[] }[],
  options: MakeSpoolsOptions = {},
): readonly string[] {
  const helper = "routes.makeSpools";
  assertKnownOptions(options, MAKE_OPTIONS, helper);
  requireRuns(ctx, helper);
  const rows = spools;
  if (!Array.isArray(spools)) throw new ScriptRunError(`${helper}: pass a list of { number, segmentIds }, such as routes.proposeSpools(...).spools.`);
  const clean = Array.from(rows, (s) => {
    if (!s || typeof s !== "object") throw new ScriptRunError(`${helper}: each spool needs a number and segmentIds.`);
    assertKnownOptions(s, knownOptionKeys<{ number: string; domain?: SpoolDomain; segmentIds: readonly string[]; fittingIds?: readonly string[]; centrelineMm?: number }>({ number: true, domain: true, segmentIds: true, fittingIds: true, centrelineMm: true }), helper);
    if (typeof s.number !== "string") throw new ScriptRunError(`${helper}: each spool needs a number.`);
    return { number: s.number, segmentIds: [...new Set(idList(helper, "segmentIds", s.segmentIds))] };
  });
  if (options.splits !== undefined) {
    if (!Array.isArray(options.splits)) throw new ScriptRunError(`${helper}: splits must be a list of planned splits from routes.proposeSpools.`);
    for (const cmd of spoolSplitCommands(options.splits)) ctx.edit(cmd);
  }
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
  const takeoutTable = toKernelTakeoutTable(helper, options.takeoutTable);
  return onWorking(ctx, helper, (model) => {
    try {
      return kernelSpoolTakeoff(model.elements, number, {
        units: unitSystemOf(model),
        ...(cutRule ? { cutRule } : {}),
        ...(takeoutTable ? { takeoutTable } : {}),
      });
    } catch (e) {
      if (e instanceof RangeError) throw new ScriptRunError(`${helper}: ${e.message}`);
      throw e;
    }
  });
}

function sheetSequence(helper: string, first: string): (i: number) => string {
  const next = trailingNumberSequence(first.trim());
  if (!next) throw new ScriptRunError(`${helper}: firstSheet must end in digits to count up from, such as "M-601".`);
  return next;
}

/**
 * `documents.spoolSheets`: one sheet per spool, each with a live block that
 * prints the spool's cut list, fittings, joints and checks from the model at
 * every print, and beside it an annotated isometric of the spool alone (unless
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
  const takeoutTable = toKernelTakeoutTable(helper, spec.takeoutTable);
  const { isometric = true, annotateIsometric = true, stagedContext = false } = spec;
  if (typeof isometric !== "boolean") throw new ScriptRunError(`${helper}: isometric is true or false.`);
  if (typeof annotateIsometric !== "boolean") throw new ScriptRunError(`${helper}: annotateIsometric is true or false.`);
  if (typeof stagedContext !== "boolean") throw new ScriptRunError(`${helper}: stagedContext is true or false.`);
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
  if (takeoutTable && cutRule === "fabricator") {
    const uniqueSystems = [...new Set(systems)];
    for (const sysId of uniqueSystems) {
      const encoded = onWorking(ctx, helper, (model) => {
        const sys = model.elements[sysId];
        return encodeSpoolTakeoutTableValues(takeoutTable, sys?.kind === "mep_system" ? sys.values : undefined);
      });
      ctx.edit({ type: "set_element_values", elementIds: [sysId], values: encoded });
    }
  }
  const nextSheet = sheetSequence(helper, spec.firstSheet);
  const cell = spoolIsoCell(sheetDrawingArea({ props: { titleBlock: SHEET_TITLE_BLOCK } }));
  const viewIds = numbers.map((n) => (isometric ? ctx.id(`spool-iso-${n.toLowerCase()}`) : ""));
  const isoPlans = isometric && numbers.length > 0
    ? onCompleteWorking(ctx, helper, (model) => {
      const priorIds: string[] = [];
      const requests = numbers.map((spool, i) => {
        const earlierMemberIds = stagedContext ? [...priorIds] : undefined;
        if (stagedContext) {
          const m = spoolMembers(model.elements, spool);
          for (const s of m.segments) priorIds.push(s.id);
          for (const f of m.fittings) priorIds.push(f.id);
        }
        return {
          spool,
          sheetNumber: nextSheet(i),
          ...(earlierMemberIds && earlierMemberIds.length > 0 ? { earlierMemberIds } : {}),
          ...(stagedContext ? { hatchSpool: true } : {}),
        };
      });
      const pics = spoolIsoPictures(model, requests, cell);
      return pics.map((picture, i) => {
        const n = numbers[i] ?? "";
        const viewId = viewIds[i] ?? "";
        if (!picture) throw new ScriptRunError(`${helper}: nothing in spool ${n} has a body to draw, so no isometric can be cropped. Pass isometric: false for the live block alone.`);
        const takeoff = annotateIsometric
          ? kernelSpoolTakeoff(model.elements, n, { units: unitSystemOf(model), cutRule, ...(takeoutTable ? { takeoutTable } : {}) })
          : null;
        const annotations = takeoff
          ? spoolIsoAnnotations(model, viewId, picture, takeoff, { lockView: false, units: unitSystemOf(model) })
          : null;
        return { picture, annotations };
      });
    }, `${helper}: the isometric hides what else is in the spool's box, so it needs the whole model. Set reads: { all: true }, or pass isometric: false for the live block alone.`)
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
    const plan = isoPlans[i];
    const viewId = viewIds[i];
    if (plan && viewId) {
      const { picture, annotations } = plan;
      const viewCmds = stagedIsoViewCommands({
        viewId,
        viewportId: ctx.id(`vp-spool-iso-${n.toLowerCase()}`),
        sheetId,
        name: picture.name,
        cropBox: picture.cropBox,
        scale: picture.scale,
        center: picture.center,
        ...(annotations ? { locked: true } : {}),
        ...(picture.phaseId !== undefined ? { phaseId: picture.phaseId } : {}),
        ...(picture.hiddenElementIds.length > 0 ? { hiddenElementIds: picture.hiddenElementIds } : {}),
        ...(picture.halftoneElementIds && picture.halftoneElementIds.length > 0 ? { halftoneElementIds: picture.halftoneElementIds } : {}),
        ...(picture.hatchedElementIds && picture.hatchedElementIds.length > 0 ? { hatchedElementIds: picture.hatchedElementIds } : {}),
      });
      // Emit create_3d_view + set_view_properties, then optional annotations, then place_viewport.
      const [createViewCmd, setPropsCmd, placeViewportCmd] = viewCmds;
      if (createViewCmd) ctx.edit(createViewCmd);
      if (setPropsCmd) ctx.edit(setPropsCmd);
      if (annotations) {
        for (const cmd of annotations.commands) ctx.edit(cmd);
      }
      if (placeViewportCmd) ctx.edit(placeViewportCmd);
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

/**
 * `documents.spoolInstallSequence`: build an `#2288` install sequence from an
 * ordered list of prefabricated spools (#2293) — one step per spool with its
 * pipe segments, fittings, joint summary note, and optional inspection
 * checkpoints (#2286) — ready to pass to `documents.installSequence` or
 * `documents.installSheet`. Writes nothing.
 */
export function spoolInstallSequenceRead(ctx: ScriptContext, spec: SpoolInstallSequenceSpec): InstallSequenceInput {
  const helper = "documents.spoolInstallSequence";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}(ctx, { assembly, spools }) takes the assembly name and ordered spool numbers.`);
  }
  assertKnownOptions(spec, SPOOL_SEQ_OPTIONS, helper);
  requireRuns(ctx, helper);
  if (typeof spec.assembly !== "string" || spec.assembly.trim() === "") {
    throw new ScriptRunError(`${helper}: name the assembly (assembly).`);
  }
  const spools = idList(helper, "spools", spec.spools);
  for (const n of spools) {
    const why = spoolNumberProblem(n);
    if (why) throw new ScriptRunError(`${helper}: ${why}`);
  }
  return onWorking(ctx, helper, (model) => {
    try {
      return kernelSpoolInstallSequence(model, { ...spec, spools });
    } catch (e) {
      if (e instanceof RangeError) throw new ScriptRunError(`${helper}: ${e.message}.`);
      throw e;
    }
  });
}
