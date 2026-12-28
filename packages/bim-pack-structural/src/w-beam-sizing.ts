import { executeCommand, guard, isLiveElement, refuse, type BimElement, type CommandContext, type ElementId, type ExecuteResult, type ModelState, type PackCommand } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-kernel/elements";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { sectionNameOf, steelSectionOf } from "./frame";
import { sectionById } from "./sections";
import { runWBeamDesign, wBeamDesignInputSchema } from "./w-beam-design";

export const W_BEAM_SIZING_STATE_KEY = "struct.w_beam.sizing_state";
export const W_BEAM_SIZING_SECTION_KEY = "struct.w_beam.sizing_section";
export const W_BEAM_SIZING_RUN_KEY = "struct.w_beam.sizing_run_key";
export const W_BEAM_SIZING_CATALOGUE_KEY = "struct.w_beam.sizing_catalogue";
export const W_BEAM_SIZING_REASON_KEY = "struct.w_beam.sizing_reason";

export const SET_W_BEAM_SECTION_COMMAND = "struct.set_w_beam_section";

export const setWBeamSectionCommandSchema = z.object({
  type: z.literal(SET_W_BEAM_SECTION_COMMAND),
  beam_id: z.string().trim().min(1).max(200),
  designation: z.string().trim().min(1).max(120),
  /** Initial sizing is one-shot; re-optimization is an explicit user action; override records engineer ownership. */
  mode: z.enum(["initial", "reoptimize", "manual_override"]),
  run_key: z.string().trim().min(1).max(64),
  catalogue_publication: z.string().trim().min(1).max(120),
  catalogue_release: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(1).max(240),
  /** Automatic selections are re-evaluated against the current model and explicit inputs at application time. */
  design_input: wBeamDesignInputSchema.optional(),
  /** Re-optimization and manual override name the section seen in the preview. */
  expected_current_section: z.string().trim().max(120).nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.mode === "manual_override" && value.design_input !== undefined) {
    ctx.addIssue({ code: "custom", path: ["design_input"], message: "Manual overrides do not carry an automatic sizing result." });
  }
  if (value.mode !== "manual_override" && value.design_input === undefined) {
    ctx.addIssue({ code: "custom", path: ["design_input"], message: "Initial sizing and re-optimization require the explicit design inputs so the selected result can be rechecked." });
  }
  if (value.design_input !== undefined && value.design_input.beam_id !== value.beam_id) {
    ctx.addIssue({ code: "custom", path: ["design_input", "beam_id"], message: "The sizing calculation must name the same beam as the assignment." });
  }
});

type SetWBeamSectionCommand = z.output<typeof setWBeamSectionCommandSchema>;

declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes {
    [SET_W_BEAM_SECTION_COMMAND]: SetWBeamSectionCommand;
  }
}

function currentSection(model: ModelState, beam: BimElement): string | null {
  const value = elementTypeValue(model.elements, beam, "struct.section");
  if (value !== undefined && typeof value !== "string") {
    refuse("invalid_value", `${beam.id} has a non-text struct.section. Correct the beam or its type and review the section again.`, [beam.id]);
  }
  if (value?.trim()) return value.trim();
  // A legacy beam can already draw a catalogue section from its name. The
  // default "Beam" and other free-form labels carry no section assignment.
  const name = sectionNameOf(model.elements, beam);
  return name && steelSectionOf(model.elements, beam) ? name : null;
}

function executeSetSection(model: ModelState, command: PackCommand, context: CommandContext): ExecuteResult {
  const parsed = setWBeamSectionCommandSchema.safeParse(command);
  if (!parsed.success) refuse("invalid_value", "The W-beam section assignment command is invalid.");
  const input: SetWBeamSectionCommand = parsed.data;
  const found = model.elements[input.beam_id];
  if (!isLiveElement(found) || found.kind !== "beam" || found.classId !== "struct.beam_steel") refuse("wrong_kind", `${input.beam_id} is not a modeled structural steel beam.`, [input.beam_id as ElementId]);
  if (input.mode !== "manual_override") {
    if (input.design_input === undefined) refuse("invalid_value", "The automatic section selection needs the original design inputs.", [found.id]);
    const checked = runWBeamDesign(input.design_input, model);
    const result = checked.detail as import("./w-beam-design").WBeamDesignResult;
    if (result.status !== "selected" || result.selected_designation !== input.designation) {
      const reason = result.status === "incomplete" ? result.diagnostics[0] : undefined;
      refuse("invalid_value", reason ?? `The sizing inputs no longer select ${input.designation} for ${input.beam_id}. Run the design again and review its result.`, [found.id]);
    }
    if (input.catalogue_publication !== result.catalogue.publication || input.catalogue_release !== result.catalogue.release) {
      refuse("invalid_value", "The assignment's recorded catalogue source does not match the source in the rechecked sizing inputs.", [found.id]);
    }
  }
  const existing = currentSection(model, found);
  const state = found.values?.[W_BEAM_SIZING_STATE_KEY];
  if (input.expected_current_section !== undefined && input.expected_current_section !== existing) {
    refuse("invalid_value", `${input.beam_id}'s section changed after the sizing preview. Review the beam and run the design again.`, [found.id]);
  }
  if (input.mode === "initial") {
    if (existing !== null || state !== undefined) refuse("invalid_value", `${input.beam_id} already has a section or sizing state. Initial sizing will not replace an existing or engineer-controlled section.`, [found.id]);
  } else if (input.mode === "reoptimize") {
    if (input.expected_current_section === undefined) refuse("invalid_value", "Re-optimization must name the section seen in the preview.", [found.id]);
  } else if (input.expected_current_section === undefined) {
    refuse("invalid_value", "A manual override must name the section seen in the preview, including null for an unassigned beam.", [found.id]);
  }

  const section = sectionById(input.designation);
  if (!section) refuse("invalid_value", `${input.designation} is not a wide-flange section in the Structural catalogue. Choose a section the model can draw.`, [found.id]);

  // Use the same element edit as the Inspector, including its write policy and
  // any registered section resolver. A refusal must also leave sizing metadata untouched.
  return executeCommand(model, {
    type: "set_element_values",
    elementIds: [found.id],
    values: {
      "struct.section": section.id,
      [W_BEAM_SIZING_STATE_KEY]: input.mode === "manual_override" ? "engineer_selected" : "calculation_selected",
      [W_BEAM_SIZING_SECTION_KEY]: section.id,
      [W_BEAM_SIZING_RUN_KEY]: input.run_key,
      [W_BEAM_SIZING_CATALOGUE_KEY]: `${input.catalogue_publication} ${input.catalogue_release}`,
      [W_BEAM_SIZING_REASON_KEY]: input.reason,
    },
  }, context);
}

export const SET_W_BEAM_SECTION_COMMAND_DEF: PackCommandDef = {
  type: SET_W_BEAM_SECTION_COMMAND,
  schema: setWBeamSectionCommandSchema,
  execute(model, command, context) {
    return guard(() => executeSetSection(model, command, context));
  },
};
