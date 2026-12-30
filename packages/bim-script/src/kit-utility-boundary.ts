// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import {
  utilityBoundaryInputProblem, utilityBoundaryReport, UTILITY_BOUNDARY_MAX_INPUTS,
  type UtilityAmountInput, type UtilityBoundaryInput, type UtilityBoundaryReport, type UtilityEndpoint,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceOf } from "./working";
import { sliceHoldsAll } from "./slice";
import { savedHandoff, type HandoffSnapshot, type HandoffSourcePin } from "./handoff-evidence";

export type { UtilityAmountInput, UtilityBoundaryInput, UtilityBoundaryReport, UtilityEndpoint } from "@permitzip/bim-pack-electrical";

export interface UtilityBoundarySpec extends UtilityBoundaryInput {
  /** The saved model and revision you reviewed. A different revision is refused. */
  readonly expected?: HandoffSnapshot;
}

const SPEC_OPTIONS = knownOptionKeys<UtilityBoundarySpec>({
  expected: true, servicePoint: true, receiving: true, feederId: true, estimate: true, utilityCharge: true, requiredInputs: true,
});
const SNAPSHOT_OPTIONS = knownOptionKeys<HandoffSnapshot>({ modelId: true, revision: true });
const POINT_OPTIONS = knownOptionKeys<UtilityBoundaryInput["servicePoint"]>({ identifier: true, endpoint: true, utilitySide: true, customerSide: true, source: true });
const ENDPOINT_OPTIONS = knownOptionKeys<UtilityEndpoint>({ partId: true, connectorId: true });
const PIN_OPTIONS = knownOptionKeys<HandoffSourcePin>({ underlayId: true, digest: true, locator: true });
const MONEY_OPTIONS = knownOptionKeys<UtilityAmountInput["amount"]>({ minor: true, currency: true });
const AMOUNT_OPTIONS = knownOptionKeys<UtilityAmountInput>({ reference: true, amount: true, source: true });
const CHARGE_OPTIONS = knownOptionKeys<NonNullable<UtilityBoundaryInput["utilityCharge"]>>({ reference: true, amount: true, source: true, issuedBy: true });
const INPUT_OPTIONS = knownOptionKeys<NonNullable<UtilityBoundaryInput["requiredInputs"]>[number]>({ id: true, description: true, source: true });

const NAME = "electrical.utilityBoundary";

function checkPin(pin: HandoffSourcePin, label: string): void {
  if (!pin || typeof pin !== "object") throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator.`);
  assertKnownOptions(pin, PIN_OPTIONS, label);
  if (typeof pin.underlayId !== "string" || typeof pin.digest !== "string" || typeof pin.locator !== "string") {
    throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator as text.`);
  }
}

/**
 * A utility service boundary for a handoff: the service point as a native part and electrical connector, what the
 * utility side and the customer side each provide as stated, the receiving equipment, the inputs still outstanding,
 * and the project's estimate and the utility's charge as two separate pinned amounts, never converted or added.
 * Read-only; not a service size, an availability answer or a cost.
 */
export function utilityBoundary(ctx: ScriptContext, spec: UtilityBoundarySpec): UtilityBoundaryReport {
  assertKnownOptions(spec, SPEC_OPTIONS, NAME);
  if (spec.expected) assertKnownOptions(spec.expected, SNAPSHOT_OPTIONS, `${NAME} expected`);
  if (!spec.servicePoint || typeof spec.servicePoint !== "object") throw new ScriptRunError("Name the service point for the utility boundary.");
  assertKnownOptions(spec.servicePoint, POINT_OPTIONS, `${NAME} servicePoint`);
  if (spec.servicePoint.endpoint) assertKnownOptions(spec.servicePoint.endpoint, ENDPOINT_OPTIONS, `${NAME} servicePoint endpoint`);
  if (spec.servicePoint.source) checkPin(spec.servicePoint.source, `${NAME} servicePoint source`);
  if (spec.receiving) assertKnownOptions(spec.receiving, ENDPOINT_OPTIONS, `${NAME} receiving`);
  if (spec.estimate) {
    assertKnownOptions(spec.estimate, AMOUNT_OPTIONS, `${NAME} estimate`);
    if (spec.estimate.amount) assertKnownOptions(spec.estimate.amount, MONEY_OPTIONS, `${NAME} estimate amount`);
    checkPin(spec.estimate.source, `${NAME} estimate source`);
  }
  if (spec.utilityCharge) {
    assertKnownOptions(spec.utilityCharge, CHARGE_OPTIONS, `${NAME} utilityCharge`);
    if (spec.utilityCharge.amount) assertKnownOptions(spec.utilityCharge.amount, MONEY_OPTIONS, `${NAME} utilityCharge amount`);
    checkPin(spec.utilityCharge.source, `${NAME} utilityCharge source`);
  }
  if (spec.requiredInputs !== undefined) {
    if (!isReadonlyArray(spec.requiredInputs)) throw new ScriptRunError(`List at most ${UTILITY_BOUNDARY_MAX_INPUTS} outstanding inputs.`);
    for (const row of spec.requiredInputs) {
      if (!row || typeof row !== "object") throw new ScriptRunError("Give each outstanding input an ID and a description.");
      assertKnownOptions(row, INPUT_OPTIONS, `${NAME} requiredInputs`);
      if (row.source) checkPin(row.source, `${NAME} requiredInputs source`);
    }
  }
  const problem = utilityBoundaryInputProblem(spec);
  if (problem) throw new ScriptRunError(problem);
  return savedHandoff(ctx, NAME, spec.expected, (model) => {
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptRunError("Run the utility boundary without a level or zone filter.");
    // A part, type, feeder or page outside the requested reads must not look like one missing from the model.
    if (slice && !slice.complete && !slice.reads.all) {
      const requested = new Set(slice.reads.ids === "selection" ? slice.selection : slice.reads.ids);
      const requireRead = (id: string, kind: string) => {
        if (Object.hasOwn(model.elements, id) || requested.has(id) || sliceHoldsAll(slice, kind)) return;
        throw new ScriptRunError(`Include "${id}" in reads.ids before reading the utility boundary.`);
      };
      for (const endpoint of [spec.servicePoint.endpoint, spec.receiving]) {
        requireRead(endpoint.partId, "part");
        const part = model.elements[endpoint.partId];
        if (part?.kind === "part" && !part.typeId.startsWith("builtin:")) requireRead(part.typeId, "part_type");
      }
      if (spec.feederId !== undefined) requireRead(spec.feederId, "service_link");
      const pins = [spec.servicePoint.source, spec.estimate?.source, spec.utilityCharge?.source, ...(spec.requiredInputs ?? []).map((r) => r.source)];
      for (const pin of pins) if (pin) requireRead(pin.underlayId, "drawing_underlay");
    }
    return utilityBoundaryReport(model, spec);
  });
}
