// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalJson } from "../canonical";
import { finish, guard, refuse, type AuthoredWrite, type ExecuteResult } from "../command-core";
import { peerReads } from "../elements/feature";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { TrackedReader } from "../model";
import { OLDER_PEER } from "../qto/feature";
import { draftElements } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import {
  COMMISSIONING_NOTE_MAX,
  COMMISSIONING_RECORDED_BY_MAX,
  COMMISSIONING_RESULTS_FEATURE,
  COMMISSIONING_RESULT_STATUSES,
  COMMISSIONING_STEP_KEY_RE,
  COMMISSIONING_TEMPLATE_ID_RE,
  commissioningToleranceSchema,
  nextCommissioningResults,
  readCommissioningResults,
  withCommissioningResults,
} from "./results";

/**
 * Commissioning result commands (#2287): record or clear field test results
 * against a template step on a placed part, through the normal edit spine
 * (synced, merged, in history, one undo step). Refused while a connected peer
 * does not advertise `commissioning:results`.
 */

const id = z.string().trim().min(1).max(ELEMENT_ID_MAX_LENGTH);

export const commissioningCommandSchemas = [
  z
    .object({
      type: z.literal("record_commissioning_result"),
      /** Placed part element id. */
      elementId: id,
      /** Commissioning template id. */
      templateId: z.string().regex(COMMISSIONING_TEMPLATE_ID_RE),
      /** Step key within the template. */
      stepKey: z.string().regex(COMMISSIONING_STEP_KEY_RE),
      /** Observed outcome: pass, fail, or not_tested. */
      status: z.enum(COMMISSIONING_RESULT_STATUSES),
      /** Optional numeric field measurement. */
      measured: z.number().finite().optional(),
      /** Unit code for `measured` (required when comparing against a unit-bearing target). */
      unit: z.string().trim().min(1).max(32).optional(),
      /** Optional tolerance override (`{ percent }` or `{ absolute, unit? }`). */
      tolerance: commissioningToleranceSchema.optional(),
      /** Person, role or crew who recorded the result. */
      recordedBy: z.string().trim().min(1).max(COMMISSIONING_RECORDED_BY_MAX).optional(),
      /** Calendar day the test was recorded (`YYYY-MM-DD`). */
      recordedOn: z.string().trim().optional(),
      /** Optional field note. */
      note: z.string().trim().min(1).max(COMMISSIONING_NOTE_MAX).optional(),
    })
    .strict(),
] as const;

export const commissioningCommandSchema = z.discriminatedUnion("type", [...commissioningCommandSchemas]);
export type CommissioningCommand = z.infer<typeof commissioningCommandSchema>;

const TYPES: ReadonlySet<string> = new Set(commissioningCommandSchemas.map((s) => s.shape.type.value));

export function isCommissioningCommand(command: { readonly type: string }): command is CommissioningCommand {
  return TYPES.has(command.type);
}

export function executeCommissioningCommand(model: ModelState, command: CommissioningCommand): ExecuteResult {
  return guard(() => {
    if (!peerReads(COMMISSIONING_RESULTS_FEATURE)) {
      refuse("invalid_value", `Commissioning results ${OLDER_PEER}`);
    }
    const reader = new TrackedReader(model);
    const working: Record<string, BimElement> = draftElements(model.elements);
    const touched: ElementId[] = [];
    const authored: AuthoredWrite[] = [];
    const summary: string[] = [];

    const key = asElementId(command.elementId);
    const el = reader.find(key);
    if (!el) refuse("element_not_found", `There is no element ${command.elementId}. Pick a placed part from the model`, [key]);
    if (el.kind !== "part") refuse("wrong_kind", `${command.elementId} is a ${el.kind.replace(/_/g, " ")}, not a part`, [key]);
    if (el.planned !== undefined) {
      refuse("invalid_value", `${el.mark.trim() || el.id} is not placed yet, so commissioning results can't be recorded on it`, [key]);
    }

    const held = readCommissioningResults(el);
    const next = nextCommissioningResults(held.results, {
      templateId: command.templateId,
      stepKey: command.stepKey,
      status: command.status,
      ...(command.measured !== undefined ? { measured: command.measured } : {}),
      ...(command.unit !== undefined ? { unit: command.unit } : {}),
      ...(command.tolerance !== undefined ? { tolerance: command.tolerance } : {}),
      ...(command.recordedBy !== undefined ? { recordedBy: command.recordedBy } : {}),
      ...(command.recordedOn !== undefined ? { recordedOn: command.recordedOn } : {}),
      ...(command.note !== undefined ? { note: command.note } : {}),
    });
    if ("refused" in next) refuse("invalid_value", `${el.mark.trim() || el.id}: ${next.refused}`, [key]);
    if (next.changed) {
      working[key] = withCommissioningResults(el, next.record);
      touched.push(key);
      authored.push({
        elementId: key,
        field: "commissioningResults",
        value: next.record === null ? "" : canonicalJson(next.record),
      });
      const who = el.mark.trim() || el.id;
      const measuredText = command.measured !== undefined ? ` (${command.measured}${command.unit ? ` ${command.unit}` : ""})` : "";
      summary.push(`Recorded commissioning ${command.status} on ${who} step ${command.stepKey}${measuredText}`);
    }
    return finish(reader, working, touched, authored, () => [], { summary });
  });
}
