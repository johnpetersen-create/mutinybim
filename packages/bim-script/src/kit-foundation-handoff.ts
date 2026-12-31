// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import {
  foundationHandoffInputProblem,
  foundationHandoffReport,
  FOUNDATION_HANDOFF_MAX_ANCHORS,
  FOUNDATION_HANDOFF_MAX_BASIS,
  FOUNDATION_HANDOFF_MAX_PADS,
  FOUNDATION_HANDOFF_MAX_REACTIONS,
  type FoundationAnchorRefInput,
  type FoundationBasisInput,
  type FoundationHandoffInput,
  type FoundationHandoffReport,
  type FoundationOffsetPoint,
  type FoundationReactionInput,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { savedHandoff, type HandoffSnapshot, type HandoffSourcePin } from "./handoff-evidence";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { sliceHoldsAll } from "./slice";
import { sliceOf } from "./working";

export type {
  FoundationAnchorRefInput,
  FoundationAnchorRefReceipt,
  FoundationBasisInput,
  FoundationBasisKind,
  FoundationBasisReceipt,
  FoundationHandoffInput,
  FoundationHandoffReport,
  FoundationHandoffSummary,
  FoundationModeledAnchorAssemblyReceipt,
  FoundationOffsetPoint,
  FoundationPadReceipt,
  FoundationReactionInput,
  FoundationReactionReceipt,
  FoundationSiteReceipt,
  FoundationSupportedMemberReceipt,
} from "@permitzip/bim-pack-structural";

export interface FoundationHandoffSpec extends FoundationHandoffInput {
  /** The saved model and revision you reviewed. A different revision is refused. */
  readonly expected?: HandoffSnapshot;
}

const NAME = "building.foundationHandoff";
const SPEC_OPTIONS = knownOptionKeys<FoundationHandoffSpec>({ expected: true, pads: true, anchors: true, reactions: true, basisInputs: true });
const SNAPSHOT_OPTIONS = knownOptionKeys<HandoffSnapshot>({ modelId: true, revision: true });
const PIN_OPTIONS = knownOptionKeys<HandoffSourcePin>({ underlayId: true, digest: true, locator: true });
const OFFSET_OPTIONS = knownOptionKeys<FoundationOffsetPoint>({ x: true, y: true });
const ANCHOR_OPTIONS = knownOptionKeys<FoundationAnchorRefInput>({ id: true, padId: true, assemblyId: true, offsets: true, source: true });
const REACTION_OPTIONS = knownOptionKeys<FoundationReactionInput>({
  id: true, padId: true, loadCase: true, signConvention: true, vertical: true, shearX: true, shearY: true, momentX: true, momentY: true, source: true,
});
const BASIS_OPTIONS = knownOptionKeys<FoundationBasisInput>({ id: true, kind: true, description: true, source: true });

function checkPin(pin: HandoffSourcePin, label: string): void {
  if (!pin || typeof pin !== "object") throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator.`);
  assertKnownOptions(pin, PIN_OPTIONS, label);
  if (typeof pin.underlayId !== "string" || typeof pin.digest !== "string" || typeof pin.locator !== "string") {
    throw new ScriptRunError(`Give the ${label} an underlayId, digest and locator as text.`);
  }
}

/**
 * Pad, anchor & foundation interface handoff on a saved revision: reads selected modeled foundations (pad footings,
 * strip footings, foundation walls, pedestals) with level, local position, dimensions, supported members and modeled
 * anchor assemblies; includes site coordinates ONLY when the saved site record names both its CRS and vertical datum;
 * checks declared anchor offsets and signed reactions against saved source pins; and lists geotechnical/structural
 * basis gaps without inventing soil bearing capacity or anchor ratings. Read-only; not a foundation or anchor check.
 */
export function foundationHandoff(ctx: ScriptContext, spec: FoundationHandoffSpec): FoundationHandoffReport {
  assertKnownOptions(spec, SPEC_OPTIONS, NAME);
  if (spec.expected) assertKnownOptions(spec.expected, SNAPSHOT_OPTIONS, `${NAME} expected`);
  if (!isReadonlyArray(spec.pads)) {
    throw new ScriptRunError(`List 1 to ${FOUNDATION_HANDOFF_MAX_PADS} foundation element IDs in pads.`);
  }
  if (spec.anchors !== undefined) {
    if (!isReadonlyArray(spec.anchors)) throw new ScriptRunError(`List at most ${FOUNDATION_HANDOFF_MAX_ANCHORS} anchor references.`);
    for (const a of spec.anchors) {
      if (!a || typeof a !== "object") throw new ScriptRunError("Give each anchor reference an ID, padId, and assemblyId or offsets.");
      assertKnownOptions(a, ANCHOR_OPTIONS, `${NAME} anchors`);
      if (a.offsets !== undefined && isReadonlyArray(a.offsets)) {
        for (const pt of a.offsets) {
          if (pt && typeof pt === "object") assertKnownOptions(pt, OFFSET_OPTIONS, `${NAME} anchors offsets`);
        }
      }
      if (a.source) checkPin(a.source, `${NAME} anchors source`);
    }
  }
  if (spec.reactions !== undefined) {
    if (!isReadonlyArray(spec.reactions)) throw new ScriptRunError(`List at most ${FOUNDATION_HANDOFF_MAX_REACTIONS} reactions.`);
    for (const r of spec.reactions) {
      if (!r || typeof r !== "object") throw new ScriptRunError("Give each reaction an ID, padId, loadCase, signConvention and source.");
      assertKnownOptions(r, REACTION_OPTIONS, `${NAME} reactions`);
      checkPin(r.source, `${NAME} reactions source`);
    }
  }
  if (spec.basisInputs !== undefined) {
    if (!isReadonlyArray(spec.basisInputs)) throw new ScriptRunError(`List at most ${FOUNDATION_HANDOFF_MAX_BASIS} basis inputs.`);
    for (const b of spec.basisInputs) {
      if (!b || typeof b !== "object") throw new ScriptRunError("Give each basis input an ID, kind and description.");
      assertKnownOptions(b, BASIS_OPTIONS, `${NAME} basisInputs`);
      if (b.source) checkPin(b.source, `${NAME} basisInputs source`);
    }
  }
  const problem = foundationHandoffInputProblem(spec);
  if (problem) throw new ScriptRunError(problem);

  return savedHandoff(ctx, NAME, spec.expected, (model) => {
    const slice = sliceOf(ctx);
    if (slice?.areaOnly) throw new ScriptRunError("Run the foundation handoff without a level or zone filter.");
    // A foundation, type, anchor assembly, level or page outside the requested reads must not look missing from the model.
    if (slice && !slice.complete && !slice.reads.all) {
      const requested = new Set(slice.reads.ids === "selection" ? slice.selection : slice.reads.ids);
      const requireRead = (id: string, ...kinds: string[]) => {
        if (Object.hasOwn(model.elements, id) || requested.has(id) || kinds.some((k) => sliceHoldsAll(slice, k))) return;
        throw new ScriptRunError(`Include "${id}" in reads.ids before reading the foundation handoff.`);
      };
      for (const rawId of spec.pads) {
        const id = rawId.trim();
        requireRead(id, "component", "wall");
        const el = model.elements[id];
        if (el) {
          if ("typeId" in el && typeof el.typeId === "string") requireRead(el.typeId, "element_type");
          const lvlId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId
            : "levelId" in el && typeof el.levelId === "string" ? el.levelId : undefined;
          if (lvlId) requireRead(lvlId, "level");
        }
      }
      for (const a of spec.anchors ?? []) {
        if (a.assemblyId !== undefined) requireRead(a.assemblyId.trim(), "component");
      }
      const pins: (HandoffSourcePin | undefined)[] = [
        ...(spec.anchors ?? []).map((a) => a.source),
        ...(spec.reactions ?? []).map((r) => r.source),
        ...(spec.basisInputs ?? []).map((b) => b.source),
      ];
      for (const pin of pins) if (pin) requireRead(pin.underlayId, "drawing_underlay");
    }
    return foundationHandoffReport(model, spec);
  });
}
