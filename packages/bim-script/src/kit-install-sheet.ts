// SPDX-License-Identifier: Apache-2.0
import { documentIndex, PAPER_SIZES, sheetDrawingArea, stagedIsoViewCommands, type TitleBlockType } from "@permitzip/bim-kernel";
import {
  installPictureGrid,
  INSTALL_SEQUENCE_MAX_STEPS,
  INSTALL_SEQUENCE_SHEET_ID,
  installStepPictures,
  installSequenceOf,
  installSequenceProblem,
  installSequenceSheetOptions,
  proposeInstallSequence as kernelProposeInstallSequence,
  proposeInstallSequenceProblem,
  type InstallSequence,
  type InstallSequenceInput,
  type InstallSequenceProposal,
  type InstallStepInput,
  type ProposeInstallSequenceInput,
} from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, withWorkingEdits } from "./working";

/**
 * Install sheets per assembly (#2288). A person (or an assistant) writes the
 * order: a list of steps, each naming the elements it installs and a short
 * instruction. `documents.installSequence` reads it against the model;
 * `documents.installSheet` puts it on one sheet as a live block, with one 3D
 * picture per step showing the assembly as it stands once that step is done:
 * what earlier steps put in is greyed and the step's own elements are in ink,
 * hatched so they still read on a black and white print.
 *
 * The block stores the steps, never what it read: each time the sheet draws or
 * prints, every step's parts list (parts by type with a count, duct and pipe
 * by size with their length, fittings by name) is read again, and its CHECK
 * rows list a step element that isn't a member, a member no step names, an
 * element in two steps, one that is no longer in the model and one whose
 * quantity can't be read. Nothing proposes or changes the order.
 */

/** What `documents.proposeInstallSequence` takes: the assembly's name and its members. */
export type ProposeInstallSequenceSpec = ProposeInstallSequenceInput;

/** What `documents.installSequence` reads: the assembly's name, its members, the steps and optional checkpoint cutoff day. */
export type InstallSequenceSpec = InstallSequenceInput;

/** What `documents.installSheet` takes: the sequence and the new sheet. */
export interface InstallSheetSpec extends InstallSequenceInput {
  /** The new sheet's number ("M-730"). A sheet with that number already in the model is refused, never overwritten. */
  readonly number: string;
  /** The sheet's name. Absent: "INSTALL SEQUENCE: <assembly>". */
  readonly name?: string;
  /** One 3D picture per step. Absent: true. False: the live block alone. */
  readonly pictures?: boolean;
  /** The title block (as `documents.sheet` takes it). Absent: the model's default. */
  readonly titleBlock?: string;
}

/** What `documents.installSheet` made, and what the sequence reads as now. */
export interface InstallSheetResult {
  readonly sheetId: string;
  readonly blockId: string;
  /** One 3D view per step, in step order; empty when `pictures` is false. */
  readonly viewIds: readonly string[];
  readonly viewportIds: readonly string[];
  /** The same read `documents.installSequence` gives. */
  readonly sequence: InstallSequence;
  /** Shortcuts into `sequence`: members no step names, and step elements that aren't members. */
  readonly unassigned: readonly string[];
  readonly unknown: readonly string[];
}

const PROPOSE_OPTIONS = knownOptionKeys<ProposeInstallSequenceSpec>({ assembly: true, members: true });
const SEQUENCE_OPTIONS = knownOptionKeys<InstallSequenceSpec>({ assembly: true, members: true, steps: true, on: true });
const SHEET_OPTIONS = knownOptionKeys<InstallSheetSpec>({ assembly: true, members: true, steps: true, on: true, number: true, name: true, pictures: true, titleBlock: true });

function checkedSequence(helper: string, spec: InstallSequenceInput, allowed: ReadonlySet<string>): InstallSequenceInput {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}(ctx, { assembly, members, steps }) takes the assembly and its steps.`);
  assertKnownOptions(spec, allowed, helper);
  const problem = installSequenceProblem(spec);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return {
    assembly: spec.assembly,
    members: spec.members,
    ...(spec.on !== undefined ? { on: spec.on } : {}),
    steps: spec.steps.map((s: InstallStepInput) => ({
      title: s.title,
      elements: s.elements,
      ...(s.note !== undefined ? { note: s.note } : {}),
      ...(s.checkpoint !== undefined ? { checkpoint: s.checkpoint } : {}),
    })),
  };
}

/**
 * `documents.proposeInstallSequence`: propose a deterministic, connection-based
 * step-by-step install order for an assembly (supports and hosts before units
 * and main runs, branches and fittings after mains, terminals last) for human
 * review. Writes nothing and never guesses where disconnected or cyclic items
 * belong — they are surfaced explicitly in `disconnected` and `ambiguous`.
 * Needs the whole model (`reads: { all: true }`).
 */
export function proposeInstallSequenceRead(ctx: ScriptContext, spec: ProposeInstallSequenceSpec): InstallSequenceProposal {
  const helper = "documents.proposeInstallSequence";
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}(ctx, { assembly, members }) takes the assembly name and its member ids.`);
  }
  assertKnownOptions(spec, PROPOSE_OPTIONS, helper);
  const problem = proposeInstallSequenceProblem(spec);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return onCompleteWorking(ctx, helper, (model) => kernelProposeInstallSequence(model, spec));
}

/** `documents.installSequence`: each step's parts list as the model stands, and what doesn't add up. Needs the whole model. */
export function installSequenceRead(ctx: ScriptContext, spec: InstallSequenceSpec): InstallSequence {
  const helper = "documents.installSequence";
  const input = checkedSequence(helper, spec, SEQUENCE_OPTIONS);
  // A member left out of a partial slice would read "not in the model": only the complete model can say that.
  return onCompleteWorking(ctx, helper, (model) => installSequenceOf(model, input));
}

/**
 * `documents.installSheet`: one new sheet for the assembly with the live install sequence block and, unless
 * `pictures` is false, one isometric per step. Step N's picture hides what isn't in yet after step N (later steps'
 * elements and members no step names), greys what earlier steps put in and hatches step N's own elements, so they are
 * the ones in ink and read on paper without colour; it is cropped round every member. Returns the ids and the read.
 */
export function installSheet(ctx: ScriptContext, spec: InstallSheetSpec): InstallSheetResult {
  const helper = "documents.installSheet";
  const input = checkedSequence(helper, spec, SHEET_OPTIONS);
  if (typeof spec.number !== "string" || spec.number.trim() === "") throw new ScriptRunError(`${helper}: give the new sheet a number (number).`);
  if (spec.name !== undefined && (typeof spec.name !== "string" || spec.name.trim() === "")) throw new ScriptRunError(`${helper}: name must be words; leave it out for "INSTALL SEQUENCE: ${input.assembly.trim()}".`);
  if (spec.pictures !== undefined && typeof spec.pictures !== "boolean") throw new ScriptRunError(`${helper}: pictures is true or false.`);
  if (input.steps.length > INSTALL_SEQUENCE_MAX_STEPS) throw new ScriptRunError(`${helper}: one sheet holds at most ${INSTALL_SEQUENCE_MAX_STEPS} steps.`);
  const options = installSequenceSheetOptions(input);
  if ("refused" in options) throw new ScriptRunError(`${helper}: ${options.refused}`);
  const number = spec.number.trim();
  const pictures = spec.pictures ?? true;

  const read = onCompleteWorking(ctx, helper, (model) => {
    const taken = documentIndex(model).sheets.find((sh) => sh.number.trim().toLowerCase() === number.toLowerCase());
    if (taken) throw new ScriptRunError(`${helper}: sheet ${number} is already in the model (${taken.title}). Choose another number; an existing sheet is never overwritten.`);
    const block = spec.titleBlock ?? "arch_d_mutinybim";
    if (!Object.hasOwn(PAPER_SIZES, block)) throw new ScriptRunError(`${helper}: unknown title block ${block}.`);
    const area = sheetDrawingArea({ props: { titleBlock: block as TitleBlockType } });
    const grid = pictures ? installPictureGrid(input.steps.length, area.max) : null;
    if (pictures && !grid) throw new ScriptRunError(`${helper}: ${block} has too little drawing space for these pictures beside the table. Use a larger sheet or pass pictures: false.`);
    const plan = grid ? installStepPictures(model, input, number, grid) : null;
    if (pictures && !plan) throw new ScriptRunError(`${helper}: none of ${input.assembly.trim()}'s elements has a body to draw, so no picture can be cropped. Pass pictures: false for the live block alone.`);
    return { sequence: installSequenceOf(model, input), plan };
  });
  const { sequence, plan } = read;
  const assembly = sequence.assembly;

  return withWorkingEdits(ctx, helper, () => {
    const sheetId = ctx.id("install-sheet");
    ctx.edit({
      type: "create_sheet",
      sheetId,
      number,
      name: spec.name?.trim() ?? `INSTALL SEQUENCE: ${assembly.toUpperCase()}`,
      ...(spec.titleBlock !== undefined ? { titleBlock: spec.titleBlock } : {}),
    });
    const blockId = ctx.id("install-sequence");
    ctx.edit({
      type: "add_field_block",
      itemId: blockId,
      sheetId,
      at: { x: 19, y: 30 },
      textSize: 2.2,
      block: { template: "Install sequence", title: `INSTALL SEQUENCE: ${assembly.toUpperCase()} (LIVE FROM THE MODEL)`, calc: { template: INSTALL_SEQUENCE_SHEET_ID, options: { ...options } } },
    });

    const viewIds: string[] = [];
    const viewportIds: string[] = [];
    if (plan) for (const step of plan.steps) {
      const viewId = ctx.id(`install-step-${step.number}`);
      const viewportId = ctx.id(`vp-install-step-${step.number}`);
      for (const cmd of stagedIsoViewCommands({
        viewId,
        viewportId,
        sheetId,
        name: step.name,
        cropBox: plan.cropBox,
        scale: plan.scale,
        center: step.center,
        hiddenElementIds: step.hidden,
        halftoneElementIds: step.greyed,
        hatchedElementIds: step.hatched,
      })) {
        ctx.edit(cmd);
      }
      viewIds.push(viewId);
      viewportIds.push(viewportId);
    }
    return { sheetId, blockId, viewIds, viewportIds, sequence, unassigned: sequence.unassigned, unknown: sequence.unknown.map((u) => u.id) };
  });
}

export type {
  InstallCheckpointProblem,
  InstallCheckpointStatus,
  InstallOrderEdge,
  InstallOrderEdgeReason,
  InstallPartLine,
  InstallSequence,
  InstallSequenceAmbiguity,
  InstallSequenceInput,
  InstallSequenceProposal,
  InstallStep,
  InstallStepCheckpoint,
  InstallStepCheckpointInput,
  InstallStepInput,
  InstallUnreadable,
  ProposeInstallSequenceInput,
  ProposedInstallStep,
  ProposedInstallStepRole,
} from "@permitzip/bim-kernel/calc-sheets";
