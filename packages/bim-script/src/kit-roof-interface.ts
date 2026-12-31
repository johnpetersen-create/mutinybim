// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray, placementOf } from "@permitzip/bim-kernel";
import {
  roofInterfaceInputProblem,
  roofInterfaceReport,
  ROOF_INTERFACE_MAX_INSTALLATIONS,
  ROOF_INTERFACE_MAX_RESERVATIONS,
  type RoofInterfaceCurbInput,
  type RoofInterfaceInput,
  type RoofInterfaceInstallationInput,
  type RoofInterfacePlanPoint,
  type RoofInterfacePowerBasisInput,
  type RoofInterfaceQuantityInput,
  type RoofInterfaceReport,
  type RoofInterfaceReservationInput,
} from "@permitzip/bim-pack-architecture";
import { ScriptRunError, type ScriptContext } from "./context";
import { savedHandoff, type HandoffSnapshot, type HandoffSourcePin } from "./handoff-evidence";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { sliceOf } from "./working";

export type {
  RoofInterfaceCurbInput,
  RoofInterfaceElectricalConnectorReceipt,
  RoofInterfaceInput,
  RoofInterfaceInstallationInput,
  RoofInterfaceInstallationReceipt,
  RoofInterfaceModeledEquipment,
  RoofInterfacePlanPoint,
  RoofInterfacePowerBasisInput,
  RoofInterfaceQuantityInput,
  RoofInterfaceReport,
  RoofInterfaceReservationInput,
  RoofInterfaceReservationReceipt,
  RoofInterfaceRoofReceipt,
  RoofInterfaceSummary,
  RoofInterfaceSuppliedQuantity,
  RoofInterfaceUntypedWeightParam,
  RoofReservationKind,
} from "@permitzip/bim-pack-architecture";

export interface RoofInterfaceSpec extends RoofInterfaceInput {
  /** The saved model and revision you reviewed. A different revision is refused. */
  readonly expected?: HandoffSnapshot;
}

const NAME = "building.roofInterface";
const SPEC_OPTIONS = knownOptionKeys<RoofInterfaceSpec>({ expected: true, roofId: true, roofSource: true, reserve: true, installations: true });
const SNAPSHOT_OPTIONS = knownOptionKeys<HandoffSnapshot>({ modelId: true, revision: true });
const PIN_OPTIONS = knownOptionKeys<HandoffSourcePin>({ underlayId: true, digest: true, locator: true });
const POINT_OPTIONS = knownOptionKeys<RoofInterfacePlanPoint>({ x: true, y: true });
const RESERVE_OPTIONS = knownOptionKeys<RoofInterfaceReservationInput>({ id: true, kind: true, label: true, area: true, outline: true, source: true });
const INSTALL_OPTIONS = knownOptionKeys<RoofInterfaceInstallationInput>({ id: true, label: true, partId: true, curb: true, mass: true, weight: true, powerBasis: true });
const CURB_OPTIONS = knownOptionKeys<RoofInterfaceCurbInput>({ stated: true, openingIndex: true, source: true });
const QTY_OPTIONS = knownOptionKeys<RoofInterfaceQuantityInput>({ value: true, source: true });
const POWER_OPTIONS = knownOptionKeys<RoofInterfacePowerBasisInput>({ note: true, source: true });

function checkPin(pin: HandoffSourcePin, label: string): void {
  if (!pin || typeof pin !== "object") throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator.`);
  assertKnownOptions(pin, PIN_OPTIONS, label);
  if (typeof pin.underlayId !== "string" || typeof pin.digest !== "string" || typeof pin.locator !== "string") {
    throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator as text.`);
  }
}

/**
 * Rooftop equipment & roof interface handoff on a saved revision: reads one modeled roof's net plan area minus
 * openings, declared access/clearance reservations, placed equipment footprints from part geometry, curb/penetration
 * status, and supplied mass or weight with its source pin — keeping what the model says, what a pinned source says,
 * and what nobody has supplied yet strictly apart. Read-only; not a load or capacity check.
 */
export function roofInterface(ctx: ScriptContext, spec: RoofInterfaceSpec): RoofInterfaceReport {
  assertKnownOptions(spec, SPEC_OPTIONS, NAME);
  if (spec.expected) assertKnownOptions(spec.expected, SNAPSHOT_OPTIONS, `${NAME} expected`);
  if (spec.roofSource) checkPin(spec.roofSource, `${NAME} roofSource`);
  if (spec.reserve !== undefined) {
    if (!isReadonlyArray(spec.reserve)) throw new ScriptRunError(`List at most ${ROOF_INTERFACE_MAX_RESERVATIONS} roof reservations.`);
    for (const r of spec.reserve) {
      if (!r || typeof r !== "object") throw new ScriptRunError("Give each roof reservation an ID, kind, label and area or outline.");
      assertKnownOptions(r, RESERVE_OPTIONS, `${NAME} reserve`);
      if (r.outline !== undefined && isReadonlyArray(r.outline)) {
        for (const pt of r.outline) {
          if (pt && typeof pt === "object") assertKnownOptions(pt, POINT_OPTIONS, `${NAME} reserve outline`);
        }
      }
      if (r.source) checkPin(r.source, `${NAME} reserve source`);
    }
  }
  if (!isReadonlyArray(spec.installations)) {
    throw new ScriptRunError(`List 1 to ${ROOF_INTERFACE_MAX_INSTALLATIONS} rooftop installations.`);
  }
  for (const inst of spec.installations) {
    if (!inst || typeof inst !== "object") throw new ScriptRunError("Give each rooftop installation an ID, label and partId.");
    assertKnownOptions(inst, INSTALL_OPTIONS, `${NAME} installations`);
    if (inst.curb) {
      assertKnownOptions(inst.curb, CURB_OPTIONS, `${NAME} installations curb`);
      if (inst.curb.source) checkPin(inst.curb.source, `${NAME} installations curb source`);
    }
    if (inst.mass) {
      assertKnownOptions(inst.mass, QTY_OPTIONS, `${NAME} installations mass`);
      checkPin(inst.mass.source, `${NAME} installations mass source`);
    }
    if (inst.weight) {
      assertKnownOptions(inst.weight, QTY_OPTIONS, `${NAME} installations weight`);
      checkPin(inst.weight.source, `${NAME} installations weight source`);
    }
    if (inst.powerBasis) {
      assertKnownOptions(inst.powerBasis, POWER_OPTIONS, `${NAME} installations powerBasis`);
      if (inst.powerBasis.source) checkPin(inst.powerBasis.source, `${NAME} installations powerBasis source`);
    }
  }
  const problem = roofInterfaceInputProblem(spec);
  if (problem) throw new ScriptRunError(problem);

  return savedHandoff(ctx, NAME, spec.expected, (model) => {
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptRunError("Run the roof interface handoff without a level or zone filter.");
    // A roof, part, part type, level or page outside the requested reads must not look missing from the model.
    if (slice && !slice.complete && !slice.reads.all) {
      const requested = new Set(slice.reads.ids === "selection" ? slice.selection : slice.reads.ids);
      const requireRead = (id: string, kind: string) => {
        if (Object.hasOwn(model.elements, id) || requested.has(id) || sliceHoldsAll(slice, kind)) return;
        throw new ScriptRunError(`Include "${id}" in reads.ids before reading the roof interface handoff.`);
      };
      requireRead(spec.roofId.trim(), "architecture.roof");
      const roofEl = model.elements[spec.roofId.trim()];
      if (roofEl && "levelId" in roofEl && typeof roofEl.levelId === "string") requireRead(roofEl.levelId, "level");
      for (const inst of spec.installations) {
        const pid = inst.partId.trim();
        requireRead(pid, "part");
        const part = model.elements[pid];
        if (part?.kind === "part") {
          if (!part.typeId.startsWith("builtin:")) requireRead(part.typeId, "part_type");
          const placed = placementOf(part);
          if (placed.state === "placed") requireRead(placed.levelId, "level");
        }
      }
      const pins: (HandoffSourcePin | undefined)[] = [
        spec.roofSource,
        ...(spec.reserve ?? []).map((r) => r.source),
        ...spec.installations.flatMap((i) => [i.curb?.source, i.mass?.source, i.weight?.source, i.powerBasis?.source]),
      ];
      for (const pin of pins) if (pin) requireRead(pin.underlayId, "drawing_underlay");
    }
    return roofInterfaceReport(model, spec);
  });
}
